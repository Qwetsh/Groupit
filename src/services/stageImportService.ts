// ============================================================
// STAGE IMPORT SERVICE
// Lecture d'un tableau de stages (CSV/XLSX, mise en page libre) et
// rattachement de chaque ligne à un élève connu.
// La mise en page est reconnue par stageSheetReader ; ce module lit le
// fichier, retrouve les élèves et prépare l'enregistrement.
// ============================================================

import Papa from 'papaparse';
import { loadXlsx } from '../lazyModules';
import type { Eleve, Stage } from '../domain/models';
import { detectEncoding, decodeBuffer } from '../infrastructure/import';
import { parseAddress, type ParsedAddress } from '../infrastructure/geo/addressParser';
import {
  readStageWorkbook,
  classeKey,
  splitPersonName,
  type SheetGrid,
  type MergeRange,
  type ColumnAssignment,
  type WorkbookLayout,
} from './stageSheetReader';

export type { WorkbookLayout, ColumnAssignment } from './stageSheetReader';

// ============================================================
// TYPES
// ============================================================

export interface StageImportRow {
  nom: string;
  prenom: string;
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
  // Champ optionnel si nom complet dans une seule colonne
  nomComplet?: string;
  /** Feuille et ligne d'origine, pour les messages. */
  sourceSheet?: string;
  sourceLine?: number;
}

export interface MatchedStageRow extends StageImportRow {
  eleveId: string;
  eleveNom: string;
  elevePrenom: string;
  eleveClasse: string;
  matchScore: number;
  matchMethod: MatchMethod;
}

export interface AmbiguousStageRow extends StageImportRow {
  candidates: Array<{
    eleve: Eleve;
    score: number;
    method: MatchMethod;
  }>;
  reason: string;
}

export interface UnmatchedStageRow extends StageImportRow {
  reason: string;
  suggestions?: string[];
}

export type MatchMethod =
  | 'exact_with_class'
  | 'exact_normalized'
  | 'inverted_order'
  | 'full_name_split'
  | 'approximate'
  /** Élève absent de la liste, créé à partir de la ligne du fichier. */
  | 'created';

export interface StageImportResult {
  matched: MatchedStageRow[];
  ambiguous: AmbiguousStageRow[];
  unmatched: UnmatchedStageRow[];
  errors: StageImportError[];
  /** Ce qui a été compris du fichier : feuilles, en-têtes, colonnes. */
  layout: WorkbookLayout;
  stats: {
    total: number;
    matched: number;
    ambiguous: number;
    unmatched: number;
    errors: number;
  };
}

export interface StageImportError {
  line: number;
  message: string;
}

export interface StageImportOptions {
  /** Attribution manuelle des colonnes, clé `${feuille}::${indexColonne}`. */
  columnOverrides?: Readonly<Record<string, ColumnAssignment>>;
}

// ============================================================
// NORMALISATION FORTE
// ============================================================

/**
 * Normalise un token de nom/prénom pour comparaison.
 * - trim + lowercase
 * - supprime accents (NFD + diacritics)
 * - supprime apostrophes
 * - remplace tirets et multiples espaces par espace unique
 * - supprime ponctuation
 */
