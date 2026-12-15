/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { brandLogoUrl, brandMonogram } from '../src/brands.ts';

test('known brands map to their site icon, matched like discount keys', () => {
  assert.equal(brandLogoUrl('GALP'), 'https://www.google.com/s2/favicons?sz=64&domain=galp.com');
  assert.equal(brandLogoUrl(' Oz Energia '), 'https://www.google.com/s2/favicons?sz=64&domain=ozenergia.pt');
  assert.equal(brandLogoUrl('pingo doce'), brandLogoUrl('PINGO DOCE'));
  assert.equal(brandLogoUrl('CEPSA'), brandLogoUrl('MOEVE'), 'Cepsa is now Moeve');
});

test('unknown or generic brands have no logo', () => {
  for (const b of ['Genérico', 'NOVA', '', 'PETROVAZ', 'INTERMARCHÉ', 'REPSOL']) assert.equal(brandLogoUrl(b), null);
});

test('monogram: two initials for multi-word names, two letters otherwise, stable colour', () => {
  assert.equal(brandMonogram('Pingo Doce').initials, 'PD');
  assert.equal(brandMonogram("CIDADE N'ALDEIA").initials, 'CN');
  assert.equal(brandMonogram('Genérico').initials, 'GE');
  assert.equal(brandMonogram('G3 - Go Green Gas').initials, 'GG');
  assert.equal(brandMonogram('').initials, '?');
  assert.equal(brandMonogram('nova').color, brandMonogram(' NOVA ').color);
  assert.match(brandMonogram('NOVA').color, /^#[0-9A-F]{6}$/);
});
