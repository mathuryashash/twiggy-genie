// Distance and delivery-time maths. Pure functions.

/** Delivery point for users who only gave a city (all /api/eval/token users). Public city-centre coordinates. */
export const CITY_CENTRES: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

const CITY_ALIASES: Record<string, string> = { bangalore: "Bengaluru", bombay: "Mumbai", "new delhi": "Delhi", madras: "Chennai" };

/** "bangalore" -> "Bengaluru". Returns null for cities Twiggy does not serve. */
export function normalizeCity(input: string): string | null {
  const key = input.trim().toLowerCase();
  if (CITY_ALIASES[key]) return CITY_ALIASES[key];
  return Object.keys(CITY_CENTRES).find((c) => c.toLowerCase() === key) ?? null;
}

/** Rider speed in city traffic and a fixed pickup/handover buffer. Documented in ARCHITECTURE.md. */
export const RIDER_SPEED_KMPH = 20;
export const PICKUP_BUFFER_MIN = 5;

/** Great-circle distance in km between two lat/lng points. */
export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function travelMinutes(distanceKm: number): number {
  return (distanceKm / RIDER_SPEED_KMPH) * 60;
}

/** ETA = prep time + travel time + pickup buffer, rounded up to whole minutes. */
export function etaMinutes(prepMinutes: number, distanceKm: number): number {
  return Math.ceil(prepMinutes + travelMinutes(distanceKm) + PICKUP_BUFFER_MIN);
}
