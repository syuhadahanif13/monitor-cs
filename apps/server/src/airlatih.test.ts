// Training pictures of the water scale's display. The database part needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (TEST_DATABASE_URL) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.PUBLIC_WEB_URL = 'http://test.local';
  process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
  process.env.AIR_LATIH_MAX = '3000';
  for (const k of ['WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'IDV_API_KEY', 'BANK_API_CO_ID_KEY', 'EZMETERAI_API_KEY']) process.env[k] = '';
} else process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';

const jawab = (readings: unknown[], extra = {}) => JSON.stringify({ readable: true, range: null, stable: null, readings, ...extra });
const BERAT = jawab([{ value: '1.340', unit: 'g', main: true }], { stable: true });
const HASIL = jawab([{ value: '64.7', unit: '%', main: false }, { value: '16', unit: 'K', main: true }]);
const HI = jawab([{ value: '105', unit: '%', main: false }], { range: 'hi' });

test('label latih: angka persis seperti di layar', async () => {
  const { cleanLabel, cocokDenganCatatan, labelDariJawaban } = await import('./airlatih.ts');
  const b = labelDariJawaban(BERAT);
  const h = labelDariJawaban(HASIL);
  assert.deepEqual(b, { layar: 'berat', besar: '1.340', persen: null, stabil: true });
  assert.deepEqual(h, { layar: 'hasil', besar: '16', persen: '64.7', stabil: null });
  assert.deepEqual(labelDariJawaban(HI), { layar: 'hi', besar: null, persen: '105', stabil: null });
  for (const t of ['maaf', 'null', '{}', jawab([], { readable: false }), jawab([{ value: '1335', unit: 'g' }]), jawab([null])]) assert.equal(labelDariJawaban(t).layar, 'kosong');
  for (const x of [null, { layar: 'x' }, { layar: 'berat', besar: '1335' }, { layar: 'hasil', besar: '25' }, { layar: 'hasil', besar: '16', persen: 'abc' }]) assert.equal(cleanLabel(x), null);
  assert.equal(cleanLabel({ layar: 'berat', besar: '1,335' })?.besar, '1.335');

  assert.equal(cocokDenganCatatan(b, { beratUdara: 1.34 }), true);
  assert.equal(cocokDenganCatatan(b, { beratAir: 1.35 }), false);
  assert.equal(cocokDenganCatatan({ ...b, stabil: false }, { beratUdara: 1.34 }), false);
  assert.equal(cocokDenganCatatan(h, { kadar: 64.7 }), true);
  assert.equal(cocokDenganCatatan({ ...h, persen: null }, { kadar: 66.67 }), false);
});

test('foto latih: simpan, cocokkan dengan catatan CS, cek admin pusat, unduh', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, pool } = await import('./db.ts');
  const { issueStaffToken } = await import('./auth.ts');
  const { labelDariJawaban, simpanLatih } = await import('./airlatih.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  await applySchema();
  const sfx = randomUUID().slice(0, 8);
  const branch = await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, 'Cabang Latih', 'Jl. Uji', 2000000, now()) RETURNING id`, [`LA-${sfx}`]);
  const counter = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'C1', $2, $3) RETURNING id`, [branch.id, randomUUID(), randomUUID()]);
  const staff = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,'CS',$2,'x','cs') RETURNING id`, [branch.id, `la-${sfx}`]);
  const tx = await one(
    `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status) VALUES ($1,$2,$3,$4,$5,2000000,'jual','cek','aktif') RETURNING id`,
    [`LA/${sfx}`, branch.id, counter.id, staff.id, JSON.stringify({ nama: 'UJI', nik: '3201010101010009', hp: '081234567890' })],
  );
  const item = await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code) VALUES ($1, 1, 'perhiasan', 'Cincin', $2) RETURNING id`, [tx.id, `LA-${sfx}`]);
  const app = Fastify({ logger: false });
  await app.register(websocket);
  await app.register(routes);
  await app.ready();
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  const tok = (role: string) => issueStaffToken({ sid: staff.id, branchId: branch.id, nama: 'UJI', role } as any);
  const call = (role: string, method: 'GET' | 'POST', url: string, payload?: object) => app.inject({ method, url, headers: { authorization: `Bearer ${tok(role)}` }, ...(payload ? { payload } : {}) });
  const statusOf = async (id: number) => (await one('SELECT status FROM air_latih WHERE id = $1', [id])).status;

  const jpeg = Buffer.from('gambar-uji');
  const ids: number[] = [];
  for (const j of [BERAT, HASIL, HI]) {
    await simpanLatih(counter.id, jpeg, null, labelDariJawaban(j));
    ids.push((await one('SELECT max(id) AS id FROM air_latih WHERE counter_id = $1', [counter.id])).id);
  }
  assert.equal(new Set(ids).size, 3);

  const catat = await call('cs', 'POST', `/api/items/${item.id}/air`, { phase: 'awal', from: 'kamera', beratUdara: 1.34, kadar: 64.7 });
  assert.equal(catat.statusCode, 200, catat.body);
  assert.deepEqual(await Promise.all(ids.map(statusOf)), ['cs', 'cs', 'belum']);

  // Proof photo: the picture that was read. Once it is gone, the picture of this moment never takes its place.
  const { keepAirRead, parseAirAnswer } = await import('./airvision.ts');
  const { readFile } = await import('node:fs/promises');
  const jumlah = async () => ((await one('SELECT awal_air FROM items WHERE id = $1', [item.id])).awal_air as any[]).length;
  const bacaId = keepAirRead(counter.id, Buffer.from('gambar-yang-dibaca'), parseAirAnswer(HASIL));
  const kirim = (id: string) => call('cs', 'POST', `/api/items/${item.id}/air`, { phase: 'awal', from: 'kamera', kadar: 64.7, bacaId: id });
  const cocok = await kirim(bacaId);
  assert.equal(cocok.statusCode, 200, cocok.body);
  assert.equal(await readFile(`${process.env.STORAGE_DIR}/${cocok.json().air.foto}`, 'utf8'), 'gambar-yang-dibaca');
  assert.equal((await kirim(randomUUID())).statusCode, 410);
  const asli = Date.now;
  Date.now = () => asli() + 11 * 60_000;
  try {
    assert.equal((await kirim(bacaId)).statusCode, 410);
  } finally {
    Date.now = asli;
  }
  assert.equal(await jumlah(), 2);

  // "Mulai uji timbangan air": the tablet animates until the result is saved
  const { room } = await import('./realtime.ts');
  assert.equal((await call('cs', 'POST', `/api/items/${item.id}/air-run`, { phase: 'awal', on: true })).statusCode, 200);
  assert.equal(room(counter.id).airRun?.itemId, item.id);
  // CS types the kadar and karat shown on the water scale (no AI)
  const manual = await call('cs', 'POST', `/api/items/${item.id}/air`, { phase: 'awal', from: 'manual', kadar: 75.1, karat: 18 });
  assert.equal(manual.statusCode, 200, manual.body);
  assert.deepEqual([manual.json().air.kadar, manual.json().air.karat, manual.json().air.sumber, manual.json().air.kadarDari], [75.1, 18, 'manual', 'alat']);
  assert.equal(room(counter.id).airRun, null, 'uji selesai saat hasil disimpan');
  assert.equal((await call('cs', 'POST', `/api/items/${item.id}/air`, { phase: 'awal', from: 'manual', kadar: 75.1, karat: 30 })).statusCode, 400);
  assert.equal(await jumlah(), 3);
  const { karatAcuan } = await import('@rajaemas/shared');
  const fase = { berat: null, beratSumber: null, beratFoto: null, nonEmas: 0, foto: null, xrf: [], airs: [manual.json().air] } as any;
  assert.equal(karatAcuan({ ...fase, acuan: { sumber: 'air', id: manual.json().air.id } }), 18);
  assert.equal(karatAcuan({ ...fase, airs: [{ ...manual.json().air, karat: null }], acuan: { sumber: 'air', id: manual.json().air.id } }), 18);

  // Result from the water scale's cable: the proof photo is the edge camera when the result came in, not when CS saved it
  const { EventEmitter } = await import('node:events');
  const { joinAgent } = await import('./realtime.ts');
  const edge = Object.assign(new EventEmitter(), { readyState: 1, OPEN: 1, send() {}, close() {} });
  joinAgent(counter.id, edge as any);
  const kirimEdge = (m: object) => edge.emit('message', Buffer.from(JSON.stringify(m)));
  const gambar = (t: string) => ({ type: 'frame', cam: 'air', data: Buffer.from(t).toString('base64') });
  kirimEdge(gambar('layar-saat-hasil-keluar'));
  kirimEdge({ type: 'air_device', reading: { kadar: 75.5, karat: 18, densitas: 15.6 } });
  kirimEdge(gambar('layar-sesudahnya'));
  const alat = await call('cs', 'POST', `/api/items/${item.id}/air`, { phase: 'awal', from: 'device' });
  assert.equal(alat.statusCode, 200, alat.body);
  assert.equal(alat.json().air.sumber, 'rs232');
  const { rows } = await pool.query(`SELECT awal_air FROM items WHERE id = $1`, [item.id]);
  const rel = rows[0].awal_air.at(-1).foto as string;
  assert.ok(rel.startsWith('air/'), rel);
  const fsp = await import('node:fs/promises');
  assert.equal((await fsp.readFile(`${process.env.STORAGE_DIR}/${rel}`)).toString(), 'layar-saat-hasil-keluar');
  edge.emit('close');

  for (const role of ['cs', 'admin']) for (const u of ['/api/admin/latih-air', '/api/admin/latih-air.tar']) assert.equal((await call(role, 'GET', u)).statusCode, 403);
  const list = (await call('superadmin', 'GET', '/api/admin/latih-air?status=belum')).json();
  assert.ok(list.rows.some((r: any) => r.id === ids[2] && r.label.layar === 'hi' && r.url.startsWith('/files/latih-air/')));
  assert.equal((await call('superadmin', 'POST', `/api/admin/latih-air/${ids[2]}`, { status: 'benar', label: { layar: 'berat', besar: '1335' } })).statusCode, 400);
  assert.equal((await call('superadmin', 'POST', `/api/admin/latih-air/${ids[2]}`, { status: 'benar', label: { layar: 'lo', persen: '' } })).statusCode, 200);
  assert.equal((await call('superadmin', 'POST', `/api/admin/latih-air/${ids[0]}`, { status: 'buang' })).statusCode, 200);

  const tar = await call('superadmin', 'GET', '/api/admin/latih-air.tar');
  assert.equal(tar.statusCode, 200);
  assert.equal(tar.rawPayload.length % 512, 0);
  const { execFileSync } = await import('node:child_process');
  const names = execFileSync('tar', ['-tf', '-'], { input: tar.rawPayload }).toString();
  assert.ok(names.includes(`gambar/${ids[1]}.jpg`) && names.includes('label.jsonl') && !names.includes(`gambar/${ids[0]}.jpg`));
  const lines = execFileSync('tar', ['-xOf', '-', 'label.jsonl'], { input: tar.rawPayload }).toString().trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.find((l) => l.gambar === `gambar/${ids[2]}.jpg`).layar, 'lo');
});
