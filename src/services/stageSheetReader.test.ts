// Tests du lecteur de tableaux de stages : chaque collège a sa mise en page.
// Toutes les données sont fictives.
import { describe, it, expect } from 'vitest';
import {
  readStageSheet,
  readStageWorkbook,
  matchFieldFromLabel,
  splitPersonName,
  splitCompanyAndAddress,
  classeKey,
  overrideKey,
  type SheetGrid,
} from './stageSheetReader';

const fieldsOf = (grid: SheetGrid) =>
  Object.fromEntries(readStageSheet(grid).layout.columns.map(c => [c.letter, c.field]));

describe('matchFieldFromLabel', () => {
  it.each([
    ['NOM', 'nom'],
    ['Prénom', 'prenom'],
    ['NOM Prénom', 'nomComplet'],
    ['Élève', 'nomComplet'],
    ['Nom de l’entreprise', 'entreprise'],
    ['Adresse de l’entreprise', 'adresse'],
    ['Lieu de stage', 'entreprise'],
    ['tel.', 'telephone'],
    ['Téléphone du tuteur', 'telephone'],
    ['Mail tuteur', 'tuteurEmail'],
    ['Nom référent', 'tuteur'],
    ['Maître de stage', 'tuteur'],
    ['Prénom du tuteur', 'tuteurPrenom'],
    ['CP', 'codePostal'],
    ['Ville', 'ville'],
    ['Du', 'dateDebut'],
    ['Au', 'dateFin'],
    ['Dates du stage', 'periode'],
    ['Div.', 'classe'],
    ['Secteur d’activité', 'secteur'],
    ['si pas de stage trouvé thématique souhaitée', 'notes'],
  ])('« %s » → %s', (label, field) => {
    expect(matchFieldFromLabel(label)).toBe(field);
  });

  it('ignore les colonnes qui parlent du collège', () => {
    expect(matchFieldFromLabel('Professeur référent')).toBeNull();
    expect(matchFieldFromLabel('N°')).toBeNull();
  });
});

describe('splitPersonName', () => {
  it('sépare « NOM Prénom » et « Prénom NOM » grâce aux majuscules', () => {
    expect(splitPersonName('MARTIN Léa')).toEqual({ nom: 'MARTIN', prenom: 'Léa' });
    expect(splitPersonName('Léa MARTIN')).toEqual({ nom: 'MARTIN', prenom: 'Léa' });
    expect(splitPersonName('DA COSTA-LEROY Anne Sophie')).toEqual({ nom: 'DA COSTA-LEROY', prenom: 'Anne Sophie' });
    expect(splitPersonName('Jean-Paul DE LA ROCHE')).toEqual({ nom: 'DE LA ROCHE', prenom: 'Jean-Paul' });
  });

  it('ne tranche pas quand les majuscules ne disent rien', () => {
    expect(splitPersonName('lea martin')).toBeNull();
    expect(splitPersonName('LEA MARTIN')).toBeNull();
    expect(splitPersonName('MARTIN')).toBeNull();
  });
});

describe('splitCompanyAndAddress', () => {
  it('sépare l’entreprise de son adresse', () => {
    expect(splitCompanyAndAddress('Boulangerie du Pont, 12 rue Haute 57000 Metz')).toEqual({
      entreprise: 'Boulangerie du Pont',
      adresse: '12 rue Haute 57000 Metz',
    });
    expect(splitCompanyAndAddress('Mairie de Woippy')).toBeNull();
  });
});

describe('classeKey', () => {
  it('rend comparables les écritures d’une même classe', () => {
    expect(classeKey('3e A')).toBe('3a');
    expect(classeKey('3ème-A')).toBe('3a');
    expect(classeKey('3A')).toBe('3a');
    expect(classeKey('3EME2')).toBe('32');
  });
});

