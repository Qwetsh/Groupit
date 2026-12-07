// ============================================================
// SERVICE - EXPORT/IMPORT SESSION D'AFFECTATION
// Permet de sauvegarder et restaurer l'état d'une session de matching.
// La session voyage en JSON, ou jointe aux PDF exportés : sur un poste
// qui n'a pas les élèves, les enseignants ou les jurys, l'import les crée
// avec les informations que porte la session.
// ============================================================

import type { Affectation, Eleve, Enseignant, Jury, Stage, Scenario, ScenarioParametres } from '../domain/models';

// ============================================================
// TYPES
// ============================================================

/** Versions lues. 1.1 ajoute les jurys et les informations minimales des personnes. */
const SUPPORTED_VERSIONS = ['1.0', '1.1'];
const CURRENT_VERSION = '1.1';

export interface SessionExportData {
  version: string;
  exportedAt: string;
  scenario: {
    id: string;
    nom: string;
    type: string;
    mode?: string;
    parametres: Record<string, unknown>;
  };
  affectations: AffectationExportItem[];
  nonAffectes: NonAffecteExportItem[];
  /** Coordonnées géolocalisées des enseignants (pour éviter de regéocoder) */
  enseignantsGeo: EnseignantGeoExportItem[];
  /** Enseignants de la session (affectés, membres de jury, sélectionnés) — 1.1 */
  enseignants?: EnseignantExportItem[];
  /** Jurys du scénario — 1.1 */
  jurys?: JuryExportItem[];
}

/** Ce qu'il faut pour recréer un élève absent du poste d'import. */
export interface EleveExportInfo {
  options?: string[];
  sexe?: string;
  langueEtrangere?: string;
  parcoursOral?: string;
  sujetOral?: string;
  matieresOral?: string[];
  tiersTemps?: boolean;
}

export interface AffectationExportItem {
  // Identification élève (pour matching)
  eleveId: string;
  eleveNom: string;
  elevePrenom: string;
  eleveClasse: string;
  eleve?: EleveExportInfo;
  // Identification enseignant (vide pour une affectation à un jury)
  enseignantId: string;
  enseignantNom: string;
  enseignantPrenom: string;
  enseignantMatiere: string;
  // Jury (oral)
  juryId?: string;
  juryNom?: string;
  // Données du stage
  stage: StageExportData | null;
  // Métadonnées affectation
  metadata?: Record<string, unknown>;
  scoreTotal?: number;
  scoreDetail?: Record<string, number>;
}

export interface NonAffecteExportItem {
  eleveId: string;
  eleveNom: string;
  elevePrenom: string;
  eleveClasse: string;
  eleve?: EleveExportInfo;
  stage: StageExportData | null;
}

export interface StageExportData {
  nomEntreprise?: string;
  adresse?: string;
  codePostal?: string;
  ville?: string;
  lat?: number;
  lon?: number;
  geoStatus?: string;
  geoPrecision?: string;
  tuteur?: string;
  tuteurTel?: string;
  tuteurEmail?: string;
  secteurActivite?: string;
  dateDebut?: string;
  dateFin?: string;
}

export interface EnseignantGeoExportItem {
  enseignantId: string;
  enseignantNom: string;
  enseignantPrenom: string;
  adresse?: string;
  commune?: string;
  lat?: number;
  lon?: number;
  geoStatus?: string;
}

export interface EnseignantExportItem {
  enseignantId: string;
  nom: string;
  prenom: string;
  matierePrincipale: string;
  estProfPrincipal?: boolean;
  classePP?: string;
  classesEnCharge?: string[];
}

export interface JuryExportItem {
  juryId: string;
  nom: string;
  capaciteMax: number;
  enseignantIds: string[];
  suppleantsIds?: string[];
  salle?: string;
  horaire?: string;
}

export interface ExportSessionOptions {
  /**
   * Session destinée à être jointe à un PDF diffusé : les domiciles des
   * enseignants (adresse et coordonnées) n'y figurent pas.
   */
  sansDomiciles?: boolean;
}

// Rapport d'import
export interface ImportReport {
  success: boolean;
  scenarioMatched: boolean;
  scenarioCreated: boolean;
  scenarioName: string;
  scenarioActivated: boolean;
  parametresRestored: boolean;
  affectationsImported: number;
  affectationsSkipped: number;
  stagesUpdated: number;
  enseignantsGeoUpdated: number;
  elevesMatched: number;
  elevesCreated: number;
  elevesNotFound: Array<{ nom: string; prenom: string; classe: string }>;
  enseignantsMatched: number;
  enseignantsCreated: number;
  enseignantsNotFound: Array<{ nom: string; prenom: string }>;
  jurysCreated: number;
  warnings: string[];
  errors: string[];
}

