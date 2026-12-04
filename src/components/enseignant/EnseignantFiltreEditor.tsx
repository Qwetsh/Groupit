// ============================================================
// SÉLECTEUR D'ENSEIGNANTS PAR CRITÈRES
// Critères combinés (« et ») + sélections enregistrées sous un nom.
// Utilisé dans l'assistant (tuteurs de stage, jurys de l'oral) et sur la
// page Enseignants. Le parent applique le filtre (appliquerFiltre) et
// place ses propres boutons d'action dans la barre de résultat (children).
// ============================================================

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Plus, X, Bookmark, Save, Trash2, Filter, CalendarClock } from 'lucide-react';
import type { Enseignant, Niveau } from '../../domain/models';
import { NIVEAUX } from '../../domain/models/types';
import { libelleMatiere } from '../../domain/models/matieres';
import { DEMI_JOURNEES, JOURS, jourLabel, demiJourneeLabel } from '../../domain/demiJournees';
import {
  appliquerFiltre,
  aUnEmploiDuTemps,
  conditionActive,
  decrireFiltre,
  distanceAuCollegeKm,
  filtreActif,
  LIBELLES_TYPES,
  nouvelleCondition,
  type ConditionEnseignant,
  type FiltreEnseignants,
  type ModeListe,
  type TypeCondition,
} from '../../domain/enseignantFiltre';
import { useEnseignantSelectionStore } from '../../stores/enseignantSelectionStore';
import './EnseignantFiltreEditor.css';

interface Props {
  enseignants: Enseignant[];
  filtre: FiltreEnseignants;
  onChange: (filtre: FiltreEnseignants) => void;
  /** Boutons d'action placés dans la barre de résultat. */
  children?: ReactNode;
  /** Critères proposés en premier (les autres restent accessibles). */
  typesProposes?: TypeCondition[];
}

const TOUS_TYPES: TypeCondition[] = ['niveau', 'pp', 'cours', 'classe', 'matiere', 'dispo', 'distance', 'geocode'];

// Chaque mode est une phrase complète, choisie dans une liste déroulante.
const MODES: Record<'niveau' | 'classe' | 'cours', Record<ModeListe, string>> = {
  niveau: {
    un: 'Enseigne dans au moins un de ces niveaux',
    tous: 'Enseigne dans tous ces niveaux',
    aucun: 'N’enseigne dans aucun de ces niveaux',
  },
  classe: {
    un: 'A cours avec au moins une de ces classes',
    tous: 'A cours avec toutes ces classes',
    aucun: 'N’a cours avec aucune de ces classes',
  },
  cours: {
    un: 'A cours sur au moins une de ces demi-journées',
    tous: 'A cours sur chacune de ces demi-journées',
    aucun: 'N’a cours sur aucune de ces demi-journées',
  },
};

/** Critères effectivement remplis (une condition encore vide ne compte pas). */
function criteresRemplis(f: FiltreEnseignants): FiltreEnseignants {
  return { conditions: f.conditions.filter(conditionActive) };
}

function memesFiltres(a: FiltreEnseignants, b: FiltreEnseignants): boolean {
  return JSON.stringify(criteresRemplis(a)) === JSON.stringify(criteresRemplis(b));
}

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter(v => v !== value) : [...list, value];
}

// ============================================================
// PETITS CONTRÔLES
// ============================================================

function Chips<T extends string>({ options, value, onChange, label }: {
  options: readonly T[];
  value: T[];
  onChange: (v: T[]) => void;
  label: (v: T) => string;
}) {
  return (
    <div className="efe-chips">
      {options.map(o => (
        <button
          key={o}
          type="button"
          className={`efe-chip${value.includes(o) ? ' active' : ''}`}
          aria-pressed={value.includes(o)}
          onClick={() => onChange(toggle(value, o))}
        >
          {label(o)}
        </button>
      ))}
    </div>
  );
}