describe('readStageSheet — mises en page', () => {
  it('en-tête sur trois lignes avec cellules fusionnées, « NOM Prénom » dans une colonne', () => {
    const grid: SheetGrid = {
      name: 'récap toutes classes',
      rows: [
        ['NOM', 'classe', 'lieu de stage', '', '', '', 'si pas de stage trouvé thématique souhaitée'],
        ['', '', '', '', '', '', ''],
        ['', '', 'entreprise', 'adresse', 'tel.', 'Nom référent', ''],
        ['MARTIN Léa', '3A', 'Pharmacie Centrale', '4 rue Verte 57000 Metz', '03 87 00 00 01', 'DURAND Paul', ''],
        ['DA COSTA-LEROY Anne Sophie', '3A', '', '', '', '', 'Animaux'],
        ['PETIT Noé', '3B', 'Garage Auto Plus', '8 avenue Foch 57000 Metz', '0612345678', 'Mme BLANC', ''],
      ],
      merges: [
        { s: { r: 0, c: 0 }, e: { r: 2, c: 0 } },
        { s: { r: 0, c: 1 }, e: { r: 2, c: 1 } },
        { s: { r: 0, c: 2 }, e: { r: 0, c: 5 } },
        { s: { r: 0, c: 6 }, e: { r: 2, c: 6 } },
      ],
    };
    const { records, layout, errors } = readStageSheet(grid);

    expect(errors).toEqual([]);
    expect(layout.headerRows).toEqual([1, 2, 3]);
    expect(fieldsOf(grid)).toEqual({
      A: 'nomComplet', B: 'classe', C: 'entreprise', D: 'adresse', E: 'telephone', F: 'tuteur', G: 'notes',
    });
    expect(records).toHaveLength(3);
    expect(records[0]).toMatchObject({
      nom: 'MARTIN', prenom: 'Léa', classe: '3A', entreprise: 'Pharmacie Centrale',
      adresse: '4 rue Verte 57000 Metz', telephone: '03 87 00 00 01', tuteur: 'DURAND Paul', sourceLine: 4,
    });
    expect(records[1]).toMatchObject({ nom: 'DA COSTA-LEROY', prenom: 'Anne Sophie' });
    expect(records[1].notes).toBe('si pas de stage trouvé thématique souhaitée : Animaux');
    expect(records[1].entreprise).toBeUndefined();
  });

  it('tableau simple : colonnes séparées, adresse en trois morceaux, deux dates', () => {
    const grid: SheetGrid = {
      name: 'Feuille1',
      rows: [
        ['Nom', 'Prénom', 'Classe', 'Entreprise', 'Adresse', 'CP', 'Ville', 'Tél tuteur', 'Mail tuteur', 'Du', 'Au'],
        ['Martin', 'Léa', '3e A', 'Pharmacie Centrale', '4 rue Verte', '57000', 'Metz', '0387000001', 'contact@exemple.fr', '12/01/2027', '16/01/2027'],
      ],
    };
    const [record] = readStageSheet(grid).records;
    expect(record).toMatchObject({
      nom: 'Martin', prenom: 'Léa', classe: '3e A', entreprise: 'Pharmacie Centrale',
      adresse: '4 rue Verte 57000 Metz', codePostal: '57000', ville: 'Metz',
      telephone: '0387000001', tuteurEmail: 'contact@exemple.fr', dateDebut: '12/01/2027', dateFin: '16/01/2027',
    });
  });

  it('titre au-dessus, classes en intertitre, « Prénom NOM », période en une cellule', () => {
    const grid: SheetGrid = {
      name: 'Stages',
      rows: [
        ['Stages d’observation 2026-2027', '', '', ''],
        ['', '', '', ''],
        ['Élève', 'Lieu de stage', 'Tuteur', 'Dates'],
        ['3A', '', '', ''],
        ['Léa MARTIN', 'Boulangerie du Pont, 12 rue Haute 57000 Metz', 'M. Roux', 'du 12/01/2027 au 16/01/2027'],
        ['3 B', '', '', ''],
        ['Noé PETIT', 'Mairie de Woippy', '', 'semaine du 12 janvier'],
        ['Élève', 'Lieu de stage', 'Tuteur', 'Dates'],
        ['Inès GARCIA', 'Crèche Les Lutins', '', ''],
      ],
      merges: [{ s: { r: 0, c: 0 }, e: { r: 0, c: 3 } }],
    };
    const { records, layout } = readStageSheet(grid);

    expect(layout.headerRows).toEqual([3]);
    expect(layout.sectionClasses).toEqual(['3A', '3 B']);
    expect(records.map(r => [r.prenom, r.nom, r.classe])).toEqual([
      ['Léa', 'MARTIN', '3A'],
      ['Noé', 'PETIT', '3 B'],
      ['Inès', 'GARCIA', '3 B'],
    ]);
    expect(records[0]).toMatchObject({
      entreprise: 'Boulangerie du Pont', adresse: '12 rue Haute 57000 Metz',
      dateDebut: '12/01/2027', dateFin: '16/01/2027', tuteur: 'M. Roux',
    });
    expect(records[1].notes).toBe('Dates : semaine du 12 janvier');
  });

  it('sans aucun en-tête : colonnes reconnues à leur contenu', () => {
    const grid: SheetGrid = {
      name: 'export',
      rows: [
        ['MARTIN Léa', '3A', 'Pharmacie Centrale', '4 rue Verte 57000 Metz', '03 87 00 00 01', 'contact@exemple.fr'],
        ['PETIT Noé', '3B', 'Garage Auto Plus', '8 avenue Foch 57000 Metz', '06 12 34 56 78', 'garage@exemple.fr'],
        ['GARCIA Inès', '3B', 'Crèche Les Lutins', '2 place Nette 57070 Metz', '03 87 00 00 02', 'creche@exemple.fr'],
      ],
    };
    const { records, layout } = readStageSheet(grid);
    expect(layout.headerRows).toEqual([]);
    expect(fieldsOf(grid)).toEqual({
      A: 'nomComplet', B: 'classe', C: null, D: 'adresse', E: 'telephone', F: 'tuteurEmail',
    });
    expect(records).toHaveLength(3);
    expect(records[0]).toMatchObject({ nom: 'MARTIN', prenom: 'Léa', classe: '3A' });
  });

  it('reconnaît la colonne des élèves grâce à la liste des élèves connus', () => {
    const grid: SheetGrid = {
      name: 'export',
      rows: [
        ['', 'martin', 'lea', 'Pharmacie'],
        ['', 'petit', 'noe', 'Garage'],
      ],
    };
    const eleves = [{ nom: 'Martin', prenom: 'Léa' }, { nom: 'Petit', prenom: 'Noé' }];
    const { records, layout } = readStageSheet(grid, { eleves });
    expect(layout.columns.map(c => c.field)).toEqual(['nom', 'prenom', null]);
    expect(records.map(r => r.nom)).toEqual(['martin', 'petit']);
  });

  it('applique les choix faits à la main', () => {
    const grid: SheetGrid = {
      name: 'export',
      rows: [
        ['MARTIN Léa', 'Pharmacie Centrale'],
        ['PETIT Noé', 'Garage Auto Plus'],
      ],
    };
    const { records } = readStageSheet(grid, { columnOverrides: { [overrideKey('export', 1)]: 'entreprise' } });
    expect(records[0].entreprise).toBe('Pharmacie Centrale');
  });

  it('signale une ligne de stage sans élève', () => {
    const grid: SheetGrid = {
      name: 'S',
      rows: [
        ['Nom', 'Prénom', 'Entreprise'],
        ['', '', 'Pharmacie Centrale'],
      ],
    };
    expect(readStageSheet(grid).errors[0].message).toContain('ligne 2');
  });
});

