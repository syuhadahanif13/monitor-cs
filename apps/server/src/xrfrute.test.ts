// Hasil alat XRF tanpa uji berjalan: masuk ke counter yang sedang mengecek emas (bukan counter pertama atau counter
// tablet akun edge). Database tests need TEST_DATABASE_URL (see cek.test.ts).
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

test('hasil XRF tanpa uji berjalan masuk ke counter yang sedang mengecek emas', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  await applySchema();

  const sfx = randomUUID().slice(0, 8);
  const b = (await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, $1, 'Jl. Uji', 2000000, now()) RETURNING id`, [`XR-${sfx}`])).id as string;
  const k: string[] = [];
  for (let i = 1; i <= 5; i++)
    k.push((await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, $2, $3, $4) RETURNING id`, [b, `Counter ${i}`, randomUUID(), randomUUID()])).id);
  const staff = async (u: string, role: string) =>
    (await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [b, u.toUpperCase(), u, hashPin(PIN), role])).id as string;
  const hs = await staff(`xrh-${sfx}`, 'headstore');
  const cs = await staff(`xrc-${sfx}`, 'cs');

  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await app.register(websocket);
  await app.register(routes);
  await app.ready();
  const edge = async (u: string) => (await app.inject({ method: 'POST', url: '/api/edge/login', payload: { username: u, pin: PIN, host: 'uji' } })).json().token as string;
  const edgeHs = await edge(`xrh-${sfx}`);
  const edgeCs = await edge(`xrc-${sfx}`); // CS account without a tablet

  let n = 0;
  const mulai = async (c: string, step = 'cek', menit = 0) => {
    const tx = await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,2000000,'jual',$6,'aktif', now() - make_interval(mins => $7), now() - make_interval(mins => $7)) RETURNING id`,
      [`XR/${sfx}/${++n}`, b, c, cs, JSON.stringify({ nama: 'PENJUAL UJI', nik: '3201010101010009', hp: '081234567890' }), step, menit],
    );
    await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx.id, c]);
    return tx.id as string;
  };
  let no = 2000;
  const bacaan = async (tok: string) => {
    const r = await app.inject({
      method: 'POST',
      url: '/api/agent/xrf-readings',
      headers: { 'x-agent-token': tok },
      payload: { reading: { readingNo: ++no, timestamp: Date.now(), serialNumber: `SN-${sfx}`, elements: [{ element: 'Au', value: '99.9' }] } },
    });
    assert.equal(r.statusCode, 200, r.body);
    return (await one('SELECT counter_id FROM xrf_device_readings WHERE id = $1', [r.json().id])).counter_id as string;
  };

  // counter 5 checks gold, nobody pressed "Mulai uji XRF": the reading goes to counter 5, not counter 1
  await mulai(k[4]);
  assert.equal(await bacaan(edgeHs), k[4], 'edge Head Store');
  assert.equal(await bacaan(edgeCs), k[4], 'edge akun CS tanpa tablet');

  // a transaction elsewhere still at the welcome step does not take it
  await mulai(k[1], 'welcome');
  assert.equal(await bacaan(edgeHs), k[4]);

  // two counters checking: the Head Store's own counter first, otherwise the one that moved most recently
  await q(`UPDATE transactions SET step = 'cek', updated_at = now() WHERE counter_id = $1`, [k[1]]);
  assert.equal(await bacaan(edgeHs), k[1], 'yang terakhir bergerak');
  await q('UPDATE edge_logins SET counter_id = $1 WHERE staff_id = $2', [k[4], hs]);
  assert.equal(await bacaan(edgeHs), k[4], 'counter edge Head Store');
});
