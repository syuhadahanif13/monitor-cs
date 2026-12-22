// Edge signed in with a Head Store account: it stays at the counter chosen on the Edge page (or the branch's only
// counter) and serves every CS there; an edge signed in with a CS account still follows that CS's tablet.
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
} else process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';

test('edge akun Head Store: satu counter untuk semua CS cabang', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { edgeTarget } = await import('./routes/bersama.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  await applySchema();

  const sfx = randomUUID().slice(0, 8);
  const cabang = async (kode: string, n: number) => {
    const b = await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, $1, 'Jl. Uji', 2000000, now()) RETURNING id`, [kode]);
    const cs: string[] = [];
    for (let i = 1; i <= n; i++)
      cs.push((await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, $2, $3, $4) RETURNING id`, [b.id, `Counter ${i}`, randomUUID(), randomUUID()])).id);
    return { id: b.id as string, counters: cs };
  };
  const besar = await cabang(`EH-${sfx}`, 3);
  const kecil = await cabang(`EK-${sfx}`, 1);
  const staff = (b: string, u: string, role: string) => one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [b, u.toUpperCase(), u, hashPin(PIN), role]);
  await staff(besar.id, `hs-${sfx}`, 'headstore');
  await staff(kecil.id, `hk-${sfx}`, 'headstore');
  const cs = await staff(besar.id, `cs-${sfx}`, 'cs');
  await staff(besar.id, `ad-${sfx}`, 'admin');

  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await app.register(websocket);
  await app.register(routes);
  await app.ready();
  const call = async (tok: string | null, method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) => {
    const r = await app.inject({ method, url, headers: tok ? { authorization: `Bearer ${tok}` } : {}, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() };
  };
  const login = async (u: string) => (await call(null, 'POST', '/api/login', { username: u, pin: PIN })).body.token as string;
  const edgeLogin = async (u: string, host: string) => (await call(null, 'POST', '/api/edge/login', { username: u, pin: PIN, host })).body;

  // one counter: the Head Store edge is there at once
  const k = await edgeLogin(`hk-${sfx}`, 'opi-kecil');
  assert.equal(k.counter?.nama, 'Counter 1');
  assert.equal((await edgeTarget(k.token))?.counterId, kecil.counters[0]);

  // three counters: waits until Head Store picks one on the Edge page
  const a = await edgeLogin(`hs-${sfx}`, 'opi-1');
  const b = await edgeLogin(`hs-${sfx}`, 'opi-2');
  assert.equal(a.counter, null);
  assert.equal((await edgeTarget(a.token))?.counterId, null);
  const hs = await login(`hs-${sfx}`);
  const list = (await call(hs, 'GET', '/api/edge')).body;
  assert.equal(list.counters[0].agentToken, null, 'Head Store tidak melihat token agent counter');
  const [ea, eb] = ['opi-1', 'opi-2'].map((h) => list.edgeHeadStore.find((e: any) => e.host === h));
  assert.equal((await call(hs, 'POST', `/api/edge/headstore/${ea.id}/counter`, { counterId: besar.counters[1] })).status, 200);
  assert.equal((await edgeTarget(a.token))?.counterId, besar.counters[1]);
  // one counter, one edge
  assert.equal((await call(hs, 'POST', `/api/edge/headstore/${eb.id}/counter`, { counterId: besar.counters[1] })).status, 400);
  assert.equal((await call(hs, 'POST', `/api/edge/headstore/${eb.id}/counter`, { counterId: kecil.counters[0] })).status, 400, 'counter cabang lain');
  // the CS pairing a tablet anywhere does not move the Head Store edge
  await q(`INSERT INTO tablets (token, staff_id, counter_id) VALUES ($1, $2, $3)`, [randomUUID(), cs.id, besar.counters[2]]);
  assert.equal((await edgeTarget(a.token))?.counterId, besar.counters[1]);
  // a CS account's edge still follows its tablet
  const c = await edgeLogin(`cs-${sfx}`, 'opi-cs');
  assert.equal((await edgeTarget(c.token))?.counterId, besar.counters[2]);
  // a CS cannot pick counters; admin can
  assert.equal((await call(await login(`cs-${sfx}`), 'POST', `/api/edge/headstore/${eb.id}/counter`, { counterId: besar.counters[0] })).status, 403);
  assert.equal((await call(await login(`ad-${sfx}`), 'POST', `/api/edge/headstore/${eb.id}/counter`, { counterId: besar.counters[0] })).status, 200);
  assert.equal((await edgeTarget(b.token))?.counterId, besar.counters[0]);

  // A Head Store edge serves every counter of the branch: one socket in every room, its main counter first.
  const { joinAgent, markSharedAgent, room, sendTx } = await import('./realtime.ts');
  const { EventEmitter } = await import('node:events');
  const sock = () => {
    const w: any = new EventEmitter();
    w.OPEN = 1;
    w.readyState = 1;
    w.sent = [] as any[];
    w.closed = null;
    w.send = (m: string) => w.sent.push(JSON.parse(m));
    w.close = (code: number) => {
      w.closed = code;
      w.readyState = 3;
      w.emit('close');
    };
    return w;
  };
  const [k1, k2, k3] = besar.counters;
  const hsWs = sock();
  markSharedAgent(hsWs);
  assert.equal(joinAgent(k2, hsWs), true);
  assert.equal(joinAgent(k1, hsWs, true), true);
  assert.equal(joinAgent(k3, hsWs, true), true);
  for (const k of besar.counters) assert.equal(room(k).agent, hsWs, 'edge Head Store dipakai semua counter');
  // cameras stay on while any counter serves a customer
  const aktif = () => hsWs.sent.filter((m: any) => m.type === 'active').at(-1)?.on;
  sendTx(k1, { id: 'x', status: 'aktif', documents: [], customer: { nik: '' } } as any);
  sendTx(k3, null);
  assert.equal(aktif(), true);
  sendTx(k1, null);
  assert.equal(aktif(), false);
  // one camera picture reaches every counter the shared edge serves
  hsWs.emit('message', Buffer.from(JSON.stringify({ type: 'frame', cam: 'baki', data: 'QUJD' })));
  const f1 = room(k1).frames.get('baki');
  assert.ok(f1);
  for (const k of besar.counters) assert.equal(room(k).frames.get('baki'), f1, 'gambar yang sama di semua counter');
  // a counter with an edge of its own takes only that counter back; the shared edge stays everywhere else
  sendTx(k3, { id: 'y', status: 'aktif', documents: [], customer: { nik: '' } } as any);
  const own = sock();
  assert.equal(joinAgent(k3, own), true);
  assert.equal(hsWs.closed, null);
  assert.equal(room(k3).agent, own);
  assert.equal(room(k1).agent, hsWs);
  assert.equal(aktif(), false, 'counter yang lepas tidak lagi menyalakan kamera edge bersama');
  // and the shared edge does not take a counter that has its own edge
  assert.equal(joinAgent(k3, hsWs, true), false);
  own.close(1000);
  hsWs.close(1000);
  for (const k of besar.counters) assert.equal(room(k).agent, null);

  // XRF readings from a Head Store edge without a main counter still land in the branch (not 409)
  const xr = await app.inject({ method: 'POST', url: '/api/agent/xrf-readings', headers: { 'x-agent-token': a.token }, payload: { reading: {} } });
  assert.notEqual(xr.statusCode, 409);
  await call(hs, 'POST', `/api/edge/headstore/${ea.id}/counter`, { counterId: null });
  const xr2 = await app.inject({ method: 'POST', url: '/api/agent/xrf-readings', headers: { 'x-agent-token': a.token }, payload: { reading: {} } });
  assert.equal(xr2.statusCode, 400, xr2.body);
});
