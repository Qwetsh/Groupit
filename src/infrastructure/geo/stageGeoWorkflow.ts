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
  options: { maxCandidats: number; maxDistanceKm: number; collegeGeo?: GeoPoint; maxDetourKm?: number }
): EnseignantGeoInfo[] {
  const { maxCandidats, maxDistanceKm, collegeGeo, maxDetourKm = 8 } = options;
  const scored = enseignants
    .filter(e => e.homeGeo)
    .map(e => {
      const home = e.homeGeo!;
      const distance = haversineDistance(stageGeo.lat, stageGeo.lon, home.lat, home.lon);
      const detour = collegeGeo ? estimateDetourKm(collegeGeo, home, stageGeo) : undefined;
      return { e, distance, detour };
    })
    .filter(c => c.distance <= maxDistanceKm || (c.detour !== undefined && c.detour <= maxDetourKm));

  scored.sort((a, b) =>
    collegeGeo ? (a.detour! - b.detour!) || (a.distance - b.distance) : a.distance - b.distance
  );
  return scored.slice(0, maxCandidats).map(c => c.e);
}

/**
 * Calcule les trajets pour toutes les paires enseignant-stage nécessaires
 * Optimisation: limite aux N enseignants candidats de chaque stage
 * (voir selectCandidateTeachers)
 */
export async function computeRoutePairs(
  stages: StageGeoInfo[],
  enseignants: EnseignantGeoInfo[],
  options?: {
    maxCandidatsParStage?: number;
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
  
  for (const stage of validStages) {
    const candidats = selectCandidateTeachers(stage.geo!, validEnseignants, {
      maxCandidats,
      maxDistanceKm,
      collegeGeo: options?.collegeGeo,
      maxDetourKm: options?.maxDetourKm,
    });

    for (const ens of candidats) {
      pairsToCompute.push({
        stageId: stage.stageId,
        enseignantId: ens.enseignantId,
        from: ens.homeGeo!,
        to: stage.geo!,
      });
    }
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
      let m = metrics[k];
      if (!m) {
        m = estimateRoute(collegeGeo, t.to);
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
