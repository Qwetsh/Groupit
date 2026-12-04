// ============================================================
// ALGORITHMS INDEX - Export centralisé
// ============================================================

export { calculateDistance } from './distance';
export { solveOralDnbComplete } from './solverDnb';
export {
  solveStageMatching,
  toStageGeoInfo,
  toEnseignantGeoInfo,
  findSharedStagePlaces,
} from './stageSolver';
export type { SharedStagePlace } from './stageSolver';
export { findSharedPlacesFromAffectations } from './sharedStagePlaces';
export { solveCustom } from './solverCustom';
export {
  assignTimeSlots,
  recalcTimeSlotsForJurys,
  type DistributionMode,
} from './timeSlots';
