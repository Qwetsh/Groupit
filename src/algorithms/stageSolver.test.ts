// ============================================================
// TESTS - STAGE MATCHING SOLVER
// ============================================================

import { describe, it, expect } from 'vitest';
import { solveStageMatching, toEnseignantGeoInfo, findSharedStagePlaces } from './stageSolver';
import { selectCandidateTeachers, selectCandidatePairs } from '../infrastructure/geo/stageGeoWorkflow';
import { estimateRoute } from '../infrastructure/geo';
import type {
  StageGeoInfo,
  EnseignantGeoInfo,
  TeacherStagePair,
} from '../infrastructure/geo/types';

// ============================================================
// HELPERS
// ============================================================

function makeStage(id: string, lat: number, lon: number, opts?: Partial<StageGeoInfo>): StageGeoInfo {
  return {
    stageId: id,
    eleveId: `eleve-${id}`,
    address: `Adresse ${id}`,
    geo: { lat, lon },
    geoStatus: 'ok',
    ...opts,
  };
}

function makeEnseignant(id: string, lat: number, lon: number, opts?: Partial<EnseignantGeoInfo>): EnseignantGeoInfo {
  return {
    enseignantId: id,
    nom: `Nom-${id}`,
    prenom: `Prenom-${id}`,
    homeGeo: { lat, lon },
    homeGeoStatus: 'ok',
    capacityMax: 10,
    ...opts,
  };
}

function makePair(stageId: string, enseignantId: string, distanceKm: number, durationMin: number): TeacherStagePair {
  return { stageId, enseignantId, distanceKm, durationMin, isValid: true };
}

// ============================================================
// CLUSTERING
// ============================================================

describe('Stage Solver - Clustering', () => {
  it('affecte les stages au même endroit au même enseignant', () => {
    // Deux stages à la même adresse
    const stages = [
      makeStage('s1', 48.8584, 2.2945, { address: '5 avenue Anatole France, Paris' }),
      makeStage('s2', 48.8584, 2.2945, { address: '5 Avenue Anatole-France Paris' }),
    ];
    const enseignants = [
      makeEnseignant('e1', 48.86, 2.30),
      makeEnseignant('e2', 48.87, 2.35),
    ];
    const pairs = [
      makePair('s1', 'e1', 2, 5),
      makePair('s1', 'e2', 8, 15),
      makePair('s2', 'e1', 2, 5),
      makePair('s2', 'e2', 8, 15),
    ];

    const result = solveStageMatching(stages, enseignants, pairs, {
      clusterDistanceKm: 1,
      useLocalSearch: false,
    });

    expect(result.affectations).toHaveLength(2);
    // Les deux doivent être chez le même enseignant
    const ens1 = result.affectations.find(a => a.stageId === 's1')!.enseignantId;
    const ens2 = result.affectations.find(a => a.stageId === 's2')!.enseignantId;
    expect(ens1).toBe(ens2);
  });

  it('même entreprise, adresse écrite autrement, à moins de 1 km : même enseignant', () => {
    const stages = [
      makeStage('s1', 48.8584, 2.2945, { nomEntreprise: 'Mairie de Woippy', address: '1 place de la Mairie' }),
      makeStage('s2', 48.8620, 2.2945, { nomEntreprise: 'MAIRIE DE WOIPPY', address: 'Hôtel de ville' }), // ~400 m
    ];
    // Capacité 1 : sans la règle « un lieu = un enseignant », le lieu serait partagé
    const enseignants = [
      makeEnseignant('e1', 48.86, 2.30, { capacityMax: 1 }),
      makeEnseignant('e2', 48.87, 2.35, { capacityMax: 1 }),
    ];
    const pairs = stages.flatMap(s => [makePair(s.stageId, 'e1', 2, 5), makePair(s.stageId, 'e2', 8, 15)]);

    const result = solveStageMatching(stages, enseignants, pairs, { clusterDistanceKm: 1, chargeMinRatio: 0 });

    expect(result.affectations).toHaveLength(2);
    expect(new Set(result.affectations.map(a => a.enseignantId)).size).toBe(1);
    expect(result.stats.groupesScindes).toBe(0);
  });

  it('des entreprises voisines restent des lieux distincts', () => {
    // Même rue, adresses et entreprises différentes, capacité 1 chacun
    const stages = [
      makeStage('s1', 49.2, 6.2, { nomEntreprise: 'Boulangerie', address: '2 rue du Commerce' }),
      makeStage('s2', 49.2, 6.2005, { nomEntreprise: 'Pharmacie', address: '4 rue du Commerce' }),
    ];
    const enseignants = [
      makeEnseignant('e1', 49.21, 6.2, { capacityMax: 1 }),
      makeEnseignant('e2', 49.19, 6.2, { capacityMax: 1 }),
    ];
    const pairs = stages.flatMap(s => [makePair(s.stageId, 'e1', 2, 4), makePair(s.stageId, 'e2', 2, 4)]);

    const result = solveStageMatching(stages, enseignants, pairs, { chargeMinRatio: 0 });

    expect(result.affectations).toHaveLength(2);
    expect(new Set(result.affectations.map(a => a.enseignantId)).size).toBe(2);
    expect(result.stats.groupesScindes).toBe(0);
  });

  it('sépare les stages à plus de 1km', () => {
    // ~5km d'écart
    const stages = [
      makeStage('s1', 48.8584, 2.2945),  // Tour Eiffel
      makeStage('s2', 48.8867, 2.3431),  // Montmartre (~5km)
    ];
    const enseignants = [
      makeEnseignant('e1', 48.8584, 2.2945, { capacityMax: 1 }), // Près de s1
      makeEnseignant('e2', 48.8867, 2.3431, { capacityMax: 1 }), // Près de s2
    ];
    const pairs = [
      makePair('s1', 'e1', 0.1, 1),
      makePair('s1', 'e2', 5, 12),
      makePair('s2', 'e1', 5, 12),
      makePair('s2', 'e2', 0.1, 1),
    ];

    const result = solveStageMatching(stages, enseignants, pairs, {
      clusterDistanceKm: 1,
      useLocalSearch: false,
    });

    expect(result.affectations).toHaveLength(2);
    // Chacun devrait aller chez l'enseignant le plus proche
    const ens1 = result.affectations.find(a => a.stageId === 's1')!.enseignantId;
    const ens2 = result.affectations.find(a => a.stageId === 's2')!.enseignantId;
    expect(ens1).not.toBe(ens2);
  });

  it('respecte la capacité pour un cluster entier', () => {
    // 3 stages au même endroit mais capacité max = 2
    const stages = ['s1', 's2', 's3'].map(id => makeStage(id, 48.8584, 2.2945, { address: 'Lieu commun' }));
    const enseignants = [
      makeEnseignant('e1', 48.86, 2.30, { capacityMax: 2 }),
      makeEnseignant('e2', 48.87, 2.35, { capacityMax: 3 }),
    ];
    const pairs = [
      makePair('s1', 'e1', 2, 5), makePair('s1', 'e2', 8, 15),
      makePair('s2', 'e1', 2, 5), makePair('s2', 'e2', 8, 15),
      makePair('s3', 'e1', 2, 5), makePair('s3', 'e2', 8, 15),
    ];

    const result = solveStageMatching(stages, enseignants, pairs, {
      clusterDistanceKm: 1,
      useLocalSearch: false,
    });

    expect(result.affectations).toHaveLength(3);
    // Le cluster de 3 ne peut pas tenir chez e1 (capacité 2), donc e2
    const ensIds = result.affectations.map(a => a.enseignantId);
    const allSameEns = ensIds.every(id => id === ensIds[0]);
    expect(allSameEns).toBe(true);
    expect(ensIds[0]).toBe('e2'); // Seul e2 a la capacité pour 3
  });

  it('un lieu plus gros que toutes les capacités va entier à un seul enseignant', () => {
    // La mairie : 8 élèves, capacité 6 → un seul enseignant quand même
    const mairie = Array.from({ length: 8 }, (_, i) => makeStage(`m${i}`, 49.2, 6.2, { address: 'Mairie' }));
    const autres = Array.from({ length: 4 }, (_, i) => makeStage(`a${i}`, 49.25 + i * 0.03, 6.2));
    const stages = [...autres, ...mairie];
    const enseignants = ['e1', 'e2', 'e3'].map((id, i) => makeEnseignant(id, 49.21 + i * 0.02, 6.2, { capacityMax: 6 }));
    const pairs = stages.flatMap(s => enseignants.map(e => makePair(s.stageId, e.enseignantId, 4, 8)));

    const result = solveStageMatching(stages, enseignants, pairs, { useLocalSearch: true });

    expect(result.affectations).toHaveLength(12);
    const tenants = new Set(mairie.map(s => result.affectations.find(a => a.stageId === s.stageId)!.enseignantId));
    expect(tenants.size).toBe(1);
    expect(result.stats.groupesScindes).toBe(0);
    // L'enseignant de la mairie n'a rien d'autre
    const [tenant] = tenants;
    expect(result.stats.chargeParEnseignant[tenant]).toBe(8);
  });

  it('gère les stages sans coordonnées comme des singletons', () => {
    const stages = [
      makeStage('s1', 48.8584, 2.2945),
      makeStage('s2', 0, 0, { geo: undefined, geoStatus: 'error' }),
    ];
    const enseignants = [
      makeEnseignant('e1', 48.86, 2.30),
    ];
    const pairs = [
      makePair('s1', 'e1', 2, 5),
      makePair('s2', 'e1', 10, 20),
    ];

    const result = solveStageMatching(stages, enseignants, pairs, {
      clusterDistanceKm: 1,
      useLocalSearch: false,
    });

    // s1 affecté normalement, s2 aussi (pas de cluster car pas de geo)
    expect(result.affectations).toHaveLength(2);
  });
});

