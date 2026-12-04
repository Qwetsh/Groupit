// ============================================================
// STAGE GEO WORKFLOW - Orchestration géocodage & routing
// ============================================================

import type { 
  GeoPoint, 
  GeoProgressState, 
  StageGeoInfo, 
  EnseignantGeoInfo,
  TeacherStagePair,
  RouteMetricsLite,
  GeoStatus,
  GeoPrecision,
  GeoStatusExtended,
} from './types';
import { getRouteProvider } from './route';
import {
  getRouteCache,
  upsertRouteCache,
} from './cacheRepo';
import { haversineDistance, estimateDetourKm, estimateRoute } from './hash';
import { geocodeWithFallback, toGeoStatus } from './geocodeFallback';

// ============================================================
// TYPES INTERNES
// ============================================================

export interface RouteBatchResult {
  total: number;
  success: number;
  errors: number;
  cached: number;
  pairs: TeacherStagePair[];
}

// ============================================================
// GÉOCODAGE
// ============================================================

/**
 * Géocode une adresse avec stratégie de fallback (adresse complète → ville → mairie)
 * Retourne des informations étendues sur la précision du résultat
 */
export async function geocodeAddressWithFallback(
  address: string
): Promise<{ 
  point: GeoPoint | null; 
  status: GeoStatus; 
  statusExtended: GeoStatusExtended;
  precision: GeoPrecision;
  queryUsed?: string;
  errorMessage?: string;
}> {
  if (!address || address.trim() === '') {
    return { 
      point: null, 
      status: 'error', 
      statusExtended: 'ERROR',
      precision: 'NONE',
      errorMessage: 'Adresse vide' 
    };
  }
  
  // Utiliser la stratégie de fallback
  const result = await geocodeWithFallback(address);
  
  return {
    point: result.point || null,
    status: toGeoStatus(result.status),
    statusExtended: result.status,
    precision: result.precision,
    queryUsed: result.queryUsed,
    errorMessage: result.errorMessage,
  };
}

// ============================================================
// ROUTING
// ============================================================

/**
 * Calcule le trajet entre deux points (avec cache)
 */
export async function getRouteMetrics(
  from: GeoPoint,
  to: GeoPoint
): Promise<{ distanceKm: number; durationMin: number } | null> {
  const provider = getRouteProvider();
  
  // Vérifier le cache
  const cached = await getRouteCache(from, to, provider.name);
  if (cached) {
    return { distanceKm: cached.distanceKm, durationMin: cached.durationMin };
  }
  
  // Appel API
  const result = await provider.getRoute(from, to);
  
  if (result.success && result.metrics) {
    // Sauvegarder en cache
    await upsertRouteCache(from, to, result.metrics);
    return { distanceKm: result.metrics.distanceKm, durationMin: result.metrics.durationMin };
  }
  
  return null;
}

/**
 * Rapport minimal entre distance routière et vol d'oiseau : un enseignant plus
 * loin que `maxDistanceKm / MIN_ROAD_FACTOR` à vol d'oiseau dépasse presque
 * sûrement la limite par la route ; inutile de calculer son trajet.
 */
const MIN_ROAD_FACTOR = 1.15;

interface CandidateOptions {
  maxDistanceKm: number;
  collegeGeo?: GeoPoint;
  maxDetourKm?: number;
}

/**
 * Note un couple enseignant-stage pour le choix des candidats, ou null s'il
 * est hors de portée (trop loin du domicile ET pas sur la route du collège).
 */
function rateCandidate(
  stageGeo: GeoPoint,
  home: GeoPoint,
  { maxDistanceKm, collegeGeo, maxDetourKm = 8 }: CandidateOptions
): { distance: number; detour?: number } | null {
  const distance = haversineDistance(stageGeo.lat, stageGeo.lon, home.lat, home.lon);
  const detour = collegeGeo ? estimateDetourKm(collegeGeo, home, stageGeo) : undefined;
  const nearHome = distance <= maxDistanceKm / MIN_ROAD_FACTOR;
  const onTheWay = detour !== undefined && detour <= maxDetourKm;
  return nearHome || onTheWay ? { distance, detour } : null;
}

