/// <reference types="node" />
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import type { Station } from '../src/savings.ts';

// api.ts keeps module-level caches; import a fresh instance per test.
type Api = typeof import('../src/api.ts');
let instance = 0;
const freshApi = () => import(`../src/api.ts?i=${instance++}`) as Promise<Api>;

type Handler = (url: URL, signal?: AbortSignal) => Response | Promise<Response>;
let calls: URL[] = [];
const realFetch = globalThis.fetch;
function stubFetch(handler: Handler) {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    calls.push(url);
    return handler(url, init?.signal ?? undefined);
  }) as typeof fetch;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  calls = [];
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const LISBOA = { lat: 38.7533, lng: -9.1446 };
const municipalities = {
  data: [
    { name: 'Lisboa', district: 'Lisboa', coords: { lat: 38.72, lng: -9.15 } },
    { name: 'Odivelas', district: 'Lisboa', coords: { lat: 38.79, lng: -9.18 } },
    { name: 'Almada', district: 'Setúbal', coords: { lat: 38.65, lng: -9.2 } },
    { name: 'Porto', district: 'Porto', coords: { lat: 41.15, lng: -8.61 } },
    { name: 'Funchal', district: null, coords: { lat: 32.65, lng: -16.9 } }, // islands: no district, no DGEG data
    { name: 'Broken', district: 'Lisboa' }, // no coords → ignored
  ],
};
const rawStation = (id: number, price: number, lat: number, lng: number, extra: object = {}) => ({
  station_id: id,
  name: `Posto ${id}`,
  brand: 'GALP',
  price_eur: price,
  address: 'Rua A',
  locality: 'Lisboa',
  municipality: 'Lisboa',
  location: { lat, lng },
  updated_at: '2026-12-14T07:30:00Z',
  ...extra,
});

// ---------- HTTP error mapping ----------

test('429 becomes a friendly rate-limit ApiError', async () => {
  const api = await freshApi();
  stubFetch(() => json({ error: 'Too Many Requests' }, 429));
  await assert.rejects(api.fetchFuels(), (e) => e instanceof api.ApiError && /Demasiados pedidos/.test(e.message));
});

test('5xx becomes ApiError with the status', async () => {
  const api = await freshApi();
  stubFetch(() => json({}, 502));
  await assert.rejects(api.fetchFuels(), (e) => e instanceof api.ApiError && /502/.test(e.message));
});

test('network failure becomes an offline ApiError', async () => {
  const api = await freshApi();
  stubFetch(() => {
    throw new TypeError('fetch failed');
  });
  await assert.rejects(api.fetchFuels(), (e) => e instanceof api.ApiError && /internet/.test(e.message));
});

test('a hung upstream times out after 15 s with its own message', async (t) => {
  const api = await freshApi();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let signal: AbortSignal | undefined;
  stubFetch(
    (_, s) =>
      new Promise((_resolve, reject) => {
        // like real fetch: never answers, but rejects when aborted
        signal = s;
        s?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }),
  );
  const result = assert.rejects(api.fetchFuels(), (e) => e instanceof api.ApiError && /não respondeu a tempo/.test(e.message));
  await Promise.resolve();
  t.mock.timers.tick(14_999);
  assert.equal(signal?.aborted, false);
  t.mock.timers.tick(1);
  await result;
});

// ---------- fuels ----------

test('fetchFuels keeps only per-litre road fuels and validates fields', async () => {
  const api = await freshApi();
  stubFetch(() =>
    json({
      data: [
        { fuel_slug: 'diesel', fuel_name: 'Gasóleo simples', road_vehicle: true, avg_price_eur: 2.026, date: '2026-12-14' },
        { fuel_slug: 'diesel_colored', fuel_name: 'Gasóleo colorido', road_vehicle: false, avg_price_eur: 1.5 },
        { fuel_slug: 'gnc_kg', fuel_name: 'GNC €/kg', road_vehicle: true, avg_price_eur: 1.2 },
        { fuel_slug: 'gasoline_95', fuel_name: 'Gasolina 95', road_vehicle: true, avg_price_eur: 'n/a' },
        { fuel_name: 'no slug', road_vehicle: true },
        'garbage',
      ],
    }),
  );
  assert.deepEqual(await api.fetchFuels(), [
    { slug: 'diesel', name: 'Gasóleo simples', avgPrice: 2.026, date: '2026-12-14' },
    { slug: 'gasoline_95', name: 'Gasolina 95', avgPrice: null, date: '' },
  ]);
  assert.equal(calls[0].pathname, '/v1/fuel/prices');
});

