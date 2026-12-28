// Uji XRF yang berjalan di proses lain (produksi menjalankan banyak proses): selama hasil alat terus masuk, setiap
// proses tetap tahu counter mana yang menguji, tidak hanya proses yang memulainya. Tanpa database.
import assert from 'node:assert/strict';
import test from 'node:test';

process.env.REDIS_URL = '';

test('uji XRF dari proses lain tetap dikenali selama hasil alat masuk', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const { terimaUji } = await import('./backplane.ts');
  const { xrfInUse, xrfReadingCounter } = await import('./realtime.ts');
  const menit = (n: number) => t.mock.timers.tick(n * 60_000);
  const cabang = 'cabang-uji';
  const counter = 'counter-5';

  // CS presses "Mulai uji XRF": the test starts on another process
  terimaUji({ o: 'proses-lain', t: 'xrf_run', counterId: counter, run: { itemId: 'i1', phase: 'awal', branchId: cabang, startedAt: Date.now() } });
  assert.equal(xrfInUse(cabang)?.counterId, counter);

  // readings keep arriving (each received by some process): the test stays known here past 5 minutes
  for (let i = 0; i < 4; i++) {
    menit(3);
    terimaUji({ o: 'proses-lain', t: 'xrf_touch', counterId: counter });
  }
  assert.equal(xrfInUse(cabang)?.counterId, counter, '12 menit dengan bacaan: masih menguji');
  assert.equal(xrfReadingCounter(cabang), counter);

  // no readings any more: forgotten after the idle time, late readings still go to that counter for a while
  menit(6);
  assert.equal(xrfInUse(cabang), null);
  assert.equal(xrfReadingCounter(cabang), counter, 'bacaan susulan');
  menit(3);
  assert.equal(xrfReadingCounter(cabang), null);
});
