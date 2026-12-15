import { HOME, cardNames, expect, launch, setNumber, stationCards, test, verdict } from './fixtures';

// Expected numbers are worked out by hand from the fixture (consumption 6 L/100 km, round trip):
//   Perto  2,000 €/L @ 0,3 km → detour 0,07 €   Médio 1,960 €/L @ 2 km → 0,47 €   Longe 1,900 €/L @ 6 km → 1,37 €
//   40 L: Longe 77,37 € < Médio 78,87 € < Perto 80,07 €  → saves 2,70 €
//   12 L: Médio 23,99 € < Perto 24,07 € < Longe 24,17 €  → best saves only 0,08 € (< 0,50 €) → not worth it

test.describe('first launch', () => {
  test('locates the driver, ranks by real cost and says the detour pays off', async ({ page, backend }) => {
    await launch(page);

    await expect(page.getByRole('heading', { name: 'Litro Real' })).toBeVisible();
    await expect(verdict(page)).toHaveText('Compensa: poupas 2,70 €');
    await expect(page.locator('[aria-live="polite"]'), 'verdict is announced to screen readers').toContainText('Compensa: poupas 2,70 €');
    await expect(page.getByText(/Posto Barato Longe \(6,0\skm\) a 1,900\s€\/L, já contando 1,37\s€/)).toBeVisible();
    expect(await cardNames(page)).toEqual(['Posto Barato Longe', 'Posto Médio', 'Posto Perto']);

    const [longe, medio, perto] = await stationCards(page).all();
    await expect(longe).toContainText('+2,70 €');
    await expect(longe).toContainText('6,0 km · 1,900 €/L · desvio 1,37 € · total 77,37 €');
    await expect(longe).toContainText('Compensa a partir de 13 L');
    await expect(medio).toContainText('+1,20 €');
    await expect(medio).toContainText('Compensa a partir de 10 L');
    await expect(perto).toContainText('mais próximo');
    await expect(perto).not.toContainText('Compensa a partir');

    // Defaults: diesel, 40 L, 6 L/100 km, 10 km.
    await expect(page.getByLabel('Abasteço', { exact: true })).toHaveValue('40');
    await expect(page.getByLabel('Consumo', { exact: true })).toHaveValue('6');
    await expect(page.getByLabel('Raio', { exact: true })).toHaveValue('10');
    await expect(page.getByText('Só metes 20 €? São ~10 L à média nacional (2,000 €/L).')).toBeVisible();
    await expect(page.getByText(/Preços: DGEG via API Aberta \(api\.apiaberta\.pt\), 2026-12-14/)).toBeVisible();

    // Contract with the upstream APIs.
    const stations = backend.requests.filter((u) => u.pathname === '/v1/fuel/stations');
    expect(stations.map((u) => Object.fromEntries(u.searchParams))).toEqual([{ fuel: 'diesel', district: 'Lisboa', limit: '100', page: '1' }]);
    const osrm = backend.requests.find((u) => u.hostname === 'router.project-osrm.org')!;
    expect(osrm.pathname.split('/').pop()!.startsWith(`${HOME.longitude},${HOME.latitude};`)).toBe(true);
  });

  test('fuel chips list per-litre road fuels only, with diesel selected', async ({ page }) => {
    await launch(page);
    const chips = page.getByRole('button', { name: /Gasóleo|Gasolina|GNC/ });
    await expect(chips).toHaveText(['Gasóleo simples', 'Gasolina simples 95']);
    await expect(page.getByRole('button', { name: 'Gasóleo simples' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('button', { name: 'Gasolina simples 95' })).toHaveAttribute('aria-selected', 'false');
  });
});

test.describe('brand logos', () => {
  test('each card shows its brand logo, with a monogram when the logo fails', async ({ page, backend }) => {
    backend.brokenLogos = ['prio.pt'];
    await launch(page);
    const [longe, medio, perto] = await stationCards(page).all();

    // react-native-web renders <Image> as a div wrapping a real <img>; it must have decoded.
    await expect.poll(() => medio.getByTestId('brand-logo').locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
    await expect(perto.getByTestId('brand-logo')).toBeVisible();
    await expect(longe.getByTestId('brand-logo')).toHaveCount(0);
    await expect(longe.getByTestId('brand-monogram')).toHaveText('PR');

    const logoDomains = backend.requests.filter((u) => u.pathname === '/s2/favicons').map((u) => u.searchParams.get('domain'));
    expect(new Set(logoDomains)).toEqual(new Set(['prio.pt', 'galp.com', 'moeveglobal.com']));
    // Decorative: the brand name is in the card text, logos stay out of the accessible name.
    await expect(medio).toHaveAccessibleName(/^2 Posto Médio GALP/);
  });
});

test.describe('re-ranking without refetching', () => {
  test('"só meto 20 €": a 12 L fill flips the verdict', async ({ page, backend }) => {
    await launch(page);
    const before = backend.requests.length;
    await setNumber(page, 'Abasteço', '12');

    await expect(verdict(page)).toHaveText('Não compensa o desvio');
    await expect(page.getByText('Abastece no mais próximo: Posto Perto (0,3 km), 2,000 €/L. A melhor alternativa poupa só 0,08 €.')).toBeVisible();
    expect(await cardNames(page)).toEqual(['Posto Médio', 'Posto Perto', 'Posto Barato Longe']);
    await expect(stationCards(page).nth(2)).toContainText('−0,10 €');
    expect(backend.requests.length, 'litres only re-rank locally').toBe(before);
  });

  test('higher consumption makes long detours worse', async ({ page }) => {
    await launch(page);
    await setNumber(page, 'Consumo', '20');
    // Longe detour = 2×6×0,20×1,90 = 4,56 € → total 80,56 €; Perto = 80,24 €; Médio = 78,40 + 1,57 = 79,97 € wins by 0,27 €, below the 0,50 € threshold.
    await expect(verdict(page)).toHaveText('Não compensa o desvio');
    expect((await cardNames(page))[0]).toBe('Posto Médio');
  });

  test('a loyalty discount changes the winner and shows the posted price', async ({ page }) => {
    await launch(page);
    await page.getByRole('button', { name: /Os meus descontos/ }).click();
    await expect(page.getByRole('button', { name: /Os meus descontos/ })).toHaveAttribute('aria-expanded', 'true');
    for (const brand of ['GALP', 'MOEVE', 'PRIO']) await expect(page.getByLabel(brand, { exact: true })).toHaveValue('0');

    await setNumber(page, 'GALP', '10');
    await expect(verdict(page)).toHaveText('Compensa: poupas 5,23 €');
    const top = stationCards(page).first();
    await expect(top).toContainText('Posto Médio');
    await expect(top).toContainText('1,860 €/L (afixado 1,960 €/L)');
  });

  test('accepts Portuguese decimal commas and rejects junk', async ({ page }) => {
    await launch(page);
    await setNumber(page, 'Abasteço', '15,5');
    await expect(page.getByLabel('Abasteço', { exact: true })).toHaveValue('15,5');

    await setNumber(page, 'Abasteço', 'abc');
    await expect(page.getByLabel('Abasteço', { exact: true })).toHaveValue('15,5');

    await setNumber(page, 'Abasteço', '9999'); // clamped by sanitizeProfile
    await expect(page.getByLabel('Abasteço', { exact: true })).toHaveValue('150');
  });
});

test.describe('changing what is searched', () => {
  test('switching fuel fetches that fuel and re-decides', async ({ page, backend }) => {
    await launch(page);
    await page.getByRole('button', { name: 'Gasolina simples 95' }).click();

    await expect(page.getByRole('button', { name: 'Gasolina simples 95' })).toHaveAttribute('aria-selected', 'true');
    await expect(verdict(page)).toHaveText('Não compensa o desvio');
    expect(await cardNames(page)).toEqual(['Gasolina Perto', 'Gasolina Longe']);
    expect(backend.requests.some((u) => u.searchParams.get('fuel') === 'gasoline_95')).toBe(true);
  });

  test('a smaller radius drops far stations (served from cache)', async ({ page, backend }) => {
    await launch(page);
    const stationCalls = () => backend.requests.filter((u) => u.pathname === '/v1/fuel/stations').length;
    const before = stationCalls();

    await setNumber(page, 'Raio', '3');
    await expect.poll(() => cardNames(page)).toEqual(['Posto Médio', 'Posto Perto']);
    await expect(verdict(page)).toHaveText('Compensa: poupas 1,20 €');
    expect(stationCalls(), 'DGEG list is cached for 30 min').toBe(before);
  });

  test('tapping a station opens turn-by-turn directions', async ({ page, context }) => {
    await context.route('https://www.google.com/**', (r) => r.fulfill({ body: 'maps' }));
    await launch(page);
    const popup = context.waitForEvent('page');
    await stationCards(page).first().click();
    const maps = new URL((await popup).url());
    expect(maps.origin + maps.pathname).toBe('https://www.google.com/maps/dir/');
    expect(maps.searchParams.get('destination')).toMatch(/^38\.79\d+,-9\.1446$/);
  });
});

test.describe('persistence', () => {
  test('profile and discounts survive a restart', async ({ page }) => {
    await launch(page);
    await setNumber(page, 'Abasteço', '12');
    await page.getByRole('button', { name: /Os meus descontos/ }).click();
    await setNumber(page, 'PRIO', '5'); // 1,85 €/L for 12 L now beats the nearest despite the 6 km
    await expect(verdict(page)).toHaveText('Compensa: poupas 0,54 €');

    await page.reload();
    await expect(page.getByLabel('Abasteço', { exact: true })).toHaveValue('12');
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('litro-real.profile.v1') ?? 'null'));
    expect(saved).toEqual({ fuel: 'diesel', litres: 12, consumptionL100: 6, radiusKm: 10, discounts: { PRIO: 0.05 } });
  });

  test('corrupted storage falls back to safe defaults', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('litro-real.profile.v1', '{not json'));
    await launch(page);
    await expect(page.getByLabel('Abasteço', { exact: true })).toHaveValue('40');
    await expect(verdict(page)).toHaveText('Compensa: poupas 2,70 €');
  });

  test('out-of-range stored values are clamped on load', async ({ page }) => {
    await page.addInitScript(() =>
      localStorage.setItem('litro-real.profile.v1', JSON.stringify({ fuel: 'diesel', litres: -5, consumptionL100: 99, radiusKm: 1000, discounts: { prio: 7 } })),
    );
    await launch(page);
    await expect(page.getByLabel('Abasteço', { exact: true })).toHaveValue('1');
    await expect(page.getByLabel('Consumo', { exact: true })).toHaveValue('30');
    await expect(page.getByLabel('Raio', { exact: true })).toHaveValue('40');
  });
});