function compareCandidates(
  a: { distance: number; detour?: number },
  b: { distance: number; detour?: number }
): number {
  if (a.detour !== undefined && b.detour !== undefined) {
    return (a.detour - b.detour) || (a.distance - b.distance);
  }
  return a.distance - b.distance;
}

/**
 * Choisit, pour un stage, les enseignants dont on calculera le trajet.
 *
 * - Sans collège : les N plus proches du stage, dans la limite `maxDistanceKm`.
 * - Avec collège : les N pour qui le stage fait le moins de détour sur le
 *   trajet collège → domicile. Un enseignant qui habite loin reste candidat
 *   si le stage est sur sa route (détour estimé ≤ `maxDetourKm`).
 */
export function selectCandidateTeachers(
  stageGeo: GeoPoint,
  enseignants: EnseignantGeoInfo[],
  options: CandidateOptions & { maxCandidats: number }
): EnseignantGeoInfo[] {
  return enseignants
    .filter(e => e.homeGeo)
    .map(e => ({ e, rating: rateCandidate(stageGeo, e.homeGeo!, options) }))
    .filter((c): c is { e: EnseignantGeoInfo; rating: { distance: number; detour?: number } } => c.rating !== null)
    .sort((a, b) => compareCandidates(a.rating, b.rating))
    .slice(0, options.maxCandidats)
    .map(c => c.e);
}

/**
 * Couples enseignant-stage dont on calculera le trajet : les N meilleurs
 * enseignants de chaque stage, PLUS les K meilleurs stages de chaque
 * enseignant. La seconde passe compte : avec le critère du détour, un
 * enseignant qui habite près du collège n'est jamais dans le haut du
 * classement d'un stage (tout stage lui coûte un aller-retour) ; sans elle,
 * il n'aurait aucun trajet calculé et resterait sans élève.
 */
export function selectCandidatePairs(
  stages: StageGeoInfo[],
  enseignants: EnseignantGeoInfo[],
  options: CandidateOptions & { maxCandidatsParStage: number; maxCandidatsParEnseignant: number }
): Array<{ stage: StageGeoInfo; enseignant: EnseignantGeoInfo }> {
  const located = enseignants.filter(e => e.homeGeo);
  const chosen = new Map<string, { stage: StageGeoInfo; enseignant: EnseignantGeoInfo }>();
  const add = (stage: StageGeoInfo, enseignant: EnseignantGeoInfo) =>
    chosen.set(`${stage.stageId}:${enseignant.enseignantId}`, { stage, enseignant });

  for (const stage of stages) {
    if (!stage.geo) continue;
    const candidats = selectCandidateTeachers(stage.geo, located, {
      ...options,
      maxCandidats: options.maxCandidatsParStage,
    });
    for (const e of candidats) add(stage, e);
  }

  for (const e of located) {
    const ranked = stages
      .filter(s => s.geo)
      .map(s => ({ s, rating: rateCandidate(s.geo!, e.homeGeo!, options) }))
      .filter((c): c is { s: StageGeoInfo; rating: { distance: number; detour?: number } } => c.rating !== null)
      .sort((a, b) => compareCandidates(a.rating, b.rating))
      .slice(0, options.maxCandidatsParEnseignant);
    for (const { s } of ranked) add(s, e);
  }

  return [...chosen.values()];
}

/**
 * Calcule les trajets pour toutes les paires enseignant-stage nécessaires
 * Optimisation: limite aux couples candidats (voir selectCandidatePairs)
 */