// ============================================================
// EXPORT FUNCTION
// ============================================================

function eleveInfo(eleve: Eleve | undefined): EleveExportInfo | undefined {
  if (!eleve) return undefined;
  const info: EleveExportInfo = {};
  if (eleve.options?.length) info.options = eleve.options;
  if (eleve.sexe) info.sexe = eleve.sexe;
  if (eleve.langueEtrangere) info.langueEtrangere = eleve.langueEtrangere;
  if (eleve.parcoursOral) info.parcoursOral = eleve.parcoursOral;
  if (eleve.sujetOral) info.sujetOral = eleve.sujetOral;
  if (eleve.matieresOral?.length) info.matieresOral = eleve.matieresOral;
  if (eleve.tiersTemps) info.tiersTemps = true;
  return Object.keys(info).length > 0 ? info : undefined;
}

export function exportAffectationSession(
  scenario: Scenario,
  affectations: Affectation[],
  eleves: Eleve[],
  enseignants: Enseignant[],
  stages: Stage[],
  jurys: Jury[] = [],
  options: ExportSessionOptions = {}
): SessionExportData {
  const elevesById = new Map(eleves.map(e => [e.id, e]));
  const enseignantsById = new Map(enseignants.map(e => [e.id, e]));
  const stagesByEleveId = new Map(stages.map(s => [s.eleveId, s]));
  const scenarioJurys = jurys.filter(j => j.scenarioId === scenario.id);
  const jurysById = new Map(scenarioJurys.map(j => [j.id, j]));

  // Filtrer les affectations du scénario
  const scenarioAffectations = affectations.filter(a => a.scenarioId === scenario.id);
  const affectedEleveIds = new Set(scenarioAffectations.map(a => a.eleveId));

  // Élèves du scénario (filtrés selon les paramètres)
  const scenarioEleves = getScenarioEleves(eleves, scenario);

  // Exporter les affectations
  const exportedAffectations: AffectationExportItem[] = scenarioAffectations.map(aff => {
    const eleve = elevesById.get(aff.eleveId);
    const enseignant = aff.enseignantId ? enseignantsById.get(aff.enseignantId) : undefined;
    const jury = aff.juryId ? jurysById.get(aff.juryId) : undefined;
    const stage = stagesByEleveId.get(aff.eleveId);
    const metadata = aff.metadata && Object.keys(aff.metadata).length > 0
      ? aff.metadata as Record<string, unknown>
      : undefined;

    return {
      eleveId: aff.eleveId,
      eleveNom: eleve?.nom || '',
      elevePrenom: eleve?.prenom || '',
      eleveClasse: eleve?.classe || '',
      eleve: eleveInfo(eleve),
      enseignantId: aff.enseignantId || '',
      enseignantNom: enseignant?.nom || '',
      enseignantPrenom: enseignant?.prenom || '',
      enseignantMatiere: enseignant?.matierePrincipale || '',
      ...(aff.juryId ? { juryId: aff.juryId, juryNom: jury?.nom || '' } : {}),
      stage: stage ? exportStage(stage) : null,
      ...(metadata ? { metadata } : {}),
      scoreTotal: aff.scoreTotal,
      scoreDetail: aff.scoreDetail,
    };
  });

  // Exporter les élèves non affectés
  const nonAffectes: NonAffecteExportItem[] = scenarioEleves
    .filter(e => !affectedEleveIds.has(e.id!))
    .map(eleve => {
      const stage = stagesByEleveId.get(eleve.id!);
      return {
        eleveId: eleve.id!,
        eleveNom: eleve.nom,
        elevePrenom: eleve.prenom,
        eleveClasse: eleve.classe,
        eleve: eleveInfo(eleve),
        stage: stage ? exportStage(stage) : null,
      };
    });

  // Enseignants de la session : affectés, membres d'un jury, sélectionnés
  const usedEnseignantIds = new Set(scenarioAffectations.map(a => a.enseignantId).filter(Boolean));
  for (const j of scenarioJurys) {
    for (const id of [...j.enseignantIds, ...(j.suppleantsIds ?? [])]) usedEnseignantIds.add(id);
  }
  for (const id of scenario.parametres.filtresEnseignants?.enseignantIds ?? []) usedEnseignantIds.add(id);

  const sessionEnseignants = enseignants.filter(e => usedEnseignantIds.has(e.id!));

  const exportedEnseignants: EnseignantExportItem[] = sessionEnseignants.map(ens => ({
    enseignantId: ens.id!,
    nom: ens.nom,
    prenom: ens.prenom,
    matierePrincipale: ens.matierePrincipale,
    ...(ens.estProfPrincipal ? { estProfPrincipal: true, classePP: ens.classePP } : {}),
    ...(ens.classesEnCharge?.length ? { classesEnCharge: ens.classesEnCharge } : {}),
  }));

  // Coordonnées des enseignants (pas dans un PDF diffusé : ce sont des domiciles)
  const enseignantsGeo: EnseignantGeoExportItem[] = options.sansDomiciles
    ? []
    : sessionEnseignants
      .filter(e => scenarioAffectations.some(a => a.enseignantId === e.id))
      .map(ens => ({
        enseignantId: ens.id!,
        enseignantNom: ens.nom,
        enseignantPrenom: ens.prenom,
        adresse: ens.adresse,
        commune: ens.commune,
        lat: ens.lat,
        lon: ens.lon,
        geoStatus: ens.geoStatus,
      }));

  const exportedJurys: JuryExportItem[] = scenarioJurys.map(j => ({
    juryId: j.id,
    nom: j.nom,
    capaciteMax: j.capaciteMax,
    enseignantIds: [...j.enseignantIds],
    ...(j.suppleantsIds?.length ? { suppleantsIds: [...j.suppleantsIds] } : {}),
    ...(j.salle ? { salle: j.salle } : {}),
    ...(j.horaire ? { horaire: j.horaire } : {}),
  }));

  return {
    version: CURRENT_VERSION,
    exportedAt: new Date().toISOString(),
    scenario: {
      id: scenario.id!,
      nom: scenario.nom,
      type: scenario.type,
      mode: scenario.mode,
      parametres: scenario.parametres as unknown as Record<string, unknown>,
    },
    affectations: exportedAffectations,
    nonAffectes,
    enseignantsGeo,
    enseignants: exportedEnseignants,
    jurys: exportedJurys,
  };
}

