// Skip ("Skip") of the water-scale test by CS, with a reason: the item counts as done on its XRF result, the skip is
// audited, shows on the customer timeline, and can be undone while the phase is open. Database tests need
// TEST_DATABASE_URL (see cek.test.ts).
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

test('skip timbangan air: aturan item selesai (tanpa database)', async () => {
  const { itemSelesai, bolehLewatiAir, airDiwajibkan } = await import('@rajaemas/shared');
  const x = (setelahBongkar = false) => ({ id: randomUUID(), pointNo: 1, au: 75, elements: {}, method: null, measuredAt: '', pdfUrl: null, fotoUrl: null, setelahBongkar });
  const lewat = { at: '', oleh: 'CS', alasan: 'Timbangan air rusak / tidak tersedia' };
  // solid piece: waits for the water scale until skipped
  const koin: any = { berat: 5, beratSumber: 'manual', beratFoto: null, nonEmas: 0, foto: null, xrf: [x(), x(), x(), x(), x()], airs: [], acuan: null };
  assert.equal(airDiwajibkan('Koin', 'awal'), true);
  assert.equal(airDiwajibkan('Koin', 'validasi'), false);
  assert.equal(airDiwajibkan('Lainnya', 'awal'), false);
  assert.equal(itemSelesai(koin, 'awal', 'Koin'), false);
  assert.equal(bolehLewatiAir(koin, 'awal', 'Koin'), true);
  koin.airLewat = lewat;
  assert.equal(itemSelesai(koin, 'awal', 'Koin'), true, 'dilewati = selesai dengan kadar XRF');
  assert.equal(bolehLewatiAir(koin, 'awal', 'Koin'), false, 'sudah dilewati');
  // optional water scale: nothing to skip
  assert.equal(bolehLewatiAir({ ...koin, airLewat: null }, 'awal', 'Lainnya'), false);
  // no XRF yet: no kadar to price from
  assert.equal(bolehLewatiAir({ ...koin, airLewat: null, xrf: [] }, 'awal', 'Koin'), false);
  // jewellery: only after the customer agreed to take it apart; XRF 2 still required
  const cincin: any = { ...koin, airLewat: null, xrf: [x(), x(), x(), x(), x()] };
  assert.equal(bolehLewatiAir(cincin, 'awal', 'Perhiasan'), false, 'belum disetujui bongkar');
  cincin.bongkar = { status: 'setuju', at: '' };
  assert.equal(bolehLewatiAir(cincin, 'awal', 'Perhiasan'), true);
  cincin.airLewat = lewat;
  assert.equal(itemSelesai(cincin, 'awal', 'Perhiasan'), false, 'XRF 2 belum');
  cincin.xrf.push(x(true));
  assert.equal(itemSelesai(cincin, 'awal', 'Perhiasan'), true);
});

test('skip timbangan air: rute, audit, timeline, batal, hasil air menggantikan skip', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  await applySchema();

  const suffix = randomUUID().slice(0, 8);
  const branch = await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, 'Cabang Uji', 'Jl. Uji', 2000000, now()) RETURNING id`, [`AL-${suffix}`]);
  const counter = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'C1', $2, $3) RETURNING id`, [branch.id, randomUUID(), randomUUID()]);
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
  const call = async (url: string, payload?: Record<string, unknown>) => {
    const r = await app.inject({ method: payload ? 'POST' : 'GET', url, headers: { authorization: `Bearer ${cs}` }, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() };
  };
  const tx = await one(
    `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status)
     VALUES ($1,$2,$3,$4,$5,2000000,'jual','cek','aktif') RETURNING id`,
    [`AL/${suffix}`, branch.id, counter.id, csRow.id, JSON.stringify({ nama: 'PENJUAL UJI', nik: '3201010101010009', hp: '081234567890' })],
  );
  await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx.id, counter.id]);
  const it = await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code, awal_berat) VALUES ($1, 1, 'Koin', 'Koin emas', $2, 5) RETURNING id`, [tx.id, `A${suffix}`]);
  const lewati = (body: Record<string, unknown>) => call(`/api/items/${it.id}/air-lewat`, { phase: 'awal', ...body });
  const lihat = async () => (await call(`/api/tx/${tx.id}`)).body;

  assert.equal((await lewati({ alasan: 'Timbangan air rusak / tidak tersedia' })).status, 400, 'belum ada XRF');
  for (let i = 0; i < 5; i++)
    await q(`INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, measured_at, row_hash) VALUES ($1, $2, 'awal', 75, '{}', now(), $3)`, [counter.id, it.id, `uji:${randomUUID()}`]);
  const tahap = await call(`/api/tx/${tx.id}/step`, { step: 'persetujuan' });
  assert.equal(tahap.status, 400);
  assert.match(tahap.body.error, /wajib diuji timbangan air/);

  assert.equal((await lewati({ alasan: '  ' })).status, 400, 'alasan wajib');
  assert.equal((await lewati({ batal: true })).status, 400, 'belum dilewati');
  assert.equal((await lewati({ alasan: 'Timbangan air rusak / tidak tersedia' })).status, 200);
  assert.equal((await lewati({ alasan: 'lagi' })).status, 400, 'sudah dilewati');
  let v = await lihat();
  assert.equal(v.items[0].awal.airLewat.alasan, 'Timbangan air rusak / tidak tersedia');
  assert.equal(v.items[0].awal.airLewat.oleh, 'CS UJI');
  assert.ok((v.timeline as { text: string }[]).some((e) => /Timbangan air item 1 dilewati petugas — Timbangan air rusak/.test(e.text)));
  const log = await one(`SELECT actor, data FROM audit_log WHERE tx_id = $1 AND action = 'item.air_lewat'`, [tx.id]);
  assert.equal(log.actor, 'CS UJI');

  // undo, then a real reading replaces a second skip
  assert.equal((await lewati({ batal: true })).status, 200);
  assert.equal((await lihat()).items[0].awal.airLewat, null);
  assert.equal((await lewati({ alasan: 'Pelanggan tidak bersedia' })).status, 200);
  assert.equal((await call(`/api/items/${it.id}/air`, { phase: 'awal', from: 'manual', kadar: 75.2 })).status, 200);
  v = await lihat();
  assert.equal(v.items[0].awal.airLewat, null, 'hasil timbangan air menggantikan skip');
  assert.equal((await lewati({ alasan: 'x' })).status, 400, 'sudah ada hasil timbangan air');
  assert.equal((await one(`SELECT count(*)::int AS n FROM audit_log WHERE tx_id = $1 AND action = 'item.air_lewat_batal'`, [tx.id])).n, 2);

  // skipped item passes the step check (remove the reading, skip again)
  const airId = v.items[0].awal.airs[0].id;
  assert.equal((await call(`/api/items/${it.id}/air`, { phase: 'awal', hapus: airId })).status, 200);
  assert.equal((await lewati({ alasan: 'Barang tidak bisa dicelup ke air' })).status, 200);
  const lanjut = await call(`/api/tx/${tx.id}/step`, { step: 'persetujuan' });
  assert.doesNotMatch(lanjut.body.error ?? '', /timbangan air/);
});