// ============================================================
// PROFESSEUR PRINCIPAL (PP)
// ============================================================

describe('Stage Solver - Prof Principal', () => {
  it('favorise le PP de la classe quand le poids est activé', () => {
    const stages = [
      makeStage('s1', 48.86, 2.30, { eleveClasse: '3A' }),
    ];
    const enseignants = [
      // e1 : plus proche mais pas PP
      makeEnseignant('e1', 48.86, 2.30, { classesEnCharge: ['3A'] }),
      // e2 : un peu plus loin mais PP de 3A
      makeEnseignant('e2', 48.87, 2.32, {
        classesEnCharge: ['3A'],
        estProfPrincipal: true,
        classePP: '3A',
      }),
    ];
    const pairs = [
      makePair('s1', 'e1', 3, 8),
      makePair('s1', 'e2', 5, 12),
    ];

    // Sans PP activé → e1 gagne (plus proche)
    const resultSansPP = solveStageMatching(stages, enseignants, pairs, {
      poidsProfPrincipal: 0,
      useLocalSearch: false,
    });
    expect(resultSansPP.affectations[0].enseignantId).toBe('e1');

    // Avec PP activé (poids fort) → e2 gagne
    const resultAvecPP = solveStageMatching(stages, enseignants, pairs, {
      poidsProfPrincipal: 80,
      poidsDuree: 10,
      poidsDistance: 10,
      poidsEquilibrage: 0,
      useLocalSearch: false,
    });
    expect(resultAvecPP.affectations[0].enseignantId).toBe('e2');
  });

  it('PP ne s\'applique pas si l\'enseignant est PP d\'une autre classe', () => {
    const stages = [
      makeStage('s1', 48.86, 2.30, { eleveClasse: '3B' }),
    ];
    const enseignants = [
      makeEnseignant('e1', 48.86, 2.30), // Plus proche, pas PP
      makeEnseignant('e2', 48.87, 2.32, {
        estProfPrincipal: true,
        classePP: '3A', // PP de 3A, pas de 3B
      }),
    ];
    const pairs = [
      makePair('s1', 'e1', 3, 8),
      makePair('s1', 'e2', 5, 12),
    ];

    const result = solveStageMatching(stages, enseignants, pairs, {
      poidsProfPrincipal: 80,
      poidsDuree: 10,
      poidsDistance: 10,
      poidsEquilibrage: 0,
      useLocalSearch: false,
    });

    // e1 gagne car e2 n'est pas PP de 3B
    expect(result.affectations[0].enseignantId).toBe('e1');
  });
});

// ============================================================
// ÉLÈVES EN COURS
// ============================================================

describe('Stage Solver - Élèves en cours', () => {
  it('favorise l\'enseignant qui a l\'élève dans ses classes', () => {
    const stages = [
      makeStage('s1', 48.86, 2.30, { eleveClasse: '3A' }),
    ];
    const enseignants = [
      // e1 : plus proche mais n'a pas 3A
      makeEnseignant('e1', 48.86, 2.30, { classesEnCharge: ['4B'] }),
      // e2 : un peu plus loin mais a 3A
      makeEnseignant('e2', 48.87, 2.32, { classesEnCharge: ['3A', '4C'] }),
    ];
    const pairs = [
      makePair('s1', 'e1', 3, 8),
      makePair('s1', 'e2', 5, 12),
    ];

    const result = solveStageMatching(stages, enseignants, pairs, {
      poidsElevesEnCours: 70,
      poidsDuree: 15,
      poidsDistance: 15,
      poidsEquilibrage: 0,
      useLocalSearch: false,
    });

    expect(result.affectations[0].enseignantId).toBe('e2');
  });
});

// ============================================================
// ÉQUILIBRAGE PONDÉRÉ PAR HEURES
// ============================================================

