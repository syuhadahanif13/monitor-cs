// Beli Emas with other brands, the reason when a sale or purchase does not go through, and both in the CRM API.
// Database tests need TEST_DATABASE_URL (see cek.test.ts).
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

const CSV = `SKU,Product,Weight (g),Sell price,Buyback price
LMK-20,Kitkat Gold,20,46166800,43760000
LMB-5,LM Raja Emas,5,11569000,
LMB-01,LM Raja Emas,0.1,285000,
LMS-B-1-Candi Borobudur,LM Budaya,1,2335000,
LMS-IH-0.5-Idul Adha,LM Idul Adha,0.5,1230000,
LMX-1,Salah Harga,1,2335,
`;

test('daftar harga jual: semua produk sheet, LM Raja Emas lebih dulu, harga tidak wajar dilewati', async () => {
  const { parseHargaJual } = await import('./hargajual.ts');
  const p = parseHargaJual(CSV);
  assert.deepEqual(
    p.map((x) => [x.sku, x.jenis, x.nama]),
    [
      ['LMB-01', 'LM Raja Emas', 'LM Raja Emas 0,1 g'],
      ['LMB-5', 'LM Raja Emas', 'LM Raja Emas 5 g'],
      ['LMK-20', 'Kitkat Gold', 'Kitkat Gold 20 g'],
      ['LMS-B-1-CANDI BOROBUDUR', 'LM Budaya', 'LM Budaya Candi Borobudur 1 g'],
      ['LMS-IH-0.5-IDUL ADHA', 'LM Idul Adha', 'LM Idul Adha 0,5 g'],
    ],
  );
});