export async function computeRoutePairs(
  stages: StageGeoInfo[],
  enseignants: EnseignantGeoInfo[],
  options?: {
    maxCandidatsParStage?: number;
    /** Nombre de stages garantis à chaque enseignant dans le calcul (défaut 10) */
    maxCandidatsParEnseignant?: number;
    maxDistanceKm?: number;
    /** Position du collège : les candidats sont choisis selon le détour */
    collegeGeo?: GeoPoint;
    /** Détour max (km à vol d'oiseau) pour rester candidat au-delà de maxDistanceKm */
    maxDetourKm?: number;
    onProgress?: (state: GeoProgressState) => void;
    abortSignal?: AbortSignal;
    delayMs?: number;
  }
): Promise<RouteBatchResult> {
  const maxCandidats = options?.maxCandidatsParStage ?? 10;
  const maxDistanceKm = options?.maxDistanceKm ?? 100;
  const concurrency = 5; // Requêtes parallèles simultanées
  
  // Filtrer les entités avec coordonnées valides
  const validStages = stages.filter(s => s.geo && (s.geoStatus === 'ok' || s.geoStatus === 'manual'));
  const validEnseignants = enseignants.filter(e => e.homeGeo && (e.homeGeoStatus === 'ok' || e.homeGeoStatus === 'manual'));
  
  // Préparer la liste des paires à calculer
  const pairsToCompute: Array<{
    stageId: string;
    enseignantId: string;
    from: GeoPoint;
    to: GeoPoint;
  }> = [];
  
  const candidats = selectCandidatePairs(validStages, validEnseignants, {
    maxCandidatsParStage: maxCandidats,
    maxCandidatsParEnseignant: options?.maxCandidatsParEnseignant ?? 10,
    maxDistanceKm,
    collegeGeo: options?.collegeGeo,
    maxDetourKm: options?.maxDetourKm,
  });
  for (const { stage, enseignant } of candidats) {
    pairsToCompute.push({
      stageId: stage.stageId,
      enseignantId: enseignant.enseignantId,
      from: enseignant.homeGeo!,
      to: stage.geo!,
    });
  }
  
  // Résultat
  const result: RouteBatchResult = {
    total: pairsToCompute.length,
    success: 0,
    errors: 0,
    cached: 0,
    pairs: [],
  };
  
  const state: GeoProgressState = {
    phase: 'routing',
    current: 0,
    total: pairsToCompute.length,
    errors: [],
    startedAt: new Date(),
  };
  
  options?.onProgress?.(state);
  
  const provider = getRouteProvider();
  
  // Traiter par batches parallèles pour accélérer le calcul
  let completed = 0;

  for (let i = 0; i < pairsToCompute.length; i += concurrency) {
    if (options?.abortSignal?.aborted) {
      state.phase = 'idle';
      break;
    }

    const batch = pairsToCompute.slice(i, i + concurrency);

    const batchResults = await Promise.all(batch.map(async (pair) => {
      // Vérifier le cache
      const cached = await getRouteCache(pair.from, pair.to, provider.name);
      if (cached) {
        return { pair, cached: true as const, metrics: cached };
      }

      // Calculer le trajet (le provider gère son propre rate limit)
      const metrics = await getRouteMetrics(pair.from, pair.to);
      return { pair, cached: false as const, metrics };
    }));

    for (const br of batchResults) {
      completed++;

      if (br.cached) {
        result.cached++;
        result.success++;
        result.pairs.push({
          enseignantId: br.pair.enseignantId,
          stageId: br.pair.stageId,
          distanceKm: br.metrics!.distanceKm,
          durationMin: br.metrics!.durationMin,
          isValid: true,
        });
      } else if (br.metrics) {
        result.success++;
        result.pairs.push({
          enseignantId: br.pair.enseignantId,
          stageId: br.pair.stageId,
          distanceKm: br.metrics.distanceKm,
          durationMin: br.metrics.durationMin,
          isValid: true,
        });
      } else {
        result.errors++;
        state.errors.push({
          item: `${br.pair.enseignantId} -> ${br.pair.stageId}`,
          message: 'Échec calcul trajet'
        });
        const directDist = haversineDistance(br.pair.from.lat, br.pair.from.lon, br.pair.to.lat, br.pair.to.lon);
        result.pairs.push({
          enseignantId: br.pair.enseignantId,
          stageId: br.pair.stageId,
          distanceKm: directDist * 1.3,
          durationMin: (directDist * 1.3 / 50) * 60,
          isValid: true,
          estimated: true,
        });
      }
    }

    state.current = completed;
    state.currentItem = `batch ${Math.floor(i / concurrency) + 1}`;
    options?.onProgress?.(state);
  }
  
  state.phase = 'done';
  state.completedAt = new Date();
  options?.onProgress?.(state);
  
  return result;
}

