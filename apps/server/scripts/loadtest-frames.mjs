#!/usr/bin/env node
// Load test of the camera-frame path: N simulated edges send pictures, screens watch them, and the Redis
// pub/sub traffic, the pictures that reach the screens and their delay are measured. For staging, before
// sizing the branches (see README 18.x "Uji beban frame kamera").
//
//   node apps/server/scripts/loadtest-frames.mjs \
//     --servers https://staging.example/ \          (one or more, comma-separated: each screen/edge picks one in turn)
//     --tokens counters.csv \                        (one line per counter: <agent_token>,<display_token>[,<group>];
//                                                     results are also given per group, e.g. the counter's frame shard)
//     --cams 4 --fps 10 --kb 60 --viewers 2 --seconds 60 \
//     --redis redis://… (optional, comma-separated: bytes in/out of each Redis during the run)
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
const redisUrls = String(arg('redis', '')).split(',').map((s) => s.trim()).filter(Boolean);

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
/** Per counter: pictures sent and arrived, only those sent while everything was connected and could still arrive. */
const hitung = new Map(pairs.map((p) => [p[1], { kelompok: p[2] ?? '', kirim: 0, sampai: 0, jeda: [] }]));
const mulai = Date.now() + 5000;
const akhir = Date.now() + (seconds - 2) * 1000;
const dihitung = (at) => at >= mulai && at < akhir;
const sockets = [];

function edge(agentToken, h) {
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
        if (dihitung(p.readDoubleBE(2))) h.kirim++;
        sent.frames++;
        sent.bytes += msg.length;
      }
    }, 1000 / fps);
  });
  ws.on('close', () => clearInterval(timer));
  ws.on('error', (e) => console.warn('edge:', e.message));
}

function viewer(displayToken, h) {
  const ws = new WebSocket(wsUrl(nextServer(), `/ws/display?token=${encodeURIComponent(displayToken)}&biner=1&lihat=${CAMS.join(',')}`));
  sockets.push(ws);
  ws.on('message', (data, isBinary) => {
    if (!isBinary) return;
    const n = data[0];
    const jpeg = data.subarray(1 + n);
    got.frames++;
    got.bytes += data.length;
    if (jpeg.length >= 10 && jpeg[0] === 0xff && jpeg[1] === 0xd8) {
      const at = jpeg.readDoubleBE(2);
      got.delays.push(Date.now() - at);
      if (dihitung(at)) h.sampai++, h.jeda.push(Date.now() - at);
    }
  });
  ws.on('error', (e) => console.warn('layar:', e.message));
}

async function redisStats(redisUrl) {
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
const semuaRedis = () => Promise.all(redisUrls.map((u) => redisStats(u).catch(() => null)));
const before = await semuaRedis();
for (const [agentToken, displayToken] of pairs) {
  const h = hitung.get(displayToken);
  edge(agentToken, h);
  for (let i = 0; i < viewers; i++) viewer(displayToken, h);
}
console.log(`${pairs.length} counter · ${CAMS.length} kamera · ${fps} gbr/dtk · ${kb} KB · ${viewers} layar/counter · ${servers.length} server · ${json ? 'JSON base64' : 'binary'} · ${seconds} dtk`);
await new Promise((r) => setTimeout(r, seconds * 1000));
const after = await semuaRedis();
for (const ws of sockets) ws.terminate();

const persentil = (d, p) => (d.length ? d.sort((a, b) => a - b)[Math.min(d.length - 1, Math.floor((d.length * p) / 100))] : NaN);
const pct = (p) => persentil(got.delays, p);
console.log(`edge → server: ${sent.frames} gambar, ${mib(sent.bytes / seconds)} MiB/dtk`);
console.log(`server → layar: ${got.frames} gambar, ${mib(got.bytes / seconds)} MiB/dtk; jeda p50 ${pct(50)} ms, p95 ${pct(95)} ms`);
const kelompok = new Map();
for (const h of hitung.values()) kelompok.set(h.kelompok, [...(kelompok.get(h.kelompok) ?? []), h]);
for (const [nama, hs] of [...kelompok].sort()) {
  const bagian = (h) => (h.kirim ? (100 * h.sampai) / (h.kirim * viewers) : 0);
  const kirim = hs.reduce((n, h) => n + h.kirim * viewers, 0);
  const sampai = hs.reduce((n, h) => n + h.sampai, 0);
  console.log(
    `${nama ? `kelompok ${nama}` : 'semua'}: ${hs.length} counter, sampai ${((100 * sampai) / Math.max(1, kirim)).toFixed(1)}% (counter terendah ${Math.min(...hs.map(bagian)).toFixed(1)}%), p95 ${persentil(hs.flatMap((h) => h.jeda), 95)} ms`,
  );
}
redisUrls.forEach((_, i) => {
  const [a, b] = [before[i], after[i]];
  if (!a || !b) return console.log(`Redis ${i}: tidak terbaca`);
  console.log(`Redis ${i}: masuk ${mib((b.inBytes - a.inBytes) / seconds)} MiB/dtk, keluar ${mib((b.outBytes - a.outBytes) / seconds)} MiB/dtk (fan-out ${((b.outBytes - a.outBytes) / Math.max(1, b.inBytes - a.inBytes)).toFixed(1)}×), channel frame aktif ${a.frameChannels}→${b.frameChannels}`);
});
process.exit(0);
