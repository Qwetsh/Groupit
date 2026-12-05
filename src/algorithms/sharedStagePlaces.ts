// ============================================================
// LIEUX DE STAGE PARTAGÉS - à partir des affectations enregistrées
// ============================================================
//
// Un lieu = une même entreprise ou une même adresse (pas seulement des stages
// proches : des magasins voisins sont des lieux différents). Utilisé par le
// tableau des résultats et par les exports, pour qu'ils listent les mêmes lieux.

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
