// Heures libérées la semaine du stage. Données fictives.
import { describe, it, expect } from 'vitest';
import { capacitesSelonHeures, heuresLibereesSemaineStage, lundiSuivant, semaineAouB } from './heuresLiberees';
import type { EnseignantEdt } from './models';

const edt = (A: number, B: number, semaineADu?: string): EnseignantEdt => ({
  semaineA: [], semaineB: [], niveaux: ['3e'], classes: [], heures3e: { A, B }, semaineADu,
});

describe('semaine A ou B', () => {
  it('alterne chaque semaine à partir de la semaine A du relevé', () => {
    expect(semaineAouB('2026-11-23', '2026-11-23')).toBe('A');
    expect(semaineAouB('2026-11-23', '2026-11-30')).toBe('B');
    expect(semaineAouB('2026-11-23', '2026-12-07')).toBe('A');
    expect(semaineAouB('2026-11-23', '2026-12-10')).toBe('A'); // un jeudi
    expect(semaineAouB('2026-11-23', '2026-11-16')).toBe('B'); // avant le relevé
  });

  it('indéfini sans date', () => {
    expect(semaineAouB(undefined, '2026-12-07')).toBeUndefined();
    expect(semaineAouB('2026-11-23', '')).toBeUndefined();
  });
});

describe('heures libérées', () => {
  it('prend la semaine du stage, ou la moyenne si elle est inconnue', () => {
    expect(heuresLibereesSemaineStage(edt(7, 10, '2026-11-23'), '2026-12-07')).toBe(7);
    expect(heuresLibereesSemaineStage(edt(7, 10, '2026-11-23'), '2026-12-14')).toBe(10);
    expect(heuresLibereesSemaineStage(edt(7, 10), '2026-12-07')).toBe(8.5);
  });

  it('indéfini si le relevé importé n’a pas les heures', () => {
    expect(heuresLibereesSemaineStage(undefined, '2026-12-07')).toBeUndefined();
    expect(heuresLibereesSemaineStage({ semaineA: [], semaineB: [], niveaux: [], classes: [] }, '2026-12-07')).toBeUndefined();
  });
});

describe('capacités selon les heures', () => {
  it('proportionnelles aux heures, arrondies au-dessus ; 0 h, 0 élève', () => {
    const caps = capacitesSelonHeures(30, new Map([['a', 10], ['b', 5], ['c', 0]]));
    expect(caps.get('a')).toBe(20);
    expect(caps.get('b')).toBe(10);
    expect(caps.get('c')).toBe(0);
  });

  it('couvrent toujours tous les élèves', () => {
    const heures = new Map([['a', 13.8], ['b', 6.9], ['c', 2], ['d', 9.9]]);
    const caps = capacitesSelonHeures(141, heures);
    expect([...caps.values()].reduce((s, c) => s + c, 0)).toBeGreaterThanOrEqual(141);
  });
});

describe('lundi suivant', () => {
  it('le lundi qui suit, ou le jour même si c’est un lundi', () => {
    expect(lundiSuivant(new Date(2026, 11, 5))).toBe('2026-12-07'); // samedi
    expect(lundiSuivant(new Date(2026, 11, 7))).toBe('2026-12-07'); // lundi
    expect(lundiSuivant(new Date(2026, 11, 8))).toBe('2026-12-14'); // mardi
  });
});
