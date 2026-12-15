// Brand identity for station cards. Logos are the brands' own website icons, fetched at runtime
// through Google's favicon service (PNG on every platform) rather than bundled into the repo.
// Brands without a verified site, and any logo that fails to load, fall back to a monogram.
import { brandKey } from './savings.ts';

// DGEG brand name (upper-cased) → website host. Only hosts whose icon is a legible square mark are
// listed, checked by eye: Intermarché (wordmark, illegible at 32 px), Repsol and Avia (site icons
// aren't the brand mark) get a monogram instead.
const BRAND_SITES: Record<string, string> = {
  AGIP: 'eni.com',
  'ALVES BANDEIRA': 'alvesbandeira.pt',
  AUCHAN: 'auchan.pt',
  BP: 'www.bp.com',
  BXPRESS: 'bxpress.pt',
  CEPSA: 'moeveglobal.com', // Cepsa rebranded as Moeve
  CONTINENTE: 'continente.pt',
  ESSO: 'esso.com',
  GALP: 'galp.com',
  JUMBO: 'auchan.pt', // Jumbo stores became Auchan
  LECLERC: 'e-leclerc.pt',
  MOEVE: 'moeveglobal.com',
  'OZ ENERGIA': 'ozenergia.pt',
  PETROPRIX: 'petroprix.com',
  'PINGO DOCE': 'pingodoce.pt',
  PRIO: 'prio.pt',
  Q8: 'q8.com',
  RECHEIO: 'recheio.pt',
  'RUBIS GÁS': 'rubisenergia.pt',
  SHELL: 'shell.pt',
};

// No reds: red means "loses money" elsewhere in the UI.
const PALETTE = ['#0B6E4F', '#1F5FA8', '#8A3FA0', '#B5531B', '#2F6F7E', '#6B5B1E', '#3D4A45', '#5B4BB7'];

export function brandLogoUrl(brand: string): string | null {
  const host = BRAND_SITES[brandKey(brand)];
  return host ? `https://www.google.com/s2/favicons?sz=64&domain=${host}` : null;
}

/** Up to two initials and a stable colour, so the same brand always looks the same. */
export function brandMonogram(brand: string): { initials: string; color: string } {
  const words = brandKey(brand).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const initials = (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '?').slice(0, 2)) || '?';
  let hash = 0;
  for (const ch of brandKey(brand)) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return { initials, color: PALETTE[hash % PALETTE.length] };
}
