// Import des stages de bout en bout : fichier Excel → élèves retrouvés.
// Toutes les données sont fictives.
import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import type { Eleve } from '../domain/models';
import {
  importStagesFromFile,
  matchStageRowsWithEleves,
  convertMatchedRowsToStageData,
  draftEleveFromRow,
  draftProblems,
  eleveFromDraft,
  matchRowToCreatedEleve,
  type StageImportRow,
  type MatchedStageRow,
} from './stageImportService';

function eleve(id: string, nom: string, prenom: string, classe: string): Eleve {
  return { id, nom, prenom, classe } as Eleve;
}

const ELEVES: Eleve[] = [
  eleve('e1', 'MARTIN', 'Léa', '3A'),
  eleve('e2', 'DA COSTA-LEROY', 'Anne Sophie', '3A'),
  eleve('e3', 'PETIT', 'Noé', '3B'),
  eleve('e4', 'GARCIA', 'Inès', '3A'),
  eleve('e5', 'GARCIA', 'Inès', '3B'),
];

const row = (r: Partial<StageImportRow>): StageImportRow => ({ nom: '', prenom: '', ...r });

describe('matchStageRowsWithEleves', () => {
  it('retrouve un élève dont nom et prénom sont inversés dans le fichier', () => {
    const { matched } = matchStageRowsWithEleves([row({ nom: 'Léa', prenom: 'Martin' })], ELEVES);
    expect(matched[0]).toMatchObject({ eleveId: 'e1', matchMethod: 'inverted_order' });
  });

  it('retrouve les noms et prénoms composés écrits d’un seul bloc', () => {
    const rows = [
      row({ nomComplet: 'da costa leroy anne sophie' }),
      row({ nomComplet: 'Anne-Sophie DACOSTA LEROY' }),
    ];
    const { matched } = matchStageRowsWithEleves(rows, ELEVES);
    expect(matched.map(m => m.eleveId)).toEqual(['e2', 'e2']);
  });

  it('départage les homonymes grâce à la classe, écrite autrement', () => {
    const { matched } = matchStageRowsWithEleves([row({ nom: 'Garcia', prenom: 'Ines', classe: '3ème B' })], ELEVES);
    expect(matched[0].eleveId).toBe('e5');
  });

  it('fait confirmer un homonyme sans classe', () => {
    const { ambiguous } = matchStageRowsWithEleves([row({ nom: 'GARCIA', prenom: 'Inès' })], ELEVES);
    expect(ambiguous[0].candidates.map(c => c.eleve.id).sort()).toEqual(['e4', 'e5']);
  });

  it('fait confirmer un élève donné par son seul nom', () => {
    const { matched, ambiguous } = matchStageRowsWithEleves([row({ nom: 'Petit' })], ELEVES);
    expect(matched).toHaveLength(0);
    expect(ambiguous[0].candidates[0].eleve.id).toBe('e3');
  });
});

describe('création des élèves non trouvés', () => {
  it('propose une fiche d’après la ligne du fichier', () => {
    expect(draftEleveFromRow(row({ nom: 'ROUX', prenom: 'Hugo', classe: ' 3C ' }))).toEqual({
      nom: 'ROUX', prenom: 'Hugo', classe: '3C',
    });
    expect(draftEleveFromRow(row({ nomComplet: 'LEFEBVRE Chloé Anne' }))).toEqual({
      nom: 'LEFEBVRE', prenom: 'Chloé Anne', classe: '',
    });
    // Rien ne permet de couper : tout reste dans le nom, à corriger à la main.
    expect(draftEleveFromRow(row({ nomComplet: 'chloe lefebvre' }))).toEqual({
      nom: 'chloe lefebvre', prenom: '', classe: '',
    });
  });

  it('exige un nom et une classe', () => {
    expect(draftProblems({ nom: 'ROUX', prenom: '', classe: '3C' })).toEqual([]);
    expect(draftProblems({ nom: ' ', prenom: 'Hugo', classe: '' })).toEqual(['nom', 'classe']);
  });

  it('rattache la ligne et son stage au nouvel élève', () => {
    const draft = { nom: ' ROUX ', prenom: 'Hugo', classe: '3C' };
    expect(eleveFromDraft(draft)).toEqual({
      nom: 'ROUX', prenom: 'Hugo', classe: '3C', options: [], tags: [], contraintes: [],
    });
    const created = eleve('e9', 'ROUX', 'Hugo', '3C');
    const matched = matchRowToCreatedEleve(row({ nom: 'ROUX', prenom: 'Hugo', entreprise: 'Mairie' }), created);
    expect(matched).toMatchObject({ eleveId: 'e9', eleveClasse: '3C', matchMethod: 'created', entreprise: 'Mairie' });
    expect(convertMatchedRowsToStageData([matched])[0]).toMatchObject({ eleveId: 'e9', nomEntreprise: 'Mairie' });
  });
});

