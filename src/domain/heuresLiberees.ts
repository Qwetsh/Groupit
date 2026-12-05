// ============================================================
// HEURES LIBÉRÉES PENDANT LA SEMAINE DE STAGE
// Quand les 3e sont en stage, chaque enseignant récupère les heures qu'il
// passe d'habitude avec eux. Le nombre d'élèves à suivre en dépend.
// ============================================================

import type { EnseignantEdt } from './models';

const JOUR_MS = 24 * 60 * 60 * 1000;

/** Lundi de la semaine d'une date AAAA-MM-JJ, en jours depuis l'époque (UTC). */
function lundiEnJours(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const jours = Math.floor(t / JOUR_MS);
  const jourSemaine = (new Date(t).getUTCDay() + 6) % 7; // lundi = 0
  return jours - jourSemaine;
}

/**
 * Semaine A ou B d'une date, d'après le lundi d'une semaine A connue
 * (les semaines alternent sans interruption).
 */
export function semaineAouB(semaineADu: string | undefined, date: string | undefined): 'A' | 'B' | undefined {
  if (!semaineADu || !date) return undefined;
  const a = lundiEnJours(semaineADu);
  const d = lundiEnJours(date);
  if (a === null || d === null) return undefined;
  const semaines = Math.round((d - a) / 7);
  return semaines % 2 === 0 ? 'A' : 'B';
}

/**
 * Heures avec des 3e que l'enseignant n'aura pas la semaine du stage.
 * Sans date ou sans semaine A connue : moyenne des semaines A et B.
 * Indéfini si l'emploi du temps n'a pas ces heures (relevé à réimporter).
 */
export function heuresLibereesSemaineStage(
  edt: EnseignantEdt | undefined,
  semaineStage: string | undefined
): number | undefined {
  if (!edt?.heures3e) return undefined;
  const semaine = semaineAouB(edt.semaineADu, semaineStage);
  if (semaine) return edt.heures3e[semaine];
  return Math.round(((edt.heures3e.A + edt.heures3e.B) / 2) * 10) / 10;
}

/**
 * Nombre maximal d'élèves par enseignant, proportionnel à ses heures
 * libérées (arrondi au-dessus) : 0 h libérée, 0 élève.
 */
export function capacitesSelonHeures(nbStages: number, heures: Map<string, number>): Map<string, number> {
  const total = [...heures.values()].reduce((s, h) => s + Math.max(0, h), 0);
  const capacites = new Map<string, number>();
  for (const [id, h] of heures) {
    capacites.set(id, total > 0 && h > 0 ? Math.ceil((nbStages * h) / total) : 0);
  }
  return capacites;
}

/** Lundi qui suit une date (AAAA-MM-JJ), la date elle-même si c'est un lundi. */
export function lundiSuivant(depuis: Date): string {
  const d = new Date(Date.UTC(depuis.getFullYear(), depuis.getMonth(), depuis.getDate()));
  const decalage = (8 - d.getUTCDay()) % 7;
  d.setUTCDate(d.getUTCDate() + decalage);
  return d.toISOString().slice(0, 10);
}
