// ============================================================
// LECTEUR DE TABLEAUX DE STAGES
// Les collèges n'ont pas de modèle commun : chacun tient son tableau à sa
// façon. Ce module repère la mise en page sans rien imposer :
// - ligne d'en-tête n'importe où (titres au-dessus), ou pas d'en-tête du tout ;
// - en-tête sur plusieurs lignes et cellules fusionnées
//   (« Lieu de stage » au-dessus de « entreprise | adresse | tél. ») ;
// - classe en colonne, en intertitre (« 3A » seul sur sa ligne) ou en nom
//   de feuille, plusieurs feuilles (une par classe, récapitulatif) ;
// - « NOM Prénom » ou « Prénom NOM » dans une seule colonne ;
// - adresse en un bloc ou en adresse / code postal / ville ;
// - colonnes sans titre reconnues à leur contenu (e-mail, téléphone, code
//   postal, dates, classes, adresses, noms des élèves déjà connus).
// Fonctions pures, sans dépendance au format du fichier : la lecture
// Excel/CSV produit des grilles de texte, ce module les interprète.
// ============================================================

import type { Eleve } from '../domain/models';

// ============================================================
// TYPES
// ============================================================

export type StageField =
  | 'nom'
  | 'prenom'
  | 'nomComplet'
  | 'classe'
  | 'entreprise'
  | 'adresse'
  | 'codePostal'
  | 'ville'
  | 'telephone'
  | 'tuteur'
  | 'tuteurPrenom'
  | 'tuteurEmail'
  | 'dateDebut'
  | 'dateFin'
  | 'periode'
  | 'secteur'
  | 'notes';

export type ColumnAssignment = StageField | 'ignore';

/** Libellés affichés pour chaque champ, dans l'ordre des listes de choix. */
export const STAGE_FIELD_LABELS: Record<ColumnAssignment, string> = {
  nomComplet: 'Nom et prénom de l’élève',
  nom: 'Nom de l’élève',
  prenom: 'Prénom de l’élève',
  classe: 'Classe',
  entreprise: 'Entreprise / lieu de stage',
  adresse: 'Adresse',
  codePostal: 'Code postal',
  ville: 'Ville',
  telephone: 'Téléphone',
  tuteur: 'Tuteur (nom)',
  tuteurPrenom: 'Tuteur (prénom)',
  tuteurEmail: 'E-mail',
  dateDebut: 'Date de début',
  dateFin: 'Date de fin',
  periode: 'Dates du stage (du … au …)',
  secteur: 'Secteur d’activité',
  notes: 'Remarque (gardée dans les notes)',
  ignore: 'Ignorer',
};

export interface MergeRange {
  s: { r: number; c: number };
  e: { r: number; c: number };
}

/** Une feuille sous forme de texte : rows[ligne][colonne], indices à 0. */
export interface SheetGrid {
  name: string;
  rows: string[][];
  merges?: MergeRange[];
}

/** Une ligne d'élève extraite d'une feuille, champs déjà assemblés. */
export interface StageRecord {
  nom: string;
  prenom: string;
  nomComplet?: string;
  classe?: string;
  entreprise?: string;
  adresse?: string;
  codePostal?: string;
  ville?: string;
  telephone?: string;
  tuteur?: string;
  tuteurEmail?: string;
  dateDebut?: string;
  dateFin?: string;
  secteur?: string;
  notes?: string;
  /** Feuille et ligne (numérotée comme dans le tableur) d'origine. */
  sourceSheet: string;
  sourceLine: number;
}

export type ColumnSource = 'entete' | 'contenu' | 'manuel';

export interface DetectedColumn {
  index: number;
  /** Lettre de colonne du tableur : A, B, … AA. */
  letter: string;
  /** Texte de l'en-tête (lignes d'en-tête jointes par « › »), vide si aucun. */
  header: string;
  field: StageField | null;
  source: ColumnSource | null;
  /** Quelques valeurs de la colonne, pour aider à vérifier. */
  samples: string[];
}

export interface SheetLayout {
  name: string;
  used: boolean;
  /** Raison pour laquelle la feuille n'a pas été lue. */
  skippedReason?: string;
  /** Lignes d'en-tête, numérotées comme dans le tableur (vide : aucune). */
  headerRows: number[];
  records: number;
  /** Classes trouvées en intertitre dans la feuille. */
  sectionClasses: string[];
  /** Classe déduite du nom de la feuille. */
  sheetClasse?: string;
  columns: DetectedColumn[];
}

