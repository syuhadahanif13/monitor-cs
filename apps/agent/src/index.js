// Raja Emas edge for Linux (Orange Pi / mini PC / laptop) — same job as the Android edge tablet:
//  - streams the counter cameras (Tapo RTSP, USB webcam) to the server while a transaction is
//    active, or during "Uji kamera";
//  - pulls the TrueX XRF analyzer results over ADB and sends them to the server;
//  - reads the gold scale: RS232 cable, or the scale LCD in the "timbangan" camera (7-segment image
//    processing here on the edge, no AI — the weight reaches the screens in real time);
//  - serves the app's own window (GUI, http://localhost:8090): camera preview, status, settings —
//    opened as the "Raja Emas Edge" desktop app (`rajaemas-edge gui`). Other computers on the
//    network only see the status (no previews, no settings, no token).
//
//   node src/index.js [--config path]                     run
//   node src/index.js setup "rajaemas-edge://setup?…"     write the config from the QR link
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { Camera, ffmpegPath } from './camera.js';
import { NitonPuller } from './niton.js';
import { XrfPuller, DEFAULT_XRF_PATH, alasanFetch } from './xrf.js';
import { SCREEN_URL, XrfScreen } from './xrfscreen.js';
import { BAUDS, DEFAULT_SCALE, ScaleReader, listSerialPorts } from './scale.js';
import { AIR_DEVICES, AirScaleReader, DEFAULT_AIR_SCALE } from './airscale.js';
import { LcdThread } from './lcdthread.js';
import { createOta, otaSupported } from './ota.js';
import { cariEncoder, periksaPerangkat, pesanVideo } from './h264.js';
import { PenjagaCpu, cekWebp, pesanWebp } from './webp.js';
import { INTERVAL_SUMBER_DAYA, bacaSumberDaya } from './sumberdaya.js';

const VERSION = '1.8.4';
// cameras: tray, scale, XRF device, water scale (density meter)
const ROLES = ['baki', 'timbangan', 'xrf', 'air'];
const argi = process.argv.indexOf('--config');
const configPath = path.resolve(argi > 0 ? process.argv[argi + 1] : process.env.RAJAEMAS_EDGE_CONFIG || 'config.json');
const statePath = process.env.RAJAEMAS_EDGE_STATE || path.join(path.dirname(configPath), 'state.json');

const readConfig = () => (fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : {});
function writeConfig(cfg) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

// adb:layar = the TrueX analyzer's own screen over ADB (xrfscreen.js)
const CAM_RE = /^(rtsp:\/\/|v4l2:|avf:|lavfi:|adb:layar$)/i;
const cleanUrl = (u) => {
  const s = String(u ?? '').trim();
  if (!s) return '';
  try {
    const x = new URL(s);
    if (x.protocol !== 'http:' && x.protocol !== 'https:') return null;
    return x.origin;
  } catch {
    return null;
  }
};

/** Config from the pairing link (QR / "Salin perintah Linux" in /admin/pengaturan → Pasang tablet edge). */
function configFromLink(link, old) {
  let u;
  try {
    u = new URL(String(link ?? '').trim());
  } catch {
    u = null;
  }
  if (!u || u.protocol !== 'rajaemas-edge:' || !u.searchParams.get('server') || !u.searchParams.get('token')) {
    throw new Error('Link pemasangan tidak valid. Formatnya: rajaemas-edge://setup?server=…&token=…');
  }
  const q = (k) => u.searchParams.get(k);
  const cam = (k) => {
    const v = q(k);
    if (v == null) return old.cameras?.[k] ?? '';
    if (v === 'tablet') return 'v4l2:/dev/video0'; // "kamera perangkat ini" = USB webcam on Linux
    return CAM_RE.test(v) ? v : '';
  };
  const xd = q('xrfdevice');
  const server = cleanUrl(q('server'));
  if (!server) throw new Error('Alamat server di link tidak valid');
  return {
    serverUrl: server,
    agentToken: q('token'),
    cameras: { baki: cam('baki'), timbangan: cam('timbangan'), xrf: cam('xrf'), air: cam('air') },
    fps: clampFps(q('fps') ?? old.fps),
    width: clampWidth(Number(q('width')) || old.width || 960),
    xrf: xd
      ? { mode: xd.startsWith('wifi') ? 'wifi' : ['usb', 'niton'].includes(xd) ? xd : 'off', host: xd.startsWith('wifi:') ? xd.slice(5) : '', path: q('xrfpath') || DEFAULT_XRF_PATH }
      : (old.xrf ?? { mode: 'off', host: '', path: DEFAULT_XRF_PATH }),
    scale: old.scale ?? DEFAULT_SCALE,
    airScale: old.airScale ?? DEFAULT_AIR_SCALE,
    statusPort: old.statusPort ?? 8090,
  };
}

/**
 * Pictures per second per camera sent to the server: 0.2 – 5. The counter preview needs no more, and the server
 * takes at most 5 (FRAME_MAX_FPS); the scale camera still runs at LCD_FPS for the reading on the edge.
 */
function clampFps(v) {
  return Math.min(5, Math.max(0.2, Number(v) || 1));
}
/** Picture width: 320 – 1280 px (photos are stored at most 1280 px wide anyway). */
const clampWidth = (v) => Math.min(1280, Math.max(320, Math.round(Number(v) || 960)));

/** Timbangan air (density meter) RS232: same serial settings + which device. */
function cleanAirScale(b, old) {
  const c = cleanScale(b, old);
  // 'kamera': the device's display is read from the water-scale camera ("air") on this edge
  return { ...c, mode: b?.mode === 'kamera' ? 'kamera' : c.mode, alat: b?.alat in AIR_DEVICES ? b.alat : (old?.alat ?? 'auto') };
}

/** Timbangan RS232 settings from a form / the website panel. */
function cleanScale(b, old) {
  const mode = b?.mode === 'rs232' ? 'rs232' : 'off';
  const port = String(b?.port ?? old?.port ?? 'auto').trim() || 'auto';
  if (port !== 'auto' && !/^\/dev\/tty[A-Za-z0-9]+$/.test(port)) throw new Error('Port timbangan: auto atau /dev/ttyUSB0');
  const baud = Number(b?.baud ?? old?.baud ?? 9600);
  if (!BAUDS.includes(baud)) throw new Error('Kecepatan (baud) timbangan tidak dikenal');
  const parity = ['none', 'even', 'odd'].includes(b?.parity) ? b.parity : 'none';
  const poll = String(b?.poll ?? '').slice(0, 20);
  if (/[^\x20-\x7e]/.test(poll)) throw new Error('Perintah minta-berat hanya boleh huruf/angka biasa');
  return { mode, port, baud, parity, poll };
}