// ============================================================
// TRAJETS DEPUIS LE COLLÈGE (calcul du détour)
// ============================================================

export interface CollegeRoutesResult {
  /** stageId → trajet collège → stage */
  stages: Map<string, RouteMetricsLite>;
  /** enseignantId → trajet collège → domicile */
  enseignants: Map<string, RouteMetricsLite>;
  /** Trajets estimés faute d'itinéraire calculé */
  estimated: number;
}

/**
 * Calcule les trajets collège → stage et collège → domicile, nécessaires au
 * calcul du détour. Un trajet qui échoue est estimé à vol d'oiseau.
 */
export async function computeCollegeRoutes(
  stages: StageGeoInfo[],
  enseignants: EnseignantGeoInfo[],
  collegeGeo: GeoPoint,
  options?: {
    onProgress?: (state: GeoProgressState) => void;
    abortSignal?: AbortSignal;
  }
): Promise<CollegeRoutesResult> {
  const targets: Array<{ kind: 'stage' | 'ens'; id: string; to: GeoPoint }> = [
    ...stages
      .filter(s => s.geo && (s.geoStatus === 'ok' || s.geoStatus === 'manual'))
      .map(s => ({ kind: 'stage' as const, id: s.stageId, to: s.geo! })),
    ...enseignants
      .filter(e => e.homeGeo && (e.homeGeoStatus === 'ok' || e.homeGeoStatus === 'manual'))
      .map(e => ({ kind: 'ens' as const, id: e.enseignantId, to: e.homeGeo! })),
  ];

  const result: CollegeRoutesResult = { stages: new Map(), enseignants: new Map(), estimated: 0 };
  const state: GeoProgressState = {
    phase: 'routing',
    current: 0,
    total: targets.length,
    errors: [],
    startedAt: new Date(),
  };
  options?.onProgress?.(state);

  const concurrency = 5;
  for (let i = 0; i < targets.length; i += concurrency) {
    if (options?.abortSignal?.aborted) break;
    const batch = targets.slice(i, i + concurrency);
    const metrics = await Promise.all(batch.map(t => getRouteMetrics(collegeGeo, t.to).catch(() => null)));

    batch.forEach((t, k) => {
      let m: RouteMetricsLite | null = metrics[k];
      if (!m) {
        m = { ...estimateRoute(collegeGeo, t.to), estimated: true };
        result.estimated++;
      }
      (t.kind === 'stage' ? result.stages : result.enseignants).set(t.id, m);
    });

    state.current = Math.min(i + concurrency, targets.length);
    options?.onProgress?.(state);
  }

  state.phase = 'done';
  state.completedAt = new Date();
  options?.onProgress?.(state);
  return result;
}

// ============================================================
// HELPERS
// ============================================================

/**
 * Construit une map des trajets par paire (stageId, enseignantId)
 */
export function buildRoutePairsMap(
  pairs: TeacherStagePair[]
): Map<string, TeacherStagePair> {
  const map = new Map<string, TeacherStagePair>();
  for (const pair of pairs) {
    const key = `${pair.stageId}:${pair.enseignantId}`;
    map.set(key, pair);
  }
  return map;
}

/**
 * Récupère les métriques de trajet pour une paire donnée
 */
export function getRoutePair(
  pairsMap: Map<string, TeacherStagePair>,
  stageId: string,
  enseignantId: string
): TeacherStagePair | null {
  return pairsMap.get(`${stageId}:${enseignantId}`) || null;
}
