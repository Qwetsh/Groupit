// ============================================================
// SÉLECTION D'ENSEIGNANTS PAR CRITÈRES
// Un filtre est une liste de conditions, toutes exigées (« et »).
// Chaque condition porte sur un aspect : niveaux, classes, matières,
// professeur principal, demi-journées de cours, disponibilité, distance.
// Exemple : « PP de 3e » + « a cours le lundi matin ou le mardi matin ».
// ============================================================

import type { Enseignant, Niveau } from './models';
import { NIVEAUX, extractNiveau } from './models/types';
import { cleMatiere, libelleMatiere } from './models/matieres';
import { demiJourneeLabel } from './demiJournees';
import { COLLEGE_GEO } from './college';

/** un : au moins un · tous : chacun · aucun : pas un seul. */
export type ModeListe = 'un' | 'tous' | 'aucun';
export type Semaine = 'AB' | 'A' | 'B';

export type ConditionEnseignant =
  | { type: 'niveau'; mode: ModeListe; niveaux: Niveau[] }
  | { type: 'classe'; mode: ModeListe; classes: string[] }
  | { type: 'matiere'; mode: 'un' | 'aucun'; matieres: string[] }
  | { type: 'pp'; estPP: boolean; niveaux: Niveau[] }
  | { type: 'cours'; mode: ModeListe; demiJournees: string[]; semaine: Semaine }
  | { type: 'dispo'; demiJournees: string[] }
  | { type: 'distance'; maxKm: number }
  | { type: 'geocode'; geocode: boolean };

export type TypeCondition = ConditionEnseignant['type'];

export interface FiltreEnseignants {
  conditions: ConditionEnseignant[];
}

export const FILTRE_VIDE: FiltreEnseignants = { conditions: [] };

// ============================================================
// CE QUE L'ON SAIT D'UN ENSEIGNANT
// ============================================================

/** Niveaux enseignés : classes en charge, emploi du temps, classe de PP. */
export function niveauxEnseignes(e: Enseignant): Set<Niveau> {
  const niveaux = new Set<Niveau>();
  for (const c of [...(e.classesEnCharge ?? []), ...(e.edt?.classes ?? []), ...(e.classePP ? [e.classePP] : [])]) {
    const n = extractNiveau(c.trim());
    if (n) niveaux.add(n);
  }
  for (const n of e.edt?.niveaux ?? []) niveaux.add(n);
  return niveaux;
}

export function classeKey(classe: string): string {
  return classe.toUpperCase().replace(/\s+/g, '').replace(/^(\d)(E|EME|ÈME)/, '$1');
}

/** Classes vues : classes en charge et classes entières de l'emploi du temps. */
export function classesEnseignees(e: Enseignant): Set<string> {
  return new Set([...(e.classesEnCharge ?? []), ...(e.edt?.classes ?? [])].map(classeKey));
}

export function matieresEnseignees(e: Enseignant): Set<string> {
  return new Set([e.matierePrincipale, ...(e.matiereSecondaire ?? [])].filter(Boolean).map(m => cleMatiere(m)));
}

export function niveauPP(e: Enseignant): Niveau | null {
  return e.estProfPrincipal && e.classePP ? extractNiveau(e.classePP.trim()) : null;
}

export function aUnEmploiDuTemps(e: Enseignant): boolean {
  return !!e.edt && (e.edt.semaineA.length > 0 || e.edt.semaineB.length > 0);
}

export function demiJourneesDeCours(e: Enseignant, semaine: Semaine = 'AB'): Set<string> {
  const a = semaine === 'B' ? [] : e.edt?.semaineA ?? [];
  const b = semaine === 'A' ? [] : e.edt?.semaineB ?? [];
  return new Set([...a, ...b]);
}