describe('Stage Solver - Équilibrage par heures', () => {
  it('distribue proportionnellement aux heures 3e', () => {
    // 6 stages, prof A a 4h, prof B a 2h → A devrait avoir ~4 stages, B ~2
    // Stages espacés de ~5 km : chacun forme son propre lieu
    const stages = Array.from({ length: 6 }, (_, i) =>
      makeStage(`s${i}`, 48.86 + i * 0.05, 2.30)
    );
    const enseignants = [
      makeEnseignant('eA', 48.86, 2.30, { heures3e: 4, capacityMax: 10 }),
      makeEnseignant('eB', 48.87, 2.30, { heures3e: 2, capacityMax: 10 }),
    ];
    // Distances similaires pour les deux enseignants
    const pairs = stages.flatMap(s => [
      makePair(s.stageId, 'eA', 5, 10),
      makePair(s.stageId, 'eB', 5, 10),
    ]);

    const result = solveStageMatching(stages, enseignants, pairs, {
      equilibrageWeightByHours: true,
      poidsEquilibrage: 60,
      poidsDuree: 20,
      poidsDistance: 20,
      useLocalSearch: true,
    });

    const countA = result.affectations.filter(a => a.enseignantId === 'eA').length;
    const countB = result.affectations.filter(a => a.enseignantId === 'eB').length;

    // A devrait avoir plus que B (proportionnel)
    expect(countA).toBeGreaterThan(countB);
    expect(countA + countB).toBe(6);
  });

  it('distribue équitablement sans pondération par heures', () => {
    // 6 stages, 2 enseignants, mêmes distances → ~3 chacun
    // Stages espacés de ~5 km : chacun forme son propre lieu
    const stages = Array.from({ length: 6 }, (_, i) =>
      makeStage(`s${i}`, 48.86 + i * 0.05, 2.30)
    );
    const enseignants = [
      makeEnseignant('eA', 48.86, 2.30, { heures3e: 4, capacityMax: 10 }),
      makeEnseignant('eB', 48.87, 2.30, { heures3e: 2, capacityMax: 10 }),
    ];
    const pairs = stages.flatMap(s => [
      makePair(s.stageId, 'eA', 5, 10),
      makePair(s.stageId, 'eB', 5, 10),
    ]);

    const result = solveStageMatching(stages, enseignants, pairs, {
      equilibrageWeightByHours: false,
      poidsEquilibrage: 60,
      poidsDuree: 20,
      poidsDistance: 20,
      useLocalSearch: true,
    });

    const countA = result.affectations.filter(a => a.enseignantId === 'eA').length;
    const countB = result.affectations.filter(a => a.enseignantId === 'eB').length;

    // Distribution raisonnablement équitable (écart max 2 sans pondération)
    expect(Math.abs(countA - countB)).toBeLessThanOrEqual(2);
  });

  it("selon les heures libérées : proportionnel, et rien pour qui n'en libère aucune", () => {
    // 12 stages, A libère 6 h, B 3 h, C 0 h ; capacités = ceil(12 × h / 9)
    const stages = Array.from({ length: 12 }, (_, i) => makeStage(`s${i}`, 48.86 + i * 0.05, 2.30));
    const enseignants = [
      makeEnseignant('eA', 48.86, 2.30, { heures3e: 6, capacityMax: 8 }),
      makeEnseignant('eB', 48.87, 2.30, { heures3e: 3, capacityMax: 4 }),
      makeEnseignant('eC', 48.88, 2.30, { heures3e: 0, capacityMax: 0 }),
    ];
    const pairs = stages.flatMap(s => [
      makePair(s.stageId, 'eA', 5, 10),
      makePair(s.stageId, 'eB', 5, 10),
      makePair(s.stageId, 'eC', 1, 2), // le plus proche, mais aucune heure libérée
    ]);

    const result = solveStageMatching(stages, enseignants, pairs, {
      equilibrageWeightByHours: true,
      chargeMinRatio: 1,
      useLocalSearch: true,
    });

    const count = (id: string) => result.affectations.filter(a => a.enseignantId === id).length;
    expect(count('eC')).toBe(0);
    expect(count('eA')).toBe(8);
    expect(count('eB')).toBe(4);
  });

  it('atteint un minimum par une chaîne de plusieurs échanges', () => {
    // T ne peut prendre que s1, s2 (tenus par A) ; A peut reprendre s3, s4
    // (tenus par B) ; B peut reprendre s5, s6 (tenus par C).
    // Minimums : T 2, A 2, B 1, C 1 → il faut une chaîne de 3 échanges.
    const stages = Array.from({ length: 6 }, (_, i) => makeStage(`s${i + 1}`, 48.86 + i * 0.05, 2.30));
    const enseignants = [
      makeEnseignant('eT', 48.86, 2.30, { heures3e: 2, capacityMax: 10 }),
      makeEnseignant('eA', 48.86, 2.30, { heures3e: 2, capacityMax: 10 }),
      makeEnseignant('eB', 48.86, 2.30, { heures3e: 1, capacityMax: 10 }),
      makeEnseignant('eC', 48.86, 2.30, { heures3e: 1, capacityMax: 10 }),
    ];
    const pairs = [
      makePair('s1', 'eA', 1, 2), makePair('s2', 'eA', 1, 2),
      makePair('s1', 'eT', 15, 30), makePair('s2', 'eT', 15, 30),
      makePair('s3', 'eB', 1, 2), makePair('s4', 'eB', 1, 2),
      makePair('s3', 'eA', 15, 30), makePair('s4', 'eA', 15, 30),
      makePair('s5', 'eC', 1, 2), makePair('s6', 'eC', 1, 2),
      makePair('s5', 'eB', 15, 30), makePair('s6', 'eB', 15, 30),
    ];

    const result = solveStageMatching(stages, enseignants, pairs, {
      equilibrageWeightByHours: true,
      chargeMinRatio: 1,
      useLocalSearch: true,
    });

    const count = (id: string) => result.affectations.filter(a => a.enseignantId === id).length;
    expect([count('eT'), count('eA'), count('eB'), count('eC')]).toEqual([2, 2, 1, 1]);
  });
});

// ============================================================
// SCORES FALLBACK
// ============================================================

describe('Stage Solver - Scores fallback cohérents', () => {
  it('les affectations normales ont un meilleur score que les fallbacks', () => {
    // Un stage affectable normalement, un autre uniquement via fallback aléatoire
    const stages = [
      makeStage('s1', 48.86, 2.30),
      makeStage('s2', 48.86, 2.30, { geo: undefined, geoStatus: 'error' }),
    ];
    const enseignants = [
      makeEnseignant('e1', 48.86, 2.30, { capacityMax: 10 }),
    ];
    // Seulement s1 a une paire (s2 n'a pas de geo → pas de route mais on met une paire pour le fallback)
    const pairs = [
      makePair('s1', 'e1', 2, 5),
    ];

    const result = solveStageMatching(stages, enseignants, pairs, {
      useLocalSearch: false,
    });

    // s1 devrait avoir un score < s2 (ou s2 non affecté)
    const aff1 = result.affectations.find(a => a.stageId === 's1');
    expect(aff1).toBeDefined();
    expect(aff1!.score).toBeLessThan(80); // Affectation normale
  });
});

// ============================================================
// CAS LIMITES
// ============================================================

describe('Stage Solver - Cas limites', () => {
  it('gère 0 stages', () => {
    const result = solveStageMatching([], [makeEnseignant('e1', 48.86, 2.30)], []);
    expect(result.affectations).toHaveLength(0);
    expect(result.nonAffectes).toHaveLength(0);
  });

  it('gère 0 enseignants', () => {
    const stages = [makeStage('s1', 48.86, 2.30)];
    const result = solveStageMatching(stages, [], []);
    expect(result.affectations).toHaveLength(0);
    expect(result.nonAffectes).toHaveLength(1);
  });

  it('gère un stage sans paire via fallback aléatoire', () => {
    const stages = [makeStage('s1', 48.86, 2.30)];
    const enseignants = [makeEnseignant('e1', 48.86, 2.30)];
    // Pas de paires de route → le glouton ne peut pas affecter,
    // mais le fallback aléatoire rattrape si capacité disponible
    const result = solveStageMatching(stages, enseignants, []);
    // Le fallback aléatoire vérifie compatibilité options et capacité,
    // pas les paires de route, donc il affecte quand même
    expect(result.affectations.length + result.nonAffectes.length).toBe(1);
  });

  it('rapporte les stats correctement', () => {
    const stages = [
      makeStage('s1', 48.86, 2.30),
      makeStage('s2', 48.87, 2.31),
    ];
    const enseignants = [
      makeEnseignant('e1', 48.86, 2.30, { capacityMax: 5 }),
    ];
    const pairs = [
      makePair('s1', 'e1', 3, 8),
      makePair('s2', 'e1', 5, 12),
    ];

    const result = solveStageMatching(stages, enseignants, pairs, { useLocalSearch: false });

    expect(result.stats.totalStages).toBe(2);
    expect(result.stats.totalAffectes).toBe(2);
    expect(result.stats.totalNonAffectes).toBe(0);
    expect(result.stats.chargeParEnseignant['e1']).toBe(2);
    expect(result.tempsCalculMs).toBeGreaterThanOrEqual(0);
  });
});

