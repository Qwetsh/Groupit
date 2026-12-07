import { describe, it, expect } from 'vitest';
import type { Affectation, Eleve, Enseignant, Jury, Scenario, Stage } from '../domain/models';
import { exportAffectationSession, importAffectationSession, type ImportContext } from './affectationSessionService';

// Données entièrement fictives
const now = new Date('2026-01-01');

function eleve(id: string, nom: string, prenom: string, classe: string, extra: Partial<Eleve> = {}): Eleve {
  return { id, nom, prenom, classe, options: [], tags: [], contraintes: [], createdAt: now, updatedAt: now, ...extra };
}

function enseignant(id: string, nom: string, prenom: string, matiere: string, extra: Partial<Enseignant> = {}): Enseignant {
  return {
    id, nom, prenom, matierePrincipale: matiere, classesEnCharge: ['3A'], estProfPrincipal: false, tags: [],
    adresse: '1 rue Fictive', commune: 'Villefictive', lat: 48.1, lon: 6.1, geoStatus: 'ok',
    createdAt: now, updatedAt: now, ...extra,
  };
}

function affectation(id: string, scenarioId: string, eleveId: string, enseignantId: string, extra: Partial<Affectation> = {}): Affectation {
  return { id, scenarioId, eleveId, enseignantId, type: 'suivi_stage', metadata: {}, createdAt: now, updatedAt: now, ...extra };
}

/** Un poste vide, qui enregistre ce que l'import crée. */
function emptyStation() {
  let n = 0;
  const newId = (p: string) => `${p}-new-${++n}`;
  const store = {
    eleves: [] as Eleve[],
    enseignants: [] as Enseignant[],
    scenarios: [] as Scenario[],
    jurys: [] as Jury[],
    stages: [] as Array<Partial<Stage>>,
    affectations: [] as Array<Omit<Affectation, 'id' | 'createdAt' | 'updatedAt'>>,
    activeScenarioId: '',
  };
  const context: ImportContext = {
    eleves: [], enseignants: [], stages: [], scenarios: [], jurys: [],
    upsertStage: async (eleveId, data) => { store.stages.push({ ...data, eleveId }); return data as Stage; },
    addAffectation: async a => { store.affectations.push(a); return { ...a, id: newId('aff'), createdAt: now, updatedAt: now }; },
    deleteAffectationsByScenario: async () => { store.affectations = []; },
    updateScenarioParametres: async () => {},
    setActiveScenarioId: id => { store.activeScenarioId = id; },
    updateEnseignantGeo: async () => {},
    addScenario: async s => { const c = { ...s, id: newId('sc'), createdAt: now, updatedAt: now }; store.scenarios.push(c); return c; },
    addEleve: async e => { const c = { ...e, id: newId('el'), createdAt: now, updatedAt: now }; store.eleves.push(c); return c; },
    addEnseignant: async e => { const c = { ...e, id: newId('ens'), createdAt: now, updatedAt: now }; store.enseignants.push(c); return c; },
    addJury: async j => { const id = newId('jury'); store.jurys.push({ ...j, id, createdAt: now, updatedAt: now }); return id; },
  };
  return { store, context };
}

