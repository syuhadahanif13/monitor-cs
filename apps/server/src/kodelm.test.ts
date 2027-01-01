// Jual of a logam mulia (since 29 Dec 2026): good condition (every brand) → XRF 3 titik only, priced by its product;
// damaged → the jewellery flow, priced per gram by its karat class. Bars checked by their code before keep it.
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

test('jual logam mulia: bagus XRF 3 titik, rusak seperti perhiasan, kode LM lama tetap', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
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
      [`KL/${n}/${x}`, branch.id, c.id, csId, JSON.stringify({ nama: 'BUDI UJI', nik: '3201010101010009', hp: '081234567890', tglLahir: '01-01-1980' }), JSON.stringify(hargaTabel), jenis],
    );
    await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx.id, c.id]);
    const it = await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code, produk_lm) VALUES ($1, 1, 'Logam mulia', 'Antam', $2, 'LM ANTAM BARU') RETURNING id`, [tx.id, `KL${x}${n}`]);
    return { id: tx.id as string, item: it.id as string };
  };

  const ukur = async (item: string, au: number[], berat = 5) => {
    await q('UPDATE items SET awal_berat = $1, awal_berat_src = $2 WHERE id = $3', [berat, 'manual', item]);
    const r = await one('SELECT t.counter_id FROM items i JOIN transactions t ON t.id = i.tx_id WHERE i.id = $1', [item]);
    for (const v of au)
      await q(
        `INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, method, measured_at, row_hash) VALUES ($1,$2,'awal',$3,'{}','UJI',now(),$4)`,
        [r.counter_id, item, v, 'uji:' + randomUUID()],
      );
  };

  // brand and condition first
  const a = await mulai('jual');
  assert.match((await call('POST', `/api/tx/${a.id}/step`, { step: 'persetujuan' })).body.error, /pilih merek dan kondisi/);
  assert.match((await call('POST', `/api/items/${a.item}/kode-lm`, { serial: 'ABC123', berat: 5, image: PNG })).body.error, /merek dan kondisi/);
  assert.match((await call('POST', `/api/items/${a.item}/lm-info`, { merek: 'emas' })).body.error, /Merek LM/);
  assert.equal((await call('POST', `/api/items/${a.item}/lm-info`, { merek: 'antam', kondisi: 'bagus' })).status, 200);
  // good condition (every brand, since 29 Dec 2026): XRF 3 titik only, no code check and no water scale
  assert.match((await call('POST', `/api/items/${a.item}/kode-lm`, { serial: 'ABC123', berat: 5, image: PNG })).body.error, /diuji dengan XRF/);
  assert.match((await call('POST', `/api/tx/${a.id}/step`, { step: 'persetujuan' })).body.error, /berat belum ditetapkan/);
  await ukur(a.item, [99.99, 99.98]);
  assert.match((await call('POST', `/api/tx/${a.id}/step`, { step: 'persetujuan' })).body.error, /belum 3 titik/);
  let tx = (await loadTx(a.id))!;
  let it = tx.items[0];
  assert.equal(itemBeres(it, 'awal'), false);
  await ukur(a.item, [99.97]);
  tx = (await loadTx(a.id))!;
  it = tx.items[0];
  assert.ok(itemBeres(it, 'awal'), 'XRF 3 titik cukup, tanpa timbangan air');
  assert.deepEqual(hargaItem(tx, it, it.awal), { kelas: 'LM ANTAM BARU', perGram: 1_500_000 });
  assert.equal(nilaiEmasTx(tx, 'final'), 7_500_000);
  const ok = await call('POST', `/api/tx/${a.id}/step`, { step: 'persetujuan' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));

  // a bar checked by its code before the rule keeps it, and it may still be taken back
  const b = await mulai('jual');
  await call('POST', `/api/items/${b.item}/lm-info`, { merek: 'antam', kondisi: 'bagus' });
  await q(`UPDATE items SET awal_acuan = $1, awal_berat = 5, awal_berat_src = 'manual' WHERE id = $2`, [JSON.stringify({ sumber: 'lm', serial: 'DEF456', foto: null }), b.item]);
  tx = (await loadTx(b.id))!;
  it = tx.items[0];
  assert.equal(kadarAcuan(it.awal), LM_KADAR_KODE);
  assert.equal(labelAcuan(it.awal), 'Kode LM DEF456');
  assert.ok(itemBeres(it, 'awal') && itemBeres(it, 'validasi'));
  assert.equal((await call('POST', `/api/items/${b.item}/lm-info`, { serial: 'ANT-001' })).status, 200);
  assert.equal((await loadTx(b.id))!.items[0].awal.acuan?.sumber, 'lm', 'kode tetap bila merek dan kondisi tidak berubah');
  assert.equal((await call('POST', `/api/items/${b.item}/kode-lm`, { hapus: true })).status, 200);
  it = (await loadTx(b.id))!.items[0];
  assert.equal(it.awal.acuan, null);
  assert.equal(it.awal.berat, null);

  // Cek Emas still tests the bar
  const c = await mulai('cek');
  assert.match((await call('POST', `/api/items/${c.item}/kode-lm`, { serial: 'GHI789', berat: 5, image: PNG })).body.error, /transaksi jual/);
  assert.match((await call('POST', `/api/items/${c.item}/lm-info`, { merek: 'antam', kondisi: 'bagus' })).body.error, /transaksi jual/);

  // LM REI: serial number required (checked against the invoice)
  const d = await mulai('jual');
  assert.equal((await call('POST', `/api/items/${d.item}/lm-info`, { merek: 'rei', kondisi: 'bagus' })).status, 200);
  assert.match((await call('POST', `/api/tx/${d.id}/step`, { step: 'persetujuan' })).body.error, /nomor seri LM Raja Emas/);
  assert.equal((await call('POST', `/api/items/${d.item}/lm-info`, { serial: 'rei 777' })).status, 200);
  it = (await loadTx(d.id))!.items[0];
  assert.deepEqual([it.lmMerek, it.lmKondisi, it.lmSerial], ['rei', 'bagus', 'REI777']);

  // damaged (every brand): the jewellery flow — XRF 1 (5 titik), the customer agrees to take it apart, XRF 2, water scale
  const e = await mulai('jual');
  await call('POST', `/api/items/${e.item}/lm-info`, { merek: 'antam', kondisi: 'rusak' });
  await ukur(e.item, [96, 96, 96]);
  assert.match((await call('POST', `/api/tx/${e.id}/step`, { step: 'persetujuan' })).body.error, /uji XRF pertama belum 5 titik/);
  await ukur(e.item, [96, 96]);
  assert.match((await call('POST', `/api/tx/${e.id}/step`, { step: 'persetujuan' })).body.error, /persetujuan bongkar/);
  assert.match((await call('POST', `/api/items/${e.item}/bongkar-foto`, { image: PNG })).body.error, /persetujuan pelanggan/);
  // the customer agreed on the tablet: the bar is taken out of its packaging and photographed before XRF 2
  await q(`UPDATE items SET awal_bongkar = $1 WHERE id = $2`, [JSON.stringify({ status: 'setuju', at: new Date().toISOString() }), e.item]);
  assert.match((await call('POST', `/api/tx/${e.id}/step`, { step: 'persetujuan' })).body.error, /foto logam mulia setelah dilepas dari kemasan belum ada/);
  assert.match((await call('POST', `/api/items/${e.item}/xrf-run`, { phase: 'awal', on: true })).body.error, /Foto logam mulia setelah dilepas dari kemasan dulu/);
  assert.equal((await call('POST', `/api/items/${e.item}/bongkar-foto`, { image: PNG })).status, 200);
  it = (await loadTx(e.id))!.items[0];
  assert.ok(it.awal.bongkar?.foto?.includes('/bongkar/'), 'foto sebagai URL');
  assert.equal(it.awal.bongkar?.fotoOleh, `CS ${x}`);
  assert.equal((await call('POST', `/api/items/${e.item}/xrf-run`, { phase: 'awal', on: true })).status, 200);
  await call('POST', `/api/items/${e.item}/xrf-run`, { phase: 'awal', on: false });
  assert.match((await call('POST', `/api/tx/${e.id}/step`, { step: 'persetujuan' })).body.error, /uji XRF kedua/);
  // an unknown brand is split open too
  const g = await mulai('jual');
  assert.equal((await call('POST', `/api/items/${g.item}/lm-info`, { merek: 'tidak_dikenal', kondisi: 'rusak' })).status, 200);
  await ukur(g.item, [90, 90, 90, 90, 90]);
  await q(`UPDATE items SET awal_bongkar = $1 WHERE id = $2`, [JSON.stringify({ status: 'setuju', at: new Date().toISOString() }), g.item]);
  assert.match((await call('POST', `/api/tx/${g.id}/step`, { step: 'persetujuan' })).body.error, /dilepas dari kemasan dan dibelah/);
  // a good bar has no opening photo
  assert.match((await call('POST', `/api/items/${a.item}/bongkar-foto`, { image: PNG })).body.error, /hanya untuk logam mulia rusak|saat cek emas/);
  // a code recorded before goes when the condition changes to damaged
  const f = await mulai('jual');
  await call('POST', `/api/items/${f.item}/lm-info`, { merek: 'antam', kondisi: 'bagus' });
  await q(`UPDATE items SET awal_acuan = $1, awal_berat = 5 WHERE id = $2`, [JSON.stringify({ sumber: 'lm', serial: 'ANT1', foto: null }), f.item]);
  assert.equal((await call('POST', `/api/items/${f.item}/lm-info`, { kondisi: 'rusak' })).status, 200);
  it = (await loadTx(f.id))!.items[0];
  assert.equal(it.awal.acuan ?? null, null);
  assert.equal(it.awal.berat, null);
  const audit = await one(`SELECT data FROM audit_log WHERE tx_id = $1 AND action = 'item.lm_info' ORDER BY id DESC LIMIT 1`, [f.id]);
  assert.equal(audit.data.kodeDihapus, true);
});

test('alur cek logam mulia di jual: bagus XRF 3 titik, rusak seperti perhiasan', async () => {
  const { jenisAlur, perluBongkar, wajibAir, xrfMin, JENIS_LM_BAGUS } = await import('@rajaemas/shared');
  assert.equal(jenisAlur({ jenis: 'Logam mulia', lmKondisi: 'bagus' }), JENIS_LM_BAGUS);
  assert.equal(xrfMin('awal', JENIS_LM_BAGUS), 3);
  assert.equal(wajibAir(JENIS_LM_BAGUS), false);
  assert.equal(perluBongkar(JENIS_LM_BAGUS, 'awal'), false);
  assert.equal(jenisAlur({ jenis: 'Logam mulia', lmKondisi: 'rusak' }), 'LM rusak');
  assert.equal(perluBongkar(jenisAlur({ jenis: 'Logam mulia', lmKondisi: 'rusak' }), 'awal'), true);
  const { perluFotoBongkar, itemSelesai, tindakanLmRusak } = await import('@rajaemas/shared');
  assert.equal(perluFotoBongkar('LM rusak'), true);
  assert.equal(perluFotoBongkar('Perhiasan'), false);
  assert.equal(tindakanLmRusak('antam'), 'dilepas dari kemasan');
  assert.equal(tindakanLmRusak('tidak_dikenal'), 'dilepas dari kemasan dan dibelah');
  // damaged bar: done only with the photo after opening it
  const xs = [...[96, 96, 96, 96, 96].map((au, i) => ({ id: `a${i}`, au })), { id: 'b1', au: 95.9, setelahBongkar: true }];
  const ph: any = { berat: 5, beratSumber: 'manual', beratFoto: null, nonEmas: 0, foto: null, xrf: xs, airs: [], airLewat: { at: '', oleh: 'x', alasan: 'uji' }, bongkar: { status: 'setuju', at: '' } };
  assert.equal(itemSelesai(ph, 'awal', 'LM rusak'), false);
  assert.equal(itemSelesai({ ...ph, bongkar: { ...ph.bongkar, foto: '/files/x.jpg' } }, 'awal', 'LM rusak'), true);
  assert.equal(itemSelesai(ph, 'awal', 'Perhiasan'), true, 'perhiasan tanpa foto bongkar');
  // Cek Emas (no condition asked) and older items: their own kind
  assert.equal(jenisAlur({ jenis: 'Logam mulia', lmKondisi: null }), 'Logam mulia');
  assert.equal(xrfMin('awal', 'Logam mulia'), 5);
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
  // damaged (every brand): per gram by its karat class, like jewellery
  assert.deepEqual(hargaItem(t as any, lm('antam', 'rusak'), p([99.99, 99.99], 99.99)), { kelas: 'K24*', perGram: 1_400_000 });
  assert.deepEqual(hargaItem(t as any, lm('lain', 'rusak'), p([96, 96])), { kelas: 'K23', perGram: 1_300_000 });
  assert.equal(hargaItem(t as any, lm('rei', 'rusak'), p([96, 96])).perGram, 1_300_000, 'LM REI rusak juga per kelas karat');
  // unknown brand in good condition: K24* + Rp10.000 like other brands
  assert.deepEqual(hargaItem(t as any, lm('tidak_dikenal', 'bagus'), p([99.99, 99.99, 99.99])), { kelas: 'K24* + Rp10.000 (LM tidak dikenal)', perGram: 1_410_000 });
  // LM REI in good condition: its product
  assert.equal(hargaItem(t as any, lm('rei', 'bagus'), p([99.99, 99.99, 99.99])).perGram, 1_500_000);
});
