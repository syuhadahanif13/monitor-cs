// Front-camera photos from the customer tablet, one per step; only admins open them. Needs TEST_DATABASE_URL (see cek.test.ts).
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
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('foto tablet per tahap', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { routes } = await import('./routes.ts');
  const { fileRoutes } = await import('./storage.ts');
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
  await app.register(fileRoutes);
  await app.ready();

  const x = randomUUID().slice(0, 8);
  const cabang = async (n: string) => (await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1,$2,2000000) RETURNING id`, [`FT${n}${x}`, `Cabang ${n} ${x}`])).id as string;
  const A = await cabang('A');
  const B = await cabang('B');
  const akun = async (branch: string, u: string, role: string) => {
    await q(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5)`, [branch, u.toUpperCase(), u, hashPin(PIN), role]);
    return (await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } })).json().token as string;
  };
  const adminA = await akun(A, `adma-${x}`, 'admin');
  const adminB = await akun(B, `admb-${x}`, 'admin');
  const csA = await akun(A, `csa-${x}`, 'cs');
  const pusat = await akun(B, `pst-${x}`, 'superadmin');
  const token = randomUUID();
  const counter = (await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1,'Counter 1',$2,$3) RETURNING id`, [A, token, randomUUID()])).id;
  const cs = (await one(`SELECT id FROM staff WHERE username = $1`, [`csa-${x}`])).id;
  const tx = (
    await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status)
       VALUES ($1,$2,$3,$4,'{"nama":"UJI"}',2000000,'jual','welcome','aktif') RETURNING id`,
      [`FT/1/${x}`, A, counter, cs],
    )
  ).id as string;
  await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx, counter]);

  const kirim = (body: object, tok = token) => app.inject({ method: 'POST', url: `/api/display/${tok}/foto`, payload: body });
  const pertama = await kirim({ txId: tx, tahap: "welcome", foto: PNG });
  assert.equal(pertama.json().ok, true, pertama.body);
  assert.equal((await kirim({ txId: tx, tahap: 'welcome', foto: PNG })).json().ok, true, 'tahap yang sama diabaikan');
  assert.equal((await kirim({ txId: tx, tahap: 'cek', foto: PNG })).json().ok, true, 'foto kedua diabaikan: satu per transaksi');
  assert.equal((await kirim({ txId: randomUUID(), tahap: 'persetujuan', foto: PNG })).json().ok, false, 'bukan transaksi di counter ini');
  assert.equal((await kirim({ txId: tx, tahap: 'Cek; drop', foto: PNG })).statusCode, 400);
  assert.equal((await kirim({ txId: tx, tahap: 'cek', foto: PNG }, randomUUID())).statusCode, 404);
  assert.equal((await one('SELECT count(*)::int AS n FROM tablet_foto WHERE tx_id = $1', [tx])).n, 1);
  const { loadTx } = await import('./txview.ts');
  assert.equal((await loadTx(tx))!.fotoTablet, 1, 'konsol CS tahu foto sudah ada');

  const lihat = (tok: string, url: string) => app.inject({ url, headers: { authorization: `Bearer ${tok}` } });
  const daftar = await lihat(adminA, `/api/tx/${tx}/foto-tablet`);
  assert.equal(daftar.statusCode, 200);
  assert.deepEqual(daftar.json().map((f: any) => f.tahap), ['welcome']);
  assert.equal((await lihat(csA, `/api/tx/${tx}/foto-tablet`)).statusCode, 403, 'CS tidak bisa');
  assert.equal((await lihat(adminB, `/api/tx/${tx}/foto-tablet`)).statusCode, 404, 'admin cabang lain');
  assert.equal((await lihat(pusat, `/api/tx/${tx}/foto-tablet`)).statusCode, 200, 'admin pusat');
  const alih = await lihat(adminA, daftar.json()[0].url);
  assert.equal(alih.statusCode, 302);
  const foto = await app.inject({ url: String(alih.headers.location) });
  assert.equal(foto.statusCode, 200);
  assert.match(String(foto.headers['content-type']), /^image\//);
  assert.equal((await lihat(adminB, daftar.json()[0].url)).statusCode, 404);
  const path = (await one('SELECT path FROM tablet_foto WHERE tx_id = $1 LIMIT 1', [tx])).path;
  assert.equal((await app.inject({ url: `/files/${path}` })).statusCode, 404, 'tidak terbuka publik');
  const riwayat = (await lihat(adminA, '/api/transactions')).json() as any[];
  assert.equal(riwayat.find((r) => r.id === tx).foto_tablet, 1);
});