test('fetchFuels tolerates a payload without data', async () => {
  const api = await freshApi();
  stubFetch(() => json({ message: 'oops' }));
  assert.deepEqual(await api.fetchFuels(), []);
});

// ---------- districts ----------

test('districtsNear returns de-duplicated districts within radius + margin, never islands', async () => {
  const api = await freshApi();
  stubFetch(() => json(municipalities));
  const d = await api.districtsNear(LISBOA.lat, LISBOA.lng, 10);
  assert.deepEqual(d.sort(), ['Lisboa', 'Setúbal']);
  assert.deepEqual(await api.districtsNear(32.65, -16.9, 10), []); // Funchal
  assert.equal(calls.length, 1, 'municipalities are fetched once and cached');
  assert.equal(calls[0].searchParams.get('limit'), '400');
});

test('a failed municipalities load is not cached', async () => {
  const api = await freshApi();
  let fail = true;
  stubFetch(() => (fail ? json({}, 503) : json(municipalities)));
  await assert.rejects(api.districtsNear(LISBOA.lat, LISBOA.lng, 10));
  fail = false;
  assert.ok((await api.districtsNear(LISBOA.lat, LISBOA.lng, 10)).includes('Lisboa'));
});

// ---------- stations ----------

function stationsApi(byDistrict: Record<string, unknown[][]>) {
  return (url: URL) => {
    if (url.pathname === '/v1/geo/municipalities') return json(municipalities);
    if (url.pathname === '/v1/fuel/stations') {
      const pages = byDistrict[url.searchParams.get('district') ?? ''] ?? [[]];
      const page = Number(url.searchParams.get('page'));
      return json({ meta: { page, pages: pages.length }, data: pages[page - 1] ?? [] });
    }
    return json({}, 404);
  };
}

test('stationsNear pages through every district, validates rows and filters by radius', async () => {
  const api = await freshApi();
  stubFetch(
    stationsApi({
      Lisboa: [
        [rawStation(1, 1.9, 38.75, -9.14), rawStation(2, 0, 38.75, -9.14), rawStation(3, 1.8, 38.75, -9.14, { location: null })],
        [rawStation(4, 1.85, 38.76, -9.15), rawStation(5, 1.7, 39.5, -9.0) /* ~85 km away */, { station_id: 'x' }],
      ],
      Setúbal: [[rawStation(6, 1.75, 38.7, -9.17)]],
    }),
  );
  const s = await api.stationsNear('diesel', LISBOA.lat, LISBOA.lng, 10);
  assert.deepEqual(s.map((x) => x.id).sort(), [1, 4, 6]);
  const one = s.find((x) => x.id === 1)!;
  assert.deepEqual(one, {
    id: 1, name: 'Posto 1', brand: 'GALP', pricePerLitre: 1.9, lat: 38.75, lng: -9.14,
    address: 'Rua A, Lisboa', municipality: 'Lisboa', updatedAt: '2026-12-14T07:30:00Z',
  } satisfies Station);

  const stationCalls = calls.filter((c) => c.pathname === '/v1/fuel/stations');
  assert.deepEqual(
    stationCalls.map((c) => [c.searchParams.get('district'), c.searchParams.get('page'), c.searchParams.get('fuel'), c.searchParams.get('limit')]),
    [['Lisboa', '1', 'diesel', '100'], ['Lisboa', '2', 'diesel', '100'], ['Setúbal', '1', 'diesel', '100']],
  );
});

test('station lists are cached per fuel and district', async () => {
  const api = await freshApi();
  stubFetch(stationsApi({ Lisboa: [[rawStation(1, 1.9, 38.75, -9.14)]] }));
  await api.stationsNear('diesel', LISBOA.lat, LISBOA.lng, 10);
  const first = calls.length;
  await api.stationsNear('diesel', LISBOA.lat, LISBOA.lng, 10);
  assert.equal(calls.length, first, 'same fuel → no new requests');
  await api.stationsNear('gasoline_95', LISBOA.lat, LISBOA.lng, 10);
  assert.ok(calls.slice(first).some((c) => c.searchParams.get('fuel') === 'gasoline_95'));
});