function exportStage(stage: Stage): StageExportData {
  return {
    nomEntreprise: stage.nomEntreprise,
    adresse: stage.adresse,
    codePostal: stage.codePostal,
    ville: stage.ville,
    lat: stage.lat,
    lon: stage.lon,
    geoStatus: stage.geoStatus,
    geoPrecision: stage.geoPrecision,
    tuteur: stage.tuteur,
    tuteurTel: stage.tuteurTel,
    tuteurEmail: stage.tuteurEmail,
    secteurActivite: stage.secteurActivite,
    dateDebut: stage.dateDebut,
    dateFin: stage.dateFin,
  };
}

function getScenarioEleves(eleves: Eleve[], scenario: Scenario): Eleve[] {
  const filtres = scenario.parametres.filtresEleves;
  if (!filtres) return eleves;

  return eleves.filter(e => {
    // Filtre par niveau
    if (filtres.niveaux && filtres.niveaux.length > 0) {
      const niveau = e.classe?.match(/^(\d)/)?.[1] + 'e';
      if (!filtres.niveaux.includes(niveau as never)) return false;
    }
    // Filtre par classe
    if (filtres.classes && filtres.classes.length > 0) {
      if (!filtres.classes.includes(e.classe)) return false;
    }
    return true;
  });
}

// ============================================================
// DOWNLOAD HELPER
// ============================================================

