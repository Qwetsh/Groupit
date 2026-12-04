// ============================================================
// TESTS - LIEUX DE STAGE PARTAGÉS DANS LES EXPORTS
// ============================================================

import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import type { Affectation, Eleve, Enseignant, Scenario, Stage } from '../../domain/models';
import { mapToStageExportData } from './stageDataMapper';
import { generateStageCsv } from './exportStageCsv';
import { exportStageExcelResults } from './exportExcel';

function fixtures() {
  const eleves = [
    { id: 'el1', prenom: 'Lina', nom: 'Martin', classe: '3A' },
    { id: 'el2', prenom: 'Hugo', nom: 'Bernard', classe: '3A' },
    { id: 'el3', prenom: 'Emma', nom: 'Petit', classe: '3A' },
    { id: 'el4', prenom: 'Noah', nom: 'Durand', classe: '3B' },
  ] as unknown as Eleve[];
  const enseignants = [
    { id: 'en1', prenom: 'Claire', nom: 'Fictif', matierePrincipale: 'SVT' },
    { id: 'en2', prenom: 'Paul', nom: 'Exemple', matierePrincipale: 'Maths' },
  ] as unknown as Enseignant[];
  const lieu = { nomEntreprise: 'Boulangerie du Pont', adresse: '1 rue Fictive', lat: 49.12, lon: 6.17, geoStatus: 'ok' as const };
  const stages = [
    { id: 'st1', eleveId: 'el1', ...lieu },
    { id: 'st2', eleveId: 'el2', ...lieu },
    { id: 'st3', eleveId: 'el3', ...lieu },
    { id: 'st4', eleveId: 'el4', nomEntreprise: 'Garage', adresse: '8 avenue Imaginaire', lat: 49.3, lon: 6.1, geoStatus: 'ok' as const },
  ] as unknown as Stage[];
  const aff = (eleveId: string, enseignantId: string) =>
    ({ id: `a-${eleveId}`, eleveId, enseignantId, scenarioId: 'sc', type: 'suivi_stage' }) as unknown as Affectation;
  const affectations = [aff('el1', 'en1'), aff('el2', 'en1'), aff('el3', 'en2'), aff('el4', 'en2')];
  const scenario = { id: 'sc', nom: 'Stages test', type: 'suivi_stage' } as unknown as Scenario;
  return mapToStageExportData({ scenario, stages, eleves, enseignants, affectations });
}

describe('Export stages - lieux suivis par plusieurs enseignants', () => {
  it('les données listent le lieu partagé et, pour chaque élève, ceux du même lieu chez un collègue', () => {
    const data = fixtures();
    expect(data.lieuxPartages).toEqual([{
      entreprise: 'Boulangerie du Pont',
      adresse: expect.stringContaining('1 rue Fictive'),
      nbEleves: 3,
      parEnseignant: [
        { enseignant: 'Claire Fictif', eleves: ['Lina Martin', 'Hugo Bernard'] },
        { enseignant: 'Paul Exemple', eleves: ['Emma Petit'] },
      ],
    }]);
    const eleves = data.enseignants.flatMap(e => e.eleves);
    expect(eleves.find(e => e.eleveId === 'el3')!.lieuPartageAvec).toEqual([
      { eleve: 'Lina Martin', enseignant: 'Claire Fictif' },
      { eleve: 'Hugo Bernard', enseignant: 'Claire Fictif' },
    ]);
    expect(eleves.find(e => e.eleveId === 'el4')!.lieuPartageAvec).toBeUndefined();
  });

  it('le CSV ajoute une colonne et un fichier des lieux partagés', () => {
    const csv = generateStageCsv(fixtures());
    const lignes = csv.affectationsCsv.split('\n');
    expect(lignes[0]).toContain('Même lieu, autre enseignant');
    expect(lignes.find(l => l.includes('Petit'))).toContain('Lina Martin (Claire Fictif), Hugo Bernard (Claire Fictif)');
    expect(csv.sharedPlacesFilename).toMatch(/lieux_partages/);
    expect(csv.sharedPlacesCsv!.split('\n')).toHaveLength(3); // en-tête + 2 enseignants
    expect(csv.sharedPlacesCsv).toContain('Paul Exemple;Emma Petit');
  });

  it("l'Excel ajoute une feuille des lieux partagés", () => {
    const wb = exportStageExcelResults(fixtures());
    expect(wb.SheetNames).toContain('Lieux partagés');
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['Lieux partagés'], { header: 1 });
    expect(rows).toHaveLength(3);
    expect(rows[1]).toEqual(['Boulangerie du Pont', expect.stringContaining('1 rue Fictive'), 3, 'Claire Fictif', 'Lina Martin, Hugo Bernard']);
  });

  it('sans lieu partagé, ni fichier ni feuille en plus', () => {
    const data = { ...fixtures(), lieuxPartages: [] };
    expect(generateStageCsv(data).sharedPlacesCsv).toBeUndefined();
    expect(exportStageExcelResults(data).SheetNames).not.toContain('Lieux partagés');
  });
});
