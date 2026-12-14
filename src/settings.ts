import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Profile } from './savings';

const KEY = 'litro-real.profile.v1';

export const DEFAULT_PROFILE: Profile = {
  fuel: 'diesel',
  litres: 40,
  consumptionL100: 6,
  radiusKm: 10,
  discounts: {},
};

// Bounds keep a corrupted or hand-edited store from producing nonsense rankings.
const clamp = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

export function sanitizeProfile(raw: unknown): Profile {
  const p = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const discounts: Record<string, number> = {};
  if (typeof p.discounts === 'object' && p.discounts !== null) {
    for (const [brand, off] of Object.entries(p.discounts)) {
      const v = clamp(off, 0, 1, 0);
      if (v > 0) discounts[brand.trim().toUpperCase()] = v;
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

export async function loadProfile(): Promise<Profile> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    return raw ? sanitizeProfile(JSON.parse(raw)) : DEFAULT_PROFILE;
  } catch {
    return DEFAULT_PROFILE;
  }
}

export async function saveProfile(p: Profile): Promise<void> {
  await AsyncStorage.setItem(KEY, JSON.stringify(p));
}
