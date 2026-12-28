// Live screen of the TrueX XRF analyzer as a camera ("adb:layar"): what the CS sees on the analyzer —
// its sample camera, the moving numbers — on the console, the customer tablet and /edge.
//
// The analyzer runs Android 5 without `screenrecord`, so the edge pushes the scrcpy server
// (Apache-2.0, https://github.com/Genymobile/scrcpy, bundled in the .deb under vendor/) to it over
// ADB, starts it in raw H.264 mode behind an `adb forward`, and decodes the stream with ffmpeg into
// the same JPEG frames as any other camera. control=false: nothing on the analyzer can be touched
// from here. The analyzer's hardware encoder sends nothing while the screen is still (not even a
// first picture), so a still screen comes from `screencap` (at the start of a session and every
// few seconds while the stream is quiet) and the last picture is repeated.
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import jpeg from 'jpeg-js';
import { ffmpegPath } from './camera.js';
import { findDevice } from './xrf.js';

const run = promisify(execFile);
const ADB = () => process.env.ADB || 'adb';
const HERE = path.dirname(fileURLToPath(import.meta.url));
/** A still screen is captured again after this long without a picture from the stream. */
const SNAP_QUIET_MS = 5000;

/**
 * `screencap` raw output → JPEG: 12-byte header (width, height, pixel format; little endian) and
 * RGBA pixels (format 1). Android 8+ adds a 4-byte color space after the format: taken from the size.
 */
export function screencapToJpeg(raw, quality = 80) {
  if (raw.length < 12) throw new Error('screencap kosong');
  const w = raw.readUInt32LE(0), h = raw.readUInt32LE(4), fmt = raw.readUInt32LE(8);
  if (!w || !h || w > 4096 || h > 4096) throw new Error('ukuran screencap tidak dikenal');
  if (fmt !== 1 && fmt !== 2) throw new Error(`format screencap ${fmt} belum didukung`);
  const header = raw.length - w * h * 4;
  if (header !== 12 && header !== 16) throw new Error('ukuran screencap tidak cocok');
  const data = Buffer.from(raw.subarray(header, header + w * h * 4));
  if (fmt === 2) for (let i = 3; i < data.length; i += 4) data[i] = 255; // RGBX
  return jpeg.encode({ data, width: w, height: h }, quality).data;
}

/** The scrcpy server this edge ships with; its version must be passed to it exactly. */
export const SCRCPY_VERSION = process.env.SCRCPY_VERSION || '5.2';
export function scrcpyServerPath() {
  const cands = [process.env.SCRCPY_SERVER, path.join(HERE, '..', 'vendor', 'scrcpy-server')].filter(Boolean);
  return cands.find((f) => fs.existsSync(f)) ?? null;
}
const REMOTE_JAR = '/data/local/tmp/rajaemas-scrcpy.jar';
export const SCREEN_URL = 'adb:layar';

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/**
 * Arguments of the scrcpy server: video only (H.264), no control, picture at most [maxSize] px.
 * Each packet comes with scrcpy's 12-byte header (send_frame_meta) and nothing else is sent first.
 */
export function serverArgs({ scid, maxSize, fps }) {
  return [
    'CLASSPATH=' + REMOTE_JAR, 'app_process', '/', 'com.genymobile.scrcpy.Server', SCRCPY_VERSION,
    `scid=${scid}`, 'log_level=warn', 'audio=false', 'control=false', 'tunnel_forward=true',
    'send_device_meta=false', 'send_dummy_byte=false', 'send_stream_meta=false', 'send_frame_meta=true',
    `max_size=${maxSize}`, 'video_bit_rate=2000000', `max_fps=${Math.max(5, Math.min(30, Math.ceil(fps * 2)))}`,
    'stay_awake=false', 'power_off_on_close=false',
  ];
}

/** H.264 access unit delimiter: ends the picture before it, so the decoder shows it now, not when the next one comes. */
const AUD = Buffer.from([0, 0, 0, 1, 9, 0xf0]);

/**
 * Splits scrcpy's framed stream (8-byte pts + flags, 4-byte size, payload) into H.264 for ffmpeg,
 * with an access unit delimiter after every picture: a still screen sends a single picture, which
 * the decoder would otherwise hold until the next one.
 */
