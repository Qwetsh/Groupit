// ============================================================
// ZUSTAND STORE - SÉLECTIONS D'ENSEIGNANTS ENREGISTRÉES
// ============================================================

import { create } from 'zustand';
import type { EnseignantSelection } from '../domain/models';
import type { FiltreEnseignants } from '../domain/enseignantFiltre';
import { enseignantSelectionRepository } from '../infrastructure/repositories/enseignantSelectionRepository';
import { reconcileRows, byIds } from './dbSync';

interface EnseignantSelectionState {
  selections: EnseignantSelection[];
  loaded: boolean;
  loadSelections: () => Promise<void>;
  /** Enregistre sous ce nom ; remplace les critères d'une sélection du même nom. */
  saveSelection: (nom: string, filtre: FiltreEnseignants) => Promise<EnseignantSelection | undefined>;
  updateSelection: (id: string, changes: Partial<Pick<EnseignantSelection, 'nom' | 'filtre'>>) => Promise<void>;
  deleteSelection: (id: string) => Promise<void>;
}

const parNom = (a: EnseignantSelection, b: EnseignantSelection) => a.nom.localeCompare(b.nom, 'fr');

export const useEnseignantSelectionStore = create<EnseignantSelectionState>((set, get) => {
  const syncFromDb = async (ids: readonly string[]) => {
    const fresh = await enseignantSelectionRepository.getByIds(ids);
    set(state => ({ selections: reconcileRows(state.selections, fresh, byIds(ids)).sort(parNom) }));
    return fresh;
  };

  return {
    selections: [],
    loaded: false,

    loadSelections: async () => {
      const selections = await enseignantSelectionRepository.getAll();
      set({ selections, loaded: true });
    },

    saveSelection: async (nom, filtre) => {
      const clean = nom.trim();
      if (!clean) return undefined;
      const existante = get().selections.find(s => s.nom.toLowerCase() === clean.toLowerCase());
      const id = existante
        ? (await enseignantSelectionRepository.update(existante.id, { nom: clean, filtre }), existante.id)
        : await enseignantSelectionRepository.create(clean, filtre);
      const [fresh] = await syncFromDb([id]);
      return fresh;
    },

    updateSelection: async (id, changes) => {
      await enseignantSelectionRepository.update(id, changes);
      await syncFromDb([id]);
    },

    deleteSelection: async (id) => {
      await enseignantSelectionRepository.delete(id);
      await syncFromDb([id]);
    },
  };
});
