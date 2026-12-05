// ============================================================
// STAGE MATCHING SOLVER - Algorithme d'affectation de stages
// ============================================================
//
// Principe :
// 1. Un lieu de stage (même adresse, ou même entreprise à moins de
//    `clusterDistanceKm`) va à un seul enseignant. C'est la règle prioritaire :
//    elle passe avant la capacité (un lieu de 8 élèves va à un enseignant qui
//    n'a rien d'autre, même si sa capacité est de 6). Un lieu n'est scindé
//    qu'en dernier recours (trajet, option, exclusion), en un minimum de
//    morceaux. Des entreprises voisines restent des lieux distincts.
// 2. Si la position du collège est connue, le trajet compté est le DÉTOUR :
//    collège → stage → domicile, moins le trajet direct collège → domicile.
//    Un stage situé sur la route d'un enseignant ne lui coûte presque rien,
//    même s'il est loin de chez lui.
// 3. Un enseignant qui visite déjà un stage à proximité (`tourneeDistanceKm`)
//    est favorisé pour les stages voisins : on évite d'envoyer deux
//    enseignants dans la même zone.
// 4. Glouton (groupes les plus contraints d'abord), puis recherche locale qui
//    déplace des groupes entiers, puis replis (direction du domicile, puis
//    équilibrage) pour les stages restants.

import type {
  StageGeoInfo,
  EnseignantGeoInfo,
  TeacherStagePair,
  StageAffectationResult,
  StageMatchingResult,
  StageMatchingOptions,
  GeoPoint,
} from '../infrastructure/geo/types';
import { DEFAULT_STAGE_MATCHING_OPTIONS, toGeoStatus, parseExclusionType } from '../infrastructure/geo/types';
import { buildRoutePairsMap, getRoutePair, estimateRoute, estimateDetourKm, normalizeAddress } from '../infrastructure/geo';

// ============================================================
// TYPES INTERNES
// ============================================================

interface Detour {
  detourMin: number;
  detourKm: number;
}

interface SolverState {
  affectations: Map<string, string>;      // stageId -> enseignantId
  loads: Map<string, number>;             // enseignantId -> nombre de stages
  byTeacher: Map<string, Set<string>>;    // enseignantId -> stageIds
}

interface StageCluster {
  id: string;                    // = stageId du représentant
  stages: StageGeoInfo[];
  representative: StageGeoInfo;  // Stage utilisé pour trier les groupes
}

interface SolverContext {
  opts: StageMatchingOptions;
  enseignants: EnseignantGeoInfo[];
  ensById: Map<string, EnseignantGeoInfo>;
  pairsMap: Map<string, TeacherStagePair>;
  detourCache: Map<string, Detour | null>;
  clusters: StageCluster[];
  clusterOf: Map<string, StageCluster>;
  targetLoads: Map<string, number>;
  avgLoad: number;
  /** Nombre minimum de stages par enseignant (protégé par la recherche locale) */
  minLoads: Map<string, number>;
  /**
   * Le minimum n'est protégé qu'une fois imposé par `enforceMinimumLoads` :
   * avant, il figerait les unités mal placées chez un enseignant encore sous
   * son minimum.
   */
  minActive: boolean;
}

// ============================================================
// HELPERS GÉOMÉTRIQUES
// ============================================================

/**
 * Calcule le bearing (direction) en degrés de point1 vers point2
 * Retourne un angle entre 0 et 360°
 */
function calculateBearing(
  lat1: number, lon1: number,
  lat2: number, lon2: number
): number {
  const toRad = (deg: number) => deg * Math.PI / 180;
  const toDeg = (rad: number) => rad * 180 / Math.PI;

  const dLon = toRad(lon2 - lon1);
  const lat1Rad = toRad(lat1);
  const lat2Rad = toRad(lat2);

  const x = Math.sin(dLon) * Math.cos(lat2Rad);
  const y = Math.cos(lat1Rad) * Math.sin(lat2Rad) -
            Math.sin(lat1Rad) * Math.cos(lat2Rad) * Math.cos(dLon);

  const bearing = toDeg(Math.atan2(x, y));
  return (bearing + 360) % 360; // Normaliser entre 0 et 360
}

/**
 * Calcule la distance entre deux points en km (formule Haversine)
 */