export function distanceAuCollegeKm(e: Enseignant): number | null {
  if (e.lat == null || e.lon == null) return null;
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(e.lat - COLLEGE_GEO.lat);
  const dLon = rad(e.lon - COLLEGE_GEO.lon);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(COLLEGE_GEO.lat)) * Math.cos(rad(e.lat)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ============================================================
// ÉVALUATION
// ============================================================

function selonMode<T>(mode: ModeListe, voulus: T[], possede: (v: T) => boolean): boolean {
  if (voulus.length === 0) return true;
  if (mode === 'tous') return voulus.every(possede);
  if (mode === 'aucun') return !voulus.some(possede);
  return voulus.some(possede);
}

/** Une condition sans valeur choisie ne filtre rien (en cours de saisie). */
export function conditionActive(c: ConditionEnseignant): boolean {
  switch (c.type) {
    case 'niveau': return c.niveaux.length > 0;
    case 'classe': return c.classes.length > 0;
    case 'matiere': return c.matieres.length > 0;
    case 'cours':
    case 'dispo': return c.demiJournees.length > 0;
    default: return true;
  }
}

export function verifieCondition(e: Enseignant, c: ConditionEnseignant): boolean {
  if (!conditionActive(c)) return true;
  switch (c.type) {
    case 'niveau': {
      const niveaux = niveauxEnseignes(e);
      return selonMode(c.mode, c.niveaux, n => niveaux.has(n));
    }
    case 'classe': {
      const classes = classesEnseignees(e);
      return selonMode(c.mode, c.classes.map(classeKey), k => classes.has(k));
    }
    case 'matiere': {
      const matieres = matieresEnseignees(e);
      return selonMode(c.mode, c.matieres.map(m => cleMatiere(m)), k => matieres.has(k));
    }
    case 'pp': {
      if (!c.estPP) return !e.estProfPrincipal;
      if (!e.estProfPrincipal) return false;
      if (c.niveaux.length === 0) return true;
      const n = niveauPP(e);
      return n !== null && c.niveaux.includes(n);
    }
    case 'cours': {
      // Sans emploi du temps, on ne sait pas : l'enseignant n'est pas retenu.
      if (!aUnEmploiDuTemps(e)) return false;
      const cours = demiJourneesDeCours(e, c.semaine);
      return selonMode(c.mode, c.demiJournees, dj => cours.has(dj));
    }
    case 'dispo': {
      const indispos = new Set(e.indisponibilites ?? []);
      return c.demiJournees.every(dj => !indispos.has(dj));
    }
    case 'distance': {
      const d = distanceAuCollegeKm(e);
      return d !== null && d <= c.maxKm;
    }
    case 'geocode':
      return (e.lat != null && e.lon != null) === c.geocode;
  }
}

export function verifieFiltre(e: Enseignant, filtre: FiltreEnseignants): boolean {
  return filtre.conditions.every(c => verifieCondition(e, c));
}

export function appliquerFiltre(enseignants: Enseignant[], filtre: FiltreEnseignants): Enseignant[] {
  return enseignants.filter(e => verifieFiltre(e, filtre));
}

export function filtreActif(filtre: FiltreEnseignants): boolean {
  return filtre.conditions.some(conditionActive);
}

// ============================================================
// CONSTRUCTION ET DESCRIPTION
// ============================================================

export function nouvelleCondition(type: TypeCondition): ConditionEnseignant {
  switch (type) {
    case 'niveau': return { type, mode: 'un', niveaux: [] };
    case 'classe': return { type, mode: 'un', classes: [] };
    case 'matiere': return { type, mode: 'un', matieres: [] };
    case 'pp': return { type, estPP: true, niveaux: [] };
    case 'cours': return { type, mode: 'un', demiJournees: [], semaine: 'AB' };
    case 'dispo': return { type, demiJournees: [] };
    case 'distance': return { type, maxKm: 15 };
    case 'geocode': return { type, geocode: true };
  }
}

export const LIBELLES_TYPES: Record<TypeCondition, string> = {
  niveau: 'Niveaux enseignés',
  classe: 'Classes',
  matiere: 'Matière',
  pp: 'Professeur principal',
  cours: 'Demi-journées de cours',
  dispo: 'Disponibilité déclarée',
  distance: 'Distance du domicile',
  geocode: 'Adresse localisée',
};

/** « a, b ou c » / « a, b et c ». */
function liste(items: string[], conj: string): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} ${conj} ${items[items.length - 1]}`;
}

function niveauxTri(niveaux: Niveau[]): Niveau[] {
  return NIVEAUX.filter(n => niveaux.includes(n));
}

const SEMAINES: Record<Semaine, string> = { AB: '', A: ' (semaine A)', B: ' (semaine B)' };

/** Description en français, pour les listes et les sélections enregistrées. */
export function decrireCondition(c: ConditionEnseignant): string {
  switch (c.type) {
    case 'niveau': {
      const n = niveauxTri(c.niveaux);
      if (c.mode === 'aucun') return `N’enseigne pas en ${liste(n, 'ni en')}`;
      return `Enseigne en ${liste(n, c.mode === 'tous' ? 'et' : 'ou')}`;
    }
    case 'classe':
      if (c.mode === 'aucun') return `N’a pas cours avec ${liste(c.classes, 'ni')}`;
      return `A cours avec ${liste(c.classes, c.mode === 'tous' ? 'et' : 'ou')}`;
    case 'matiere': {
      const m = c.matieres.map(x => libelleMatiere(x));
      return c.mode === 'aucun' ? `Hors ${liste(m, 'et')}` : liste(m, 'ou');
    }
    case 'pp':
      if (!c.estPP) return 'N’est pas professeur principal';
      return c.niveaux.length > 0 ? `PP de ${liste(niveauxTri(c.niveaux), 'ou')}` : 'Professeur principal';
    case 'cours': {
      const dj = c.demiJournees.map(d => `le ${demiJourneeLabel(d)}`);
      const sem = SEMAINES[c.semaine];
      if (c.mode === 'aucun') return `Pas cours ${liste(dj, 'ni')}${sem}`;
      if (c.mode === 'tous') return `Cours ${liste(dj, 'et')}${sem}`;
      return `Cours ${liste(dj, 'ou')}${sem}`;
    }
    case 'dispo':
      return `Disponible ${liste(c.demiJournees.map(d => `le ${demiJourneeLabel(d)}`), 'et')}`;
    case 'distance':
      return `Habite à ${c.maxKm} km au plus`;
    case 'geocode':
      return c.geocode ? 'Adresse localisée' : 'Adresse non localisée';
  }
}

export function decrireFiltre(filtre: FiltreEnseignants): string {
  const parts = filtre.conditions.filter(conditionActive).map(decrireCondition);
  return parts.length > 0 ? parts.join(' · ') : 'Tous les enseignants';
}
