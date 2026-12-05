// ============================================================
// IMPORT D'UN EMPLOI DU TEMPS DES ENSEIGNANTS (relevé Pronote)
// Fichier JSON : { releve_le, professeurs: [{ nom: "M. NOM P.",
// semaine_A: [cours], semaine_B: [cours] }] }, chaque cours ayant
// jour, debut, fin, classes, nature (habituel / incertain / exceptionnel).
// On en tire, pour chaque enseignant, les demi-journées où il a cours, les
// niveaux et les classes. Le fichier est lu dans le navigateur, jamais
// envoyé ni intégré au code.
// ============================================================

import type { Enseignant, EnseignantEdt } from '../domain/models';
import { isDemiJourneeId, type DemiJourneeId } from '../domain/demiJournees';

// ============================================================
// TYPES DU RELEVÉ
// ============================================================

interface ReleveCours {
  jour?: string;
  debut?: string;
  fin?: string;
  classes?: string[] | string;
  nature?: string;
}

interface ReleveProf {
  nom?: string;
  semaine_A?: ReleveCours[];
  semaine_B?: ReleveCours[];
}

interface Releve {
  releve_le?: string;
  semaines?: { A?: { du?: string } };
  professeurs?: ReleveProf[];
}

export interface EdtProf {
  /** Nom tel qu'écrit dans le relevé (« M. DUPONT J. »). */
  nomReleve: string;
  nom: string;
  initiale: string;
  edt: EnseignantEdt;
  /** Aucun cours sur les deux semaines (absent, parti…). */
  vide: boolean;
}

export interface EdtMatch {
  prof: EdtProf;
  enseignant: Enseignant;
}

export interface EdtAmbiguous {
  prof: EdtProf;
  candidates: Enseignant[];
}

export interface EdtImportPreview {
  releveLe?: string;
  matched: EdtMatch[];
  ambiguous: EdtAmbiguous[];
  unmatched: EdtProf[];
  /** Enseignants de Groupit absents du relevé. */
  absents: Enseignant[];
}

// ============================================================
// LECTURE
// ============================================================

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** « M. DUPONT-MARTIN J. » → nom « DUPONT-MARTIN », initiale « J ». */
export function parseReleveName(raw: string): { nom: string; initiale: string } {
  let text = raw.trim().replace(/^(m\.|mme|mlle|mr|madame|monsieur)\s+/i, '');
  let initiale = '';
  const initialMatch = /\s+([A-Za-zÀ-ÿ])\.?$/.exec(text);
  if (initialMatch) {
    initiale = initialMatch[1].toUpperCase();
    text = text.slice(0, initialMatch.index);
  }
  return { nom: text.trim(), initiale };
}

/** Demi-journée d'un cours ; null pour la pause de midi ou le samedi. */
export function demiJourneeDuCours(jour: string | undefined, debut: string | undefined): DemiJourneeId | null {
  if (!jour || !debut) return null;
  const j = normalize(jour);
  const m = /^(\d{1,2})[:h](\d{2})/.exec(debut.trim());
  if (!m) return null;
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  // Les créneaux qui commencent entre 12 h et 13 h (clubs, AS) ne sont ni
  // le matin ni l'après-midi.
  const periode = minutes < 12 * 60 ? 'matin' : minutes >= 13 * 60 ? 'aprem' : null;
  if (!periode) return null;
  const id = `${j}_${periode}`;
  return isDemiJourneeId(id) ? id : null;
}

const NIVEAUX = { '6': '6e', '5': '5e', '4': '4e', '3': '3e' } as const;

