# Litro Real

**O preço real do litro: vale a pena ir ao posto mais barato, ou o desvio come a poupança?**

Most fuel apps in Portugal sort stations by the posted price. Litro Real ranks the stations around you by the **real cost of filling up**, including the fuel burned getting there and *your* loyalty-card discount. It works from GPS with one tap, and remembers your car and your cards.

```
total = litres × (posted price − your brand discount)
      + round trip road km × consumption × that price
```

It compares each station against the **nearest one** (what you'd do if you didn't bother) and gives a verdict:

| 40 L fill: worth it | 12 L ("só meto 20 €"): not worth it |
|---|---|
| ![worth it](docs/compensa.png) | ![not worth it](docs/nao-compensa.png) |

Both screenshots use the same location (Alvalade, Lisboa), the same day, and real DGEG prices. Going from a 40 L fill to a 12 L fill flips the answer. Each station also shows **"compensa a partir de N L"**: the smallest fill at which the detour pays for itself.

## Why this problem

The demand shows up again and again in Portuguese subreddits:

- *"Porque eu só meto 20€ – como encontrar os combustíveis mais baratos"* (r/portugal, 328 points, 240 comments). These are drivers who fill small amounts, which is exactly where a detour stops paying off.
- *"Onde Abastecer"* launch thread (r/portugal, 562 points) and *"Fiz uma app gratuita para encontrar o combustível mais barato"* (r/portugal, 137 points). The "cheapest station" niche is crowded. What's missing is the decision.
- *"Mais Gasolina tem site novo"* (r/AutoTuga, Jul 2026). The incumbent's relaunch was built around "compensa fazer um desvio?" with real road distances, which validates the need (see prior art below).
- *"Desconto BP Pingo Doce acabou"* (r/portugal, 191 points, 172 comments). Loyalty discounts change which station is actually cheapest, so the posted price isn't enough.

### Prior art, and where Litro Real differs

Mais Gasolina's web calculator [*"Compensa o desvio?"*](https://www.maisgasolina.com/calculadoras/compensa-o-desvio/) (Sep 2026) does the same core detour maths. It also handles en-route detours and stations in Spain. Litro Real's angle is narrower:

- **Zero input on a daily basis.** It's a native app: GPS plus a saved car profile, with no clicking on a map.
- **Your price, not the posted price.** It applies per-brand loyalty discounts (cards, supermarket fuel vouchers).
- **Break-even litres per station.** For example, "compensa a partir de 13 L".
- **Open source, ad-free, and built on open data.**

## Data

- **Prices**: DGEG, via [API Aberta](https://api.apiaberta.pt) `/v1/fuel/stations` and `/v1/fuel/prices` (updated daily at about 07:30)
- **Which districts to query**: API Aberta `/v1/geo/municipalities` (municipality centroids and their district)
- **Road distance**: [OSRM](https://project-osrm.org) table API on OpenStreetMap data. If OSRM is unavailable, the app falls back to straight-line distance × 1.3 and labels the result as estimated.
- **Brand logos**: each brand's own website icon, fetched at runtime through Google's favicon service (`src/brands.ts`). Nothing is bundled. Only the brand domain is sent, never your location. Unlisted brands, and any icon that fails to load, show a coloured monogram instead.

No account, no backend, no tracking. Your settings (fuel, litres, consumption, radius, discounts) stay on the device.

## Run

```bash
npm install
npx expo start          # Expo Go / dev build on a phone, or press w for web
npm run typecheck
npm run lint
```

## Tests

| Command | What it runs |
|---|---|
| `npm test` | Unit tests (Node ≥ 22.18, native TS). `test/savings.test.ts` covers the decision model and profile validation. `test/api.test.ts` covers the API Aberta/OSRM boundary with a stubbed `fetch`: paging, payload validation, caching, 429/5xx/offline errors and the OSRM fallback. |
| `npm run test:e2e` | Playwright simulation of the app. The production web bundle (`expo export`) runs in a mobile Chromium (Pixel 7, pt-PT) with a fake GPS fix in Lisboa and a simulated API Aberta + OSRM backend (`e2e/fixtures.ts`). It covers first launch, the verdict and ranking, 12 L vs 40 L, discounts, fuel and radius changes, persistence and corrupted storage, denied location, rate limiting with retry, routing down, no stations, and map hand-off. Any real network request, console error or page error fails the test. |
| `npm run test:live` | Contract check against the **real** API Aberta and OSRM, through `src/api.ts`. It's opt-in because it needs network and quota. Run it when upstream may have changed. |

CI runs unit tests, typecheck, lint and E2E on every push.

## Code map

- `src/savings.ts`: the pure decision model (effective price, detour cost, ranking vs nearest, break-even litres) and profile validation. Unit tested.
- `src/api.ts`: the I/O boundary. It calls API Aberta and OSRM, validates every payload, serialises paging to stay under the anonymous 30 req/min limit, and caches results for 30 minutes.
- `src/settings.ts`: profile persistence (AsyncStorage), validated on load.
- `App.tsx`: a single screen.

## Known limits

- The detour is modelled as a round trip from where you are. A station on your way home actually costs less than shown.
- Mainland only: DGEG doesn't publish Azores or Madeira prices.
- The public OSRM server is a demo service with a fair-use policy. Scaling up needs a self-hosted OSRM or a paid routing API.
- Time cost is ignored. The verdict only says "compensa" when the saving is at least 0.50 €.

## Verification notes on the original API Aberta write-up

Before building, every endpoint in the brief this project started from was called on 2026-12-14:

- **Confirmed**: the anonymous limit is 30 req/min (`x-ratelimit-limit: 30`). All connectors listed in the brief respond.
- **Wrong field names in the reference Python**:
  - BASE contracts return `awarded: "NIF - Nome"` and `value`, not `supplier_nif`/`price`. The auditor would therefore mark every NIF `UNKNOWN` and flag nothing.
  - CEME tariffs use `price_per_kwh_eur`, so the code silently fell back to a hard-coded 0.45 €/kWh.
  - NIF lookups return `vat_active`, not `valid`.
- **Wrong fuel parameter**: `/v1/fuel/cheapest?fuel_type=…` returns HTTP 400. The parameter is `fuel=diesel`, `gasoline_95`, and so on. Because of this, the reference `evaluate_arbitrage()` crashes.
- **Zero OMIE prices**: `price or 85.0` turns a real 0 €/MWh OMIE price into 85 €/MWh. Zero prices are common in spring.
- **PRR data**: `/v1/prr/projects` is component-level (`C01`…) with no beneficiary NIF, so the "dual public funding" join can't work.
- **Stale SNS data**: `/v1/sns/cirurgia_tmrg/latest` returns data from period `2018-01`, so "Problem 5" can't be solved with this feed.
- **Wrong threshold window**: the CCP limit on repeat direct awards (art. 113.º n.º 2) covers the current plus the two previous economic years, not a rolling 365-day window.
- **MCP package**: `@apiaberta/mcp` is not published on npm.

## License

MIT