export function downloadSessionAsJson(data: SessionExportData, filename?: string): void {
  const json = JSON.stringify(data, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);

  const a = document.createElement('a');
  a.href = url;
  a.download = filename || `affectation-${data.scenario.nom}-${new Date().toISOString().split('T')[0]}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Defer revocation to let the browser finish downloading
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ============================================================
// IMPORT FUNCTION
// ============================================================

export interface ImportContext {
  eleves: Eleve[];
  enseignants: Enseignant[];
  stages: Stage[];
  scenarios: Scenario[];
  /** Jurys déjà présents (tous scénarios) */
  jurys?: Jury[];
  // Callbacks pour créer/mettre à jour les données
  upsertStage: (eleveId: string, stageData: Partial<Stage>) => Promise<Stage>;
  addAffectation: (affectation: Omit<Affectation, 'id' | 'createdAt' | 'updatedAt'>) => Promise<Affectation>;
  deleteAffectationsByScenario: (scenarioId: string) => Promise<void>;
  // Callbacks pour restaurer le scénario
  updateScenarioParametres: (id: string, parametres: Partial<ScenarioParametres>) => Promise<void>;
  setActiveScenarioId: (id: string) => void;
  // Callback pour restaurer les coordonnées des enseignants
  updateEnseignantGeo: (id: string, geo: { lat?: number; lon?: number; geoStatus?: Enseignant['geoStatus'] }) => Promise<void>;
  // Création de ce qui manque sur ce poste (sans ces callbacks : signalé comme non trouvé)
  addScenario?: (scenario: Omit<Scenario, 'id' | 'createdAt' | 'updatedAt'>) => Promise<Scenario>;
  addEleve?: (eleve: Omit<Eleve, 'id' | 'createdAt' | 'updatedAt'>) => Promise<Eleve>;
  addEnseignant?: (enseignant: Omit<Enseignant, 'id' | 'createdAt' | 'updatedAt'>) => Promise<Enseignant>;
  addJury?: (jury: Omit<Jury, 'id' | 'createdAt' | 'updatedAt' | 'stats'>) => Promise<string>;
}

interface PersonRef {
  id: string;
  nom: string;
  prenom: string;
}

/** Remplace, partout dans les paramètres, les identifiants du poste d'origine. */
function remapIds(value: unknown, idMap: Map<string, string>): unknown {
  if (typeof value === 'string') return idMap.get(value) ?? value;
  if (Array.isArray(value)) return value.map(v => remapIds(v, idMap));
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = remapIds(v, idMap);
    return out;
  }
  return value;
}

export async function importAffectationSession(
  data: SessionExportData,
  context: ImportContext
): Promise<ImportReport> {
  const report: ImportReport = {
    success: false,
    scenarioMatched: false,
    scenarioCreated: false,
    scenarioName: data.scenario.nom,
    scenarioActivated: false,
    parametresRestored: false,
    affectationsImported: 0,
    affectationsSkipped: 0,
    stagesUpdated: 0,
    enseignantsGeoUpdated: 0,
    elevesMatched: 0,
    elevesCreated: 0,
    elevesNotFound: [],
    enseignantsMatched: 0,
    enseignantsCreated: 0,
    enseignantsNotFound: [],
    jurysCreated: 0,
    warnings: [],
    errors: [],
  };

  try {
    // Vérifier la version
    if (!SUPPORTED_VERSIONS.includes(data.version)) {
      report.errors.push(`Version non supportée: ${data.version}`);
      return report;
    }

    // Trouver le scénario correspondant
    let scenario = context.scenarios.find(s =>
      s.id === data.scenario.id ||
      (s.nom === data.scenario.nom && s.type === data.scenario.type)
    );

    if (!scenario && !context.addScenario) {
      report.errors.push(`Scénario "${data.scenario.nom}" non trouvé. Créez d'abord un scénario de type "${data.scenario.type}".`);
      return report;
    }
    report.scenarioMatched = !!scenario;

    // Identifiants du poste d'origine → identifiants de ce poste
    const idMap = new Map<string, string>();

    // ---------- Enseignants ----------
    const enseignantsById = new Map(context.enseignants.map(e => [e.id, e]));
    const enseignantsByNomPrenom = new Map<string, Enseignant>();
    for (const e of context.enseignants) {
      enseignantsByNomPrenom.set(normalizeKey(`${e.nom}|${e.prenom}`), e);
    }
    const enseignantInfoById = new Map((data.enseignants ?? []).map(e => [e.enseignantId, e]));
    const enseignantFailed = new Set<string>();

    const resolveEnseignant = async (ref: PersonRef & { matiere?: string }): Promise<Enseignant | undefined> => {
      if (!ref.id && !ref.nom) return undefined;
      const known = idMap.get(ref.id);
      if (known) return enseignantsById.get(known);
      if (enseignantFailed.has(ref.id)) return undefined;

      const info = enseignantInfoById.get(ref.id);
      const nom = ref.nom || info?.nom || '';
      const prenom = ref.prenom || info?.prenom || '';
      const key = normalizeKey(`${nom}|${prenom}`);
      let enseignant = enseignantsById.get(ref.id) ?? (nom ? enseignantsByNomPrenom.get(key) : undefined);

      if (!enseignant && context.addEnseignant && nom) {
        try {
          enseignant = await context.addEnseignant({
            nom,
            prenom,
            matierePrincipale: info?.matierePrincipale || ref.matiere || '',
            classesEnCharge: info?.classesEnCharge ?? [],
            estProfPrincipal: info?.estProfPrincipal ?? false,
            ...(info?.classePP ? { classePP: info.classePP } : {}),
            tags: [],
          });
          enseignantsById.set(enseignant.id, enseignant);
          enseignantsByNomPrenom.set(key, enseignant);
          report.enseignantsCreated++;
        } catch (err) {
          report.warnings.push(`Erreur création enseignant ${prenom} ${nom}: ${err}`);
        }
      }

      if (!enseignant) {
        enseignantFailed.add(ref.id);
        if (nom) report.enseignantsNotFound.push({ nom, prenom });
        return undefined;
      }
      idMap.set(ref.id, enseignant.id);
      return enseignant;
    };

    // Tous les enseignants de la session, même sans élève (sélection, jurys)
    for (const info of data.enseignants ?? []) {
      await resolveEnseignant({ id: info.enseignantId, nom: info.nom, prenom: info.prenom, matiere: info.matierePrincipale });
    }

    // ---------- Élèves ----------
    const elevesById = new Map(context.eleves.map(e => [e.id, e]));
    const elevesByNomPrenomClasse = new Map<string, Eleve>();
    for (const e of context.eleves) {
      elevesByNomPrenomClasse.set(normalizeKey(`${e.nom}|${e.prenom}|${e.classe}`), e);
    }

    const resolveEleve = async (
      item: { eleveId: string; eleveNom: string; elevePrenom: string; eleveClasse: string; eleve?: EleveExportInfo },
      reportMissing: boolean
    ): Promise<Eleve | undefined> => {
      const known = idMap.get(item.eleveId);
      if (known) return elevesById.get(known);

      const key = normalizeKey(`${item.eleveNom}|${item.elevePrenom}|${item.eleveClasse}`);
      let eleve = elevesById.get(item.eleveId) ?? elevesByNomPrenomClasse.get(key);

      if (!eleve && context.addEleve && item.eleveNom) {
        const info = item.eleve ?? {};
        try {
          eleve = await context.addEleve({
            nom: item.eleveNom,
            prenom: item.elevePrenom,
            classe: item.eleveClasse,
            options: info.options ?? [],
            tags: [],
            contraintes: [],
            ...(info.sexe ? { sexe: info.sexe as Eleve['sexe'] } : {}),
            ...(info.langueEtrangere ? { langueEtrangere: info.langueEtrangere } : {}),
            ...(info.parcoursOral ? { parcoursOral: info.parcoursOral } : {}),
            ...(info.sujetOral ? { sujetOral: info.sujetOral } : {}),
            ...(info.matieresOral ? { matieresOral: info.matieresOral } : {}),
            ...(info.tiersTemps ? { tiersTemps: true } : {}),
          });
          elevesById.set(eleve.id, eleve);
          elevesByNomPrenomClasse.set(key, eleve);
          report.elevesCreated++;
        } catch (err) {
          report.warnings.push(`Erreur création élève ${item.elevePrenom} ${item.eleveNom}: ${err}`);
        }
      }

      if (!eleve) {
        if (reportMissing) {
          report.elevesNotFound.push({ nom: item.eleveNom, prenom: item.elevePrenom, classe: item.eleveClasse });
        }
        return undefined;
      }
      idMap.set(item.eleveId, eleve.id);
      return eleve;
    };

    // Résoudre les élèves avant le scénario : ses filtres peuvent les citer
    for (const affItem of data.affectations) await resolveEleve(affItem, false);
    for (const nonAff of data.nonAffectes) await resolveEleve(nonAff, false);
    for (const affItem of data.affectations) {
      if (affItem.enseignantId || affItem.enseignantNom) {
        await resolveEnseignant({
          id: affItem.enseignantId,
          nom: affItem.enseignantNom,
          prenom: affItem.enseignantPrenom,
          matiere: affItem.enseignantMatiere,
        });
      }
    }
    for (const jury of data.jurys ?? []) {
      for (const id of [...jury.enseignantIds, ...(jury.suppleantsIds ?? [])]) {
        if (!idMap.has(id)) await resolveEnseignant({ id, nom: '', prenom: '' });
      }
    }

    // ---------- Scénario ----------
    const parametres = data.scenario.parametres
      ? remapIds(data.scenario.parametres, idMap) as Partial<ScenarioParametres>
      : undefined;

    if (!scenario) {
      try {
        scenario = await context.addScenario!({
          nom: data.scenario.nom,
          type: data.scenario.type as Scenario['type'],
          mode: (data.scenario.mode as Scenario['mode']) || 'matching',
          parametres: (parametres ?? {}) as ScenarioParametres,
        });
        report.scenarioCreated = true;
        report.parametresRestored = !!parametres;
      } catch (err) {
        report.errors.push(`Impossible de créer le scénario "${data.scenario.nom}": ${err}`);
        return report;
      }
    } else if (parametres) {
      // Restaurer les paramètres du scénario (filtres, critères, etc.)
      try {
        await context.updateScenarioParametres(scenario.id!, parametres);
        report.parametresRestored = true;
      } catch (err) {
        report.warnings.push(`Erreur lors de la restauration des paramètres du scénario: ${err}`);
      }
    }

    // Activer le scénario
    try {
      context.setActiveScenarioId(scenario.id!);
      report.scenarioActivated = true;
    } catch (err) {
      report.warnings.push(`Erreur lors de l'activation du scénario: ${err}`);
    }

    // ---------- Jurys ----------
    const juryIdMap = new Map<string, string>();
    const scenarioJurys = (context.jurys ?? []).filter(j => j.scenarioId === scenario!.id);
    for (const jury of data.jurys ?? []) {
      const existing = scenarioJurys.find(j => j.id === jury.juryId)
        ?? scenarioJurys.find(j => normalizeKey(j.nom) === normalizeKey(jury.nom));
      if (existing) {
        juryIdMap.set(jury.juryId, existing.id);
        continue;
      }
      if (!context.addJury) {
        report.warnings.push(`Jury "${jury.nom}" absent : créez-le, puis réimportez.`);
        continue;
      }
      const mapIds = (ids: string[]) => ids.map(id => idMap.get(id)).filter((id): id is string => !!id);
      try {
        const newId = await context.addJury({
          scenarioId: scenario.id!,
          nom: jury.nom,
          capaciteMax: jury.capaciteMax,
          enseignantIds: mapIds(jury.enseignantIds),
          ...(jury.suppleantsIds?.length ? { suppleantsIds: mapIds(jury.suppleantsIds) } : {}),
          ...(jury.salle ? { salle: jury.salle } : {}),
          ...(jury.horaire ? { horaire: jury.horaire } : {}),
        });
        juryIdMap.set(jury.juryId, newId);
        report.jurysCreated++;
      } catch (err) {
        report.warnings.push(`Erreur création jury "${jury.nom}": ${err}`);
      }
    }

    // Restaurer les coordonnées des enseignants
    for (const ensGeo of data.enseignantsGeo ?? []) {
      const enseignantId = idMap.get(ensGeo.enseignantId);
      if (enseignantId && ensGeo.lat && ensGeo.lon && ensGeo.geoStatus === 'ok') {
        try {
          await context.updateEnseignantGeo(enseignantId, {
            lat: ensGeo.lat,
            lon: ensGeo.lon,
            geoStatus: ensGeo.geoStatus as Enseignant['geoStatus'],
          });
          report.enseignantsGeoUpdated++;
        } catch (err) {
          report.warnings.push(`Erreur mise à jour géo enseignant ${ensGeo.enseignantPrenom} ${ensGeo.enseignantNom}: ${err}`);
        }
      }
    }

    // Supprimer les affectations existantes du scénario
    await context.deleteAffectationsByScenario(scenario.id!);

    // Track unique matched enseignants
    const matchedEnseignantIds = new Set<string>();

    const upsertStageFor = async (eleve: Eleve, stage: StageExportData) => {
      try {
        await context.upsertStage(eleve.id!, {
          eleveId: eleve.id,
          eleveNom: eleve.nom,
          elevePrenom: eleve.prenom,
          eleveClasse: eleve.classe,
          ...stage,
          geoStatus: stage.geoStatus as Stage['geoStatus'],
          geoPrecision: stage.geoPrecision as Stage['geoPrecision'],
        });
        report.stagesUpdated++;
      } catch (err) {
        report.warnings.push(`Erreur mise à jour stage pour ${eleve.prenom} ${eleve.nom}: ${err}`);
      }
    };

    // Traiter les affectations
    for (const affItem of data.affectations) {
      const eleve = await resolveEleve(affItem, true);
      if (!eleve) {
        report.affectationsSkipped++;
        continue;
      }

      let enseignantId = '';
      let juryId: string | undefined;
      if (affItem.juryId) {
        juryId = juryIdMap.get(affItem.juryId);
        if (!juryId) {
          report.warnings.push(`Jury "${affItem.juryNom || affItem.juryId}" introuvable pour ${eleve.prenom} ${eleve.nom}.`);
          report.affectationsSkipped++;
          continue;
        }
        // Une affectation à un jury peut aussi porter un enseignant
        if (affItem.enseignantId) enseignantId = idMap.get(affItem.enseignantId) ?? '';
      } else {
        const enseignant = await resolveEnseignant({
          id: affItem.enseignantId,
          nom: affItem.enseignantNom,
          prenom: affItem.enseignantPrenom,
          matiere: affItem.enseignantMatiere,
        });
        if (!enseignant) {
          report.affectationsSkipped++;
          continue;
        }
        enseignantId = enseignant.id!;
        matchedEnseignantIds.add(enseignantId);
      }

      report.elevesMatched++;

      // Mettre à jour le stage si présent
      if (affItem.stage) await upsertStageFor(eleve, affItem.stage);

      // Créer l'affectation
      try {
        await context.addAffectation({
          eleveId: eleve.id!,
          enseignantId,
          ...(juryId ? { juryId } : {}),
          scenarioId: scenario.id!,
          type: (scenario.type || data.scenario.type || 'suivi_stage') as Affectation['type'],
          metadata: (affItem.metadata ? remapIds(affItem.metadata, idMap) : {}) as Affectation['metadata'],
          scoreTotal: affItem.scoreTotal,
          scoreDetail: affItem.scoreDetail,
        });
        report.affectationsImported++;
      } catch (err) {
        report.errors.push(`Erreur création affectation pour ${eleve.prenom} ${eleve.nom}: ${err}`);
        report.affectationsSkipped++;
      }
    }

    // Set unique enseignant count
    report.enseignantsMatched = matchedEnseignantIds.size;

    // Traiter les élèves non affectés (mettre à jour leurs stages)
    for (const nonAff of data.nonAffectes) {
      const eleve = await resolveEleve(nonAff, false);
      if (eleve && nonAff.stage) await upsertStageFor(eleve, nonAff.stage);
    }

    report.success = report.errors.length === 0;

  } catch (err) {
    report.errors.push(`Erreur générale: ${err}`);
  }

  return report;
}

