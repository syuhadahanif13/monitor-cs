// Jual: dana dibagi ke dua rekening. CS menetapkan jumlah ke rekening 1, pelanggan mengisi dua rekening di tablet,
// Finance mengunggah bukti untuk tiap transfer. Needs TEST_DATABASE_URL (see cek.test.ts).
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

// 1×1 PNG
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('split pembayaran ke dua rekening', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, pool, q } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { routes } = await import('./routes.ts');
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
  const branch = await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1, $2, 2000000) RETURNING id`, [`SP-${x}`, `Cabang Split ${x}`]);
  const token = randomUUID();
  const counter = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [branch.id, token, randomUUID()]);
  const akun = async (u: string, role: string) => {
    const s = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [branch.id, u.toUpperCase(), u, hashPin(PIN), role]);
    const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } });
    return { id: s.id as string, tok: r.json().token as string };
  };
  const cs = await akun(`cs-${x}`, 'cs');
  const fin = await akun(`fin-${x}`, 'finance');
  const call = async (tok: string | null, method: 'GET' | 'POST', url: string, payload?: object) => {
    const r = await app.inject({ method, url, headers: tok ? { authorization: `Bearer ${tok}` } : {}, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() };
  };

  // A sale at the approval letter: 20 g at 99% → Rp39.600.000 (legacy pricing: berat × kadar × harga murni).
  const tx = await one(
    `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, approved_at)
     VALUES ($1,$2,$3,$4,$5,2000000,'jual','tinjau','aktif', now()) RETURNING id`,
    [`SP/${x}`, branch.id, counter.id, cs.id, JSON.stringify({ nama: 'SITI UJI', nik: '3201010101010009', hp: '081234567890' })],
  );
  await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx.id, counter.id]);
  const item = await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code, awal_berat) VALUES ($1, 1, 'Lainnya', 'Batangan', $2, 20) RETURNING id`, [tx.id, `SP${x}`]);
  for (let i = 0; i < 3; i++)
    await q(`INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, measured_at, row_hash) VALUES ($1, $2, 'awal', 99, '[]', now(), $3)`, [counter.id, item.id, `sp${x}${i}`]);
  const TOTAL = 39_600_000;
  const lihat = async () => (await call(cs.tok, 'GET', `/api/tx/${tx.id}`)).body;

  // CS divides the payout: limits, then Rp15 juta to account 1.
  assert.equal((await call(cs.tok, 'POST', `/api/tx/${tx.id}/split`, { jumlah1: 5000 })).status, 400, 'rekening 1 terlalu kecil');
  assert.equal((await call(cs.tok, 'POST', `/api/tx/${tx.id}/split`, { jumlah1: TOTAL - 5000 })).status, 400, 'rekening 2 terlalu kecil');
  assert.equal((await call(cs.tok, 'POST', `/api/tx/${tx.id}/split`, { jumlah1: 15_000_000 })).status, 200);
  assert.deepEqual((await lihat()).split, { jumlah1: 15_000_000, pihak2: null });

  const ttd = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const finalize = (b: object) => call(null, 'POST', `/api/display/${token}/finalize`, { metode: 'transfer', bank: 'BCA', norek: '1234567088', signature: ttd, setuju: true, ...b });
  const tanpa2 = await finalize({});
  assert.equal(tanpa2.status, 400, 'rekening 2 wajib');
  assert.match(tanpa2.body.error ?? tanpa2.body.message ?? '', /rekening 2/i);
  assert.equal((await finalize({ bank2: 'BCA', norek2: '1234567088' })).status, 400, 'rekening 2 sama dengan rekening 1');
  const ok = await finalize({ bank2: 'MANDIRI', norek2: '1370012345678' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));

  const v = await lihat();
  assert.equal(v.status, 'menunggu_validasi');
  assert.equal(v.bank.norek, '1234567088');
  assert.equal(v.bank2.bank, 'MANDIRI');
  assert.equal(v.bank2.atasNama, 'SITI UJI', 'rekening 2 atas nama penjual');
  assert.deepEqual(v.split, { jumlah1: 15_000_000, pihak2: null });
  // the signed approval letter names both accounts and amounts
  const surat = await one(`SELECT content FROM documents WHERE tx_id = $1 AND kind = 'persetujuan'`, [tx.id]);
  assert.equal(surat.content.rekening.jumlah, 15_000_000);
  assert.equal(surat.content.rekening_2.jumlah, TOTAL - 15_000_000);

  // Head Store approved → Finance pays: one proof per transfer.
  await q(`UPDATE transactions SET status = 'menunggu_pembayaran', step = 'pembayaran', hs_validated_at = now() WHERE id = $1`, [tx.id]);
  const baris = (await call(fin.tok, 'GET', '/api/finance/tx?status=menunggu_pembayaran')).body.rows.find((r: any) => r.id === tx.id);
  assert.equal(baris.bank2.norek, '1370012345678');
  assert.deepEqual(baris.split, { jumlah1: 15_000_000, pihak2: null });
  const satu = await call(fin.tok, 'POST', `/api/finance/tx/${tx.id}/paid`, { bukti: PNG });
  assert.equal(satu.status, 400, 'bukti transfer ke rekening 2 wajib');
  assert.equal((await call(fin.tok, 'POST', `/api/finance/tx/${tx.id}/paid`, { bukti: PNG, bukti2: PNG })).status, 200);
  const lunas = await lihat();
  assert.equal(lunas.status, 'lunas');
  assert.ok(lunas.paidProofUrl && lunas.paidProof2Url && lunas.paidProofUrl !== lunas.paidProof2Url);

  // Rekening 2 atas nama orang lain: KTP kedua + hubungan, dicatat di surat persetujuan.
  const tx3 = await one(
    `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, approved_at)
     VALUES ($1,$2,$3,$4,$5,2000000,'jual','tinjau','aktif', now()) RETURNING id`,
    [`SP3/${x}`, branch.id, counter.id, cs.id, JSON.stringify({ nama: 'SITI UJI', nik: '3201010101010009', hp: '081234567890' })],
  );
  await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx3.id, counter.id]);
  const item3 = await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code, awal_berat) VALUES ($1, 1, 'Lainnya', 'Batangan', $2, 20) RETURNING id`, [tx3.id, `SR${x}`]);
  for (let i = 0; i < 3; i++)
    await q(`INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, measured_at, row_hash) VALUES ($1, $2, 'awal', 99, '[]', now(), $3)`, [counter.id, item3.id, `sr${x}${i}`]);
  const foto = await call(cs.tok, 'POST', `/api/counters/${counter.id}/ktp`, { image: PNG, jenis: 'ktp', pratinjau: false });
  assert.equal(foto.status, 200, JSON.stringify(foto.body));
  const ktpRef = foto.body.ref as string;
  const split3 = (pihak2: object | string) => call(cs.tok, 'POST', `/api/tx/${tx3.id}/split`, { jumlah1: 15_000_000, pihak2 });
  assert.equal((await split3({ ktpRef, nik: '3201010101010009', nama: 'BUDI', hubungan: 'Suami' })).status, 400, 'KTP kedua sama dengan penjual');
  assert.equal((await split3({ ktpRef, nik: '3201', nama: 'BUDI', hubungan: 'Suami' })).status, 400, 'NIK 16 digit');
  assert.equal((await split3({ ktpRef, nik: '3201010101010010', nama: 'BUDI', hubungan: '' })).status, 400, 'hubungan wajib');
  assert.equal((await split3({ ktpRef: 'x', nik: '3201010101010010', nama: 'BUDI', hubungan: 'Suami' })).status, 400, 'foto KTP wajib');
  assert.equal((await split3({ ktpRef, nik: '3201010101010010', nama: 'budi  santoso', hubungan: 'Suami' })).status, 200);
  // only the amounts changed: the saved identity stays (views, also the tablet's, carry only the masked NIK)
  assert.equal((await call(cs.tok, 'POST', `/api/tx/${tx3.id}/split`, { jumlah1: 16_000_000, pihak2: 'tetap' })).status, 200);
  const v3 = (await call(cs.tok, 'GET', `/api/tx/${tx3.id}`)).body;
  assert.deepEqual(v3.split, { jumlah1: 16_000_000, pihak2: { nama: 'BUDI SANTOSO', nikSamar: '3201••••••••0010', hubungan: 'Suami' } });
  const ktp2 = await app.inject({ method: 'GET', url: `/api/tx/${tx3.id}/ktp?ke=2`, headers: { authorization: `Bearer ${cs.tok}` } });
  assert.equal(ktp2.statusCode, 200);
  const ok3 = await call(null, 'POST', `/api/display/${token}/finalize`, {
    metode: 'transfer', bank: 'BCA', norek: '1234567088', bank2: 'MANDIRI', norek2: '1370012345678', signature: ttd, setuju: true,
  });
  assert.equal(ok3.status, 200, JSON.stringify(ok3.body));
  const f3 = (await call(cs.tok, 'GET', `/api/tx/${tx3.id}`)).body;
  assert.equal(f3.bank.atasNama, 'SITI UJI');
  assert.equal(f3.bank2.atasNama, 'BUDI SANTOSO');
  assert.equal(f3.bank2.hubungan, 'Suami');
  const surat3 = await one(`SELECT content FROM documents WHERE tx_id = $1 AND kind = 'persetujuan'`, [tx3.id]);
  assert.deepEqual(surat3.content.rekening_2.pemilik, { nama: 'BUDI SANTOSO', nik: '3201010101010010', hubungan: 'Suami' });
  assert.match(surat3.content.rekening_2.pernyataan, /BUDI SANTOSO \(NIK 3201010101010010\), benar berstatus sebagai suami saya/);

  // Cash ignores the split: paid at once at the counter.
  const tx2 = await one(
    `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, approved_at, split_jumlah1)
     VALUES ($1,$2,$3,$4,$5,2000000,'jual','tinjau','aktif', now(), 1000000) RETURNING id`,
    [`SP2/${x}`, branch.id, counter.id, cs.id, JSON.stringify({ nama: 'SITI UJI', nik: '3201010101010009', hp: '081234567890' })],
  );
  await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx2.id, counter.id]);
  const item2 = await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code, awal_berat) VALUES ($1, 1, 'Lainnya', 'Batangan', $2, 2) RETURNING id`, [tx2.id, `SQ${x}`]);
  for (let i = 0; i < 3; i++)
    await q(`INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, measured_at, row_hash) VALUES ($1, $2, 'awal', 99, '[]', now(), $3)`, [counter.id, item2.id, `sq${x}${i}`]);
  assert.equal((await call(null, 'POST', `/api/display/${token}/finalize`, { metode: 'tunai', signature: ttd, setuju: true })).status, 200);
  const tunai = (await call(cs.tok, 'GET', `/api/tx/${tx2.id}`)).body;
  assert.equal(tunai.bank, null);
  assert.equal(tunai.bank2, null);
  assert.equal(tunai.split, null);
});