describe('session jointe au PDF — suivi de stage', () => {
  const scenario: Scenario = {
    id: 'sc-a', nom: 'Stage 3e', mode: 'matching', type: 'suivi_stage', createdAt: now, updatedAt: now,
    parametres: { filtresEnseignants: { enseignantIds: ['ens-a1', 'ens-a2'] } } as unknown as Scenario['parametres'],
  };
  const eleves = [
    eleve('el-a1', 'TEST1', 'Chloé', '3A', { options: ['Latin'] }),
    eleve('el-a2', 'TEST2', 'Hugo', '3B'),
  ];
  const enseignants = [
    enseignant('ens-a1', 'PROF1', 'Fictif', 'SVT', { estProfPrincipal: true, classePP: '3A' }),
    enseignant('ens-a2', 'PROF2', 'Fictif', 'Français'),
  ];
  const stages = [{ id: 'st1', eleveId: 'el-a1', nomEntreprise: 'Boulangerie Fictive', ville: 'Villefictive' } as Stage];
  const affectations = [affectation('af1', 'sc-a', 'el-a1', 'ens-a1')];

  it("ne met pas les domiciles des enseignants dans la session d'un PDF", () => {
    const session = exportAffectationSession(scenario, affectations, eleves, enseignants, stages, [], { sansDomiciles: true });
    expect(session.enseignantsGeo).toEqual([]);
    expect(JSON.stringify(session)).not.toContain('1 rue Fictive');
    // L'enseignant sélectionné sans élève est quand même emporté
    expect(session.enseignants?.map(e => e.enseignantId).sort()).toEqual(['ens-a1', 'ens-a2']);
  });

  it('recrée scénario, élèves, enseignants, stages et affectations sur un poste vide', async () => {
    const session = exportAffectationSession(scenario, affectations, eleves, enseignants, stages, [], { sansDomiciles: true });
    const { store, context } = emptyStation();
    const report = await importAffectationSession(JSON.parse(JSON.stringify(session)), context);

    expect(report.success).toBe(true);
    expect(report.scenarioCreated).toBe(true);
    expect(report.elevesCreated).toBe(2);
    expect(report.enseignantsCreated).toBe(2);
    expect(report.affectationsImported).toBe(1);

    const chloe = store.eleves.find(e => e.prenom === 'Chloé')!;
    expect(chloe).toMatchObject({ nom: 'TEST1', classe: '3A', options: ['Latin'] });
    const prof1 = store.enseignants.find(e => e.nom === 'PROF1')!;
    expect(prof1).toMatchObject({ matierePrincipale: 'SVT', estProfPrincipal: true, classePP: '3A' });
    expect(prof1.adresse).toBeUndefined();

    expect(store.affectations[0]).toMatchObject({ eleveId: chloe.id, enseignantId: prof1.id, scenarioId: store.scenarios[0].id });
    expect(store.stages.find(s => s.eleveId === chloe.id)).toMatchObject({ nomEntreprise: 'Boulangerie Fictive' });

    // Les identifiants du poste d'origine sont remplacés dans les paramètres
    const ids = (store.scenarios[0].parametres as unknown as { filtresEnseignants: { enseignantIds: string[] } })
      .filtresEnseignants.enseignantIds;
    expect(ids.sort()).toEqual(store.enseignants.map(e => e.id).sort());
    expect(store.activeScenarioId).toBe(store.scenarios[0].id);
  });

  it("réutilise les élèves et enseignants déjà présents (même nom, autres identifiants)", async () => {
    const session = exportAffectationSession(scenario, affectations, eleves, enseignants, stages);
    const { store, context } = emptyStation();
    context.eleves = [eleve('local-1', 'Test1', 'Chloe', '3A')];
    context.enseignants = [enseignant('local-p1', 'PROF1', 'Fictif', 'SVT')];

    const report = await importAffectationSession(session, context);
    expect(report.elevesCreated).toBe(1); // seul Hugo manque
    expect(report.enseignantsCreated).toBe(1); // seul PROF2 manque
    expect(store.affectations[0]).toMatchObject({ eleveId: 'local-1', enseignantId: 'local-p1' });
  });

  it('sans fonctions de création, garde le comportement historique', async () => {
    const session = exportAffectationSession(scenario, affectations, eleves, enseignants, stages);
    const { context } = emptyStation();
    delete context.addScenario;
    const report = await importAffectationSession(session, context);
    expect(report.success).toBe(false);
    expect(report.errors[0]).toContain('non trouvé');
  });
});

describe("session jointe au PDF — oral (jurys)", () => {
  const scenario: Scenario = {
    id: 'sc-o', nom: 'Oral DNB', mode: 'groupes', type: 'oral_dnb', createdAt: now, updatedAt: now,
    parametres: {} as Scenario['parametres'],
  };
  const eleves = [eleve('el-o1', 'TEST3', 'Elsa', '3A', { matieresOral: ['SVT'], tiersTemps: true })];
  const enseignants = [
    enseignant('ens-o1', 'PROF3', 'Fictif', 'SVT'),
    enseignant('ens-o2', 'PROF4', 'Fictif', 'Mathématiques'),
  ];
  const jurys: Jury[] = [{
    id: 'jury-o1', scenarioId: 'sc-o', nom: 'Jury 1', enseignantIds: ['ens-o1', 'ens-o2'],
    capaciteMax: 12, salle: 'B12', createdAt: now, updatedAt: now,
  }];
  const affectations = [affectation('af-o1', 'sc-o', 'el-o1', '', {
    juryId: 'jury-o1', type: 'oral_dnb', metadata: { heureCreneau: '09:30', salle: 'B12' },
  })];

  it('recrée le jury avec ses enseignants, et le créneau de chaque élève', async () => {
    const session = exportAffectationSession(scenario, affectations, eleves, enseignants, [], jurys, { sansDomiciles: true });
    const { store, context } = emptyStation();
    const report = await importAffectationSession(JSON.parse(JSON.stringify(session)), context);

    expect(report.success).toBe(true);
    expect(report.jurysCreated).toBe(1);
    expect(report.enseignantsCreated).toBe(2);

    const jury = store.jurys[0];
    expect(jury).toMatchObject({ nom: 'Jury 1', capaciteMax: 12, salle: 'B12', scenarioId: store.scenarios[0].id });
    expect(jury.enseignantIds.sort()).toEqual(store.enseignants.map(e => e.id).sort());

    expect(store.eleves[0]).toMatchObject({ matieresOral: ['SVT'], tiersTemps: true });
    expect(store.affectations[0]).toMatchObject({
      eleveId: store.eleves[0].id, juryId: jury.id, enseignantId: '', type: 'oral_dnb',
      metadata: { heureCreneau: '09:30', salle: 'B12' },
    });
  });

  it('rattache les élèves à un jury existant du même nom', async () => {
    const session = exportAffectationSession(scenario, affectations, eleves, enseignants, [], jurys);
    const { store, context } = emptyStation();
    context.scenarios = [scenario];
    context.jurys = [{ ...jurys[0], id: 'jury-local' }];
    const report = await importAffectationSession(session, context);
    expect(report.jurysCreated).toBe(0);
    expect(store.affectations[0].juryId).toBe('jury-local');
  });
});
