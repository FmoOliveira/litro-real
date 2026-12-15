import AsyncStorage from '@react-native-async-storage/async-storage';
import { DEFAULT_PROFILE, sanitizeProfile, type Profile } from './savings';

const KEY = 'litro-real.profile.v1';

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
