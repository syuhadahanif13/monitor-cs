// Camera pictures from the edge to the screens: binary from Linux edge 1.7.7+ (JSON base64 still taken), at most
// FRAME_MAX_FPS a second per camera, and the per-counter frame encoding of the Redis backplane.
// Database tests need TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (TEST_DATABASE_URL) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.PUBLIC_WEB_URL = 'http://test.local';
  process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
} else process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';
process.env.REDIS_URL = '';
process.env.FRAME_MAX_FPS = '5';

test('frame backplane: header + JPEG dalam satu pesan binary', async () => {
  const { encodeFrame, decodeFrame } = await import('./backplane.ts');
  const jpeg = Buffer.from([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
  const msg = encodeFrame({ o: 'proses-a', cam: 'baki', at: 123 }, jpeg);
  const back = decodeFrame(msg);
  assert.deepEqual(back?.h, { o: 'proses-a', cam: 'baki', at: 123 });
  assert.deepEqual(back?.jpeg, jpeg);
  assert.equal(decodeFrame(Buffer.from([0, 50, 1])), null, 'pesan terpotong');
});

test('frame kamera: binary dari edge, batas gambar per detik, layar binary & JSON', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, pool } = await import('./db.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  const { latestFrame, frameTerbaru } = await import('./realtime.ts');
  const { WebSocket } = await import('ws');
  await applySchema();

  const sfx = randomUUID().slice(0, 8);
  const b = await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, $1, 'Jl. Uji', 2000000, now()) RETURNING id`, [`FK-${sfx}`]);
  const agentToken = randomUUID();
  const displayToken = randomUUID();
  const c = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [b.id, displayToken, agentToken]);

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
  });
  const open = (url: string, headers?: Record<string, string>) =>
    new Promise<InstanceType<typeof WebSocket>>((res, rej) => {
      const ws = new WebSocket(base + url, { headers });
      socks.push(ws);
      ws.once('open', () => res(ws));
      ws.once('error', rej);
    });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  // the edge learns that this server takes binary pictures
  const agent = await open('/ws/agent', { 'x-agent-token': agentToken });
  const assign = await new Promise<any>((res) => agent.on('message', (m: Buffer, bin: boolean) => !bin && JSON.parse(String(m)).type === 'edge_assign' && res(JSON.parse(String(m)))));
  assert.equal(assign.frameBiner, true);

  const binScreen: Buffer[] = [];
  const jsonScreen: any[] = [];
  const s1 = await open(`/ws/display?token=${displayToken}&biner=1&lihat=baki,timbangan`);
  s1.on('message', (m: Buffer, bin: boolean) => bin && binScreen.push(m));
  const s2 = await open(`/ws/display?token=${displayToken}`);
  s2.on('message', (m: Buffer, bin: boolean) => {
    const v = bin ? null : JSON.parse(String(m));
    if (v?.type === 'frame') jsonScreen.push(v);
  });
  await wait(300);

  const jpeg = (n: number) => Buffer.from([0xff, 0xd8, n, 0xff, 0xd9]);
  const pesan = (cam: string, j: Buffer) => Buffer.concat([Buffer.from([cam.length]), Buffer.from(cam), j]);
  // ten pictures at once: at 5 a second only the first is taken now
  for (let i = 0; i < 10; i++) agent.send(pesan('baki', jpeg(i)), { binary: true });
  await wait(300);
  assert.equal(binScreen.length, 1, 'kelebihan gambar per detik dibuang');
  assert.deepEqual(binScreen[0], pesan('baki', jpeg(0)), 'layar binary menerima JPEG yang sama');
  assert.equal(jsonScreen.length, 1);
  assert.equal(jsonScreen[0].cam, 'baki');
  assert.deepEqual(Buffer.from(jsonScreen[0].data, 'base64'), jpeg(0), 'layar lama menerima base64 dari gambar yang sama');
  assert.deepEqual(latestFrame(c.id, 'baki'), jpeg(0));
  assert.deepEqual(await frameTerbaru(c.id, 'baki'), jpeg(0), 'tanpa Redis: gambar proses ini');

  // a camera is limited on its own: the next picture of another camera passes at once
  agent.send(pesan('timbangan', jpeg(20)), { binary: true });
  // JSON from an edge Android / older Linux edge is still taken, after the 200 ms of this camera
  await wait(250);
  agent.send(JSON.stringify({ type: 'frame', cam: 'baki', data: jpeg(30).toString('base64') }));
  await wait(300);
  assert.deepEqual(binScreen.slice(1).map((m) => m.subarray(m[0] + 1)), [jpeg(20), jpeg(30)]);
  assert.deepEqual(latestFrame(c.id, 'baki'), jpeg(30));

  // unknown camera / broken message: ignored
  agent.send(pesan('lain', jpeg(40)), { binary: true });
  agent.send(Buffer.from([9, 1]), { binary: true });
  await wait(250);
  assert.equal(binScreen.length, 3);
});
