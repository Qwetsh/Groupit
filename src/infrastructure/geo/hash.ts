// ============================================================
// GEO HASH - Fonctions de hachage stables pour le cache
// ============================================================

/**
 * Normalise une adresse pour générer un hash stable
 * - Minuscules
 * - Suppression accents
 * - Suppression ponctuation superflue
 * - Normalisation espaces
 */
export function normalizeAddress(address: string): string {
  if (!address) return '';
  
  return address
    // Minuscules
    .toLowerCase()
    // Normalisation unicode (décompose accents)
    .normalize('NFD')
    // Suppression des diacritiques (accents)
    .replace(/[\u0300-\u036f]/g, '')
    // Suppression ponctuation sauf virgule et tiret
    .replace(/[^\w\s,-]/g, '')
    // Normalisation espaces multiples
    .replace(/\s+/g, ' ')
    // Trim
    .trim();
}

/**
 * Génère un hash stable d'une chaîne (FNV-1a 32 bits)
 * Rapide et suffisant pour le cache local
 */
function fnv1aHash(str: string): number {
  let hash = 2166136261; // FNV offset basis
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = (hash * 16777619) >>> 0; // FNV prime, force unsigned
  }
  return hash;
}

/**
 * Convertit un hash numérique en string hexadécimal
 */
function toHex(num: number): string {
  return num.toString(16).padStart(8, '0');
}

/**
 * Génère un hash stable pour une adresse (pour le cache géocodage)
 */
export function hashAddress(address: string): string {
  const normalized = normalizeAddress(address);
  const hash = fnv1aHash(normalized);
  return `addr_${toHex(hash)}`;
}

/**
 * Arrondit une coordonnée à une précision donnée (pour le cache routing)
 * Précision par défaut: 5 décimales (~1m)
 */
export function roundCoord(coord: number, precision: number = 5): number {
  const factor = Math.pow(10, precision);
  return Math.round(coord * factor) / factor;
}

/**
 * Génère une clé de cache pour un trajet routier
 * Format: route_{provider}_{fromLat}_{fromLon}_{toLat}_{toLon}
 */
export function hashRouteKey(
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
  provider: string
): string {
  // Arrondir à 5 décimales (~1m de précision)
  const fLat = roundCoord(fromLat);
  const fLon = roundCoord(fromLon);
  const tLat = roundCoord(toLat);
  const tLon = roundCoord(toLon);
  
  // Créer une clé déterministe
  const keyString = `${provider}|${fLat}|${fLon}|${tLat}|${tLon}`;
  const hash = fnv1aHash(keyString);
  
  return `route_${provider}_${toHex(hash)}`;
}

/**
 * Calcule la distance approximative entre deux points (formule de Haversine)
 * Utile pour un pré-filtrage rapide avant le routing exact
 * @returns Distance en kilomètres
 */
export function haversineDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371; // Rayon de la Terre en km
  
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  
  const a = 
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  
  return R * c;
}

function toRadians(degrees: number): number {
  return degrees * (Math.PI / 180);
}

/**
 * Trie les points par distance croissante d'un point de référence
 */
export function sortByDistance<T extends { lat: number; lon: number }>(
  refLat: number,
  refLon: number,
  points: T[]
): T[] {
  return [...points].sort((a, b) => {
    const distA = haversineDistance(refLat, refLon, a.lat, a.lon);
    const distB = haversineDistance(refLat, refLon, b.lat, b.lon);
    return distA - distB;
  });
}

/**
 * Retourne les N points les plus proches d'un point de référence
 */
export function getNearestPoints<T extends { lat: number; lon: number }>(
  refLat: number,
  refLon: number,
  points: T[],
  n: number
): T[] {
  return sortByDistance(refLat, refLon, points).slice(0, n);
}

// ============================================================
// DÉTOUR ET ESTIMATION DE TRAJET
// ============================================================

/** Rapport moyen entre distance routière et distance à vol d'oiseau */
export const ROAD_FACTOR = 1.3;
/** Vitesse moyenne utilisée pour estimer une durée sans calcul d'itinéraire */
export const AVERAGE_SPEED_KMH = 50;

/**
 * Estime un trajet routier à partir de la distance à vol d'oiseau.
 * Sert quand l'itinéraire réel n'a pas pu être calculé.
 */
export function estimateRoute(
  from: { lat: number; lon: number },
  to: { lat: number; lon: number }
): { distanceKm: number; durationMin: number } {
  const distanceKm = haversineDistance(from.lat, from.lon, to.lat, to.lon) * ROAD_FACTOR;
  return { distanceKm, durationMin: (distanceKm / AVERAGE_SPEED_KMH) * 60 };
}

/**
 * Détour géométrique (km, à vol d'oiseau) pour passer par `stop` sur le trajet
 * `origin` → `destination` : d(origin, stop) + d(stop, destination) − d(origin, destination).
 * Vaut 0 quand le point est exactement sur la ligne droite entre les deux.
 */
export function estimateDetourKm(
  origin: { lat: number; lon: number },
  destination: { lat: number; lon: number },
  stop: { lat: number; lon: number }
): number {
  const viaStop =
    haversineDistance(origin.lat, origin.lon, stop.lat, stop.lon) +
    haversineDistance(stop.lat, stop.lon, destination.lat, destination.lon);
  const direct = haversineDistance(origin.lat, origin.lon, destination.lat, destination.lon);
  return Math.max(0, viaStop - direct);
}
