// Sélections d'enseignants enregistrées : la vue suit la base. Données fictives.
import { describe, it, expect, beforeEach } from 'vitest';
import { db, exportAllData, importAllData } from '../infrastructure/database/db';
import { useEnseignantSelectionStore } from './enseignantSelectionStore';
import { resetDatabase } from '../test/fixtures';

const store = () => useEnseignantSelectionStore.getState();
const PP3 = { conditions: [{ type: 'pp' as const, estPP: true, niveaux: ['3e' as const] }] };

beforeEach(async () => {
  await resetDatabase();
  useEnseignantSelectionStore.setState({ selections: [], loaded: false });
});

describe('enseignantSelectionStore', () => {
  it('enregistre, remplace par nom, renomme et supprime', async () => {
    const created = await store().saveSelection(' Tuteurs ', { conditions: [] });
    expect(created).toMatchObject({ nom: 'Tuteurs', filtre: { conditions: [] } });
    expect(created?.createdAt).toBeInstanceOf(Date);

    await store().saveSelection('tuteurs', PP3);
    expect(store().selections).toHaveLength(1);
    expect(store().selections[0].filtre).toEqual(PP3);

    await store().saveSelection('Jurys', { conditions: [] });
    expect(store().selections.map(s => s.nom)).toEqual(['Jurys', 'tuteurs']);

    await store().updateSelection(created!.id, { nom: 'Accompagnateurs' });
    await store().deleteSelection(store().selections.find(s => s.nom === 'Jurys')!.id);
    expect(store().selections.map(s => s.nom)).toEqual(['Accompagnateurs']);
    expect(await db.enseignantSelections.count()).toBe(1);
  });

  it('fait partie de la sauvegarde complète', async () => {
    await store().saveSelection('PP de 3e', PP3);
    const sauvegarde = await exportAllData();
    expect(sauvegarde.enseignantSelections).toHaveLength(1);
    await resetDatabase();
    await importAllData(sauvegarde);
    await store().loadSelections();
    expect(store().selections[0]).toMatchObject({ nom: 'PP de 3e', filtre: PP3 });
  });
});