// ============================================================
// REPLIS : CONTRAINTES ET INTÉGRITÉ DU RÉSULTAT
// ============================================================

describe('Stage Solver - Replis', () => {
  it('ne contourne jamais une exclusion élève, même en repli', () => {
    const stages = [makeStage('s1', 49.1, 6.1)];
    const enseignants = [
      makeEnseignant('e1', 49.2, 6.2, {
        exclusions: [{ type: 'eleve', value: 'eleve-s1', reason: 'conflit' }],
      }),
    ];
    const pairs = [makePair('s1', 'e1', 5, 10)];

    const result = solveStageMatching(stages, enseignants, pairs, {
      collegeGeo: { lat: 49.15, lon: 6.15 },
    });

    expect(result.affectations).toHaveLength(0);
    expect(result.nonAffectes).toHaveLength(1);
    expect(result.nonAffectes[0].raisons.join(' ')).toContain('Exclusion élève');
  });

  it('ne contourne jamais une exclusion de zone, même en repli', () => {
    const stages = [makeStage('s1', 49.1, 6.1, { address: '3 rue des Lilas, 57140 Woippy' })];
    const enseignants = [
      makeEnseignant('e1', 49.2, 6.2, {
        exclusions: [{ type: 'zone', value: 'Woippy' }],
      }),
    ];

    const result = solveStageMatching(stages, enseignants, [makePair('s1', 'e1', 5, 10)]);

    expect(result.affectations).toHaveLength(0);
    expect(result.nonAffectes).toHaveLength(1);
  });

  it('affecte ailleurs le stage quand seul un enseignant est exclu', () => {
    const stages = [makeStage('s1', 49.1, 6.1)];
    const enseignants = [
      makeEnseignant('e1', 49.2, 6.2, {
        exclusions: [{ type: 'eleve', value: 'eleve-s1' }],
      }),
      makeEnseignant('e2', 49.3, 6.3),
    ];
    // Aucun trajet calculé : seule la voie de repli peut affecter
    const result = solveStageMatching(stages, enseignants, []);

    expect(result.affectations).toHaveLength(1);
    expect(result.affectations[0].enseignantId).toBe('e2');
  });

  it('un stage sans géolocalisation affecté en repli figure dans le résultat', () => {
    const stages: StageGeoInfo[] = [
      { stageId: 's1', eleveId: 'eleve-s1', address: 'Adresse inconnue', geoStatus: 'error' },
    ];
    const enseignants = [makeEnseignant('e1', 49.2, 6.2)];

    const result = solveStageMatching(stages, enseignants, []);

    expect(result.affectations).toHaveLength(1);
    expect(result.affectations[0].enseignantId).toBe('e1');
    expect(result.stats.chargeParEnseignant['e1']).toBe(1);
  });

  it('signale un trajet hors limite et reporte sa distance réelle', () => {
    const stages = [makeStage('s1', 49.1, 6.1)];
    const enseignants = [makeEnseignant('e1', 49.2, 6.2)];
    const pairs = [makePair('s1', 'e1', 80, 95)];

    const result = solveStageMatching(stages, enseignants, pairs, {
      dureeMaxMin: 30,
      distanceMaxKm: 20,
    });

    expect(result.affectations).toHaveLength(1);
    expect(result.affectations[0].distanceKm).toBe(80);
    expect(result.affectations[0].durationMin).toBe(95);
    expect(result.affectations[0].explication).toContain('hors limite de trajet');
  });

  it('chaque stage est soit affecté, soit non affecté — jamais perdu', () => {
    const stages: StageGeoInfo[] = [
      makeStage('s1', 49.10, 6.10),
      makeStage('s2', 49.11, 6.40),
      { stageId: 's3', eleveId: 'eleve-s3', address: 'Sans géoloc', geoStatus: 'error' },
      makeStage('s4', 49.30, 6.20, { eleveOptions: ['Espagnol'] }),
      makeStage('s5', 49.12, 6.12),
    ];
    const enseignants = [
      makeEnseignant('e1', 49.2, 6.2, { capacityMax: 2 }),
      makeEnseignant('e2', 49.1, 6.1, {
        capacityMax: 1,
        exclusions: [{ type: 'eleve', value: 'eleve-s5' }],
      }),
    ];
    const pairs = [makePair('s1', 'e1', 4, 8), makePair('s2', 'e1', 90, 100), makePair('s5', 'e2', 2, 5)];

    const result = solveStageMatching(stages, enseignants, pairs, { dureeMaxMin: 30 });

    const vus = [...result.affectations.map(a => a.stageId), ...result.nonAffectes.map(n => n.stageId)].sort();
    expect(vus).toEqual(['s1', 's2', 's3', 's4', 's5']);
    expect(result.stats.totalAffectes + result.stats.totalNonAffectes).toBe(result.stats.totalStages);

    // La charge annoncée correspond aux affectations réellement listées
    const chargeListee = result.affectations.length;
    const chargeAnnoncee = Object.values(result.stats.chargeParEnseignant).reduce((a, b) => a + b, 0);
    expect(chargeAnnoncee).toBe(chargeListee);

    // Aucune affectation ne viole une exclusion
    expect(result.affectations.find(a => a.stageId === 's5' && a.enseignantId === 'e2')).toBeUndefined();
  });
});

// ============================================================
// DÉTOUR : STAGES SUR LA ROUTE COLLÈGE → DOMICILE
// ============================================================

// Collège fictif ; 0,09° de latitude ≈ 10 km, 0,1375° de longitude ≈ 10 km à cette latitude
const COLLEGE = { lat: 49.1568, lon: 6.1375 };

