// One edge signed in with a Head Store account serves every counter of the branch, so they share its scale: one
// counter weighs at a time, from "Mulai uji timbangan" until the weight is saved or the weighing cancelled. A counter
// with an edge of its own never waits. Needs TEST_DATABASE_URL (see cek.test.ts).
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
  process.env.AI_API_KEY = '';
} else process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';

test('timbangan edge Head Store dipakai bergantian antar counter', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { room, edgeKeyOf } = await import('./realtime.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  const { stopWeighing } = await import('./scale.ts');
  await applySchema();

  const sfx = randomUUID().slice(0, 8);
  const b = (await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, $1, 'Jl. Uji', 2000000, now()) RETURNING id`, [`TB-${sfx}`])).id as string;
  const k: { id: string; agent: string }[] = [];
  for (let i = 1; i <= 4; i++) {
    const agent = randomUUID();
    k.push({ id: (await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, $2, $3, $4) RETURNING id`, [b, `Counter ${i}`, randomUUID(), agent])).id, agent });
  }
  const akun = async (u: string, role: string) => {
    await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [b, u.toUpperCase(), u, hashPin(PIN), role]);
  };
  await akun(`tb-hs-${sfx}`, 'headstore');
  await akun(`tb-cs-${sfx}`, 'cs');

  const app = Fastify({ logger: false });
  await app.register(websocket);
  await app.register(routes);
  await app.ready();
  const sockets: any[] = [];
  t.after(async () => {
    for (const c of k) stopWeighing(c.id); // the weighing loops keep a timer running
    for (const w of sockets) w.terminate();
    await app.close();
    await pool.end();
  });
  const tok = (await app.inject({ method: 'POST', url: '/api/login', payload: { username: `tb-cs-${sfx}`, pin: PIN } })).json().token as string;
  const timbang = async (counter: string, on: boolean) => {
    const r = await app.inject({ method: 'POST', url: `/api/counters/${counter}/weighing`, headers: { authorization: `Bearer ${tok}` }, payload: { on } });
    return { status: r.statusCode, body: r.json() };
  };

  // counter 4 has an edge of its own; the Head Store edge serves counters 1–3
  sockets.push(await (app as any).injectWS('/ws/agent', { headers: { 'x-agent-token': k[3].agent } }));
  const login = (await app.inject({ method: 'POST', url: '/api/edge/login', payload: { username: `tb-hs-${sfx}`, pin: PIN, host: 'opi-hs' } })).json();
  sockets.push(await (app as any).injectWS('/ws/agent', { headers: { 'x-agent-token': login.token } }));
  for (let i = 0; i < 40 && !k.slice(0, 3).every((c) => room(c.id).agent); i++) await new Promise((r) => setTimeout(r, 50));
  const kunci = edgeKeyOf(k[0].id);
  assert.ok(kunci && k.slice(0, 3).every((c) => edgeKeyOf(c.id) === kunci), 'counter 1–3: satu edge Head Store');
  assert.ok(edgeKeyOf(k[3].id) && edgeKeyOf(k[3].id) !== kunci, 'counter 4: edge sendiri');

  // counter 1 weighs: counters 2 and 3 wait, counter 4 (own scale) does not
  assert.equal((await timbang(k[0].id, true)).status, 200);
  const r2 = await timbang(k[1].id, true);
  assert.equal(r2.status, 409);
  assert.match(r2.body.error, /Timbangan sedang dipakai Counter 1/);
  assert.equal(room(k[1].id).weighing, false);
  assert.equal((await timbang(k[3].id, true)).status, 200, 'edge sendiri tidak menunggu');

  // the shared scale's weight cannot be saved by another counter meanwhile
  const tx = (
    await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status)
       VALUES ($1,$2,$3,(SELECT id FROM staff WHERE username = $4),'{"nama":"UJI","nik":"3171000000000001","hp":"0811"}',2000000,'jual','cek','aktif') RETURNING id`,
      [`TB/1/${sfx}`, b, k[1].id, `tb-cs-${sfx}`],
    )
  ).id;
  await q('UPDATE counters SET active_tx_id = $2 WHERE id = $1', [k[1].id, tx]);
  const item = (await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code) VALUES ($1, 1, 'Perhiasan', 'Cincin', $2) RETURNING id`, [tx, `TB${sfx}`])).id;
  const simpan = await app.inject({ method: 'POST', url: `/api/items/${item}/weight`, headers: { authorization: `Bearer ${tok}` }, payload: { phase: 'awal', value: 5.1, source: 'rs232' } });
  assert.equal(simpan.statusCode, 409, simpan.body);

  // counter 1 cancels (or saves its weight): the scale is free for the next counter
  assert.equal((await timbang(k[0].id, false)).status, 200);
  assert.equal((await timbang(k[1].id, true)).status, 200, 'bebas setelah counter 1 selesai');

  // a weighing left open too long no longer holds the scale, and is stopped when another counter weighs
  room(k[1].id).weighingAt = Date.now() - 10 * 60_000;
  assert.equal((await timbang(k[2].id, true)).status, 200);
  assert.equal(room(k[1].id).weighing, false, 'penimbangan lama dihentikan');
  assert.equal(room(k[2].id).weighing, true);
});
