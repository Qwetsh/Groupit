// ============================================================
// ÉLÈVES NON TROUVÉS À L'IMPORT DES STAGES → NOUVEAUX ÉLÈVES
// État partagé par l'onglet Stages et le mode guidé : pour chaque ligne non
// rattachée, une fiche modifiable (nom, prénom, classe) et une case
// « ajouter ». Rien n'est écrit avant l'import : les élèves cochés sont
// créés au moment où l'utilisateur confirme, avec leur stage.
// ============================================================

import { useCallback, useMemo, useState } from 'react';
import type { Eleve } from '../../domain/models';
import {
  draftEleveFromRow,
  draftProblems,
  eleveFromDraft,
  matchRowToCreatedEleve,
  type MatchedStageRow,
  type NewEleveDraft,
  type UnmatchedStageRow,
} from '../../services/stageImportService';

export interface NewStudentDraft extends NewEleveDraft {
  create: boolean;
}

type AddEleves = (eleves: Omit<Eleve, 'id' | 'createdAt' | 'updatedAt'>[]) => Promise<Eleve[]>;

interface DraftsState {
  /** Liste pour laquelle les fiches ont été saisies : une nouvelle lecture du fichier les remet à zéro. */
  source: readonly UnmatchedStageRow[];
  drafts: Record<number, NewStudentDraft>;
}

const EMPTY: readonly UnmatchedStageRow[] = [];

export function useNewStudentsFromImport(unmatched: readonly UnmatchedStageRow[] | undefined) {
  const rows = unmatched ?? EMPTY;
  const [state, setState] = useState<DraftsState>({ source: rows, drafts: {} });
  const drafts = useMemo(() => (state.source === rows ? state.drafts : {}), [state, rows]);

  const draftAt = useCallback(
    (index: number): NewStudentDraft => drafts[index] ?? { ...draftEleveFromRow(rows[index]), create: false },
    [drafts, rows]
  );

  const update = useCallback(
    (index: number, patch: Partial<NewStudentDraft>) => {
      setState(prev => {
        const base = prev.source === rows ? prev.drafts : {};
        const current = base[index] ?? { ...draftEleveFromRow(rows[index]), create: false };
        return { source: rows, drafts: { ...base, [index]: { ...current, ...patch } } };
      });
    },
    [rows]
  );

  const setAll = useCallback(
    (create: boolean) => {
      setState(prev => {
        const base = prev.source === rows ? prev.drafts : {};
        const next: Record<number, NewStudentDraft> = {};
        rows.forEach((row, i) => {
          next[i] = { ...(base[i] ?? draftEleveFromRow(row)), create };
        });
        return { source: rows, drafts: next };
      });
    },
    [rows]
  );

  const { ready, blocked } = useMemo(() => {
    const readyIdx: number[] = [];
    const blockedIdx: number[] = [];
    rows.forEach((_, i) => {
      const draft = draftAt(i);
      if (!draft.create) return;
      (draftProblems(draft).length === 0 ? readyIdx : blockedIdx).push(i);
    });
    return { ready: readyIdx, blocked: blockedIdx };
  }, [rows, draftAt]);

  /** Crée les élèves cochés (fiches complètes) et rattache leurs lignes. */
  const createSelected = useCallback(
    async (addEleves: AddEleves): Promise<MatchedStageRow[]> => {
      if (ready.length === 0) return [];
      const created = await addEleves(ready.map(i => eleveFromDraft(draftAt(i))));
      return ready.map((rowIndex, k) => matchRowToCreatedEleve(rows[rowIndex], created[k]));
    },
    [ready, draftAt, rows]
  );

  return {
    rows,
    draftAt,
    update,
    setAll,
    readyCount: ready.length,
    blockedCount: blocked.length,
    createSelected,
  };
}

export type NewStudentsState = ReturnType<typeof useNewStudentsFromImport>;
