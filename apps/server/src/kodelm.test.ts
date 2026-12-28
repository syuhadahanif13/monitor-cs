// Jual of a logam mulia: checked by its code (serial number, weight printed on the bar, photo of the code) instead of
// XRF, scale and water scale; the kadar counts as fine gold and the price is the LM product's. Cek Emas still tests.
// Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const PIN = '123456';
process.env.DATABASE_URL = TEST_DATABASE_URL ?? '';
process.env.APP_SECRET = 'test-secret';
process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
for (const k of ['WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'IDV_API_KEY', 'BANK_API_CO_ID_KEY', 'EZMETERAI_API_KEY', 'ANTRIAN_WEBHOOK_URL']) process.env[k] = '';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('jual logam mulia: cek kode LM tanpa XRF dan timbangan', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, pool, q } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { routes } = await import('./routes.ts');
  const { loadTx } = await import('./txview.ts');
  const { hargaItem, itemBeres, kadarAcuan, labelAcuan, nilaiEmasTx, LM_KADAR_KODE } = await import('@rajaemas/shared');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  await applySchema();
  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await app.register(websocket);
  await app.register(routes);
  await app.ready();

  const x = randomUUID().slice(0, 8);
  const branch = await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1, $2, 2000000) RETURNING id`, [`KL-${x}`, `Cabang LM ${x}`]);
  await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,'cs') RETURNING id`, [branch.id, `CS ${x}`, `kl-${x}`, hashPin(PIN)]);
  const tok = (await app.inject({ method: 'POST', url: '/api/login', payload: { username: `kl-${x}`, pin: PIN } })).json().token as string;
  const csId = (await one('SELECT id FROM staff WHERE username = $1', [`kl-${x}`])).id;
  const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
    const r = await app.inject({ method, url, headers: { authorization: `Bearer ${tok}` }, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() };
  };
  const hargaTabel = { wilayahKarat: { id: 'w', nama: 'Uji' }, karat: { 'K24*': 1_400_000 }, wilayahBeli: { id: 'b', nama: 'Uji' }, lm: { 'LM ANTAM BARU': 1_500_000 } };
  let n = 0;
  const mulai = async (jenis: 'jual' | 'cek') => {
    const c = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, $2, $3, $4) RETURNING id`, [branch.id, `Counter ${++n}`, randomUUID(), randomUUID()]);
    const tx = await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, harga_tabel, jenis, step, status)
       VALUES ($1,$2,$3,$4,$5,2000000,$6,$7,'cek','aktif') RETURNING id`,
      [`KL/${n}/${x}`, branch.id, c.id, csId, JSON.stringify({ nama: 'BUDI UJI', nik: '3201010101010009', hp: '081234567890' }), JSON.stringify(hargaTabel), jenis],
    );
    await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx.id, c.id]);
    const it = await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code, produk_lm) VALUES ($1, 1, 'Logam mulia', 'Antam', $2, 'LM ANTAM BARU') RETURNING id`, [tx.id, `KL${x}${n}`]);
    return { id: tx.id as string, item: it.id as string };
  };

  const a = await mulai('jual');
  // brand and condition first
  assert.match((await call('POST', `/api/tx/${a.id}/step`, { step: 'persetujuan' })).body.error, /pilih merek dan kondisi/);
  assert.match((await call('POST', `/api/items/${a.item}/kode-lm`, { serial: 'ABC123', berat: 5, image: PNG })).body.error, /merek dan kondisi/);
  assert.match((await call('POST', `/api/items/${a.item}/lm-info`, { merek: 'emas' })).body.error, /Merek LM/);
  assert.equal((await call('POST', `/api/items/${a.item}/lm-info`, { merek: 'antam', kondisi: 'bagus' })).status, 200);
  // nothing measured: the code is what is missing, not XRF
  assert.match((await call('POST', `/api/tx/${a.id}/step`, { step: 'persetujuan' })).body.error, /catat kode LM/);
  assert.match((await call('POST', `/api/items/${a.item}/kode-lm`, { serial: 'X', berat: 5, image: PNG })).body.error, /Nomor seri/);
  assert.match((await call('POST', `/api/items/${a.item}/kode-lm`, { serial: 'abc 123', berat: 0, image: PNG })).body.error, /berat/);
  assert.match((await call('POST', `/api/items/${a.item}/kode-lm`, { serial: 'abc 123', berat: 5 })).body.error, /Foto kode LM/);
  assert.equal((await call('POST', `/api/items/${a.item}/kode-lm`, { serial: 'abc 123', berat: 5, image: PNG })).status, 200);
  let tx = (await loadTx(a.id))!;
  let it = tx.items[0];
  assert.equal(it.awal.acuan?.sumber, 'lm');
  assert.equal(it.awal.acuan?.sumber === 'lm' && it.awal.acuan.serial, 'ABC123');
  assert.ok(it.awal.acuan?.sumber === 'lm' && it.awal.acuan.foto?.includes('/lm/'), 'foto kode LM sebagai URL');
  assert.equal(it.awal.berat, 5);
  assert.equal(it.awal.beratSumber, 'manual');
  assert.ok(it.awal.foto, 'foto kode juga menjadi foto barang');
  assert.equal(it.reportUrl, null, 'tanpa laporan XRF');
  assert.equal(kadarAcuan(it.awal), LM_KADAR_KODE);
  assert.equal(labelAcuan(it.awal), 'Kode LM ABC123');
  assert.deepEqual(hargaItem(tx, it, it.awal), { kelas: 'LM ANTAM BARU', perGram: 1_500_000 });
  assert.equal(nilaiEmasTx(tx, 'final'), 7_500_000);
  assert.ok(itemBeres(it, 'awal') && itemBeres(it, 'validasi'), 'selesai, tidak diukur ulang di Validasi');
  // the weight changes, the photo stays
  assert.equal((await call('POST', `/api/items/${a.item}/kode-lm`, { serial: 'ABC123', berat: 10 })).status, 200);
  tx = (await loadTx(a.id))!;
  it = tx.items[0];
  assert.equal(it.awal.berat, 10);
  assert.ok(it.awal.acuan?.sumber === 'lm' && it.awal.acuan.foto);
  // no XRF, no water scale needed
  const ok = await call('POST', `/api/tx/${a.id}/step`, { step: 'persetujuan' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.match((await call('POST', `/api/items/${a.item}/kode-lm`, { serial: 'ABC123', berat: 5 })).body.error, /saat cek emas/, 'terkunci setelah cek');
  const aksi = (await q(`SELECT action FROM audit_log WHERE tx_id = $1 AND action LIKE 'item.kode_lm%' ORDER BY id`, [a.id])).map((r: any) => r.action);
  assert.deepEqual(aksi, ['item.kode_lm', 'item.kode_lm']);

  // taken back: the item needs its code again
  const b = await mulai('jual');
  await call('POST', `/api/items/${b.item}/lm-info`, { merek: 'antam', kondisi: 'bagus' });
  await call('POST', `/api/items/${b.item}/kode-lm`, { serial: 'DEF456', berat: 5, image: PNG });
  assert.equal((await call('POST', `/api/items/${b.item}/kode-lm`, { hapus: true })).status, 200);
  it = (await loadTx(b.id))!.items[0];
  assert.equal(it.awal.acuan, null);
  assert.equal(it.awal.berat, null);
  assert.match((await call('POST', `/api/tx/${b.id}/step`, { step: 'persetujuan' })).body.error, /catat kode LM/);

  // Cek Emas still tests the bar
  const c = await mulai('cek');
  assert.match((await call('POST', `/api/items/${c.item}/kode-lm`, { serial: 'GHI789', berat: 5, image: PNG })).body.error, /transaksi jual/);
  assert.match((await call('POST', `/api/items/${c.item}/lm-info`, { merek: 'antam', kondisi: 'bagus' })).body.error, /transaksi jual/);

  // LM REI: tested with XRF and the water scale, serial number required; no code check
  const d = await mulai('jual');
  assert.equal((await call('POST', `/api/items/${d.item}/lm-info`, { merek: 'rei', kondisi: 'bagus' })).status, 200);
  assert.match((await call('POST', `/api/items/${d.item}/kode-lm`, { serial: 'REI1', berat: 5, image: PNG })).body.error, /diuji XRF/);
  assert.match((await call('POST', `/api/tx/${d.id}/step`, { step: 'persetujuan' })).body.error, /nomor seri LM Raja Emas/);
  assert.equal((await call('POST', `/api/items/${d.item}/lm-info`, { serial: 'rei 777' })).status, 200);
  assert.match((await call('POST', `/api/tx/${d.id}/step`, { step: 'persetujuan' })).body.error, /berat belum ditetapkan|hasil XRF/);
  it = (await loadTx(d.id))!.items[0];
  assert.deepEqual([it.lmMerek, it.lmKondisi, it.lmSerial], ['rei', 'bagus', 'REI777']);

  // an ANTAM checked by code turns out damaged: the code no longer counts, it has to be tested
  const e = await mulai('jual');
  await call('POST', `/api/items/${e.item}/lm-info`, { merek: 'antam', kondisi: 'bagus' });
  await call('POST', `/api/items/${e.item}/kode-lm`, { serial: 'ANT1', berat: 5, image: PNG });
  assert.equal((await call('POST', `/api/items/${e.item}/lm-info`, { kondisi: 'rusak' })).status, 200);
  it = (await loadTx(e.id))!.items[0];
  assert.equal(it.awal.acuan ?? null, null);
  assert.equal(it.awal.berat, null);
  assert.match((await call('POST', `/api/tx/${e.id}/step`, { step: 'persetujuan' })).body.error, /berat belum ditetapkan|hasil XRF/);
  const audit = await one(`SELECT data FROM audit_log WHERE tx_id = $1 AND action = 'item.lm_info' ORDER BY id DESC LIMIT 1`, [e.id]);
  assert.equal(audit.data.kodeDihapus, true);
});

test('harga logam mulia per merek dan kondisi (pelatihan REI)', async () => {
  const { hargaItem } = await import('@rajaemas/shared');
  const t = { hargaMurni: 2_000_000, hargaTabel: { sumber: 'uji', diperbarui: '', diambil: '', wilayahKarat: { id: 'w', nama: 'U' }, karat: { 'K24*': 1_400_000, 'K23': 1_300_000 }, wilayahBeli: { id: 'b', nama: 'U' }, lm: { 'LM ANTAM BARU': 1_500_000 } } };
  const p = (xrf: number[], air?: number) => ({
    berat: 5, beratSumber: 'manual', beratFoto: null, nonEmas: 0, foto: null,
    xrf: xrf.map((au, i) => ({ id: `x${i}`, au })),
    airs: air == null ? [] : [{ id: 'a', beratUdara: null, beratAir: null, densitas: null, kadar: air, karat: null, kadarDari: 'alat', sumber: 'manual' }],
    acuan: air == null ? undefined : { sumber: 'air', id: 'a' },
  }) as any;
  const lm = (lmMerek: string, lmKondisi: string) => ({ jenis: 'Logam mulia', produkLm: 'LM ANTAM BARU', lmMerek, lmKondisi }) as any;
  // other brand in good condition: K24* + Rp10.000
  assert.deepEqual(hargaItem(t as any, lm('lain', 'bagus'), p([99.99])), { kelas: 'K24* + Rp10.000 (LM brand lain)', perGram: 1_410_000 });
  // ANTAM in good condition: its product
  assert.equal(hargaItem(t as any, lm('antam', 'bagus'), p([99.99])).perGram, 1_500_000);
  // damaged: by XRF and water scale
  assert.equal(hargaItem(t as any, lm('antam', 'rusak'), p([99.99, 99.99], 99.99)).perGram, 1_410_000);
  assert.deepEqual(hargaItem(t as any, lm('lain', 'rusak'), p([99.95], 99.7)), { kelas: 'LM rusak: K24* (konfirmasi Leader Area)', perGram: 1_400_000 });
  assert.equal(hargaItem(t as any, lm('antam', 'rusak'), p([99.95], 99.4)).perGram, 1_300_000, 'timbangan air ≤ 99,5%: K23');
  assert.equal(hargaItem(t as any, lm('lain', 'rusak'), p([99.85], 99.8)).kelas, 'LM rusak: K23 (konfirmasi Leader Area)');
  // LM REI: its product, as before
  assert.equal(hargaItem(t as any, lm('rei', 'rusak'), p([99.99], 99.99)).perGram, 1_500_000);
});
