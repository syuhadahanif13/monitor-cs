// SNI 8880:2025 karat bands and cap codes from a measured gold content (packages/shared), as in the Raja Emas training
// cheatsheet (Standard Cap Kode).
import assert from 'node:assert/strict';
import test from 'node:test';
import { karat, karatRange, kelasKarat, kodeSni, teksSni, turunSatuKarat } from '@rajaemas/shared';

test('kode SNI 8880:2025: karat dan cap kode dari kadar terukur', () => {
  for (const [kadar, k, kode] of [
    [99.99, 24, null],
    [99.9, 24, null],
    [99.89, 23, null], // 99,00–99,89% is K23, not K24
    [95.83, 23, null],
    [95.82, 22, null],
    [91.67, 22, null],
    [91.66, 21, '916'],
    [87.5, 21, '916'],
    [87.49, 20, '875'],
    [83.33, 20, '875'],
    [79.17, 19, '833'],
    [79.16, 18, null],
    [75, 18, null],
    [74.99, 17, '750'],
    [70.83, 17, '750'],
    [70.82, 16, '700'],
    [66.67, 16, '700'],
    [54.16, 13, null],
    [41.66, 9, '420'],
    [37.5, 9, '420'],
    [33.33, 8, '375'],
    [25, 6, '300'],
  ] as const) {
    assert.equal(karat(kadar), k, `karat ${kadar}`);
    assert.equal(kodeSni(kadar)?.kode, kode, `kode ${kadar}`);
  }
  assert.equal(kodeSni(24.99), null);
  assert.equal(kodeSni(null), null);
  assert.equal(teksSni(99.99), 'Emas murni (24K)');
  assert.equal(teksSni(99.95), '24K');
  assert.equal(teksSni(72), '750 (17K)');
  assert.equal(teksSni(76), '18K');
  assert.equal(teksSni(20), 'di bawah 6K');
  assert.deepEqual(karatRange(17), [70.83, 74.99]);
  assert.deepEqual(karatRange(23), [95.83, 99.89]);
  assert.deepEqual(karatRange(24), [99.9, 100]);
  // price class follows the same bands; turun 1 karat lands on the band floor
  assert.equal(kelasKarat(95.83), 'K23');
  assert.equal(kelasKarat(70.83), 'K17');
  assert.equal(turunSatuKarat(76), 70.83);
});
