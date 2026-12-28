// The customer tablet follows the check stage CS opened on the console: saving a measurement does not move it.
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

test('tablet tetap di tahap yang dibuka CS sampai CS membuka tahap berikutnya', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  await applySchema();
  const suffix = randomUUID().slice(0, 8);
  const branch = await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, 'Cabang Uji', 'Jl. Uji', 2000000, now()) RETURNING id`, [`TT-${suffix}`]);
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
    [`TT/${suffix}`, branch.id, counter.id, csRow.id, JSON.stringify({ nama: 'PENJUAL UJI', nik: '3201010101010009', hp: '081234567890' })],
  );
  await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx.id, counter.id]);
  const item = await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code) VALUES ($1, 1, 'Perhiasan', 'Cincin', $2) RETURNING id`, [tx.id, `K${suffix}`]);
  const kini = async () => (await call(`/api/tx/${tx.id}`)).body.tahapTablet;
  const buka = (phase: string, tahap: string) => call(`/api/items/${item.id}/tahap`, { phase, tahap });

  assert.equal(await kini(), null);
  assert.equal((await buka('awal', 'berat')).status, 200);
  assert.deepEqual(await kini(), { itemId: item.id, phase: 'awal', tahap: 'berat' });
  // the weight is saved: the tablet stays at the scale
  await q('UPDATE items SET awal_berat = 5 WHERE id = $1', [item.id]);
  assert.equal((await kini()).tahap, 'berat');
  assert.equal((await buka('awal', 'xrf')).status, 200);
  assert.equal((await kini()).tahap, 'xrf');
  assert.equal((await buka('awal', 'ngawur')).status, 400);
  assert.equal((await buka('validasi', 'foto')).status, 400, 'fase validasi belum terbuka');
  assert.equal((await kini()).tahap, 'xrf');
});