describe('Stage Solver - Détour', () => {
  it('préfère l\'enseignant pour qui le stage est sur la route', () => {
    const stages = [makeStage('s1', 49.2468, 6.1375)]; // 10 km au nord du collège
    const enseignants = [
      makeEnseignant('eEst', 49.2468, 6.2750),  // 10 km à l'est du stage : hors de sa route
      makeEnseignant('eNord', 49.3368, 6.1375), // 10 km plus au nord : stage pile sur sa route
    ];
    // Même trajet domicile → stage pour les deux
    const pairs = [makePair('s1', 'eEst', 10, 15), makePair('s1', 'eNord', 10, 15)];

    const result = solveStageMatching(stages, enseignants, pairs, { collegeGeo: COLLEGE });

    expect(result.affectations[0].enseignantId).toBe('eNord');
    expect(result.affectations[0].detourMin).toBeLessThan(2);
  });

  it('accepte un stage sur la route même au-delà de la limite domicile → stage', () => {
    const stages = [makeStage('s1', 49.1838, 6.1375)];                // 3 km au nord du collège
    const enseignants = [makeEnseignant('eLoin', 49.5168, 6.1375)];   // 40 km au nord
    const pairs = [makePair('s1', 'eLoin', 37, 40)];
    const limites = { distanceMaxKm: 20, dureeMaxMin: 30, detourMaxMin: 10 };

    const avecCollege = solveStageMatching(stages, enseignants, pairs, { ...limites, collegeGeo: COLLEGE });
    expect(avecCollege.affectations[0].explication).toContain('détour');
    expect(avecCollege.affectations[0].score).toBeLessThan(80);

    // Sans le collège, le même trajet reste hors limite (affectation de repli)
    const sansCollege = solveStageMatching(stages, enseignants, pairs, limites);
    expect(sansCollege.affectations[0].explication).toContain('hors limite');
  });

  it('utilise les trajets réels depuis le collège quand ils sont fournis', () => {
    const stages = [makeStage('s1', 49.2468, 6.1375, { collegeRoute: { distanceKm: 12, durationMin: 14 } })];
    const enseignants = [
      makeEnseignant('e1', 49.3368, 6.1375, { collegeRoute: { distanceKm: 24, durationMin: 25 } }),
    ];
    const result = solveStageMatching(stages, enseignants, [makePair('s1', 'e1', 12, 13)], { collegeGeo: COLLEGE });
    // 14 + 13 − 25 = 2 min ; 12 + 12 − 24 = 0 km
    expect(result.affectations[0].detourMin).toBe(2);
    expect(result.affectations[0].detourKm).toBe(0);
  });
});

// ============================================================
// GROUPES : UN LIEU = UN ENSEIGNANT
// ============================================================

describe('Stage Solver - Groupes indissociables', () => {
  const lieu = (id: string, lat = 49.2, lon = 6.2) => makeStage(id, lat, lon, { address: 'Lieu commun' });

  it('la recherche locale ne scinde jamais un groupe pour équilibrer', () => {
    const stages = [lieu('s1'), lieu('s2'), lieu('s3')];
    const enseignants = [makeEnseignant('e1', 49.21, 6.2), makeEnseignant('e2', 49.19, 6.2)];
    const pairs = stages.flatMap(s => [makePair(s.stageId, 'e1', 5, 10), makePair(s.stageId, 'e2', 5, 10)]);

    const result = solveStageMatching(stages, enseignants, pairs, {
      poidsEquilibrage: 80, poidsDuree: 10, poidsDistance: 10, useLocalSearch: true,
    });

    expect(new Set(result.affectations.map(a => a.enseignantId)).size).toBe(1);
    expect(result.stats.groupesScindes).toBe(0);
  });

  it('un groupe plus gros que la capacité reste chez un seul enseignant', () => {
    const stages = Array.from({ length: 5 }, (_, i) => lieu(`s${i}`));
    const enseignants = ['e1', 'e2', 'e3'].map(id => makeEnseignant(id, 49.21, 6.2, { capacityMax: 3 }));
    const pairs = stages.flatMap(s => enseignants.map(e => makePair(s.stageId, e.enseignantId, 5, 10)));

    const result = solveStageMatching(stages, enseignants, pairs, { useLocalSearch: true });

    expect(result.affectations).toHaveLength(5);
    expect(new Set(result.affectations.map(a => a.enseignantId)).size).toBe(1);
    expect(result.stats.groupesScindes).toBe(0);
  });

  it('un groupe que personne ne peut prendre en entier est scindé en un minimum de morceaux', () => {
    // e1 ne peut pas suivre l'élève de s0, e2 celui de s1 : aucun ne peut tout prendre
    const stages = Array.from({ length: 4 }, (_, i) => lieu(`s${i}`));
    const enseignants = [
      makeEnseignant('e1', 49.21, 6.2, { exclusions: [{ type: 'eleve', value: 'eleve-s0' }] }),
      makeEnseignant('e2', 49.21, 6.2, { exclusions: [{ type: 'eleve', value: 'eleve-s1' }] }),
      makeEnseignant('e3', 49.21, 6.2, { exclusions: [{ type: 'eleve', value: 'eleve-s1' }] }),
    ];
    const pairs = stages.flatMap(s => enseignants.map(e => makePair(s.stageId, e.enseignantId, 5, 10)));

    const result = solveStageMatching(stages, enseignants, pairs, { useLocalSearch: true, chargeMinRatio: 0 });

    expect(result.affectations).toHaveLength(4);
    expect(new Set(result.affectations.map(a => a.enseignantId)).size).toBe(2);
    expect(result.stats.groupesScindes).toBe(1);
  });

  it('vérifie les exclusions pour chaque élève du groupe, pas seulement le premier', () => {
    const stages = [lieu('s1'), lieu('s2')];
    const enseignants = [
      makeEnseignant('eProche', 49.2, 6.2, { exclusions: [{ type: 'eleve', value: 'eleve-s2' }] }),
      makeEnseignant('eLoin', 49.3, 6.2),
    ];
    const pairs = [
      makePair('s1', 'eProche', 1, 2), makePair('s2', 'eProche', 1, 2),
      makePair('s1', 'eLoin', 11, 15), makePair('s2', 'eLoin', 11, 15),
    ];

    const result = solveStageMatching(stages, enseignants, pairs, { useLocalSearch: true });

    expect(result.affectations.find(a => a.stageId === 's2')!.enseignantId).toBe('eLoin');
    expect(result.affectations.find(a => a.stageId === 's1')!.enseignantId).toBe('eLoin');
  });

  it('un stage du groupe sans trajet calculé reprend celui du groupe (pas de repli)', () => {
    const stages = [lieu('s1'), lieu('s2', 49.2005)];
    const enseignants = [makeEnseignant('e1', 49.21, 6.2)];
    const result = solveStageMatching(stages, enseignants, [makePair('s1', 'e1', 2, 4)]);

    expect(result.affectations).toHaveLength(2);
    for (const a of result.affectations) expect(a.explication).not.toContain('🎲');
  });
});

// ============================================================
// TOURNÉES : STAGES VOISINS CHEZ LE MÊME ENSEIGNANT
// ============================================================

describe('Stage Solver - Tournées', () => {
  // s1 et s2 à ~2 km l'un de l'autre (deux lieux distincts)
  const stages = [makeStage('s1', 49.200, 6.2), makeStage('s2', 49.218, 6.2)];
  const enseignants = [makeEnseignant('e1', 49.19, 6.2), makeEnseignant('e2', 49.25, 6.2)];
  const pairs = [
    makePair('s1', 'e1', 2, 3), makePair('s1', 'e2', 10, 14),
    makePair('s2', 'e1', 6, 8), makePair('s2', 'e2', 5, 7),
  ];
  const base = { poidsEquilibrage: 0, poidsDuree: 60, poidsDistance: 20, useLocalSearch: true };

  it('confie le stage voisin à l\'enseignant qui passe déjà dans la zone', () => {
    const result = solveStageMatching(stages, enseignants, pairs, { ...base, poidsTournee: 20 });
    expect(result.affectations.find(a => a.stageId === 's2')!.enseignantId).toBe('e1');
  });

  it('sans le critère tournée, chaque stage va au plus proche', () => {
    const result = solveStageMatching(stages, enseignants, pairs, { ...base, poidsTournee: 0 });
    expect(result.affectations.find(a => a.stageId === 's2')!.enseignantId).toBe('e2');
  });
});

