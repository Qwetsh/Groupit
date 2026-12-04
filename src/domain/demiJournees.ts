// ============================================================
// DEMI-JOURNÉES DE LA SEMAINE
// Référentiel commun : indisponibilités, emploi du temps, oral du DNB,
// filtres d'enseignants. Identifiants stables : « lundi_matin » …
// ============================================================

export const JOURS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi'] as const;
export type Jour = (typeof JOURS)[number];
export type Periode = 'matin' | 'aprem';
export type DemiJourneeId = `${Jour}_${Periode}`;

export interface DemiJournee {
  id: DemiJourneeId;
  jour: Jour;
  periode: Periode;
}

export const DEMI_JOURNEES: readonly DemiJournee[] = JOURS.flatMap(jour =>
  (['matin', 'aprem'] as const).map(periode => ({ id: `${jour}_${periode}` as DemiJourneeId, jour, periode }))
);

const JOUR_LABELS: Record<Jour, string> = {
  lundi: 'Lundi',
  mardi: 'Mardi',
  mercredi: 'Mercredi',
  jeudi: 'Jeudi',
  vendredi: 'Vendredi',
};

export function jourLabel(jour: Jour, court = false): string {
  return court ? JOUR_LABELS[jour].slice(0, 3) : JOUR_LABELS[jour];
}

export function periodeLabel(periode: Periode, court = false): string {
  if (court) return periode === 'matin' ? 'matin' : 'ap.-midi';
  return periode === 'matin' ? 'matin' : 'après-midi';
}

/** « lundi matin », « mercredi après-midi ». */
export function demiJourneeLabel(id: string, court = false): string {
  const dj = DEMI_JOURNEES.find(d => d.id === id);
  if (!dj) return id;
  return `${court ? jourLabel(dj.jour, true) : jourLabel(dj.jour).toLowerCase()} ${periodeLabel(dj.periode, court)}`;
}

export function isDemiJourneeId(value: string): value is DemiJourneeId {
  return DEMI_JOURNEES.some(d => d.id === value);
}