describe('readStageWorkbook', () => {
  it('lit une feuille par classe et fusionne les doublons du récapitulatif', () => {
    const header = ['Nom', 'Prénom', 'Entreprise', 'Téléphone'];
    const grids: SheetGrid[] = [
      { name: '3A', rows: [header, ['Martin', 'Léa', 'Pharmacie Centrale', '']] },
      { name: '3B', rows: [header, ['Petit', 'Noé', 'Garage Auto Plus', '0612345678']] },
      {
        name: 'Récap',
        rows: [
          ['Nom', 'Prénom', 'Classe', 'Entreprise', 'Téléphone'],
          ['Martin', 'Léa', '3A', '', '0387000001'],
          ['Petit', 'Noé', '3B', 'Garage Auto Plus', '0612345678'],
        ],
      },
      { name: 'Feuil2', rows: [] },
    ];
    const { records, layout } = readStageWorkbook(grids);

    expect(records).toHaveLength(2);
    expect(layout.duplicatesMerged).toBe(2);
    expect(records[0]).toMatchObject({ classe: '3A', entreprise: 'Pharmacie Centrale', telephone: '0387000001' });
    expect(records[1]).toMatchObject({ classe: '3B' });
    expect(layout.sheets.find(s => s.name === 'Feuil2')?.skippedReason).toBe('Feuille vide');
  });

  it('garde deux homonymes de classes différentes', () => {
    const grids: SheetGrid[] = [
      { name: '3A', rows: [['Nom', 'Prénom', 'Entreprise'], ['Martin', 'Léa', 'Pharmacie']] },
      { name: '3B', rows: [['Nom', 'Prénom', 'Entreprise'], ['Martin', 'Léa', 'Garage']] },
    ];
    expect(readStageWorkbook(grids).records).toHaveLength(2);
  });

  it('prévient quand aucune colonne de stage n’est reconnue', () => {
    const { layout } = readStageWorkbook([
      { name: 'S', rows: [['Nom', 'Prénom', 'Truc'], ['Martin', 'Léa', 'abc'], ['Petit', 'Noé', 'def']] },
    ]);
    expect(layout.warnings.join(' ')).toContain('Aucune colonne d’entreprise ni d’adresse');
  });
});
