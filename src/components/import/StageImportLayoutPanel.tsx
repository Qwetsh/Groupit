// ============================================================
// LECTURE DU FICHIER DE STAGES
// Montre ce que l'import a compris d'un tableau (feuilles, en-têtes, rôle de
// chaque colonne) et permet de corriger une colonne mal reconnue : les
// collèges n'ont pas de modèle commun, la détection peut se tromper.
// ============================================================

import { AlertTriangle, FileSearch } from 'lucide-react';
import {
  STAGE_FIELD_LABELS,
  overrideKey,
  type ColumnAssignment,
  type WorkbookLayout,
  type SheetLayout,
} from '../../services/stageSheetReader';
import './StageImportLayoutPanel.css';

interface StageImportLayoutPanelProps {
  layout: WorkbookLayout;
  /** Appelé quand l'utilisateur change le rôle d'une colonne. */
  onChangeColumn: (sheet: string, columnIndex: number, assignment: ColumnAssignment) => void;
  busy?: boolean;
}

const CHOICES = Object.keys(STAGE_FIELD_LABELS) as ColumnAssignment[];

function headerRowsLabel(rows: number[]): string {
  if (rows.length === 0) return 'sans ligne d’en-tête';
  if (rows.length === 1) return `en-tête ligne ${rows[0]}`;
  return `en-tête lignes ${rows[0]} à ${rows[rows.length - 1]}`;
}

function sheetSummary(sheet: SheetLayout): string {
  const parts = [headerRowsLabel(sheet.headerRows), `${sheet.records} élève${sheet.records > 1 ? 's' : ''}`];
  if (sheet.sectionClasses.length > 0) parts.push(`classes en intertitre : ${sheet.sectionClasses.join(', ')}`);
  else if (sheet.sheetClasse) parts.push(`classe ${sheet.sheetClasse} (nom de la feuille)`);
  return parts.join(' · ');
}

export function StageImportLayoutPanel({ layout, onChangeColumn, busy = false }: StageImportLayoutPanelProps) {
  const used = layout.sheets.filter(s => s.used);
  // Une feuille non lue mais remplie peut contenir les élèves : on l'affiche
  // aussi, pour qu'on puisse y désigner la colonne des noms.
  const shown = layout.sheets.filter(s => s.used || s.columns.length > 0);
  const recognized = used.reduce((n, s) => n + s.columns.filter(c => c.field).length, 0);
  const students = used.reduce((n, s) => n + s.records, 0);
  const hasWarnings = layout.warnings.length > 0;

  const summary =
    used.length === 0
      ? 'aucun élève reconnu'
      : `${students} élève${students > 1 ? 's' : ''} sur ${used.length} feuille${used.length > 1 ? 's' : ''}, ${recognized} colonne${recognized > 1 ? 's' : ''} reconnue${recognized > 1 ? 's' : ''}`;

  return (
    <details className="stage-layout-panel" open={hasWarnings || used.length === 0}>
      <summary>
        <FileSearch size={16} aria-hidden="true" />
        <span>
          Lecture du fichier : {summary}
          {layout.duplicatesMerged > 0 && ` (${layout.duplicatesMerged} doublon${layout.duplicatesMerged > 1 ? 's' : ''} entre feuilles regroupé${layout.duplicatesMerged > 1 ? 's' : ''})`}
        </span>
        <span className="stage-layout-toggle">Vérifier les colonnes</span>
      </summary>

      {hasWarnings && (
        <ul className="stage-layout-warnings">
          {layout.warnings.map(w => (
            <li key={w}>
              <AlertTriangle size={14} aria-hidden="true" />
              {w}
            </li>
          ))}
        </ul>
      )}

      <p className="stage-layout-hint">
        Chaque collège présente son tableau à sa façon. Si une colonne est mal comprise, choisissez son rôle : l’aperçu se met à jour.
      </p>

      {shown.map(sheet => (
        <section key={sheet.name} className="stage-layout-sheet" aria-label={`Feuille ${sheet.name}`}>
          <h5>
            Feuille « {sheet.name} »
            <span className="stage-layout-sheet-meta">
              {sheet.used ? sheetSummary(sheet) : `non lue : ${sheet.skippedReason ?? 'aucun élève'}`}
            </span>
          </h5>
          <div className="stage-layout-table-wrap">
            <table className="stage-layout-table">
              <thead>
                <tr>
                  <th scope="col">Col.</th>
                  <th scope="col">Dans le fichier</th>
                  <th scope="col">Lue comme</th>
                </tr>
              </thead>
              <tbody>
                {sheet.columns.map(col => {
                  const id = `stage-col-${overrideKey(sheet.name, col.index)}`;
                  return (
                    <tr key={col.index} className={col.field ? undefined : 'is-ignored'}>
                      <td className="col-letter">{col.letter}</td>
                      <td className="col-file">
                        <span className="col-header">{col.header || <em>sans titre</em>}</span>
                        <span className="col-samples" title={col.samples.join(' · ')}>
                          {col.samples.join(' · ') || '—'}
                        </span>
                      </td>
                      <td>
                        <label className="visually-hidden" htmlFor={id}>
                          Rôle de la colonne {col.letter}
                        </label>
                        <select
                          id={id}
                          value={col.field ?? 'ignore'}
                          disabled={busy}
                          onChange={e => onChangeColumn(sheet.name, col.index, e.target.value as ColumnAssignment)}
                        >
                          {CHOICES.map(choice => (
                            <option key={choice} value={choice}>
                              {STAGE_FIELD_LABELS[choice]}
                            </option>
                          ))}
                        </select>
                        {col.source === 'contenu' && <span className="col-source">deviné au contenu</span>}
                        {col.source === 'manuel' && <span className="col-source manual">choisi à la main</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ))}

      {layout.sheets
        .filter(s => !s.used && s.columns.length === 0)
        .map(s => (
          <p key={s.name} className="stage-layout-skipped">
            Feuille « {s.name} » ignorée : {s.skippedReason ?? 'vide'}.
          </p>
        ))}
    </details>
  );
}
