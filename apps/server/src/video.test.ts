// H.264 from the edge → WebRTC to the screens (video.ts, h264.ts), and the choice between H.264 and JPEG.
// The browser is played by a werift peer. Database tests need TEST_DATABASE_URL (see cek.test.ts).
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
process.env.H264_STREAM = 'pilot';
const sfx = randomUUID().slice(0, 8);
process.env.H264_PILOT = `vd-${sfx}`;
process.env.WEBRTC_TURN_URLS = '';
process.env.WEBRTC_UDP_PORTS = '';

const nal = (type: number, n: number, first = true) => Buffer.concat([Buffer.from([0, 0, 0, 1, 0x60 | type, first ? 0x88 : 0x11]), Buffer.alloc(n, type + 1)]);

test('RTP: NAL kecil utuh, NAL besar dipecah FU-A, keyframe selalu membawa SPS/PPS', async () => {
  const { PengemasRtp, muatanRtp, pecahNal } = await import('./h264.ts');
  const au = Buffer.concat([nal(7, 10), nal(8, 4), nal(5, 3000)]);
  const nals = pecahNal(au);
  assert.deepEqual(nals.map((n) => [n[0] & 31, n.length]), [[7, 12], [8, 6], [5, 3002]]);
  const m = muatanRtp(nals);
  assert.ok(m.every((x) => x.length <= 1150));
  const fu = m.slice(2);
  assert.ok(fu.every((x) => (x[0] & 31) === 28));
  assert.equal(fu[0][1] & 0x80, 0x80);
  assert.equal(fu.at(-1)![1] & 0x40, 0x40);
  assert.deepEqual(Buffer.concat([Buffer.from([(fu[0][0] & 0xe0) | (fu[0][1] & 31)]), ...fu.map((x) => x.subarray(2))]), nals[2]);
  const k = new PengemasRtp();
  k.kemas(au, true, 1000);
  const p = k.kemas(nal(5, 50), true, 1100); // the encoder sent the parameter sets only once
  assert.deepEqual(p.map((x) => x.payload[0] & 31), [7, 8, 5]);
  assert.deepEqual(p.map((x) => x.header.marker), [false, false, true]);
  assert.equal(new Set(p.map((x) => x.header.timestamp)).size, 1);
});

test('port UDP dibagi per worker; login TURN berjangka', async () => {
  const { rentangPort, RENTANG_PORT_BAWAAN } = await import('./video.ts');
  assert.deepEqual(rentangPort([40000, 40099], 0, 2), [40000, 40049]);
  assert.deepEqual(rentangPort([40000, 40099], 1, 2), [40050, 40099]);
  assert.equal(rentangPort(null, 0, 2), undefined);
  // WEBRTC_UDP_PORTS unset must never mean an ephemeral UDP bind: that crashes cluster workers
  // (ERR_INTERNAL_ASSERTION, node:internal/cluster/child) on every H.264 stream start.
  assert.deepEqual(rentangPort(RENTANG_PORT_BAWAAN, 0, 2), [40000, 40199]);
  assert.deepEqual(rentangPort(RENTANG_PORT_BAWAAN, 1, 2), [40200, 40399]);
});