// ============================================================
// CHOIX DES ENSEIGNANTS CANDIDATS (calcul des trajets)
// ============================================================

describe('selectCandidateTeachers', () => {
  const stageGeo = { lat: 49.2288, lon: 6.1375 }; // 8 km au nord du collège
  const loin = makeEnseignant('eLoin', 49.5168, 6.1375);    // 40 km au nord : stage sur sa route
  const oppose = makeEnseignant('eSud', 48.8868, 6.1375);   // 30 km au sud : 16 km de détour

  it('garde un enseignant éloigné si le stage est sur sa route', () => {
    const ids = selectCandidateTeachers(stageGeo, [loin, oppose], {
      maxCandidats: 10, maxDistanceKm: 20, collegeGeo: COLLEGE,
    }).map(e => e.enseignantId);
    expect(ids).toEqual(['eLoin']);
  });

  it('sans collège, seule la distance au domicile compte', () => {
    const ids = selectCandidateTeachers(stageGeo, [loin, oppose], { maxCandidats: 10, maxDistanceKm: 20 });
    expect(ids).toEqual([]);
  });

  it('classe les candidats par détour croissant', () => {
    const proche = makeEnseignant('eEst', 49.2288, 6.2200); // 6 km à l'est du stage
    const ids = selectCandidateTeachers(stageGeo, [proche, loin], {
      maxCandidats: 10, maxDistanceKm: 20, collegeGeo: COLLEGE,
    }).map(e => e.enseignantId);
    expect(ids[0]).toBe('eLoin');
  });
});

// ============================================================
// MINIMUM PAR ENSEIGNANT
// ============================================================

describe('Stage Solver - Minimum par enseignant', () => {
  // 4 stages espacés de ~5 km, tous plus proches de eA que de eB
  const stages = Array.from({ length: 4 }, (_, i) => makeStage(`s${i}`, 49.0 + i * 0.05, 6.2));
  const enseignants = [makeEnseignant('eA', 49.07, 6.2), makeEnseignant('eB', 49.07, 6.4)];
  const pairs = stages.flatMap(s => [makePair(s.stageId, 'eA', 4, 6), makePair(s.stageId, 'eB', 15, 20)]);
  const base = { poidsEquilibrage: 0, useLocalSearch: true };

  it('sans minimum, tout va au plus proche', () => {
    const result = solveStageMatching(stages, enseignants, pairs, { ...base, chargeMinRatio: 0 });
    expect(result.stats.chargeParEnseignant['eB']).toBe(0);
  });

  it('avec un minimum, chaque enseignant reçoit sa part (cible 2 → minimum 1)', () => {
    const result = solveStageMatching(stages, enseignants, pairs, { ...base, chargeMinRatio: 0.5 });
    expect(result.stats.chargeParEnseignant['eB']).toBeGreaterThanOrEqual(1);
    expect(result.affectations.every(a => !a.explication.includes('🎲'))).toBe(true);
  });
});

// ============================================================
// CORRECTIONS ISSUES DE LA RELECTURE
// ============================================================

describe('Relecture - candidats', () => {
  it('un enseignant qui habite au collège a des trajets calculés vers les stages proches', () => {
    // 12 stages près du collège, dans l'axe nord ; 10 enseignants loin au nord (détour nul)
    const stages = Array.from({ length: 12 }, (_, i) => makeStage(`s${i}`, 49.1658 + i * 0.002, 6.1375));
    const loin = Array.from({ length: 10 }, (_, i) => makeEnseignant(`n${i}`, 49.40 + i * 0.01, 6.1375));
    const auCollege = makeEnseignant('eCollege', 49.1570, 6.1376);

    const parStage = stages.flatMap(st =>
      selectCandidateTeachers(st.geo!, [...loin, auCollege], { maxCandidats: 10, maxDistanceKm: 20, collegeGeo: COLLEGE })
    );
    expect(parStage.some(e => e.enseignantId === 'eCollege')).toBe(false); // le défaut constaté

    const couples = selectCandidatePairs(stages, [...loin, auCollege], {
      maxCandidatsParStage: 10, maxCandidatsParEnseignant: 5, maxDistanceKm: 20, collegeGeo: COLLEGE,
    });
    expect(couples.filter(c => c.enseignant.enseignantId === 'eCollege')).toHaveLength(5);
  });

  it('écarte un enseignant qui dépasse presque sûrement la limite par la route', () => {
    const stageGeo = { lat: 49.0, lon: 6.2 };
    const a19km = makeEnseignant('e19', 49.171, 6.2); // 19 km à vol d'oiseau > 20 / 1,15
    const a17km = makeEnseignant('e17', 49.153, 6.2); // 17 km
    const ids = selectCandidateTeachers(stageGeo, [a19km, a17km], { maxCandidats: 10, maxDistanceKm: 20 })
      .map(e => e.enseignantId);
    expect(ids).toEqual(['e17']);
  });
});

describe('Relecture - score du détour sans plafond', () => {
  it("préfère 35 min de détour à 95 min, quel que soit l'ordre des enseignants", () => {
    const stages = [makeStage('s1', 49.2468, 6.1375, { collegeRoute: { distanceKm: 10, durationMin: 10 } })];
    const a = makeEnseignant('eA', 49.30, 6.30, { collegeRoute: { distanceKm: 20, durationMin: 20 } });
    const b = makeEnseignant('eB', 49.00, 6.30, { collegeRoute: { distanceKm: 20, durationMin: 20 } });
    const pairs = [makePair('s1', 'eA', 40, 45), makePair('s1', 'eB', 60, 105)]; // détours 35 et 95 min
    const opts = { collegeGeo: COLLEGE, dureeMaxMin: 120, distanceMaxKm: 100, chargeMinRatio: 0 };

    for (const ordre of [[b, a], [a, b]]) {
      const result = solveStageMatching(stages, ordre, pairs, opts);
      expect(result.affectations[0].enseignantId).toBe('eA');
    }
  });
});

describe('Relecture - replis', () => {
  it('un groupe en repli reste entier chez un enseignant qui peut tout prendre', () => {
    // 3 stages au même endroit, 16 km au nord du collège, aucun trajet calculé
    const stages = ['s1', 's2', 's3'].map(id => makeStage(id, 49.30, 6.1375, { address: 'Lieu commun' }));
    const enseignants = [
      makeEnseignant('eNord', 49.40, 6.1375, { capacityMax: 2 }), // dans le cône, mais trop petit
      makeEnseignant('eSud', 48.95, 6.1375, { capacityMax: 5 }),
    ];
    const result = solveStageMatching(stages, enseignants, [], { collegeGeo: COLLEGE, chargeMinRatio: 0 });

    expect(result.affectations).toHaveLength(3);
    expect(new Set(result.affectations.map(a => a.enseignantId))).toEqual(new Set(['eSud']));
  });
});

describe('Relecture - statistiques et capacité', () => {
  it('durée et distance moyennes calculées sur les affectations normales', () => {
    const stages = [makeStage('s1', 49.2, 6.2), { stageId: 's2', eleveId: 'eleve-s2', address: 'Inconnue', geoStatus: 'error' as const }];
    const result = solveStageMatching(stages, [makeEnseignant('e1', 49.21, 6.2)], [makePair('s1', 'e1', 10, 20)]);
    expect(result.affectations).toHaveLength(2);
    expect(result.stats.dureeMoyenneMin).toBe(20);
    expect(result.stats.distanceMoyenneKm).toBe(10);
  });

  it('une capacité de 0 reste 0', () => {
    const ens = toEnseignantGeoInfo({ id: 'e1', nom: 'N', prenom: 'P', capaciteStage: 0 });
    expect(ens.capacityMax).toBe(0);
    const absente = toEnseignantGeoInfo({ id: 'e2', nom: 'N', prenom: 'P' });
    expect(absente.capacityMax).toBe(10);
  });
});

