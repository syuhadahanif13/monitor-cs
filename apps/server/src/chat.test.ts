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
  const rTx = `tx:${tx.id}`;
  const rCabang = `cabang:${b.id}`;
  const kirim = (tok: string, ruang: string, teks: string) => call(tok, 'POST', '/api/chat/pesan', { ruang, teks });

  // Who may reach which room.
  assert.equal((await call(checker.tok, 'GET', '/api/chat/belum')).status, 403);
  assert.equal((await kirim(fin.tok, rTx, '   ')).status, 400, 'pesan kosong');
  assert.equal((await kirim(fin.tok, 'tx:bukan', 'halo')).status, 400);
  assert.equal((await kirim(csLain.tok, rTx, 'halo')).status, 404, 'cabang lain');
  assert.equal((await kirim(csLain.tok, rCabang, 'halo')).status, 404, 'cabang lain');

  // Finance asks about the transaction; the branch sees it unread, the sender does not.
  const p1 = await kirim(fin.tok, rTx, 'Rekening penjual atas nama siapa?');
  assert.equal(p1.status, 200);
  assert.equal(p1.body.saya, true);
  assert.deepEqual((await call(hs.tok, 'GET', '/api/chat/belum')).body, { tx: 1, cabang: 0, total: 1 });
  assert.deepEqual((await call(cs.tok, 'GET', '/api/chat/belum')).body, { tx: 1, cabang: 0, total: 1 });
  assert.deepEqual((await call(fin.tok, 'GET', '/api/chat/belum')).body, { tx: 0, cabang: 0, total: 0 });
  assert.equal((await call(csLain.tok, 'GET', '/api/chat/belum')).body.total, 0);

  const daftar = (await call(hs.tok, 'GET', '/api/chat/ruang?jenis=tx')).body;
  assert.deepEqual(
    daftar.map((r: any) => [r.kunci, r.judul, r.sub, r.belum, r.akhir.teks]),
    [[rTx, `Transaksi CH/${x}`, `BUDI SANTOSO · Cabang Chat ${x}`, 1, 'Rekening penjual atas nama siapa?']],
  );
  assert.deepEqual((await call(hs.tok, 'GET', '/api/chat/ruang?jenis=cabang')).body, []);
  assert.deepEqual((await call(csLain.tok, 'GET', '/api/chat/ruang?jenis=tx')).body, []);
  assert.equal((await call(fin.tok, 'GET', `/api/chat/ruang?jenis=tx&q=BUDI`)).body.length, 1);
  assert.equal((await call(fin.tok, 'GET', `/api/chat/ruang?jenis=tx&q=tidak-ada-${x}`)).body.length, 0);

  // The Head Store opens and answers: read for it, unread for finance.
  const buka = (await call(hs.tok, 'GET', `/api/chat/pesan?ruang=${rTx}`)).body;
  assert.equal(buka.judul, `Transaksi CH/${x}`);
  assert.deepEqual(buka.pesan.map((p: any) => [p.nama, p.role, p.saya]), [[`CHFIN-${x}`.toUpperCase(), 'finance', false]]);
  assert.equal((await call(hs.tok, 'GET', '/api/chat/belum')).body.total, 0);
  assert.equal((await call(cs.tok, 'GET', '/api/chat/belum')).body.total, 1, 'CS belum membuka');
  await kirim(hs.tok, rTx, 'Atas nama penjual sesuai KTP, Bu.');
  assert.deepEqual((await call(fin.tok, 'GET', '/api/chat/belum')).body, { tx: 1, cabang: 0, total: 1 });

  // Only what came after `sejak`.
  const baru = (await call(fin.tok, 'GET', `/api/chat/pesan?ruang=${rTx}&sejak=${encodeURIComponent(p1.body.at)}`)).body.pesan;
  assert.deepEqual(baru.map((p: any) => p.teks), ['Atas nama penjual sesuai KTP, Bu.']);

  // Branch room: separate from the transaction rooms.
  await kirim(cs.tok, rCabang, 'Finance, transfer hari ini sudah jalan semua?');
  assert.deepEqual((await call(fin.tok, 'GET', '/api/chat/belum')).body, { tx: 0, cabang: 1, total: 1 });
  const cab = (await call(fin.tok, 'GET', '/api/chat/ruang?jenis=cabang')).body.find((r: any) => r.kunci === rCabang);
  assert.equal(cab.judul, `Cabang Cabang Chat ${x}`);
  assert.equal(cab.belum, 1);
  assert.deepEqual((await call(cs.tok, 'GET', '/api/chat/cabang')).body.map((r: any) => r.id), [b.id]);
  assert.ok((await call(fin.tok, 'GET', '/api/chat/cabang')).body.some((r: any) => r.id === lain.id));
});
