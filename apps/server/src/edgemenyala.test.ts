// Edge switched on → the n8n webhook (EDGE_OTA_N8N_WEBHOOK) is told once per connection, so the n8n workflow asks for
// an update right away. A reconnect of a long-running edge is not a switch-on. Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const TOKEN = 'token-uji-ota-n8n';
const diterima: { auth: string | undefined; body: any }[] = [];
const n8n = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => (b += c));
  req.on('end', () => {
    diterima.push({ auth: req.headers.authorization, body: JSON.parse(b) });
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
  });
});
await new Promise<void>((r) => n8n.listen(0, '127.0.0.1', r));

process.env.DATABASE_URL = TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
process.env.APP_SECRET = 'test-secret';
process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
process.env.EDGE_OTA = 'perintah';
process.env.EDGE_OTA_TOKEN = TOKEN;
process.env.EDGE_OTA_N8N_WEBHOOK = `http://127.0.0.1:${(n8n.address() as AddressInfo).port}/webhook/edge-menyala`;

test('edge baru menyala → n8n diberi tahu sekali; tersambung ulang tidak', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, pool } = await import('./db.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  const { WebSocket } = await import('ws');
  await applySchema();
  const sfx = randomUUID().slice(0, 8);
  const b = await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, $2, 'Jl. Uji', 2000000, now()) RETURNING id`, [`NY-${sfx}`, `Cabang Nyala ${sfx}`]);
  const agentToken = randomUUID();
  const c = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [b.id, randomUUID(), agentToken]);
  const app = Fastify({ logger: false });
  await app.register(websocket);
  await app.register(routes);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const base = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const socks: InstanceType<typeof WebSocket>[] = [];
  t.after(async () => {
    for (const s of socks) s.terminate();
    await app.close();
    await pool.end();
    n8n.close();
  });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const edge = async () => {
    const ws = new WebSocket(base + '/ws/agent', { headers: { 'x-agent-token': agentToken } });
    socks.push(ws);
    const json: any[] = [];
    ws.on('message', (m: Buffer, isBin: boolean) => !isBin && json.push(JSON.parse(String(m))));
    await new Promise((res, rej) => (ws.once('open', res), ws.once('error', rej)));
    // the server takes reports once it has placed the edge at its counter
    for (let i = 0; i < 200 && !json.some((m) => m.type === 'edge_assign'); i++) await wait(25);
    return (status: object) => ws.send(JSON.stringify({ type: 'edge_status', status }));
  };
  const status = (uptimeSec: number) => ({ host: 'opi-uji', version: '1.8.1', platform: 'linux arm64', ota: true, uptimeSec });

  // just switched on: one call, with the branch code for the workflow's branch filter and the bearer token
  let kirim = await edge();
  kirim(status(25));
  for (let i = 0; i < 100 && !diterima.length; i++) await wait(30);
  assert.equal(diterima.length, 1);
  assert.equal(diterima[0].auth, `Bearer ${TOKEN}`);
  assert.equal(diterima[0].body.event, 'edge_menyala');
  assert.equal(diterima[0].body.counterId, c.id);
  assert.equal(diterima[0].body.cabang, `NY-${sfx}`);
  assert.equal(diterima[0].body.host, 'opi-uji');
  assert.equal(diterima[0].body.version, '1.8.1');
  assert.equal(diterima[0].body.uptimeSec, 25);
  // the next status reports of the same connection: nothing more
  kirim(status(30));
  kirim(status(35));
  await wait(300);
  assert.equal(diterima.length, 1);

  // a long-running edge reconnecting (network blip): not a switch-on
  socks[0].terminate();
  await wait(200);
  kirim = await edge();
  kirim(status(4000));
  await wait(400);
  assert.equal(diterima.length, 1);

  // a restart (service up again after an update or a power cut): announced again
  socks[1].terminate();
  await wait(200);
  kirim = await edge();
  kirim(status(12));
  for (let i = 0; i < 100 && diterima.length < 2; i++) await wait(30);
  assert.equal(diterima.length, 2);
});