/** Config from the app's Settings screen. A blank token keeps the current one. */
function configFromForm(b, old) {
  const serverUrl = cleanUrl(b.serverUrl);
  if (!serverUrl) throw new Error('Alamat server wajib, mis. https://monitor-cs.rajaemas.cloud');
  const agentToken = String(b.agentToken ?? '').trim() || old.agentToken;
  if (!agentToken) throw new Error('Masuk dengan akun petugas, atau isi token counter (dari panel /edge → Pasang edge)');
  const account = agentToken === old.agentToken ? (old.account ?? null) : null;
  const cameras = {};
  for (const r of ROLES) {
    const v = String(b.cameras?.[r] ?? '').trim();
    if (v && !CAM_RE.test(v)) throw new Error(`Sumber kamera ${r} tidak dikenal: pakai rtsp://…, v4l2:/dev/videoN, atau ${SCREEN_URL} (layar alat XRF)`);
    cameras[r] = v;
  }
  const mode = ['usb', 'wifi', 'niton', 'off'].includes(b.xrf?.mode) ? b.xrf.mode : 'off';
  const host = String(b.xrf?.host ?? '').trim();
  if (mode === 'wifi' && !host) throw new Error('Isi alamat IP alat XRF untuk mode Wi-Fi, mis. 192.168.1.50:5555');
  const scale = b.scale ? cleanScale(b.scale, old.scale) : (old.scale ?? DEFAULT_SCALE);
  const airScale = b.airScale ? cleanAirScale(b.airScale, old.airScale) : (old.airScale ?? DEFAULT_AIR_SCALE);
  if (scale.mode === 'rs232' && airScale.mode === 'rs232' && scale.port !== 'auto' && scale.port === airScale.port)
    throw new Error(`Timbangan digital dan timbangan air tidak bisa memakai port yang sama (${scale.port}) — pakai dua adaptor USB-serial`);
  return {
    serverUrl,
    agentToken,
    cameras,
    fps: clampFps(b.fps),
    width: clampWidth(b.width),
    xrf: { mode, host, path: String(b.xrf?.path ?? '').trim() || old.xrf?.path || DEFAULT_XRF_PATH },
    scale,
    airScale,
    ...(old.scaleDecimals != null ? { scaleDecimals: old.scaleDecimals } : {}),
    statusPort: old.statusPort ?? 8090,
    account,
  };
}

/**
 * Sign in with a staff account (username + PIN): the server gives this edge its own token (edl_…) and from
 * then on routes it to the counter of the customer tablet paired to the same account.
 */
