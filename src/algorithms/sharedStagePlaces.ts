// ============================================================
// LIEUX DE STAGE PARTAGÉS - à partir des affectations enregistrées
// ============================================================
//
// Même règle que l'algorithme d'affectation : stages à moins de 1 km, ou à
// la même adresse s'ils ne sont pas localisés. Utilisé par le tableau des
// résultats et par les exports, pour qu'ils listent les mêmes lieux.

import type { Stage } from '../domain/models';
import { findSharedStagePlaces, toStageGeoInfo, type SharedStagePlace } from './stageSolver';

export function findSharedPlacesFromAffectations(
  stages: Stage[],
  affectations: Array<{ eleveId: string; enseignantId?: string }>
): SharedStagePlace[] {
  const enseignantParEleve = new Map<string, string>();
  for (const a of affectations) {
    if (a.eleveId && a.enseignantId) enseignantParEleve.set(a.eleveId, a.enseignantId);
  }
  const geoInfos = stages.map(s => toStageGeoInfo({
    id: s.id,
    eleveId: s.eleveId,
    adresse: s.adresse || '',
    lat: s.lat,
    lon: s.lon,
    geoStatus: s.geoStatus || 'pending',
    nomEntreprise: s.nomEntreprise,
  }));
  return findSharedStagePlaces(geoInfos, enseignantParEleve);
}
