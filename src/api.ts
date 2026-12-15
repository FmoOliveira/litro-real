// I/O boundary: API Aberta (DGEG fuel prices + municipality geography) and OSRM road distances.
// Everything coming over the wire is validated here before it reaches the domain model.
import { haversineKm, type Station } from './savings.ts';

const API = 'https://api.apiaberta.pt/v1';
const OSRM = 'https://router.project-osrm.org/table/v1/driving';
const PAGE_SIZE = 100; // API Aberta max for /fuel/stations
const MAX_PAGES_PER_DISTRICT = 10;
const DISTRICT_MARGIN_KM = 25; // municipality centroids can sit this far from their borders
const OSRM_MAX_DESTINATIONS = 90; // public OSRM table limit is 100 coordinates
const REQUEST_TIMEOUT_MS = 15_000; // a hung upstream must end in an error, not an endless spinner

export class ApiError extends Error {}

async function getJson(url: string): Promise<unknown> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
  try {
    let res: Response;
    try {
      res = await fetch(url, { headers: { Accept: 'application/json' }, signal: abort.signal });
    } catch {
      throw new ApiError(abort.signal.aborted ? 'O serviço não respondeu a tempo. Tenta outra vez.' : 'Sem ligação à internet.');
    }
    if (res.status === 429) throw new ApiError('Demasiados pedidos à API Aberta. Tenta daqui a um minuto.');
    if (!res.ok) throw new ApiError(`API respondeu ${res.status}.`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function dataArray(payload: unknown): unknown[] {
  return isObj(payload) && Array.isArray(payload.data) ? payload.data : [];
}

export type Fuel = { slug: string; name: string; avgPrice: number | null; date: string };

/** Road fuels sold per litre (GNC/GNL are priced per kg/m³, so the L/100 km model doesn't apply). */
export async function fetchFuels(): Promise<Fuel[]> {
  return dataArray(await getJson(`${API}/fuel/prices`))
    .filter(isObj)
    .filter((f) => f.road_vehicle === true && !str(f.fuel_slug).startsWith('gn'))
    .map((f) => ({ slug: str(f.fuel_slug), name: str(f.fuel_name), avgPrice: num(f.avg_price_eur), date: str(f.date) }))
    .filter((f) => f.slug !== '');
}

type Municipality = { district: string; lat: number; lng: number };
let municipalities: Promise<Municipality[]> | null = null;

function loadMunicipalities(): Promise<Municipality[]> {
  municipalities ??= getJson(`${API}/geo/municipalities?limit=400`)
    .then((p) =>
      dataArray(p)
        .filter(isObj)
        .flatMap((m) => {
          const c = isObj(m.coords) ? m.coords : {};
          const lat = num(c.lat);
          const lng = num(c.lng);
          const district = str(m.district);
          return district && lat !== null && lng !== null ? [{ district, lat, lng }] : [];
        }),
    )
    .catch((e) => {
      municipalities = null; // don't cache failures
      throw e;
    });
  return municipalities;
}

/** Districts that may contain stations within `radiusKm` of the user. Islands have no district → DGEG doesn't cover them. */
export async function districtsNear(lat: number, lng: number, radiusKm: number): Promise<string[]> {
  const all = await loadMunicipalities();
  const near = new Set(
    all.filter((m) => haversineKm(lat, lng, m.lat, m.lng) <= radiusKm + DISTRICT_MARGIN_KM).map((m) => m.district),
  );
  return [...near];
}

function parseStation(s: unknown): Station | null {
  if (!isObj(s) || !isObj(s.location)) return null;
  const id = num(s.station_id);
  const price = num(s.price_eur);
  const lat = num(s.location.lat);
  const lng = num(s.location.lng);
  if (id === null || price === null || price <= 0 || lat === null || lng === null) return null;
  return {
    id,
    name: str(s.name),
    brand: str(s.brand),
    pricePerLitre: price,
    lat,
    lng,
    address: [str(s.address), str(s.locality)].filter(Boolean).join(', '),
    municipality: str(s.municipality),
    updatedAt: str(s.updated_at),
  };
}

const stationCache = new Map<string, { at: number; stations: Promise<Station[]> }>();
const STATION_TTL_MS = 30 * 60 * 1000; // DGEG publishes once a day; 30 min keeps us well under 30 req/min

async function fetchDistrictStations(fuel: string, district: string): Promise<Station[]> {
  const out: Station[] = [];
  for (let page = 1; page <= MAX_PAGES_PER_DISTRICT; page++) {
    const q = new URLSearchParams({ fuel, district, limit: String(PAGE_SIZE), page: String(page) });
    const payload = await getJson(`${API}/fuel/stations?${q}`);
    for (const raw of dataArray(payload)) {
      const s = parseStation(raw);
      if (s) out.push(s);
    }
    const pages = isObj(payload) && isObj(payload.meta) ? num(payload.meta.pages) : null;
    if (pages === null || page >= pages) break;
  }
  return out;
}

function districtStations(fuel: string, district: string): Promise<Station[]> {
  const key = `${fuel}|${district}`;
  const hit = stationCache.get(key);
  if (hit && Date.now() - hit.at < STATION_TTL_MS) return hit.stations;
  const stations = fetchDistrictStations(fuel, district);
  stationCache.set(key, { at: Date.now(), stations });
  stations.catch(() => stationCache.delete(key));
  return stations;
}

export async function stationsNear(fuel: string, lat: number, lng: number, radiusKm: number): Promise<Station[]> {
  const districts = await districtsNear(lat, lng, radiusKm);
  // Sequential on purpose: anonymous quota is 30 req/min, a burst of parallel pages trips 429.
  const all: Station[] = [];
  for (const d of districts) all.push(...(await districtStations(fuel, d)));
  return all.filter((s) => haversineKm(lat, lng, s.lat, s.lng) <= radiusKm);
}

export type Distanced = Station & { km: number };

/**
 * One-way road distance from the user to each station via OSRM. If routing is unavailable the
 * straight-line distance × 1.3 (typical road/crow ratio) is used and `estimated` is true.
 */
export async function withRoadDistance(
  lat: number,
  lng: number,
  stations: Station[],
): Promise<{ stations: Distanced[]; estimated: boolean }> {
  const byCrow = stations
    .map((s) => ({ s, crow: haversineKm(lat, lng, s.lat, s.lng) }))
    .sort((a, b) => a.crow - b.crow)
    .slice(0, OSRM_MAX_DESTINATIONS);
  const estimate = () => ({ stations: byCrow.map(({ s, crow }) => ({ ...s, km: crow * 1.3 })), estimated: true });
  if (byCrow.length === 0) return { stations: [], estimated: false };

  const coords = [`${lng},${lat}`, ...byCrow.map(({ s }) => `${s.lng},${s.lat}`)].join(';');
  try {
    const payload = await getJson(`${OSRM}/${coords}?sources=0&annotations=distance`);
    const row = isObj(payload) && payload.code === 'Ok' && Array.isArray(payload.distances) ? payload.distances[0] : null;
    if (!Array.isArray(row) || row.length !== byCrow.length + 1) return estimate();
    const routed: Distanced[] = [];
    byCrow.forEach(({ s }, i) => {
      const metres = num(row[i + 1]); // null = unroutable, drop it rather than guess
      if (metres !== null) routed.push({ ...s, km: metres / 1000 });
    });
    return { stations: routed, estimated: false };
  } catch {
    return estimate();
  }
}
