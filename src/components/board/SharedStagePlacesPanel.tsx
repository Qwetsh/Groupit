// ============================================================
// LIEUX DE STAGE PARTAGÉS ENTRE PLUSIEURS ENSEIGNANTS
// ============================================================
//
// Élèves en stage au même endroit (moins de 1 km, ou même adresse) mais
// suivis par des enseignants différents. Calculé à partir des affectations
// en cours : la liste suit les déplacements faits à la main.

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, MapPin } from 'lucide-react';
import { findSharedStagePlaces, toStageGeoInfo } from '../../algorithms';
import type { Affectation, Eleve, Enseignant, Stage } from '../../domain/models';

interface SharedStagePlacesPanelProps {
  stages: Stage[];
  affectations: Affectation[];
  elevesById: Map<string | undefined, Eleve>;
  enseignantsById: Map<string | undefined, Enseignant>;
}

export function SharedStagePlacesPanel({ stages, affectations, elevesById, enseignantsById }: SharedStagePlacesPanelProps) {
  const [ouvert, setOuvert] = useState(true);

  const places = useMemo(() => {
    const enseignantParEleve = new Map<string, string>();
    for (const a of affectations) {
      if (a.eleveId && a.enseignantId) enseignantParEleve.set(a.eleveId, a.enseignantId);
    }
    const stageById = new Map(stages.map(s => [s.id, s]));
    const geoInfos = stages.map(s => toStageGeoInfo({
      id: s.id,
      eleveId: s.eleveId,
      adresse: s.adresse || '',
      lat: s.lat,
      lon: s.lon,
      geoStatus: s.geoStatus || 'pending',
      nomEntreprise: s.nomEntreprise,
    }));
    return findSharedStagePlaces(geoInfos, enseignantParEleve).map(place => ({
      place,
      stage: stageById.get(place.stages.find(s => s.nomEntreprise)?.stageId ?? place.stages[0].stageId),
    }));
  }, [stages, affectations]);

  if (places.length === 0) return null;

  const nomEleve = (eleveId: string) => {
    const e = elevesById.get(eleveId);
    return e ? `${e.prenom} ${e.nom}` : 'Élève inconnu';
  };
  const nomEnseignant = (id: string) => {
    const e = enseignantsById.get(id);
    return e ? `${e.prenom} ${e.nom}` : 'Enseignant inconnu';
  };

  return (
    <section className="board-lieux-partages" aria-label="Lieux de stage suivis par plusieurs enseignants">
      <button
        type="button"
        className="board-lieux-partages-tete"
        onClick={() => setOuvert(v => !v)}
        aria-expanded={ouvert}
      >
        {ouvert ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
        <MapPin size={16} aria-hidden="true" />
        <strong>
          {places.length === 1
            ? '1 lieu de stage est suivi par plusieurs enseignants'
            : `${places.length} lieux de stage sont suivis par plusieurs enseignants`}
        </strong>
        <span className="board-lieux-partages-aide">Même endroit, enseignants différents</span>
      </button>

      {ouvert && (
        <ul className="board-lieux-partages-liste">
          {places.map(({ place, stage }) => (
            <li key={place.stages[0].stageId}>
              <div className="board-lieu-nom">
                {stage?.nomEntreprise || stage?.adresse || 'Adresse inconnue'}
                {stage?.nomEntreprise && stage.adresse && <span className="board-lieu-adresse"> · {stage.adresse}</span>}
                <span className="board-lieu-compte"> · {place.stages.length} élèves</span>
              </div>
              <ul className="board-lieu-parts">
                {place.parEnseignant.map(part => (
                  <li key={part.enseignantId}>
                    <span className="board-lieu-enseignant">{nomEnseignant(part.enseignantId)}</span>
                    {' : '}
                    {part.stages.map(s => nomEleve(s.eleveId)).join(', ')}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