export class PacketSplitter {
  constructor(write) {
    this.write = write;
    this.buf = Buffer.alloc(0);
    this.packets = 0;
  }
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (this.buf.length >= 12) {
      const size = this.buf.readUInt32BE(8);
      if (size > 16 * 1024 * 1024) throw new Error('aliran layar alat tidak dikenal');
      if (this.buf.length < 12 + size) return;
      const config = (this.buf[0] & 0x80) !== 0; // SPS/PPS
      this.write(this.buf.subarray(12, 12 + size));
      if (!config) {
        this.write(AUD);
        this.onPicture?.();
      }
      this.packets++;
      this.buf = this.buf.subarray(12 + size);
    }
  }
}

/** Opens the forwarded port. Until the server listens, adb accepts and closes at once: try again. */
async function connectStream(port, deadline) {
  for (;;) {
    const sock = await new Promise((resolve) => {
      const s = net.connect(port, '127.0.0.1');
      let done = false;
      const end = (v) => {
        if (done) return;
        done = true;
        resolve(v);
      };
      s.once('data', (d) => {
        s.pause();
        s.unshift(d);
        end(s);
      });
      s.once('error', () => end(null));
      s.once('close', () => end(null));
      setTimeout(() => {
        // connected but quiet: the server is up, the encoder just has not sent yet
        if (!s.destroyed && s.readyState === 'open') end(s);
        else end(null);
      }, 3000);
    });
    if (sock) return sock;
    if (Date.now() > deadline) throw new Error('server layar alat tidak menjawab');
    await new Promise((r) => setTimeout(r, 300));
  }
}

/** Same face as Camera (role, url, fps, width, status, start/stop, onFrame), fed from the analyzer's screen. */
export class XrfScreen {
  constructor(role, url, { fps = 1, width = 960, xrf, onFrame, log = console }) {
    Object.assign(this, { role, url, fps, width, xrf: xrf ?? { mode: 'usb' }, onFrame, log });
    this.running = false;
    this.procs = [];
    this.buf = Buffer.alloc(0);
    this.lastFrameAt = 0;
    this.lastSentAt = 0;
    this.lastJpeg = null;
    this.lastError = '';
    this.gen = 0;
  }

  get status() {
    if (!this.running) return 'Standby';
    if (Date.now() - this.lastFrameAt < 5000) return 'Live';
    return this.lastError ? `Putus: ${this.lastError}` : 'Menyambung…';
  }

  start() {
    if (this.running) return;
    this.running = true;
    const gen = ++this.gen;
    // the encoder is quiet while the screen does not change: repeat the last picture so the
    // console and the tablet keep a live card (and the "Live" status holds)
    this.repeat = setInterval(() => {
      if (this.lastJpeg && Date.now() - this.lastSentAt >= 1000) this.emit(this.lastJpeg);
    }, 500);
    this.loop(gen);
  }

  stop() {
    this.running = false;
    this.gen++;
    clearInterval(this.repeat);
    this.kill();
  }

  kill() {
    clearInterval(this.snapTimer);
    this.sock?.destroy();
    this.sock = null;
    for (const p of this.procs) p.kill('SIGKILL');
    this.procs = [];
    this.lastJpeg = null; // never repeat a picture from a session that has ended
    const { serial, port } = this.session ?? {};
    this.session = null;
    if (serial && port) run(ADB(), ['-s', serial, 'forward', '--remove', `tcp:${port}`]).catch(() => {});
  }

  async loop(gen) {
    while (this.running && gen === this.gen) {
      const started = Date.now();
      try {
        await this.once(gen);
      } catch (e) {
        this.lastError = String(e?.message || e).split('\n')[0].slice(0, 160);
        this.log.warn(`[cam ${this.role}] layar XRF: ${this.lastError}`);
      }
      this.kill();
      if (!this.running || gen !== this.gen) return;
      // a session that ran a while restarts at once; one that failed right away waits
      await new Promise((r) => setTimeout(r, Date.now() - started > 30_000 ? 1000 : 5000));
    }
  }

  /** One session: push + start the server, forward a local port, decode until something ends. */
  async once(gen) {
    const jar = scrcpyServerPath();
    if (!jar) throw new Error('scrcpy-server tidak ada di paket edge (vendor/scrcpy-server) — pasang ulang edge 1.7.9+');
    const serial = await findDevice(this.xrf);
    if (gen !== this.gen) return;
    // still screen: the encoder sends nothing, so take a picture now and again while it stays quiet
    let lastStream = 0;
    const snap = async () => {
      if (gen !== this.gen || Date.now() - Math.max(lastStream, this.lastSnapAt ?? 0) < SNAP_QUIET_MS - 100) return;
      this.lastSnapAt = Date.now();
      try {
        const { stdout } = await run(ADB(), ['-s', serial, 'exec-out', 'screencap'], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 15_000 });
        if (gen !== this.gen || Date.now() - lastStream < 1000) return; // the stream was quicker
        const frame = Buffer.from(screencapToJpeg(stdout));
        this.lastJpeg = frame;
        this.lastError = '';
        this.emit(frame);
      } catch (e) {
        this.log.warn(`[cam ${this.role}] layar XRF: screencap gagal: ${String(e?.message || e).slice(0, 120)}`);
      }
    };
    this.lastSnapAt = 0;
    snap();
    this.snapTimer = setInterval(snap, 1000);

