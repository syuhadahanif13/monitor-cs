// Live pictures as WebP (FRAME_WEBP): asked for only while a screen that can show them watches, photo proof stays JPEG,
// and screens without WebP keep the JPEG pictures. Needs TEST_DATABASE_URL (see cek.test.ts).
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
}
process.env.REDIS_URL = '';
process.env.H264_STREAM = 'off';
process.env.FRAME_WEBP = 'pilot';
const sfx = randomUUID().slice(0, 8);
process.env.FRAME_WEBP_PILOT = `wp-${sfx}`;
process.env.FRAME_MAX_FPS = '5';

test('WebP: hanya saat ditonton, foto bukti tetap JPEG, layar lama tetap JPEG, kembali ke JPEG', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, pool } = await import('./db.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  const { frameTerbaru } = await import('./realtime.ts');
  const { metricsText } = await import('./metrics.ts');
  const { WebSocket } = await import('ws');
  await applySchema();
  const loket = async (kode: string) => {
    const b = await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, $1, 'Jl. Uji', 2000000, now()) RETURNING id`, [kode]);
    const [agent, display] = [randomUUID(), randomUUID()];
    const c = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [b.id, display, agent]);
    return { id: c.id as string, agent, display };
  };
  const [a, lain] = [await loket(`WP-${sfx}`), await loket(`WX-${sfx}`)];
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
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const sampai = async (fn: () => unknown, apa: string, ms = 5000) => {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await wait(25)) if (fn()) return;
    assert.fail(`tidak terjadi: ${apa}`);
  };
  const buka = async (url: string, headers?: Record<string, string>) => {
    const ws = new WebSocket(base + url, { headers });
    socks.push(ws);
    const json: any[] = [];
    const bin: [string, Buffer][] = [];
    ws.on('message', (m: Buffer, b: boolean) => (b ? bin.push([m.toString('latin1', 1, 1 + m[0]), m.subarray(1 + m[0])]) : json.push(JSON.parse(String(m)))));
    await new Promise((res, rej) => (ws.once('open', res), ws.once('error', rej)));
    return { ws, json, bin, kirim: (m: unknown) => ws.send(JSON.stringify(m)) };
  };
  const pesan = (tag: string, isi: Buffer) => Buffer.concat([Buffer.from([tag.length]), Buffer.from(tag), isi]);
  const jpeg = (n: number) => Buffer.from([0xff, 0xd8, n, 0xff, 0xd9]);
  const webp = (n: number) => Buffer.concat([Buffer.from('RIFF\x06\0\0\0WEBP'), Buffer.from([n, 0])]);
  const kemampuan = { type: 'edge_capabilities', h264: false, version: '1.8.0', cams: [], webp: true, webpCams: ['baki', 'timbangan'] };

  // a counter outside the pilot: never asked
  const edgeLain = await buka('/ws/agent', { 'x-agent-token': lain.agent });
  edgeLain.kirim(kemampuan);
  await buka(`/ws/display?token=${lain.display}&biner=1&webp=1&lihat=baki`);

  const edge = await buka('/ws/agent', { 'x-agent-token': a.agent });
  await sampai(() => edge.json.some((m) => m.type === 'edge_assign'), 'edge_assign');
  edge.kirim(kemampuan);
  await wait(400);
  assert.equal(edge.json.some((m) => m.type === 'webp_start'), false, 'tanpa penonton tidak ada start');

  const layar = await buka(`/ws/display?token=${a.display}&biner=1&webp=1&lihat=baki`);
  await sampai(() => edge.json.some((m) => m.type === 'webp_start'), 'webp_start');
  assert.deepEqual(edge.json.filter((m) => m.type === 'webp_start').map((m) => [m.cam, m.fps, m.quality]), [['baki', 5, 60]]);
  assert.ok(edge.json.some((m) => m.type === 'jpeg_rate' && m.cam === 'baki' && m.fps === 1), 'JPEG baki cukup 1 per detik');

  edge.ws.send(pesan('baki', jpeg(1)));
  await sampai(() => layar.bin.length === 1, 'JPEG pertama tetap sampai');
  edge.ws.send(pesan('webp:baki', webp(2)));
  await sampai(() => layar.bin.length === 2, 'WebP sampai');
  assert.deepEqual(layar.bin, [['baki', jpeg(1)], ['webp:baki', webp(2)]]);
  await wait(250);
  edge.ws.send(pesan('baki', jpeg(3)));
  edge.ws.send(pesan('webp:baki', Buffer.from('bukan gambar webp')));
  await wait(250);
  assert.equal(layar.bin.length, 2, 'tablet tidak menerima JPEG di samping WebP, dan isi yang bukan WebP dibuang');
  assert.deepEqual(await frameTerbaru(a.id, 'baki'), jpeg(3), 'foto bukti dari JPEG');

  // a screen without WebP (page not reloaded since the update): JPEG at the full rate again, never WebP
  const lama = await buka(`/ws/display?token=${a.display}&biner=1&lihat=baki`);
  await sampai(() => edge.json.some((m) => m.type === 'jpeg_rate' && m.cam === 'baki' && m.fps === null), 'laju JPEG penuh untuk layar lama');
  edge.ws.send(pesan('webp:baki', webp(4)));
  await sampai(() => layar.bin.length === 3, 'WebP ke layar baru');
  assert.ok(lama.bin.every(([tag]) => tag === 'baki'));
  assert.match(metricsText(), new RegExp(`mcs_frame_webp_total\\{[^}]*counter="${a.id}"[^}]*\\} 2`));
  lama.ws.close();

  // the edge stops by itself (CPU): JPEG at the full rate for everybody
  await sampai(() => edge.json.filter((m) => m.type === 'jpeg_rate' && m.cam === 'baki').at(-1).fps === 1, 'layar lama pergi');
  edge.kirim({ ...kemampuan, webp: false, webpAlasan: 'CPU 95%', webpCams: [] });
  await sampai(() => edge.json.filter((m) => m.type === 'jpeg_rate' && m.cam === 'baki').at(-1).fps === null, 'JPEG penuh setelah WebP mati');
  await wait(3100);
  edge.ws.send(pesan('baki', jpeg(9)));
  await sampai(() => layar.bin.at(-1)![1].equals(jpeg(9)), 'JPEG kembali ke tablet');

  // and starts again; the last screen closing stops it a while later
  edge.kirim(kemampuan);
  await sampai(() => edge.json.filter((m) => m.type === 'webp_start').length === 2, 'start lagi');
  layar.ws.close();
  await sampai(() => edge.json.some((m) => m.type === 'webp_stop' && m.cam === 'baki'), 'stop setelah layar terakhir', 25_000);
  assert.equal(edgeLain.json.some((m) => m.type === 'webp_start'), false, 'cabang di luar pilot tetap JPEG');
});
