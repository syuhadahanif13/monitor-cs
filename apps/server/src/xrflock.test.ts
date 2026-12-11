// One XRF analyzer per branch: while one counter tests, the other counters of the branch wait, and readings the
// edge pulls go to the testing counter. Database tests need TEST_DATABASE_URL (see cek.test.ts).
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
} else process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';

test('XRF satu alat per cabang: counter lain menunggu uji selesai', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { publishTx } = await import('./realtime.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  await applySchema();

  const sfx = randomUUID().slice(0, 8);
  const cabang = async (kode: string) =>
    (await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, $1, 'Jl. Uji', 2000000, now()) RETURNING id`, [kode])).id as string;
  const counter = async (b: string, nama: string) =>
    one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, $2, $3, $4) RETURNING id, agent_token`, [b, nama, randomUUID(), randomUUID()]);
  const b1 = await cabang(`XL-${sfx}`);
  const b2 = await cabang(`XM-${sfx}`);
  const c1 = await counter(b1, 'Counter 1');
  const c2 = await counter(b1, 'Counter 2');
  const c3 = await counter(b2, 'Counter 1');
  const staff = async (b: string, u: string) =>
    (await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,'cs') RETURNING id`, [b, u.toUpperCase(), u, hashPin(PIN)])).id as string;
  const s1 = await staff(b1, `xa-${sfx}`);
  const s2 = await staff(b1, `xb-${sfx}`);
  const s3 = await staff(b2, `xc-${sfx}`);

  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await app.register(websocket);
  await app.register(routes);
  await app.ready();
  const login = async (u: string) => (await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } })).json().token as string;
  const [cs1, cs2, cs3] = await Promise.all([login(`xa-${sfx}`), login(`xb-${sfx}`), login(`xc-${sfx}`)]);

  let n = 0;
  const mulai = async (b: string, c: string, s: string) => {
    const tx = await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status)
       VALUES ($1,$2,$3,$4,$5,2000000,'jual','cek','aktif') RETURNING id`,
      [`XL/${sfx}/${++n}`, b, c, s, JSON.stringify({ nama: 'PENJUAL UJI', nik: '3201010101010009', hp: '081234567890' })],
    );
    await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx.id, c]);
    const it = await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code, awal_berat) VALUES ($1, 1, 'Logam mulia', 'LM', $2, 5) RETURNING id`, [tx.id, `X${sfx}${n}`]);
    return { tx: tx.id as string, item: it.id as string };
  };
  const a = await mulai(b1, c1.id, s1);
  const b = await mulai(b1, c2.id, s2);
  const c = await mulai(b2, c3.id, s3);
  const uji = async (tok: string, item: string, on = true) => {
    const r = await app.inject({ method: 'POST', url: `/api/items/${item}/xrf-run`, headers: { authorization: `Bearer ${tok}` }, payload: { phase: 'awal', on } });
    return { status: r.statusCode, body: r.json() };
  };
  let no = 1000;
  const bacaan = async (agentToken: string) => {
    const r = await app.inject({
      method: 'POST',
      url: '/api/agent/xrf-readings',
      headers: { 'x-agent-token': agentToken },
      payload: { reading: { readingNo: ++no, timestamp: Date.now(), serialNumber: `SN-${sfx}`, elements: [{ element: 'Au', value: '99.9' }] } },
    });
    assert.equal(r.statusCode, 200);
    return (await one('SELECT counter_id FROM xrf_device_readings WHERE id = $1', [r.json().id])).counter_id as string;
  };

  assert.equal((await uji(cs1, a.item)).status, 200);
  const tolak = await uji(cs2, b.item);
  assert.equal(tolak.status, 409, 'counter lain di cabang yang sama menunggu');
  assert.match(tolak.body.error, /Alat XRF sedang dipakai Counter 1 \(XA-/);
  assert.equal((await uji(cs3, c.item)).status, 200, 'cabang lain punya alat sendiri');
  // the edge sits at counter 2, but the reading belongs to the test running at counter 1
  assert.equal(await bacaan(c2.agent_token), c1.id);

  // counter 1 finishes: a reading pulled just after still belongs to it, then counter 2 may start
  assert.equal((await uji(cs1, a.item, false)).status, 200);
  assert.equal(await bacaan(c2.agent_token), c1.id);
  assert.equal((await uji(cs2, b.item)).status, 200);
  assert.equal(await bacaan(c1.agent_token), c2.id);
  assert.equal((await uji(cs1, a.item)).status, 409);

  // the transaction at counter 2 ends without "Selesai": the analyzer is free again
  await q(`UPDATE transactions SET status = 'batal' WHERE id = $1`, [b.tx]);
  await q('UPDATE counters SET active_tx_id = NULL WHERE id = $1', [c2.id]);
  await publishTx(c2.id);
  assert.equal((await uji(cs1, a.item)).status, 200);
});