    // the server deletes its own jar when it starts: push it every session
    await run(ADB(), ['-s', serial, 'push', jar, REMOTE_JAR], { timeout: 30_000 });
    const scid = crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff;
    const scidHex = scid.toString(16).padStart(8, '0');
    const port = await freePort();
    await run(ADB(), ['-s', serial, 'forward', `tcp:${port}`, `localabstract:scrcpy_${scidHex}`], { timeout: 15_000 });
    this.session = { serial, port };
    if (gen !== this.gen) return;

    const maxSize = Math.max(320, Math.min(1280, this.width));
    const srv = spawn(ADB(), ['-s', serial, 'shell', ...serverArgs({ scid: scidHex, maxSize, fps: this.fps })], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.procs.push(srv);
    let srvText = '';
    const keep = (d) => {
      srvText = (srvText + d.toString()).slice(-2000);
    };
    srv.stdout.on('data', keep);
    srv.stderr.on('data', keep);
    const srvExit = new Promise((r) => srv.on('exit', r));

    const ff = spawn(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error',
      // one decoder thread: frame threading holds pictures back
      '-fflags', 'nobuffer', '-flags', 'low_delay', '-threads', '1', '-probesize', '32', '-analyzeduration', '0',
      '-f', 'h264', '-i', 'pipe:0',
      '-an', '-fps_mode', 'passthrough', '-pix_fmt', 'yuvj420p',
      '-q:v', '5', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1',
    ], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.procs.push(ff);
    ff.stdin.on('error', () => {});
    this.buf = Buffer.alloc(0);
    ff.stdout.on('data', (chunk) => this.onData(chunk));
    let ffErr = '';
    ff.stderr.on('data', (d) => {
      ffErr = (ffErr + d.toString()).slice(-1000);
    });
    const ffExit = new Promise((r) => ff.on('exit', r));

    const sock = await connectStream(port, Date.now() + 15_000);
    if (gen !== this.gen) return sock.destroy();
    this.sock = sock;
    const split = new PacketSplitter((b) => ff.stdin.write(b));
    split.onPicture = () => (lastStream = Date.now());
    const sockEnd = new Promise((r) => {
      sock.on('data', (d) => {
        try {
          split.push(d);
        } catch (e) {
          sock.destroy();
          r(String(e.message));
        }
      });
      sock.on('close', () => r('sambungan ditutup'));
      sock.on('error', (e) => r(String(e.message)));
    });
    sock.resume();


    const ended = await Promise.race([
      srvExit.then(() => 'server'),
      ffExit.then(() => 'ffmpeg'),
      sockEnd.then((why) => `stream: ${why}`),
    ]);
    if (!this.running || gen !== this.gen) return;
    const why = (ended === 'server' ? srvText : ended === 'ffmpeg' ? ffErr : '').trim().split('\n').at(-1) ?? '';
    throw new Error(`${ended === 'server' ? 'server layar alat' : ended === 'ffmpeg' ? 'ffmpeg' : ended} berhenti${why ? `: ${why.slice(0, 140)}` : ''}`);
  }

  onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const s = this.buf.indexOf(SOI);
      if (s < 0) { this.buf = Buffer.alloc(0); return; }
      const e = this.buf.indexOf(EOI, s + 2);
      if (e < 0) { if (s > 0) this.buf = this.buf.subarray(s); return; }
      const frame = Buffer.from(this.buf.subarray(s, e + 2));
      this.buf = this.buf.subarray(e + 2);
      this.lastJpeg = frame;
      this.lastError = '';
      // at most [fps] pictures a second leave the edge; the newest one wins
      if (Date.now() - this.lastSentAt >= 1000 / this.fps) this.emit(frame);
    }
  }

  emit(frame) {
    this.lastSentAt = Date.now();
    this.lastFrameAt = Date.now();
    this.onFrame(frame);
  }
}
