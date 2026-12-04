// ============================================================
// ÉLÈVES NON TROUVÉS : LES AJOUTER COMME NOUVEAUX ÉLÈVES
// Un par un (case « Ajouter » sur chaque ligne) ou tous d'un coup.
// La fiche (nom, prénom, classe) se corrige avant l'import.
// ============================================================

import { UserPlus } from 'lucide-react';
import { draftProblems } from '../../services/stageImportService';
import type { NewStudentsState } from './useNewStudentsFromImport';
import './UnmatchedStudentsPanel.css';

interface UnmatchedStudentsPanelProps {
  state: NewStudentsState;
  /** Classes déjà connues, proposées à la saisie. */
  classes: string[];
  busy?: boolean;
}

export function UnmatchedStudentsPanel({ state, classes, busy = false }: UnmatchedStudentsPanelProps) {
  const { rows, draftAt, update, setAll, readyCount, blockedCount } = state;
  if (rows.length === 0) return null;
  const allChecked = rows.every((_, i) => draftAt(i).create);
  const listId = 'unmatched-classes-list';

  return (
    <section className="unmatched-panel" aria-labelledby="unmatched-panel-title">
      <header className="unmatched-panel-header">
        <h4 id="unmatched-panel-title">Élèves non trouvés ({rows.length})</h4>
        <div className="unmatched-panel-actions">
          <button
            type="button"
            className="unmatched-btn primary"
            onClick={() => setAll(true)}
            disabled={busy || allChecked}
          >
            <UserPlus size={14} aria-hidden="true" />
            Tout ajouter comme nouveaux élèves
          </button>
          <button
            type="button"
            className="unmatched-btn"
            onClick={() => setAll(false)}
            disabled={busy || rows.every((_, i) => !draftAt(i).create)}
          >
            Tout décocher
          </button>
        </div>
      </header>

      <p className="unmatched-hint">
        Ces élèves ne sont pas dans votre liste. Cochez ceux à ajouter : ils seront créés avec leur stage au moment de l’import. Vérifiez le nom, le prénom et la classe avant.
      </p>

      <datalist id={listId}>
        {classes.map(c => (
          <option key={c} value={c} />
        ))}
      </datalist>

      <ul className="unmatched-rows">
        {rows.map((row, i) => {
          const draft = draftAt(i);
          const problems = draft.create ? draftProblems(draft) : [];
          const base = `unmatched-${i}`;
          const origin = [
            row.sourceLine ? `ligne ${row.sourceLine}` : '',
            row.entreprise ?? '',
          ].filter(Boolean).join(' · ');
          return (
            <li key={i} className={draft.create ? 'is-selected' : undefined}>
              <label className="unmatched-check">
                <input
                  type="checkbox"
                  checked={draft.create}
                  disabled={busy}
                  onChange={e => update(i, { create: e.target.checked })}
                />
                <span>Ajouter</span>
              </label>

              <div className="unmatched-fields">
                <div className="unmatched-field">
                  <label htmlFor={`${base}-nom`}>Nom</label>
                  <input
                    id={`${base}-nom`}
                    value={draft.nom}
                    disabled={busy}
                    aria-invalid={problems.includes('nom') || undefined}
                    onChange={e => update(i, { nom: e.target.value })}
                  />
                </div>
                <div className="unmatched-field">
                  <label htmlFor={`${base}-prenom`}>Prénom</label>
                  <input
                    id={`${base}-prenom`}
                    value={draft.prenom}
                    disabled={busy}
                    onChange={e => update(i, { prenom: e.target.value })}
                  />
                </div>
                <div className="unmatched-field classe">
                  <label htmlFor={`${base}-classe`}>Classe</label>
                  <input
                    id={`${base}-classe`}
                    value={draft.classe}
                    list={listId}
                    disabled={busy}
                    aria-invalid={problems.includes('classe') || undefined}
                    onChange={e => update(i, { classe: e.target.value })}
                  />
                </div>
              </div>

              <div className="unmatched-info">
                {origin && <span>Fichier : {origin}</span>}
                {row.suggestions && row.suggestions.length > 0 && (
                  <span className="unmatched-suggest">Déjà dans la liste ? Peut-être : {row.suggestions.join(', ')}</span>
                )}
                {problems.length > 0 && (
                  <span className="unmatched-problem" role="alert">
                    Indiquez {problems.map(p => (p === 'nom' ? 'le nom' : 'la classe')).join(' et ')} pour créer cet élève.
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {(readyCount > 0 || blockedCount > 0) && (
        <p className="unmatched-summary" aria-live="polite">
          {readyCount === 1 && '1 nouvel élève sera créé à l’import.'}
          {readyCount > 1 && `${readyCount} nouveaux élèves seront créés à l’import.`}
          {blockedCount === 1 && ' 1 fiche incomplète ne sera pas créée.'}
          {blockedCount > 1 && ` ${blockedCount} fiches incomplètes ne seront pas créées.`}
        </p>
      )}
    </section>
  );
}