test.describe('when things go wrong', () => {
  test('location permission denied explains why it is needed', async ({ page, context }) => {
    await context.clearPermissions();
    await page.goto('/');
    await expect(page.getByText('Precisamos da tua localização para encontrar postos perto de ti.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Tentar outra vez' })).toBeVisible();
  });

  test('rate limiting shows a friendly error and retry recovers', async ({ page, backend }) => {
    backend.failures['/v1/fuel/stations'] = 429;
    await page.goto('/');
    await expect(page.getByText('Demasiados pedidos à API Aberta. Tenta daqui a um minuto.')).toBeVisible();

    backend.failures['/v1/fuel/stations'] = undefined;
    await page.getByRole('button', { name: 'Tentar outra vez' }).click();
    await expect(verdict(page)).toHaveText('Compensa: poupas 2,70 €');
  });

  test('API down', async ({ page, backend }) => {
    backend.failures['/v1/geo'] = 502;
    await page.goto('/');
    await expect(page.getByText('API respondeu 502.')).toBeVisible();
  });

  test('routing service down falls back to estimated distances', async ({ page, backend }) => {
    backend.osrmUp = false;
    await launch(page);
    await expect(page.getByText('Serviço de rotas indisponível: distâncias estimadas (linha reta × 1,3).')).toBeVisible();
    await expect(stationCards(page)).toHaveCount(3);
    await expect(stationCards(page).last()).toContainText('mais próximo');
  });

  test('no stations nearby', async ({ page, backend }) => {
    backend.stations.diesel = [];
    await page.goto('/');
    await expect(page.getByText('Sem postos com este combustível num raio de 10 km (os dados DGEG cobrem só o continente).')).toBeVisible();
    await expect(stationCards(page)).toHaveCount(0);
  });

  test('fuel list unavailable still searches with the saved fuel', async ({ page, backend }) => {
    backend.fuelsAvailable = false;
    await launch(page);
    await expect(page.getByRole('button', { name: 'diesel' })).toBeVisible();
    await expect(verdict(page)).toHaveText('Compensa: poupas 2,70 €');
    await expect(page.getByText(/Só metes 20 €/)).toHaveCount(0);
  });
});
