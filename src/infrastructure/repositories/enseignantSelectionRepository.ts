// ============================================================
// SÉLECTIONS D'ENSEIGNANTS ENREGISTRÉES
// ============================================================

import { db } from '../database/db';
import type { EnseignantSelection } from '../../domain/models';
import type { FiltreEnseignants } from '../../domain/enseignantFiltre';

export const enseignantSelectionRepository = {
  async getAll(): Promise<EnseignantSelection[]> {
    const all = await db.enseignantSelections.toArray();
    return all.sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
  },

  async getByIds(ids: readonly string[]): Promise<EnseignantSelection[]> {
    const rows = await db.enseignantSelections.bulkGet([...ids]);
    return rows.filter((r): r is EnseignantSelection => !!r);
  },

  async create(nom: string, filtre: FiltreEnseignants): Promise<string> {
    const id = crypto.randomUUID();
    await db.enseignantSelections.add({ id, nom, filtre } as EnseignantSelection);
    return id;
  },

  async update(id: string, changes: Partial<Pick<EnseignantSelection, 'nom' | 'filtre'>>): Promise<void> {
    await db.enseignantSelections.update(id, changes);
  },

  async delete(id: string): Promise<void> {
    await db.enseignantSelections.delete(id);
  },
};