test('a failed district fetch is not cached', async () => {
  const api = await freshApi();
  let fail = true;
  const ok = stationsApi({ Lisboa: [[rawStation(1, 1.9, 38.75, -9.14)]] });
  stubFetch((u) => (u.pathname === '/v1/fuel/stations' && fail ? json({}, 429) : ok(u)));
  await assert.rejects(api.stationsNear('diesel', LISBOA.lat, LISBOA.lng, 10), /Demasiados pedidos/);
  fail = false;
  assert.deepEqual((await api.stationsNear('diesel', LISBOA.lat, LISBOA.lng, 10)).map((s) => s.id), [1]);
});

test('paging stops at 10 pages even if the API reports more', async () => {
  const api = await freshApi();
  stubFetch((u) =>
    u.pathname === '/v1/geo/municipalities'
      ? json({ data: [municipalities.data[0]] })
      : json({ meta: { pages: 999 }, data: [rawStation(Number(u.searchParams.get('page')), 1.9, 38.75, -9.14)] }),
  );
  const s = await api.stationsNear('diesel', LISBOA.lat, LISBOA.lng, 10);
  assert.equal(s.length, 10);
});

test('no districts nearby (islands) means no station requests', async () => {
  const api = await freshApi();
  stubFetch(stationsApi({}));
  assert.deepEqual(await api.stationsNear('diesel', 32.65, -16.9, 10), []);
  assert.ok(calls.every((c) => c.pathname !== '/v1/fuel/stations'));
});

// ---------- road distance ----------

const st = (id: number, lat: number, lng: number): Station => ({
  id, name: `S${id}`, brand: 'BP', pricePerLitre: 1.9, lat, lng, address: '', municipality: '', updatedAt: '',
});

test('withRoadDistance uses OSRM metres, sends lng,lat and drops unroutable stations', async () => {
  const api = await freshApi();
  stubFetch(() => json({ code: 'Ok', distances: [[0, 1500, null]] }));
  const r = await api.withRoadDistance(LISBOA.lat, LISBOA.lng, [st(1, 38.76, -9.15), st(2, 38.77, -9.16)]);
  assert.equal(r.estimated, false);
  assert.deepEqual(r.stations.map((s) => [s.id, s.km]), [[1, 1.5]]);
  assert.equal(calls[0].hostname, 'router.project-osrm.org');
  assert.ok(calls[0].pathname.endsWith('/-9.1446,38.7533;-9.15,38.76;-9.16,38.77'));
  assert.equal(calls[0].searchParams.get('sources'), '0');
});

test('withRoadDistance falls back to straight line × 1.3 when OSRM fails or is malformed', async () => {
  for (const handler of [() => json({}, 500), () => json({ code: 'Ok', distances: [[0]] }), () => json({ code: 'NoRoute' })]) {
    const api = await freshApi();
    stubFetch(handler);
    const station = st(1, 38.7633, -9.1446); // ~1.112 km due north
    const r = await api.withRoadDistance(LISBOA.lat, LISBOA.lng, [station]);
    assert.equal(r.estimated, true);
    assert.ok(Math.abs(r.stations[0].km - 1.112 * 1.3) < 0.01, `got ${r.stations[0].km}`);
  }
});

test('withRoadDistance sends at most the 90 nearest stations, nearest first', async () => {
  const api = await freshApi();
  const many = Array.from({ length: 120 }, (_, i) => st(i, LISBOA.lat + (120 - i) * 0.001, LISBOA.lng));
  stubFetch((u) => {
    const n = u.pathname.split(';').length - 1;
    return json({ code: 'Ok', distances: [[0, ...Array.from({ length: n }, (_, i) => (i + 1) * 100)]] });
  });
  const r = await api.withRoadDistance(LISBOA.lat, LISBOA.lng, many);
  assert.equal(r.stations.length, 90);
  assert.equal(r.stations[0].id, 119, 'closest station first');
  assert.ok(!r.stations.some((s) => s.id < 30), 'the 30 farthest are dropped');
});

test('withRoadDistance with no stations makes no request', async () => {
  const api = await freshApi();
  stubFetch(() => json({}));
  assert.deepEqual(await api.withRoadDistance(LISBOA.lat, LISBOA.lng, []), { stations: [], estimated: false });
  assert.equal(calls.length, 0);
});