function Segmented<T extends string>({ options, value, onChange }: {
  options: Array<[T, string]>;
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="efe-segmented" role="group">
      {options.map(([v, l]) => (
        <button
          key={v}
          type="button"
          className={v === value ? 'active' : ''}
          aria-pressed={v === value}
          onClick={() => onChange(v)}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

function GrilleDemiJournees({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="efe-grid" role="group" aria-label="Demi-journées">
      <span />
      {JOURS.map(j => <span key={j} className="efe-grid-head">{jourLabel(j, true)}</span>)}
      {(['matin', 'aprem'] as const).map(periode => (
        <div key={periode} className="efe-grid-row">
          <span className="efe-grid-head">{periode === 'matin' ? 'Matin' : 'Ap.-midi'}</span>
          {DEMI_JOURNEES.filter(d => d.periode === periode).map(d => (
            <button
              key={d.id}
              type="button"
              className={`efe-grid-cell${value.includes(d.id) ? ' active' : ''}`}
              aria-pressed={value.includes(d.id)}
              aria-label={demiJourneeLabel(d.id)}
              title={demiJourneeLabel(d.id)}
              onClick={() => onChange(toggle(value, d.id))}
            >
              {value.includes(d.id) ? '✓' : ''}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

// ============================================================
// UNE CONDITION
// ============================================================

function ConditionRow({ condition, onChange, onRemove, classes, matieres, maxKm, sansEdt }: {
  condition: ConditionEnseignant;
  onChange: (c: ConditionEnseignant) => void;
  onRemove: () => void;
  classes: string[];
  matieres: string[];
  maxKm: number;
  sansEdt: number;
}) {
  const c = condition;
  const modeSelect = (type: 'niveau' | 'classe' | 'cours', mode: ModeListe) => (
    <select
      className="efe-select"
      value={mode}
      onChange={e => onChange({ ...c, mode: e.target.value as ModeListe } as ConditionEnseignant)}
      aria-label="Comment combiner"
    >
      {(['un', 'tous', 'aucun'] as ModeListe[]).map(m => <option key={m} value={m}>{MODES[type][m]}</option>)}
    </select>
  );

  let corps: ReactNode = null;
  let phrase: ReactNode = LIBELLES_TYPES[c.type];
  switch (c.type) {
    case 'niveau':
      phrase = modeSelect('niveau', c.mode);
      corps = <Chips options={NIVEAUX} value={c.niveaux} onChange={niveaux => onChange({ ...c, niveaux })} label={n => n} />;
      break;
    case 'classe':
      phrase = modeSelect('classe', c.mode);
      corps = classes.length > 0
        ? <Chips options={classes} value={c.classes} onChange={v => onChange({ ...c, classes: v })} label={v => v} />
        : <p className="efe-muted">Aucune classe renseignée sur les fiches.</p>;
      break;
    case 'matiere':
      phrase = (
        <>
          Matière{' '}
          <select className="efe-select" value={c.mode} onChange={e => onChange({ ...c, mode: e.target.value as 'un' | 'aucun' })} aria-label="Inclure ou exclure">
            <option value="un">parmi</option>
            <option value="aucun">sauf</option>
          </select>
        </>
      );
      corps = <Chips options={matieres} value={c.matieres} onChange={v => onChange({ ...c, matieres: v })} label={v => v} />;
      break;
    case 'pp':
      phrase = 'Professeur principal';
      corps = (
        <div className="efe-inline">
          <Segmented options={[['oui', 'Est PP'], ['non', 'N’est pas PP']]} value={c.estPP ? 'oui' : 'non'}
            onChange={v => onChange({ ...c, estPP: v === 'oui', niveaux: v === 'oui' ? c.niveaux : [] })} />
          {c.estPP && (
            <>
              <span className="efe-muted">de</span>
              <Chips options={NIVEAUX} value={c.niveaux} onChange={niveaux => onChange({ ...c, niveaux: niveaux as Niveau[] })} label={n => n} />
              {c.niveaux.length === 0 && <span className="efe-muted">(tous niveaux)</span>}
            </>
          )}
        </div>
      );
      break;
    case 'cours':
      phrase = modeSelect('cours', c.mode);
      corps = (
        <>
          <div className="efe-inline">
            <GrilleDemiJournees value={c.demiJournees} onChange={demiJournees => onChange({ ...c, demiJournees })} />
            <div className="efe-stack">
              <span className="efe-muted">Semaine</span>
              <Segmented options={[['AB', 'A ou B'], ['A', 'A'], ['B', 'B']]} value={c.semaine} onChange={semaine => onChange({ ...c, semaine })} />
            </div>
          </div>
          {sansEdt > 0 && (
            <p className="efe-note">
              <CalendarClock size={13} /> {sansEdt} enseignant{sansEdt > 1 ? 's' : ''} sans emploi du temps importé {sansEdt > 1 ? 'sont écartés' : 'est écarté'} par ce critère.
            </p>
          )}
        </>
      );
      break;
    case 'dispo':
      phrase = 'Sans indisponibilité déclarée le';
      corps = <GrilleDemiJournees value={c.demiJournees} onChange={demiJournees => onChange({ ...c, demiJournees })} />;
      break;
    case 'distance':
      phrase = 'Domicile à moins de';
      corps = (
        <div className="efe-inline">
          <input type="range" min={1} max={Math.max(maxKm, 1)} value={Math.min(c.maxKm, Math.max(maxKm, 1))}
            onChange={e => onChange({ ...c, maxKm: Number(e.target.value) })} aria-label="Distance maximale en kilomètres" />
          <strong>{c.maxKm} km</strong> <span className="efe-muted">du collège</span>
        </div>
      );
      break;
    case 'geocode':
      phrase = 'Adresse';
      corps = <Segmented options={[['oui', 'localisée'], ['non', 'non localisée']]} value={c.geocode ? 'oui' : 'non'} onChange={v => onChange({ ...c, geocode: v === 'oui' })} />;
      break;
  }

  return (
    <li className={`efe-condition${conditionActive(c) ? '' : ' incomplete'}`}>
      <div className="efe-condition-head">
        <span className="efe-phrase">{phrase}</span>
        <button type="button" className="efe-icon-btn" onClick={onRemove} aria-label={`Retirer le critère « ${LIBELLES_TYPES[c.type]} »`}>
          <X size={14} />
        </button>
      </div>
      {corps}
    </li>
  );
}

// ============================================================
// SÉLECTEUR
// ============================================================

export function EnseignantFiltreEditor({ enseignants, filtre, onChange, children, typesProposes = TOUS_TYPES }: Props) {
  const selections = useEnseignantSelectionStore(s => s.selections);
  const loaded = useEnseignantSelectionStore(s => s.loaded);
  const loadSelections = useEnseignantSelectionStore(s => s.loadSelections);
  const saveSelection = useEnseignantSelectionStore(s => s.saveSelection);
  const deleteSelection = useEnseignantSelectionStore(s => s.deleteSelection);

  const [nomSauvegarde, setNomSauvegarde] = useState<string | null>(null);
  const [aSupprimer, setASupprimer] = useState<string | null>(null);

  useEffect(() => {
    if (!loaded) void loadSelections();
  }, [loaded, loadSelections]);

  const classes = useMemo(() => {
    const set = new Set<string>();
    for (const e of enseignants) {
      for (const c of [...(e.classesEnCharge ?? []), ...(e.edt?.classes ?? []), ...(e.classePP ? [e.classePP] : [])]) {
        if (c.trim()) set.add(c.trim().toUpperCase());
      }
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'fr', { numeric: true }));
  }, [enseignants]);

  const matieres = useMemo(() => {
    const set = new Set<string>();
    for (const e of enseignants) {
      for (const m of [e.matierePrincipale, ...(e.matiereSecondaire ?? [])]) {
        const l = libelleMatiere(m);
        if (l) set.add(l);
      }
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'fr'));
  }, [enseignants]);

  const maxKm = useMemo(() => {
    let max = 0;
    for (const e of enseignants) max = Math.max(max, distanceAuCollegeKm(e) ?? 0);
    return Math.ceil(max) || 50;
  }, [enseignants]);

  const sansEdt = useMemo(() => enseignants.filter(e => !aUnEmploiDuTemps(e)).length, [enseignants]);
  const resultats = useMemo(() => appliquerFiltre(enseignants, filtre).length, [enseignants, filtre]);
  const actif = filtreActif(filtre);
  const selectionCourante = selections.find(s => memesFiltres(s.filtre, filtre));

  const setCondition = (i: number, c: ConditionEnseignant) =>
    onChange({ conditions: filtre.conditions.map((x, j) => (j === i ? c : x)) });
  const removeCondition = (i: number) => onChange({ conditions: filtre.conditions.filter((_, j) => j !== i) });
  const addCondition = (type: TypeCondition) => onChange({ conditions: [...filtre.conditions, nouvelleCondition(type)] });

  const enregistrer = async () => {
    if (!nomSauvegarde?.trim()) return;
    await saveSelection(nomSauvegarde, criteresRemplis(filtre));
    setNomSauvegarde(null);
  };

  const autresTypes = TOUS_TYPES.filter(t => !typesProposes.includes(t));

  return (
    <div className="efe">
      {(selections.length > 0 || actif) && (
        <div className="efe-saved">
          <span className="efe-saved-label"><Bookmark size={13} /> Sélections</span>
          {selections.map(s => (
            aSupprimer === s.id ? (
              <span key={s.id} className="efe-saved-confirm">
                Supprimer « {s.nom} » ?
                <button type="button" onClick={() => { void deleteSelection(s.id); setASupprimer(null); }}>Oui</button>
                <button type="button" onClick={() => setASupprimer(null)}>Non</button>
              </span>
            ) : (
              <span key={s.id} className={`efe-saved-chip${selectionCourante?.id === s.id ? ' active' : ''}`}>
                <button type="button" onClick={() => onChange(s.filtre)} title={decrireFiltre(s.filtre)}>{s.nom}</button>
                <button type="button" className="efe-saved-del" onClick={() => setASupprimer(s.id)} aria-label={`Supprimer la sélection « ${s.nom} »`}>
                  <Trash2 size={12} />
                </button>
              </span>
            )
          ))}
          {actif && !selectionCourante && nomSauvegarde === null && (
            <button type="button" className="efe-link" onClick={() => setNomSauvegarde('')}>
              <Save size={13} /> Enregistrer ces critères
            </button>
          )}
          {nomSauvegarde !== null && (
            <form className="efe-save-form" onSubmit={e => { e.preventDefault(); void enregistrer(); }}>
              <input
                autoFocus
                value={nomSauvegarde}
                onChange={e => setNomSauvegarde(e.target.value)}
                placeholder="Nom de la sélection (ex. Tuteurs de stage)"
                aria-label="Nom de la sélection"
                list="efe-noms-selections"
              />
              <datalist id="efe-noms-selections">
                {selections.map(s => <option key={s.id} value={s.nom} />)}
              </datalist>
              <button type="submit" disabled={!nomSauvegarde.trim()}>Enregistrer</button>
              <button type="button" onClick={() => setNomSauvegarde(null)}>Annuler</button>
            </form>
          )}
        </div>
      )}

      {filtre.conditions.length > 0 && (
        <ul className="efe-conditions">
          {filtre.conditions.map((c, i) => (
            <ConditionRow
              key={i}
              condition={c}
              onChange={nc => setCondition(i, nc)}
              onRemove={() => removeCondition(i)}
              classes={classes}
              matieres={matieres}
              maxKm={maxKm}
              sansEdt={sansEdt}
            />
          ))}
        </ul>
      )}

      <div className="efe-add">
        <span className="efe-add-label"><Filter size={13} /> {filtre.conditions.length > 0 ? 'Et aussi' : 'Filtrer par'}</span>
        {typesProposes.map(t => (
          <button key={t} type="button" className="efe-add-btn" onClick={() => addCondition(t)}>
            <Plus size={12} /> {LIBELLES_TYPES[t]}
          </button>
        ))}
        {autresTypes.length > 0 && (
          <select className="efe-select" value="" onChange={e => e.target.value && addCondition(e.target.value as TypeCondition)} aria-label="Autre critère">
            <option value="">Autre critère…</option>
            {autresTypes.map(t => <option key={t} value={t}>{LIBELLES_TYPES[t]}</option>)}
          </select>
        )}
      </div>

      <div className="efe-result">
        <div className="efe-result-text">
          <strong>{resultats}</strong> enseignant{resultats > 1 ? 's' : ''} sur {enseignants.length}
          {actif && <span className="efe-muted"> — {decrireFiltre(filtre)}</span>}
        </div>
        <div className="efe-result-actions">
          {actif && (
            <button type="button" className="efe-link" onClick={() => onChange({ conditions: [] })}>Effacer les critères</button>
          )}
          {children}
        </div>
      </div>
    </div>
  );
}