export interface WorkbookLayout {
  sheets: SheetLayout[];
  /** Élèves présents plusieurs fois (récapitulatif + feuille de classe…). */
  duplicatesMerged: number;
  warnings: string[];
}

export interface ReadError {
  line: number;
  sheet: string;
  message: string;
}

export interface ReadOptions {
  /** Élèves connus : servent à repérer la colonne des noms sans en-tête. */
  eleves?: readonly Pick<Eleve, 'nom' | 'prenom'>[];
  /** Choix faits à la main, clé `${feuille}::${indexColonne}`. */
  columnOverrides?: Readonly<Record<string, ColumnAssignment>>;
}

export interface WorkbookReadResult {
  records: StageRecord[];
  errors: ReadError[];
  layout: WorkbookLayout;
}

export function overrideKey(sheet: string, columnIndex: number): string {
  return `${sheet}::${columnIndex}`;
}

// ============================================================
// NORMALISATION
// ============================================================

/** Minuscules, sans accents, ponctuation remplacée par des espaces. */
export function normalizeLabel(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Clé de comparaison des classes : « 3e A », « 3ème-A », « 3A » → « 3a ». */
export function classeKey(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[\s\-_.°]+/g, '')
    .replace(/^(\d+)(?:eme|e)(?=[a-z0-9])/, '$1');
}

