// PO (pre-order) beli LM, and a cash beli without Finance: ordered without serial numbers, paid in full (cash: Head Store only; transfer: Finance too),
// no cancellation once paid, Head Store marks the goods arrived, a CS picks it up at a counter of the same store
// (serial numbers entered then), the customer signs the handover. Needs TEST_DATABASE_URL (see cek.test.ts).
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

const CSV = `SKU,Product,Weight (g),Sell price,Buyback price
LMB-5,LM Raja Emas,5,11569000,
LMK-20,Kitkat Gold,20,46166800,43760000
`;
const TTD = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('PO beli LM: pesan, lunas, barang tiba, diambil', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { parseHargaJual } = await import('./hargajual.ts');
  const { hariIniWib } = await import('./routes/bersama.ts');
  const { waPesan, pernyataanPemesanan } = await import('@rajaemas/shared');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  await applySchema();

  const x = randomUUID().slice(0, 8);
  const branch = await one(`INSERT INTO branches (kode, nama, alamat, harga_murni) VALUES ($1, $2, 'Jl. Uji', 2000000) RETURNING id`, [`PO-${x}`, `Cabang PO ${x}`]);
  const lain = await one(`INSERT INTO branches (kode, nama, alamat, harga_murni) VALUES ($1, $2, 'Jl. Lain', 2000000) RETURNING id`, [`PL-${x}`, `Cabang Lain ${x}`]);
  const tok1 = randomUUID();
  const tok2 = randomUUID();
  const c1 = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [branch.id, tok1, randomUUID()]);
  const c2 = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 2', $2, $3) RETURNING id`, [branch.id, tok2, randomUUID()]);

  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await app.register(websocket);
  await app.register(routes);
  await app.ready();
  const akun = async (u: string, role: string, b = branch.id) => {
    const s = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [b, u.toUpperCase(), u, hashPin(PIN), role]);
    const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } });
    return { id: s.id as string, tok: r.json().token as string };
  };
  const cs = await akun(`cs-${x}`, 'cs');
  const cs2 = await akun(`cs2-${x}`, 'cs');
  const hs = await akun(`hs-${x}`, 'headstore');
  const fin = await akun(`fin-${x}`, 'finance');
  const hsLain = await akun(`hsl-${x}`, 'headstore', lain.id);
  const call = async (tok: string | null, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
    const r = await app.inject({ method, url, headers: tok ? { authorization: `Bearer ${tok}` } : {}, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() };
  };
  const display = (token: string, path: string, body: object) => call(null, 'POST', `/api/display/${token}/${path}`, body);
  const lihat = async (id: string) => (await call(hs.tok, 'GET', `/api/tx/${id}`)).body;

  const hargaJual = { sumber: 'google-sheet', diambil: new Date().toISOString(), produk: parseHargaJual(CSV) };
  let n = 0;
  const mulai = async () => {
    const r = await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, harga_jual)
       VALUES ($1,$2,$3,$4,$5,2000000,'beli','produk','aktif',$6) RETURNING id`,
      [`PO/${x}/${++n}`, branch.id, c1.id, cs.id, JSON.stringify({ nama: 'PEMESAN UJI', nik: '3201010101010009', hp: '081234567890' }), JSON.stringify(hargaJual)],
    );
    await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [r.id, c1.id]);
    return r.id as string;
  };
  const besok = hariIniWib(Date.now() + 3 * 86400_000);

  // ---- order: PO without serial numbers, estimated arrival required ----
  const a = await mulai();
  assert.equal((await call(cs.tok, 'POST', `/api/tx/${a}/beli`, { sku: 'LMB-5', jumlah: 2 })).status, 200);
  let tx = await lihat(a);
  assert.equal(tx.po, null, 'bukan PO');
  // a serial typed before switching to PO is dropped
  assert.equal((await call(cs.tok, 'PATCH', `/api/beli/${tx.beli[0].id}`, { serial: `SN${x}A` })).status, 200);
  assert.match((await call(cs.tok, 'POST', `/api/tx/${a}/po`, { po: true, estimasi: '2020-01-01' })).body.error, /sebelum hari ini/);
  assert.match((await call(cs.tok, 'POST', `/api/tx/${a}/po`, { po: true, estimasi: '2026-13-40' })).body.error, /tidak valid/);
  assert.equal((await call(cs.tok, 'POST', `/api/tx/${a}/po`, { po: true })).status, 200);
  tx = await lihat(a);
  assert.deepEqual(tx.po.estimasi, null);
  assert.equal(tx.beli[0].serial, null, 'nomor seri dihapus saat menjadi PO');
  assert.match((await call(cs.tok, 'POST', `/api/tx/${a}/step`, { step: 'persetujuan' })).body.error, /perkiraan tanggal/);
  assert.match((await call(cs.tok, 'PATCH', `/api/beli/${tx.beli[0].id}`, { serial: `SN${x}A` })).body.error, /saat barang diambil/);
  assert.equal((await call(cs.tok, 'POST', `/api/tx/${a}/po`, { po: true, estimasi: besok })).status, 200);
  assert.equal((await lihat(a)).po.estimasi, besok);
  assert.equal((await call(cs.tok, 'POST', `/api/tx/${a}/step`, { step: 'persetujuan' })).status, 200, 'PO: tanpa nomor seri');
  assert.match((await call(cs.tok, 'POST', `/api/tx/${a}/po`, { po: false })).body.error, /sebelum persetujuan/);
  assert.equal((await call(cs.tok, 'POST', `/api/tx/${a}/metode-beli`, { metode: 'tunai' })).status, 200);
  const ok = await display(tok1, 'approve', { setuju: true, pernyataan: true, signature: TTD });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const surat = await one(`SELECT content FROM documents WHERE tx_id = $1 AND kind = 'pembelian'`, [a]);
  assert.equal(surat.content.title, 'Surat Pemesanan Logam Mulia (PO)');
  assert.equal(surat.content.po.estimasi, besok);
  assert.deepEqual(surat.content.pernyataan, pernyataanPemesanan('tunai', besok));
  assert.match(surat.content.pernyataan.join(' '), /tidak dapat dibatalkan/);
  assert.equal(surat.content.keping[0].serial, null);

  // ---- cash: the Head Store's validation is enough, no Finance ----
  assert.equal((await call(cs.tok, 'POST', `/api/tx/${a}/paid`, { metode: 'tunai', bukti: TTD })).status, 200);
  assert.equal((await call(hs.tok, 'POST', `/api/headstore/tx/${a}/validasi`, {})).status, 200);
  tx = await lihat(a);
  assert.equal(tx.status, 'dibayar');
  assert.equal(tx.step, 'selesai', 'PO lunas menunggu barang, tidak ke serah terima');
  assert.ok(tx.po.dipesanAt);
  assert.ok(tx.paidAt);
  assert.ok(tx.notaUrl, 'bukti pemesanan');
  assert.deepEqual((await call(fin.tok, 'GET', `/api/finance/masuk?q=PO/${x}/`)).body.rows, [], 'tunai: tidak ke Finance');
  assert.ok(tx.timeline.some((e: any) => /tunai divalidasi Head Store/.test(e.text)));
  assert.ok(tx.timeline.some((e: any) => /Pesanan \(PO\) lunas/.test(e.text)));
  // no cancellation once paid; no handover before the goods arrived
  assert.equal((await call(cs.tok, 'POST', `/api/tx/${a}/cancel`, { alasanKode: 'berubah_pikiran' })).status, 400);
  assert.match((await display(tok1, 'receipt', { konfirmasi: true, signature: TTD })).body.error, /serah terima/);
  // the order counter is closed; the customer leaves
  assert.equal((await call(cs.tok, 'POST', `/api/counters/${c1.id}/close`)).status, 200);

  // ---- PO list ----
  const daftar = async (tok: string, qs = '') => (await call(tok, 'GET', `/api/po?q=PO/${x}/${qs}`)).body;
  let d = await daftar(cs.tok);
  assert.deepEqual(d.rows.map((r: any) => [r.id, r.tahap, r.estimasi, r.keping.length]), [[a, 'menunggu_barang', besok, 2]]);
  assert.equal(d.jumlah.menunggu_barang, 1);
  assert.equal((await daftar(fin.tok)).rows.length, 1, 'Finance melihat semua store');
  assert.equal((await daftar(hsLain.tok)).rows.length, 0, 'store lain tidak melihat');
  assert.equal((await call(null, 'GET', '/api/po')).status, 401);

  // ---- estimate and arrival: Head Store of the store only ----
  const lusa = hariIniWib(Date.now() + 5 * 86400_000);
  assert.equal((await call(cs.tok, 'POST', `/api/po/${a}/estimasi`, { estimasi: lusa })).status, 403);
  assert.equal((await call(hsLain.tok, 'POST', `/api/po/${a}/estimasi`, { estimasi: lusa })).status, 404);
  assert.equal((await call(hs.tok, 'POST', `/api/po/${a}/estimasi`, { estimasi: lusa })).status, 200);
  assert.equal((await lihat(a)).po.estimasi, lusa);
  assert.match((await call(cs.tok, 'POST', `/api/counters/${c2.id}/po-ambil`, { id: a })).body.error, /belum ditandai tiba/);
  assert.equal((await call(cs.tok, 'POST', `/api/po/${a}/tiba`)).status, 403);
  assert.equal((await call(hs.tok, 'POST', `/api/po/${a}/tiba`)).status, 200);
  assert.equal((await call(hs.tok, 'POST', `/api/po/${a}/tiba`)).status, 400, 'sudah tiba');
  assert.match((await call(hs.tok, 'POST', `/api/po/${a}/estimasi`, { estimasi: lusa })).body.error, /belum tiba/);
  assert.equal((await call(hs.tok, 'POST', `/api/po/${a}/tiba-batal`, { alasan: 'salah PO' })).status, 200);
  assert.equal((await lihat(a)).po.tibaAt, null);
  assert.equal((await call(hs.tok, 'POST', `/api/po/${a}/tiba`)).status, 200);
  tx = await lihat(a);
  assert.ok(tx.po.tibaAt);
  assert.equal(tx.po.tibaOleh, `HS-${x}`.toUpperCase());
  assert.equal((await daftar(cs.tok, '&tahap=tiba')).rows[0].tahap, 'tiba');
  // WhatsApp messages: order and arrival
  const pesan = waPesan('po_dibuat', tx, 'https://contoh');
  assert.equal(pesan.params[1], tx.no);
  assert.match(pesan.params[6], /^https:\/\/contoh\/nota\//);
  assert.equal(waPesan('po_tiba', tx, 'https://contoh').params[3], tx.branch.nama);

  // ---- pickup at another counter of the same store; serials entered there ----
  const bukan = await one(
    `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status) VALUES ($1,$2,$3,$4,$5,2000000,'jual','welcome','aktif') RETURNING id`,
    [`PO/${x}/jual`, branch.id, c2.id, cs2.id, JSON.stringify({ nama: 'LAIN', nik: '3201010101010010', hp: '' })],
  );
  await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [bukan.id, c2.id]);
  assert.match((await call(cs2.tok, 'POST', `/api/counters/${c2.id}/po-ambil`, { id: a })).body.error, /transaksi aktif/);
  await q(`UPDATE transactions SET status = 'batal' WHERE id = $1`, [bukan.id]);
  assert.equal((await call(hsLain.tok, 'POST', `/api/counters/${c2.id}/po-ambil`, { id: a })).status, 404, 'store lain');
  const ambil = await call(cs2.tok, 'POST', `/api/counters/${c2.id}/po-ambil`, { id: a });
  assert.equal(ambil.status, 200, JSON.stringify(ambil.body));
  tx = await lihat(a);
  assert.equal(tx.counter.id, c2.id);
  assert.equal(tx.step, 'tanda_terima');
  assert.equal(tx.po.ambilOleh, `CS2-${x}`.toUpperCase());
  assert.equal((await one('SELECT active_tx_id FROM counters WHERE id = $1', [c2.id])).active_tx_id, a);
  assert.match((await display(tok2, 'receipt', { konfirmasi: true, signature: TTD })).body.error, /nomor seri/);
  assert.equal((await call(cs2.tok, 'DELETE', `/api/beli/${tx.beli[0].id}`)).status, 400, 'keping tidak bisa dihapus');
  assert.equal((await call(cs2.tok, 'PATCH', `/api/beli/${tx.beli[0].id}`, { serial: `sn${x}a` })).status, 200);
  assert.equal((await call(cs2.tok, 'PATCH', `/api/beli/${tx.beli[1].id}`, { serial: `SN${x}A` })).status, 400, 'nomor seri ganda');
  assert.equal((await call(cs2.tok, 'PATCH', `/api/beli/${tx.beli[1].id}`, { serial: `SN${x}B` })).status, 200);
  assert.equal((await display(tok2, 'receipt', { konfirmasi: true, signature: TTD })).status, 200);
  tx = await lihat(a);
  assert.equal(tx.status, 'lunas');
  assert.deepEqual(tx.beli.map((b: any) => b.serial), [`SN${x}A`.toUpperCase(), `SN${x}B`.toUpperCase()]);
  assert.equal((await daftar(cs.tok)).rows[0].tahap, 'diambil');
  assert.match((await call(cs2.tok, 'PATCH', `/api/beli/${tx.beli[0].id}`, { serial: 'XYZ123' })).body.error, /tidak aktif/);
  const aksi = (await q(`SELECT action FROM audit_log WHERE tx_id = $1 AND action LIKE 'po.%' ORDER BY id`, [a])).map((r: any) => r.action);
  assert.deepEqual(aksi, ['po.dipesan', 'po.estimasi', 'po.tiba', 'po.tiba_batal', 'po.tiba', 'po.ambil']);

  // ---- transfer: Head Store then Finance; the PO waits for the goods afterwards ----
  const b = await mulai();
  await call(cs.tok, 'POST', `/api/tx/${b}/beli`, { sku: 'LMK-20', jumlah: 1 });
  assert.equal((await call(cs.tok, 'POST', `/api/tx/${b}/po`, { po: true, estimasi: besok })).status, 200);
  await call(cs.tok, 'POST', `/api/tx/${b}/step`, { step: 'persetujuan' });
  await call(cs.tok, 'POST', `/api/tx/${b}/metode-beli`, { metode: 'transfer' });
  assert.equal((await display(tok1, 'approve', { setuju: true, pernyataan: true, signature: TTD })).status, 200);
  assert.equal((await call(cs.tok, 'POST', `/api/tx/${b}/paid`, { metode: 'transfer', bukti: TTD })).status, 200);
  assert.equal((await call(hs.tok, 'POST', `/api/headstore/tx/${b}/validasi`, {})).status, 200);
  tx = await lihat(b);
  assert.equal(tx.status, 'menunggu_pembayaran', 'transfer: menunggu Finance');
  assert.equal((await daftar(cs.tok, '&tahap=dipesan')).rows[0].id, b);
  const masuk = (await call(fin.tok, 'GET', `/api/finance/masuk?q=PO/${x}/`)).body.rows;
  assert.deepEqual(masuk.map((r: any) => [r.id, r.po]), [[b, true]]);
  assert.equal((await call(fin.tok, 'POST', `/api/finance/masuk/${b}/verifikasi`)).status, 200);
  tx = await lihat(b);
  assert.equal(tx.status, 'dibayar');
  assert.equal(tx.step, 'selesai');
  assert.ok(tx.po.dipesanAt);
  assert.equal(tx.masuk.verifOleh, `FIN-${x}`.toUpperCase());

  // ---- leaving beli drops the PO ----
  const c = await mulai();
  await call(cs.tok, 'POST', `/api/tx/${c}/po`, { po: true, estimasi: besok });
  await q(`UPDATE transactions SET step = 'welcome' WHERE id = $1`, [c]);
  assert.equal((await call(cs.tok, 'POST', `/api/tx/${c}/jenis`, { jenis: 'jual' })).status, 200);
  assert.equal((await one('SELECT po, po_estimasi FROM transactions WHERE id = $1', [c])).po, false);

  // ---- ordinary beli (not PO) paid in cash: the Head Store's validation is enough, straight to the handover ----
  const e = await mulai();
  const tb = await call(cs.tok, 'POST', `/api/tx/${e}/beli`, { sku: 'LMB-5', jumlah: 1 });
  assert.equal(tb.status, 200, JSON.stringify(tb.body));
  tx = await lihat(e);
  assert.equal((await call(cs.tok, 'PATCH', `/api/beli/${tx.beli[0].id}`, { serial: `SN${x}D` })).status, 200);
  assert.equal((await call(cs.tok, 'POST', `/api/tx/${e}/step`, { step: 'persetujuan' })).status, 200);
  await call(cs.tok, 'POST', `/api/tx/${e}/metode-beli`, { metode: 'tunai' });
  assert.equal((await display(tok1, 'approve', { setuju: true, pernyataan: true, signature: TTD })).status, 200);
  assert.equal((await call(cs.tok, 'POST', `/api/tx/${e}/paid`, { metode: 'tunai', bukti: TTD })).status, 200);
  assert.equal((await lihat(e)).status, 'menunggu_pembayaran', 'menunggu Head Store');
  assert.equal((await call(hs.tok, 'POST', `/api/headstore/tx/${e}/validasi`, {})).status, 200);
  tx = await lihat(e);
  assert.equal(tx.status, 'dibayar');
  assert.equal(tx.step, 'tanda_terima', 'langsung serah terima');
  assert.ok(tx.paidAt);
  assert.equal(tx.masuk.verifAt, null, 'tanpa Finance');
  assert.equal(tx.po, null);
  assert.deepEqual((await call(fin.tok, 'GET', `/api/finance/masuk?q=PO/${x}/`)).body.rows, [], 'tunai: tidak ke Finance');
  assert.ok(tx.timeline.some((e: any) => /tunai divalidasi Head Store — logam mulia siap diserahkan/.test(e.text)));
  assert.match((await call(fin.tok, 'POST', `/api/finance/masuk/${e}/verifikasi`)).body.error, /tidak sedang menunggu/);
});