describe('convertMatchedRowsToStageData', () => {
  it('ne transmet pas les champs absents du fichier (rien n’est effacé)', () => {
    const matched = {
      ...row({ nom: 'MARTIN', prenom: 'Léa', entreprise: 'Pharmacie', telephone: '387000001' }),
      eleveId: 'e1', eleveNom: 'MARTIN', elevePrenom: 'Léa', eleveClasse: '3A',
      matchScore: 1, matchMethod: 'exact_with_class',
    } as MatchedStageRow;
    const [data] = convertMatchedRowsToStageData([matched]);
    expect(data).toMatchObject({ nomEntreprise: 'Pharmacie', tuteurTel: '03 87 00 00 01' });
    expect('tuteur' in data).toBe(false);
    expect('adresse' in data).toBe(false);
  });
});

describe('importStagesFromFile (Excel)', () => {
  function workbookFile(): File {
    const ws = XLSX.utils.aoa_to_sheet([
      ['NOM', 'classe', 'lieu de stage', null, null, 'début'],
      [null, null, null, null, null, null],
      [null, null, 'entreprise', 'adresse', 'tel.', null],
      ['MARTIN Léa', '3A', 'Pharmacie Centrale', '4 rue Verte 57000 Metz', 387000001, new Date(Date.UTC(2027, 0, 12))],
      ['DA COSTA-LEROY Anne Sophie', '3A', 'Garage Auto Plus', '8 avenue Foch 57000 Metz', '06 12 34 56 78', null],
      ['GARCIA Inès', '3B', 'Crèche Les Lutins', '2 place Nette 57070 Metz', null, null],
    ], { cellDates: true });
    ws['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 2, c: 0 } },
      { s: { r: 0, c: 1 }, e: { r: 2, c: 1 } },
      { s: { r: 0, c: 2 }, e: { r: 0, c: 4 } },
      { s: { r: 0, c: 5 }, e: { r: 2, c: 5 } },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'récap');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), 'Feuil1');
    const bytes = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    return new File([bytes], 'stages.xlsx');
  }

  it('lit un en-tête fusionné sur trois lignes et retrouve tous les élèves', async () => {
    const result = await importStagesFromFile(workbookFile(), ELEVES);

    expect(result.errors).toEqual([]);
    expect(result.stats).toMatchObject({ total: 3, matched: 3, ambiguous: 0, unmatched: 0 });
    const [lea, anne, ines] = result.matched;
    expect(lea).toMatchObject({
      eleveId: 'e1', entreprise: 'Pharmacie Centrale', adresse: '4 rue Verte 57000 Metz',
      telephone: '387000001', dateDebut: '12/01/2027',
    });
    expect(anne.eleveId).toBe('e2');
    expect(ines.eleveId).toBe('e5');
    expect(result.layout.sheets.map(s => [s.name, s.used])).toEqual([['récap', true], ['Feuil1', false]]);
  });

  it('applique une colonne attribuée à la main', async () => {
    const result = await importStagesFromFile(workbookFile(), ELEVES, {
      columnOverrides: { 'récap::2': 'ignore' },
    });
    expect(result.matched[0].entreprise).toBeUndefined();
  });
});
