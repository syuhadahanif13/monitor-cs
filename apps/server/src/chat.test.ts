// Chat Finance ↔ Head Store ↔ CS: per-transaction and per-branch rooms, access per branch, unread counts.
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

test('chat per transaksi dan per cabang', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, pool } = await import('./db.ts');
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
  const b = await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1, $2, 2000000) RETURNING id`, [`CH-${x}`, `Cabang Chat ${x}`]);
  const lain = await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1, $2, 2000000) RETURNING id`, [`CH2-${x}`, `Cabang Lain ${x}`]);
  const c = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [b.id, randomUUID(), randomUUID()]);
  const akun = async (u: string, role: string, branch = b.id) => {
    const st = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [branch, u.toUpperCase(), u, hashPin(PIN), role]);
    const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } });
    return { id: st.id as string, tok: r.json().token as string };
  };
  const cs = await akun(`chcs-${x}`, 'cs');
  const hs = await akun(`chhs-${x}`, 'headstore');
  const fin = await akun(`chfin-${x}`, 'finance', lain.id);
  const csLain = await akun(`chcsl-${x}`, 'cs', lain.id);
  const checker = await akun(`chck-${x}`, 'checker');
  const call = async (tok: string, method: 'GET' | 'POST', url: string, payload?: object) => {
    const r = await app.inject({ method, url, headers: { authorization: `Bearer ${tok}` }, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() };
  };
  const tx = await one(
    `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status)
     VALUES ($1,$2,$3,$4,$5,2000000,'jual','pembayaran','menunggu_pembayaran') RETURNING id`,
    [`CH/${x}`, b.id, c.id, cs.id, JSON.stringify({ nama: 'BUDI SANTOSO' })],
  );
  const rTx = `tx:${tx.id}:cs`;
  const rTxHs = `tx:${tx.id}:hs`;
  const rCabang = `cabang:${b.id}:cs`;
  const kirim = (tok: string, ruang: string, teks: string, extra: object = {}) => call(tok, 'POST', '/api/chat/pesan', { ruang, teks, ...extra });
  const belum = async (tok: string) => {
    const r = (await call(tok, 'GET', '/api/chat/belum')).body;
    return { tx: r.tx, cabang: r.cabang, cs: r.cs, hs: r.hs, total: r.total };
  };

  // Who may reach which conversation.
  assert.equal((await call(checker.tok, 'GET', '/api/chat/belum')).status, 403);
  assert.equal((await kirim(fin.tok, rTx, '   ')).status, 400, 'pesan kosong');
  assert.equal((await kirim(fin.tok, 'tx:bukan', 'halo')).status, 400);
  assert.equal((await kirim(csLain.tok, rTx, 'halo')).status, 404, 'cabang lain');
  assert.equal((await kirim(csLain.tok, rCabang, 'halo')).status, 404, 'cabang lain');
  assert.equal((await kirim(cs.tok, rTxHs, 'halo')).status, 404, 'CS tidak ikut percakapan Head Store');
  assert.equal((await kirim(hs.tok, rTx, 'halo')).status, 404, 'Head Store tidak ikut percakapan CS');

  // Finance asks the CS about the transaction: the CS sees it unread, the Head Store does not see it at all.
  const p1 = await kirim(fin.tok, rTx, 'Rekening penjual atas nama siapa?');
  assert.equal(p1.status, 200);
  assert.equal(p1.body.saya, true);
  assert.equal(p1.body.kunci, rTx);
  assert.deepEqual(await belum(cs.tok), { tx: 1, cabang: 0, cs: 1, hs: 0, total: 1 });
  assert.deepEqual(await belum(hs.tok), { tx: 0, cabang: 0, cs: 0, hs: 0, total: 0 });
  assert.deepEqual(await belum(fin.tok), { tx: 0, cabang: 0, cs: 0, hs: 0, total: 0 });
  assert.equal((await belum(csLain.tok)).total, 0);
  const terbaru = (await call(cs.tok, 'GET', '/api/chat/belum')).body.terbaru;
  assert.deepEqual([terbaru.kunci, terbaru.teks, terbaru.judul], [rTx, 'Rekening penjual atas nama siapa?', `CH/${x} · BUDI SANTOSO`]);

  const daftar = (await call(cs.tok, 'GET', '/api/chat/ruang?jenis=tx')).body;
  assert.deepEqual(
    daftar.map((r: any) => [r.kunci, r.pihak, r.judul, r.sub, r.belum, r.akhir.teks]),
    [[rTx, 'cs', `CH/${x} · BUDI SANTOSO`, `Cabang Chat ${x}`, 1, 'Rekening penjual atas nama siapa?']],
  );
  assert.deepEqual((await call(hs.tok, 'GET', '/api/chat/ruang')).body, []);
  assert.deepEqual((await call(cs.tok, 'GET', '/api/chat/ruang?jenis=cabang')).body, []);
  assert.deepEqual((await call(csLain.tok, 'GET', '/api/chat/ruang?jenis=tx')).body, []);
  assert.equal((await call(fin.tok, 'GET', `/api/chat/ruang?jenis=tx&q=BUDI`)).body.length, 1);
  assert.equal((await call(fin.tok, 'GET', `/api/chat/ruang?jenis=tx&q=tidak-ada-${x}`)).body.length, 0);

  // The CS opens (a key without the party is its own) and answers with a photo: read for it, unread for finance.
  const buka = (await call(cs.tok, 'GET', `/api/chat/pesan?ruang=tx:${tx.id}`)).body;
  assert.equal(buka.kunci, rTx);
  assert.equal(buka.judul, `CH/${x} · BUDI SANTOSO`);
  assert.equal(buka.sub, 'Terhubung: Finance pusat');
  assert.deepEqual([buka.tx.no, buka.tx.status], [`CH/${x}`, 'menunggu_pembayaran']);
  assert.deepEqual(buka.pesan.map((p: any) => [p.nama, p.role, p.saya]), [[`CHFIN-${x}`.toUpperCase(), 'finance', false]]);
  assert.equal((await belum(cs.tok)).total, 0);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const foto = await kirim(cs.tok, rTx, '', { lampiran: png, lampiranNama: 'buku-tabungan.png' });
  assert.equal(foto.status, 200);
  assert.equal(foto.body.lampiran.nama, 'buku-tabungan.png');
  assert.match(foto.body.lampiran.url, /^\/files\/chat\//);
  assert.deepEqual(await belum(fin.tok), { tx: 1, cabang: 0, cs: 1, hs: 0, total: 1 });
  assert.equal((await call(fin.tok, 'GET', '/api/chat/ruang?pihak=cs')).body[0].akhir.teks, 'Foto: buku-tabungan.png');
  assert.equal((await kirim(cs.tok, rTx, '', { lampiran: 'data:text/plain;base64,aGFsbw==' })).status, 400);

  // Only what came after `sejak`.
  const baru = (await call(fin.tok, 'GET', `/api/chat/pesan?ruang=${rTx}&sejak=${encodeURIComponent(p1.body.at)}`)).body.pesan;
  assert.deepEqual(baru.map((p: any) => p.lampiran?.nama), ['buku-tabungan.png']);

  // Finance ↔ Head Store about the same transaction, with a transaction card: a separate conversation.
  const hsPesan = await kirim(fin.tok, rTxHs, 'Total ini sudah dicek ulang?', { kartu: tx.id });
  assert.equal(hsPesan.body.kartu.no, `CH/${x}`);
  assert.deepEqual(await belum(hs.tok), { tx: 1, cabang: 0, cs: 0, hs: 1, total: 1 });
  assert.equal((await belum(cs.tok)).total, 0, 'CS tidak melihat percakapan Head Store');
  const bukaHs = (await call(hs.tok, 'GET', `/api/chat/pesan?ruang=${rTxHs}`)).body;
  assert.deepEqual(bukaHs.pesan.map((p: any) => [p.teks, p.kartu?.no]), [['Total ini sudah dicek ulang?', `CH/${x}`]]);
  const finTx = (await call(fin.tok, 'GET', `/api/chat/ruang?tx=${tx.id}`)).body;
  assert.deepEqual(finTx.map((r: any) => r.pihak).sort(), ['cs', 'hs']);
  const c2 = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [lain.id, randomUUID(), randomUUID()]);
  const kartuLain = await one(
    `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status)
     VALUES ($1,$2,$3,$4,'{}',2000000,'jual','welcome','aktif') RETURNING id`,
    [`CHL/${x}`, lain.id, c2.id, csLain.id],
  );
  assert.equal((await kirim(fin.tok, rTxHs, 'x', { kartu: kartuLain.id })).status, 400, 'kartu dari cabang lain');

  // "Pesan baru": transactions and branches to pick from, limited to the account's branch.
  const cariCs = (await call(cs.tok, 'GET', `/api/chat/cari?q=CH`)).body;
  assert.deepEqual(cariCs.tx.map((t: any) => t.no), [`CH/${x}`]);
  assert.deepEqual(cariCs.cabang.map((c: any) => c.id), [b.id]);
  assert.ok((await call(fin.tok, 'GET', `/api/chat/cari?q=CHL/${x}`)).body.tx.some((t: any) => t.id === kartuLain.id));

  // Branch room: separate from the transaction rooms.
  await kirim(cs.tok, `cabang:${b.id}`, 'Finance, transfer hari ini sudah jalan semua?');
  assert.deepEqual(await belum(fin.tok), { tx: 0, cabang: 1, cs: 1, hs: 0, total: 1 }, 'percakapan transaksi sudah dibuka');
  const cab = (await call(fin.tok, 'GET', '/api/chat/ruang?jenis=cabang')).body.find((r: any) => r.kunci === rCabang);
  assert.equal(cab.judul, `Cabang Chat ${x}`);
  assert.equal(cab.belum, 1);
  const bukaCab = (await call(fin.tok, 'GET', `/api/chat/pesan?ruang=${rCabang}`)).body;
  assert.equal(bukaCab.sub, `Terhubung: semua CS (Cabang Chat ${x})`);
  assert.deepEqual((await call(cs.tok, 'GET', '/api/chat/cabang')).body.map((r: any) => r.id), [b.id]);
  assert.ok((await call(fin.tok, 'GET', '/api/chat/cabang')).body.some((r: any) => r.id === lain.id));
});
