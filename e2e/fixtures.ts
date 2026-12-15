import { test as base, expect, type Page, type Request, type Route } from '@playwright/test';

// The simulated world: a driver in Alvalade (Lisboa) with three diesel stations due north.
export const HOME = { latitude: 38.7533, longitude: -9.1446 };
const KM_LAT = 1 / 111.195; // degrees of latitude per km

type FixtureStation = { id: number; name: string; brand: string; price: number; crowKm: number; roadM: number };

export const DIESEL: FixtureStation[] = [
  { id: 1, name: 'Posto Perto', brand: 'MOEVE', price: 2.0, crowKm: 0.2, roadM: 300 },
  { id: 2, name: 'Posto Médio', brand: 'GALP', price: 1.96, crowKm: 1.5, roadM: 2000 },
  { id: 3, name: 'Posto Barato Longe', brand: 'PRIO', price: 1.9, crowKm: 4.5, roadM: 6000 },
];
export const GASOLINE: FixtureStation[] = [
  { id: 11, name: 'Gasolina Perto', brand: 'BP', price: 1.85, crowKm: 0.4, roadM: 500 },
  { id: 12, name: 'Gasolina Longe', brand: 'BP', price: 1.84, crowKm: 3, roadM: 4000 },
];

const PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const coords = (s: FixtureStation) => ({ lat: +(HOME.latitude + s.crowKm * KM_LAT).toFixed(6), lng: HOME.longitude });

export type Backend = {
  /** Every request the app made to the mocked APIs. */
  requests: URL[];
  /** Make a path prefix answer with this HTTP status until cleared (set to undefined). */
  failures: Record<string, number | undefined>;
  stations: Record<string, FixtureStation[]>;
  fuelsAvailable: boolean;
  osrmUp: boolean;
  brokenLogos: string[];
};

// The real APIs send CORS headers; a fulfilled route must too or the browser rejects the response.
const reply = (route: Route, json: unknown, status = 200) =>
  route.fulfill({ status, json, headers: { 'access-control-allow-origin': '*' } });

async function installBackend(page: Page, backend: Backend) {
  await page.route('https://api.apiaberta.pt/**', (route) => {
    const url = new URL(route.request().url());
    backend.requests.push(url);
    const failure = Object.entries(backend.failures).find(([p, s]) => s && url.pathname.startsWith(p));
    if (failure) return reply(route, { error: 'simulated' }, failure[1]);

    switch (url.pathname) {
      case '/v1/fuel/prices':
        if (!backend.fuelsAvailable) return reply(route, {}, 503);
        return reply(route, {
            data: [
              { fuel_slug: 'diesel', fuel_name: 'Gasóleo simples', road_vehicle: true, avg_price_eur: 2.0, date: '2026-12-14' },
              { fuel_slug: 'gasoline_95', fuel_name: 'Gasolina simples 95', road_vehicle: true, avg_price_eur: 1.9, date: '2026-12-14' },
              { fuel_slug: 'gnc_kg', fuel_name: 'GNC', road_vehicle: true, avg_price_eur: 1.2, date: '2026-12-14' },
          ],
        });
      case '/v1/geo/municipalities':
        return reply(route, { data: [{ name: 'Lisboa', district: 'Lisboa', coords: { lat: 38.72, lng: -9.15 } }] });
      case '/v1/fuel/stations': {
        const list = url.searchParams.get('district') === 'Lisboa' ? (backend.stations[url.searchParams.get('fuel') ?? ''] ?? []) : [];
        return reply(route, {
            meta: { page: 1, limit: 100, total: list.length, pages: 1 },
            data: list.map((s) => ({
              station_id: s.id,
              name: s.name,
              brand: s.brand,
              price_eur: s.price,
              address: `Rua ${s.id}`,
              locality: 'Lisboa',
              municipality: 'Lisboa',
              location: coords(s),
              updated_at: '2026-12-14T07:30:00Z',
          })),
        });
      }
      default:
        return reply(route, {}, 404);
    }
  });

  // Brand logos (Google favicon service). Domains in `backend.brokenLogos` answer 404 like a dead icon.
  await page.route('https://www.google.com/s2/favicons**', (route) => {
    const url = new URL(route.request().url());
    backend.requests.push(url);
    if (backend.brokenLogos.includes(url.searchParams.get('domain') ?? '')) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: 'image/png', body: PIXEL_PNG });
  });

  await page.route('https://router.project-osrm.org/**', (route) => {
    const url = new URL(route.request().url());
    backend.requests.push(url);
    if (!backend.osrmUp) return reply(route, {}, 503);
    const all = Object.values(backend.stations).flat();
    const dests = url.pathname.split('/').pop()!.split(';').slice(1);
    const metres = dests.map((c) => {
      const [lng, lat] = c.split(',').map(Number);
      return all.find((s) => coords(s).lat === lat && coords(s).lng === lng)?.roadM ?? null;
    });
    return reply(route, { code: 'Ok', distances: [[0, ...metres]] });
  });
}

type Fixtures = { backend: Backend; problems: string[] };

export const test = base.extend<Fixtures>({
  // auto: every test runs against the simulation, even if it never touches `backend` itself.
  backend: [
    async ({ page }, use) => {
    const backend: Backend = {
      requests: [],
      failures: {},
      stations: { diesel: DIESEL, gasoline_95: GASOLINE },
      fuelsAvailable: true,
      osrmUp: true,
      brokenLogos: [],
    };
    await installBackend(page, backend);
    await use(backend);
    },
    { auto: true },
  ],
  // Collects page errors, console errors and any request that escapes the simulation.
  problems: [
    async ({ page, baseURL }, use) => {
      const problems: string[] = [];
      const local = new URL(baseURL!).origin;
      const mocked = ['https://api.apiaberta.pt', 'https://router.project-osrm.org', 'https://www.google.com'];
      page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
      page.on('console', (m) => m.type() === 'error' && !/status of (4|5)\d\d/.test(m.text()) && problems.push(`console: ${m.text()}`));
      page.on('request', (r: Request) => {
        const origin = new URL(r.url()).origin;
        if (origin !== local && !mocked.includes(origin) && !r.url().startsWith('data:')) problems.push(`unmocked request: ${r.url()}`);
      });
      await use(problems);
      expect(problems, 'no errors and no real network traffic').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

// ---------- page helpers (accessible names come straight from App.tsx) ----------

export const verdict = (page: Page) => page.getByText(/^(Compensa: poupas|Não compensa o desvio)/);
export const stationCards = (page: Page) => page.getByRole('link');

export async function launch(page: Page) {
  await page.goto('/');
  await expect(verdict(page).or(page.getByText('Tentar outra vez'))).toBeVisible();
}

export async function setNumber(page: Page, label: string, value: string) {
  const input = page.getByLabel(label, { exact: true });
  await input.fill(value);
  await input.blur();
}

export async function cardNames(page: Page) {
  return stationCards(page).evaluateAll((cards) => cards.map((c) => (c as HTMLElement).innerText.split('\n')[1]));
}
