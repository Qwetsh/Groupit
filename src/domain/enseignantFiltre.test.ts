// Sélection d'enseignants par critères. Données fictives.
import { describe, it, expect } from 'vitest';
import type { Enseignant } from './models';
import { COLLEGE_GEO } from './college';
import {
  appliquerFiltre,
  decrireFiltre,
  nouvelleCondition,
  type ConditionEnseignant,
} from './enseignantFiltre';

function ens(id: string, champs: Partial<Enseignant>): Enseignant {
  return {
    id, nom: id.toUpperCase(), prenom: 'X', matierePrincipale: 'SVT', classesEnCharge: [],
    estProfPrincipal: false, tags: [], ...champs,
  } as Enseignant;
}

const edt = (semaineA: string[], semaineB: string[] = semaineA) => ({ semaineA, semaineB, niveaux: [], classes: [] });

const ENSEIGNANTS = [
  ens('a', { classesEnCharge: ['3A', '4B'], estProfPrincipal: true, classePP: '3A',
    edt: edt(['lundi_matin', 'mardi_matin']), lat: COLLEGE_GEO.lat, lon: COLLEGE_GEO.lon }),
  ens('b', { classesEnCharge: ['4C'], estProfPrincipal: true, classePP: '4C', matierePrincipale: 'Mathématiques',
    edt: edt(['lundi_aprem'], ['lundi_matin']) }),
  ens('c', { classesEnCharge: ['6A', '5B'], indisponibilites: ['mardi_matin'], matiereSecondaire: ['Technologie'] }),
  ens('d', { edt: { semaineA: ['jeudi_matin'], semaineB: [], niveaux: ['3e'], classes: [] }, matierePrincipale: 'Anglais' }),
];

const ids = (conditions: ConditionEnseignant[]) => appliquerFiltre(ENSEIGNANTS, { conditions }).map(e => e.id);

describe('appliquerFiltre', () => {
  it('filtre les niveaux enseignés, y compris les groupes de l’emploi du temps', () => {
    expect(ids([{ type: 'niveau', mode: 'un', niveaux: ['3e'] }])).toEqual(['a', 'd']);
    expect(ids([{ type: 'niveau', mode: 'tous', niveaux: ['3e', '4e'] }])).toEqual(['a']);
    expect(ids([{ type: 'niveau', mode: 'aucun', niveaux: ['3e', '4e'] }])).toEqual(['c']);
  });

  it('sélectionne les PP, éventuellement d’un niveau', () => {
    expect(ids([{ type: 'pp', estPP: true, niveaux: [] }])).toEqual(['a', 'b']);
    expect(ids([{ type: 'pp', estPP: true, niveaux: ['3e'] }])).toEqual(['a']);
    expect(ids([{ type: 'pp', estPP: false, niveaux: [] }])).toEqual(['c', 'd']);
  });

  it('combine PP et demi-journées de cours', () => {
    const cours = (mode: 'un' | 'tous' | 'aucun', dj: string[], semaine: 'AB' | 'A' | 'B' = 'AB') =>
      ({ type: 'cours', mode, demiJournees: dj, semaine }) as ConditionEnseignant;
    const pp = { type: 'pp', estPP: true, niveaux: [] } as ConditionEnseignant;
    expect(ids([pp, cours('un', ['lundi_matin'])])).toEqual(['a', 'b']);
    expect(ids([pp, cours('un', ['lundi_matin'], 'A')])).toEqual(['a']);
    expect(ids([cours('tous', ['lundi_matin', 'mardi_matin'])])).toEqual(['a']);
    // Sans emploi du temps (c), on ne peut pas affirmer qu'il n'a pas cours.
    expect(ids([cours('aucun', ['lundi_matin'])])).toEqual(['d']);
    expect(ids([cours('un', ['vendredi_aprem', 'jeudi_matin'])])).toEqual(['d']);
  });

  it('filtre classes, matières, disponibilité et distance', () => {
    expect(ids([{ type: 'classe', mode: 'un', classes: ['3 A', '4c'] }])).toEqual(['a', 'b']);
    expect(ids([{ type: 'matiere', mode: 'un', matieres: ['Technologie'] }])).toEqual(['c']);
    expect(ids([{ type: 'matiere', mode: 'aucun', matieres: ['SVT'] }])).toEqual(['b', 'd']);
    expect(ids([{ type: 'dispo', demiJournees: ['mardi_matin'] }])).toEqual(['a', 'b', 'd']);
    expect(ids([{ type: 'distance', maxKm: 5 }])).toEqual(['a']);
  });

  it('ignore une condition encore vide', () => {
    expect(ids([nouvelleCondition('niveau'), nouvelleCondition('cours')])).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('decrireFiltre', () => {
  it('résume la sélection en français', () => {
    expect(decrireFiltre({ conditions: [] })).toBe('Tous les enseignants');
    expect(decrireFiltre({ conditions: [
      { type: 'pp', estPP: true, niveaux: ['3e'] },
      { type: 'cours', mode: 'un', demiJournees: ['lundi_matin', 'mardi_aprem', 'jeudi_matin'], semaine: 'AB' },
    ] })).toBe('PP de 3e · Cours le lundi matin, le mardi après-midi ou le jeudi matin');
    expect(decrireFiltre({ conditions: [
      { type: 'niveau', mode: 'aucun', niveaux: ['6e', '5e'] },
      { type: 'cours', mode: 'aucun', demiJournees: ['mercredi_matin'], semaine: 'A' },
    ] })).toBe('N’enseigne pas en 6e ni en 5e · Pas cours le mercredi matin (semaine A)');
  });
});
