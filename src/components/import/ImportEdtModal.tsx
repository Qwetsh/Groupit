// ============================================================
// IMPORT DES EMPLOIS DU TEMPS DES ENSEIGNANTS
// Lit le relevé (.json) dans le navigateur, retrouve chaque enseignant,
// fait départager les cas douteux, puis enregistre sur chaque fiche les
// demi-journées de cours, les niveaux et les classes.
// ============================================================

import { useMemo, useRef, useState } from 'react';
import { X, Upload, CalendarClock, Check, AlertTriangle } from 'lucide-react';
import { useEnseignantStore } from '../../stores/enseignantStore';
import { useUIStore } from '../../stores/uiStore';
import { useDialog } from '../../hooks/useDialog';
import {
  lireReleve,
  rapprocherEnseignants,
  changementsPourEnseignant,
  type EdtProf,
} from '../../services/edtImportService';
import type { Enseignant } from '../../domain/models';
import './ImportEdtModal.css';

interface Props {
  onClose: () => void;
}

interface Ligne {
  prof: EdtProf;
  /** Enseignant de Groupit retenu ('' = ne pas importer). */
  enseignantId: string;
  statut: 'retrouve' | 'douteux' | 'introuvable';
  candidats: Enseignant[];
}

function nomComplet(e: Enseignant): string {
  return `${e.nom} ${e.prenom ?? ''}`.trim();
}

function resumeEdt(prof: EdtProf): string {
  const nbDemi = new Set([...prof.edt.semaineA, ...prof.edt.semaineB]).size;
  const niveaux = prof.edt.niveaux.length > 0 ? prof.edt.niveaux.join(', ') : 'aucun niveau';
  return `${nbDemi} demi-journée${nbDemi > 1 ? 's' : ''} · ${niveaux}`;
}

