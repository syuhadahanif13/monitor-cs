// A Niton XL2 reading as edge 1.8.4 sends it, and the edge version check for the "niton" mode.
// Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (TEST_DATABASE_URL) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
} else process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';

test('hasil Niton XL2 tersimpan sekali, mode niton hanya untuk edge 1.8.4+', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { room } = await import('./realtime.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  await applySchema();
  const sfx = randomUUID().slice(0, 8);
  const token = randomUUID();
  const b = (await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, $1, 'Jl. Uji', 2000000, now()) RETURNING id`, [`NT-${sfx}`])).id;
  const c = (await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [b, randomUUID(), token])).id;
  await q(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,'admin')`, [b, `Admin ${sfx}`, `nt-${sfx}`, hashPin('123456')]);
  const app = Fastify({ logger: false });
  await app.register(websocket);
  await app.register(routes);
  await app.ready();
  t.after(async () => {
    await app.close();
    await pool.end();
  });

  const serialNumber = `XL2-${sfx}`;
  const reading = {
    readingNo: 135, time: '2025-12-31 02:08:36', timestamp: Date.now(), mode: 'Niton XL2', unit: '%', bestMatch: 'Gold Plate Probable', serialNumber, karat: 0.439,
    elements: [
      { element: 'Au', value: 1.828, error: 0.566, lod: null, units: '%' },
      { element: 'Zn', value: 34.226, error: 1.669, lod: null, units: '%' },
      { element: 'Pt', value: null, error: null, lod: 0.379, units: '%' },
    ],
  };
  for (let i = 0; i < 2; i++) {
    const r = await app.inject({ method: 'POST', url: '/api/agent/xrf-readings', headers: { 'x-agent-token': token }, payload: { reading } });
    assert.equal(r.statusCode, 200, r.body);
  }
  const rows = await q<any>('SELECT * FROM xrf_device_readings WHERE serial_number = $1', [serialNumber]);
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].au), 1.828);
  assert.deepEqual(rows[0].elements, { Au: 1.828, Zn: 34.226 });
  assert.equal(rows[0].best_match, 'Gold Plate Probable');
  assert.equal(rows[0].counter_id, c);

  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: `nt-${sfx}`, pin: '123456' } });
  assert.equal(login.statusCode, 200, login.body);
  const cookie = login.cookies.map((k) => `${k.name}=${k.value}`).join('; ');
  const bearer = (login.json() as any).token;
  const atur = async (version: string) => {
    room(c).edgeStatus = { version };
    return app.inject({ method: 'POST', url: `/api/edge/${c}/config`, headers: { cookie, ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, payload: { cameras: {}, xrf: { mode: 'niton' } } });
  };
  const lama = await atur('1.8.3');
  assert.equal(lama.statusCode, 400, lama.body);
  assert.match(lama.body, /1\.8\.4/);
  assert.equal((await atur('1.8.4')).statusCode, 409); // accepted; this test has no edge connected
});