// ============================================================
// HELPERS
// ============================================================

function normalizeKey(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // Remove accents
    .replace(/\s+/g, ' ')
    .trim();
}

// ============================================================
// FILE PARSING
// ============================================================

function isPdfFile(file: File): boolean {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
}

function validateSession(data: unknown): SessionExportData {
  const session = data as SessionExportData;
  if (!session || !session.version || !session.scenario || !session.affectations) {
    throw new Error('Format de fichier invalide');
  }
  session.nonAffectes ??= [];
  session.enseignantsGeo ??= [];
  return session;
}

/** Lit une session : fichier JSON, ou PDF exporté par Groupit. */
export async function parseSessionFile(file: File): Promise<SessionExportData> {
  if (isPdfFile(file)) {
    const { readSessionFromPdf } = await import('../infrastructure/export/pdfSession');
    let data: unknown;
    try {
      data = await readSessionFromPdf(await file.arrayBuffer());
    } catch (err) {
      throw new Error(`Lecture du PDF impossible : ${err instanceof Error ? err.message : err}`);
    }
    if (!data) {
      throw new Error(
        "Ce PDF ne contient pas de session Groupit. Il a peut-être été imprimé ou réenregistré par un autre logiciel : utilisez le PDF tel qu'il a été exporté par Groupit."
      );
    }
    return validateSession(data);
  }

  const content = await file.text();
  try {
    return validateSession(JSON.parse(content));
  } catch (err) {
    throw new Error(`Erreur de parsing: ${err instanceof Error ? err.message : err}`);
  }
}