export function ImportEdtModal({ onClose }: Props) {
  const enseignants = useEnseignantStore(s => s.enseignants);
  const updateEnseignant = useEnseignantStore(s => s.updateEnseignant);
  const addNotification = useUIStore(s => s.addNotification);

  const [lignes, setLignes] = useState<Ligne[] | null>(null);
  const [releveLe, setReleveLe] = useState<string | undefined>();
  const [absents, setAbsents] = useState<Enseignant[]>([]);
  const [sansCours, setSansCours] = useState(0);
  const [erreur, setErreur] = useState<string | null>(null);
  const [completerClasses, setCompleterClasses] = useState(true);
  const [enregistrement, setEnregistrement] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const dialogRef = useDialog<HTMLDivElement>(true, onClose, { fermerAvecEchap: !enregistrement });

  const lireFichier = async (file: File) => {
    setErreur(null);
    try {
      const { releveLe: date, profs } = lireReleve(await file.text());
      const avecCours = profs.filter(p => !p.vide);
      const preview = rapprocherEnseignants(avecCours, enseignants, date);
      const tous = [...enseignants].sort((a, b) => nomComplet(a).localeCompare(nomComplet(b), 'fr'));
      setLignes([
        ...preview.matched.map(m => ({ prof: m.prof, enseignantId: m.enseignant.id, statut: 'retrouve' as const, candidats: tous })),
        ...preview.ambiguous.map(a => ({ prof: a.prof, enseignantId: '', statut: 'douteux' as const, candidats: a.candidates })),
        ...preview.unmatched.map(p => ({ prof: p, enseignantId: '', statut: 'introuvable' as const, candidats: tous })),
      ]);
      setReleveLe(date);
      setAbsents(preview.absents);
      setSansCours(profs.length - avecCours.length);
    } catch (e) {
      setLignes(null);
      setErreur(e instanceof Error ? e.message : 'Fichier illisible.');
    }
  };

  const choisir = (index: number, enseignantId: string) =>
    setLignes(prev => prev && prev.map((l, i) => (i === index ? { ...l, enseignantId } : l)));

  const retenues = useMemo(() => (lignes ?? []).filter(l => l.enseignantId), [lignes]);
  const doublons = useMemo(() => {
    const vus = new Map<string, number>();
    for (const l of retenues) vus.set(l.enseignantId, (vus.get(l.enseignantId) ?? 0) + 1);
    return new Set([...vus].filter(([, n]) => n > 1).map(([id]) => id));
  }, [retenues]);

  const enregistrer = async () => {
    if (!lignes || doublons.size > 0) return;
    setEnregistrement(true);
    try {
      for (const l of retenues) {
        const enseignant = enseignants.find(e => e.id === l.enseignantId);
        if (enseignant) await updateEnseignant(enseignant.id, changementsPourEnseignant(enseignant, l.prof, completerClasses));
      }
      addNotification({
        type: 'success',
        message: `Emploi du temps enregistré pour ${retenues.length} enseignant${retenues.length > 1 ? 's' : ''}.`,
      });
      onClose();
    } catch (e) {
      setErreur(`Enregistrement interrompu : ${e instanceof Error ? e.message : String(e)}`);
      setEnregistrement(false);
    }
  };

  const compte = (statut: Ligne['statut']) => (lignes ?? []).filter(l => l.statut === statut).length;
  const dateReleve = releveLe ? new Date(releveLe).toLocaleDateString('fr-FR') : null;

  return (
    <div className="edt-import-overlay" onClick={() => !enregistrement && onClose()}>
      <div
        ref={dialogRef}
        className="edt-import"
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="edt-import-title"
      >
        <div className="edt-import-header">
          <h2 id="edt-import-title"><CalendarClock size={20} /> Importer les emplois du temps</h2>
          <button className="edt-close" onClick={onClose} aria-label="Fermer" disabled={enregistrement}>
            <X size={20} />
          </button>
        </div>

        <div className="edt-import-body">
          <p className="edt-hint">
            Choisissez le relevé des emplois du temps (fichier <code>.json</code>). Pour chaque enseignant,
            Groupit retient les demi-journées où il a cours (semaines A et B), ses niveaux et ses classes ;
            ces informations servent ensuite à choisir les tuteurs de stage et les jurys.
            Le fichier est lu sur cet ordinateur : rien n’est envoyé.
          </p>

          <div className="edt-file">
            <input
              ref={inputRef}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={e => { const f = e.target.files?.[0]; if (f) void lireFichier(f); e.target.value = ''; }}
            />
            <button className="edt-btn" onClick={() => inputRef.current?.click()} disabled={enregistrement}>
              <Upload size={16} /> {lignes ? 'Choisir un autre fichier' : 'Choisir le fichier'}
            </button>
            {dateReleve && <span className="edt-muted">Relevé du {dateReleve}</span>}
          </div>

          {erreur && <p className="edt-error" role="alert"><AlertTriangle size={14} /> {erreur}</p>}

          {lignes && (
            <>
              <ul className="edt-stats">
                <li><strong>{compte('retrouve')}</strong> retrouvé{compte('retrouve') > 1 ? 's' : ''}</li>
                {compte('douteux') > 0 && <li className="warn"><strong>{compte('douteux')}</strong> à départager</li>}
                {compte('introuvable') > 0 && <li className="warn"><strong>{compte('introuvable')}</strong> introuvable{compte('introuvable') > 1 ? 's' : ''}</li>}
                {sansCours > 0 && <li><strong>{sansCours}</strong> sans cours (ignoré{sansCours > 1 ? 's' : ''})</li>}
              </ul>

              <div className="edt-table-wrap">
                <table className="edt-table">
                  <thead>
                    <tr>
                      <th scope="col">Dans le relevé</th>
                      <th scope="col">Cours</th>
                      <th scope="col">Fiche Groupit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lignes.map((l, i) => (
                      <tr key={`${l.prof.nomReleve}-${i}`} className={l.statut}>
                        <td>{l.prof.nomReleve}</td>
                        <td className="edt-muted">{resumeEdt(l.prof)}</td>
                        <td>
                          <select
                            value={l.enseignantId}
                            onChange={e => choisir(i, e.target.value)}
                            aria-label={`Fiche pour ${l.prof.nomReleve}`}
                            className={doublons.has(l.enseignantId) ? 'doublon' : ''}
                          >
                            <option value="">
                              {l.statut === 'douteux' ? 'À départager…' : 'Ne pas importer'}
                            </option>
                            {l.candidats.map(c => <option key={c.id} value={c.id}>{nomComplet(c)}</option>)}
                          </select>
                          {l.statut === 'retrouve' && l.enseignantId && <Check size={14} className="edt-ok" aria-label="Retrouvé" />}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {doublons.size > 0 && (
                <p className="edt-error" role="alert">
                  <AlertTriangle size={14} /> Une même fiche est choisie pour plusieurs lignes : corrigez avant d’enregistrer.
                </p>
              )}
              {absents.length > 0 && (
                <details className="edt-absents">
                  <summary>{absents.length} enseignant{absents.length > 1 ? 's' : ''} de Groupit absent{absents.length > 1 ? 's' : ''} du relevé</summary>
                  <p>{absents.map(nomComplet).join(', ')}</p>
                </details>
              )}

              <label className="edt-check">
                <input type="checkbox" checked={completerClasses} onChange={e => setCompleterClasses(e.target.checked)} />
                Compléter les classes en charge avec celles de l’emploi du temps (rien n’est retiré)
              </label>
            </>
          )}
        </div>

        <div className="edt-import-footer">
          <button className="edt-btn" onClick={onClose} disabled={enregistrement}>Annuler</button>
          <button
            className="edt-btn primary"
            onClick={() => void enregistrer()}
            disabled={!lignes || retenues.length === 0 || doublons.size > 0 || enregistrement}
          >
            {enregistrement ? 'Enregistrement…' : `Enregistrer pour ${retenues.length} enseignant${retenues.length > 1 ? 's' : ''}`}
          </button>
        </div>
      </div>
    </div>
  );
}
