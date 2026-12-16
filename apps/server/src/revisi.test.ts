// Revision of an unpaid sell transaction: Finance sends it back, the Head Store fixes it or hands it to the CS, the CS
// may change uploaded data only then, the Head Store validates again. Needs TEST_DATABASE_URL (see cek.test.ts).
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

test('revisi transaksi: finance → Head Store → CS → validasi ulang', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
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
  const b = await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1, $2, 2000000) RETURNING id`, [`RV-${x}`, `Cabang Revisi ${x}`]);
  const lain = await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1, $2, 2000000) RETURNING id`, [`RV2-${x}`, `Cabang Lain ${x}`]);
  const c = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [b.id, randomUUID(), randomUUID()]);
  const akun = async (u: string, role: string, branch = b.id) => {
    const st = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [branch, u.toUpperCase(), u, hashPin(PIN), role]);
    const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } });
    return { id: st.id as string, tok: r.json().token as string };
  };
  const cs = await akun(`cs-${x}`, 'cs');
  const hs = await akun(`hs-${x}`, 'headstore');
  const fin = await akun(`fin-${x}`, 'finance');
  const csLain = await akun(`csl-${x}`, 'cs', lain.id);
  const call = async (tok: string, method: 'GET' | 'POST', url: string, payload?: object) => {
    const r = await app.inject({ method, url, headers: { authorization: `Bearer ${tok}` }, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() };
  };
  const tx = await one(
    `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, total, pembayaran, bank,
                               hs_validated_at, hs_validated_nama, hs_ttd_path, cs_ttd_path, cs_ttd_at, pusat_ttd_path, pusat_ttd_nama, pusat_ttd_at, ktp_path)
     VALUES ($1,$2,$3,$4,$5,2000000,'jual','pembayaran','menunggu_pembayaran',3000000,'{"metode":"transfer"}',$6, now(), 'HS', 'ttd/hs.png', 'ttd/cs.png', now(),
             'ttd/p.png', 'PUSAT', now(), 'ktp/lama.jpg') RETURNING id`,
    [
      `RV/${x}`,
      b.id,
      c.id,
      cs.id,
      JSON.stringify({ nama: 'SITI AMINAH', nik: '3171000000000001', hp: '081200000000', alamat: 'Jl. Lama 1' }),
      JSON.stringify({ bank: 'BCA', norek: '1234567890', atasNama: 'SITI AMINAH', validasi: { status: 'cocok', score: 9, namaBank: 'SITI A', at: new Date().toISOString() } }),
    ],
  );
  const item = await one(`INSERT INTO items (tx_id, no, report_code, awal_foto) VALUES ($1, 1, $2, 'baki/lama.jpg') RETURNING id`, [tx.id, `RV-${x}`]);
  const revisi = (tok: string, apa: string, body: object) => call(tok, 'POST', `/api/revisi/${tx.id}/${apa}`, body);
  const baris = async () => one('SELECT status, revisi_ke, revisi_dari, revisi_alasan, revisi_n, hs_validated_at, pusat_ttd_path, customer, bank, ktp_path FROM transactions WHERE id = $1', [tx.id]);

  // Uploaded data is locked for the CS while nothing is sent back.
  assert.equal((await revisi(cs.tok, 'pelanggan', { hp: '081299999999' })).status, 400);
  assert.equal((await call(fin.tok, 'POST', `/api/finance/tx/${tx.id}/kembalikan`, { alasan: '' })).status, 400, 'alasan wajib');

  // Finance sends it back to the branch: waiting for the Head Store again, validation and Pusat signature dropped.
  assert.equal((await call(fin.tok, 'POST', `/api/finance/tx/${tx.id}/kembalikan`, { alasan: 'Nomor HP penjual salah, foto barang buram' })).status, 200);
  let r = await baris();
  assert.equal(r.status, 'menunggu_validasi');
  assert.equal(r.revisi_ke, 'headstore');
  assert.equal(r.hs_validated_at, null);
  assert.equal(r.pusat_ttd_path, null);
  assert.equal((await call(fin.tok, 'POST', `/api/finance/tx/${tx.id}/paid`, { bukti: PNG })).status, 400, 'tidak bisa dibayar selama revisi');
  assert.equal((await revisi(cs.tok, 'pelanggan', { hp: '081299999999' })).status, 403, 'belum diserahkan ke CS');

  // The Head Store may fix it itself (item 9) …
  assert.equal((await revisi(hs.tok, 'pelanggan', { alamat: 'Jl. Baru 2, Jakarta' })).status, 200);
  // … and hands the rest to the CS; finance's reason stays.
  assert.equal((await call(hs.tok, 'POST', `/api/headstore/tx/${tx.id}/kembalikan`, { ke: 'cs' })).status, 200);
  r = await baris();
  assert.deepEqual([r.revisi_ke, r.revisi_dari, r.revisi_alasan], ['cs', 'finance', 'Nomor HP penjual salah, foto barang buram']);
  assert.equal((await one('SELECT revisi_oleh FROM transactions WHERE id = $1', [tx.id])).revisi_oleh, `FIN-${x}`.toUpperCase(), 'pengirim tetap finance');
  const daftarCs = (await call(cs.tok, 'GET', '/api/revisi')).body;
  assert.deepEqual(daftarCs.map((d: any) => d.id), [tx.id]);
  assert.deepEqual((await call(csLain.tok, 'GET', '/api/revisi')).body, [], 'cabang lain');
  assert.equal((await revisi(csLain.tok, 'pelanggan', { hp: '081299999999' })).status, 404);
  assert.equal((await call(hs.tok, 'POST', `/api/headstore/tx/${tx.id}/validasi`, { ttd: PNG })).status, 400, 'menunggu revisi CS');

  // The CS fixes what was asked.
  assert.equal((await revisi(cs.tok, 'pelanggan', { hp: '0812-9999-9999' })).status, 200);
  assert.equal((await revisi(cs.tok, 'pelanggan', { hp: '081299999999' })).status, 400, 'tidak ada yang berubah');
  assert.equal((await revisi(cs.tok, 'foto', { itemId: item.id, phase: 'awal', image: PNG })).status, 200);
  assert.equal((await revisi(cs.tok, 'foto', { itemId: randomUUID(), phase: 'awal', image: PNG })).status, 400);
  assert.equal((await revisi(cs.tok, 'ktp', { image: PNG })).status, 200);
  const bank = await revisi(cs.tok, 'bank', { bank: 'BRI', norek: '0011-2233-4455' });
  assert.equal(bank.status, 200, JSON.stringify(bank.body));
  assert.equal(bank.body.validasi.status, 'tidak_dicek');
  r = await baris();
  assert.equal(r.customer.hp, '081299999999');
  assert.equal(r.customer.alamat, 'Jl. Baru 2, Jakarta');
  assert.equal(r.customer.nik, '3171000000000001', 'NIK tidak berubah');
  assert.deepEqual([r.bank.bank, r.bank.norek, r.bank.atasNama], ['BRI', '001122334455', 'SITI AMINAH']);
  assert.notEqual(r.ktp_path, 'ktp/lama.jpg');
  assert.notEqual((await one('SELECT awal_foto FROM items WHERE id = $1', [item.id])).awal_foto, 'baki/lama.jpg');

  // Done: back to the Head Store, which validates again; payable again, the revision kept on record.
  assert.equal((await revisi(cs.tok, 'selesai', { catatan: 'HP dan foto sudah diganti' })).status, 200);
  assert.equal((await revisi(cs.tok, 'pelanggan', { hp: '081277777777' })).status, 403, 'CS selesai: terkunci lagi');
  assert.equal((await call(hs.tok, 'POST', `/api/headstore/tx/${tx.id}/validasi`, { ttd: PNG })).status, 200);
  r = await baris();
  assert.deepEqual([r.status, r.revisi_ke, r.revisi_n], ['menunggu_pembayaran', null, 1]);
  const v = (await call(hs.tok, 'GET', `/api/headstore/tx/${tx.id}`)).body;
  assert.equal(v.revisi.dari, 'finance');
  assert.deepEqual(
    v.revisi.ubah.map((u: any) => u.apa),
    ['Alamat pelanggan', 'Nomor HP pelanggan', 'Foto barang item 1 (cek awal)', 'Foto identitas', 'Rekening tujuan', 'Revisi CS selesai, dikirim ke Head Store'],
  );
  const fr = (await call(fin.tok, 'GET', `/api/finance/tx?status=menunggu_pembayaran&q=RV/${x}`)).body.rows[0];
  assert.equal(fr.revisi_n, 1);
  assert.equal((await revisi(hs.tok, 'pelanggan', { hp: '081277777777' })).status, 400, 'sudah divalidasi: terkunci');

  // The Head Store may pull a validated, unpaid transaction back itself; once paid, no more revisions.
  assert.equal((await call(hs.tok, 'POST', `/api/headstore/tx/${tx.id}/kembalikan`, { ke: 'headstore', alasan: 'Cek ulang rekening' })).status, 200);
  assert.equal((await baris()).revisi_n, 2);
  assert.equal((await call(hs.tok, 'POST', `/api/headstore/tx/${tx.id}/validasi`, { ttd: PNG })).status, 200);
  assert.equal((await call(fin.tok, 'POST', `/api/finance/tx/${tx.id}/paid`, { bukti: PNG })).status, 200);
  assert.equal((await call(fin.tok, 'POST', `/api/finance/tx/${tx.id}/kembalikan`, { alasan: 'terlambat sekali' })).status, 400);
  assert.equal((await call(hs.tok, 'POST', `/api/headstore/tx/${tx.id}/kembalikan`, { alasan: 'terlambat sekali' })).status, 400);
});
