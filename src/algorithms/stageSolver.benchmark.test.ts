// ============================================================
// BANC D'ESSAI - Affectation des stages
// ============================================================
//
// Lancer :  BENCH=1 npx vitest run src/algorithms/stageSolver.benchmark.test.ts
//   (PowerShell : $env:BENCH=1; npx vitest run src/algorithms/stageSolver.benchmark.test.ts)
// BENCH_DETAIL=1 ajoute des variantes (détour seul, poids d'équilibrage).
//
// Données 100 % fictives, générées autour du collège avec une graine fixe :
// mêmes chiffres à chaque lancement. Les mesures sont recalculées ici, sans
// faire confiance aux statistiques renvoyées par l'algorithme.
//
// « Optimum détour » : la meilleure répartition possible si l'on ne regardait
// QUE le détour total (flot à coût minimum, capacités et limites de trajet
// respectées). Le détour total est compté sur les stages qu'il sait placer. Il ignore
// les groupes, les tournées et l'équilibrage : c'est une borne basse, pas un
// objectif atteignable. L'écart à cette borne dit ce qu'une méthode exacte
// pourrait encore gagner au mieux.
//
// Pour comparer à une ancienne version de l'algorithme, la copier dans
// src/algorithms/stageSolver.legacy.ts (fichier non versionné) : elle est
// alors ajoutée au tableau automatiquement.

import { describe, it, expect } from 'vitest';
import { solveStageMatching } from './stageSolver';
import { selectCandidatePairs } from '../infrastructure/geo/stageGeoWorkflow';
import { estimateRoute, haversineDistance } from '../infrastructure/geo/hash';
import type {
  StageGeoInfo,
  EnseignantGeoInfo,
  TeacherStagePair,
  StageMatchingOptions,
  StageMatchingResult,
  GeoPoint,
  RouteMetricsLite,
} from '../infrastructure/geo/types';

type Solver = (
  stages: StageGeoInfo[],
  enseignants: EnseignantGeoInfo[],
  pairs: TeacherStagePair[],
  options?: Partial<StageMatchingOptions>
) => StageMatchingResult;

const legacyModules = import.meta.glob<{ solveStageMatching: Solver }>('./stageSolver.legacy.ts', { eager: true });
const legacySolver = Object.values(legacyModules)[0]?.solveStageMatching;

const COLLEGE: GeoPoint = { lat: 49.1568, lon: 6.13754 };

// ============================================================
// GÉNÉRATION DES DONNÉES FICTIVES
// ============================================================

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function offset(from: GeoPoint, km: number, bearingRad: number): GeoPoint {
  const dLat = (km * Math.cos(bearingRad)) / 111.32;
  const dLon = (km * Math.sin(bearingRad)) / (111.32 * Math.cos((from.lat * Math.PI) / 180));
  return { lat: from.lat + dLat, lon: from.lon + dLon };
}

interface Scenario {
  stages: StageGeoInfo[];
  enseignants: EnseignantGeoInfo[];
  /** Trajets « réels » simulés : clé `${from}|${to}` */
  road: (a: GeoPoint, b: GeoPoint) => RouteMetricsLite;
}

