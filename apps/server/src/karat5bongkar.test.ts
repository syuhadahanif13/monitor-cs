// Minimum karat bought: 6K normally; 5K only after the piece was taken apart and tested again (XRF 2), as a service to
// the customer. Below that (or 5K before taking it apart) the item has no price, so the transaction cannot go on.
import assert from 'node:assert/strict';
import test from 'node:test';

test('karat 5 diterima hanya setelah dibongkar dan uji XRF 2', async () => {
  const { hargaItem, karatMinTerima, KARAT_MIN_TERIMA, KARAT_MIN_SETELAH_BONGKAR } = await import('@rajaemas/shared');
  assert.equal(KARAT_MIN_TERIMA, 6);
  assert.equal(KARAT_MIN_SETELAH_BONGKAR, 5);
  const tx = {
    hargaMurni: 2_000_000,
    hargaTabel: { sumber: 'uji', diperbarui: '', diambil: '', wilayahKarat: { id: 'w', nama: 'U' }, karat: { 'K24*': 1_400_000, K6: 300_000, K5: 250_000 }, wilayahBeli: { id: 'b', nama: 'U' }, lm: {} },
  } as any;
  const x = (au: number, setelahBongkar = false, i = 0) => ({ id: `x${i}${setelahBongkar ? 'b' : ''}`, au, setelahBongkar });
  const fase = (xrf: any[], bongkar: 'setuju' | 'tolak' | null = null) =>
    ({ berat: 5, beratSumber: 'manual', beratFoto: null, nonEmas: 0, foto: null, xrf, airs: [], bongkar: bongkar && { status: bongkar, at: '' } }) as any;
  const kosong = fase([]);
  const perhiasan = (awal: any) => ({ jenis: 'Perhiasan', produkLm: null, awal, validasi: kosong }) as any;

  // 6K: bought normally, before or without taking it apart
  const k6 = fase([x(25.5)]);
  assert.deepEqual(hargaItem(tx, perhiasan(k6), k6), { kelas: 'K6', perGram: 300_000 });

  // 5K on XRF 1 (before taking it apart): no price yet
  const k5awal = fase([x(22.0)]);
  const h1 = hargaItem(tx, perhiasan(k5awal), k5awal);
  assert.equal(h1.perGram, null);
  assert.match(h1.kelas!, /^K5 .*dibongkar/);
  assert.equal(karatMinTerima(perhiasan(k5awal), k5awal), 6);

  // agreed to take it apart but no XRF 2 yet: still no price
  const setujuTanpaXrf2 = fase([x(22.0)], 'setuju');
  assert.equal(hargaItem(tx, perhiasan(setujuTanpaXrf2), setujuTanpaXrf2).perGram, null);

  // XRF 2 after taking it apart reads 5K: bought at K5
  const k5bongkar = fase([x(30.0), x(22.5, true, 1)], 'setuju');
  assert.equal(karatMinTerima(perhiasan(k5bongkar), k5bongkar), 5);
  assert.deepEqual(hargaItem(tx, perhiasan(k5bongkar), k5bongkar), { kelas: 'K5', perGram: 250_000 });

  // validasi phase of that item (re-measured, no take-apart of its own): still 5K allowed, from the first check
  const validasi = fase([x(22.5)]);
  assert.deepEqual(hargaItem(tx, perhiasan(k5bongkar), validasi), { kelas: 'K5', perGram: 250_000 });

  // below 5K: never bought, even after taking it apart
  const k4 = fase([x(30.0), x(18.0, true, 1)], 'setuju');
  assert.deepEqual(hargaItem(tx, perhiasan(k4), k4), { kelas: null, perGram: null });

  // not jewellery (never taken apart): 6K minimum
  const koin = fase([x(22.0)]);
  assert.equal(hargaItem(tx, { jenis: 'Koin', produkLm: null, awal: koin } as any, koin).perGram, null);
});