test('edge H.264 → WebRTC, start/stop mengikuti penonton, snapshot JPEG tetap, fallback', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, pool } = await import('./db.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  const { frameTerbaru } = await import('./realtime.ts');
  const { metricsText } = await import('./metrics.ts');
  const { WebSocket } = await import('ws');
  const { RTCPeerConnection, useH264, useVP8 } = await import('werift');
  await applySchema();
  const b = await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, $1, 'Jl. Uji', 2000000, now()) RETURNING id`, [`VD-${sfx}`]);
  const agentToken = randomUUID();
  const displayToken = randomUUID();
  const c = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [b.id, displayToken, agentToken]);
  const app = Fastify({ logger: false });
  await app.register(websocket);
  await app.register(routes);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const base = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const socks: InstanceType<typeof WebSocket>[] = [];
  const pcs: InstanceType<typeof RTCPeerConnection>[] = [];
  t.after(async () => {
    for (const p of pcs) await p.close();
    for (const s of socks) s.terminate();
    await app.close();
    await pool.end();
  });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const sampai = async (fn: () => unknown, apa: string, ms = 8000) => {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await wait(25)) if (fn()) return;
    assert.fail(`tidak terjadi: ${apa}`);
  };
  const buka = async (url: string, headers?: Record<string, string>) => {
    const ws = new WebSocket(base + url, { headers });
    socks.push(ws);
    const json: any[] = [];
    const bin: Buffer[] = [];
    ws.on('message', (m: Buffer, isBin: boolean) => (isBin ? bin.push(m) : json.push(JSON.parse(String(m)))));
    await new Promise((res, rej) => (ws.once('open', res), ws.once('error', rej)));
    return { ws, json, bin, kirim: (m: unknown) => ws.send(JSON.stringify(m)) };
  };
  const edge = await buka('/ws/agent', { 'x-agent-token': agentToken });
  await sampai(() => edge.json.some((m) => m.type === 'edge_assign'), 'edge_assign');
  const layar = await buka(`/ws/display?token=${displayToken}&biner=1&lihat=baki`);
  await sampai(() => layar.json.some((m) => m.type === 'video_jalur'), 'video_jalur');
  assert.deepEqual(layar.json.find((m) => m.type === 'video_jalur').cams, [], 'edge belum melapor: JPEG');

  edge.kirim({ type: 'edge_capabilities', h264: true, encoder: 'h264_rkmpp', version: '1.8.0', cams: ['baki', 'timbangan'] });
  await sampai(() => layar.json.some((m) => m.type === 'video_jalur' && m.cams.join() === 'baki,timbangan'), 'jalur H.264 (cabang pilot)');
  await wait(200);
  assert.equal(edge.json.some((m) => m.type === 'h264_start'), false, 'tanpa penonton tidak ada start');
  assert.deepEqual(edge.json.filter((m) => m.type === 'jpeg_rate').map((m) => [m.cam, m.fps]), [['timbangan', 1]], 'baki dilihat sebagai JPEG, timbangan cukup snapshot');

  const tonton = async (cam: string, codec = useH264()) => {
    const pc = new RTCPeerConnection({ codecs: { video: [codec] }, iceUseDefaultStunServer: false });
    pcs.push(pc);
    const id = randomUUID();
    const rtp: any[] = [];
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.onTrack.subscribe((tr) => tr.onReceiveRtp.subscribe((p) => rtp.push(p)));
    await pc.setLocalDescription(await pc.createOffer());
    layar.kirim({ type: 'webrtc', aksi: 'offer', id, cam, sdp: pc.localDescription!.sdp });
    let jawab: any;
    await sampai(() => (jawab = layar.json.find((m) => m.type === 'webrtc' && m.id === id)), 'jawaban offer');
    if (jawab.aksi === 'answer') await pc.setRemoteDescription({ type: 'answer', sdp: jawab.sdp });
    return { pc, id, rtp, jawab };
  };
  const video = (cam: string, key: boolean, au: Buffer) => {
    const head = Buffer.alloc(9);
    head[0] = key ? 1 : 0;
    head.writeDoubleBE(Date.now(), 1);
    edge.ws.send(Buffer.concat([Buffer.from([5 + cam.length]), Buffer.from(`h264:${cam}`), head, au]));
  };
  const jpeg = (n: number) => Buffer.from([0xff, 0xd8, n, 0xff, 0xd9]);
  const kirimJpeg = (n: number) => edge.ws.send(Buffer.concat([Buffer.from([4]), Buffer.from('baki'), jpeg(n)]));

  const a = await tonton('baki');
  assert.equal(a.jawab.aksi, 'answer');
  const start = edge.json.find((m) => m.type === 'h264_start');
  assert.deepEqual(start, { type: 'h264_start', codec: 'h264', counterId: c.id, cam: 'baki', width: 960, fps: 15, bitrate: 800_000, gop: 25 });
  await sampai(() => a.pc.connectionState === 'connected', 'WebRTC tersambung');
  layar.kirim({ type: 'video_main', cams: ['baki'] });
  await sampai(() => edge.json.some((m) => m.type === 'jpeg_rate' && m.cam === 'baki' && m.fps === 1), 'JPEG baki turun ke 1 fps');

  const au = Buffer.concat([nal(7, 10), nal(8, 4), nal(5, 3000)]);
  await sampai(() => (video('baki', true, au), a.rtp.length >= 5), 'RTP sampai di browser');
  assert.ok(a.rtp.some((p) => (p.payload[0] & 31) === 7) && a.rtp.some((p) => (p.payload[0] & 31) === 28));

  // photo proof: the JPEG snapshot goes on beside the video, and the screen playing video is not sent it
  const sebelum = layar.bin.length;
  kirimJpeg(77);
  await sampai(() => true, '');
  await wait(300);
  assert.deepEqual(await frameTerbaru(c.id, 'baki'), jpeg(77));
  assert.equal(layar.bin.length, sebelum);

  // a second viewer shares the stream; a browser without H.264 is told so and stays on JPEG
  const b2 = await tonton('baki');
  assert.equal(b2.jawab.aksi, 'answer');
  const vp8 = await tonton('baki', useVP8());
  assert.equal(vp8.jawab.aksi, 'gagal');
  assert.equal(edge.json.filter((m) => m.type === 'h264_start').length, 1, 'satu stream per kamera');
  const metrik = metricsText();
  assert.match(metrik, /mcs_h264_streams_active\{[^}]*\} 1/);
  assert.match(metrik, /mcs_webrtc_signaling_failures_total\{[^}]*\} 1/);
  assert.match(metrik, new RegExp(`mcs_h264_received_bytes_total\\{[^}]*counter="${c.id}",cam="baki"\\} \\d{4}`));

  layar.kirim({ type: 'webrtc', aksi: 'tutup', id: a.id, cam: 'baki' });
  await wait(3500);
  assert.equal(edge.json.some((m) => m.type === 'h264_stop'), false, 'masih ada satu penonton');
  // WebRTC failed in this browser: it says why, and gets JPEG again
  layar.kirim({ type: 'webrtc', aksi: 'tutup', id: b2.id, cam: 'baki', alasan: 'ice' });
  layar.kirim({ type: 'video_main', cams: [] });
  await sampai(() => edge.json.some((m) => m.type === 'h264_stop' && m.cam === 'baki'), 'stop setelah penonton terakhir');
  await sampai(() => layar.bin.length > sebelum, 'JPEG kembali ke layar');
  assert.ok(edge.json.some((m) => m.type === 'jpeg_rate' && m.cam === 'baki' && m.fps === null), 'laju JPEG penuh lagi');
  assert.match(metricsText(), /mcs_webrtc_fallback_jpeg_total\{[^}]*alasan="ice"\} 1/);

  // the screen just disappears: that is a viewer less too
  const d = await tonton('timbangan');
  assert.equal(d.jawab.aksi, 'answer');
  layar.ws.close();
  await sampai(() => edge.json.some((m) => m.type === 'h264_stop' && m.cam === 'timbangan'), 'stop setelah layar ditutup');

  // the encoder stopped working: JPEG only from now on
  const l2 = await buka(`/ws/display?token=${displayToken}&biner=1&lihat=baki`);
  await sampai(() => l2.json.some((m) => m.type === 'video_jalur' && m.cams.length === 2), 'layar baru');
  edge.kirim({ type: 'edge_capabilities', h264: false, encoder: null, version: '1.8.0' });
  await sampai(() => l2.json.filter((m) => m.type === 'video_jalur').at(-1).cams.length === 0, 'kembali ke JPEG');
});