function generateScenario(seed: number, nStages = 120, nEns = 25): Scenario {
  const rand = mulberry32(seed);

  // Villes autour du collège (zones d'activité)
  const towns = Array.from({ length: 14 }, () => offset(COLLEGE, 2 + rand() * 26, rand() * 2 * Math.PI));

  // Entreprises : certaines accueillent plusieurs élèves (lieux partagés)
  const companies: GeoPoint[] = [];
  const stages: StageGeoInfo[] = [];
  for (let i = 0; i < nStages; i++) {
    let geo: GeoPoint;
    if (companies.length > 0 && rand() < 0.3) {
      geo = companies[Math.floor(rand() * companies.length)];
    } else {
      const town = rand() < 0.25 ? COLLEGE : towns[Math.floor(rand() * towns.length)];
      geo = offset(town, rand() * 2.5, rand() * 2 * Math.PI);
      companies.push(geo);
    }
    stages.push({ stageId: `s${i}`, eleveId: `e${i}`, address: `Entreprise ${i}`, geo, geoStatus: 'ok' });
  }

  // Domiciles : 60 % proches (3-15 km), 40 % éloignés (15-40 km)
  const capacity = Math.ceil(nStages / nEns) + 2;
  const enseignants: EnseignantGeoInfo[] = Array.from({ length: nEns }, (_, i) => {
    const km = rand() < 0.6 ? 3 + rand() * 12 : 15 + rand() * 25;
    return {
      enseignantId: `p${i}`, nom: `Prof${i}`, prenom: 'X',
      homeGeo: offset(COLLEGE, km, rand() * 2 * Math.PI),
      homeGeoStatus: 'ok', capacityMax: capacity,
    };
  });

  // Routes simulées : vol d'oiseau × facteur routier variable (1,15 à 1,6), stable par trajet
  const cache = new Map<string, RouteMetricsLite>();
  const road = (a: GeoPoint, b: GeoPoint): RouteMetricsLite => {
    const key = [a, b].map(p => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`).sort().join('|');
    let m = cache.get(key);
    if (!m) {
      const base = estimateRoute(a, b);
      const f = (1.15 + rand() * 0.45) / 1.3;
      m = { distanceKm: base.distanceKm * f, durationMin: base.durationMin * f * (0.9 + rand() * 0.3) };
      cache.set(key, m);
    }
    return m;
  };

  return { stages, enseignants, road };
}

/**
 * Trajets domicile → stage calculés comme dans l'application. Mode
 * « domicile » : l'ancien choix (N plus proches du stage, limite à vol
 * d'oiseau), pour l'ancienne version. Mode « détour » : selectCandidatePairs.
 */
function buildPairs(sc: Scenario, mode: 'domicile' | 'detour', maxDistanceKm: number, maxCandidats = 10): TeacherStagePair[] {
  const couples: Array<{ s: StageGeoInfo; e: EnseignantGeoInfo }> = [];
  if (mode === 'detour') {
    for (const { stage, enseignant } of selectCandidatePairs(sc.stages, sc.enseignants, {
      maxCandidatsParStage: maxCandidats,
      maxCandidatsParEnseignant: maxCandidats,
      maxDistanceKm,
      collegeGeo: COLLEGE,
    })) couples.push({ s: stage, e: enseignant });
  } else {
    for (const s of sc.stages) {
      const proches = sc.enseignants
        .map(e => ({ e, d: haversineDistance(s.geo!.lat, s.geo!.lon, e.homeGeo!.lat, e.homeGeo!.lon) }))
        .filter(c => c.d <= maxDistanceKm)
        .sort((a, b) => a.d - b.d)
        .slice(0, maxCandidats);
      for (const { e } of proches) couples.push({ s, e });
    }
  }
  return couples.map(({ s, e }) => ({
    stageId: s.stageId, enseignantId: e.enseignantId, ...sc.road(e.homeGeo!, s.geo!), isValid: true,
  }));
}

function withCollegeRoutes(sc: Scenario): Scenario {
  return {
    ...sc,
    stages: sc.stages.map(s => ({ ...s, collegeRoute: sc.road(COLLEGE, s.geo!) })),
    enseignants: sc.enseignants.map(e => ({ ...e, collegeRoute: sc.road(COLLEGE, e.homeGeo!) })),
  };
}

// ============================================================
// MESURES (indépendantes de l'algorithme)
// ============================================================

function detourMin(sc: Scenario, s: StageGeoInfo, e: EnseignantGeoInfo): number {
  return Math.max(
    0,
    sc.road(COLLEGE, s.geo!).durationMin + sc.road(s.geo!, e.homeGeo!).durationMin - sc.road(COLLEGE, e.homeGeo!).durationMin
  );
}

/** Nombre de déplacements distincts d'un enseignant : ses stages regroupés à 3 km près */
function countStops(points: GeoPoint[], radiusKm = 3): number {
  const seen = new Set<number>();
  let stops = 0;
  for (let i = 0; i < points.length; i++) {
    if (seen.has(i)) continue;
    stops++;
    const queue = [i];
    seen.add(i);
    while (queue.length) {
      const k = queue.pop()!;
      for (let j = 0; j < points.length; j++) {
        if (!seen.has(j) && haversineDistance(points[k].lat, points[k].lon, points[j].lat, points[j].lon) <= radiusKm) {
          seen.add(j);
          queue.push(j);
        }
      }
    }
  }
  return stops;
}

interface Metrics {
  affectes: number;
  replis: number;
  detourTotal: number;   // sur l'ensemble F des stages que l'optimum sait affecter
  surLaRoute: number;    // % de stages avec détour ≤ 5 min
  lieuxPartages: number; // enseignants en trop sur un même lieu (< 1 km), au-delà du minimum
  deplacements: number;  // total des déplacements distincts (tournées à 3 km)
  ecartTypeCharge: number;
  chargeMax: number;
  chargeMin: number;
  ms: number;
}

function measure(sc: Scenario, assignment: Map<string, string>, replis: number, ms: number, scope: Set<string>): Metrics {
  const ensById = new Map(sc.enseignants.map(e => [e.enseignantId, e]));
  let detourTotal = 0;
  let surLaRoute = 0;
  for (const s of sc.stages) {
    const e = ensById.get(assignment.get(s.stageId) ?? '');
    if (!e) continue;
    const d = detourMin(sc, s, e);
    if (scope.has(s.stageId)) detourTotal += d;
    if (d <= 5) surLaRoute++;
  }

  // Profs en trop sur un lieu (stages à moins de 1 km, groupés comme dans
  // l'algorithme) : au-delà du minimum imposé par la capacité
  const capaciteMax = Math.max(...sc.enseignants.map(e => e.capacityMax));
  let lieuxPartages = 0;
  const used = new Set<string>();
  for (const s of sc.stages) {
    if (used.has(s.stageId)) continue;
    const group = sc.stages.filter(o =>
      !used.has(o.stageId) && haversineDistance(s.geo!.lat, s.geo!.lon, o.geo!.lat, o.geo!.lon) <= 1
    );
    group.forEach(o => used.add(o.stageId));
    const teachers = new Set(group.map(o => assignment.get(o.stageId)).filter(Boolean));
    lieuxPartages += Math.max(0, teachers.size - Math.ceil(group.length / capaciteMax));
  }

  const byEns = new Map<string, GeoPoint[]>();
  for (const s of sc.stages) {
    const id = assignment.get(s.stageId);
    if (!id) continue;
    byEns.set(id, [...(byEns.get(id) ?? []), s.geo!]);
  }
  let deplacements = 0;
  for (const pts of byEns.values()) deplacements += countStops(pts);

  const loads = sc.enseignants.map(e => byEns.get(e.enseignantId)?.length ?? 0);
  const avg = loads.reduce((a, b) => a + b, 0) / loads.length;
  const ecartTypeCharge = Math.sqrt(loads.reduce((a, l) => a + (l - avg) ** 2, 0) / loads.length);

  return {
    affectes: assignment.size,
    replis,
    detourTotal,
    surLaRoute: (100 * surLaRoute) / sc.stages.length,
    lieuxPartages,
    deplacements,
    ecartTypeCharge,
    chargeMax: Math.max(...loads),
    chargeMin: Math.min(...loads),
    ms,
  };
}

// ============================================================
// OPTIMUM DU DÉTOUR : flot à coût minimum
// ============================================================

/** Mêmes limites que l'algorithme : domicile → stage, ou stage sur la route */
function isAllowed(p: TeacherStagePair, detour: number): boolean {
  const homeOk = p.distanceKm <= LIMITES.distanceMaxKm && p.durationMin <= LIMITES.dureeMaxMin;
  return homeOk || detour <= LIMITES.detourMaxMin;
}

function minCostAssignment(sc: Scenario, pairs: TeacherStagePair[]): Map<string, string> {
  const S = sc.stages.length;
  const E = sc.enseignants.length;
  const N = S + E + 2;
  const src = S + E;
  const sink = S + E + 1;
  const to: number[] = [], cap: number[] = [], cost: number[] = [], head = new Array(N).fill(-1), next: number[] = [];
  const addEdge = (u: number, v: number, c: number, w: number) => {
    to.push(v); cap.push(c); cost.push(w); next.push(head[u]); head[u] = to.length - 1;
    to.push(u); cap.push(0); cost.push(-w); next.push(head[v]); head[v] = to.length - 1;
  };
  const sIdx = new Map(sc.stages.map((s, i) => [s.stageId, i]));
  const eIdx = new Map(sc.enseignants.map((e, i) => [e.enseignantId, i]));

  sc.stages.forEach((_, i) => addEdge(src, i, 1, 0));
  sc.enseignants.forEach((e, j) => addEdge(S + j, sink, e.capacityMax, 0));
  for (const p of pairs) {
    const s = sc.stages[sIdx.get(p.stageId)!];
    const e = sc.enseignants[eIdx.get(p.enseignantId)!];
    const d = detourMin(sc, s, e);
    if (isAllowed(p, d)) addEdge(sIdx.get(p.stageId)!, S + eIdx.get(p.enseignantId)!, 1, d);
  }

  // Plus courts chemins successifs (Bellman-Ford / SPFA)
  for (;;) {
    const dist = new Array(N).fill(Infinity);
    const prevEdge = new Array(N).fill(-1);
    const inQueue = new Array(N).fill(false);
    dist[src] = 0;
    const queue = [src];
    while (queue.length) {
      const u = queue.shift()!;
      inQueue[u] = false;
      for (let k = head[u]; k !== -1; k = next[k]) {
        if (cap[k] > 0 && dist[u] + cost[k] < dist[to[k]] - 1e-9) {
          dist[to[k]] = dist[u] + cost[k];
          prevEdge[to[k]] = k;
          if (!inQueue[to[k]]) { inQueue[to[k]] = true; queue.push(to[k]); }
        }
      }
    }
    if (dist[sink] === Infinity) break;
    for (let v = sink; v !== src; v = to[prevEdge[v] ^ 1]) {
      cap[prevEdge[v]] -= 1;
      cap[prevEdge[v] ^ 1] += 1;
    }
  }

  const result = new Map<string, string>();
  for (let i = 0; i < S; i++) {
    for (let k = head[i]; k !== -1; k = next[k]) {
      if (to[k] >= S && to[k] < S + E && cap[k] === 0 && (k & 1) === 0) {
        result.set(sc.stages[i].stageId, sc.enseignants[to[k] - S].enseignantId);
      }
    }
  }
  return result;
}

// ============================================================
// BANC
// ============================================================

const LIMITES = { distanceMaxKm: 20, dureeMaxMin: 45, detourMaxMin: 10 };

function runSolver(solver: Solver, sc: Scenario, pairs: TeacherStagePair[], opts: Partial<StageMatchingOptions>) {
  const t0 = performance.now();
  const r = solver(sc.stages, sc.enseignants, pairs, { ...LIMITES, useLocalSearch: true, clusterDistanceKm: 1, ...opts });
  const ms = performance.now() - t0;
  const assignment = new Map(r.affectations.map(a => [a.stageId, a.enseignantId]));
  const replis = r.affectations.filter(a => a.explication.includes('🎲') || a.explication.includes('📍')).length;
  return { assignment, replis, ms };
}

describe.skipIf(!process.env.BENCH)('Banc d\'essai - affectation des stages', () => {
  it('compare les versions sur 5 jeux de données fictifs', () => {
    const rows = new Map<string, Metrics[]>();
    const push = (label: string, m: Metrics) => rows.set(label, [...(rows.get(label) ?? []), m]);

    for (const seed of [11, 22, 33, 44, 55]) {
      const sc = withCollegeRoutes(generateScenario(seed));
      const pairsDomicile = buildPairs(sc, 'domicile', LIMITES.distanceMaxKm);
      const pairsDetour = buildPairs(sc, 'detour', LIMITES.distanceMaxKm);

      // Optimum du détour sur les trajets calculés par la nouvelle version
      const optimum = minCostAssignment(sc, pairsDetour);
      const scope = new Set(optimum.keys());

      if (legacySolver) {
        const r = runSolver(legacySolver, sc, pairsDomicile, {});
        push('Ancienne version', measure(sc, r.assignment, r.replis, r.ms, scope));
      }
      {
        const r = runSolver(solveStageMatching, sc, pairsDetour, { collegeGeo: COLLEGE });
        push('Nouvelle version', measure(sc, r.assignment, r.replis, r.ms, scope));
      }
      {
        const r = runSolver(solveStageMatching, sc, pairsDetour, { collegeGeo: COLLEGE, poidsTournee: 0 });
        push('Nouvelle, sans tournées', measure(sc, r.assignment, r.replis, r.ms, scope));
      }
      if (process.env.BENCH_DETAIL) {
        const pur = { collegeGeo: COLLEGE, poidsTournee: 0, poidsEquilibrage: 0, clusterDistanceKm: 0 };
        const r = runSolver(solveStageMatching, sc, pairsDetour, pur);
        push('Nouvelle, détour seul', measure(sc, r.assignment, r.replis, r.ms, scope));
        for (const poids of [10, 40, 80]) {
          const r2 = runSolver(solveStageMatching, sc, pairsDetour, { collegeGeo: COLLEGE, poidsEquilibrage: poids });
          push(`Nouvelle, équilibrage ${poids}`, measure(sc, r2.assignment, r2.replis, r2.ms, scope));
        }
      }
      push('Optimum détour (borne)', measure(sc, optimum, 0, 0, scope));
    }

    const avg = (ms: Metrics[], k: keyof Metrics) => ms.reduce((a, m) => a + m[k], 0) / ms.length;
    const table = [...rows.entries()].map(([label, ms]) => ({
      version: label,
      'affectés /120': avg(ms, 'affectes').toFixed(1),
      replis: avg(ms, 'replis').toFixed(1),
      'détour total (min)': avg(ms, 'detourTotal').toFixed(0),
      'sur la route ≤5 min (%)': avg(ms, 'surLaRoute').toFixed(0),
      'profs en trop sur un lieu': avg(ms, 'lieuxPartages').toFixed(1),
      'déplacements': avg(ms, 'deplacements').toFixed(1),
      'écart-type charge': avg(ms, 'ecartTypeCharge').toFixed(2),
      'charge min-max': `${avg(ms, 'chargeMin').toFixed(1)}-${avg(ms, 'chargeMax').toFixed(1)}`,
      'temps (ms)': avg(ms, 'ms').toFixed(0),
    }));
    console.table(table);

    // Garde-fous : groupes gardés ensemble (un lieu déjà partagé peut céder un
    // élève pour le minimum par enseignant), personne sans élève, détour
    // raisonnable face à la borne
    const nouvelle = rows.get('Nouvelle version')!;
    const borne = rows.get('Optimum détour (borne)')!;
    expect(avg(nouvelle, 'lieuxPartages')).toBeLessThanOrEqual(2);
    expect(Math.min(...nouvelle.map(m => m.chargeMin))).toBeGreaterThanOrEqual(1);
    expect(avg(nouvelle, 'detourTotal')).toBeLessThan(1.5 * avg(borne, 'detourTotal'));
  });
});
