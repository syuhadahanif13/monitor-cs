#!/usr/bin/env node
// Load test of the camera-frame path: N simulated edges send pictures, screens watch them, and the Redis
// pub/sub traffic, the pictures that reach the screens and their delay are measured. For staging, before
// sizing the branches (see README 18.x "Uji beban frame kamera").
//
//   node apps/server/scripts/loadtest-frames.mjs \
//     --servers https://staging.example/ \          (one or more, comma-separated: each screen/edge picks one in turn)
//     --tokens counters.csv \                        (one line per counter: <agent_token>,<display_token>)
//     --cams 4 --fps 10 --kb 60 --viewers 2 --seconds 60 \
//     --redis redis://… (optional: bytes in/out of Redis during the run)
//     --json (edges send base64 JSON like edge Linux ≤ 1.7.6 and Android; default binary like 1.7.7+)
//
// Edges stream all the time (a real edge only while serving a customer), so this is the worst case per counter.
// Never point it at production: it opens real edge connections and replaces the counters' edges while it runs.
import fs from 'node:fs';
import WebSocket from 'ws';

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i < 0 ? d : (process.argv[i + 1] ?? d);
};
const flag = (k) => process.argv.includes(`--${k}`);

const servers = String(arg('servers', 'http://127.0.0.1:8787')).split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
const pairs = fs
  .readFileSync(arg('tokens', 'counters.csv'), 'utf8')
  .split('\n')
  .map((l) => l.trim().split(','))
  .filter((p) => p[0] && p[1]);
const CAMS = ['baki', 'timbangan', 'xrf', 'air'].slice(0, Number(arg('cams', 4)));
const fps = Number(arg('fps', 10));
const kb = Number(arg('kb', 60));
const viewers = Number(arg('viewers', 2));
const seconds = Number(arg('seconds', 60));
const json = flag('json');
const redisUrl = arg('redis', '');

const wsUrl = (base, p) => base.replace(/^http/, 'ws') + p;
let turn = 0;
const nextServer = () => servers[turn++ % servers.length];

// A picture: random bytes of the given size with the send time (ms) at offset 2, after the JPEG start marker.
function picture() {
  const b = Buffer.alloc(kb * 1024);
  for (let i = 0; i < b.length; i += 4096) b[i] = (Math.random() * 255) | 0;
  b[0] = 0xff;
  b[1] = 0xd8;
  b.writeDoubleBE(Date.now(), 2);
  return b;
}

const sent = { frames: 0, bytes: 0 };
const got = { frames: 0, bytes: 0, delays: [] };
const sockets = [];

function edge(agentToken) {
  const ws = new WebSocket(wsUrl(nextServer(), '/ws/agent'), { headers: { 'x-agent-token': agentToken } });
  sockets.push(ws);
  let timer;
  ws.on('open', () => {
    timer = setInterval(() => {
      for (const cam of CAMS) {
        if (ws.bufferedAmount > 4_000_000) return;
        const p = picture();
        const msg = json ? JSON.stringify({ type: 'frame', cam, data: p.toString('base64') }) : Buffer.concat([Buffer.from([cam.length]), Buffer.from(cam), p]);
        ws.send(msg, { binary: !json });
        sent.frames++;
        sent.bytes += msg.length;
      }
    }, 1000 / fps);
  });
  ws.on('close', () => clearInterval(timer));
  ws.on('error', (e) => console.warn('edge:', e.message));
}

function viewer(displayToken) {
  const ws = new WebSocket(wsUrl(nextServer(), `/ws/display?token=${encodeURIComponent(displayToken)}&biner=1&lihat=${CAMS.join(',')}`));
  sockets.push(ws);
  ws.on('message', (data, isBinary) => {
    if (!isBinary) return;
    const n = data[0];
    const jpeg = data.subarray(1 + n);
    got.frames++;
    got.bytes += data.length;
    if (jpeg.length >= 10 && jpeg[0] === 0xff && jpeg[1] === 0xd8) got.delays.push(Date.now() - jpeg.readDoubleBE(2));
  });
  ws.on('error', (e) => console.warn('layar:', e.message));
}

async function redisStats() {
  if (!redisUrl) return null;
  const { default: Redis } = await import('ioredis');
  const r = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1 });
  await r.connect();
  const info = await r.info('stats');
  const ch = await r.pubsub('CHANNELS', 'mcs:frame:*').catch(() => []);
  r.disconnect();
  const v = (k) => Number(new RegExp(`${k}:(\\d+)`).exec(info)?.[1] ?? 0);
  return { inBytes: v('total_net_input_bytes'), outBytes: v('total_net_output_bytes'), frameChannels: ch.length };
}

const mib = (b) => (b / 1024 / 1024).toFixed(1);
const before = await redisStats();
for (const [agentToken, displayToken] of pairs) {
  edge(agentToken);
  for (let i = 0; i < viewers; i++) viewer(displayToken);
}
console.log(`${pairs.length} counter · ${CAMS.length} kamera · ${fps} gbr/dtk · ${kb} KB · ${viewers} layar/counter · ${servers.length} server · ${json ? 'JSON base64' : 'binary'} · ${seconds} dtk`);
await new Promise((r) => setTimeout(r, seconds * 1000));
const after = await redisStats();
for (const ws of sockets) ws.terminate();

const d = got.delays.sort((a, b) => a - b);
const pct = (p) => (d.length ? d[Math.min(d.length - 1, Math.floor((d.length * p) / 100))] : NaN);
console.log(`edge → server: ${sent.frames} gambar, ${mib(sent.bytes / seconds)} MiB/dtk`);
console.log(`server → layar: ${got.frames} gambar, ${mib(got.bytes / seconds)} MiB/dtk; jeda p50 ${pct(50)} ms, p95 ${pct(95)} ms`);
if (before && after) {
  console.log(`Redis masuk ${mib((after.inBytes - before.inBytes) / seconds)} MiB/dtk, keluar ${mib((after.outBytes - before.outBytes) / seconds)} MiB/dtk (fan-out ${((after.outBytes - before.outBytes) / Math.max(1, after.inBytes - before.inBytes)).toFixed(1)}×), channel frame aktif ${before.frameChannels}→${after.frameChannels}`);
}
process.exit(0);