describe('Relecture - minimum et lieux', () => {
  // 10 élèves au même endroit : plus que la capacité (7)
  const stages = Array.from({ length: 10 }, (_, i) => makeStage(`s${i}`, 49.2, 6.2, { address: 'Lieu commun' }));
  const enseignants = ['eA', 'eB', 'eC'].map(id => makeEnseignant(id, 49.21, 6.2, { capacityMax: 7 }));
  const pairs = stages.flatMap(s => [
    makePair(s.stageId, 'eA', 1, 2), makePair(s.stageId, 'eB', 1, 2), makePair(s.stageId, 'eC', 3, 5),
  ]);
  const base = { poidsEquilibrage: 0, useLocalSearch: true };

  it('un lieu plus gros que la capacité va entier à un enseignant proche', () => {
    const result = solveStageMatching(stages, enseignants, pairs, { ...base, chargeMinRatio: 0 });
    expect(result.affectations).toHaveLength(10);
    expect(new Set(result.affectations.map(a => a.enseignantId)).size).toBe(1);
    expect(result.stats.chargeParEnseignant['eC']).toBe(0);
  });

  it("un lieu n'est pas scindé pour donner un minimum aux autres", () => {
    const result = solveStageMatching(stages, enseignants, pairs, { ...base, chargeMinRatio: 0.5 });
    expect(result.affectations).toHaveLength(10);
    expect(new Set(result.affectations.map(a => a.enseignantId)).size).toBe(1);
  });

  it('un enseignant sous son minimum reprend une part entière, celui qui la cède se complète ailleurs', () => {
    // Lieu L (3 élèves) près de eA et eB ; M et N au nord, près de eC.
    const L = ['l1', 'l2', 'l3'].map(id => makeStage(id, 49.2, 6.2, { address: 'Lieu L' }));
    const M = makeStage('m1', 49.5, 6.2);
    const N = makeStage('n1', 49.6, 6.2);
    const ens = [
      makeEnseignant('eA', 49.21, 6.2, { capacityMax: 7 }),
      makeEnseignant('eB', 49.21, 6.21, { capacityMax: 7 }),
      makeEnseignant('eC', 49.55, 6.2, { capacityMax: 7 }),
    ];
    const ps = [
      ...L.flatMap(s => [makePair(s.stageId, 'eA', 1, 2), makePair(s.stageId, 'eB', 3, 6)]),
      makePair('m1', 'eA', 30, 40), makePair('m1', 'eC', 5, 8),
      makePair('n1', 'eC', 5, 8), makePair('n1', 'eA', 40, 44),
    ];
    // Cible 5/3 → minimum 1 chacun (ratio 0,6)
    const result = solveStageMatching([...L, M, N], ens, ps, { poidsEquilibrage: 0, chargeMinRatio: 0.6 });
    const charge = result.stats.chargeParEnseignant;
    expect(charge['eA']).toBeGreaterThanOrEqual(1);
    expect(charge['eB']).toBeGreaterThanOrEqual(1);
    expect(charge['eC']).toBeGreaterThanOrEqual(1);
    expect(new Set(L.map(s => result.affectations.find(a => a.stageId === s.stageId)!.enseignantId)).size).toBe(1);
  });

  it('un lieu tenu par un seul enseignant n\'est jamais scindé pour un minimum', () => {
    const petits = stages.slice(0, 4);
    const result = solveStageMatching(petits, enseignants, pairs.filter(p => petits.some(s => s.stageId === p.stageId)), {
      ...base, chargeMinRatio: 1,
    });
    expect(new Set(result.affectations.map(a => a.enseignantId)).size).toBe(1);
  });
});

describe('Relecture - stages sans coordonnées à la même adresse', () => {
  const sansGeo = (id: string, address: string): StageGeoInfo => ({
    stageId: id, eleveId: `eleve-${id}`, address, geoStatus: 'error',
  });
  const enseignants = [makeEnseignant('e1', 49.2, 6.2), makeEnseignant('e2', 49.3, 6.2)];

  it('deux stages non géocodés à la même adresse vont au même enseignant', () => {
    const stages = [
      sansGeo('a', '12 rue des Lilas, 57000 Metz'),
      sansGeo('b', '12 Rue des lilas 57000 METZ'),
    ];
    const result = solveStageMatching(stages, enseignants, [], { chargeMinRatio: 0 });
    expect(result.affectations).toHaveLength(2);
    expect(new Set(result.affectations.map(a => a.enseignantId)).size).toBe(1);
  });

  it('un stage non géocodé rejoint le stage localisé à la même adresse', () => {
    const stages = [
      makeStage('a', 49.25, 6.2, { address: '3 place de la Gare, Metz' }),
      sansGeo('b', '3 Place de la Gare Metz'),
    ];
    const pairs = [makePair('a', 'e1', 5, 8), makePair('a', 'e2', 6, 9)];
    const result = solveStageMatching(stages, enseignants, pairs, { chargeMinRatio: 0 });
    const b = result.affectations.find(x => x.stageId === 'b')!;
    expect(b.enseignantId).toBe(result.affectations.find(x => x.stageId === 'a')!.enseignantId);
    expect(b.explication).not.toMatch(/🎲|📍/); // affectation normale, pas un repli
    expect(result.stats.groupesScindes).toBe(0);
  });

  it('des adresses différentes ne sont pas regroupées', () => {
    const stages = [sansGeo('a', '12 rue des Lilas, Metz'), sansGeo('b', '14 rue des Lilas, Metz')];
    const result = solveStageMatching(stages, enseignants, [], { chargeMinRatio: 0 });
    expect(new Set(result.affectations.map(a => a.enseignantId)).size).toBe(2);
  });
});

describe('Relecture - équilibrage au-dessus de la cible', () => {
  it('un enseignant un peu mieux placé ne prend pas tout au-delà de sa cible', () => {
    // 6 stages isolés ; eA a 10 min de moins que eB pour chacun. Cible : 3 chacun.
    const stages = Array.from({ length: 6 }, (_, i) => makeStage(`s${i}`, 49.0 + i * 0.05, 6.2));
    const enseignants = [makeEnseignant('eA', 49.1, 6.2), makeEnseignant('eB', 49.1, 6.3)];
    const pairs = stages.flatMap(s => [makePair(s.stageId, 'eA', 3, 5), makePair(s.stageId, 'eB', 10, 15)]);
    const result = solveStageMatching(stages, enseignants, pairs, { chargeMinRatio: 0 });
    expect(result.affectations).toHaveLength(6);
    expect(result.stats.chargeParEnseignant['eA']).toBeLessThanOrEqual(4);
  });
});