async function loginAccount(b, old) {
  const serverUrl = cleanUrl(b.serverUrl) || old.serverUrl || 'https://monitor-cs.rajaemas.cloud';
  if (!serverUrl) throw new Error('Alamat server tidak valid');
  const username = String(b.username ?? '').trim();
  const pin = String(b.pin ?? '');
  if (!username || !pin) throw new Error('Isi username dan PIN akun petugas');
  let r;
  try {
    r = await fetch(serverUrl + '/api/edge/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, pin, host: os.hostname() }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    throw new Error(`Server tidak terjangkau (${serverUrl}): ${alasanFetch(e)}`);
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Login gagal (HTTP ${r.status})`);
  return {
    cameras: { baki: '', timbangan: '', xrf: '', air: '' },
    fps: 1,
    width: 960,
    xrf: { mode: 'off', host: '', path: DEFAULT_XRF_PATH },
    scale: DEFAULT_SCALE,
    airScale: DEFAULT_AIR_SCALE,
    statusPort: 8090,
    ...old,
    serverUrl,
    agentToken: data.token,
    account: { nama: data.staff.nama, username: data.staff.username },
  };
}

// ---------- setup from the command line ----------
if (process.argv[2] === 'setup') {
  try {
    const cfg = configFromLink(process.argv[3], readConfig());
    writeConfig(cfg);
    console.log(`Tersimpan: ${configPath}\n  server ${cfg.serverUrl}\n  kamera ${JSON.stringify(cfg.cameras)}\n  alat XRF ${cfg.xrf.mode}`);
    process.exit(0);
  } catch (e) {
    console.error(e.message + '\nPakai: node src/index.js setup "rajaemas-edge://setup?server=…&token=…"');
    process.exit(1);
  }
}

const log = {
  info: (...a) => console.log(new Date().toLocaleTimeString('id-ID'), ...a),
  warn: (...a) => console.warn(new Date().toLocaleTimeString('id-ID'), ...a),
};

// The config in use. Settings saved in the app (or sent from the website panel) are applied in place by
// applyConfig(): only what changed restarts — no process restart, so saving takes a moment, not seconds.
// Not paired yet (fresh install): only the app window runs, showing the setup screen.
let paired = false;
let cfg = { cameras: {}, xrf: { mode: 'off' } };

let ws = null;
let connected = false;
// Signed-in edge: which account and counter the server routed us to (or why we are waiting).
let assign = null;
let authError = null;
let active = false;
let testUntil = 0;
let previewUntil = 0;
const lastSent = {};
const latest = {}; // role → { buf, at } — the newest frame, for the app's preview

// Scale camera without RS232: the edge reads the LCD itself (lcdreader.js), so that camera runs at
// LCD_FPS; the frames still go to the server at the configured rate (bandwidth stays the same).
const LCD_FPS = 4;
// (Set from the config in applyConfig.)
let readLcdOnEdge = false;
// Water scale without RS232: its display is read from the water-scale camera the same way.
let readAirLcdOnEdge = false;
let FPS = 1;
// Only a camera that runs faster than FPS for the LCD reading is thinned out here; otherwise ffmpeg
// already delivers FPS pictures a second and a time check would drop pictures that arrive in bursts.
let sendEveryMs = 0;
const lcdNext = {};
/** At most LCD_FPS readings a second, also when the camera runs at 10 or 20 (CPU of the Orange Pi). */
function lcdDue(role) {
  const now = Date.now();
  const next = lcdNext[role] ?? 0;
  if (now < next - 20) return false;
  lcdNext[role] = Math.max(next + 1000 / LCD_FPS, now);
  return true;
}

function onFrame(role, buf) {
  // ffmpeg repeats a picture when the camera itself is slower than FPS: do not upload it again
  // (still once a second, so the server knows the camera is alive)
  const repeated = FPS > 1 && !!latest[role]?.buf.equals(buf);
  latest[role] = { buf, at: Date.now() };
  // Only to the server while serving a customer or testing; a local preview never leaves this box.
  if (!(active || testing())) return;
  if (role === 'timbangan' && readLcdOnEdge && lcdDue(role)) lcd.frame(buf);
  if (role === 'air' && readAirLcdOnEdge && lcdDue(role)) airLcd.frame(buf);
  const jeda = jpegRate[role] ? Math.max(sendEveryMs, 1000 / jpegRate[role] - 40) : sendEveryMs;
  if (lastSent[role] && Date.now() - lastSent[role] < (repeated ? 1000 : jeda)) return;
  // Drop frames instead of queueing when the branch uplink is slow: a camera sends its next picture only
  // when the previous one has left this box, so the picture stays current and the rate adapts by itself.
  const sock = ws;
  if (sock?.readyState !== WebSocket.OPEN || sock.bufferedAmount > 2_000_000) return;
  const sending = (sock.sendingCams ??= new Set());
  if (sending.has(role)) return;
  sending.add(role);
  // binary: [length of the camera name][camera name][JPEG]; JSON with base64 for a server before 2026-12-27
  const msg = sock.frameBiner ? Buffer.concat([Buffer.from([role.length]), Buffer.from(role, 'ascii'), buf]) : JSON.stringify({ type: 'frame', cam: role, data: buf.toString('base64') });
  sock.send(msg, { binary: !!sock.frameBiner }, () => sending.delete(role));
  lastSent[role] = Date.now();
}

let cameras = [];

// ---------- H.265/H.264 (apps/agent/src/h264.js) ----------
// The server asks for a camera's video only while somebody watches it, with the codec (H.265 preferred where the
// browser and this board both can), size, rate and bitrate to use. Beside it the JPEG pictures go on (photo
// proof, reading the displays), thinned to the rate the server asks for.
let encoder = null;
let encoderH265 = null;
let h264Alasan = 'encoder belum diperiksa';
let h265Alasan = 'encoder belum diperiksa';
let perangkat = null;
/** role → parameters of the video asked for by the server */
const videoDiminta = {};
/** role → JPEG pictures a second asked for by the server (none = as configured) */
const jpegRate = {};
const videoStat = {}; // role → { bytes, au, since, buang }
/** Cameras this edge can encode: the analyzer's screen (adb:layar) stays JPEG. */
const kameraFfmpeg = () => cameras.filter((c) => c instanceof Camera).map((c) => c.role);
const kameraVideo = () => (encoder ? kameraFfmpeg() : []);
const kameraVideoH265 = () => (encoderH265 ? kameraFfmpeg() : []);

function laporKemampuan() {
  if (ws?.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: 'edge_capabilities', h264: !!encoder, encoder: encoder?.name ?? null, h265: !!encoderH265, encoderH265: encoderH265?.name ?? null, version: VERSION, cams: kameraVideo(), camsH265: kameraVideoH265(), alasan: encoder ? null : h264Alasan, alasanH265: encoderH265 ? null : h265Alasan, webp: !webpAlasan, webpAlasan, webpCams: webpAlasan ? [] : kameraFfmpeg(), perangkat }));
}
void Promise.all([cariEncoder(), periksaPerangkat(), cekWebp()])
  .then(([e, p, w]) => {
    webpAlasan = w;
    encoder = e.encoder;
    encoderH265 = e.encoderH265;
    h264Alasan = e.alasan;
    h265Alasan = e.alasanH265;
    perangkat = p;
    log.info(encoderH265 ? `Encoder H.265: ${encoderH265.name}` : `Tanpa H.265: ${h265Alasan}`);
    log.info(encoder ? `Encoder H.264: ${encoder.name}` : `Tanpa H.264, kamera dikirim sebagai JPEG: ${h264Alasan}`);
  })
  .catch((e) => (h264Alasan = h265Alasan = e.message))
  .finally(laporKemampuan);

const angka = (v, min, max, bawaan) => Math.min(max, Math.max(min, Math.round(Number(v)) || bawaan));
function mulaiVideo(msg) {
  const cam = cameras.find((c) => c.role === msg.cam);
  const codec = msg.codec === 'h265' ? 'h265' : 'h264';
  const enc = codec === 'h265' ? encoderH265 : encoder;
  const bisa = codec === 'h265' ? kameraVideoH265() : kameraVideo();
  if (!enc || !bisa.includes(msg.cam)) return laporKemampuan(); // the server picks another codec / JPEG
  videoDiminta[msg.cam] = { codec, encoder: enc, width: angka(msg.width, 320, 1920, 960), fps: angka(msg.fps, 1, 30, 15), bitrate: angka(msg.bitrate, 50_000, 8_000_000, 800_000), gop: angka(msg.gop, 1, 300, 25) };
  videoStat[msg.cam] = { bytes: 0, au: 0, since: Date.now(), tunggu: true, codec };
  log.info(`[cam ${msg.cam}] video ${codec === 'h265' ? 'H.265' : 'H.264'} mulai (${videoDiminta[msg.cam].width}px, ${videoDiminta[msg.cam].fps} fps, ${Math.round(videoDiminta[msg.cam].bitrate / 1000)} kbps)`);
  cam.setH264(videoDiminta[msg.cam]);
}
function hentikanVideo(role) {
  if (!videoDiminta[role]) return;
  delete videoDiminta[role];
  delete videoStat[role];
  log.info(`[cam ${role}] video berhenti`);
  cameras.find((c) => c.role === role)?.setH264?.(null);
}
/** No server, no viewers: nothing is encoded, and the JPEG rate is the configured one again. */
function hentikanSemuaVideo() {
  for (const r of Object.keys(videoDiminta)) hentikanVideo(r);
  for (const r of Object.keys(webpDiminta)) hentikanWebp(r);
  for (const r of Object.keys(jpegRate)) delete jpegRate[r];
}
function onH264(role, au, key, codec = 'h264') {
  const st = videoStat[role];
  if (!st || !(active || testing()) || ws?.readyState !== WebSocket.OPEN) return;
  // Slow uplink: skip to the next keyframe instead of queueing (a missing picture breaks the ones that follow).
  if (ws.bufferedAmount > 500_000) st.tunggu = true;
  if (st.tunggu && (!key || ws.bufferedAmount > 100_000)) return;
  st.tunggu = false;
  st.bytes += au.length;
  st.au++;
  ws.send(pesanVideo(codec, role, key, Date.now(), au), { binary: true });
}

// ---------- WebP (apps/agent/src/webp.js) ----------
/** Why this edge makes no WebP now; null = it can. */
let webpAlasan = 'encoder belum diperiksa';
const webpDiminta = {}; // role → { fps, quality }
const webpStat = {}; // role → { bytes, n, since }
const webpAkhir = {}; // role → newest picture, to skip repeated ones
const WEBP_ISTIRAHAT_MS = 30 * 60_000;
const penjagaCpu = new PenjagaCpu((persen) => {
  const alasan = `CPU ${persen}%, WebP dihentikan 30 menit`;
  matikanWebp(alasan);
  setTimeout(() => {
    if (webpAlasan !== alasan) return;
    webpAlasan = null;
    laporKemampuan();
  }, WEBP_ISTIRAHAT_MS);
});
setInterval(() => Object.keys(webpDiminta).length && penjagaCpu.periksa(), 10_000);

function mulaiWebp(msg) {
  if (webpAlasan || !kameraFfmpeg().includes(msg.cam)) return laporKemampuan(); // the server goes back to JPEG
  if (!Object.keys(webpDiminta).length) penjagaCpu.mulai();
  webpDiminta[msg.cam] = { fps: angka(msg.fps, 1, 20, 5), quality: angka(msg.quality, 20, 95, 60) };
  webpStat[msg.cam] = { bytes: 0, n: 0, since: Date.now() };
  log.info(`[cam ${msg.cam}] WebP mulai (maks ${webpDiminta[msg.cam].fps} gbr/dtk, mutu ${webpDiminta[msg.cam].quality})`);
  cameras.find((c) => c.role === msg.cam)?.setWebp?.(webpDiminta[msg.cam]);
}
function hentikanWebp(role) {
  if (!webpDiminta[role]) return;
  delete webpDiminta[role];
  delete webpStat[role];
  delete webpAkhir[role];
  log.info(`[cam ${role}] WebP berhenti`);
  cameras.find((c) => c.role === role)?.setWebp?.(null);
}
function matikanWebp(alasan) {
  log.warn(`WebP mati, kamera kembali ke JPEG: ${alasan}`);
  webpAlasan = alasan;
  for (const r of Object.keys(webpDiminta)) hentikanWebp(r);
  laporKemampuan();
}
function onWebp(role, gambar) {
  const st = webpStat[role];
  const sock = ws;
  if (!st || !(active || testing()) || sock?.readyState !== WebSocket.OPEN || sock.bufferedAmount > 2_000_000) return;
  if (webpAkhir[role]?.equals(gambar)) return; // the camera is slower than the rate asked for
  // as for JPEG: the next picture only when the previous one has left this box
  const sending = (sock.sendingCams ??= new Set());
  const key = `webp:${role}`;
  if (sending.has(key)) return;
  sending.add(key);
  webpAkhir[role] = gambar;
  st.bytes += gambar.length;
  st.n++;
  sock.send(pesanWebp(role, gambar), { binary: true }, () => sending.delete(key));
}

const testing = () => testUntil > Date.now();
const previewing = () => previewUntil > Date.now();
function applyCameras() {
  const on = active || testing() || previewing();
  for (const c of cameras) (on ? c.start() : c.stop());
}

function setActive(on) {
  if (on === active) return;
  active = on;
  log.info(on ? 'Transaksi aktif — kamera menyala' : 'Tidak ada transaksi — kamera dimatikan');
  applyCameras();
}

/** "Uji kamera": cameras on and sent to the server without a transaction, for [minutes]. */
function startTest(minutes = 5) {
  testUntil = Date.now() + minutes * 60_000;
  log.info(`Uji kamera ${minutes} menit`);
  applyCameras();
}
function stopTest() {
  testUntil = 0;
  applyCameras();
}
let wasOn = false;
setInterval(() => {
  if (testUntil && !testing()) testUntil = 0;
  if (previewUntil && !previewing()) previewUntil = 0;
  const on = active || testing() || previewing();
  if (on !== wasOn) applyCameras();
  wasOn = on;
}, 1000);

// Second idle gate of a remote update (the server checks first): nothing may be going on at the counter.
const ota = createOta({
  version: VERSION,
  log,
  send: (m) => {
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(m));
    return true;
  },
  // active = the server has the cameras on (transaction or a CS preview); the app window's own preview does not count
  sibuk: () => (active ? 'counter sedang melayani transaksi' : testing() ? 'uji kamera berjalan' : null),
});

let reconnectTimer = null;
function connect() {
  clearTimeout(reconnectTimer);
  const sock = new WebSocket(cfg.serverUrl.replace(/\/$/, '').replace(/^http/, 'ws') + '/ws/agent', { headers: { 'x-agent-token': cfg.agentToken } });
  ws = sock;
  // A socket replaced by disconnect() (other server / token / account) is ignored from then on.
  sock.on('open', () => {
    if (ws !== sock) return;
    connected = true;
    log.info('Terhubung ke server');
    reportStatus();
    // once more shortly after: the server may still be setting up the counter when the first one
    // arrives, and the screens show the scale source (RS232 / kamera) from this status
    setTimeout(reportStatus, 1500);
  });
  sock.on('message', (raw) => {
    if (ws !== sock) return;
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.type === 'edge_assign') {
      assign = { account: msg.account ?? null, counter: msg.counter ?? null, reason: msg.reason ?? null };
      // the server takes pictures as binary messages (no base64 in JSON): a third smaller, nothing to parse
      sock.frameBiner = !!msg.frameBiner;
      authError = null;
      log.info(assign.counter ? `Counter: ${assign.counter.nama} · ${assign.counter.branch}${assign.account ? ` (akun ${assign.account.nama})` : ''}` : `Menunggu: ${assign.reason}`);
      if (assign.counter) ota.laporHasil(); // outcome of an update that restarted this service
      if (assign.counter) laporKemampuan();
    } else if (msg.type === 'active') setActive(!!msg.on);
    // remote update (server decides the version; only when the counter is idle, see ota.js)
    else if (msg.type === 'edge_update') ota.handle(msg);
    else if (msg.type === 'h264_start') mulaiVideo(msg);
    else if (msg.type === 'h264_stop') hentikanVideo(msg.cam);
    else if (msg.type === 'webp_start') mulaiWebp(msg);
    else if (msg.type === 'webp_stop') hentikanWebp(msg.cam);
    else if (msg.type === 'jpeg_rate') {
      if (msg.fps > 0) jpegRate[msg.cam] = Math.min(5, Number(msg.fps));
      else delete jpegRate[msg.cam];
    }
    // LCD area of the scale camera, set in the console (sent on connect and whenever it changes)
    else if (msg.type === 'air_roi') {
      airLcd.setRoi(msg.roi);
      if (readAirLcdOnEdge) log.info(msg.roi ? 'Area layar timbangan air dari Console dipakai' : 'Area layar timbangan air dicari otomatis');
    } else if (msg.type === 'scale_roi') {
      lcd.setRoi(msg.roi);
      if (readLcdOnEdge) log.info(msg.roi ? 'Area layar timbangan dari Console dipakai' : 'Area layar timbangan dicari otomatis di gambar kamera');
    }
    // Commands from the website panel /edge (admin only, checked by the server).
    else if (msg.type === 'edge_test') (msg.on ? (!active && startTest()) : stopTest(), reportStatus());
    else if (msg.type === 'edge_restart') restartSoon();
    else if (msg.type === 'edge_config') {
      try {
        const old = readConfig();
        const c = msg.config ?? {};
        writeConfig(
          configFromForm(
            { serverUrl: old.serverUrl, agentToken: '', cameras: c.cameras, fps: c.fps, width: c.width, xrf: { ...c.xrf, path: old.xrf?.path }, scale: c.scale, airScale: c.airScale },
            old,
          ),
        );
        log.info('Pengaturan baru dari panel website');
        setImmediate(() => reloadConfig());
      } catch (e) {
        log.warn(`Pengaturan dari panel ditolak: ${e.message}`);
      }
    }
  });
  sock.on('close', (code) => {
    if (ws !== sock) return;
    connected = false;
    if (code === 4001) authError = cfg.account ? 'Login akun tidak berlaku lagi (akun nonaktif atau keluar dari perangkat lain). Masuk ulang di Pengaturan.' : 'Token counter tidak dikenali server.';
    if (code === 4005) log.info('Tablet akun pindah counter — menyambung ulang ke counter baru');
    else log.warn(`Koneksi server terputus (${code}), sambung ulang 3 detik`);
    setActive(false);
    hentikanSemuaVideo();
    reconnectTimer = setTimeout(connect, 3000);
  });
  sock.on('error', (e) => ws === sock && log.warn('WS error:', e.message));
}
function disconnect() {
  clearTimeout(reconnectTimer);
  const sock = ws;
  ws = null;
  connected = false;
  setActive(false);
  hentikanSemuaVideo();
  sock?.terminate();
}

// TrueX (Android, over ADB) or Niton XL2 (USB serial)
const newXrf = () => new (cfg.xrf?.mode === 'niton' ? NitonPuller : XrfPuller)(cfg, { log, statePath });
let xrf = newXrf();

// Scale weights go to the server, which prefers them over its AI camera reading.
let lastScaleSent = { key: '', at: 0 };
function sendScale(r) {
  const key = `${r.value}|${r.stable}|${r.note}`;
  const now = Date.now();
  // unchanged: at most 1/s (a held PRINT weight is re-sent every second on purpose, to stay fresh)
  if (!r.held && key === lastScaleSent.key && now - lastScaleSent.at < 1000) return;
  if (now - lastScaleSent.at < 200) return; // fast scales (10+ lines/s): at most 5/s
  lastScaleSent = { key, at: now };
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'scale_device', reading: r }));
}
// Timbangan RS232 (exact)
const newScale = () => new ScaleReader(cfg.scale, { log, onReading: (r) => sendScale({ ...r, source: 'rs232' }) });
let scale = newScale();
// …or the scale LCD read from the camera on this edge
const newLcd = () => new LcdThread({ decimals: cfg.scaleDecimals != null ? Number(cfg.scaleDecimals) : null, log, onReading: (r) => sendScale(r) });
let lcd = newLcd();

// …or the water scale's display read from its camera: every reading goes to the console, where CS
// takes the number shown as the weight in air, the weight in water, or the device's Au %.
let lastAirSent = { key: '', at: 0 };
const airLcd = new LcdThread({
  decimals: null,
  log,
  onReading: (r) => {
    const key = `${r.value}|${r.stable}`;
    const now = Date.now();
    if (key === lastAirSent.key && now - lastAirSent.at < 1000) return;
    if (now - lastAirSent.at < 200) return;
    lastAirSent = { key, at: now };
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'air_cam', reading: { value: r.value, stable: !!r.stable, note: r.note ?? null } }));
  },
});

// Timbangan air (Alfa Mirage / Matsuhaku TWS-153): each finished measurement goes to the server.
const newAirScale = () =>
  new AirScaleReader(cfg.airScale, {
    log,
    onReading: (r) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'air_device', reading: r }));
    },
  });
let airScale = newAirScale();

// ---------- applying the config ----------
// Device settings compared with their defaults filled in, so a config written by an older version (fewer
// fields) does not count as a change.
const norm = {
  xrf: (x) => ({ mode: 'off', host: '', path: DEFAULT_XRF_PATH, ...(x ?? {}) }),
  scale: (x) => ({ ...DEFAULT_SCALE, ...(x ?? {}) }),
  airScale: (x) => ({ ...DEFAULT_AIR_SCALE, ...(x ?? {}) }),
};
const same = (key, a, b) => {
  const sorted = (o) => JSON.stringify(Object.fromEntries(Object.entries(norm[key](o)).sort(([x], [y]) => x.localeCompare(y))));
  return sorted(a) === sorted(b);
};

/**
 * Reads the config file and applies it in place: the server connection, cameras and devices whose
 * settings changed are restarted, the rest keeps running. Returns what was restarted (for the log).
 */
function applyConfig() {
  const nowPaired = fs.existsSync(configPath) && !!readConfig().agentToken;
  const next = nowPaired ? readConfig() : { cameras: {}, xrf: { mode: 'off' } };
  if (nowPaired && pinCamerasToPorts(next)) {
    const saved = readConfig();
    saved.cameras = next.cameras;
    writeConfig(saved);
    log.info(`Kamera webcam dikunci ke port USB: ${JSON.stringify(next.cameras)}`);
  }
  const old = cfg;
  const wasPaired = paired;
  const first = !applied;
  applied = true;
  paired = nowPaired;
  cfg = next;
  readLcdOnEdge = paired && !!cfg.cameras?.timbangan && cfg.scale?.mode !== 'rs232';
  readAirLcdOnEdge = paired && !!cfg.cameras?.air && cfg.airScale?.mode === 'kamera';
  FPS = clampFps(cfg.fps);
  sendEveryMs = FPS >= LCD_FPS ? 0 : 1000 / FPS - 40;
  const changed = [];
  if (!paired && (first || wasPaired))
    log.warn(`Edge belum masuk / belum dipasangkan (${configPath}). Buka aplikasi Raja Emas Edge → Pengaturan → Masuk dengan akun petugas, atau: sudo rajaemas-edge setup '<link>'`);

  // Server connection: only when the server, token (account) or pairing changed.
  if (first || paired !== wasPaired || old.serverUrl !== cfg.serverUrl || old.agentToken !== cfg.agentToken) {
    disconnect();
    assign = null;
    authError = null;
    if (paired) connect();
    if (!first) changed.push('koneksi server');
  }

  // Cameras: one with the same source, rate and size keeps running (no ffmpeg restart).
  const want = paired
    ? Object.entries(cfg.cameras ?? {})
        .filter(([, url]) => url)
        .map(([role, url]) => ({
          role,
          url,
          fps: (role === 'timbangan' && cfg.scale?.mode !== 'rs232') || (role === 'air' && readAirLcdOnEdge) ? Math.max(FPS, LCD_FPS) : FPS,
          width: clampWidth(cfg.width ?? 960),
        }))
    : [];
  const keep = [];
  for (const w of want) {
    const c = cameras.find((x) => x.role === w.role && x.url === w.url && x.fps === w.fps && x.width === w.width);
    if (c) {
      if (c instanceof XrfScreen) c.xrf = cfg.xrf; // Wi-Fi address may have changed; used from the next session
      keep.push(c);
    } else {
      const opts = { fps: w.fps, width: w.width, log, onFrame: (b) => onFrame(w.role, b),
        onH264: (au, key, codec) => onH264(w.role, au, key, codec),
        onH264Gagal: (alasan, codec = 'h264') => {
          // this codec cannot do it after all on this board: off until the service starts again; the other
          // codec (and JPEG/WebP) keeps working, the server re-picks from the new capability report
          if (codec === 'h265') (encoderH265 = null), (h265Alasan = alasan);
          else (encoder = null), (h264Alasan = alasan);
          for (const [role, v] of Object.entries(videoDiminta)) if (v.codec === codec) hentikanVideo(role);
          laporKemampuan();
        },
        onWebp: (g) => onWebp(w.role, g),
        onWebpGagal: (alasan) => matikanWebp(alasan),
      };
      keep.push(w.url === SCREEN_URL ? new XrfScreen(w.role, w.url, { ...opts, xrf: cfg.xrf }) : new Camera(w.role, w.url, opts));
      if (!first) changed.push(`kamera ${w.role}`);
    }
  }
  for (const c of cameras)
    if (!keep.includes(c)) {
      c.stop();
      delete latest[c.role];
      if (!want.some((w) => w.role === c.role)) changed.push(`kamera ${c.role} dilepas`);
    }
  cameras = keep;
  for (const c of cameras) {
    c.setH264?.(videoDiminta[c.role] ?? null);
    c.setWebp?.(webpDiminta[c.role] ?? null);
  }
  if (!first) laporKemampuan();
  applyCameras();

  // XRF: a pull already under way finishes first, so a reading is not sent twice.
  if (first || paired !== wasPaired || !same('xrf', old.xrf, cfg.xrf)) {
    const prev = xrf;
    const nx = newXrf();
    xrf = nx;
    prev.stop().then(() => paired && xrf === nx && nx.start());
    if (!first) changed.push('alat XRF');
  } else xrf.cfg = cfg; // same device, maybe a new token
  if (first || paired !== wasPaired || !same('scale', old.scale, cfg.scale)) {
    scale.stop();
    scale = newScale();
    if (paired) scale.start();
    if (!first) changed.push('timbangan');
  }
  if (first || paired !== wasPaired || !same('airScale', old.airScale, cfg.airScale)) {
    airScale.stop();
    airScale = newAirScale();
    if (paired) airScale.start();
    if (!first) changed.push('timbangan air');
  }
  if (old.scaleDecimals !== cfg.scaleDecimals) {
    const roi = lcd.manualRoi;
    lcd.stop();
    lcd = newLcd();
    lcd.setRoi(roi);
  }

  if (paired) {
    log.info(`Raja Emas Edge ${VERSION} · kamera: ${cameras.map((c) => c.role).join(', ') || '(tidak ada)'} · ffmpeg: ${ffmpegPath}`);
    log.info(`Alat XRF: ${xrf.xrf.mode} · timbangan: ${scale.cfg.mode === 'rs232' ? `RS232 ${scale.cfg.port} ${scale.cfg.baud} bps` : readLcdOnEdge ? `layar dibaca di edge (${LCD_FPS} fps)` : 'kamera (server)'}`);
    if (readAirLcdOnEdge) log.info(`Timbangan air: layar dibaca dari kamera di edge (${LCD_FPS} fps)`);
  }
  reportStatus();
  return changed;
}
let applied = false;

/** Saved settings take effect at once; if applying them fails, the service restarts as before. */
function reloadConfig() {
  try {
    const changed = applyConfig();
    log.info(`Pengaturan diterapkan tanpa menjalankan ulang${changed.length ? ` — ${changed.join(', ')}` : ' (tidak ada yang berubah)'}`);
  } catch (e) {
    log.warn(`Pengaturan tidak bisa diterapkan langsung (${e.message}) — menjalankan ulang`);
    restartSoon();
  }
}

/** Status + settings (never the token) for the website panel /edge, every 5 s while connected. */
function reportStatus() {
  if (ws?.readyState !== WebSocket.OPEN) return;
  const st = settingsJson();
  ws.send(
    JSON.stringify({
      type: 'edge_status',
      status: {
        ...statusJson(),
        config: { cameras: st.cameras, fps: st.fps, width: st.width, xrf: { mode: st.xrf.mode, host: st.xrf.host }, scale: st.scale, airScale: st.airScale },
        videoDevices: st.videoDevices,
        videoNames: st.videoNames,
        serialPorts: st.serialPorts,
        platform: `${os.platform()} ${os.arch()}`,
        uptimeSec: Math.round(process.uptime()),
      },
    }),
  );
}
setInterval(reportStatus, 5000);

// Board resources (CPU, load, RAM, temperature) every 60 s, whatever the streams do: the server logs them per edge and
// exposes them on /metrics. The first reading only sets the CPU baseline (cpu_persen null until the second).
let statSebelum = bacaSumberDaya(null).stat;
setInterval(() => {
  const r = bacaSumberDaya(statSebelum);
  statSebelum = r.stat ?? statSebelum;
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'edge_sumber_daya', edgeId: os.hostname(), version: VERSION, sumber_daya: r.sumber_daya }));
}, INTERVAL_SUMBER_DAYA).unref?.();

// ---------- USB webcams ----------
// A webcam is addressed by its USB port (/dev/v4l/by-path/…-video-index0), not by /dev/videoN: the
// number changes when a webcam drops off the USB bus and comes back (weak power, a hub, bandwidth),
// and the old number may then be another device — e.g. the SoC's video decoder, which only root may
// open ("Permission denied"). The by-path link stays on the same port, and "-video-index0" is the
// picture node (index 1 is the webcam's metadata node, which ffmpeg cannot open).
function listVideoDevices() {
  const videoDevices = [];
  const videoNames = {}; // path → label shown in the settings
  const nameOf = (node) => {
    try {
      return fs.readFileSync(`/sys/class/video4linux/${path.basename(node)}/name`, 'utf8').trim().slice(0, 50);
    } catch {
      return '';
    }
  };
  const covered = new Set();
  try {
    const dir = '/dev/v4l/by-path';
    for (const l of fs.readdirSync(dir).filter((d) => /-video-index0$/.test(d)).sort()) {
      const link = `${dir}/${l}`;
      let node = '';
      try {
        node = fs.realpathSync(link);
      } catch {
        continue;
      }
      covered.add(node);
      const port = /usb-[^-]*?:([\d.]+):\d+\.\d+-video/.exec(l)?.[1];
      videoDevices.push(link);
      videoNames[link] = `${nameOf(node) || 'Webcam'}${port ? ` · port USB ${port}` : ''} (${path.basename(node)})`;
    }
  } catch {}
  // other picture nodes (CSI camera, systems without /dev/v4l)
  try {
    for (const d of fs.readdirSync('/dev').filter((x) => /^video\d+$/.test(x)).sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)))) {
      const node = `/dev/${d}`;
      if (covered.has(node)) continue;
      let idx = '0';
      try {
        idx = fs.readFileSync(`/sys/class/video4linux/${d}/index`, 'utf8').trim();
      } catch {}
      if (idx !== '0') continue;
      videoDevices.push(node);
      const n = nameOf(node);
      if (n) videoNames[node] = `${n} (${d})`;
    }
  } catch {}
  return { videoDevices, videoNames };
}

/** Saved cameras still on /dev/videoN: switched to their port path (while the number is still right). */
function pinCamerasToPorts(c) {
  const byNode = new Map();
  try {
    for (const l of fs.readdirSync('/dev/v4l/by-path').filter((d) => /-video-index0$/.test(d)))
      byNode.set(fs.realpathSync(`/dev/v4l/by-path/${l}`), `/dev/v4l/by-path/${l}`);
  } catch {
    return false;
  }
  let changed = false;
  for (const [role, url] of Object.entries(c.cameras ?? {})) {
    const m = /^v4l2:(\/dev\/video\d+)$/.exec(url ?? '');
    if (m && byNode.has(m[1])) {
      c.cameras[role] = `v4l2:${byNode.get(m[1])}`;
      changed = true;
    }
  }
  return changed;
}

// ---------- status (no secrets) ----------
function statusJson() {
  return {
    server: cfg.serverUrl ?? null,
    paired,
    connected,
    account: cfg.account ?? null,
    assign,
    authError,
    active,
    testing: testing(),
    testLeftSec: testing() ? Math.round((testUntil - Date.now()) / 1000) : 0,
    cameras: cameras.map((c) => ({
      role: c.role,
      status: c.status,
      lastSentSecAgo: lastSent[c.role] ? Math.round((Date.now() - lastSent[c.role]) / 1000) : null,
    })),
    xrf: { mode: xrf.xrf.mode, ...xrf.status },
    scale: scale.status,
    lcd: readLcdOnEdge
      ? {
          roi: !!lcd.roi,
          roiSource: lcd.roiSource, // 'console' | 'otomatis' | null (still searching)
          decimals: lcd.dec,
          value: lcd.last?.value ?? null,
          text: lcd.last?.text ?? null,
          stable: !!lcd.last?.stable,
          note: lcd.last?.value == null ? (lcd.last?.note ?? null) : null,
          ms: lcd.ms || null,
          secAgo: lcd.last ? Math.round((Date.now() - lcd.last.at) / 1000) : null,
        }
      : null,
    airScale: airScale.status,
    airLcd: readAirLcdOnEdge
      ? {
          roi: !!airLcd.roi,
          roiSource: airLcd.roiSource,
          value: airLcd.last?.value ?? null,
          stable: !!airLcd.last?.stable,
          note: airLcd.last?.value == null ? (airLcd.last?.note ?? null) : null,
          ms: airLcd.ms || null,
          secAgo: airLcd.last ? Math.round((Date.now() - airLcd.last.at) / 1000) : null,
        }
      : null,
    host: os.hostname(),
    version: VERSION,
    h264: {
      encoder: encoder?.name ?? null,
      alasan: encoder ? null : h264Alasan,
      stream: Object.entries(videoStat).filter(([, v]) => v.codec !== 'h265').map(([cam, v]) => ({ cam, kbps: Math.round((v.bytes * 8) / Math.max(1, Date.now() - v.since)), fps: Math.round((v.au * 10_000) / Math.max(1, Date.now() - v.since)) / 10 })),
    },
    h265: {
      encoder: encoderH265?.name ?? null,
      alasan: encoderH265 ? null : h265Alasan,
      stream: Object.entries(videoStat).filter(([, v]) => v.codec === 'h265').map(([cam, v]) => ({ cam, kbps: Math.round((v.bytes * 8) / Math.max(1, Date.now() - v.since)), fps: Math.round((v.au * 10_000) / Math.max(1, Date.now() - v.since)) / 10 })),
    },
    webp: {
      alasan: webpAlasan,
      cpu: Object.keys(webpDiminta).length ? penjagaCpu.persen : null,
      stream: Object.entries(webpStat).map(([cam, v]) => ({ cam, kbps: Math.round((v.bytes * 8) / Math.max(1, Date.now() - v.since)), fps: Math.round((v.n * 10_000) / Math.max(1, Date.now() - v.since)) / 10 })),
    },
    ota: otaSupported(), // can be updated by the server (package install, 1.7.8+)
  };
}

/** Settings for the app window (local only). The token is never sent back, only whether one is set. */
function settingsJson() {
  const c = readConfig();
  const { videoDevices, videoNames } = listVideoDevices();
  return {
    serverUrl: c.serverUrl ?? 'https://monitor-cs.rajaemas.cloud',
    hasToken: !!c.agentToken,
    account: c.account ?? null,
    tokenHint: c.agentToken ? `…${String(c.agentToken).slice(-4)}` : '',
    cameras: { baki: '', timbangan: '', xrf: '', air: '', ...(c.cameras ?? {}) },
    fps: c.fps ?? 1,
    width: c.width ?? 960,
    xrf: { mode: 'off', host: '', path: DEFAULT_XRF_PATH, ...(c.xrf ?? {}) },
    scale: { ...DEFAULT_SCALE, ...(c.scale ?? {}) },
    airScale: { ...DEFAULT_AIR_SCALE, ...(c.airScale ?? {}) },
    serialPorts: listSerialPorts(),
    videoDevices,
    videoNames,
    configPath,
  };
}

// ---------- the app window + status page ----------
const GUI = fs.readFileSync(new URL('./gui.html', import.meta.url), 'utf8');
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const statusPort = Number(process.env.RAJAEMAS_EDGE_PORT) || (readConfig().statusPort ?? 8090);

/** Settings, previews and restarts only from this machine's own app window (not from the LAN or other sites). */
function localOnly(req) {
  if (!LOOPBACK.has(req.socket.remoteAddress)) return false;
  const host = String(req.headers.host ?? '').split(':')[0];
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}
const guiRequest = (req) => localOnly(req) && req.headers['x-edge-app'] === '1';

function readBody(req) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', (d) => {
      b += d;
      if (b.length > 100_000) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(b ? JSON.parse(b) : {});
      } catch {
        reject(new Error('Data tidak valid'));
      }
    });
    req.on('error', reject);
  });
}

const json = (res, code, body) => res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));

function restartSoon() {
  // Under systemd (Restart=always, RestartSec=1) the service comes back in a few seconds.
  log.info('Menjalankan ulang layanan');
  setTimeout(() => {
    cameras.forEach((c) => c.stop());
    xrf.stop();
    scale.stop();
    airScale.stop();
    process.exit(0);
  }, 400);
}

if (statusPort) {
  http
    .createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      try {
        if (req.method === 'GET' && url.pathname === '/') {
          return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(GUI);
        }
        if (req.method === 'GET' && url.pathname === '/status') return json(res, 200, statusJson());
        if (req.method === 'GET' && url.pathname === '/api/state') {
          const local = localOnly(req);
          return json(res, 200, { ...statusJson(), local, settings: local ? settingsJson() : null });
        }
        if (req.method === 'GET' && url.pathname.startsWith('/api/preview/')) {
          if (!localOnly(req)) return json(res, 403, { error: 'Pratinjau hanya di aplikasi pada perangkat ini' });
          const role = url.pathname.slice('/api/preview/'.length).replace(/\.jpg$/, '');
          previewUntil = Date.now() + 15_000; // keep the cameras on while the app window is open
          if (!(active || testing())) applyCameras();
          const f = latest[role];
          if (!f || Date.now() - f.at > 10_000) return res.writeHead(204, { 'cache-control': 'no-store' }).end();
          return res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store' }).end(f.buf);
        }
        if (req.method === 'POST' && (url.pathname === '/test/start' || url.pathname === '/test/stop')) {
          if (!paired) return json(res, 409, { error: 'Belum dipasangkan ke counter' });
          if (url.pathname === '/test/start') {
            if (!active) startTest();
          } else stopTest();
          return res.writeHead(204).end();
        }
        if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
          if (!guiRequest(req)) return json(res, 403, { error: 'Hanya dari aplikasi Raja Emas Edge di perangkat ini' });
          const body = await readBody(req);
          if (url.pathname === '/api/setup-link') {
            const c = configFromLink(body.link, readConfig());
            writeConfig(c);
            json(res, 200, { ok: true, applied: true });
            return setImmediate(reloadConfig);
          }
          if (url.pathname === '/api/config') {
            const c = configFromForm(body, readConfig());
            writeConfig(c);
            json(res, 200, { ok: true, applied: true });
            return setImmediate(reloadConfig);
          }
          if (url.pathname === '/api/login-account') {
            const c = await loginAccount(body, readConfig());
            writeConfig(c);
            json(res, 200, { ok: true, applied: true, account: c.account });
            return setImmediate(reloadConfig);
          }
          if (url.pathname === '/api/logout-account') {
            const old = readConfig();
            if (old.agentToken && old.serverUrl)
              await fetch(old.serverUrl + '/api/edge/logout', { method: 'POST', headers: { 'x-agent-token': old.agentToken }, signal: AbortSignal.timeout(8000) }).catch(() => {});
            writeConfig({ ...old, agentToken: '', account: null });
            json(res, 200, { ok: true, applied: true });
            return setImmediate(reloadConfig);
          }
          if (url.pathname === '/api/restart') {
            json(res, 200, { ok: true });
            return restartSoon();
          }
        }
        json(res, 404, { error: 'Tidak ditemukan' });
      } catch (e) {
        json(res, 400, { error: String(e.message || e) });
      }
    })
    .on('error', (e) => log.warn(`Aplikasi/halaman status tidak bisa dibuka di port ${statusPort}: ${e.message}`))
    .listen(statusPort, () => log.info(`Aplikasi: http://localhost:${statusPort} · status di jaringan: http://${os.hostname()}:${statusPort}`));
}

applyConfig();

for (const sig of ['SIGINT', 'SIGTERM'])
  process.on(sig, () => {
    cameras.forEach((c) => c.stop());
    xrf.stop();
    scale.stop();
    airScale.stop();
    process.exit(0);
  });