/** « 4C » → classe 4C, niveau 4e ; « [3°CP2] » → niveau 3e seulement. */
export function analyserClasse(raw: string): { classe?: string; niveau?: EnseignantEdt['niveaux'][number] } {
  const text = raw.trim();
  const whole = /^([3-6])\s*([A-Z])$/i.exec(text);
  if (whole) return { classe: `${whole[1]}${whole[2].toUpperCase()}`, niveau: NIVEAUX[whole[1] as keyof typeof NIVEAUX] };
  const group = /^\[?\s*([3-6])(?!\d)/.exec(text);
  if (group) return { niveau: NIVEAUX[group[1] as keyof typeof NIVEAUX] };
  return {};
}

/** Cours de l'emploi du temps normal (un cours annulé cette semaine-là en fait partie). */
function coursHabituel(c: ReleveCours): boolean {
  return c.nature !== 'exceptionnel';
}

function minutesDe(heure: string | undefined): number | null {
  const m = /^(\d{1,2})[:h](\d{2})/.exec((heure ?? '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * Heures de cours avec des 3e sur une semaine : cours de l'emploi du temps
 * normal (« habituel », même annulé cette semaine-là), créneaux superposés
 * comptés une seule fois.
 */
export function heures3eDeLaSemaine(cours: ReleveCours[] | undefined): number {
  const parJour = new Map<string, Array<[number, number]>>();
  for (const c of cours ?? []) {
    if (c.nature !== undefined && c.nature !== 'habituel') continue;
    const avec3e = ([] as string[]).concat(c.classes ?? []).some(raw => analyserClasse(String(raw)).niveau === '3e');
    const debut = minutesDe(c.debut);
    const fin = minutesDe(c.fin);
    if (!avec3e || !c.jour || debut === null || fin === null || fin <= debut) continue;
    const jour = normalize(c.jour);
    parJour.set(jour, [...(parJour.get(jour) ?? []), [debut, fin]]);
  }
  let minutes = 0;
  for (const creneaux of parJour.values()) {
    creneaux.sort((a, b) => a[0] - b[0]);
    let [debut, fin] = creneaux[0];
    for (const [d, f] of creneaux.slice(1)) {
      if (d <= fin) fin = Math.max(fin, f);
      else { minutes += fin - debut; [debut, fin] = [d, f]; }
    }
    minutes += fin - debut;
  }
  return Math.round((minutes / 60) * 10) / 10;
}

function edtDuProf(prof: ReleveProf, releveLe?: string, semaineADu?: string): { edt: EnseignantEdt; vide: boolean } {
  const semaines = { A: new Set<string>(), B: new Set<string>() };
  const niveaux = new Set<EnseignantEdt['niveaux'][number]>();
  const classes = new Set<string>();
  let total = 0;
  for (const [cle, liste] of [['A', prof.semaine_A], ['B', prof.semaine_B]] as const) {
    for (const cours of liste ?? []) {
      total++;
      if (!coursHabituel(cours)) continue;
      const dj = demiJourneeDuCours(cours.jour, cours.debut);
      if (dj) semaines[cle].add(dj);
      for (const raw of ([] as string[]).concat(cours.classes ?? [])) {
        const { classe, niveau } = analyserClasse(String(raw));
        if (classe) classes.add(classe);
        if (niveau) niveaux.add(niveau);
      }
    }
  }
  const ordre = (a: string, b: string) => a.localeCompare(b, 'fr', { numeric: true });
  return {
    edt: {
      semaineA: [...semaines.A].sort(),
      semaineB: [...semaines.B].sort(),
      niveaux: [...niveaux].sort(ordre) as EnseignantEdt['niveaux'],
      classes: [...classes].sort(ordre),
      releveLe,
      heures3e: { A: heures3eDeLaSemaine(prof.semaine_A), B: heures3eDeLaSemaine(prof.semaine_B) },
      ...(semaineADu ? { semaineADu } : {}),
    },
    vide: total === 0,
  };
}

/** Lit le texte du fichier ; lève une erreur lisible si ce n'est pas un relevé. */
export function lireReleve(texte: string): { releveLe?: string; profs: EdtProf[] } {
  let data: Releve;
  try {
    data = JSON.parse(texte) as Releve;
  } catch {
    throw new Error('Ce fichier n’est pas un relevé d’emploi du temps (JSON illisible).');
  }
  if (!data || !Array.isArray(data.professeurs)) {
    throw new Error('Ce fichier ne contient pas de liste « professeurs ».');
  }
  const profs = data.professeurs
    .filter(p => p && typeof p.nom === 'string' && p.nom.trim())
    .map(p => {
      const { nom, initiale } = parseReleveName(p.nom!);
      const semaineADu = /^\d{4}-\d{2}-\d{2}$/.test(data.semaines?.A?.du ?? '') ? data.semaines!.A!.du : undefined;
      const { edt, vide } = edtDuProf(p, data.releve_le, semaineADu);
      return { nomReleve: p.nom!.trim(), nom, initiale, edt, vide };
    });
  return { releveLe: data.releve_le, profs };
}

// ============================================================
// RAPPROCHEMENT AVEC LES ENSEIGNANTS DE GROUPIT
// ============================================================

export function rapprocherEnseignants(
  profs: EdtProf[],
  enseignants: Enseignant[],
  releveLe?: string
): EdtImportPreview {
  const matched: EdtMatch[] = [];
  const ambiguous: EdtAmbiguous[] = [];
  const unmatched: EdtProf[] = [];
  const pris = new Set<string>();

  for (const prof of profs) {
    const nom = normalize(prof.nom);
    let candidats = enseignants.filter(e => normalize(e.nom) === nom);
    if (candidats.length > 1 && prof.initiale) {
      const memeInitiale = candidats.filter(e => normalize(e.prenom || '').startsWith(prof.initiale.toLowerCase()));
      if (memeInitiale.length > 0) candidats = memeInitiale;
    }
    if (candidats.length === 0) {
      // Nom composé écrit autrement (« DUPONT » / « DUPONT-MARTIN »).
      candidats = enseignants.filter(e => {
        const n = normalize(e.nom);
        return n && (n.startsWith(`${nom} `) || nom.startsWith(`${n} `));
      });
    }
    if (candidats.length === 1) {
      matched.push({ prof, enseignant: candidats[0] });
      pris.add(candidats[0].id);
    } else if (candidats.length > 1) {
      ambiguous.push({ prof, candidates: candidats });
    } else {
      unmatched.push(prof);
    }
  }

  const absents = enseignants.filter(
    e => !pris.has(e.id) && !ambiguous.some(a => a.candidates.some(c => c.id === e.id))
  );
  return { releveLe, matched, ambiguous, unmatched, absents };
}

/**
 * Modifications à enregistrer pour un enseignant. Les classes vues dans
 * l'emploi du temps complètent les classes en charge (rien n'est retiré).
 */
export function changementsPourEnseignant(
  enseignant: Enseignant,
  prof: EdtProf,
  completerClasses: boolean
): Partial<Enseignant> {
  const changes: Partial<Enseignant> = { edt: prof.edt };
  if (completerClasses) {
    const actuelles = enseignant.classesEnCharge ?? [];
    const ajout = prof.edt.classes.filter(c => !actuelles.includes(c));
    if (ajout.length > 0) changes.classesEnCharge = [...actuelles, ...ajout];
  }
  return changes;
}

/** Demi-journées où l'enseignant a cours, semaines A et B confondues. */
export function demiJourneesDeCours(enseignant: Pick<Enseignant, 'edt'>): Set<string> {
  return new Set([...(enseignant.edt?.semaineA ?? []), ...(enseignant.edt?.semaineB ?? [])]);
}
