// Demi-journées de cours d'un enseignant (emploi du temps importé), pour sa fiche.
import { CalendarClock } from 'lucide-react';
import type { EnseignantEdt } from '../../domain/models';
import { JOURS, jourLabel, demiJourneeLabel } from '../../domain/demiJournees';

export function EnseignantEdtSection({ edt }: { edt: EnseignantEdt }) {
  return (
    <section className="info-section">
      <h3>
        <CalendarClock size={16} />
        Demi-journées de cours
      </h3>
      <div className="indispo-view-grid">
        <div className="indispo-view-header">
          <span className="indispo-view-label-col" />
          {JOURS.map(jour => (
            <span key={jour} className="indispo-view-jour">{jourLabel(jour, true)}</span>
          ))}
        </div>
        {(['matin', 'aprem'] as const).map(periode => (
          <div key={periode} className="indispo-view-row">
            <span className="indispo-view-label-col">{periode === 'matin' ? 'AM' : 'AP'}</span>
            {JOURS.map(jour => {
              const id = `${jour}_${periode}`;
              const semaines = [edt.semaineA.includes(id) && 'A', edt.semaineB.includes(id) && 'B'].filter(Boolean) as string[];
              const etat = semaines.length === 2 ? 'cours' : semaines.length === 1 ? 'cours-partiel' : 'libre';
              const libelle = semaines.length === 2
                ? 'cours chaque semaine'
                : semaines.length === 1 ? `cours en semaine ${semaines[0]}` : 'pas cours';
              return (
                <span key={id} className={`indispo-view-cell ${etat}`} title={`${demiJourneeLabel(id)} : ${libelle}`}>
                  {semaines.join('·')}
                </span>
              );
            })}
          </div>
        ))}
      </div>
      <p className="no-data" style={{ marginTop: 8 }}>
        {edt.niveaux.length > 0 ? `Niveaux : ${edt.niveaux.join(', ')}` : 'Aucun niveau relevé'}
        {edt.releveLe ? ` · relevé du ${new Date(edt.releveLe).toLocaleDateString('fr-FR')}` : ''}
      </p>
    </section>
  );
}
