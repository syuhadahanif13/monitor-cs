// Jewellery, first check: XRF 1 → the customer agrees on the tablet to take the piece apart → XRF 2 → water scale.
// Asked for every jewellery item: refusing while other items remain gives that item back; refusing the last one ends
// the transaction (tidak jadi). Database tests need TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const PIN = '123456';

if (TEST_DATABASE_URL) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.PUBLIC_WEB_URL = 'http://test.local';
  process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
  for (const k of ['WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'IDV_API_KEY', 'BANK_API_CO_ID_KEY', 'EZMETERAI_API_KEY']) process.env[k] = '';
} else process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';

test('aturan bongkar perhiasan (tanpa database)', async () => {
  const { itemSelesai, perluBongkar, siapTanyaBongkar } = await import('@rajaemas/shared');
  const x = (setelahBongkar = false) => ({ id: randomUUID(), pointNo: 1, au: 75, elements: {}, method: null, measuredAt: '', pdfUrl: null, fotoUrl: null, setelahBongkar });
  const air = { id: 'a', beratUdara: 5, beratAir: null, densitas: 15.6, kadar: 75, karat: null, kadarDari: 'alat' as const, sumber: 'manual' as const, alat: null, at: '', setelahBongkar: true };
  const p: any = { berat: 5, beratSumber: 'manual', beratFoto: null, nonEmas: 0, foto: null, xrf: [x(), x(), x(), x(), x()], airs: [], acuan: null };
  assert.equal(perluBongkar('Perhiasan', 'awal'), true);
  assert.equal(perluBongkar('Perhiasan', 'validasi'), false);
  assert.equal(perluBongkar('Logam mulia', 'awal'), false);
  assert.equal(siapTanyaBongkar(p), true);
  assert.equal(itemSelesai(p, 'awal', 'Perhiasan'), false, 'XRF 1 saja belum selesai');
  assert.equal(itemSelesai(p, 'awal', 'Lainnya'), true, 'barang lain tetap seperti sebelumnya');
  p.bongkar = { status: 'setuju', at: '' };
  p.xrf.push(x(true));
  assert.equal(itemSelesai(p, 'awal', 'Perhiasan'), false, 'timbangan air belum');
  p.airs = [air];
  p.acuan = { sumber: 'air', id: 'a' };
  assert.equal(itemSelesai(p, 'awal', 'Perhiasan'), true);
});

test('bongkar perhiasan: persetujuan di tablet, XRF 2, timbangan air, tolak = tidak jadi', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  await applySchema();

  const suffix = randomUUID().slice(0, 8);
  const branch = await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, 'Cabang Uji', 'Jl. Uji', 2000000, now()) RETURNING id`, [`BK-${suffix}`]);
  const token = randomUUID();
  const counter = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'C1', $2, $3) RETURNING id`, [branch.id, token, randomUUID()]);
  const csRow = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,'CS UJI',$2,$3,'cs') RETURNING id`, [branch.id, `cs-${suffix}`, hashPin(PIN)]);

  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await app.register(websocket);
  await app.register(routes);
  await app.ready();
  const cs = (await app.inject({ method: 'POST', url: '/api/login', payload: { username: `cs-${suffix}`, pin: PIN } })).json().token as string;
  const call = async (tok: string | null, url: string, payload?: Record<string, unknown>) => {
    const r = await app.inject({ method: payload ? 'POST' : 'GET', url, headers: tok ? { authorization: `Bearer ${tok}` } : {}, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() };
  };
  let n = 0;
  const mulai = async () => {
    const r = await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status)
       VALUES ($1,$2,$3,$4,$5,2000000,'jual','cek','aktif') RETURNING id`,
      [`BK/${suffix}/${++n}`, branch.id, counter.id, csRow.id, JSON.stringify({ nama: 'PENJUAL UJI', nik: '3201010101010009', hp: '081234567890' })],
    );
    await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [r.id, counter.id]);
    const it = await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code, awal_berat) VALUES ($1, 1, 'Perhiasan', 'Cincin', $2, 5) RETURNING id`, [r.id, `K${suffix}${n}`]);
    return { tx: r.id as string, item: it.id as string };
  };
  const xrf = (item: string, k: number) =>
    q(`INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, measured_at, row_hash) VALUES ($1, $2, 'awal', 75, '{}', now(), $3)`, [counter.id, item, `uji:${randomUUID()}:${k}`]);
  const bongkar = (itemId: string, setuju: boolean) => call(null, `/api/display/${token}/bongkar`, { itemId, setuju });
  const air = (item: string) => call(cs, `/api/items/${item}/air`, { phase: 'awal', from: 'manual', kadar: 75.2 });

  // ---- setuju ----
  const a = await mulai();
  assert.equal((await bongkar(a.item, true)).status, 400, 'belum ditanya sebelum XRF 1 lengkap');
  for (let i = 0; i < 5; i++) await xrf(a.item, i);
  assert.equal((await air(a.item)).status, 400, 'timbangan air baru setelah dibongkar');
  const tahap = await call(cs, `/api/tx/${a.tx}/step`, { step: 'persetujuan' });
  assert.equal(tahap.status, 400);
  assert.match(tahap.body.error, /persetujuan bongkar/);
  // CS chooses which XRF 1 result the customer sees in the provisional offer
  const titik2 = (await call(cs, `/api/tx/${a.tx}`)).body.items[0].awal.xrf[1].id as string;
  assert.equal((await call(cs, `/api/items/${a.item}/acuan`, { phase: 'awal', sumber: 'xrf', id: titik2 })).status, 200);
  assert.equal((await bongkar(a.item, true)).status, 200);
  assert.equal((await bongkar(a.item, false)).status, 400, 'jawaban tidak bisa diubah');
  {
    const { kadarXrf1 } = await import('@rajaemas/shared');
    const p1 = (await call(cs, `/api/tx/${a.tx}`)).body.items[0].awal;
    assert.deepEqual(p1.bongkar.kadar1, { kadar: 75, label: 'XRF titik 2' }, 'hasil XRF 1 yang dilihat pelanggan tersimpan');
    assert.equal(p1.acuan, null, 'kadar untuk harga dipilih lagi setelah XRF 2 dan timbangan air');
    assert.equal(kadarXrf1(p1), 75);
  }
  // XRF 2 from a PDF / the device is stamped by the server: here the same SQL as the device attach
  await q(
    `INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, measured_at, row_hash, setelah_bongkar)
     VALUES ($1, $2, 'awal', 75.4, '{}', now(), $3, ('awal' = 'awal' AND EXISTS (SELECT 1 FROM items WHERE id = $2 AND awal_bongkar->>'status' = 'setuju')))`,
    [counter.id, a.item, `uji:${randomUUID()}`],
  );
  // CS may choose right after XRF 2; the first water-scale reading asks again, a later one keeps the choice
  const acuanKini = async () => (await call(cs, `/api/tx/${a.tx}`)).body.items[0].awal.acuan;
  const titikXrf2 = (await call(cs, `/api/tx/${a.tx}`)).body.items[0].awal.xrf[5].id as string;
  const pilihXrf2 = { phase: 'awal', sumber: 'xrf', id: titikXrf2 };
  assert.equal((await call(cs, `/api/items/${a.item}/acuan`, pilihXrf2)).status, 200);
  assert.deepEqual(await acuanKini(), { sumber: 'xrf', id: titikXrf2 });
  // water scale skipped: the choice made after XRF 2 stands
  assert.equal((await call(cs, `/api/items/${a.item}/air-lewat`, { phase: 'awal', alasan: 'Alat rusak' })).status, 200);
  assert.deepEqual(await acuanKini(), { sumber: 'xrf', id: titikXrf2 });
  assert.equal((await air(a.item)).status, 200);
  assert.equal(await acuanKini(), null, 'kadar dipilih lagi setelah hasil timbangan air pertama');
  assert.equal((await call(cs, `/api/items/${a.item}/acuan`, pilihXrf2)).status, 200);
  assert.equal((await air(a.item)).status, 200);
  assert.deepEqual(await acuanKini(), { sumber: 'xrf', id: titikXrf2 });
  const tx = (await call(cs, `/api/tx/${a.tx}`)).body;
  const p = tx.items[0].awal;
  assert.equal(p.bongkar.status, 'setuju');
  assert.deepEqual(p.xrf.map((x: any) => !!x.setelahBongkar), [false, false, false, false, false, true]);
  // each stage numbered from 1: XRF 2 starts again at point 1, not 6
  assert.deepEqual(p.xrf.map((x: any) => x.pointNo), [1, 2, 3, 4, 5, 1]);
  assert.equal(p.airs[0].setelahBongkar, true);
  assert.equal(tx.status, 'aktif');

  // ---- tolak: transaksi tidak jadi ----
  await q(`UPDATE transactions SET status = 'batal' WHERE id = $1`, [a.tx]);
  const b = await mulai();
  for (let i = 0; i < 5; i++) await xrf(b.item, i);
  assert.equal((await bongkar(b.item, false)).status, 200);
  const row = await one('SELECT status, batal_kode, batal_oleh, batal_catatan FROM transactions WHERE id = $1', [b.tx]);
  assert.deepEqual({ ...row }, { status: 'batal', batal_kode: 'tolak_bongkar', batal_oleh: 'pelanggan', batal_catatan: 'Barang 1 (Cincin)' });
  assert.equal((await one('SELECT awal_bongkar->>\'status\' AS s FROM items WHERE id = $1', [b.item])).s, 'tolak');
  // ---- item kedua: persetujuan ditanya lagi; tolak = item itu saja dikembalikan ----
  const c = await mulai();
  const item2 = (await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code, awal_berat) VALUES ($1, 2, 'Perhiasan', 'Gelang', $2, 7) RETURNING id`, [c.tx, `K${suffix}c2`])).id as string;
  for (let i = 0; i < 5; i++) await xrf(c.item, i);
  assert.equal((await bongkar(c.item, true)).status, 200);
  assert.equal((await bongkar(item2, true)).status, 400, 'item kedua ditanya sendiri setelah XRF 1-nya lengkap');
  for (let i = 0; i < 5; i++) await xrf(item2, i);
  assert.equal((await bongkar(item2, false)).status, 200);
  {
    const v = (await call(cs, `/api/tx/${c.tx}`)).body;
    assert.equal(v.status, 'aktif', 'transaksi tetap berjalan');
    assert.deepEqual(v.items.map((i: any) => i.no), [1], 'item kedua dikembalikan');
    assert.equal(v.items[0].awal.bongkar.status, 'setuju');
    assert.ok(v.timeline.some((e: any) => /item 2 dikembalikan/.test(e.text)), 'tercatat di riwayat');
    const log = await one(`SELECT data FROM audit_log WHERE tx_id = $1 AND action = 'item.bongkar' AND data->>'status' = 'tolak'`, [c.tx]);
    assert.equal(log.data.dikembalikan, true);
    assert.equal(log.data.barang.nama, 'Gelang');
  }

  // ---- item terakhir yang tersisa ditolak: transaksi tidak jadi ----
  const d = await mulai();
  const d2 = (await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code, awal_berat) VALUES ($1, 2, 'Perhiasan', 'Liontin', $2, 3) RETURNING id`, [d.tx, `K${suffix}d2`])).id as string;
  for (let i = 0; i < 5; i++) await xrf(d.item, i);
  for (let i = 0; i < 5; i++) await xrf(d2, i);
  assert.equal((await bongkar(d.item, false)).status, 200);
  assert.equal((await one('SELECT status FROM transactions WHERE id = $1', [d.tx])).status, 'aktif');
  assert.equal((await bongkar(d2, false)).status, 200);
  assert.equal((await one('SELECT status, batal_kode FROM transactions WHERE id = $1', [d.tx])).batal_kode, 'tolak_bongkar');
});