function calculateDistanceKm(
  lat1: number, lon1: number,
  lat2: number, lon2: number
): number {
  const R = 6371; // Rayon de la Terre en km
  const toRad = (deg: number) => deg * Math.PI / 180;

  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function distanceBetween(a: GeoPoint, b: GeoPoint): number {
  return calculateDistanceKm(a.lat, a.lon, b.lat, b.lon);
}

/**
 * Vérifie si un stage est dans le cône directionnel depuis le collège vers le domicile de l'enseignant
 * @param collegeGeo Position du collège
 * @param enseignantGeo Position du domicile de l'enseignant
 * @param stageGeo Position du stage
 * @param maxAngleDeg Demi-angle du cône (ex: 45° pour un cône de 90°)
 */
function isInDirectionalCone(
  collegeGeo: GeoPoint,
  enseignantGeo: GeoPoint,
  stageGeo: GeoPoint,
  maxAngleDeg: number
): boolean {
  const bearingToEnseignant = calculateBearing(
    collegeGeo.lat, collegeGeo.lon,
    enseignantGeo.lat, enseignantGeo.lon
  );
  const bearingToStage = calculateBearing(
    collegeGeo.lat, collegeGeo.lon,
    stageGeo.lat, stageGeo.lon
  );

  let angleDiff = Math.abs(bearingToEnseignant - bearingToStage);
  if (angleDiff > 180) {
    angleDiff = 360 - angleDiff;
  }

  return angleDiff <= maxAngleDeg;
}

// ============================================================
// HELPERS MÉTIER
// ============================================================

/**
 * Vérifie si l'élève est dans une des classes de l'enseignant
 */
function isEleveEnCoursForEnseignant(
  eleveClasse: string | undefined,
  enseignantClasses: string[] | undefined
): boolean {
  if (!eleveClasse || !enseignantClasses || enseignantClasses.length === 0) {
    return false;
  }
  return enseignantClasses.includes(eleveClasse);
}

/**
 * Matières considérées comme des "options" nécessitant une correspondance avec les options de l'élève.
 * Un prof de ces matières ne peut encadrer que les élèves ayant cette option.
 */
const MATIERES_OPTIONS = [
  'espagnol',
  'allemand',
  'italien',
  'chinois',
  'portugais',
  'arabe',
  'russe',
  'latin',
  'grec',
];

/**
 * Vérifie si une matière est une matière "option" (langue, latin, etc.)
 */
function isMatiereOption(matiere: string | undefined): boolean {
  if (!matiere) return false;
  return MATIERES_OPTIONS.some(m => matiere.toLowerCase().includes(m));
}

/**
 * Vérifie si l'élève a l'option correspondant à la matière de l'enseignant.
 * Retourne true si :
 * - La matière de l'enseignant n'est pas une option (pas de vérification nécessaire)
 * - OU l'élève a cette option dans ses options
 */
function isEleveOptionCompatible(
  eleveOptions: string[] | undefined,
  enseignantMatiere: string | undefined
): { compatible: boolean; reason?: string } {
  if (!isMatiereOption(enseignantMatiere)) {
    return { compatible: true };
  }

  if (!eleveOptions || eleveOptions.length === 0) {
    return {
      compatible: false,
      reason: `L'élève n'a pas l'option ${enseignantMatiere}`
    };
  }

  const matiereNormalized = enseignantMatiere!.toLowerCase();
  const hasOption = eleveOptions.some(opt =>
    opt.toLowerCase().includes(matiereNormalized) ||
    matiereNormalized.includes(opt.toLowerCase())
  );

  if (!hasOption) {
    return {
      compatible: false,
      reason: `L'élève n'a pas l'option ${enseignantMatiere} (options: ${eleveOptions.join(', ')})`
    };
  }

  return { compatible: true };
}

// ============================================================
// TRAJETS ET DÉTOUR
// ============================================================

/**
 * Trajet enseignant → stage. Un stage d'un groupe sans trajet calculé pour cet
 * enseignant reprend celui d'un autre stage du groupe (moins de 1 km d'écart),
 * le représentant d'abord : les candidats sont choisis stage par stage, un
 * enseignant peut donc n'avoir de trajet que vers une partie du groupe.
 */
function pairFor(ctx: SolverContext, stage: StageGeoInfo, ensId: string): TeacherStagePair | null {
  const own = getRoutePair(ctx.pairsMap, stage.stageId, ensId);
  if (own) return own;
  const cluster = ctx.clusterOf.get(stage.stageId);
  if (!cluster) return null;
  const rep = getRoutePair(ctx.pairsMap, cluster.representative.stageId, ensId);
  if (rep) return rep;
  for (const sibling of cluster.stages) {
    const p = getRoutePair(ctx.pairsMap, sibling.stageId, ensId);
    if (p) return p;
  }
  return null;
}

/**
 * Position d'un stage, ou celle de son groupe s'il n'a pas été géocodé mais
 * partage l'adresse d'un stage localisé.
 */
function clusterGeo(ctx: SolverContext, stage: StageGeoInfo): GeoPoint | undefined {
  return stage.geo ?? ctx.clusterOf.get(stage.stageId)?.stages.find(s => s.geo)?.geo;
}

/**
 * Détour pour passer par le stage sur le trajet collège → domicile :
 * (collège → stage) + (stage → domicile) − (collège → domicile).
 * Indéfini si le collège, le stage ou le domicile n'est pas localisé.
 */
function detourFor(
  ctx: SolverContext,
  stage: StageGeoInfo,
  ens: EnseignantGeoInfo,
  pair: TeacherStagePair
): Detour | undefined {
  const key = `${stage.stageId}:${ens.enseignantId}`;
  const cached = ctx.detourCache.get(key);
  if (cached !== undefined) return cached ?? undefined;

  const college = ctx.opts.collegeGeo;
  // Un stage sans coordonnées regroupé par adresse prend celles de son groupe
  const located = stage.geo ? stage : ctx.clusterOf.get(stage.stageId)?.stages.find(s => s.geo);
  let detour: Detour | null = null;
  if (college && located?.geo && ens.homeGeo) {
    // Les trois branches viennent de la même source : un trajet routier
    // combiné à des estimations à vol d'oiseau fausserait le détour.
    const real = !!located.collegeRoute && !located.collegeRoute.estimated
      && !!ens.collegeRoute && !ens.collegeRoute.estimated
      && !pair.estimated;
    const collegeStage = real ? located.collegeRoute! : estimateRoute(college, located.geo);
    const collegeHome = real ? ens.collegeRoute! : estimateRoute(college, ens.homeGeo);
    const homeStage = real ? pair : estimateRoute(ens.homeGeo, located.geo);
    detour = {
      detourMin: Math.max(0, collegeStage.durationMin + homeStage.durationMin - collegeHome.durationMin),
      detourKm: Math.max(0, collegeStage.distanceKm + homeStage.distanceKm - collegeHome.distanceKm),
    };
  }
  ctx.detourCache.set(key, detour);
  return detour ?? undefined;
}

/**
 * Un trajet est acceptable s'il respecte les limites domicile → stage,
 * OU si le stage est sur la route du collège (détour sous `detourMaxMin`).
 */
function isWithinTravelLimits(
  pair: TeacherStagePair,
  detour: Detour | undefined,
  options: StageMatchingOptions
): boolean {
  const homeOk =
    !(options.dureeMaxMin && pair.durationMin > options.dureeMaxMin) &&
    !(options.distanceMaxKm && pair.distanceKm > options.distanceMaxKm);
  if (homeOk) return true;
  return !!detour && options.detourMaxMin !== undefined && detour.detourMin <= options.detourMaxMin;
}

// ============================================================
// SCORING
// ============================================================

interface ScoringContext {
  isEleveEnCours?: boolean;
  isProfPrincipal?: boolean;
  targetLoad?: number;   // Charge cible pondérée par heures (si activé)
  detour?: Detour;       // Détour sur le trajet collège → domicile
  tourneeKm?: number;    // Distance au plus proche stage déjà visité par l'enseignant
}

/**
 * Échelles du détour : score = 100 × (1 − e^(−détour / échelle)). Même pente
 * qu'une règle linéaire sur 30 min / 25 km pour les petits détours, mais sans
 * plafond : 35 min et 95 min ne valent jamais la même chose.
 */
const DETOUR_MIN_SCALE = 30;
const DETOUR_KM_SCALE = 25;

/** Pénalité de surcharge : BALANCE_OVERLOAD × (charge / cible − 1)² au-dessus de la cible */
const BALANCE_OVERLOAD = 1000;

function saturatingScore(value: number, scale: number): number {
  return 100 * (1 - Math.exp(-Math.max(0, value) / scale));
}

/**
 * Calcule le score d'un candidat (plus petit = meilleur)
 */
function computeCandidateScore(
  pair: TeacherStagePair,
  currentLoad: number,
  avgLoad: number,
  options: StageMatchingOptions,
  ctx: ScoringContext = {}
): number {
  const {
    poidsDuree, poidsDistance, poidsEquilibrage,
    poidsElevesEnCours = 0, poidsProfPrincipal = 0, poidsTournee = 0,
  } = options;
  const totalPoids = poidsDuree + poidsDistance + poidsEquilibrage
    + poidsElevesEnCours + poidsProfPrincipal + poidsTournee;

  if (totalPoids === 0) return 0;

  // Trajet : le détour si le collège est connu, sinon le trajet domicile → stage
  let scoreDuree: number;
  let scoreDistance: number;
  if (ctx.detour) {
    scoreDuree = saturatingScore(ctx.detour.detourMin, DETOUR_MIN_SCALE);
    scoreDistance = saturatingScore(ctx.detour.detourKm, DETOUR_KM_SCALE);
  } else {
    scoreDuree = Math.min(pair.durationMin / 60, 1) * 100;
    scoreDistance = Math.min(pair.distanceKm / 50, 1) * 100;
  }

  // Équilibrage — charge rapportée à la cible (pondérée par heures si activé) :
  // 0 pour un enseignant sans stage, 50 à la cible. Le critère attire donc
  // vers les moins chargés : sans cela, le détour laisserait sans stage ceux
  // qui habitent près du collège. Au-dessus de la cible, la pénalité croît
  // avec le carré de l'excès : chaque stage de plus coûte davantage que le
  // précédent, ce qui retient les enseignants déjà bien servis.
  const target = ctx.targetLoad && ctx.targetLoad > 0 ? ctx.targetLoad : avgLoad;
  const ratio = target > 0 ? currentLoad / target : 0;
  const scoreEquilibrage = ratio * 50 + BALANCE_OVERLOAD * Math.max(0, ratio - 1) ** 2;

  const scoreElevesEnCours = ctx.isEleveEnCours ? 0 : 100;
  const scorePP = ctx.isProfPrincipal ? 0 : 100;

  // Tournée : 0 si l'enseignant visite déjà un stage au même endroit, 100 si aucun à proximité
  const rayon = options.tourneeDistanceKm || 3;
  const scoreTournee = ctx.tourneeKm === undefined ? 100 : Math.min(ctx.tourneeKm / rayon, 1) * 100;

  return (poidsDuree * scoreDuree
    + poidsDistance * scoreDistance
    + poidsEquilibrage * scoreEquilibrage
    + poidsElevesEnCours * scoreElevesEnCours
    + poidsProfPrincipal * scorePP
    + poidsTournee * scoreTournee) / totalPoids;
}

/** « 3e A », « 3ème A », « 3A » et « 3 a » désignent la même classe */
function normalizeClasse(classe: string): string {
  return classe
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/g, '')
    .replace(/^(\d+)(?:eme|e)(?=[a-z0-9]+$)/, '$1');
}

/**
 * Vérifie les exclusions déclarées par l'enseignant (classe, élève ou zone).
 *
 * Une exclusion n'est jamais relâchée : elle s'applique aussi aux affectations
 * de repli, contrairement aux limites de trajet.
 */
function checkExclusions(
  enseignant: EnseignantGeoInfo,
  stage: StageGeoInfo
): { valid: boolean; reason?: string } {
  if (!enseignant.exclusions) return { valid: true };

  for (const exclusion of enseignant.exclusions) {
    if (exclusion.type === 'classe' && stage.eleveClasse
      && normalizeClasse(exclusion.value) === normalizeClasse(stage.eleveClasse)) {
      return { valid: false, reason: `Exclusion classe: ${exclusion.value}` };
    }

    if (exclusion.type === 'eleve' && exclusion.value === stage.eleveId) {
      return { valid: false, reason: `Exclusion élève: ${exclusion.reason || 'Non spécifié'}` };
    }

    if (exclusion.type === 'secteur' || exclusion.type === 'zone') {
      const addr = stage.address.toLowerCase();
      if (addr.includes(exclusion.value.toLowerCase())) {
        return { valid: false, reason: `Exclusion zone: ${exclusion.value}` };
      }
    }
  }

  return { valid: true };
}

/**
 * Contraintes qui restent valables pour une affectation de repli :
 * compatibilité option/matière et exclusions.
 */
function isEligibleForFallback(enseignant: EnseignantGeoInfo, stage: StageGeoInfo): boolean {
  if (!isEleveOptionCompatible(stage.eleveOptions, enseignant.matierePrincipale).compatible) return false;
  return checkExclusions(enseignant, stage).valid;
}

/**
 * Vérifie si un enseignant peut prendre un stage (contraintes dures)
 */
