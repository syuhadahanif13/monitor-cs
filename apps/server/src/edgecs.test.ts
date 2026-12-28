// Edge signed in with a CS account: every CS of the branch uses its cameras, scale and XRF, one transaction at a
// time. It stays with a running transaction, moves to the next one in line when that ends, and leaves counters
// with an edge of their own alone. Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const PIN = '123456';
if (TEST_DATABASE_URL) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
  process.env.EDGE_CS_PUTAR_MS = '150';
} else process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';

test('edge akun CS: perangkat dipakai bergantian per transaksi', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { room, joinAgent } = await import('./realtime.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  await applySchema();

  const sfx = randomUUID().slice(0, 8);
  const b = (await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, $1, 'Jl. Uji', 2000000, now()) RETURNING id`, [`EC-${sfx}`])).id as string;
  const k: string[] = [];
  for (let i = 1; i <= 3; i++)
    k.push((await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, $2, $3, $4) RETURNING id`, [b, `Counter ${i}`, randomUUID(), randomUUID()])).id);
  const cs = (await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,'cs') RETURNING id`, [b, `CS ${sfx}`, `ec-${sfx}`, hashPin(PIN)])).id;
  await q(`INSERT INTO tablets (token, staff_id, counter_id) VALUES ($1, $2, $3)`, [randomUUID(), cs, k[0]]);

  const app = Fastify({ logger: false });
  await app.register(websocket);
  await app.register(routes);
  await app.ready();
  let ws: any;
  t.after(async () => {
    ws?.terminate();
    await app.close();
    await pool.end();
  });

  let n = 0;
  const mulai = async (counter: string) => {
    const tx = (
      await one(
        `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, created_at)
         VALUES ($1,$2,$3,$4,'{"nama":"UJI","nik":"3171000000000001","hp":"0811"}',2000000,'jual','cek','aktif', now() + ($5 || ' seconds')::interval) RETURNING id`,
        [`EC/${++n}/${sfx}`, b, counter, cs, String(n)],
      )
    ).id;
    await q('UPDATE counters SET active_tx_id = $2 WHERE id = $1', [counter, tx]);
    return tx as string;
  };
  const selesai = (tx: string) => q(`UPDATE transactions SET status = 'lunas' WHERE id = $1`, [tx]);
  const dipegang = () => k.filter((id) => room(id).agent != null);
  const tunggu = async (mau: string[], pesan: string) => {
    for (let i = 0; i < 40 && JSON.stringify(dipegang()) !== JSON.stringify(mau); i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(dipegang(), mau, pesan);
  };

  const login = (await app.inject({ method: 'POST', url: '/api/edge/login', payload: { username: `ec-${sfx}`, pin: PIN, host: 'opi-cs' } })).json();
  ws = await (app as any).injectWS('/ws/agent', { headers: { 'x-agent-token': login.token } });

  // nothing running: the edge sits at the counter of the account's own tablet
  await tunggu([k[0]], 'awal: counter tablet akun');
  // another CS starts first: the devices go there, and stay while it runs even when the own counter starts later
  const tx2 = await mulai(k[1]);
  await tunggu([k[1]], 'transaksi counter 2');
  const tx1 = await mulai(k[0]);
  const tx3 = await mulai(k[2]);
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(dipegang(), [k[1]], 'tidak direbut selama transaksi berjalan');
  // done: the longest-waiting transaction is next (counter 1 started before counter 3)
  await selesai(tx2);
  await tunggu([k[0]], 'giliran berikutnya: yang paling lama menunggu');
  await selesai(tx1);
  await tunggu([k[2]], 'lalu counter 3');
  // a counter with an edge of its own is left alone; the CS edge goes back home when nothing else runs
  await selesai(tx3);
  await tunggu([k[0]], 'kembali ke counter tablet akun');
  const sendiri: any = Object.assign(new (await import('node:events')).EventEmitter(), { OPEN: 1, readyState: 1, send() {}, close() {} });
  assert.equal(joinAgent(k[2], sendiri), true);
  await mulai(k[2]);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(room(k[2]).agent, sendiri, 'counter dengan edge sendiri tidak diambil');
  assert.equal(room(k[0]).agent != null && room(k[0]).agent !== sendiri, true);
  sendiri.emit('close');
});
