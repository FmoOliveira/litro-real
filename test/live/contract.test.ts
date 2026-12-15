/// <reference types="node" />
// Contract check against the REAL upstream services (API Aberta + OSRM). Not part of `npm test`:
// it needs network and spends ~6 of the 30 anonymous requests/minute. Run: `npm run test:live`.
// It goes through the app's own api.ts, so a renamed or removed upstream field fails here first.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { districtsNear, fetchFuels, stationsNear, withRoadDistance } from '../../src/api.ts';

const ALVALADE = { lat: 38.7533, lng: -9.1446 };

test('DGEG fuels via API Aberta', async () => {
  const fuels = await fetchFuels();
  const diesel = fuels.find((f) => f.slug === 'diesel');
  assert.ok(diesel, `diesel missing from ${fuels.map((f) => f.slug)}`);
  assert.ok(diesel.avgPrice! > 0.5 && diesel.avgPrice! < 5, `implausible avg price ${diesel.avgPrice}`);
  assert.match(diesel.date, /^\d{4}-\d{2}-\d{2}$/);
});

test('municipality centroids map Lisboa to its district', async () => {
  assert.ok((await districtsNear(ALVALADE.lat, ALVALADE.lng, 10)).includes('Lisboa'));
});

test('nearby diesel stations, with road distances', async () => {
  const stations = await stationsNear('diesel', ALVALADE.lat, ALVALADE.lng, 5);
  assert.ok(stations.length >= 5, `only ${stations.length} stations within 5 km of Alvalade`);
  for (const s of stations) {
    assert.ok(s.pricePerLitre > 0.5 && s.pricePerLitre < 5, `${s.name}: ${s.pricePerLitre}`);
    assert.ok(s.brand && s.name, 'brand and name present');
  }
  const { stations: routed, estimated } = await withRoadDistance(ALVALADE.lat, ALVALADE.lng, stations.slice(0, 5));
  if (estimated) console.warn('OSRM unavailable: distances were estimated');
  assert.ok(routed.length > 0);
  for (const s of routed) assert.ok(s.km > 0 && s.km < 20, `${s.name}: ${s.km} km`);
});
