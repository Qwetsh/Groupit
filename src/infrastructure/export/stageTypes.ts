// ============================================================
// TYPES POUR L'EXPORT SUIVI DE STAGE
// ============================================================

// Types pour l'export Suivi de Stage

// ============================================================
// DONNÉES STRUCTURÉES POUR L'EXPORT STAGE
// ============================================================

/**
 * Représentation d'un élève avec son stage pour l'export
 */
export interface StageExportEleveData {
  eleveId: string;
  nom: string;
  prenom: string;
  classe: string;
  
  // Infos du stage
  stageId?: string;
  entreprise: string;
  adresseComplete: string;
  ville: string;
  codePostal?: string;
  tuteur?: string;
  tuteurEmail?: string;
  tuteurTel?: string;
  secteurActivite?: string;
  
  // Dates
  dateDebut?: string;
  dateFin?: string;
  
  // Géolocalisation & distance
  lat?: number;
  lon?: number;
  distanceKm?: number;
  dureeEstimeeMin?: number;
  dureeMin?: number;           // alias pour dureeEstimeeMin
  adresseStage?: string;       // alias pour adresseComplete
  isDistanceApprox: boolean;   // true si fallback ville utilisé
  geoPrecision?: 'FULL' | 'CITY' | 'TOWNHALL' | 'NONE';

  /** Élèves au même lieu de stage suivis par un autre enseignant */
  lieuPartageAvec?: Array<{ eleve: string; enseignant: string }>;
  
  // Métadonnées pour extensions futures
  metadata?: Record<string, unknown>;
}

/**
 * Représentation d'un enseignant avec ses élèves suivis
 */
export interface StageExportEnseignantData {
  enseignantId: string;
  nom: string;
  prenom: string;
  matierePrincipale: string;
  email?: string;
  
  // Géolocalisation enseignant
  adresse?: string;
  commune?: string;
  lat?: number;
  lon?: number;
  
  // Élèves suivis
  eleves: StageExportEleveData[];
  
  // Statistiques
  nbEleves: number;
  distanceTotaleKm: number;
  distanceMoyenneKm: number;
  nbDistancesApprox: number;  // Combien de distances approximatives
}

/**
 * Élève/Stage non affecté
 */
export interface StageExportUnassignedData {
  eleveId: string;
  nom: string;
  prenom: string;
  classe: string;
  entreprise?: string;
  adresse?: string;
  adresseStage?: string;  // alias pour adresse
  ville?: string;
  raisons: string[];
}

/**
 * Lieu de stage dont les élèves sont suivis par plusieurs enseignants
 */
export interface StageExportSharedPlaceData {
  entreprise: string;
  adresse: string;
  nbEleves: number;
  /** La plus grosse part d'abord */
  parEnseignant: Array<{ enseignant: string; eleves: string[] }>;
}

/**
 * Résultat complet d'export pour suivi de stage
 */
export interface StageExportResultData {
  // Métadonnées
  scenarioId: string;
  scenarioName: string;
  dateExport: string;
  anneeScolaire?: string;
  etablissement?: string;
  
  // Données par enseignant
  enseignants: StageExportEnseignantData[];
  
  // Non affectés
  unassigned: StageExportUnassignedData[];

  /** Lieux de stage suivis par plusieurs enseignants */
  lieuxPartages?: StageExportSharedPlaceData[];
  
  // Stats globales
  stats: {
    totalStages: number;
    totalAffectes: number;
    totalNonAffectes: number;
    tauxAffectation: number;
    nbEnseignants: number;
    distanceTotaleGlobaleKm: number;
    distanceMoyenneGlobaleKm: number;
    distanceMoyenneKm?: number;    // alias pour compatibilité
    distanceMaxKm?: number;
    dureeMoyenneMin?: number;
    nbTuteurs?: number;
    nbDistancesApprox: number;
  };
}

// ============================================================
// OPTIONS D'EXPORT STAGE
// ============================================================

/**
 * Options pour l'export CSV Stage
 */
export interface StageCsvExportOptions {
  // Colonnes
  includeGeoDetails: boolean;      // lat/lon
  includeContactInfo: boolean;     // tuteur, email, tel
  includeDates: boolean;           // dateDebut, dateFin
  includeDistanceApproxFlag: boolean;
  includeAdresse?: boolean;        // adresse du stage
  includeDistance?: boolean;       // distance en km
  includeDuration?: boolean;       // durée estimée en min

  // Format
  separator: ',' | ';' | '\t';
  includeHeaders: boolean;
  includeUnassignedSheet: boolean;
  encoding: 'utf-8' | 'latin1';
}

/**
 * Options pour l'export PDF Stage
 */
export interface StagePdfExportOptions {
  // En-tête
  headerSchoolName?: string;
  headerYear?: string;
  headerScenarioName?: string;
  collegeName?: string;
  collegeAddress?: string;

  // Logos institutionnels
  showLogoAcademie: boolean;        // Logo Académie Grand Est (gauche)
  showLogoEducationNationale: boolean; // Logo Éducation Nationale (droite)

  // Contenu par enseignant
  includeLetterIntro: boolean;
  includeMap: boolean;             // Image carte statique (futur)
  includeContactInfo: boolean;
  includeDates: boolean;
  includeDistanceWarning: boolean; // Mention "distances indicatives"

  // Pages supplémentaires
  includeUnassignedPage: boolean;
  includeSummaryPage: boolean;
  /** Page listant les lieux suivis par plusieurs enseignants (si il y en a) */
  includeSharedPlacesPage?: boolean;

  // Mise en page
  orientation: 'portrait' | 'landscape';
  pageSize: 'A4' | 'LETTER';
  fontSize: 'small' | 'medium' | 'large';
}

// ============================================================
// VALEURS PAR DÉFAUT
// ============================================================

export const DEFAULT_STAGE_CSV_OPTIONS: StageCsvExportOptions = {
  includeGeoDetails: false,
  includeContactInfo: true,
  includeDates: true,
  includeDistanceApproxFlag: true,
  separator: ';',
  includeHeaders: true,
  includeUnassignedSheet: true,
  encoding: 'utf-8',
};

export const DEFAULT_STAGE_PDF_OPTIONS: StagePdfExportOptions = {
  showLogoAcademie: true,
  showLogoEducationNationale: true,
  includeLetterIntro: true,
  includeMap: false,  // Désactivé - API carte statique non disponible
  includeContactInfo: true,
  includeDates: true,
  includeDistanceWarning: true,
  includeUnassignedPage: true,
  includeSummaryPage: false,
  includeSharedPlacesPage: true,
  orientation: 'portrait',
  pageSize: 'A4',
  fontSize: 'medium',
};

/**
 * « Emma Petit (Paul Exemple), Chloé Simon (Paul Exemple) » : élèves du même
 * lieu suivis par un autre enseignant
 */
export function formatLieuPartage(autres: Array<{ eleve: string; enseignant: string }> | undefined): string {
  return (autres ?? []).map(a => `${a.eleve} (${a.enseignant})`).join(', ');
}