test('Beli brand lain + alasan tidak jadi sampai ke API CRM', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { parseHargaJual } = await import('./hargajual.ts');
  const Fastify = (await import('fastify')).default;
  const cors = (await import('@fastify/cors')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  const { crmRoutes } = await import('./crm.ts');
  await applySchema();

  const suffix = randomUUID().slice(0, 8);
  const kode = `TJ-${suffix}`;
  const SN = `AB ${suffix.toUpperCase()}`; // unique, so the test can run again on the same database
  const branch = await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, 'Cabang Uji', 'Jl. Uji', 2000000, now()) RETURNING id`, [kode]);
  const token = randomUUID();
  const counter = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'C1', $2, $3) RETURNING id`, [branch.id, token, randomUUID()]);
  const staff = (u: string, role: string) => one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [branch.id, u.toUpperCase(), u, hashPin(PIN), role]);
  const csRow = await staff(`cs-${suffix}`, 'cs');
  await staff(`admin-${suffix}`, 'superadmin');
  await staff(`hs-${suffix}`, 'headstore');

  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await app.register(cors, { origin: true });
  await app.register(websocket);
  await app.register(routes);
  await app.register(crmRoutes, { prefix: '/api/crm/v1' });
  await app.ready();
  const login = async (username: string) => (await app.inject({ method: 'POST', url: '/api/login', payload: { username, pin: PIN } })).json().token as string;
  const call = async (tok: string | null, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: Record<string, unknown>) => {
    const r = await app.inject({ method, url, headers: tok ? { authorization: `Bearer ${tok}` } : {}, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() };
  };
  const cs = await login(`cs-${suffix}`);
  const admin = await login(`admin-${suffix}`);
  const hs = await login(`hs-${suffix}`);
  const display = (path: string, body: Record<string, unknown>) => call(null, 'POST', `/api/display/${token}/${path}`, body);

  // Transactions are inserted directly: creating one needs a KTP photo and Dukcapil.
  const hargaJual = { sumber: 'google-sheet', diambil: new Date().toISOString(), produk: parseHargaJual(CSV) };
  let n = 0;
  const mulai = async (jenis: string, step: string, status = 'aktif') => {
    const r = await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, harga_jual)
       VALUES ($1,$2,$3,$4,$5,2000000,$6,$7,$8,$9) RETURNING id`,
      [`UJI/${suffix}/${++n}`, branch.id, counter.id, csRow.id, JSON.stringify({ nama: 'PEMBELI UJI', nik: '3201010101010009', hp: '081234567890' }), jenis, step, status, jenis === 'beli' ? JSON.stringify(hargaJual) : null],
    );
    await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [r.id, counter.id]);
    return r.id as string;
  };
  const ttd = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  // ---- beli: daftar harga + brand lain ----
  const a = await mulai('beli', 'produk');
  const add = (id: string, body: Record<string, unknown>) => call(cs, 'POST', `/api/tx/${id}/beli`, body);
  assert.equal((await add(a, { sku: 'LMK-20', jumlah: 1 })).status, 200);
  assert.equal((await add(a, { jenis: ' LM  Antam ', berat: 5, harga: 12_500_000, jumlah: 1 })).status, 200);
  assert.equal((await add(a, { jenis: 'Toko Lokal', berat: 0.5, harga: 1_100_000, jumlah: 1, tanpaSerial: true })).status, 200);
  assert.match((await add(a, { jenis: 'LM Antam', berat: 5, harga: 1_250_000 })).body.error, /tidak wajar/);
  assert.match((await add(a, { jenis: 'lm raja emas', berat: 5, harga: 11_000_000 })).body.error, /daftar harga/);
  assert.equal((await add(a, { jenis: 'LM Antam', berat: 0, harga: 11_000_000 })).status, 400);
  assert.equal((await add(a, { berat: 5, harga: 11_000_000 })).status, 400);

  let tx = (await call(cs, 'GET', `/api/tx/${a}`)).body;
  assert.deepEqual(
    tx.beli.map((b: any) => [b.jenis, b.sku, b.berat, b.harga, b.tanpaSerial]),
    [
      ['Kitkat Gold', 'LMK-20', 20, 46_166_800, false],
      ['LM Antam', null, 5, 12_500_000, false],
      ['Toko Lokal', null, 0.5, 1_100_000, true],
    ],
  );
  // Company account on the nota: branch without a finance group → PT Raja Emas Indonesia; LM Raja Emas → LM REI account.
  const { rekeningBeli } = await import('@rajaemas/shared');
  assert.deepEqual(tx.rekeningBeli, [{ bank: 'BCA', norek: '8693069988', atasNama: 'PT Raja Emas Indonesia', untuk: 'lain', jumlah: 46_166_800 + 12_500_000 + 1_100_000 }]);
  const grupA = { bank: 'BCA', norek: '8693633999', atasNama: 'PT Emas Murni Asli' };
  assert.deepEqual(
    rekeningBeli([{ jenis: 'LM Raja Emas', harga: 2_000_000 }, { jenis: 'LM Antam', harga: 3_000_000 }, { jenis: 'lm raja emas', harga: 1_000_000 }], grupA).map((r) => [r.norek, r.untuk, r.jumlah]),
    [['8694991111', 'lm_rei', 3_000_000], ['8693633999', 'lain', 3_000_000]],
  );
  const ga = await one(`SELECT rekening FROM finance_grup WHERE nama = 'A (EMA)'`);
  if (ga) assert.deepEqual(ga.rekening, grupA, 'migrasi 0014: rekening grup A');
  assert.equal((await call(cs, 'POST', `/api/tx/${a}/step`, { step: 'persetujuan' })).status, 400, 'nomor seri masih kurang');
  const seri = (i: number, serial: string) => call(cs, 'PATCH', `/api/beli/${tx.beli[i].id}`, { serial });
  assert.equal((await seri(0, SN)).status, 200);
  assert.equal((await seri(1, SN)).status, 200, 'nomor yang sama boleh di brand berbeda');
  assert.equal((await seri(2, SN)).status, 400, 'keping tanpa nomor seri');
  assert.equal((await call(cs, 'POST', `/api/tx/${a}/step`, { step: 'persetujuan' })).status, 200);
  // transfer: Head Store, then Finance verifies the money came in (cash alone is settled by the Head Store — po.test.ts)
  const setuju = await display('approve', { setuju: true, metode: 'transfer', pernyataan: true, signature: ttd });
  assert.equal(setuju.status, 200, JSON.stringify(setuju.body));
  const total = 46_166_800 + 12_500_000 + 1_100_000;
  assert.match((await call(cs, 'POST', `/api/tx/${a}/paid`, { metode: 'transfer' })).body.error, /bukti transfer/i, 'transfer: bukti wajib');
  assert.equal((await call(cs, 'POST', `/api/tx/${a}/paid`, { metode: 'transfer', bukti: ttd })).status, 200);
  assert.ok((await call(hs, 'GET', `/api/headstore/tx/${a}`)).body.paidProofUrl, 'bukti transfer tampil di Head Store');
  assert.match((await call(cs, 'POST', `/api/tx/${a}/cancel`, { alasanKode: 'berubah_pikiran' })).body.error, /diverifikasi Head Store \/ Finance/, 'menunggu verifikasi: tidak bisa dibatalkan');

  // ---- survei layanan CS (pertanyaan Google Form) dari tablet ----
  const survei = { disambut: 'ya', pelayanan: 4, fasilitas: 5, hasilDiTablet: 'ya', ditawariMinum: 'tidak', kritik: '  Ruang tunggu nyaman ' };
  assert.match((await display('rating', { survei: { ...survei, fasilitas: 0 } })).body.error, /puas dengan fasilitas/, 'skala 1-5');
  assert.match((await display('rating', { survei: { ...survei, disambut: undefined } })).body.error, /disambut/, 'semua pertanyaan wajib');
  assert.match((await display('rating', { survei: { ...survei, kritik: ' ' } })).body.error, /kritik dan saran/, 'kritik dan saran wajib');
  assert.equal((await display('rating', { survei })).status, 200);
  tx = (await call(cs, 'GET', `/api/tx/${a}`)).body;
  assert.equal(tx.rating, 4, 'rating CS dari jawaban pelayanan');
  assert.equal(tx.ratingComment, 'Ruang tunggu nyaman');
  assert.deepEqual(tx.survei, { ...survei, kritik: 'Ruang tunggu nyaman' });

  // ---- beli: Finance memastikan uang sudah masuk sebelum logam mulia diserahkan ----
  tx = (await call(cs, 'GET', `/api/tx/${a}`)).body;
  assert.equal(tx.status, 'menunggu_pembayaran', 'dicatat CS, belum dibayar');
  assert.ok(tx.masuk.diajukanAt);
  assert.equal((await display('receipt', { konfirmasi: true, signature: ttd })).status, 400, 'serah terima menunggu Finance');
  assert.equal((await call(cs, 'GET', '/api/finance/masuk')).status, 403);
  // Head Store validates the record first: until then Finance does not see it
  assert.deepEqual((await call(admin, 'GET', `/api/finance/masuk?q=UJI/${suffix}/`)).body.rows, [], 'belum divalidasi Head Store');
  assert.equal((await call(admin, 'POST', `/api/finance/masuk/${a}/verifikasi`)).status, 400, 'belum divalidasi Head Store');
  const hsPerlu = (await call(hs, 'GET', `/api/headstore/tx?tab=perlu&q=UJI/${suffix}/`)).body;
  assert.deepEqual(hsPerlu.rows.map((r: any) => [r.id, r.jenis, r.n_item]), [[a, 'beli', 3]], 'beli masuk antrean Head Store');
  assert.equal((await call(hs, 'GET', `/api/headstore/tx/${a}`)).body.jenis, 'beli');
  assert.equal((await call(hs, 'POST', `/api/headstore/tx/${a}/tolak`, { alasan: 'tidak boleh' })).status, 400, 'beli tidak ditolak, dikembalikan');
  assert.equal((await call(hs, 'POST', `/api/headstore/tx/${a}/validasi`, {})).status, 200, 'beli tanpa tanda tangan');
  assert.equal((await call(hs, 'POST', `/api/headstore/tx/${a}/validasi`, {})).status, 400, 'sudah divalidasi');
  assert.deepEqual((await call(hs, 'GET', `/api/headstore/tx?tab=perlu&q=UJI/${suffix}/`)).body.rows, []);
  // pulled back, then validated again
  assert.equal((await call(hs, 'POST', `/api/headstore/tx/${a}/beli-kembalikan`, { ke: 'headstore', alasan: 'cek ulang nomor seri' })).status, 200);
  assert.deepEqual((await call(admin, 'GET', `/api/finance/masuk?q=UJI/${suffix}/`)).body.rows, [], 'ditarik Head Store');
  assert.equal((await call(hs, 'POST', `/api/headstore/tx/${a}/validasi`, {})).status, 200);
  assert.deepEqual((await call(admin, 'GET', `/api/finance/masuk?q=UJI/${suffix}/`)).body.rows.map((r: any) => r.id), [a]);
  assert.equal((await call(admin, 'POST', `/api/finance/masuk/${a}/tolak`, { alasan: '' })).status, 400, 'alasan wajib');
  assert.equal((await call(admin, 'POST', `/api/finance/masuk/${a}/tolak`, { alasan: 'Transfer belum ada di mutasi rekening' })).status, 200);
  tx = (await call(cs, 'GET', `/api/tx/${a}`)).body;
  assert.equal(tx.masuk.diajukanAt, null);
  assert.equal(tx.masuk.ditolak.alasan, 'Transfer belum ada di mutasi rekening');
  assert.deepEqual(tx.pembayaran, { metode: 'transfer' });
  assert.equal((await call(admin, 'POST', `/api/finance/masuk/${a}/verifikasi`)).status, 400, 'tidak sedang menunggu');
  assert.equal((await call(cs, 'POST', `/api/tx/${a}/paid`, { metode: 'transfer', bukti: ttd })).status, 200, 'dicatat ulang');
  assert.equal((await call(admin, 'POST', `/api/finance/masuk/${a}/verifikasi`)).status, 400, 'dicatat ulang: validasi Head Store lagi');
  // Head Store sends it back to the CS: the record is dropped with the reason
  assert.equal((await call(hs, 'POST', `/api/headstore/tx/${a}/beli-kembalikan`, { ke: 'cs', alasan: 'Uang diterima tertulis salah' })).status, 200);
  tx = (await call(cs, 'GET', `/api/tx/${a}`)).body;
  assert.equal(tx.masuk.diajukanAt, null);
  assert.match(tx.masuk.ditolak.oleh, /Head Store/);
  assert.equal((await call(cs, 'POST', `/api/tx/${a}/paid`, { metode: 'transfer', bukti: ttd })).status, 200, 'dicatat ulang lagi');
  assert.equal((await call(hs, 'POST', `/api/headstore/tx/${a}/validasi`, {})).status, 200);
  assert.equal((await call(admin, 'POST', `/api/finance/masuk/${a}/verifikasi`)).status, 200);
  assert.equal((await call(hs, 'POST', `/api/headstore/tx/${a}/beli-kembalikan`, { ke: 'headstore', alasan: 'terlambat' })).status, 400, 'sudah diverifikasi Finance');
  tx = (await call(cs, 'GET', `/api/tx/${a}`)).body;
  assert.equal(tx.status, 'dibayar');
  assert.equal(tx.masuk.ditolak, null);
  assert.ok(tx.masuk.verifAt);
  assert.equal(tx.paidBy, `CS-${suffix}`.toUpperCase(), 'dibayar ke CS yang mencatat');
  assert.deepEqual((await call(admin, 'GET', `/api/finance/masuk?q=UJI/${suffix}/`)).body.rows, [], 'tidak menunggu lagi');
  assert.deepEqual((await call(admin, 'GET', `/api/finance/masuk?status=selesai&q=UJI/${suffix}/`)).body.rows.map((r: any) => r.id), [a]);
  assert.equal((await call(cs, 'POST', `/api/tx/${a}/cancel`, { alasanKode: 'berubah_pikiran' })).status, 400, 'sudah dibayar: tidak bisa dibatalkan');
  assert.equal((await display('receipt', { konfirmasi: true, signature: ttd })).status, 200, 'serah terima setelah diverifikasi');

  // ---- beli: tanda tangan lalu tidak jadi membayar; nomor seri lepas ----
  const b = await mulai('beli', 'produk');
  await add(b, { jenis: 'LM ANTAM', berat: 10, harga: 25_000_000 });
  tx = (await call(cs, 'GET', `/api/tx/${b}`)).body;
  assert.match((await seri(0, SN)).body.error, /sudah tercatat terjual/, 'nomor seri ganda di brand yang sama');
  assert.equal((await seri(0, `${SN}-2`)).status, 200);
  await call(cs, 'POST', `/api/tx/${b}/step`, { step: 'persetujuan' });
  await display('approve', { setuju: true, metode: 'transfer', pernyataan: true, signature: ttd });
  assert.equal((await call(cs, 'POST', `/api/tx/${b}/cancel`, {})).status, 400, 'alasan wajib');
  assert.equal((await call(cs, 'POST', `/api/tx/${b}/cancel`, { alasanKode: 'lainnya' })).status, 400, 'lainnya wajib ditulis');
  assert.equal((await call(cs, 'POST', `/api/tx/${b}/cancel`, { alasanKode: 'hasil_tidak_sesuai' })).status, 400, 'alasan jual tidak berlaku untuk beli');
  assert.equal((await call(cs, 'POST', `/api/tx/${b}/cancel`, { alasanKode: 'dana_belum_cukup', catatan: 'kurang 2 juta' })).status, 200);
  assert.equal((await one('SELECT aktif FROM beli_items WHERE tx_id = $1', [b])).aktif, false);

  // ---- beli: split payment — part cash at the counter, the rest by transfer ----
  const sp = await mulai('beli', 'produk');
  await add(sp, { jenis: 'LM ANTAM', berat: 10, harga: 25_000_000 });
  tx = (await call(cs, 'GET', `/api/tx/${sp}`)).body;
  assert.equal((await seri(0, `${SN}-3`)).status, 200);
  await call(cs, 'POST', `/api/tx/${sp}/step`, { step: 'persetujuan' });
  assert.equal((await display('approve', { setuju: true, metode: 'cicil', pernyataan: true, signature: ttd })).status, 400, 'metode tidak dikenal');
  assert.equal((await display('approve', { setuju: true, metode: 'campuran', pernyataan: true, signature: ttd })).status, 200);
  assert.deepEqual((await call(cs, 'GET', `/api/tx/${sp}`)).body.pembayaran, { metode: 'campuran' });
  const bayar = (b: Record<string, unknown>) => call(cs, 'POST', `/api/tx/${sp}/paid`, { metode: 'campuran', ...b });
  assert.match((await bayar({ bukti: ttd, bukti2: ttd })).body.error, /jumlah yang dibayar tunai/, 'bagian tunai wajib');
  assert.match((await bayar({ tunai: 25_000_000, bukti: ttd, bukti2: ttd })).body.error, /kurang dari total/, 'tunai < total');
  assert.match((await bayar({ tunai: 10_000_000, bukti2: ttd })).body.error, /bukti transfer/, 'bukti transfer wajib');
  assert.match((await bayar({ tunai: 10_000_000, bukti: ttd })).body.error, /Foto uang tunai/, 'foto uang tunai wajib');
  assert.match((await bayar({ tunai: 10_000_000, diterima: 9_000_000, bukti: ttd, bukti2: ttd })).body.error, /kurang dari bagian tunai/);
  assert.equal((await bayar({ tunai: 10_000_000, diterima: 10_050_000, bukti: ttd, bukti2: ttd })).status, 200);
  tx = (await call(cs, 'GET', `/api/tx/${sp}`)).body;
  assert.deepEqual(tx.pembayaran, { metode: 'campuran', tunai: 10_000_000, transfer: 15_000_000, diterima: 10_050_000 });
  assert.ok(tx.paidProofUrl && tx.paidProof2Url, 'bukti transfer dan foto uang tunai');
  assert.equal((await call(hs, 'POST', `/api/headstore/tx/${sp}/validasi`, {})).status, 200);
  const masukE = (await call(admin, 'GET', `/api/finance/masuk?q=UJI/${suffix}/`)).body.rows.find((r: any) => r.id === sp);
  assert.ok(masukE?.buktiUrl && masukE.bukti2Url, 'Finance melihat kedua bukti');
  // Finance: transfer not on the statement yet → back to the CS, both proofs and amounts dropped
  assert.equal((await call(admin, 'POST', `/api/finance/masuk/${sp}/tolak`, { alasan: 'Transfer sisanya belum masuk' })).status, 200);
  tx = (await call(cs, 'GET', `/api/tx/${sp}`)).body;
  assert.deepEqual(tx.pembayaran, { metode: 'campuran' });
  assert.equal(tx.paidProof2Url, null);
  assert.equal((await bayar({ tunai: 10_000_000, bukti: ttd, bukti2: ttd })).status, 200, 'dicatat ulang');
  assert.equal((await call(hs, 'POST', `/api/headstore/tx/${sp}/validasi`, {})).status, 200);
  assert.equal((await call(admin, 'POST', `/api/finance/masuk/${sp}/verifikasi`)).status, 200);
  assert.equal((await call(cs, 'GET', `/api/tx/${sp}`)).body.status, 'dibayar');
  // bank reconciliation matches the transfer part only
  const { JUMLAH_TRANSFER } = await import('./rekonsiliasi.ts');
  assert.equal(Number((await one(`SELECT ${JUMLAH_TRANSFER} AS j FROM transactions t WHERE t.id = $1`, [sp])).j), 15_000_000);
  assert.equal(Number((await one(`SELECT ${JUMLAH_TRANSFER} AS j FROM transactions t WHERE t.id = $1`, [a])).j), total, 'selain campuran: total');
  assert.equal((await display('receipt', { konfirmasi: true, signature: ttd })).status, 200, 'serah terima campuran');

  // ---- beli: LM Raja Emas + LM Antam in one nota → two company accounts, one transfer proof per account ----
  const dua = await mulai('beli', 'produk');
  assert.equal((await add(dua, { sku: 'LMB-5', jumlah: 1 })).status, 200);
  assert.equal((await add(dua, { jenis: 'LM Antam', berat: 5, harga: 12_500_000, jumlah: 1 })).status, 200);
  tx = (await call(cs, 'GET', `/api/tx/${dua}`)).body;
  assert.deepEqual(tx.rekeningBeli.map((r: any) => [r.untuk, r.norek, r.jumlah]), [['lm_rei', '8694991111', 11_569_000], ['lain', '8693069988', 12_500_000]]);
  assert.equal((await seri(0, `${SN}-4`)).status, 200);
  assert.equal((await seri(1, `${SN}-5`)).status, 200);
  assert.equal((await call(cs, 'POST', `/api/tx/${dua}/step`, { step: 'persetujuan' })).status, 200);
  assert.equal((await display('approve', { setuju: true, metode: 'transfer', pernyataan: true, signature: ttd })).status, 200);
  const bayarDua = (b: Record<string, unknown>) => call(cs, 'POST', `/api/tx/${dua}/paid`, { metode: 'transfer', ...b });
  assert.match((await bayarDua({ bukti: ttd })).body.error, /8694991111.*8693069988/, 'satu bukti saja tidak cukup untuk dua rekening');
  assert.match((await bayarDua({ buktiRekening: { lm_rei: ttd } })).body.error, /8693069988/, 'bukti rekening brand lain wajib');
  assert.equal((await bayarDua({ buktiRekening: { lm_rei: ttd, lain: ttd } })).status, 200);
  tx = (await call(cs, 'GET', `/api/tx/${dua}`)).body;
  assert.deepEqual(tx.buktiRekening.map((r: any) => [r.untuk, r.norek, r.jumlah, !!r.url]), [['lm_rei', '8694991111', 11_569_000, true], ['lain', '8693069988', 12_500_000, true]]);
  assert.ok(tx.paidProofUrl, 'bukti pertama tetap di paidProofUrl');
  assert.equal((await call(hs, 'POST', `/api/headstore/tx/${dua}/validasi`, {})).status, 200);
  const masukDua = (await call(admin, 'GET', `/api/finance/masuk?q=UJI/${suffix}/`)).body.rows.find((r: any) => r.id === dua);
  assert.deepEqual(masukDua.buktiRekening.map((r: any) => [r.untuk, !!r.url]), [['lm_rei', true], ['lain', true]], 'Finance melihat bukti tiap rekening');
  assert.equal((await call(admin, 'POST', `/api/finance/masuk/${dua}/tolak`, { alasan: 'Transfer LM Antam belum masuk' })).status, 200);
  assert.deepEqual((await call(cs, 'GET', `/api/tx/${dua}`)).body.buktiRekening, [], 'ditolak: bukti tiap rekening dikosongkan');
  // split payment: the cash may cover one account, so one proof is enough
  assert.equal((await bayarDua({ metode: 'campuran', tunai: 11_569_000, bukti2: ttd, buktiRekening: {} })).status, 400, 'campuran: minimal satu bukti');
  const campurDua = await bayarDua({ metode: 'campuran', tunai: 11_569_000, bukti2: ttd, buktiRekening: { lain: ttd } });
  assert.equal(campurDua.status, 200, JSON.stringify(campurDua.body));
  assert.deepEqual((await call(cs, 'GET', `/api/tx/${dua}`)).body.buktiRekening.map((r: any) => r.untuk), ['lain']);

  // ---- beli: Split dipilih CS di Persetujuan, direncanakan per rekening; bukti tiap pembayaran di Pembayaran ----
  const { cekRencanaSplit } = await import('@rajaemas/shared');
  const duaRek = [{ untuk: 'lm_rei' as const, jumlah: 11_569_000 }, { untuk: 'lain' as const, jumlah: 12_500_000 }];
  assert.equal(
    cekRencanaSplit([{ cara: 'tunai', jumlah: 5_000_000, untuk: 'lm_rei' }, { cara: 'transfer', jumlah: 6_569_000, untuk: 'lm_rei' }, { cara: 'tunai', jumlah: 12_500_000, untuk: 'lain' }], duaRek),
    null,
    'tiap rekening dibagi sendiri, satu tunai per rekening',
  );
  assert.match(cekRencanaSplit([{ cara: 'transfer', jumlah: 11_569_000, untuk: 'lm_rei' }, { cara: 'transfer', jumlah: 12_000_000, untuk: 'lain' }], duaRek) ?? '', /harus sama dengan 12\.500\.000/);
  assert.match(cekRencanaSplit([{ cara: 'transfer', jumlah: 5_000_000, untuk: 'lm_rei' }, { cara: 'transfer', jumlah: 6_569_000, untuk: 'lm_rei' }], duaRek) ?? '', /minimal satu pembayaran/);
  const bagi2 = (id: string, bagian: unknown[]) => call(cs, 'POST', `/api/tx/${id}/paid`, { metode: 'bagi', bagian });
  const sb = await mulai('beli', 'produk');
  assert.equal((await add(sb, { jenis: 'LM Antam', berat: 10, harga: 25_000_000, jumlah: 1 })).status, 200);
  tx = (await call(cs, 'GET', `/api/tx/${sb}`)).body;
  assert.equal((await seri(0, `${SN}-SB`)).status, 200);
  const rencanaSb = (bagian: unknown[]) => call(cs, 'POST', `/api/tx/${sb}/metode-beli`, { metode: 'bagi', bagian });
  assert.equal((await rencanaSb([{ cara: 'transfer', jumlah: 25_000_000, untuk: 'lain' }])).status, 400, 'baru bisa di tahap Persetujuan');
  assert.equal((await call(cs, 'POST', `/api/tx/${sb}/step`, { step: 'persetujuan' })).status, 200);
  assert.match((await display('approve', { setuju: true, metode: 'bagi', pernyataan: true, signature: ttd })).body.error, /Petugas belum memilih/, 'split tidak dipilih pembeli di tablet');
  assert.match((await rencanaSb([{ cara: 'transfer', jumlah: 25_000_000, untuk: 'lain' }])).body.error, /minimal 2/);
  assert.match((await rencanaSb([{ cara: 'transfer', jumlah: 15_000_000, untuk: 'lain' }, { cara: 'transfer', jumlah: 9_000_000, untuk: 'lain' }])).body.error, /harus sama dengan/);
  assert.match((await rencanaSb([{ cara: 'tunai', jumlah: 15_000_000, untuk: 'lain' }, { cara: 'tunai', jumlah: 10_000_000, untuk: 'lain' }])).body.error, /Tunai paling banyak satu/);
  const rencana = [
    { cara: 'transfer', jumlah: 12_000_000, untuk: 'lain' },
    { cara: 'transfer', jumlah: 8_000_000, untuk: 'lain' },
    { cara: 'tunai', jumlah: 5_000_000, untuk: 'lain' },
  ];
  assert.equal((await rencanaSb(rencana)).status, 200);
  tx = (await call(cs, 'GET', `/api/tx/${sb}`)).body;
  assert.deepEqual(tx.pembayaran, { metode: 'bagi', tunai: 5_000_000, transfer: 20_000_000, bagian: rencana });
  // the tablet shows it read-only and signs; what it might still send is ignored
  assert.equal((await display('approve', { setuju: true, metode: 'tunai', pernyataan: true, signature: ttd })).status, 200, 'pembeli menandatangani split dari CS');
  tx = (await call(cs, 'GET', `/api/tx/${sb}`)).body;
  assert.deepEqual(tx.pembayaran.bagian, rencana, 'rencana ikut ditandatangani');
  assert.match((await bagi2(sb, [{ bukti: ttd }, { bukti: ttd }])).body.error, /3 pembayaran/);
  assert.match((await bagi2(sb, [{ bukti: ttd }, { bukti: ttd }, {}])).body.error, /Pembayaran 3: unggah foto uang tunai/);
  // amounts come from the plan, not from the upload
  const okSb = await bagi2(sb, [{ cara: 'tunai', jumlah: 1, bukti: ttd }, { bukti: ttd }, { bukti: ttd }]);
  assert.equal(okSb.status, 200, JSON.stringify(okSb.body));
  tx = (await call(cs, 'GET', `/api/tx/${sb}`)).body;
  assert.equal(tx.pembayaran.metode, 'bagi');
  assert.deepEqual([tx.pembayaran.tunai, tx.pembayaran.transfer], [5_000_000, 20_000_000]);
  assert.deepEqual(tx.buktiBagian.map((b: any) => [b.cara, b.jumlah, b.untuk, !!b.url]), [['transfer', 12_000_000, 'lain', true], ['transfer', 8_000_000, 'lain', true], ['tunai', 5_000_000, 'lain', true]]);
  assert.equal((await call(hs, 'POST', `/api/headstore/tx/${sb}/validasi`, {})).status, 200);
  const masukSb = (await call(admin, 'GET', `/api/finance/masuk?q=UJI/${suffix}/`)).body.rows.find((r: any) => r.id === sb);
  assert.equal(masukSb.buktiBagian.length, 3, 'Finance melihat bukti tiap pembayaran');
  assert.equal((await call(admin, 'POST', `/api/finance/masuk/${sb}/tolak`, { alasan: 'Transfer kedua belum masuk' })).status, 200);
  tx = (await call(cs, 'GET', `/api/tx/${sb}`)).body;
  assert.deepEqual(tx.buktiBagian, [], 'ditolak: bukti split dikosongkan');
  assert.deepEqual(tx.pembayaran.bagian, rencana, 'ditolak: rencana yang ditandatangani tetap');
  const ulangSb = await bagi2(sb, [{ bukti: ttd }, { bukti: ttd }, { bukti: ttd }]);
  assert.equal(ulangSb.status, 200, 'dicatat ulang');

  // ---- jual: pelanggan menolak di tablet ----
  const c = await mulai('jual', 'persetujuan');
  assert.equal((await display('approve', { setuju: false })).status, 400, 'alasan wajib di tablet');
  assert.equal((await display('approve', { setuju: false, alasanKode: 'salah_input' })).status, 400, 'alasan khusus petugas');
  assert.equal((await display('approve', { setuju: false, alasanKode: 'harga_tidak_cocok' })).status, 200);
  const row = await one('SELECT status, batal_kode, batal_alasan, batal_catatan, batal_oleh, batal_nama FROM transactions WHERE id = $1', [c]);
  assert.deepEqual({ ...row }, { status: 'batal', batal_kode: 'harga_tidak_cocok', batal_alasan: 'Harga belum cocok', batal_catatan: null, batal_oleh: 'pelanggan', batal_nama: null });

  // ---- jual: ditolak Head Store ----
  const d = await mulai('jual', 'pembayaran', 'menunggu_validasi');
  assert.equal((await call(hs, 'POST', `/api/headstore/tx/${d}/tolak`, { alasan: 'Berat tidak cocok' })).status, 200);
  const riwayat = (await call(cs, 'GET', '/api/transactions')).body;
  assert.equal(riwayat.find((r: any) => r.id === d).batal_kode, 'ditolak_head_store');


  // ---- Riwayat: laporan XRF hanya untuk item yang punya hasil XRF ----
  const x1 = await one(`INSERT INTO items (tx_id, no, nama, report_code) VALUES ($1, 1, 'Cincin', $2) RETURNING id`, [d, `A${suffix}`]);
  await q(`INSERT INTO items (tx_id, no, nama, report_code) VALUES ($1, 2, 'Gelang', $2)`, [d, `B${suffix}`]);
  await q(`INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, measured_at, row_hash) VALUES ($1, $2, 'awal', 75, '[]', now(), 'uji')`, [counter.id, x1.id]);
  const { xrf } = (await call(cs, 'GET', '/api/transactions')).body.find((r: any) => r.id === d);
  assert.deepEqual(xrf.map((i: any) => [i.no, i.nama]), [[1, 'Cincin']]);
  // the link opens the report PDF; the same report as data sits at the path without /pdf
  assert.match(xrf[0].url, /^\/api\/public\/laporan\/.+\/pdf$/);
  assert.equal((await call(null, 'GET', xrf[0].url.replace(/\/pdf$/, ''))).body.item.id, x1.id);

  // ---- data lama: batal sebelum kolom ini ada, diisi dari audit log saat server mulai ----
  const e = await mulai('jual', 'cek', 'batal');
  await q(`INSERT INTO audit_log (tx_id, actor, action, data) VALUES ($1, 'CS LAMA', 'tx.cancel', '{"alasan":"pelanggan pergi"}')`, [e]);
  const f = await mulai('beli', 'persetujuan', 'batal');
  await q(`INSERT INTO audit_log (tx_id, actor, action, data) VALUES ($1, 'pelanggan', 'tx.decline', '{"total":1}')`, [f]);
  await q(`DELETE FROM schema_migrations WHERE versi = '0001'`); // a database from before the baseline: it runs once
  await applySchema();
  const g = await mulai('jual', 'cek');
  await q('UPDATE transactions SET demo = true WHERE id = $1', [g]);

  // ---- CRM ----
  const key = (await call(admin, 'POST', '/api/admin/api-keys', { name: 'Tes', branchOnly: true })).body.key as string;
  const visits = async (qs: string) => {
    const r = await call(key, 'GET', `/api/crm/v1/visits?limit=100${qs}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.data as any[];
  };
  const ids = (v: any[]) => v.map((x) => x.id).sort();
  const semua = await visits('');
  const v = (id: string) => semua.find((x) => x.id === id);
  assert.equal(semua.length, 10); // incl. the two-account beli (LM Raja Emas + LM Antam) and the split bill
  assert.deepEqual(
    [v(sb).payment.method, v(sb).payment.cash_amount, v(sb).payment.transfer_amount, v(sb).payment.parts],
    ['campuran', 5_000_000, 20_000_000, [{ method: 'transfer', amount: 12_000_000 }, { method: 'transfer', amount: 8_000_000 }, { method: 'tunai', amount: 5_000_000 }]],
    'CRM: split bill dikirim sebagai campuran dengan rincian tiap pembayaran',
  );
  assert.deepEqual(
    [v(sp).outcome, v(sp).payment.method, v(sp).payment.cash_amount, v(sp).payment.transfer_amount],
    ['sold', 'campuran', 10_000_000, 15_000_000],
    'CRM: pembayaran terpisah',
  );
  assert.deepEqual([v(a).payment.cash_amount, v(a).payment.transfer_amount], [null, null]);
  assert.deepEqual([v(a).deal, v(a).outcome, v(a).cancellation, v(a).totals.nota_total], [true, 'sold', null, total]);
  assert.deepEqual(v(a).purchased_bars[1], {
    no: 2, gold_type: 'LM Antam', sku: null, name: 'LM Antam 5 g', weight_g: 5, serial_number: SN, price: 12_500_000, price_per_gram: 2_500_000, price_source: 'manual',
  });
  assert.deepEqual([v(b).deal, v(b).outcome, v(b).cancel_reason], [false, 'cancelled', 'Dana belum cukup — kurang 2 juta']);
  assert.equal(v(b).totals.nota_total, null);
  assert.equal(v(b).purchased_bars.length, 1, 'emas yang sempat dipilih tetap terlihat');
  assert.deepEqual([v(b).cancellation.reason_code, v(b).cancellation.by, v(b).cancellation.by_name], ['dana_belum_cukup', 'staff', `CS-${suffix}`.toUpperCase()]);
  assert.deepEqual([v(c).deal, v(c).outcome, v(c).cancellation.by], [false, 'cancelled_by_customer', 'customer']);
  assert.ok(v(c).cancellation.at && v(c).cancelled_at);
  assert.deepEqual([v(d).cancellation.reason_code, v(d).cancellation.note, v(d).cancellation.by], ['ditolak_head_store', 'Berat tidak cocok', 'head_store']);
  assert.deepEqual([v(e).cancellation.reason_code, v(e).cancel_reason, v(e).cancellation.by_name], ['lainnya', 'pelanggan pergi', 'CS LAMA']);
  assert.deepEqual([v(f).outcome, v(f).cancellation.reason_code], ['cancelled_by_customer', null]);
  assert.deepEqual([v(g).deal, v(g).is_demo], [null, true]);
  assert.deepEqual(ids(await visits('&outcome=sold')), [a, sp, dua, sb].sort());
  assert.deepEqual(ids(await visits('&outcome=cancelled_by_customer,cancelled')), [b, c, d, e, f].sort());
  assert.deepEqual(ids(await visits('&type=beli&outcome=cancelled')), [b]);
  assert.deepEqual(ids(await visits('&reason_code=harga_tidak_cocok')), [c]);
  assert.equal((await visits('&exclude_demo=true')).length, 9);
  assert.equal((await call(key, 'GET', '/api/crm/v1/visits?outcome=toString')).status, 400);

  // ---- CRM: alasan terakhir per pelanggan ----
  const NIK = '3201010101010009';
  await q(`INSERT INTO customers (nik, nama) VALUES ($1, 'PEMBELI UJI') ON CONFLICT DO NOTHING`, [NIK]);
  const terakhir = async () => {
    const satu = (await call(key, 'GET', `/api/crm/v1/customers/${NIK}`)).body.data.last_cancellation;
    assert.deepEqual((await call(key, 'GET', `/api/crm/v1/customers?nik=${NIK}`)).body.data[0].last_cancellation, satu);
    return satu;
  };
  const h = await mulai('jual', 'cek');
  assert.equal((await call(cs, 'POST', `/api/tx/${h}/cancel`, { alasanKode: 'lainnya', catatan: 'surat tertinggal' })).status, 200);
  const l = await terakhir();
  assert.deepEqual([l.visit_id, l.transaction_type, l.reason_code, l.note, l.cancel_reason, l.by, l.branch.id], [h, 'jual', 'lainnya', 'surat tertinggal', 'surat tertinggal', 'staff', branch.id]);
  assert.ok(l.at);
  const salah = await mulai('jual', 'cek');
  assert.equal((await call(cs, 'POST', `/api/tx/${salah}/cancel`, { alasanKode: 'salah_input' })).status, 200);
  assert.equal((await terakhir()).visit_id, h, 'salah input bukan alasan pelanggan');
  await q(`UPDATE transactions SET status = 'aktif' WHERE branch_id = $1 AND status = 'batal'`, [branch.id]);
  assert.equal(await terakhir(), null);
  // ---- nota: tanda tangan berurutan pelanggan → CS → Head Store ----
  const TTD = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  const nt = await mulai('jual', 'pembayaran', 'menunggu_validasi');
  assert.match((await call(hs, 'POST', `/api/headstore/tx/${nt}/validasi`, { ttd: TTD, ttdSesuaiKtp: true })).body.error, /CS belum menandatangani/);
  assert.equal((await call(cs, 'POST', `/api/tx/${nt}/ttd-cs`, { ttd: 'bukan gambar', ttdSesuaiKtp: true })).status, 400);
  // CS harus mencocokkan tanda tangan pelanggan dengan KTP dulu
  assert.match((await call(cs, 'POST', `/api/tx/${nt}/ttd-cs`, { ttd: TTD })).body.error, /tanda tangan di KTP/);
  assert.equal((await call(cs, 'POST', `/api/tx/${nt}/ttd-cs`, { ttd: TTD, ttdSesuaiKtp: true })).status, 200);
  assert.ok((await call(cs, 'GET', `/api/tx/${nt}`)).body.ttdKtpCek?.at, 'cek TTD vs KTP tercatat');
  assert.equal((await call(cs, 'POST', `/api/tx/${nt}/ttd-cs`, { ttd: TTD, ttdSesuaiKtp: true })).status, 400, 'sekali saja');
  assert.match((await call(hs, 'POST', `/api/headstore/tx/${nt}/validasi`, {})).body.error, /Tanda tangan Head Store wajib/);
  assert.equal((await call(hs, 'POST', `/api/headstore/tx/${nt}/validasi`, { ttd: TTD, catatan: 'ok' })).status, 200);
  const tn = await one('SELECT status, cs_ttd_nama, cs_ttd_path IS NOT NULL AS cs, hs_ttd_path IS NOT NULL AS hs FROM transactions WHERE id = $1', [nt]);
  assert.deepEqual({ ...tn }, { status: 'menunggu_pembayaran', cs_ttd_nama: `CS-${suffix}`.toUpperCase(), cs: true, hs: true });
  assert.equal((await call(cs, 'POST', `/api/tx/${nt}/ttd-cs`, { ttd: TTD, ttdSesuaiKtp: true })).status, 400, 'setelah validasi tidak bisa lagi');
  // beli: CS signs the nota once the payment is recorded ("Diterbitkan oleh")
  const nb = await mulai('beli', 'pembayaran', 'menunggu_pembayaran');
  assert.match((await call(cs, 'POST', `/api/tx/${nb}/ttd-cs`, { ttd: TTD, ttdSesuaiKtp: true })).body.error, /setelah pembayaran dicatat/);
  await q(`UPDATE transactions SET status = 'dibayar' WHERE id = $1`, [nb]);
  assert.equal((await call(cs, 'POST', `/api/tx/${nb}/ttd-cs`, { ttd: TTD, ttdSesuaiKtp: true })).status, 200);
  assert.equal((await call(cs, 'POST', `/api/tx/${nb}/ttd-cs`, { ttd: TTD, ttdSesuaiKtp: true })).status, 400, 'sekali saja');
  assert.equal((await one('SELECT cs_ttd_path IS NOT NULL AS ada FROM transactions WHERE id = $1', [nb])).ada, true);
  const nc = await mulai('cek', 'cek', 'lunas');
  assert.equal((await call(cs, 'POST', `/api/tx/${nc}/ttd-cs`, { ttd: TTD, ttdSesuaiKtp: true })).status, 400, 'cek emas tanpa ttd CS');

  // ---- invalidasi: hanya transaksi yang sudah dibayar, dengan alasan ----
  assert.match((await call(hs, 'POST', `/api/headstore/tx/${nt}/invalidasi`, { alasan: 'salah input berat emas' })).body.error, /belum selesai/);
  await q(`UPDATE transactions SET status = 'lunas', paid_at = now() WHERE id = $1`, [nt]);
  assert.equal((await call(cs, 'POST', `/api/headstore/tx/${nt}/invalidasi`, { alasan: 'salah input berat emas' })).status, 403, 'CS tidak boleh');
  assert.equal((await call(hs, 'POST', `/api/headstore/tx/${nt}/invalidasi`, { alasan: 'salah' })).status, 400, 'alasan terlalu pendek');
  assert.equal((await call(hs, 'POST', `/api/headstore/tx/${nt}/invalidasi`, { alasan: 'salah input berat emas' })).status, 200);
  assert.equal((await call(hs, 'POST', `/api/headstore/tx/${nt}/invalidasi`, { alasan: 'salah input berat emas' })).status, 400, 'sekali saja');
  const inv = (await call(hs, 'GET', `/api/headstore/tx/${nt}`)).body;
  assert.deepEqual([inv.status, inv.invalid.alasan, inv.invalid.oleh], ['lunas', 'salah input berat emas', `HS-${suffix}`.toUpperCase()]);
  const vis = (await call(key, 'GET', `/api/crm/v1/visits/${nt}`)).body;
  assert.equal((vis.data ?? vis).invalidation?.reason, 'salah input berat emas');
});