function columnLetter(index: number): string {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

// ============================================================
// RECONNAISSANCE DES EN-TÊTES
// ============================================================

interface LabelRule {
  field: StageField;
  /** Mots ou expressions présents dans l'en-tête (mots entiers). */
  contains?: string[];
  /** En-têtes reconnus seulement s'ils sont exactement ce texte. */
  exact?: string[];
  /** Condition supplémentaire : tous ces mots doivent aussi être présents. */
  alsoAll?: string[];
}

const TUTEUR_WORDS = [
  'tuteur', 'tutrice', 'referent', 'referente', 'responsable', 'maitre de stage',
  'maitre stage', 'maitre d apprentissage', 'encadrant', 'encadrante', 'contact',
  'interlocuteur', 'interlocutrice',
];

// L'ordre compte : la première règle qui s'applique l'emporte. Les règles
// précises passent avant les générales (« Téléphone du tuteur » est un
// téléphone, « Nom de l'entreprise » une entreprise, « Nom référent » un
// tuteur, et seul « Nom » désigne l'élève).
const LABEL_RULES: LabelRule[] = [
  { field: 'tuteurEmail', contains: ['mail', 'email', 'e mail', 'courriel'], exact: ['mel'] },
  {
    field: 'telephone',
    contains: ['telephone', 'tel', 'portable', 'mobile', 'phone', 'fixe', 'gsm'],
    exact: ['numero', 'num', 'n tel', 'no tel'],
  },
  { field: 'codePostal', contains: ['code postal', 'cp', 'postal', 'zip'] },
  { field: 'ville', contains: ['ville', 'commune', 'localite', 'city'] },
  { field: 'periode', contains: ['dates', 'periode', 'date du stage', 'semaine de stage'], exact: ['date'] },
  { field: 'dateDebut', contains: ['debut', 'start', 'commencement'], exact: ['du', 'from', 'date 1'] },
  { field: 'dateFin', contains: ['fin', 'end', 'jusqu au'], exact: ['au', 'to', 'date 2'] },
  { field: 'tuteurPrenom', contains: TUTEUR_WORDS, alsoAll: ['prenom'] },
  { field: 'tuteur', contains: TUTEUR_WORDS },
  {
    field: 'notes',
    contains: [
      'thematique', 'theme', 'souhait', 'souhaitee', 'remarque', 'remarques', 'observation',
      'observations', 'commentaire', 'commentaires', 'note', 'notes', 'precision',
      'precisions', 'divers', 'statut', 'convention',
    ],
  },
  { field: 'secteur', contains: ['secteur', 'domaine', 'activite', 'metier', 'branche'] },
  { field: 'adresse', contains: ['adresse', 'adresses', 'address', 'rue', 'voie'] },
  {
    field: 'entreprise',
    contains: [
      'entreprise', 'entreprises', 'societe', 'employeur', 'structure', 'organisme',
      'organisation', 'etablissement', 'raison sociale', 'lieu de stage', 'lieu du stage',
      'lieu', 'enseigne', 'commerce', 'accueil', 'stage',
    ],
  },
  {
    field: 'classe',
    contains: ['classe', 'division', 'div', 'groupe', 'section'],
    exact: ['niveau', 'grade', 'class', 'level', 'group'],
  },
  {
    field: 'nomComplet',
    contains: [
      'nom prenom', 'prenom nom', 'nom et prenom', 'prenom et nom', 'noms prenoms',
      'nom complet', 'identite', 'full name', 'fullname',
    ],
    exact: ['eleve', 'eleves', 'student', 'students', 'name', 'etudiant', 'nom de l eleve et prenom'],
  },
  { field: 'prenom', contains: ['prenom', 'prenoms', 'first name', 'firstname', 'given name'] },
  { field: 'nom', contains: ['nom', 'noms', 'last name', 'lastname', 'surname', 'nom de famille'] },
];

function hasPhrase(normalized: string, phrase: string): boolean {
  return ` ${normalized} `.includes(` ${phrase} `);
}

/** Colonnes qui parlent du collège, pas du stage (« Professeur référent »). */
const SCHOOL_WORDS = ['professeur', 'professeure', 'prof', 'enseignant', 'enseignante', 'pp'];

/** Champ désigné par un texte d'en-tête, ou null s'il n'évoque rien. */
export function matchFieldFromLabel(label: string): StageField | null {
  const normalized = normalizeLabel(label);
  if (!normalized) return null;
  if (SCHOOL_WORDS.some(word => hasPhrase(normalized, word))) return null;
  for (const rule of LABEL_RULES) {
    const exact = rule.exact?.includes(normalized) ?? false;
    const contains = rule.contains?.some(phrase => hasPhrase(normalized, phrase)) ?? false;
    if (!exact && !contains) continue;
    if (rule.alsoAll && !rule.alsoAll.every(word => hasPhrase(normalized, word))) continue;
    return rule.field;
  }
  return null;
}

// ============================================================
// RECONNAISSANCE DU CONTENU
// ============================================================

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?$/;
const POSTAL_RE = /^(?:L-?)?\d{4,5}$/i;
const POSTAL_IN_TEXT_RE = /\b\d{5}\b/;
const STREET_WORDS =
  'rue|r\\.|avenue|av\\.?|bd|boulevard|place|pl\\.?|chemin|ch\\.|impasse|imp\\.?|all[ée]e|route|rte|quai|cours|square|faubourg|fbg|zone|za|zi|zac|lieu[- ]dit|rond[- ]point|parc|esplanade|passage|voie|sentier|cit[ée]|lotissement|r[ée]sidence|domaine|hameau|mont[ée]e|sq\\.?';
const STREET_RE = new RegExp(`(?:^|\\s)\\d{1,4}\\s*(?:bis|ter|[a-c])?\\s*,?\\s*(?:${STREET_WORDS})\\b`, 'i');
const CLASSE_RE = /^\d{1,2}\s*(?:e|eme|ème|è|°)?\s*[-_ ]?\s*[A-Za-z]{1,2}$|^\d{1,2}\s*(?:e|eme|ème|è)\s*[-_ ]?\s*\d{1,2}$/i;
const SECTION_RE = /^(?:classe|division|div\.?)?\s*(?:de|des|:)?\s*(\d{1,2}\s*(?:e|eme|ème|è|°)?\s*[-_ ]?\s*(?:[A-Za-z]{1,2}|\d{1,2}))$/i;

function isEmail(v: string): boolean {
  return EMAIL_RE.test(v.trim());
}

export function isPhone(v: string): boolean {
  const t = v.trim();
  if (!/^[+\d][\d\s.\-/()]*$/.test(t)) return false;
  const digits = t.replace(/\D/g, '');
  return digits.length >= 9 && digits.length <= 13;
}

function isDate(v: string): boolean {
  return DATE_RE.test(v.trim());
}

function isPostalCode(v: string): boolean {
  return POSTAL_RE.test(v.trim());
}

export function isClasse(v: string): boolean {
  return CLASSE_RE.test(v.trim());
}

export function looksLikeAddress(v: string): boolean {
  return STREET_RE.test(v) || (POSTAL_IN_TEXT_RE.test(v) && /[a-z]{3,}/i.test(v));
}

/** Valeur qui ne peut pas être un titre de colonne. */
function looksLikeData(v: string): boolean {
  const t = v.trim();
  if (!t) return false;
  return isEmail(t) || isPhone(t) || isDate(t) || isPostalCode(t) || STREET_RE.test(t) || POSTAL_IN_TEXT_RE.test(t);
}

interface NameIndex {
  full: Set<string>;
  nom: Set<string>;
  prenom: Set<string>;
}

function buildNameIndex(eleves: readonly Pick<Eleve, 'nom' | 'prenom'>[]): NameIndex {
  const index: NameIndex = { full: new Set(), nom: new Set(), prenom: new Set() };
  for (const e of eleves) {
    const nom = normalizeLabel(e.nom || '');
    const prenom = normalizeLabel(e.prenom || '');
    if (nom) index.nom.add(nom);
    if (prenom) index.prenom.add(prenom);
    if (nom && prenom) {
      index.full.add(`${nom} ${prenom}`);
      index.full.add(`${prenom} ${nom}`);
    }
  }
  return index;
}

function share(values: string[], test: (v: string) => boolean): number {
  if (values.length === 0) return 0;
  return values.filter(test).length / values.length;
}

/** Devine le champ d'une colonne d'après ses valeurs. */
function inferFieldFromValues(values: string[], names: NameIndex | null): StageField | null {
  const filled = values.map(v => v.trim()).filter(Boolean);
  if (filled.length === 0) return null;
  if (share(filled, isEmail) >= 0.6) return 'tuteurEmail';
  if (share(filled, isPhone) >= 0.6) return 'telephone';
  if (share(filled, isPostalCode) >= 0.7) return 'codePostal';
  if (share(filled, isDate) >= 0.6) return 'dateDebut';
  if (share(filled, isClasse) >= 0.7) return 'classe';
  if (names) {
    const normalized = filled.map(normalizeLabel);
    if (share(normalized, v => names.full.has(v)) >= 0.5) return 'nomComplet';
    if (share(normalized, v => names.nom.has(v)) >= 0.5) return 'nom';
    if (share(normalized, v => names.prenom.has(v)) >= 0.5) return 'prenom';
  }
  if (share(filled, looksLikeAddress) >= 0.5) return 'adresse';
  return null;
}

// ============================================================
// NOMS DE PERSONNES
// ============================================================

function isUpperToken(token: string): boolean {
  const letters = token.replace(/[^\p{L}]/gu, '');
  return letters.length >= 2 && letters === letters.toUpperCase() && letters !== letters.toLowerCase();
}

/**
 * Sépare « NOM Prénom » ou « Prénom NOM » grâce aux majuscules.
 * Renvoie null quand rien ne permet de trancher (tout en minuscules, tout en
 * majuscules) : la recherche de l'élève essaiera alors tous les découpages.
 */
export function splitPersonName(full: string): { nom: string; prenom: string } | null {
  const tokens = full.trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return null;
  const upper = tokens.map(isUpperToken);
  const upperCount = upper.filter(Boolean).length;
  if (upperCount === 0 || upperCount === tokens.length) return null;
  // Les mots en capitales doivent former un bloc, au début ou à la fin.
  if (upper.slice(0, upperCount).every(Boolean)) {
    return { nom: tokens.slice(0, upperCount).join(' '), prenom: tokens.slice(upperCount).join(' ') };
  }
  const cut = tokens.length - upperCount;
  if (upper.slice(cut).every(Boolean)) {
    return { nom: tokens.slice(cut).join(' '), prenom: tokens.slice(0, cut).join(' ') };
  }
  return null;
}

// ============================================================
// ENTREPRISE ET ADRESSE DANS UNE MÊME CELLULE
// ============================================================

const COMPANY_THEN_ADDRESS_RE = new RegExp(
  `^(.*?[^\\d\\s,;:\\-–])\\s*[,;:\\-–]?\\s+(\\d{1,4}\\s*(?:bis|ter|[a-c])?\\s*,?\\s*(?:${STREET_WORDS})\\b.*)$`,
  'i'
);

/** « Boulangerie Paul, 12 rue Haute 57000 Metz » → entreprise + adresse. */
export function splitCompanyAndAddress(value: string): { entreprise: string; adresse: string } | null {
  const match = COMPANY_THEN_ADDRESS_RE.exec(value.trim());
  if (!match) return null;
  return { entreprise: match[1].trim(), adresse: match[2].trim() };
}

// ============================================================
// GRILLE : CELLULES FUSIONNÉES ET EN-TÊTE
// ============================================================

function cell(rows: string[][], r: number, c: number): string {
  return (rows[r]?.[c] ?? '').trim();
}

function nonEmptyCount(row: string[] | undefined): number {
  return (row ?? []).filter(v => v.trim() !== '').length;
}

/**
 * Recopie la valeur des cellules fusionnées. Dans l'en-tête, partout
 * (« Lieu de stage » fusionné sur quatre colonnes coiffe chacune d'elles) ;
 * dans les données, seulement vers le bas (une classe fusionnée sur toutes
 * ses lignes d'élèves), jamais sur les colonnes voisines.
 */
/** Grille sans trous : chaque case vaut une chaîne (vide si absente). */
function densify(rows: string[][]): string[][] {
  const width = rows.reduce((max, row) => Math.max(max, row?.length ?? 0), 0);
  return Array.from({ length: rows.length }, (_, r) =>
    Array.from({ length: width }, (_, c) => String(rows[r]?.[c] ?? ''))
  );
}

function fillMerges(rows: string[][], merges: MergeRange[], headerEnd: number): string[][] {
  const filled = densify(rows);
  for (const m of merges) {
    const value = cell(rows, m.s.r, m.s.c);
    if (!value) continue;
    for (let r = m.s.r; r <= m.e.r; r++) {
      const inHeader = r <= headerEnd;
      for (let c = m.s.c; c <= m.e.c; c++) {
        if (!inHeader && c !== m.s.c) continue;
        if (r < filled.length && c < filled[r].length && !filled[r][c]) filled[r][c] = value;
      }
    }
  }
  return filled;
}

interface HeaderBlock {
  /** Lignes d'en-tête (indices à 0), dans l'ordre. */
  rows: number[];
  firstDataRow: number;
}

function rowFieldCount(row: string[] | undefined): number {
  const fields = new Set<StageField>();
  for (const value of row ?? []) {
    const field = matchFieldFromLabel(value);
    if (field) fields.add(field);
  }
  return fields.size;
}

function isHeaderLike(row: string[] | undefined): boolean {
  if (nonEmptyCount(row) === 0) return false;
  return !(row ?? []).some(looksLikeData);
}

const HEADER_SCAN_ROWS = 30;

/** Repère le bloc d'en-tête ; null si le tableau n'en a pas. */
function detectHeaderBlock(rows: string[][]): HeaderBlock | null {
  let best = -1;
  let bestScore = 0;
  const limit = Math.min(rows.length, HEADER_SCAN_ROWS);
  for (let r = 0; r < limit; r++) {
    if (!isHeaderLike(rows[r])) continue;
    const score = rowFieldCount(rows[r]);
    if (score > bestScore) {
      best = r;
      bestScore = score;
    }
  }
  if (best < 0 || bestScore < 2) return null;

  const block = [best];
  // Vers le haut : lignes de titres de colonnes. Un titre de page (une seule
  // valeur, même fusionnée sur toute la largeur) n'en fait pas partie.
  for (let r = best - 1; r >= 0; r--) {
    const row = rows[r];
    if (nonEmptyCount(row) === 0) continue;
    const distinct = new Set((row ?? []).map(v => v.trim()).filter(Boolean)).size;
    if (isHeaderLike(row) && distinct >= 2 && rowFieldCount(row) >= 1) block.unshift(r);
    else break;
  }
  // Vers le bas : sous-titres (« entreprise | adresse | tél. » sous « Lieu de stage »).
  let last = best;
  let blanks = 0;
  for (let r = best + 1; r < rows.length && blanks <= 2; r++) {
    const row = rows[r];
    if (nonEmptyCount(row) === 0) {
      blanks++;
      continue;
    }
    if (isHeaderLike(row) && rowFieldCount(row) >= 1 && !rowLooksLikeStudent(row)) {
      block.push(r);
      last = r;
      blanks = 0;
    } else {
      break;
    }
  }
  return { rows: block, firstDataRow: last + 1 };
}

/** Ligne d'élève sans données de stage : un nom de personne, une classe. */
function rowLooksLikeStudent(row: string[]): boolean {
  return row.some(v => !matchFieldFromLabel(v) && (splitPersonName(v) !== null || isClasse(v)));
}

const PERSON_FIELDS: ReadonlySet<StageField> = new Set(['nom', 'prenom', 'nomComplet']);

/**
 * Champ d'une colonne d'après ses titres, du plus général au plus précis.
 * Le titre le plus précis l'emporte (« Lieu de stage › adresse » est une
 * adresse), sauf s'il ne dit que « Nom » ou « Prénom » sous un titre qui
 * désigne autre chose que l'élève (« Tuteur › Nom »).
 */
function fieldFromHeaderParts(parts: string[]): StageField | null {
  if (parts.length === 0) return null;
  const own = matchFieldFromLabel(parts[parts.length - 1]);
  if (parts.length === 1) return own;
  const parent = matchFieldFromLabel(parts.slice(0, -1).join(' '));
  if (!own) return parent;
  if (PERSON_FIELDS.has(own) && parent && !PERSON_FIELDS.has(parent)) {
    if (parent === 'tuteur' && own === 'prenom') return 'tuteurPrenom';
    return parent;
  }
  return own;
}

function sectionClasse(row: string[]): string | null {
  const values = Array.from(new Set(row.map(v => v.trim()).filter(Boolean)));
  if (values.length !== 1) return null;
  const match = SECTION_RE.exec(values[0]);
  return match ? match[1].replace(/\s+/g, ' ').trim() : null;
}

// ============================================================
// LECTURE D'UNE FEUILLE
// ============================================================

interface ColumnPlan {
  index: number;
  header: string;
  headerParts: string[];
  field: StageField | null;
  source: ColumnSource | null;
}

function joinDistinct(values: string[], separator: string): string {
  return Array.from(new Set(values.map(v => v.trim()).filter(Boolean))).join(separator);
}

function addressHasLocality(adresse: string, codePostal?: string, ville?: string): boolean {
  const a = normalizeLabel(adresse);
  if (codePostal && a.includes(normalizeLabel(codePostal))) return true;
  if (ville && hasPhrase(a, normalizeLabel(ville))) return true;
  return false;
}

const PERIOD_RE = /(\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?)\D+(\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?)/;

function emptyLayout(name: string, reason: string): SheetLayout {
  return { name, used: false, skippedReason: reason, headerRows: [], records: 0, sectionClasses: [], columns: [] };
}

export function readStageSheet(
  grid: SheetGrid,
  options: ReadOptions = {}
): { records: StageRecord[]; errors: ReadError[]; layout: SheetLayout } {
  const errors: ReadError[] = [];
  const rawRows = densify(grid.rows);
  if (rawRows.every(row => nonEmptyCount(row) === 0)) {
    return { records: [], errors, layout: emptyLayout(grid.name, 'Feuille vide') };
  }

  // L'en-tête se cherche sur la grille où les fusions sont recopiées partout,
  // puis on refait la recopie en ne touchant aux données que vers le bas.
  const merges = grid.merges ?? [];
  const header = detectHeaderBlock(fillMerges(rawRows, merges, Number.POSITIVE_INFINITY));
  const headerEnd = header ? header.rows[header.rows.length - 1] : -1;
  const rows = fillMerges(rawRows, merges, headerEnd);
  const firstDataRow = header ? header.firstDataRow : 0;
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const dataRows = rows.slice(firstDataRow);
  const names = options.eleves && options.eleves.length > 0 ? buildNameIndex(options.eleves) : null;

  // 1. Champ de chaque colonne : en-tête (du titre le plus précis au plus
  //    général), sinon contenu, sinon choix manuel.
  const plans: ColumnPlan[] = [];
  for (let c = 0; c < width; c++) {
    const parts = header
      ? Array.from(new Set(header.rows.map(r => cell(rows, r, c)).filter(Boolean)))
      : [];
    const field = fieldFromHeaderParts(parts);
    const source: ColumnSource | null = field ? 'entete' : null;
    plans.push({ index: c, header: parts.join(' › '), headerParts: parts, field, source });
  }

  // Les intertitres (« 3A » seul sur sa ligne) ne sont pas des valeurs de colonne.
  const contentRows = dataRows.filter((_, i) => !sectionClasse(rawRows[firstDataRow + i] ?? []));
  const columnValues = (c: number) => contentRows.map(row => cell([row], 0, c)).filter(Boolean);

  for (const plan of plans) {
    if (plan.field) continue;
    const inferred = inferFieldFromValues(columnValues(plan.index), names);
    if (inferred) {
      plan.field = inferred;
      plan.source = 'contenu';
    }
  }

  const has = (field: StageField) => plans.some(p => p.field === field);
  // Sans titre ni liste d'élèves : la première colonne remplie de
  // « NOM Prénom » est celle des élèves (les tuteurs viennent après).
  if (![...PERSON_FIELDS].some(has)) {
    const first = plans.find(
      p => !p.field && share(columnValues(p.index), v => splitPersonName(v) !== null) >= 0.6
    );
    if (first) {
      first.field = 'nomComplet';
      first.source = 'contenu';
    }
  }

  // Une colonne « Nom » qui contient « NOM Prénom » alors qu'aucune colonne
  // ne donne le prénom est en réalité un nom complet.
  if (!has('prenom')) {
    for (const plan of plans) {
      if (plan.field !== 'nom') continue;
      const values = columnValues(plan.index);
      if (share(values, v => v.trim().split(/\s+/).length >= 2) >= 0.6) plan.field = 'nomComplet';
    }
  } else {
    for (const plan of plans) {
      if (plan.field === 'nomComplet' && !has('nom')) plan.field = 'nom';
    }
  }
  // Deux colonnes de dates reconnues au contenu : début puis fin.
  const dateCols = plans.filter(p => p.field === 'dateDebut' && p.source === 'contenu');
  if (dateCols.length >= 2 && !plans.some(p => p.field === 'dateFin')) dateCols[1].field = 'dateFin';

  for (const plan of plans) {
    const override = options.columnOverrides?.[overrideKey(grid.name, plan.index)];
    if (override) {
      plan.field = override === 'ignore' ? null : override;
      plan.source = 'manuel';
    }
  }

  const columns: DetectedColumn[] = plans
    .filter(p => p.header || columnValues(p.index).length > 0)
    .map(p => ({
      index: p.index,
      letter: columnLetter(p.index),
      header: p.header,
      field: p.field,
      source: p.source,
      samples: Array.from(new Set(columnValues(p.index))).slice(0, 3),
    }));

  const sheetMatch = SECTION_RE.exec(grid.name.trim());
  const sheetClasse = sheetMatch ? sheetMatch[1].replace(/\s+/g, ' ').trim() : undefined;
  const layout: SheetLayout = {
    name: grid.name,
    used: false,
    headerRows: header ? header.rows.map(r => r + 1) : [],
    records: 0,
    sectionClasses: [],
    sheetClasse,
    columns,
  };

  const nameCols = plans.filter(p => p.field === 'nom' || p.field === 'prenom' || p.field === 'nomComplet');
  if (nameCols.length === 0) {
    layout.skippedReason = 'Aucune colonne de noms d’élèves';
    return { records: [], errors, layout };
  }

  const colsFor = (field: StageField) => plans.filter(p => p.field === field);
  const headerLabels = new Set(plans.map(p => normalizeLabel(p.headerParts[p.headerParts.length - 1] ?? '')).filter(Boolean));

  // 2. Lignes de données.
  const records: StageRecord[] = [];
  let currentSection: string | undefined;
  for (let r = firstDataRow; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const rawRow = rawRows[r] ?? [];
    if (nonEmptyCount(row) === 0) continue;

    const section = sectionClasse(rawRow);
    if (section && nameCols.every(p => !cell(rawRows, r, p.index) || cell(rawRows, r, p.index) === section)) {
      currentSection = section;
      if (!layout.sectionClasses.includes(section)) layout.sectionClasses.push(section);
      continue;
    }
    // En-tête répété plus bas (tableau imprimé page par page).
    const repeated = row.filter(v => v && headerLabels.has(normalizeLabel(v))).length;
    if (repeated >= 2) continue;

    const get = (field: StageField) => colsFor(field).map(p => cell(rows, r, p.index));
    const first = (field: StageField) => get(field).find(Boolean) ?? '';

    let nom = first('nom');
    let prenom = first('prenom');
    let nomComplet = first('nomComplet') || undefined;
    if (!nom && !prenom && nomComplet) {
      const split = splitPersonName(nomComplet);
      if (split) ({ nom, prenom } = split);
    } else if (nom && !prenom && nom.includes(' ')) {
      nomComplet = nom;
      const split = splitPersonName(nom);
      nom = split?.nom ?? '';
      prenom = split?.prenom ?? '';
    }

    let entreprise = joinDistinct(get('entreprise'), ' – ');
    let adresse = joinDistinct(get('adresse'), ' ');
    const codePostal = first('codePostal');
    const ville = first('ville');
    if (entreprise && !adresse && colsFor('adresse').length === 0) {
      const split = splitCompanyAndAddress(entreprise);
      if (split) ({ entreprise, adresse } = split);
    }
    if (adresse && (codePostal || ville) && !addressHasLocality(adresse, codePostal, ville)) {
      adresse = [adresse, [codePostal, ville].filter(Boolean).join(' ')].join(' ');
    } else if (!adresse && (codePostal || ville)) {
      adresse = [codePostal, ville].filter(Boolean).join(' ');
    }

    const tuteur = [first('tuteurPrenom'), first('tuteur')].filter(Boolean).join(' ');
    let dateDebut = first('dateDebut');
    let dateFin = first('dateFin');
    const periode = first('periode');
    if (periode && (!dateDebut || !dateFin)) {
      const m = PERIOD_RE.exec(periode);
      if (m) {
        dateDebut = dateDebut || m[1];
        dateFin = dateFin || m[2];
      } else if (isDate(periode)) {
        dateDebut = dateDebut || periode;
      }
    }
    const noteItems = colsFor('notes')
      .map(p => ({ label: p.header, value: cell(rows, r, p.index) }))
      .filter(n => n.value);
    // Des dates écrites en toutes lettres (« du 12 au 16 janvier ») restent visibles.
    if (periode && !PERIOD_RE.test(periode) && !isDate(periode)) {
      noteItems.push({ label: 'Dates', value: periode });
    }
    const notes = noteItems.map(n => (n.label ? `${n.label} : ${n.value}` : n.value)).join('\n');

    const stageData = [entreprise, adresse, get('telephone').join(''), tuteur, first('tuteurEmail'), notes].some(Boolean);
    if (!nom && !prenom && !nomComplet) {
      if (stageData) {
        errors.push({ line: r + 1, sheet: grid.name, message: `Feuille « ${grid.name} », ligne ${r + 1} : pas de nom d’élève` });
      }
      continue;
    }

    const classe = first('classe') || currentSection || sheetClasse;
    records.push({
      nom,
      prenom,
      nomComplet,
      classe: classe || undefined,
      entreprise: entreprise || undefined,
      adresse: adresse || undefined,
      codePostal: codePostal || undefined,
      ville: ville || undefined,
      telephone: joinDistinct(get('telephone'), ' / ') || undefined,
      tuteur: tuteur || undefined,
      tuteurEmail: first('tuteurEmail') || undefined,
      dateDebut: dateDebut || undefined,
      dateFin: dateFin || undefined,
      secteur: joinDistinct(get('secteur'), ' – ') || undefined,
      notes: notes || undefined,
      sourceSheet: grid.name,
      sourceLine: r + 1,
    });
  }

  layout.used = records.length > 0;
  layout.records = records.length;
  if (!layout.used) layout.skippedReason = 'Aucune ligne d’élève';
  return { records, errors, layout };
}

// ============================================================
// LECTURE D'UN CLASSEUR
// ============================================================

function identityKey(record: StageRecord): string {
  const tokens = normalizeLabel(record.nomComplet || `${record.nom} ${record.prenom}`)
    .split(' ')
    .filter(Boolean)
    .sort();
  return tokens.join(' ');
}

const MERGEABLE_FIELDS = [
  'classe', 'entreprise', 'adresse', 'codePostal', 'ville', 'telephone', 'tuteur',
  'tuteurEmail', 'dateDebut', 'dateFin', 'secteur', 'notes',
] as const;

export function readStageWorkbook(grids: SheetGrid[], options: ReadOptions = {}): WorkbookReadResult {
  const records: StageRecord[] = [];
  const errors: ReadError[] = [];
  const sheets: SheetLayout[] = [];
  let duplicatesMerged = 0;
  const byIdentity = new Map<string, StageRecord[]>();

  for (const grid of grids) {
    const result = readStageSheet(grid, options);
    sheets.push(result.layout);
    errors.push(...result.errors);
    for (const record of result.records) {
      const key = identityKey(record);
      const sameName = byIdentity.get(key) ?? [];
      // Même élève s'il porte le même nom et que les classes ne se contredisent pas.
      const existing = sameName.find(
        other => !record.classe || !other.classe || classeKey(record.classe) === classeKey(other.classe)
      );
      if (existing && existing.sourceSheet !== record.sourceSheet) {
        for (const field of MERGEABLE_FIELDS) {
          if (!existing[field] && record[field]) existing[field] = record[field];
        }
        duplicatesMerged++;
        continue;
      }
      records.push(record);
      sameName.push(record);
      byIdentity.set(key, sameName);
    }
  }

  const warnings: string[] = [];
  const used = sheets.filter(s => s.used);
  if (used.length === 0) {
    warnings.push(
      'Aucune colonne de noms d’élèves n’a été reconnue. Indiquez ci-dessous quelle colonne contient les élèves.'
    );
  } else {
    const fields = new Set(used.flatMap(s => s.columns.map(c => c.field)));
    if (!fields.has('entreprise') && !fields.has('adresse')) {
      warnings.push(
        'Aucune colonne d’entreprise ni d’adresse n’a été reconnue : seuls les noms seraient importés. Vérifiez les colonnes ci-dessous.'
      );
    }
    const missingClasse = used.filter(s => !s.columns.some(c => c.field === 'classe') && s.sectionClasses.length === 0 && !s.sheetClasse);
    if (missingClasse.length > 0) {
      warnings.push('Classe introuvable : les élèves seront retrouvés sur leur seul nom (les homonymes seront à confirmer).');
    }
  }

  return { records, errors, layout: { sheets, duplicatesMerged, warnings } };
}
