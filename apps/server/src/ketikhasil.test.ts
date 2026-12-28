// Kadar typed by CS in the options row (e.g. one karat lower when the silver content is high), the single XRF point
// the customer sees, and no per-point readings on the customer timeline. Database tests need TEST_DATABASE_URL (see cek.test.ts).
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

test('ketik hasil uji, turun 1 karat, titik utama (tanpa database)', async () => {
  const { turunSatuKarat, titikUtama, kadarAcuan, karatAcuan, kelasKarat, kodeSni, labelAcuan } = await import('@rajaemas/shared');
  // 18K → 17K: the band floor of SNI 8880:2025, so karat, SNI code and price class agree
  assert.equal(turunSatuKarat(76.5), 70.83);
  assert.equal(kelasKarat(70.83), 'K17');
  assert.equal(kodeSni(70.83)?.karat, '17K');
  assert.equal(turunSatuKarat(99.95), 95.83);
  assert.equal(kelasKarat(95.83), 'K23');
  assert.equal(turunSatuKarat(null), null);

  const x = (au: number, setelahBongkar = false) => ({ id: randomUUID(), pointNo: 1, au, elements: { Au: au }, method: null, measuredAt: '', pdfUrl: null, fotoUrl: null, setelahBongkar });
  const p: any = { berat: 5, beratSumber: 'manual', beratFoto: null, nonEmas: 0, foto: null, xrf: [x(74), x(76.1), x(79)], airs: [], acuan: null };
  assert.equal(titikUtama(p)?.au, 76.1, 'tanpa pilihan: titik terdekat ke rata-rata');
  p.acuan = { sumber: 'xrf', id: p.xrf[2].id };
  assert.equal(titikUtama(p)?.au, 79, 'titik yang dipilih CS');
  p.acuan = { sumber: 'ketik', kadar: 70.84, alasan: 'Kadar perak tinggi, turun 1 karat' };
  assert.equal(kadarAcuan(p), 70.84);
  assert.equal(karatAcuan(p), 17);
  assert.equal(labelAcuan(p), 'Diketik petugas (Kadar perak tinggi, turun 1 karat)');
  p.xrf.push(x(75.5, true));
  assert.equal(titikUtama(p)?.au, 75.5, 'perhiasan dibongkar: titik setelah bongkar');
});

test('rata-rata XRF tidak mencampur tahap 1 dan tahap 2', async () => {
  const { kadar, kadarAcuan, labelAcuan } = await import('@rajaemas/shared');
  const x = (au: number, setelahBongkar = false) => ({ id: randomUUID(), pointNo: 1, au, elements: { Au: au }, method: null, measuredAt: '', pdfUrl: null, fotoUrl: null, setelahBongkar });
  const p: any = { berat: 5, beratSumber: 'manual', beratFoto: null, nonEmas: 0, foto: null, xrf: [x(76), x(77), x(78)], airs: [], acuan: null };
  assert.equal(kadar(p), 77, 'sebelum dibongkar: rata-rata XRF 1');
  assert.equal(labelAcuan(p), 'Rata-rata XRF (3 titik)');
  p.xrf.push(x(70.5, true), x(71.5, true));
  assert.equal(kadar(p), 71, 'setelah dibongkar: hanya rata-rata XRF 2');
  assert.equal(kadarAcuan(p), 71);
  assert.equal(labelAcuan(p), 'Rata-rata XRF 2 (2 titik)');
  p.acuan = { sumber: 'xrf', id: p.xrf[4].id };
  assert.equal(labelAcuan(p), 'XRF 2 titik 2');
  p.acuan = { sumber: 'xrf', id: p.xrf[1].id };
  assert.equal(labelAcuan(p), 'XRF 1 titik 2');
});

test('XRF 1 dan XRF 2 boleh lebih dari 3 titik', async () => {
  const { kadar, siapTanyaBongkar, xrfSebelumBongkar, xrfSetelahBongkar } = await import('@rajaemas/shared');
  const x = (au: number, setelahBongkar = false) => ({ id: randomUUID(), pointNo: 1, au, elements: { Au: au }, method: null, measuredAt: '', pdfUrl: null, fotoUrl: null, setelahBongkar });
  const p: any = { berat: 5, beratSumber: 'manual', beratFoto: null, nonEmas: 0, foto: null, xrf: [76, 77, 78, 79, 80].map((a) => x(a)), airs: [], acuan: null };
  assert.equal(siapTanyaBongkar(p), true, '5 titik XRF 1 tetap boleh');
  assert.equal(kadar(p), 78);
  p.xrf.push(...[70, 71, 72, 73].map((a) => x(a, true)));
  assert.equal(xrfSebelumBongkar(p).length, 5);
  assert.equal(xrfSetelahBongkar(p).length, 4);
  assert.equal(kadar(p), 71.5, 'rata-rata 4 titik XRF 2 saja');
});

