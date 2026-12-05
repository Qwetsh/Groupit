// Import d'un relevé d'emploi du temps des enseignants. Données fictives.
import { describe, it, expect } from 'vitest';
import type { Enseignant } from '../domain/models';
import {
  parseReleveName,
  demiJourneeDuCours,
  analyserClasse,
  lireReleve,
  rapprocherEnseignants,
  changementsPourEnseignant,
  heures3eDeLaSemaine,
} from './edtImportService';

function prof(id: string, nom: string, prenom: string, classesEnCharge: string[] = []): Enseignant {
  return { id, nom, prenom, classesEnCharge, matierePrincipale: 'SVT', estProfPrincipal: false, tags: [] } as unknown as Enseignant;
}

const RELEVE = {
  releve_le: '2026-11-20',
  professeurs: [
    {
      nom: 'M. LEBLANC J.',
      semaine_A: [
        { jour: 'Lundi', debut: '08:15', classes: ['4C'], nature: 'habituel' },
        { jour: 'Lundi', debut: '14:40', classes: ['[3°CP2]'], nature: 'incertain' },
        { jour: 'Mardi', debut: '12:40', classes: ['5A'], nature: 'habituel' }, // pause de midi
        { jour: 'Jeudi', debut: '10:15', classes: ['6B'], nature: 'exceptionnel' },
      ],
      semaine_B: [{ jour: 'Mercredi', debut: '09:15', classes: ['3D'], nature: 'habituel' }],
    },
    { nom: 'Mme NOIR-VERT A.', semaine_A: [], semaine_B: [] },
    { nom: 'Mme GRIS C.', semaine_A: [{ jour: 'Vendredi', debut: '13:40', classes: ['4A'] }] },
    { nom: 'M. ROUGE P.', semaine_A: [{ jour: 'Lundi', debut: '08:15', classes: ['3A'] }] },
  ],
};

describe('lecture du relevé', () => {
  it('sépare civilité, nom et initiale', () => {
    expect(parseReleveName('M. DUPONT-MARTIN J.')).toEqual({ nom: 'DUPONT-MARTIN', initiale: 'J' });
    expect(parseReleveName('Mme DE LA TOUR É.')).toEqual({ nom: 'DE LA TOUR', initiale: 'É' });
    expect(parseReleveName('BERNARD')).toEqual({ nom: 'BERNARD', initiale: '' });
  });

  it('range chaque cours dans sa demi-journée', () => {
    expect(demiJourneeDuCours('Lundi', '08:15')).toBe('lundi_matin');
    expect(demiJourneeDuCours('Lundi', '11:15')).toBe('lundi_matin');
    expect(demiJourneeDuCours('Mardi', '13:10')).toBe('mardi_aprem');
    expect(demiJourneeDuCours('Mardi', '12:10')).toBeNull();
    expect(demiJourneeDuCours('Samedi', '08:15')).toBeNull();
  });

  it('distingue classes entières et groupes', () => {
    expect(analyserClasse('4C')).toEqual({ classe: '4C', niveau: '4e' });
    expect(analyserClasse('[3°CP2]')).toEqual({ niveau: '3e' });
    expect(analyserClasse('[3X - LATIN]')).toEqual({ niveau: '3e' });
    expect(analyserClasse('Club')).toEqual({});
  });

  it('retient l’emploi du temps habituel des deux semaines', () => {
    const { releveLe, profs } = lireReleve(JSON.stringify(RELEVE));
    expect(releveLe).toBe('2026-11-20');
    expect(profs[0].edt).toEqual({
      semaineA: ['lundi_aprem', 'lundi_matin'],
      semaineB: ['mercredi_matin'],
      niveaux: ['3e', '4e', '5e'],
      classes: ['3D', '4C', '5A'],
      releveLe: '2026-11-20',
      heures3e: { A: 0, B: 0 }, // pas d'heure de fin dans ce relevé
    });
    expect(profs[1].vide).toBe(true);
  });

  it('refuse un fichier qui n’est pas un relevé', () => {
    expect(() => lireReleve('pas du json')).toThrow(/JSON/);
    expect(() => lireReleve('{"eleves": []}')).toThrow(/professeurs/);
  });
});

describe('rapprochement avec les enseignants', () => {
  const ENSEIGNANTS = [
    prof('t1', 'Leblanc', 'Jean', ['4C', '3B']),
    prof('t2', 'NOIR', 'Anne'),
    prof('t3', 'Gris', 'Claire'),
    prof('t4', 'Gris', 'Camille'),
    prof('t5', 'Blanc', 'Paul'),
  ];

  it('retrouve, fait départager les homonymes et signale les absents', () => {
    const { profs } = lireReleve(JSON.stringify(RELEVE));
    const preview = rapprocherEnseignants(profs, ENSEIGNANTS);
    expect(preview.matched.map(m => [m.prof.nom, m.enseignant.id])).toEqual([
      ['LEBLANC', 't1'],
      ['NOIR-VERT', 't2'],
    ]);
    expect(preview.ambiguous[0].candidates.map(c => c.id)).toEqual(['t3', 't4']);
    expect(preview.unmatched.map(p => p.nom)).toEqual(['ROUGE']);
    expect(preview.absents.map(e => e.id)).toEqual(['t5']);
  });

  it('complète les classes en charge sans en retirer', () => {
    const { profs } = lireReleve(JSON.stringify(RELEVE));
    const changes = changementsPourEnseignant(ENSEIGNANTS[0], profs[0], true);
    expect(changes.classesEnCharge).toEqual(['4C', '3B', '3D', '5A']);
    expect(changementsPourEnseignant(ENSEIGNANTS[0], profs[0], false).classesEnCharge).toBeUndefined();
  });
});

describe('heures de 3e libérées', () => {
  it("compte les cours habituels avec des 3e, classes ou groupes, une seule fois par créneau", () => {
    const h = heures3eDeLaSemaine([
      { jour: 'lundi', debut: '08:15', fin: '09:15', classes: ['3A'], nature: 'habituel' },
      // même créneau superposé (changement de salle + cours annulé) : compté une fois
      { jour: 'lundi', debut: '08:15', fin: '09:15', classes: ['3A'], nature: 'habituel' },
      { jour: 'lundi', debut: '10:15', fin: '12:10', classes: ['[3°CP2]'], nature: 'habituel' },
      { jour: 'mardi', debut: '08:15', fin: '09:15', classes: ['4B'], nature: 'habituel' },
      { jour: 'mardi', debut: '09:15', fin: '10:15', classes: ['3C'], nature: 'exceptionnel' },
      { jour: 'mardi', debut: '10:15', fin: '11:15', classes: ['3C'], nature: 'incertain' },
    ]);
    expect(h).toBeCloseTo(1 + 115 / 60, 1);
  });

  it("garde les heures de chaque semaine et le lundi de la semaine A", () => {
    const { profs } = lireReleve(JSON.stringify({
      releve_le: '2026-11-28',
      semaines: { A: { du: '2026-11-23' }, B: { du: '2026-11-30' } },
      professeurs: [{
        nom: 'M. BLEU T.',
        semaine_A: [{ jour: 'lundi', debut: '08:15', fin: '10:15', classes: ['3B'], nature: 'habituel' }],
        semaine_B: [{ jour: 'jeudi', debut: '13:40', fin: '14:40', classes: ['3B'], nature: 'habituel' }],
      }],
    }));
    expect(profs[0].edt.heures3e).toEqual({ A: 2, B: 1 });
    expect(profs[0].edt.semaineADu).toBe('2026-11-23');
  });
});