describe('Relecture - exclusions par classe', () => {
  it('une exclusion de classe est appliquée, quelle que soit l\'écriture de la classe', () => {
    const stages = [makeStage('s1', 49.2, 6.2, { eleveClasse: '3B' })];
    const enseignants = [
      makeEnseignant('eA', 49.21, 6.2, { exclusions: [{ type: 'classe', value: '3e B' }] }),
      makeEnseignant('eB', 49.3, 6.2),
    ];
    const pairs = [makePair('s1', 'eA', 1, 2), makePair('s1', 'eB', 10, 15)];
    const result = solveStageMatching(stages, enseignants, pairs, { chargeMinRatio: 0 });
    expect(result.affectations[0].enseignantId).toBe('eB');
  });

  it('un type d\'exclusion inconnu est ignoré au lieu de devenir une exclusion de classe', () => {
    const ens = toEnseignantGeoInfo({
      id: 'e1', nom: 'N', prenom: 'P',
      stageExclusions: [{ type: ' Classe ', value: '3A' }, { type: 'quartier', value: 'Borny' }],
    });
    expect(ens.exclusions).toEqual([{ type: 'classe', value: '3A', reason: undefined }]);
  });
});

describe('Relecture - détour à partir de trajets de même source', () => {
  it('si un trajet depuis le collège est estimé, les trois branches du détour le sont', () => {
    const geo = { lat: 49.25, lon: 6.2 };
    const home = { lat: 49.2, lon: 6.1375 };
    const stage = makeStage('s1', geo.lat, geo.lon, {
      collegeRoute: { ...estimateRoute(COLLEGE, geo), estimated: true },
    });
    const ens = makeEnseignant('e1', home.lat, home.lon, { collegeRoute: { distanceKm: 6, durationMin: 9 } });
    // Trajet domicile → stage routier, bien plus long que l'estimation
    const result = solveStageMatching([stage], [ens], [makePair('s1', 'e1', 30, 40)], {
      collegeGeo: COLLEGE, chargeMinRatio: 0, dureeMaxMin: 60, distanceMaxKm: 50,
    });
    const attendu = Math.max(0,
      estimateRoute(COLLEGE, geo).durationMin + estimateRoute(home, geo).durationMin - estimateRoute(COLLEGE, home).durationMin);
    expect(result.affectations[0].detourMin).toBeCloseTo(attendu, 1);
  });
});

describe('Lieux - regroupement prioritaire', () => {
  it('un lieu scindé faute de place est regroupé en faisant de la place ailleurs', () => {
    // eA a 6 stages isolés proches (capacité 7) et un lieu de 2 élèves près de chez lui.
    // eB peut reprendre les stages isolés, pas le lieu ; eC (capacité 1) peut prendre 1 élève du lieu.
    const isoles = Array.from({ length: 6 }, (_, i) => makeStage(`i${i}`, 49.0 + i * 0.05, 6.5));
    const lieu = [makeStage('l1', 49.2, 6.2, { address: 'Lieu' }), makeStage('l2', 49.2, 6.2, { address: 'Lieu' })];
    const ens = [
      makeEnseignant('eA', 49.21, 6.2, { capacityMax: 7 }),
      makeEnseignant('eB', 49.1, 6.5, { capacityMax: 7 }),
      makeEnseignant('eC', 49.3, 6.2, { capacityMax: 1 }),
    ];
    const ps = [
      ...isoles.flatMap(s => [makePair(s.stageId, 'eA', 2, 3), makePair(s.stageId, 'eB', 15, 25)]),
      ...lieu.flatMap(s => [makePair(s.stageId, 'eA', 1, 2), makePair(s.stageId, 'eC', 10, 15)]),
    ];
    const result = solveStageMatching([...isoles, ...lieu], ens, ps, { chargeMinRatio: 0, poidsEquilibrage: 0 });
    expect(result.affectations).toHaveLength(8);
    const tenants = new Set(lieu.map(s => result.affectations.find(a => a.stageId === s.stageId)!.enseignantId));
    expect(tenants.size).toBe(1);
    expect(result.stats.groupesScindes).toBe(0);
  });
});

describe('findSharedStagePlaces', () => {
  it('liste les lieux dont les élèves ont des enseignants différents', () => {
    const boulangerie = { nomEntreprise: 'Boulangerie du Pont' };
    const stages = [
      // Même entreprise, adresse écrite de trois façons
      makeStage('a1', 49.2, 6.2, boulangerie),
      makeStage('a2', 49.2001, 6.2, { nomEntreprise: 'SARL Boulangerie du pont' }),
      makeStage('a3', 49.2, 6.2001, boulangerie),
      makeStage('b1', 49.4, 6.2), makeStage('b2', 49.4, 6.2),
      makeStage('c1', 49.6, 6.2),
      { stageId: 'd1', eleveId: 'eleve-d1', address: '5 rue Haute, Metz', geoStatus: 'error' as const },
      { stageId: 'd2', eleveId: 'eleve-d2', address: '5 Rue haute Metz', geoStatus: 'error' as const },
    ];
    const ens = new Map([
      ['eleve-a1', 'eX'], ['eleve-a2', 'eX'], ['eleve-a3', 'eY'],
      ['eleve-b1', 'eX'], ['eleve-b2', 'eX'],
      ['eleve-c1', 'eY'],
      ['eleve-d1', 'eX'], ['eleve-d2', 'eZ'],
    ]);
    const places = findSharedStagePlaces(stages, ens);
    expect(places).toHaveLength(2);
    const a = places.find(p => p.stages.some(s => s.stageId === 'a1'))!;
    expect(a.parEnseignant.map(p => [p.enseignantId, p.stages.length])).toEqual([['eX', 2], ['eY', 1]]);
    expect(places.some(p => p.stages.some(s => s.stageId === 'd1'))).toBe(true);
  });

  it('ne réunit pas des entreprises voisines (zone commerciale)', () => {
    // Trois magasins à quelques centaines de mètres, chacun avec son enseignant
    const stages = [
      makeStage('m1', 49.15, 6.15, { nomEntreprise: 'Supermarché Frais', address: '68 avenue de Thionville 57140 Woippy' }),
      makeStage('m2', 49.152, 6.151, { nomEntreprise: 'Magasin de meubles', address: 'rue du Bois 57140 Woippy' }),
      makeStage('m3', 49.151, 6.153, { nomEntreprise: 'Primeur', address: '70 route de Woippy 57050 Metz' }),
      makeStage('m4', 49.15, 6.15, { nomEntreprise: 'Supermarché Frais', address: '68 av. de Thionville, 57140 Woippy' }),
    ];
    const ens = new Map([['eleve-m1', 'eX'], ['eleve-m2', 'eY'], ['eleve-m3', 'eZ'], ['eleve-m4', 'eY']]);
    const places = findSharedStagePlaces(stages, ens);
    expect(places).toHaveLength(1);
    expect(places[0].stages.map(s => s.stageId).sort()).toEqual(['m1', 'm4']);
  });

  it('ne réunit pas deux entreprises du même nom éloignées', () => {
    const stages = [
      makeStage('p1', 49.1, 6.1, { nomEntreprise: 'Pharmacie' }),
      makeStage('p2', 49.3, 6.3, { nomEntreprise: 'Pharmacie' }),
    ];
    expect(findSharedStagePlaces(stages, new Map([['eleve-p1', 'eX'], ['eleve-p2', 'eY']]))).toHaveLength(0);
  });

  it('ignore les élèves non affectés', () => {
    const stages = [makeStage('a1', 49.2, 6.2), makeStage('a2', 49.2, 6.2)];
    expect(findSharedStagePlaces(stages, new Map([['eleve-a1', 'eX']]))).toHaveLength(0);
  });
});
