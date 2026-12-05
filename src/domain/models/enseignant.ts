// ============================================================
// ENSEIGNANT - Modèle et types associés
// ============================================================

import type { EmploiDuTemps } from './eleve';
import type { FiltreEnseignants } from '../enseignantFiltre';

export interface HeuresParNiveau {
  '6e': number;
  '5e': number;
  '4e': number;
  '3e': number;
}

/**
 * Ce que l'on retient d'un emploi du temps : les demi-journées où
 * l'enseignant a cours (semaines A et B), les niveaux et classes vus.
 * Seuls les cours de l'emploi du temps normal comptent (pas les
 * remplacements ni les cours exceptionnels de la semaine relevée).
 */
export interface EnseignantEdt {
  /** Identifiants de demi-journées (« lundi_matin »…), semaine A. */
  semaineA: string[];
  /** Identifiants de demi-journées, semaine B. */
  semaineB: string[];
  /** Niveaux où l'enseignant a cours (classes et groupes). */
  niveaux: Array<'6e' | '5e' | '4e' | '3e'>;
  /** Classes entières où l'enseignant a cours (« 4C »). */
  classes: string[];
  /** Date du relevé (AAAA-MM-JJ). */
  releveLe?: string;
  /**
   * Heures de cours avec des 3e (classes ou groupes), emploi du temps
   * normal : ce que libère une semaine où les 3e sont en stage.
   */
  heures3e?: { A: number; B: number };
  /** Lundi de la semaine A du relevé (AAAA-MM-JJ) : sert à savoir si une date tombe en semaine A ou B. */
  semaineADu?: string;
}

export interface Enseignant {
  id: string;
  nom: string;
  prenom: string;
  matierePrincipale: string; // ex: "SVT", "Histoire-Géo"
  matiereSecondaire?: string[]; // matières secondaires enseignées
  classesEnCharge: string[]; // ex: ["3A", "3D", "4B"]
  estProfPrincipal: boolean;
  classePP?: string; // si PP, sa classe principale

  // Localisation (domicile pour suivi de stage)
  adresse?: string;
  commune?: string;
  lat?: number;
  lon?: number;
  geoStatus?: 'pending' | 'ok' | 'error' | 'manual' | 'not_found';
  geoErrorMessage?: string;

  // Capacité selon le type de scénario
  heuresParNiveau?: HeuresParNiveau;
  capaciteBase?: number; // Oral DNB: nb max d'élèves par enseignant/jury
  capaciteStage?: number; // Suivi Stage: nb max de stages à encadrer

  // Heures réelles avec les 3èmes (override du calcul automatique)
  // Utile pour les profs de langues avec groupes multi-classes
  heures3eReelles?: number;

  // Exclusions pour suivi de stage
  stageExclusions?: Array<{
    type: 'classe' | 'zone' | 'eleve' | 'secteur';
    value: string;
    reason?: string;
  }>;

  // Demi-journées d'indisponibilité (ex: ['lundi_matin', 'mercredi_aprem'])
  indisponibilites?: string[];

  /** Emploi du temps relevé dans Pronote (import « Emploi du temps »). */
  edt?: EnseignantEdt;

  tags: string[];

  // Champs personnalisés (colonnes dynamiques)
  customFields?: Record<string, unknown>;

  // V2 - Emploi du temps
  emploiDuTemps?: EmploiDuTemps;

  // Timestamps
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Sélection d'enseignants enregistrée sous un nom (« Tuteurs de stage »,
 * « Jurys du lundi »). Ce sont les critères qui sont gardés, pas une liste
 * figée : rappliquée plus tard, elle tient compte des fiches modifiées.
 */
export interface EnseignantSelection {
  id: string;
  nom: string;
  filtre: FiltreEnseignants;
  createdAt: Date;
  updatedAt: Date;
}