test('ketik hasil uji lewat API; linimasa pelanggan tanpa angka per titik', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  await applySchema();

  const suffix = randomUUID().slice(0, 8);
  const branch = await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, 'Cabang Uji', 'Jl. Uji', 2000000, now()) RETURNING id`, [`KH-${suffix}`]);
  const counter = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'C1', $2, $3) RETURNING id`, [branch.id, randomUUID(), randomUUID()]);
  const csRow = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,'CS UJI',$2,$3,'cs') RETURNING id`, [branch.id, `kh-${suffix}`, hashPin(PIN)]);

  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await app.register(websocket);
  await app.register(routes);
  await app.ready();
  const cs = (await app.inject({ method: 'POST', url: '/api/login', payload: { username: `kh-${suffix}`, pin: PIN } })).json().token as string;
  const call = async (url: string, payload?: Record<string, unknown>) => {
    const r = await app.inject({ method: payload ? 'POST' : 'GET', url, headers: { authorization: `Bearer ${cs}` }, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() };
  };
  const tx = await one(
    `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status)
     VALUES ($1,$2,$3,$4,$5,2000000,'jual','cek','aktif') RETURNING id`,
    [`KH/${suffix}`, branch.id, counter.id, csRow.id, JSON.stringify({ nama: 'PENJUAL UJI', nik: '3201010101010009', hp: '081234567890' })],
  );
  await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx.id, counter.id]);
  const item = await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code, awal_berat) VALUES ($1, 1, 'Lainnya', 'Gelang', $2, 5) RETURNING id`, [tx.id, `KH${suffix}`]);
  const acuan = (body: Record<string, unknown>) => call(`/api/items/${item.id}/acuan`, { phase: 'awal', ...body });

  assert.equal((await acuan({ sumber: 'ketik', kadar: 70 })).status, 400, 'belum ada hasil uji');
  await q(`INSERT INTO audit_log (tx_id, actor, action, data) VALUES ($1, 'CS UJI', 'xrf.upload', $2)`, [tx.id, JSON.stringify({ itemId: item.id, phase: 'awal', points: [76.12, 76.4] })]);
  for (const au of [76.12, 76.4])
    await q(`INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, measured_at, row_hash) VALUES ($1, $2, 'awal', $3, '{"Au":76,"Ag":20}', now(), $4)`, [counter.id, item.id, au, `uji:${randomUUID()}`]);
  // before CS settles the kadar the customer report shows no test point, and never the readings of every point
  const { reportSlug } = await import('./auth.ts');
  const laporan = async () => (await app.inject({ url: `/api/public/laporan/${reportSlug(item.id)}` })).json();
  const sebelum = await laporan();
  assert.equal(sebelum.titik, null, 'titik uji belum tampil sebelum dipilih CS');
  assert.deepEqual(sebelum.item.awal.xrf, []);
  assert.equal((await acuan({ sumber: 'ketik', kadar: 0 })).status, 400);
  assert.equal((await acuan({ sumber: 'ketik', kadar: 'abc' })).status, 400);
  assert.equal((await acuan({ sumber: 'ketik', kadar: 101 })).status, 400);
  const r = await acuan({ sumber: 'ketik', kadar: '70.844', alasan: '  Kadar perak tinggi, turun 1 karat  ' });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const v = (await call(`/api/tx/${tx.id}`)).body;
  assert.deepEqual(v.items[0].awal.acuan, { sumber: 'ketik', kadar: 70.84, alasan: 'Kadar perak tinggi, turun 1 karat' });
  const log = (v.timeline as { text: string }[]).map((e) => e.text);
  assert.ok(log.some((s) => s.includes('2 titik diuji')), log.join(' | '));
  assert.equal(log.some((s) => /Au \d/.test(s)), false, 'angka per titik tidak tampil ke pelanggan');

  const sesudah = await laporan();
  assert.equal(sesudah.hasil.kadar, 70.84);
  assert.equal(sesudah.hasil.catatan, 'Kadar perak tinggi, turun 1 karat');
  assert.ok(sesudah.titik, 'titik uji tampil setelah CS menetapkan kadar');
  assert.deepEqual(sesudah.item.awal.xrf, [], 'angka setiap titik tidak dikirim ke pelanggan');
  assert.equal(sesudah.item.awal.acuan, null);

  // the report as a PDF file (the link WhatsApp sends)
  const { laporanPdfUrl } = await import('@rajaemas/shared');
  const pdf = await app.inject({ url: laporanPdfUrl(`/laporan/${reportSlug(item.id)}`) });
  assert.equal(pdf.statusCode, 200);
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.equal(pdf.rawPayload.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await app.inject({ url: `/api/public/laporan/${item.id}.palsu/pdf` })).statusCode, 404);
});
