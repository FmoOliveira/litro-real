/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_PROFILE,
  effectivePrice,
  haversineKm,
  rankStations,
  sanitizeProfile,
  type Profile,
  type Station,
} from '../src/savings.ts';

const base: Omit<Station, 'id' | 'brand' | 'pricePerLitre'> = {
  name: 'x', lat: 38.7, lng: -9.1, address: '', municipality: 'Lisboa', updatedAt: '',
};
const st = (id: number, brand: string, price: number, km: number) => ({ ...base, id, name: `S${id}`, brand, pricePerLitre: price, km });
const profile = (p: Partial<Profile> = {}): Profile => ({ fuel: 'diesel', litres: 40, consumptionL100: 6, radiusKm: 10, discounts: {}, ...p });

test('haversine: Lisboa→Porto ≈ 274 km', () => {
  const d = haversineKm(38.7223, -9.1393, 41.1579, -8.6291);
  assert.ok(Math.abs(d - 274) < 3, `got ${d}`);
});

test('discount is per brand, case-insensitive, never below zero', () => {
  assert.equal(effectivePrice({ brand: ' galp ', pricePerLitre: 1.8 }, { GALP: 0.1 }), 1.7);
  assert.equal(effectivePrice({ brand: 'BP', pricePerLitre: 1.8 }, { GALP: 0.1 }), 1.8);
  assert.equal(effectivePrice({ brand: 'BP', pricePerLitre: 0.05 }, { BP: 0.1 }), 0);
});

test('cheaper station far away loses when the detour eats the saving', () => {
  // 2 c/L cheaper, 10 km further: 40 L saves 0.80 €, extra 20 km burns 1.2 L ≈ 2.14 €
  const r = rankStations([st(1, 'A', 1.80, 1), st(2, 'B', 1.78, 11)], profile());
  assert.equal(r[0].id, 1);
  assert.ok(r[0].isNearest);
  assert.ok(r[1].savingVsNearest < 0);
  // break-even: extra detour € / price gap
  const extra = 2 * 11 * 0.06 * 1.78 - 2 * 1 * 0.06 * 1.8;
  assert.ok(Math.abs((r[1].breakEvenLitres ?? 0) - extra / 0.02) < 1e-9);
});

test('cheaper station wins with a big fill and a short detour', () => {
  const r = rankStations([st(1, 'A', 1.90, 0.5), st(2, 'B', 1.70, 3)], profile({ litres: 50 }));
  assert.equal(r[0].id, 2);
  // 50 L × 0.20 = 10 € minus extra round-trip fuel (2×3×0.06×1.70 − 2×0.5×0.06×1.90)
  const expected = 10 - (2 * 3 * 0.06 * 1.7 - 2 * 0.5 * 0.06 * 1.9);
  assert.ok(Math.abs(r[0].savingVsNearest - expected) < 1e-9);
});

test('"só meto 20 €" (12 L) flips the verdict for the same pair', () => {
  const pair = [st(1, 'A', 1.85, 1), st(2, 'B', 1.79, 5)];
  assert.equal(rankStations(pair, profile({ litres: 50 }))[0].id, 2);
  assert.equal(rankStations(pair, profile({ litres: 12 }))[0].id, 1);
});

test('loyalty discount changes the winner', () => {
  const pair = [st(1, 'GALP', 1.85, 1), st(2, 'PRIO', 1.80, 1.5)];
  assert.equal(rankStations(pair, profile())[0].id, 2);
  assert.equal(rankStations(pair, profile({ discounts: { GALP: 0.1 } }))[0].id, 1);
});

test('nearest has zero saving and no break-even; more expensive ones have no break-even', () => {
  const r = rankStations([st(1, 'A', 1.8, 2), st(2, 'B', 1.9, 3)], profile());
  const n = r.find((s) => s.isNearest)!;
  assert.equal(n.id, 1);
  assert.equal(n.savingVsNearest, 0);
  assert.equal(n.breakEvenLitres, null);
  assert.equal(r.find((s) => s.id === 2)!.breakEvenLitres, null);
});

test('empty input', () => {
  assert.deepEqual(rankStations([], profile()), []);
});

test('ties on total cost: the closer station ranks first', () => {
  const r = rankStations([st(1, 'A', 1.8, 3), st(2, 'B', 1.8, 3)], profile());
  assert.deepEqual(r.map((s) => s.id), [1, 2]);
});

test('sanitizeProfile: defaults for garbage input', () => {
  for (const raw of [null, undefined, 'x', 42, [], {}]) assert.deepEqual(sanitizeProfile(raw), DEFAULT_PROFILE);
});

test('sanitizeProfile: clamps out-of-range and non-finite numbers', () => {
  const p = sanitizeProfile({ fuel: 'gasoline_95', litres: 9999, consumptionL100: -1, radiusKm: Number.NaN });
  assert.deepEqual(p, { fuel: 'gasoline_95', litres: 150, consumptionL100: 2, radiusKm: DEFAULT_PROFILE.radiusKm, discounts: {} });
  assert.equal(sanitizeProfile({ litres: '40' }).litres, DEFAULT_PROFILE.litres, 'strings are not numbers');
  assert.equal(sanitizeProfile({ fuel: '' }).fuel, DEFAULT_PROFILE.fuel);
});

test('sanitizeProfile: discounts are upper-cased, capped at 1 €/L, zero/invalid dropped', () => {
  const p = sanitizeProfile({ discounts: { ' galp ': 0.1, bp: 5, prio: 0, repsol: 'x', cepsa: -0.2 } });
  assert.deepEqual(p.discounts, { GALP: 0.1, BP: 1 });
  assert.deepEqual(sanitizeProfile({ discounts: null }).discounts, {});
});
