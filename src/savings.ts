// Pure decision model: "is the detour to a cheaper station worth it?"
// No I/O here so it can be unit-tested and reasoned about in isolation.

export type Station = {
  id: number;
  name: string;
  brand: string;
  pricePerLitre: number; // € posted price (DGEG)
  lat: number;
  lng: number;
  address: string;
  municipality: string;
  updatedAt: string;
};

export type Profile = {
  fuel: string; // API Aberta fuel slug, e.g. "diesel"
  litres: number; // litres put in the tank per fill
  consumptionL100: number; // car consumption, L/100 km
  radiusKm: number; // straight-line search radius
  discounts: Record<string, number>; // brand (upper-case) -> € off per litre
};

/** One normalisation for brand names everywhere (discount keys, logos, brand lists). */
export const brandKey = (brand: string) => brand.trim().toUpperCase();

export const DEFAULT_PROFILE: Profile = {
  fuel: 'diesel',
  litres: 40,
  consumptionL100: 6,
  radiusKm: 10,
  discounts: {},
};

// Bounds keep corrupted storage or stray input from producing nonsense rankings.
const clamp = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

export function sanitizeProfile(raw: unknown): Profile {
  const p = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const discounts: Record<string, number> = {};
  if (typeof p.discounts === 'object' && p.discounts !== null) {
    for (const [brand, off] of Object.entries(p.discounts)) {
      const v = clamp(off, 0, 1, 0);
      if (v > 0) discounts[brandKey(brand)] = v;
    }
  }
  return {
    fuel: typeof p.fuel === 'string' && p.fuel ? p.fuel : DEFAULT_PROFILE.fuel,
    litres: clamp(p.litres, 1, 150, DEFAULT_PROFILE.litres),
    consumptionL100: clamp(p.consumptionL100, 2, 30, DEFAULT_PROFILE.consumptionL100),
    radiusKm: clamp(p.radiusKm, 2, 40, DEFAULT_PROFILE.radiusKm),
    discounts,
  };
}

export type RankedStation = Station & {
  km: number; // one-way road km (or estimate)
  effectivePrice: number; // € per litre after the user's own discount
  detourCost: number; // € of fuel burned driving there and back
  totalCost: number; // fill + detour
  isNearest: boolean; // the baseline: what the user does if they don't bother
  savingVsNearest: number; // € saved vs filling at the nearest station (negative = loses money)
  breakEvenLitres: number | null; // min litres for this station to beat the nearest; null = never / not applicable
};

const EARTH_RADIUS_KM = 6371;

export function haversineKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLng = (bLng - aLng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

export function effectivePrice(station: Pick<Station, 'brand' | 'pricePerLitre'>, discounts: Profile['discounts']): number {
  const off = discounts[brandKey(station.brand)] ?? 0;
  return Math.max(0, station.pricePerLitre - off);
}

/**
 * Ranks stations by the real cost of filling up there, including the fuel burned on the
 * round trip from the user's position. Baseline is the nearest station: that is what the
 * user does if they don't bother. Every station passed in must have a finite `km`.
 */
export function rankStations(stations: (Station & { km: number })[], profile: Profile): RankedStation[] {
  if (stations.length === 0) return [];
  const burnPerKm = profile.consumptionL100 / 100;

  const costed = stations.map((s) => {
    const eff = effectivePrice(s, profile.discounts);
    const detourCost = 2 * s.km * burnPerKm * eff;
    return { ...s, effectivePrice: eff, detourCost, totalCost: profile.litres * eff + detourCost };
  });

  const nearest = costed.reduce((a, b) => (b.km < a.km ? b : a));

  return costed
    .map((s) => {
      const priceGap = nearest.effectivePrice - s.effectivePrice; // €/L cheaper than nearest
      const extraDetour = s.detourCost - nearest.detourCost; // € more spent driving
      let breakEvenLitres: number | null = null;
      if (s !== nearest && priceGap > 0) breakEvenLitres = Math.max(0, extraDetour / priceGap);
      return { ...s, isNearest: s === nearest, savingVsNearest: nearest.totalCost - s.totalCost, breakEvenLitres };
    })
    .sort((a, b) => a.totalCost - b.totalCost || a.km - b.km);
}