export function normalizePersonToken(str: string): string {
  if (!str) return '';

  return str
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['‘’`ʼ]/g, '')
    .replace(/[-–—]/g, ' ')
    .replace(/[.,;:!?()[\]{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Calcule la similarité de Levenshtein entre deux chaînes (0-1). */
function levenshteinSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;

  const matrix: number[][] = [];
  for (let i = 0; i <= b.length; i++) matrix[i] = [i];
  for (let j = 0; j <= a.length; j++) matrix[0][j] = j;

  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      matrix[i][j] = b[i - 1] === a[j - 1]
        ? matrix[i - 1][j - 1]
        : Math.min(matrix[i - 1][j - 1] + 1, matrix[i][j - 1] + 1, matrix[i - 1][j] + 1);
    }
  }

  return 1 - matrix[b.length][a.length] / Math.max(a.length, b.length);
}

// ============================================================
// INDEXATION DES ÉLÈVES
// ============================================================

interface EleveIndex {
  /** nom|prénom normalisés → élèves */
  byNomPrenom: Map<string, Eleve[]>;
  /** nom|prénom|classe → élève */
  byNomPrenomClasse: Map<string, Eleve>;
  /** nom seul → élèves */
  byNom: Map<string, Eleve[]>;
  /** nom et prénom collés sans espace, dans les deux ordres → élèves */
  byFullNameCompact: Map<string, Eleve[]>;
  allEleves: Eleve[];
}

function pushTo<K>(map: Map<K, Eleve[]>, key: K, eleve: Eleve): void {
  const list = map.get(key);
  if (list) {
    if (!list.includes(eleve)) list.push(eleve);
  } else {
    map.set(key, [eleve]);
  }
}

/** Construit l'index des élèves pour recherche rapide O(1). */
export function buildEleveIndex(eleves: Eleve[]): EleveIndex {
  const index: EleveIndex = {
    byNomPrenom: new Map(),
    byNomPrenomClasse: new Map(),
    byNom: new Map(),
    byFullNameCompact: new Map(),
    allEleves: eleves,
  };

  for (const eleve of eleves) {
    const nomNorm = normalizePersonToken(eleve.nom);
    const prenomNorm = normalizePersonToken(eleve.prenom || '');
    const classe = classeKey(eleve.classe || '');

    pushTo(index.byNomPrenom, `${nomNorm}|${prenomNorm}`, eleve);
    if (classe) index.byNomPrenomClasse.set(`${nomNorm}|${prenomNorm}|${classe}`, eleve);
    if (nomNorm) pushTo(index.byNom, nomNorm, eleve);
    pushTo(index.byFullNameCompact, `${nomNorm}${prenomNorm}`.replace(/ /g, ''), eleve);
    pushTo(index.byFullNameCompact, `${prenomNorm}${nomNorm}`.replace(/ /g, ''), eleve);
  }

  return index;
}

// ============================================================
// MATCHING MULTI-ÉTAPES
// ============================================================

interface MatchCandidate {
  eleve: Eleve;
  score: number;
  method: MatchMethod;
}

interface MatchOutcome {
  match: MatchCandidate | null;
  ambiguous: MatchCandidate[];
  reason: string;
}

/**
 * Un seul candidat → trouvé ; plusieurs → la classe départage, sinon on
 * demande à l'utilisateur ; aucun → null (étape suivante).
 */
function decide(
  candidates: Eleve[],
  classe: string,
  score: number,
  method: MatchMethod,
  ambiguousReason: string
): MatchOutcome | null {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) {
    return { match: { eleve: candidates[0], score, method }, ambiguous: [], reason: '' };
  }
  if (classe) {
    const sameClasse = candidates.filter(e => classeKey(e.classe || '') === classe);
    if (sameClasse.length === 1) {
      return { match: { eleve: sameClasse[0], score: score - 0.05, method }, ambiguous: [], reason: '' };
    }
  }
  return {
    match: null,
    ambiguous: candidates.map(eleve => ({ eleve, score: score - 0.1, method })),
    reason: ambiguousReason,
  };
}

/** Trouve l'élève correspondant avec stratégie multi-étapes. */
function findMatchingEleve(row: StageImportRow, index: EleveIndex): MatchOutcome {
  const nomNorm = normalizePersonToken(row.nom);
  const prenomNorm = normalizePersonToken(row.prenom);
  const classe = row.classe ? classeKey(row.classe) : '';
  const fullName =
    normalizePersonToken(row.nomComplet || '') ||
    (prenomNorm ? '' : nomNorm.includes(' ') ? nomNorm : '');
  const label = row.nomComplet || `${row.prenom} ${row.nom}`.trim();

  if (nomNorm || prenomNorm) {
    // Étape 1 : nom, prénom et classe identiques.
    if (classe) {
      const exact = index.byNomPrenomClasse.get(`${nomNorm}|${prenomNorm}|${classe}`);
      if (exact) return { match: { eleve: exact, score: 1, method: 'exact_with_class' }, ambiguous: [], reason: '' };
    }

    // Étape 2 : nom et prénom identiques.
    const exact = decide(
      index.byNomPrenom.get(`${nomNorm}|${prenomNorm}`) ?? [],
      classe, 0.95, 'exact_normalized',
      `Plusieurs élèves « ${label} » : précisez la classe`
    );
    if (exact) return exact;

    // Étape 3 : nom et prénom inversés dans le fichier.
    if (nomNorm && prenomNorm) {
      const inverted = decide(
        index.byNomPrenom.get(`${prenomNorm}|${nomNorm}`) ?? [],
        classe, 0.85, 'inverted_order',
        'Plusieurs élèves avec prénom et nom inversés'
      );
      if (inverted) return inverted;
    }
  }

  // Étape 4 : nom complet dans une seule cellule, on essaie chaque découpage
  // dans les deux sens (« DE SOUSA Maria Clara », « Maria Clara DE SOUSA »).
  const tokens = (fullName || `${nomNorm} ${prenomNorm}`.trim()).split(' ').filter(Boolean);
  if (tokens.length >= 2) {
    const found: Eleve[] = [];
    for (let i = 1; i < tokens.length; i++) {
      const a = tokens.slice(0, i).join(' ');
      const b = tokens.slice(i).join(' ');
      for (const key of [`${a}|${b}`, `${b}|${a}`]) {
        for (const eleve of index.byNomPrenom.get(key) ?? []) {
          if (!found.includes(eleve)) found.push(eleve);
        }
      }
    }
    const split = decide(found, classe, 0.85, 'full_name_split', 'Plusieurs élèves correspondent au nom complet');
    if (split) return split;

    // Noms collés ou écrits avec ou sans tiret (« BALENGABWALYA »).
    const compact = decide(
      index.byFullNameCompact.get(tokens.join('')) ?? [],
      classe, 0.8, 'full_name_split', 'Plusieurs élèves correspondent au nom complet'
    );
    if (compact) return compact;
  }

  // Étape 4 bis : seul le nom de famille est donné.
  if (nomNorm && !prenomNorm && !fullName) {
    const byNom = decide(
      index.byNom.get(nomNorm) ?? [],
      classe, 0.8, 'exact_normalized',
      `Plusieurs élèves s’appellent « ${row.nom} » : choisissez le bon`
    );
    if (byNom) {
      // Un nom seul ne suffit pas à être sûr : on fait toujours confirmer.
      if (byNom.match) return { match: null, ambiguous: [byNom.match], reason: 'Prénom absent du fichier : confirmez l’élève' };
      return byNom;
    }
  }

  // Étape 5 : correspondance approximative (fautes de frappe), prudente.
  const SIMILARITY_THRESHOLD = 0.88;
  const searchKey = tokens.join(' ');
  const approximate: MatchCandidate[] = [];
  if (searchKey) {
    for (const eleve of index.allEleves) {
      const n = normalizePersonToken(eleve.nom);
      const p = normalizePersonToken(eleve.prenom || '');
      const similarity = Math.max(
        levenshteinSimilarity(searchKey, `${n} ${p}`),
        levenshteinSimilarity(searchKey, `${p} ${n}`)
      );
      if (similarity >= SIMILARITY_THRESHOLD) approximate.push({ eleve, score: similarity, method: 'approximate' });
    }
  }
  approximate.sort((a, b) => b.score - a.score);

  if (approximate.length === 1 && approximate[0].score >= 0.92) {
    return { match: approximate[0], ambiguous: [], reason: '' };
  }
  if (approximate.length > 0) {
    const bestScore = approximate[0].score;
    const close = approximate.filter(c => bestScore - c.score < 0.05);
    if (close.length === 1 && close[0].score >= 0.9) {
      return { match: close[0], ambiguous: [], reason: '' };
    }
    return { match: null, ambiguous: close.slice(0, 5), reason: 'Correspondances approximatives trouvées' };
  }

  return {
    match: null,
    ambiguous: [],
    reason: `Élève non trouvé : « ${label} »${row.classe ? ` (${row.classe})` : ''}`,
  };
}

// ============================================================
// LECTURE DU FICHIER
// ============================================================

function isExcelFile(file: File): boolean {
  const ext = file.name.toLowerCase().split('.').pop();
  return ext === 'xlsx' || ext === 'xls' || ext === 'xlsm';
}

type XlsxModule = Awaited<ReturnType<typeof loadXlsx>>;
type XlsxSheet = Record<string, unknown> & { '!merges'?: MergeRange[] };
interface XlsxCell { t?: string; v?: unknown; w?: string; z?: string | number }

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Texte d'une cellule tel qu'on le lit à l'écran ; dates au format français. */
function cellText(XLSX: XlsxModule, c: XlsxCell | undefined): string {
  if (!c || c.v == null) return '';
  if (c.t === 'n' && typeof c.v === 'number' && c.z != null && XLSX.SSF.is_date(c.z)) {
    const d = XLSX.SSF.parse_date_code(c.v);
    if (d) return `${pad2(d.d)}/${pad2(d.m)}/${d.y}`;
  }
  if (c.t === 'd' && c.v instanceof Date) {
    return `${pad2(c.v.getDate())}/${pad2(c.v.getMonth() + 1)}/${c.v.getFullYear()}`;
  }
  return sanitizeValue(c.w ?? c.v);
}

/**
 * Feuille → grille de texte. On parcourt les cellules réellement présentes
 * (une mise en forme appliquée à des colonnes entières ne coûte rien).
 */
function sheetToGrid(XLSX: XlsxModule, name: string, ws: XlsxSheet): SheetGrid {
  // Les positions restent celles du tableur (A1 = [0][0]) : les numéros de
  // ligne et lettres de colonne affichés correspondent à ce que voit l'utilisateur.
  const rows: string[][] = [];
  for (const address of Object.keys(ws)) {
    if (address.startsWith('!')) continue;
    const text = cellText(XLSX, ws[address] as XlsxCell);
    if (!text) continue;
    const { r, c } = XLSX.utils.decode_cell(address);
    (rows[r] ??= [])[c] = text;
  }
  for (let r = 0; r < rows.length; r++) {
    const row = (rows[r] ??= []);
    for (let c = 0; c < row.length; c++) row[c] ??= '';
  }
  return { name, rows, merges: ws['!merges'] ?? [] };
}

async function readExcelGrids(file: File): Promise<SheetGrid[]> {
  const XLSX = await loadXlsx();
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array', cellNF: true });
  return workbook.SheetNames.map(name => sheetToGrid(XLSX, name, workbook.Sheets[name] as XlsxSheet));
}

async function readCsvGrid(file: File): Promise<{ grid: SheetGrid; errors: StageImportError[] }> {
  const buffer = await file.arrayBuffer();
  const content = normalizeContent(decodeBuffer(buffer, detectEncoding(buffer)));
  const parsed = Papa.parse<string[]>(content, {
    header: false,
    delimiter: detectSeparator(content),
    dynamicTyping: false,
    skipEmptyLines: false,
    transform: value => sanitizeValue(value),
  });
  const errors: StageImportError[] = parsed.errors
    .filter(e => e.code !== 'TooFewFields' && e.code !== 'TooManyFields')
    .map(error => ({
      line: typeof error.row === 'number' ? error.row + 1 : 0,
      message: `Erreur de lecture : ${error.message}`,
    }));
  const name = file.name.replace(/\.[^.]+$/, '');
  return { grid: { name, rows: parsed.data, merges: [] }, errors };
}

function emptyLayout(): WorkbookLayout {
  return { sheets: [], duplicatesMerged: 0, warnings: [] };
}

/**
 * Lit un fichier CSV/Excel de mise en page libre et renvoie une ligne par élève.
 * `eleves` aide à repérer la colonne des noms quand elle n'a pas de titre.
 */
export async function parseStageFile(
  file: File,
  eleves: Eleve[] = [],
  options: StageImportOptions = {}
): Promise<{ rows: StageImportRow[]; errors: StageImportError[]; layout: WorkbookLayout }> {
  const errors: StageImportError[] = [];
  let grids: SheetGrid[];

  try {
    if (isExcelFile(file)) {
      grids = await readExcelGrids(file);
    } else {
      const result = await readCsvGrid(file);
      grids = [result.grid];
      errors.push(...result.errors);
    }
  } catch (error) {
    errors.push({
      line: 0,
      message: `Erreur lecture fichier: ${error instanceof Error ? error.message : 'Erreur inconnue'}`,
    });
    return { rows: [], errors, layout: emptyLayout() };
  }

  const read = readStageWorkbook(grids, { eleves, columnOverrides: options.columnOverrides });
  errors.push(...read.errors.map(e => ({ line: e.line, message: e.message })));

  if (read.records.length === 0 && read.layout.sheets.every(s => !s.used)) {
    errors.push({
      line: 1,
      message: 'Aucun élève trouvé dans le fichier : indiquez quelle colonne contient les noms des élèves.',
    });
  }

  const rows: StageImportRow[] = read.records.map(record => ({ ...record }));
  return { rows, errors, layout: read.layout };
}

/** Match les lignes importées avec les élèves existants. */
export function matchStageRowsWithEleves(
  rows: StageImportRow[],
  eleves: Eleve[]
): { matched: MatchedStageRow[]; ambiguous: AmbiguousStageRow[]; unmatched: UnmatchedStageRow[] } {
  const matched: MatchedStageRow[] = [];
  const ambiguous: AmbiguousStageRow[] = [];
  const unmatched: UnmatchedStageRow[] = [];
  const index = buildEleveIndex(eleves);

  for (const row of rows) {
    const result = findMatchingEleve(row, index);

    if (result.match) {
      matched.push({
        ...row,
        eleveId: result.match.eleve.id!,
        eleveNom: result.match.eleve.nom,
        elevePrenom: result.match.eleve.prenom || '',
        eleveClasse: result.match.eleve.classe || '',
        matchScore: result.match.score,
        matchMethod: result.match.method,
      });
    } else if (result.ambiguous.length > 0) {
      ambiguous.push({ ...row, candidates: result.ambiguous, reason: result.reason });
    } else {
      const suggestions = generateSuggestions(row, index);
      unmatched.push({
        ...row,
        reason: result.reason,
        suggestions: suggestions.length > 0 ? suggestions : undefined,
      });
    }
  }

  return { matched, ambiguous, unmatched };
}

/** Génère des suggestions pour un élève non trouvé. */
function generateSuggestions(row: StageImportRow, index: EleveIndex): string[] {
  const suggestions: string[] = [];
  const tokens = new Set(
    normalizePersonToken(row.nomComplet || `${row.nom} ${row.prenom}`).split(' ').filter(t => t.length > 1)
  );

  for (const eleve of index.allEleves) {
    const words = normalizePersonToken(`${eleve.nom} ${eleve.prenom || ''}`).split(' ');
    if (words.some(w => tokens.has(w))) {
      suggestions.push(`${eleve.prenom} ${eleve.nom} (${eleve.classe})`);
    }
    if (suggestions.length >= 3) break;
  }

  return suggestions;
}

/** Import complet : lit le fichier et retrouve les élèves. */
export async function importStagesFromFile(
  file: File,
  eleves: Eleve[],
  options: StageImportOptions = {}
): Promise<StageImportResult> {
  const { rows, errors, layout } = await parseStageFile(file, eleves, options);

  if (rows.length === 0) {
    return {
      matched: [],
      ambiguous: [],
      unmatched: [],
      errors,
      layout,
      stats: { total: 0, matched: 0, ambiguous: 0, unmatched: 0, errors: errors.length },
    };
  }

  const { matched, ambiguous, unmatched } = matchStageRowsWithEleves(rows, eleves);

  return {
    matched,
    ambiguous,
    unmatched,
    errors,
    layout,
    stats: {
      total: rows.length,
      matched: matched.length,
      ambiguous: ambiguous.length,
      unmatched: unmatched.length,
      errors: errors.length,
    },
  };
}

/**
 * Convertit les lignes trouvées en données Stage. Seuls les champs présents
 * dans le fichier sont transmis : réimporter un tableau qui n'a pas de
 * colonne « tuteur » n'efface pas le tuteur déjà saisi.
 */
export function convertMatchedRowsToStageData(
  matched: MatchedStageRow[]
): Array<{ eleveId: string } & Partial<Stage>> {
  return matched.map(row => {
    const data: { eleveId: string } & Partial<Stage> = {
      eleveId: row.eleveId,
      eleveNom: row.eleveNom,
      elevePrenom: row.elevePrenom,
      eleveClasse: row.eleveClasse,
    };
    const optional: Partial<Stage> = {
      nomEntreprise: row.entreprise,
      adresse: row.adresse,
      codePostal: row.codePostal,
      ville: row.ville,
      tuteurTel: row.telephone ? normalizePhone(row.telephone) : undefined,
      tuteur: row.tuteur,
      tuteurEmail: row.tuteurEmail,
      dateDebut: row.dateDebut,
      dateFin: row.dateFin,
      secteurActivite: row.secteur,
      notes: row.notes,
    };
    for (const [key, value] of Object.entries(optional)) {
      if (value !== undefined && value !== '') (data as Record<string, unknown>)[key] = value;
    }
    return data;
  });
}

// ============================================================
// ÉLÈVES ABSENTS DE LA LISTE : CRÉATION
// ============================================================

/** Fiche d'un élève à créer, modifiable avant validation. */
export interface NewEleveDraft {
  nom: string;
  prenom: string;
  classe: string;
}

/**
 * Fiche proposée pour un élève non trouvé, d'après sa ligne du fichier.
 * Un nom complet que les majuscules ne permettent pas de couper est laissé
 * entier dans « nom » : l'utilisateur le corrige avant de valider.
 */
export function draftEleveFromRow(row: StageImportRow): NewEleveDraft {
  let nom = row.nom.trim();
  let prenom = row.prenom.trim();
  if (!nom && !prenom && row.nomComplet) {
    const split = splitPersonName(row.nomComplet);
    nom = split?.nom ?? row.nomComplet.trim();
    prenom = split?.prenom ?? '';
  }
  return { nom, prenom, classe: (row.classe ?? '').trim() };
}

/** Ce qui manque pour créer l'élève ; vide si la fiche est complète. */
export function draftProblems(draft: NewEleveDraft): string[] {
  const problems: string[] = [];
  if (!draft.nom.trim()) problems.push('nom');
  if (!draft.classe.trim()) problems.push('classe');
  return problems;
}

/** Données d'un nouvel élève (format attendu par le store des élèves). */
export function eleveFromDraft(draft: NewEleveDraft): Omit<Eleve, 'id' | 'createdAt' | 'updatedAt'> {
  return {
    nom: draft.nom.trim(),
    prenom: draft.prenom.trim(),
    classe: draft.classe.trim(),
    options: [],
    tags: [],
    contraintes: [],
  };
}

/** Rattache la ligne du fichier à l'élève qui vient d'être créé pour elle. */
export function matchRowToCreatedEleve(row: StageImportRow, eleve: Eleve): MatchedStageRow {
  return {
    ...row,
    eleveId: eleve.id,
    eleveNom: eleve.nom,
    elevePrenom: eleve.prenom || '',
    eleveClasse: eleve.classe || '',
    matchScore: 1,
    matchMethod: 'created',
  };
}

/** Résout manuellement un cas ambigu en sélectionnant un candidat. */
export function resolveAmbiguousMatch(
  ambiguous: AmbiguousStageRow,
  selectedEleveId: string
): MatchedStageRow | null {
  const selected = ambiguous.candidates.find(c => c.eleve.id === selectedEleveId);
  if (!selected) return null;

  return {
    ...ambiguous,
    eleveId: selected.eleve.id!,
    eleveNom: selected.eleve.nom,
    elevePrenom: selected.eleve.prenom || '',
    eleveClasse: selected.eleve.classe || '',
    matchScore: selected.score,
    matchMethod: selected.method,
  };
}

// ============================================================
// HELPER FUNCTIONS
// ============================================================

function normalizeContent(value: string): string {
  return value
    // eslint-disable-next-line no-control-regex -- retrait volontaire du BOM et des octets NUL des exports mal encodés
    .replace(/^[\uFEFF\u0000]+/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

function detectSeparator(content: string): string {
  const firstLines = content.split('\n').slice(0, 10).join('\n');
  const semicolons = (firstLines.match(/;/g) || []).length;
  const commas = (firstLines.match(/,/g) || []).length;
  const tabs = (firstLines.match(/\t/g) || []).length;

  if (semicolons >= commas && semicolons >= tabs) return ';';
  if (tabs >= commas) return '\t';
  return ',';
}

function sanitizeValue(value: unknown): string {
  if (value == null) return '';
  return String(value)
    // eslint-disable-next-line no-control-regex -- retrait volontaire du BOM et des octets NUL des exports mal encodés
    .replace(/[\uFEFF\u0000]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\r/g, '')
    .trim();
}

function normalizePhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');

  if (digits.length === 10) {
    return digits.replace(/(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/, '$1 $2 $3 $4 $5');
  }

  if (digits.length === 9 && !digits.startsWith('0')) {
    return ('0' + digits).replace(/(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/, '$1 $2 $3 $4 $5');
  }

  return phone;
}

// ============================================================
// ANALYSE DE QUALITÉ DES ADRESSES
// ============================================================

export interface AddressQualityInfo {
  original: string;
  parsed: ParsedAddress;
  eleveNom?: string;
  elevePrenom?: string;
}

export interface AddressQualityStats {
  total: number;
  complete: number;
  partial: number;
  minimal: number;
  invalid: number;
  empty: number;
  byCountry: {
    FR: number;
    LU: number;
    unknown: number;
  };
  details: AddressQualityInfo[];
}

/**
 * Analyse la qualité des adresses d'une liste de stages importés
 * Utile pour afficher un aperçu avant validation
 */
export function analyzeAddressQuality(rows: MatchedStageRow[]): AddressQualityStats {
  const stats: AddressQualityStats = {
    total: rows.length,
    complete: 0,
    partial: 0,
    minimal: 0,
    invalid: 0,
    empty: 0,
    byCountry: { FR: 0, LU: 0, unknown: 0 },
    details: [],
  };

  for (const row of rows) {
    const address = row.adresse || '';

    if (!address.trim()) {
      stats.empty++;
      stats.details.push({
        original: '',
        parsed: {
          fullAddress: '',
          hasCityInfo: false,
          quality: 'invalid',
          issues: ['Adresse vide'],
        },
        eleveNom: row.eleveNom,
        elevePrenom: row.elevePrenom,
      });
      continue;
    }

    const parsed = parseAddress(address);

    // Comptage par qualité
    switch (parsed.quality) {
      case 'complete':
        stats.complete++;
        break;
      case 'partial':
        stats.partial++;
        break;
      case 'minimal':
        stats.minimal++;
        break;
      case 'invalid':
        stats.invalid++;
        break;
    }

    // Comptage par pays
    if (parsed.pays === 'FR') stats.byCountry.FR++;
    else if (parsed.pays === 'LU') stats.byCountry.LU++;
    else stats.byCountry.unknown++;

    stats.details.push({
      original: address,
      parsed,
      eleveNom: row.eleveNom,
      elevePrenom: row.elevePrenom,
    });
  }

  return stats;
}