function checkHardConstraints(
  enseignant: EnseignantGeoInfo,
  stage: StageGeoInfo,
  pair: TeacherStagePair,
  detour: Detour | undefined,
  currentLoad: number,
  options: StageMatchingOptions
): { valid: boolean; reason?: string } {
  if (currentLoad >= enseignant.capacityMax) {
    return { valid: false, reason: 'Capacité maximale atteinte' };
  }

  if (!isWithinTravelLimits(pair, detour, options)) {
    if (options.dureeMaxMin && pair.durationMin > options.dureeMaxMin) {
      return { valid: false, reason: `Trajet trop long (${Math.round(pair.durationMin)} min > ${options.dureeMaxMin} min)` };
    }
    return { valid: false, reason: `Distance trop grande (${Math.round(pair.distanceKm)} km > ${options.distanceMaxKm} km)` };
  }

  const optionCheck = isEleveOptionCompatible(stage.eleveOptions, enseignant.matierePrincipale);
  if (!optionCheck.compatible) {
    return { valid: false, reason: optionCheck.reason };
  }

  return checkExclusions(enseignant, stage);
}

// ============================================================
// GROUPES - Un groupe = un lieu de stage
// ============================================================

/** Adresse comparable : casse, accents, ponctuation et espaces ignorés */
function addressKey(address: string | undefined): string {
  return normalizeAddress(address ?? '').replace(/[,-]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Un groupe par lieu de stage : même adresse (localisée ou non), ou même
 * entreprise à moins de `sameCompanyMaxKm`. Les mêmes lieux que ceux de
 * l'alerte « lieux partagés ». La proximité seule ne regroupe pas : des
 * commerces voisins sont des lieux distincts (la tournée les rapproche).
 */
function buildClusters(stages: StageGeoInfo[], sameCompanyMaxKm: number): StageCluster[] {
  return groupSamePlace(stages, sameCompanyMaxKm).map(group => ({
    id: group[0].stageId,
    stages: group,
    representative: group.find(s => s.geo) ?? group[0],
  }));
}

/**
 * Capacité, sauf pour un lieu plus grand qu'elle : il va quand même, entier,
 * à un enseignant qui n'a aucun autre stage (règle « un lieu = un enseignant »).
 */
const OVER_CAPACITY_PENALTY = 1000; // par élève au-delà de la capacité

function fitsCapacity(ens: EnseignantGeoInfo, loadWithoutUnit: number, unitSize: number): boolean {
  if (loadWithoutUnit + unitSize <= ens.capacityMax) return true;
  return ens.capacityMax > 0 && loadWithoutUnit === 0;
}

// ============================================================
// CHARGES CIBLES PONDÉRÉES PAR HEURES
// ============================================================

/**
 * Calcule la charge cible par enseignant en fonction de leurs heures 3e.
 * Si un prof a 4h et un autre 2h, le premier aura 2x plus de stages.
 */
function computeTargetLoads(
  enseignants: EnseignantGeoInfo[],
  totalStages: number,
  weightByHours: boolean
): Map<string, number> {
  const targets = new Map<string, number>();

  if (!weightByHours) {
    const avg = enseignants.length > 0 ? totalStages / enseignants.length : 0;
    for (const e of enseignants) targets.set(e.enseignantId, avg);
    return targets;
  }

  // Heures inconnues : poids 1 ; 0 heure : aucune part
  const totalHours = enseignants.reduce((sum, e) => sum + (e.heures3e ?? 1), 0);
  for (const e of enseignants) {
    const hours = e.heures3e ?? 1;
    targets.set(e.enseignantId, totalHours > 0 ? (hours / totalHours) * totalStages : 0);
  }
  return targets;
}

// ============================================================
// ÉTAT : AFFECTER / RETIRER
// ============================================================

function createState(enseignants: EnseignantGeoInfo[]): SolverState {
  const state: SolverState = { affectations: new Map(), loads: new Map(), byTeacher: new Map() };
  for (const ens of enseignants) {
    state.loads.set(ens.enseignantId, 0);
    state.byTeacher.set(ens.enseignantId, new Set());
  }
  return state;
}

function assignStages(state: SolverState, stages: StageGeoInfo[], ensId: string): void {
  const set = state.byTeacher.get(ensId) ?? new Set<string>();
  for (const s of stages) {
    state.affectations.set(s.stageId, ensId);
    set.add(s.stageId);
  }
  state.byTeacher.set(ensId, set);
  state.loads.set(ensId, (state.loads.get(ensId) || 0) + stages.length);
}

function unassignStages(state: SolverState, stages: StageGeoInfo[], ensId: string): void {
  const set = state.byTeacher.get(ensId);
  for (const s of stages) {
    state.affectations.delete(s.stageId);
    set?.delete(s.stageId);
  }
  state.loads.set(ensId, (state.loads.get(ensId) || 0) - stages.length);
}

function loadOf(state: SolverState, ensId: string): number {
  return state.loads.get(ensId) || 0;
}

// ============================================================
// SCORE D'UNE UNITÉ (un ou plusieurs stages déplacés ensemble)
// ============================================================

/**
 * Distance entre `stage` et le plus proche des stages déjà affectés à
 * l'enseignant (hors `exclude`). Indéfini s'il n'en a aucun de localisé.
 */
function nearestVisitedKm(
  state: SolverState,
  ensId: string,
  stage: StageGeoInfo,
  exclude: Set<string>,
  stageById: Map<string, StageGeoInfo>
): number | undefined {
  if (!stage.geo) return undefined;
  let best: number | undefined;
  for (const otherId of state.byTeacher.get(ensId) ?? []) {
    if (exclude.has(otherId)) continue;
    const other = stageById.get(otherId);
    if (!other?.geo) continue;
    const d = distanceBetween(stage.geo, other.geo);
    if (best === undefined || d < best) best = d;
  }
  return best;
}

function buildScoringCtx(
  ctx: SolverContext,
  stage: StageGeoInfo,
  ens: EnseignantGeoInfo,
  detour: Detour | undefined,
  tourneeKm: number | undefined
): ScoringContext {
  return {
    isEleveEnCours: isEleveEnCoursForEnseignant(stage.eleveClasse, ens.classesEnCharge),
    isProfPrincipal: !!(ens.estProfPrincipal && ens.classePP && stage.eleveClasse === ens.classePP),
    targetLoad: ctx.opts.equilibrageWeightByHours ? ctx.targetLoads.get(ens.enseignantId) : undefined,
    detour,
    tourneeKm,
  };
}

/**
 * Score total d'une unité confiée à `ens`, sa charge hors unité valant
 * `loadExcludingUnit`. Retourne null si l'enseignant ne peut pas prendre
 * TOUTE l'unité (capacité, trajet, option, exclusion).
 */
function scoreUnit(
  ctx: SolverContext,
  state: SolverState,
  ens: EnseignantGeoInfo,
  unit: StageGeoInfo[],
  loadExcludingUnit: number,
  stageById: Map<string, StageGeoInfo>
): number | null {
  if (!fitsCapacity(ens, loadExcludingUnit, unit.length)) return null;

  const exclude = new Set(unit.map(s => s.stageId));
  let total = 0;
  for (const stage of unit) {
    const pair = pairFor(ctx, stage, ens.enseignantId);
    if (!pair) return null;
    const detour = detourFor(ctx, stage, ens, pair);
    const constraints = checkHardConstraints(ens, stage, pair, detour, loadExcludingUnit, ctx.opts);
    if (!constraints.valid) return null;

    const tourneeKm = nearestVisitedKm(state, ens.enseignantId, stage, exclude, stageById);
    const scoring = buildScoringCtx(ctx, stage, ens, detour, tourneeKm);
    total += computeCandidateScore(pair, loadExcludingUnit, ctx.avgLoad, ctx.opts, scoring);
  }
  // Dépasser la capacité n'est permis que pour garder un lieu entier, et
  // seulement si aucun enseignant ne peut le prendre sans dépasser.
  return total + OVER_CAPACITY_PENALTY * Math.max(0, loadExcludingUnit + unit.length - ens.capacityMax);
}

// ============================================================
// PHASE 1 : GLOUTON PAR GROUPES
// ============================================================

/**
 * Affecte un groupe à un seul enseignant si possible. Sinon, le scinde en
 * un minimum de morceaux : à chaque tour, l'enseignant qui peut en prendre
 * le plus (puis le meilleur score) prend sa part.
 */
function assignGroupGreedy(
  ctx: SolverContext,
  state: SolverState,
  group: StageGeoInfo[],
  stageById: Map<string, StageGeoInfo>
): void {
  let remaining = [...group];

  while (remaining.length > 0) {
    // 1. Un enseignant pour tout ce qui reste ?
    let best: { ens: EnseignantGeoInfo; score: number } | null = null;
    for (const ens of ctx.enseignants) {
      const score = scoreUnit(ctx, state, ens, remaining, loadOf(state, ens.enseignantId), stageById);
      if (score !== null && (!best || score < best.score)) best = { ens, score };
    }
    if (best) {
      assignStages(state, remaining, best.ens.enseignantId);
      return;
    }
    if (remaining.length === 1) return;

    // 2. Sinon, le plus gros morceau possible
    let bestChunk: { ens: EnseignantGeoInfo; chunk: StageGeoInfo[]; perStage: number } | null = null;
    for (const ens of ctx.enseignants) {
      const load = loadOf(state, ens.enseignantId);
      const spare = ens.capacityMax - load;
      if (spare <= 0) continue;
      const eligible = remaining.filter(s => scoreUnit(ctx, state, ens, [s], load, stageById) !== null);
      const chunk = eligible.slice(0, spare);
      if (chunk.length === 0) continue;
      const score = scoreUnit(ctx, state, ens, chunk, load, stageById);
      if (score === null) continue;
      const perStage = score / chunk.length;
      if (
        !bestChunk ||
        chunk.length > bestChunk.chunk.length ||
        (chunk.length === bestChunk.chunk.length && perStage < bestChunk.perStage)
      ) {
        bestChunk = { ens, chunk, perStage };
      }
    }
    if (!bestChunk) return;

    assignStages(state, bestChunk.chunk, bestChunk.ens.enseignantId);
    const taken = new Set(bestChunk.chunk.map(s => s.stageId));
    remaining = remaining.filter(s => !taken.has(s.stageId));
  }
}

/**
 * Glouton « par regret » : à chaque tour, on place le groupe qui perdrait le
 * plus à ne pas obtenir son meilleur enseignant (écart entre le meilleur et
 * le deuxième choix). Les groupes sans alternative passent donc avant que
 * leur seul bon enseignant ne soit rempli par d'autres.
 */
function greedyAssignment(
  ctx: SolverContext,
  state: SolverState,
  stageById: Map<string, StageGeoInfo>
): void {
  const pending = new Set(ctx.clusters);
  const NO_ALTERNATIVE = 1e6;

  // Les lieux plus grands que la plus petite capacité passent d'abord, du
  // plus gros au plus petit : ils ne tiennent entiers que chez un enseignant
  // encore vide (ou de grande capacité), qu'il faut leur garder.
  const capacities = ctx.enseignants.map(e => e.capacityMax).filter(c => c > 0);
  const smallestCapacity = capacities.length > 0 ? Math.min(...capacities) : 0;
  const bigPlaces = ctx.clusters
    .filter(c => c.stages.length > smallestCapacity)
    .sort((a, b) => b.stages.length - a.stages.length);
  for (const cluster of bigPlaces) {
    let best: { ens: EnseignantGeoInfo; score: number } | null = null;
    for (const ens of ctx.enseignants) {
      const score = scoreUnit(ctx, state, ens, cluster.stages, loadOf(state, ens.enseignantId), stageById);
      if (score !== null && (!best || score < best.score)) best = { ens, score };
    }
    if (!best) continue; // personne ne peut le prendre entier : traité plus bas
    assignStages(state, cluster.stages, best.ens.enseignantId);
    pending.delete(cluster);
  }

  while (pending.size > 0) {
    let pick: { cluster: StageCluster; ens: EnseignantGeoInfo; regret: number } | null = null;
    const noWholeOption: StageCluster[] = [];

    for (const cluster of pending) {
      let best: { ens: EnseignantGeoInfo; score: number } | null = null;
      let second = Infinity;
      for (const ens of ctx.enseignants) {
        const score = scoreUnit(ctx, state, ens, cluster.stages, loadOf(state, ens.enseignantId), stageById);
        if (score === null) continue;
        if (!best || score < best.score) {
          if (best) second = best.score;
          best = { ens, score };
        } else if (score < second) {
          second = score;
        }
      }
      if (!best) {
        noWholeOption.push(cluster);
        continue;
      }
      const regret = second === Infinity ? NO_ALTERNATIVE + best.score : second - best.score;
      if (!pick || regret > pick.regret) pick = { cluster, ens: best.ens, regret };
    }

    // Groupes qu'aucun enseignant ne peut prendre en entier : on les scinde
    // au mieux tout de suite, avant que les places ne disparaissent
    for (const cluster of noWholeOption) {
      assignGroupGreedy(ctx, state, cluster.stages, stageById);
      pending.delete(cluster);
    }
    if (noWholeOption.length > 0) continue;
    if (!pick) break;

    assignStages(state, pick.cluster.stages, pick.ens.enseignantId);
    pending.delete(pick.cluster);
  }
}

// ============================================================
// PHASE 2 : RECHERCHE LOCALE (déplacements de groupes entiers)
// ============================================================

/**
 * Unités déplaçables : les stages d'un même groupe affectés au même enseignant.
 */
function currentUnits(ctx: SolverContext, state: SolverState): StageGeoInfo[][] {
  const units: StageGeoInfo[][] = [];
  for (const cluster of ctx.clusters) {
    const byEns = new Map<string, StageGeoInfo[]>();
    for (const s of cluster.stages) {
      const ensId = state.affectations.get(s.stageId);
      if (!ensId) continue;
      const list = byEns.get(ensId) ?? [];
      list.push(s);
      byEns.set(ensId, list);
    }
    units.push(...byEns.values());
  }
  return units;
}

function localSearch(
  ctx: SolverContext,
  state: SolverState,
  stageById: Map<string, StageGeoInfo>
): void {
  const maxIterations = ctx.opts.maxIterations || 50;
  const timeoutMs = ctx.opts.localSearchTimeoutMs || 3000;
  const startTime = performance.now();
  let improved = true;
  let iterations = 0;

  while (improved && iterations < maxIterations) {
    if (performance.now() - startTime > timeoutMs) {
      if (ctx.opts.verbose) {
        console.log(`[StageSolver] Local search timeout après ${iterations} itérations`);
      }
      break;
    }

    improved = false;
    iterations++;

    for (const unit of currentUnits(ctx, state)) {
      const currentEnsId = state.affectations.get(unit[0].stageId);
      if (!currentEnsId) continue;
      const currentEns = ctx.ensById.get(currentEnsId);
      if (!currentEns) continue;

      const currentScore = scoreUnit(
        ctx, state, currentEns, unit, loadOf(state, currentEnsId) - unit.length, stageById
      ) ?? Infinity;

      for (const ens of ctx.enseignants) {
        if (ens.enseignantId === currentEnsId) continue;
        const newScore = scoreUnit(ctx, state, ens, unit, loadOf(state, ens.enseignantId), stageById);
        if (newScore === null) continue;

        if (newScore < currentScore - 1 && keepsMinimum(ctx, state, currentEnsId, -unit.length)) {
          unassignStages(state, unit, currentEnsId);
          assignStages(state, unit, ens.enseignantId);
          improved = true;
          break;
        }
      }
    }

    // Plus aucun déplacement utile : on essaie d'échanger deux unités entre
    // deux enseignants (utile quand les bons enseignants sont pleins)
    if (!improved && performance.now() - startTime <= timeoutMs) {
      improved = trySwaps(ctx, state, stageById);
    }
  }

  if (ctx.opts.verbose) {
    console.log(`[StageSolver] Local search: ${iterations} iterations`);
  }
}

/**
 * Cherche un échange améliorant entre deux unités de deux enseignants
 * différents ; applique le premier trouvé.
 */
function trySwaps(
  ctx: SolverContext,
  state: SolverState,
  stageById: Map<string, StageGeoInfo>
): boolean {
  const units = currentUnits(ctx, state);
  const unitsByEns = new Map<string, StageGeoInfo[][]>();
  for (const u of units) {
    const id = state.affectations.get(u[0].stageId)!;
    unitsByEns.set(id, [...(unitsByEns.get(id) ?? []), u]);
  }

  for (const u of units) {
    const idA = state.affectations.get(u[0].stageId)!;
    const ensA = ctx.ensById.get(idA);
    if (!ensA) continue;

    for (const ensB of ctx.enseignants) {
      const idB = ensB.enseignantId;
      if (idB === idA) continue;
      // Filtre rapide : B doit pouvoir encadrer U (hors capacité)
      if (scoreUnit(ctx, state, { ...ensB, capacityMax: Infinity }, u, 0, stageById) === null) continue;

      for (const v of unitsByEns.get(idB) ?? []) {
        const loadA = loadOf(state, idA);
        const loadB = loadOf(state, idB);
        if (!fitsCapacity(ensA, loadA - u.length, v.length)) continue;
        if (!fitsCapacity(ensB, loadB - v.length, u.length)) continue;
        if (!keepsMinimum(ctx, state, idA, v.length - u.length)) continue;
        if (!keepsMinimum(ctx, state, idB, u.length - v.length)) continue;

        const current =
          (scoreUnit(ctx, state, ensA, u, loadA - u.length, stageById) ?? Infinity) +
          (scoreUnit(ctx, state, ensB, v, loadB - v.length, stageById) ?? Infinity);

        unassignStages(state, u, idA);
        unassignStages(state, v, idB);
        const uToB = scoreUnit(ctx, state, ensB, u, loadOf(state, idB), stageById);
        const vToA = scoreUnit(ctx, state, ensA, v, loadOf(state, idA), stageById);

        if (uToB !== null && vToA !== null && uToB + vToA < current - 1) {
          assignStages(state, u, idB);
          assignStages(state, v, idA);
          return true;
        }
        assignStages(state, u, idA);
        assignStages(state, v, idB);
      }
    }
  }
  return false;
}

// ============================================================
// MINIMUM PAR ENSEIGNANT
// ============================================================

/**
 * Minimum de stages par enseignant : `chargeMinRatio` × sa charge cible,
 * arrondi à l'inférieur et borné par sa capacité.
 */
function computeMinLoads(
  enseignants: EnseignantGeoInfo[],
  targetLoads: Map<string, number>,
  ratio: number
): Map<string, number> {
  const mins = new Map<string, number>();
  for (const e of enseignants) {
    const target = targetLoads.get(e.enseignantId) ?? 0;
    mins.set(e.enseignantId, Math.min(e.capacityMax, Math.floor(target * ratio)));
  }
  return mins;
}

/**
 * Un changement de charge `delta` est accepté s'il ne fait pas passer
 * l'enseignant sous son minimum (ou s'il y était déjà et ne descend pas).
 */
function keepsMinimum(ctx: SolverContext, state: SolverState, ensId: string, delta: number): boolean {
  if (!ctx.minActive || delta >= 0) return true;
  const min = ctx.minLoads.get(ensId) ?? 0;
  return loadOf(state, ensId) + delta >= min;
}

type UnitMove = { unit: StageGeoInfo[]; from: string; to: string };

/** Nombre maximal de parts déplacées en chaîne pour combler un minimum. */
const MAX_CHAIN_MOVES = 4;

/**
 * Chaîne d'échanges la moins coûteuse qui fait gagner une part entière à T
 * sans faire passer personne d'autre sous son minimum : T prend une part à
 * A ; si A tombe sous son minimum, A reprend une part à B ; si B y tombe,
 * B reprend une part à C… jusqu'à MAX_CHAIN_MOVES parts, chaque enseignant
 * une seule fois. Recherche en largeur, la meilleure chaîne partielle par
 * enseignant à chaque profondeur.
 */
function findMinimumChain(
  ctx: SolverContext,
  state: SolverState,
  ensT: EnseignantGeoInfo,
  stageById: Map<string, StageGeoInfo>
): UnitMove[] | null {
  const minOf = (id: string) => ctx.minLoads.get(id) ?? 0;
  const units = currentUnits(ctx, state);
  type Partial = {
    ens: EnseignantGeoInfo;
    /** Charge de l'enseignant une fois sa part cédée (T : sa charge actuelle). */
    load: number;
    moves: UnitMove[];
    cost: number;
    visited: Set<string>;
  };
  let frontier: Partial[] = [{
    ens: ensT,
    load: loadOf(state, ensT.enseignantId),
    moves: [],
    cost: 0,
    visited: new Set([ensT.enseignantId]),
  }];
  let best: { moves: UnitMove[]; cost: number } | null = null;

  for (let depth = 0; depth < MAX_CHAIN_MOVES && frontier.length > 0; depth++) {
    const next = new Map<string, Partial>();
    for (const p of frontier) {
      const idX = p.ens.enseignantId;
      for (const unit of units) {
        const idY = state.affectations.get(unit[0].stageId);
        if (!idY || p.visited.has(idY)) continue;
        // Un maillon intermédiaire doit retrouver son minimum avec cette part
        if (p.moves.length > 0 && p.load + unit.length < minOf(idX)) continue;
        const ensY = ctx.ensById.get(idY);
        if (!ensY) continue;
        const toX = scoreUnit(ctx, state, p.ens, unit, p.load, stageById);
        if (toX === null) continue;
        const loadY = loadOf(state, idY) - unit.length;
        const atY = scoreUnit(ctx, state, ensY, unit, loadY, stageById) ?? 0;
        const cost = p.cost + toX - atY;
        const moves = [...p.moves, { unit, from: idY, to: idX }];
        if (loadY >= minOf(idY)) {
          if (!best || cost < best.cost) best = { moves, cost };
          continue;
        }
        const prev = next.get(idY);
        if (!prev || cost < prev.cost) {
          next.set(idY, { ens: ensY, load: loadY, moves, cost, visited: new Set([...p.visited, idY]) });
        }
      }
    }
    frontier = [...next.values()];
  }
  return best?.moves ?? null;
}

/**
 * Rééquilibrage : tant qu'un enseignant T est sous son minimum, il reprend
 * EN ENTIER la part d'un lieu tenue par un autre enseignant A, celle dont le
 * transfert coûte le moins (score chez T − score chez A).
 *
 * Si A passerait lui-même sous son minimum, il se complète en reprenant à
 * son tour une part entière ailleurs, et ainsi de suite (voir
 * `findMinimumChain`).
 *
 * Seules des parts entières changent de main : le nombre d'enseignants sur
 * un lieu n'augmente jamais pour atteindre un minimum. « Un lieu = un
 * enseignant » passe avant le minimum ; un enseignant peut donc rester sous
 * son minimum si aucune part entière ne peut lui revenir.
 */
function enforceMinimumLoads(
  ctx: SolverContext,
  state: SolverState,
  stageById: Map<string, StageGeoInfo>
): number {
  let moves = 0;
  const stuck = new Set<string>();
  const minOf = (id: string) => ctx.minLoads.get(id) ?? 0;

  for (;;) {
    const deficient = ctx.enseignants
      .filter(e => !stuck.has(e.enseignantId) && loadOf(state, e.enseignantId) < minOf(e.enseignantId))
      .sort((a, b) =>
        (loadOf(state, a.enseignantId) - minOf(a.enseignantId)) -
        (loadOf(state, b.enseignantId) - minOf(b.enseignantId))
      );
    if (deficient.length === 0) break;

    const ensT = deficient[0];
    const idT = ensT.enseignantId;
    const best = findMinimumChain(ctx, state, ensT, stageById);

    if (!best) {
      stuck.add(idT);
      continue;
    }
    for (const m of best) {
      unassignStages(state, m.unit, m.from);
      assignStages(state, m.unit, m.to);
    }
    moves++;
  }

  return moves;
}

// ============================================================
// REGROUPER LES LIEUX ENCORE PARTAGÉS
// ============================================================

/**
 * Un lieu partagé entre plusieurs enseignants est regroupé dès que les
 * contraintes dures le permettent, même si le détour total augmente : « un
 * lieu = un enseignant » est la règle prioritaire. Trois façons de retirer
 * un enseignant du lieu, la moins coûteuse l'emporte :
 * 1. un autre enseignant du lieu reprend sa part directement ;
 * 2. idem, après avoir cédé à un troisième enseignant un de ses stages situé
 *    ailleurs, pour faire de la place ;
 * 3. un enseignant reprend le lieu en entier (deux enseignants ou plus en moins).
 * Le minimum par enseignant reste respecté.
 */
function consolidatePlaces(
  ctx: SolverContext,
  state: SolverState,
  stageById: Map<string, StageGeoInfo>
): number {
  let merges = 0;

  for (const cluster of ctx.clusters) {
    for (;;) {
      const parts = new Map<string, StageGeoInfo[]>();
      for (const s of cluster.stages) {
        const id = state.affectations.get(s.stageId);
        if (id) parts.set(id, [...(parts.get(id) ?? []), s]);
      }
      if (parts.size <= 1) break;

      type Move = { unit: StageGeoInfo[]; from: string; to: string };
      let best: { moves: Move[]; cost: number } | null = null;
      const consider = (moves: Move[], cost: number) => {
        if (!best || cost < best.cost) best = { moves, cost };
      };
      const scoreAt = (id: string, unit: StageGeoInfo[]) =>
        scoreUnit(ctx, state, ctx.ensById.get(id)!, unit, loadOf(state, id) - unit.length, stageById) ?? 0;

      // 1 et 2 : un enseignant du lieu reprend la part d'un autre
      for (const [idS, partS] of parts) {
        if (!keepsMinimum(ctx, state, idS, -partS.length)) continue;
        const atS = scoreAt(idS, partS);
        for (const idR of parts.keys()) {
          if (idR === idS) continue;
          const ensR = ctx.ensById.get(idR)!;
          const direct = scoreUnit(ctx, state, ensR, partS, loadOf(state, idR), stageById);
          if (direct !== null) {
            consider([{ unit: partS, from: idS, to: idR }], direct - atS);
            continue;
          }
          // Faire de la place chez R : une de ses parts ailleurs part chez C
          const inCluster = new Set(cluster.stages.map(s => s.stageId));
          for (const v of currentUnits(ctx, state)) {
            if (state.affectations.get(v[0].stageId) !== idR || inCluster.has(v[0].stageId)) continue;
            if (!fitsCapacity(ensR, loadOf(state, idR) - v.length, partS.length)) continue;
            if (!keepsMinimum(ctx, state, idR, partS.length - v.length)) continue;
            const atR = scoreAt(idR, v);
            unassignStages(state, v, idR);
            const toR = scoreUnit(ctx, state, ensR, partS, loadOf(state, idR), stageById);
            if (toR !== null) {
              for (const ensC of ctx.enseignants) {
                const idC = ensC.enseignantId;
                if (idC === idR || idC === idS) continue;
                const toC = scoreUnit(ctx, state, ensC, v, loadOf(state, idC), stageById);
                if (toC === null) continue;
                consider(
                  [{ unit: v, from: idR, to: idC }, { unit: partS, from: idS, to: idR }],
                  toR - atS + toC - atR
                );
              }
            }
            assignStages(state, v, idR);
          }
        }
      }

      // 3 : un seul enseignant reprend tout le lieu
      const all = [...parts.values()].flat();
      if ([...parts].every(([id, part]) => keepsMinimum(ctx, state, id, -part.length))) {
        const current = [...parts].reduce((sum, [id, part]) => sum + scoreAt(id, part), 0);
        for (const [id, part] of parts) unassignStages(state, part, id);
        for (const ensE of ctx.enseignants) {
          const toE = scoreUnit(ctx, state, ensE, all, loadOf(state, ensE.enseignantId), stageById);
          if (toE === null) continue;
          consider(
            [...parts].map(([id, part]) => ({ unit: part, from: id, to: ensE.enseignantId })),
            toE - current
          );
        }
        for (const [id, part] of parts) assignStages(state, part, id);
      }

      const chosen = best as { moves: Move[]; cost: number } | null;
      if (!chosen) break;
      // Retirer d'abord toutes les parts déplacées, puis les affecter
      for (const m of chosen.moves) unassignStages(state, m.unit, m.from);
      for (const m of chosen.moves) assignStages(state, m.unit, m.to);
      merges++;
    }
  }

  return merges;
}

// ============================================================
// PLACER LES STAGES RESTÉS LIBRES (chaînes d'éjection)
// ============================================================

/**
 * Trouve la place la moins coûteuse pour `unit` : directement chez un
 * enseignant qui a de la place, ou en libérant une place chez un enseignant
 * plein (une de ses unités part chez un troisième qui a de la place).
 * Applique la meilleure option et retourne true, sinon false.
 */
function insertWithEjection(
  ctx: SolverContext,
  state: SolverState,
  unit: StageGeoInfo[],
  unitsByEns: Map<string, StageGeoInfo[][]>,
  stageById: Map<string, StageGeoInfo>
): boolean {
  let best: { cost: number; apply: () => void } | null = null;

  for (const ensB of ctx.enseignants) {
    const idB = ensB.enseignantId;
    if (scoreUnit(ctx, state, { ...ensB, capacityMax: Infinity }, unit, 0, stageById) === null) continue;

    const direct = scoreUnit(ctx, state, ensB, unit, loadOf(state, idB), stageById);
    if (direct !== null) {
      if (!best || direct < best.cost) best = { cost: direct, apply: () => assignStages(state, unit, idB) };
      continue;
    }

    for (const v of unitsByEns.get(idB) ?? []) {
      if (!fitsCapacity(ensB, loadOf(state, idB) - v.length, unit.length)) continue;
      if (!keepsMinimum(ctx, state, idB, unit.length - v.length)) continue;
      const vCurrent = scoreUnit(ctx, state, ensB, v, loadOf(state, idB) - v.length, stageById) ?? 0;

      for (const ensC of ctx.enseignants) {
        const idC = ensC.enseignantId;
        if (idC === idB) continue;
        const vToC = scoreUnit(ctx, state, ensC, v, loadOf(state, idC), stageById);
        if (vToC === null) continue;

        unassignStages(state, v, idB);
        const uToB = scoreUnit(ctx, state, ensB, unit, loadOf(state, idB), stageById);
        assignStages(state, v, idB);
        if (uToB === null) continue;

        const cost = uToB + vToC - vCurrent;
        if (!best || cost < best.cost) {
          best = {
            cost,
            apply: () => {
              unassignStages(state, v, idB);
              assignStages(state, v, idC);
              assignStages(state, unit, idB);
            },
          };
        }
      }
    }
  }

  if (!best) return false;
  best.apply();
  return true;
}

/**
 * Reprend les stages que le glouton n'a pas pu placer, groupe par groupe
 * (puis stage par stage si le groupe entier ne trouve pas de place).
 */
function placeUnassigned(
  ctx: SolverContext,
  state: SolverState,
  stageById: Map<string, StageGeoInfo>
): number {
  let placed = 0;
  for (const cluster of ctx.clusters) {
    const remaining = cluster.stages.filter(s => !state.affectations.has(s.stageId));
    if (remaining.length === 0) continue;

    const attempts = remaining.length > 1 ? [remaining, ...remaining.map(s => [s])] : [remaining];
    for (const unit of attempts) {
      if (unit.some(s => state.affectations.has(s.stageId))) continue;
      const unitsByEns = new Map<string, StageGeoInfo[][]>();
      for (const u of currentUnits(ctx, state)) {
        const id = state.affectations.get(u[0].stageId)!;
        unitsByEns.set(id, [...(unitsByEns.get(id) ?? []), u]);
      }
      if (insertWithEjection(ctx, state, unit, unitsByEns, stageById)) placed += unit.length;
    }
  }
  return placed;
}

// ============================================================
// PHASES 3-4 : REPLIS (en gardant les groupes ensemble)
// ============================================================

/**
 * Affecte les stages encore libres, groupe par groupe, à un enseignant qui
 * peut prendre TOUT ce qui reste du groupe (le premier selon `rank`).
 */
function assignRemainingWhole(
  ctx: SolverContext,
  state: SolverState,
  clusters: StageCluster[],
  isCandidate: (ens: EnseignantGeoInfo, stage: StageGeoInfo) => boolean,
  rank: (a: EnseignantGeoInfo, b: EnseignantGeoInfo, stage: StageGeoInfo) => number,
  allowOverflow: boolean
): number {
  let count = 0;
  for (const cluster of clusters) {
    const remaining = cluster.stages.filter(s => !state.affectations.has(s.stageId));
    if (remaining.length === 0) continue;

    const overflows = (e: EnseignantGeoInfo) =>
      Number(loadOf(state, e.enseignantId) + remaining.length > e.capacityMax);
    const whole = ctx.enseignants
      .filter(e =>
        (allowOverflow || !overflows(e)) &&
        fitsCapacity(e, loadOf(state, e.enseignantId), remaining.length) &&
        remaining.every(s => isCandidate(e, s))
      )
      // Dépasser sa capacité (lieu trop gros) seulement si personne n'a la place
      .sort((a, b) => overflows(a) - overflows(b) || rank(a, b, cluster.representative));
    if (whole.length > 0) {
      assignStages(state, remaining, whole[0].enseignantId);
      count += remaining.length;
    }
  }
  return count;
}

/**
 * Dernier recours pour un groupe que personne ne peut prendre en entier :
 * stage par stage, en préférant l'enseignant qui a déjà un stage du groupe,
 * puis celui qui peut en absorber le plus (le moins de morceaux possible).
 */
function assignRemainingSplit(
  ctx: SolverContext,
  state: SolverState,
  isCandidate: (ens: EnseignantGeoInfo, stage: StageGeoInfo) => boolean
): number {
  let count = 0;
  for (const cluster of ctx.clusters) {
    for (const stage of cluster.stages) {
      if (state.affectations.has(stage.stageId)) continue;
      const holders = new Set(
        cluster.stages.map(s => state.affectations.get(s.stageId)).filter((id): id is string => !!id)
      );
      const spare = (e: EnseignantGeoInfo) => e.capacityMax - loadOf(state, e.enseignantId);
      const candidats = ctx.enseignants
        .filter(e => spare(e) > 0 && isCandidate(e, stage))
        .sort((a, b) =>
          Number(holders.has(b.enseignantId)) - Number(holders.has(a.enseignantId)) ||
          spare(b) - spare(a) ||
          loadOf(state, a.enseignantId) - loadOf(state, b.enseignantId)
        );
      if (candidats.length > 0) {
        assignStages(state, [stage], candidats[0].enseignantId);
        count++;
      }
    }
  }
  return count;
}

/**
 * Repli collège : groupes libres confiés EN ENTIER à un enseignant dont le
 * domicile est dans la même direction depuis le collège (cône), le moindre
 * détour d'abord. Un groupe qu'aucun enseignant du cône ne peut prendre en
 * entier passe au repli final, qui tente encore de le garder entier.
 */
function fallbackCollegeAssignment(ctx: SolverContext, state: SolverState): number {
  const college = ctx.opts.collegeGeo;
  if (!college || ctx.opts.fallbackCollegeActif === false) return 0;
  const maxAngleDeg = ctx.opts.fallbackAngleMaxDeg ?? 45;

  // Groupes les plus proches du collège d'abord
  const clusters = ctx.clusters
    .filter(c => c.representative.geo)
    .sort((a, b) =>
      distanceBetween(college, a.representative.geo!) - distanceBetween(college, b.representative.geo!)
    );

  const count = assignRemainingWhole(
    ctx, state, clusters,
    (ens, stage) => {
      const geo = clusterGeo(ctx, stage);
      return !!ens.homeGeo && !!geo &&
        isEligibleForFallback(ens, stage) &&
        isInDirectionalCone(college, ens.homeGeo, geo, maxAngleDeg);
    },
    (a, b, stage) => {
      const da = estimateDetourKm(college, a.homeGeo!, stage.geo!);
      const db = estimateDetourKm(college, b.homeGeo!, stage.geo!);
      if (Math.abs(da - db) > 0.5) return da - db;
      return (b.capacityMax - loadOf(state, b.enseignantId)) - (a.capacityMax - loadOf(state, a.enseignantId));
    },
    false // dépasser une capacité : seulement au repli final, qui voit tous les enseignants
  );

  if (ctx.opts.verbose) {
    console.log(`[StageSolver] Fallback collège: ${count} affectations`);
  }
  return count;
}

/**
 * Repli final : groupes restants confiés en entier à l'enseignant le moins
 * chargé qui peut tout prendre ; sinon scindés en un minimum de morceaux.
 */
function fallbackRandomAssignment(ctx: SolverContext, state: SolverState): number {
  const eligible = (ens: EnseignantGeoInfo, stage: StageGeoInfo) => isEligibleForFallback(ens, stage);
  const count =
    assignRemainingWhole(
      ctx, state, ctx.clusters, eligible,
      (a, b) => loadOf(state, a.enseignantId) - loadOf(state, b.enseignantId),
      true
    ) + assignRemainingSplit(ctx, state, eligible);

  if (ctx.opts.verbose) {
    console.log(`[StageSolver] Fallback aléatoire: ${count} affectations`);
  }
  return count;
}

// ============================================================
// SOLVER PRINCIPAL
// ============================================================

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * Résout l'affectation des stages aux enseignants
 */
export function solveStageMatching(
  stages: StageGeoInfo[],
  enseignants: EnseignantGeoInfo[],
  pairs: TeacherStagePair[],
  options: Partial<StageMatchingOptions> = {}
): StageMatchingResult {
  const startTime = Date.now();
  const opts: StageMatchingOptions = { ...DEFAULT_STAGE_MATCHING_OPTIONS, ...options };

  if (opts.verbose) {
    console.log(`[StageSolver] Démarrage: ${stages.length} stages, ${enseignants.length} enseignants, ${pairs.length} paires`);
  }

  const clusters = buildClusters(stages, opts.clusterDistanceKm ?? 1);
  const clusterOf = new Map<string, StageCluster>();
  for (const c of clusters) for (const s of c.stages) clusterOf.set(s.stageId, c);

  const ctx: SolverContext = {
    opts,
    enseignants,
    ensById: new Map(enseignants.map(e => [e.enseignantId, e])),
    pairsMap: buildRoutePairsMap(pairs),
    detourCache: new Map(),
    clusters,
    clusterOf,
    targetLoads: computeTargetLoads(enseignants, stages.length, !!opts.equilibrageWeightByHours),
    avgLoad: enseignants.length > 0 ? stages.length / enseignants.length : 0,
    minLoads: new Map(),
    minActive: false,
  };
  ctx.minLoads = computeMinLoads(enseignants, ctx.targetLoads, opts.chargeMinRatio ?? 0);
  const stageById = new Map(stages.map(s => [s.stageId, s]));

  if (opts.verbose && clusters.length < stages.length) {
    console.log(`[StageSolver] Groupes: ${stages.length} stages → ${clusters.length} lieux`);
  }

  const state = createState(enseignants);

  // Phase 1 : glouton par groupes
  greedyAssignment(ctx, state, stageById);
  if (opts.verbose) {
    console.log(`[StageSolver] Après glouton: ${state.affectations.size}/${stages.length} affectés`);
  }

  // Phase 2 : stages restés libres (on libère une place si besoin), puis recherche locale
  placeUnassigned(ctx, state, stageById);
  if (opts.useLocalSearch) {
    localSearch(ctx, state, stageById);
  }

  // Phase 2 bis : minimum par enseignant, puis recherche locale qui le respecte
  ctx.minActive = true;
  if (enforceMinimumLoads(ctx, state, stageById) > 0 && opts.useLocalSearch) {
    localSearch(ctx, state, stageById);
  }
  placeUnassigned(ctx, state, stageById);

  // Phase 2 ter : regrouper les lieux encore partagés (règle prioritaire)
  if (consolidatePlaces(ctx, state, stageById) > 0 && opts.useLocalSearch) {
    localSearch(ctx, state, stageById);
  }

  // Phase 3 : repli collège (direction du domicile)
  const affectationsAvantFallback = new Set(state.affectations.keys());
  if (opts.collegeGeo) {
    fallbackCollegeAssignment(ctx, state);
  }
  const affectationsApresCollegeFallback = new Set(state.affectations.keys());

  // Phase 4 : repli final par équilibrage
  fallbackRandomAssignment(ctx, state);

  // ----- Résultat -----
  const affectations: StageAffectationResult[] = [];
  const nonAffectes: Array<{ stageId: string; eleveId: string; raisons: string[] }> = [];

  let dureeTotale = 0;
  let distanceTotale = 0;
  let detourTotal = 0;
  let detourCount = 0;
  let normalCount = 0;

  for (const stage of stages) {
    const enseignantId = state.affectations.get(stage.stageId);

    if (enseignantId) {
      const ens = ctx.ensById.get(enseignantId);
      if (!ens) continue;
      const pair = pairFor(ctx, stage, enseignantId);
      const detour = pair ? detourFor(ctx, stage, ens, pair) : undefined;
      const isNormalAffectation = affectationsAvantFallback.has(stage.stageId);
      const isFallbackCollege = !isNormalAffectation && affectationsApresCollegeFallback.has(stage.stageId);

      if (pair && isNormalAffectation) {
        normalCount++;
        dureeTotale += pair.durationMin;
        distanceTotale += pair.distanceKm;
        if (detour) {
          detourTotal += detour.detourMin;
          detourCount++;
        }

        const tourneeKm = nearestVisitedKm(state, enseignantId, stage, new Set([stage.stageId]), stageById);
        const scoring = buildScoringCtx(ctx, stage, ens, detour, tourneeKm);
        const detourTxt = detour ? ` · détour ${Math.round(detour.detourMin)} min` : '';

        affectations.push({
          stageId: stage.stageId,
          eleveId: stage.eleveId,
          enseignantId,
          distanceKm: pair.distanceKm,
          durationMin: pair.durationMin,
          detourMin: detour ? round1(detour.detourMin) : undefined,
          detourKm: detour ? round1(detour.detourKm) : undefined,
          score: computeCandidateScore(pair, loadOf(state, enseignantId), ctx.avgLoad, opts, scoring),
          explication: `${ens.prenom} ${ens.nom} - Trajet: ${Math.round(pair.distanceKm)}km, ${Math.round(pair.durationMin)}min${detourTxt}`,
        });
      } else if (isFallbackCollege && opts.collegeGeo && clusterGeo(ctx, stage)) {
        const distanceFromCollege = distanceBetween(opts.collegeGeo, clusterGeo(ctx, stage)!);
        affectations.push({
          stageId: stage.stageId,
          eleveId: stage.eleveId,
          enseignantId,
          distanceKm: round1(distanceFromCollege),
          durationMin: 0, // Non pertinent pour ce repli
          score: 80,      // Score élevé = moins bon (repli)
          explication: `${ens.prenom} ${ens.nom} - 📍 Proche collège (${Math.round(distanceFromCollege)}km)`,
        });
      } else {
        // Repli par équilibrage (dernier recours). Branche volontairement
        // inconditionnelle : un stage affecté figure toujours dans le résultat.
        const horsLimite = pair ? !isWithinTravelLimits(pair, detour, opts) : false;
        const detail = !pair
          ? 'trajet inconnu'
          : `${Math.round(pair.distanceKm)}km, ${Math.round(pair.durationMin)}min${horsLimite ? ' — hors limite de trajet' : ''}`;

        affectations.push({
          stageId: stage.stageId,
          eleveId: stage.eleveId,
          enseignantId,
          distanceKm: pair ? pair.distanceKm : 0,
          durationMin: pair ? pair.durationMin : 0,
          score: 95,
          explication: `${ens.prenom} ${ens.nom} - 🎲 Affectation équilibrée (${detail})`,
        });
      }
    } else {
      const raisons: string[] = [];
      let hasCandidates = false;

      for (const ens of enseignants) {
        const pair = pairFor(ctx, stage, ens.enseignantId);
        if (!pair) continue;
        hasCandidates = true;
        const detour = detourFor(ctx, stage, ens, pair);
        const constraints = checkHardConstraints(ens, stage, pair, detour, loadOf(state, ens.enseignantId), opts);
        if (!constraints.valid && constraints.reason && !raisons.includes(constraints.reason)) {
          raisons.push(constraints.reason);
        }
      }

      if (!hasCandidates) raisons.push('Aucun trajet calculé pour ce stage');
      if (raisons.length === 0) raisons.push('Tous les enseignants ont atteint leur capacité maximale');

      nonAffectes.push({ stageId: stage.stageId, eleveId: stage.eleveId, raisons });
    }
  }

  // Statistiques
  const chargeParEnseignant: Record<string, number> = {};
  for (const [ensId, load] of state.loads) {
    chargeParEnseignant[ensId] = load;
  }

  const loads = Array.from(state.loads.values());
  const avgLoad = loads.length > 0 ? loads.reduce((a, b) => a + b, 0) / loads.length : 0;
  const variance = loads.length > 0
    ? loads.reduce((sum, l) => sum + Math.pow(l - avgLoad, 2), 0) / loads.length
    : 0;

  const groupesScindes = clusters.filter(c => {
    const ids = new Set(c.stages.map(s => state.affectations.get(s.stageId)).filter(Boolean));
    return ids.size > 1;
  }).length;

  const result: StageMatchingResult = {
    affectations,
    nonAffectes,
    stats: {
      totalStages: stages.length,
      totalAffectes: affectations.length,
      totalNonAffectes: nonAffectes.length,
      dureeTotaleMin: dureeTotale,
      // Moyennes sur les affectations normales : les replis n'entrent pas dans les totaux
      dureeMoyenneMin: normalCount > 0 ? dureeTotale / normalCount : 0,
      distanceTotaleKm: distanceTotale,
      distanceMoyenneKm: normalCount > 0 ? distanceTotale / normalCount : 0,
      detourMoyenMin: detourCount > 0 ? detourTotal / detourCount : undefined,
      groupesScindes,
      chargeParEnseignant,
      ecartTypeCharge: Math.sqrt(variance),
    },
    tempsCalculMs: Date.now() - startTime,
  };

  if (opts.verbose) {
    console.log(`[StageSolver] Terminé en ${result.tempsCalculMs}ms`);
    console.log(`[StageSolver] ${affectations.length} affectés, ${nonAffectes.length} non affectés, ${groupesScindes} lieu(x) partagé(s)`);
    console.log(`[StageSolver] Durée moyenne: ${Math.round(result.stats.dureeMoyenneMin)}min, Distance moyenne: ${Math.round(result.stats.distanceMoyenneKm)}km`);
  }

  return result;
}

// ============================================================
// LIEUX PARTAGÉS (affichage du résultat)
// ============================================================

export interface SharedStagePlace {
  /** Stages du lieu : même entreprise ou même adresse */
  stages: StageGeoInfo[];
  /** Répartition du lieu par enseignant, la plus grosse part d'abord */
  parEnseignant: Array<{ enseignantId: string; stages: StageGeoInfo[] }>;
}

const FORMES_JURIDIQUES = /\b(sarl|sasu|sas|eurl|sa|sci|ste|societe|ets|etablissements?)\b/g;

/** Nom d'entreprise comparable : « S.A.R.L. Boulangerie Frat » → « boulangerie frat ». */
function companyKey(name: string | undefined): string {
  return (name ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(FORMES_JURIDIQUES, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Regroupe les stages qui sont au même endroit : même adresse (normalisée),
 * ou même entreprise à moins de `sameCompanyMaxKm` (adresse écrite
 * autrement). Deux entreprises voisines restent deux lieux : la proximité
 * seule ne suffit pas (zone commerciale, rue commerçante).
 */
function groupSamePlace(stages: StageGeoInfo[], sameCompanyMaxKm: number): StageGeoInfo[][] {
  const parent = stages.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (i: number, j: number) => { parent[find(i)] = find(j); };

  const addresses = stages.map(st => addressKey(st.address));
  const companies = stages.map(st => companyKey(st.nomEntreprise));
  for (let i = 0; i < stages.length; i++) {
    for (let j = i + 1; j < stages.length; j++) {
      if (addresses[i] && addresses[i] === addresses[j]) {
        union(i, j);
        continue;
      }
      const gi = stages[i].geo;
      const gj = stages[j].geo;
      if (companies[i] && companies[i] === companies[j] && gi && gj && distanceBetween(gi, gj) <= sameCompanyMaxKm) {
        union(i, j);
      }
    }
  }

  const groups = new Map<number, StageGeoInfo[]>();
  stages.forEach((st, i) => {
    const root = find(i);
    groups.set(root, [...(groups.get(root) ?? []), st]);
  });
  return [...groups.values()];
}

/**
 * Lieux de stage dont les élèves sont suivis par plusieurs enseignants.
 * Un lieu, c'est une même entreprise ou une même adresse : des entreprises
 * voisines ne sont pas « le même lieu », même si l'algorithme les regroupe
 * pour les tournées. Seuls les stages affectés comptent.
 */
export function findSharedStagePlaces(
  stages: StageGeoInfo[],
  enseignantParEleve: Map<string, string>,
  sameCompanyMaxKm = 1
): SharedStagePlace[] {
  const affectes = stages.filter(s => s.eleveId && enseignantParEleve.has(s.eleveId));
  const places: SharedStagePlace[] = [];
  for (const group of groupSamePlace(affectes, sameCompanyMaxKm)) {
    const parts = new Map<string, StageGeoInfo[]>();
    for (const s of group) {
      const id = enseignantParEleve.get(s.eleveId)!;
      parts.set(id, [...(parts.get(id) ?? []), s]);
    }
    if (parts.size < 2) continue;
    places.push({
      stages: group,
      parEnseignant: [...parts]
        .map(([enseignantId, list]) => ({ enseignantId, stages: list }))
        .sort((a, b) => b.stages.length - a.stages.length),
    });
  }
  return places.sort((a, b) => b.parEnseignant.length - a.parEnseignant.length || b.stages.length - a.stages.length);
}

// ============================================================
// HELPERS
// ============================================================

/**
 * Convertit les données internes vers le format StageGeoInfo
 */
export function toStageGeoInfo(stage: {
  id: string;
  eleveId?: string;
  eleveClasse?: string;
  eleveOptions?: string[];
  adresse: string;
  lat?: number;
  lon?: number;
  geoStatus: string;
  geoErrorMessage?: string;
  nomEntreprise?: string;
  tuteur?: string;
  dateDebut?: string;
  dateFin?: string;
}): StageGeoInfo {
  return {
    stageId: stage.id,
    eleveId: stage.eleveId || '',
    eleveClasse: stage.eleveClasse,
    eleveOptions: stage.eleveOptions,
    address: stage.adresse,
    geo: stage.lat && stage.lon ? { lat: stage.lat, lon: stage.lon } : undefined,
    geoStatus: toGeoStatus(stage.geoStatus),
    geoErrorMessage: stage.geoErrorMessage,
    nomEntreprise: stage.nomEntreprise,
    tuteur: stage.tuteur,
    dateDebut: stage.dateDebut,
    dateFin: stage.dateFin,
  };
}

/**
 * Convertit les données enseignant vers le format EnseignantGeoInfo
 */
export function toEnseignantGeoInfo(ens: {
  id: string;
  nom: string;
  prenom: string;
  matierePrincipale?: string;
  adresse?: string;
  lat?: number;
  lon?: number;
  geoStatus?: string;
  geoErrorMessage?: string;
  capaciteStage?: number;
  classesEnCharge?: string[];
  estProfPrincipal?: boolean;
  classePP?: string;
  heures3eReelles?: number;
  heuresParNiveau?: { '3e': number };
  stageExclusions?: Array<{ type: string; value: string; reason?: string }>;
}): EnseignantGeoInfo {
  return {
    enseignantId: ens.id,
    nom: ens.nom,
    prenom: ens.prenom,
    matierePrincipale: ens.matierePrincipale,
    homeAddress: ens.adresse,
    homeGeo: ens.lat && ens.lon ? { lat: ens.lat, lon: ens.lon } : undefined,
    homeGeoStatus: toGeoStatus(ens.geoStatus),
    homeGeoErrorMessage: ens.geoErrorMessage,
    capacityMax: ens.capaciteStage ?? 10, // 0 = aucun stage (pas « non défini »)
    classesEnCharge: ens.classesEnCharge,
    estProfPrincipal: ens.estProfPrincipal,
    classePP: ens.classePP,
    heures3e: ens.heures3eReelles ?? ens.heuresParNiveau?.['3e'],
    exclusions: ens.stageExclusions?.flatMap(e => {
      const type = parseExclusionType(e.type);
      if (!type) {
        console.warn(`[StageSolver] Exclusion ignorée, type inconnu « ${e.type} » (${ens.prenom} ${ens.nom})`);
        return [];
      }
      return [{ type, value: e.value, reason: e.reason }];
    }),
  };
}
