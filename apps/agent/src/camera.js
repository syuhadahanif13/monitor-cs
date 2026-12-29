import { execFileSync, spawn } from 'node:child_process';
import { GST, PemotongAu, argumenGst, keluaranFfmpeg } from './h264.js';
import { PemotongWebp, keluaranWebp } from './webp.js';

/**
 * ffmpeg: FFMPEG env, else the system ffmpeg (Linux / Orange Pi: apt install ffmpeg — can use
 * the board's hardware decoders), else the bundled ffmpeg-static (laptops).
 */
export const ffmpegPath = await (async () => {
  if (process.env.FFMPEG) return process.env.FFMPEG;
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return 'ffmpeg';
  } catch {
    // laptops: bundled ffmpeg-static; not installed (e.g. the .deb, which depends on the system
    // ffmpeg) → keep "ffmpeg" so only the cameras fail, never the whole edge (scale / XRF keep running)
    try {
      return (await import('ffmpeg-static')).default ?? 'ffmpeg';
    } catch {
      return 'ffmpeg';
    }
  }
})();

/** rtsp://akun:sandi@host → rtsp://akun:•••@host — ffmpeg errors quote the URL; never show or log the camera password. */
export const maskSecret = (t) => String(t).replace(/(rtsp:\/\/[^:/@\s]+):[^@\s]*@/gi, '$1:•••@');

/** USB webcam formats tried in turn (see spawn / exit). */
const V4L2_STEPS = [
  ['-input_format', 'mjpeg', '-video_size', '1280x720'],
  ['-input_format', 'mjpeg', '-video_size', '640x480'],
  ['-input_format', 'mjpeg', '-video_size', '320x240'],
  [],
];
const V4L2_LABEL = ['MJPEG 1280x720', 'MJPEG 640x480', 'MJPEG 320x240', 'bawaan webcam'];
/** Last step that still uses MJPEG: a USB bandwidth error never goes below it to the uncompressed default. */
const V4L2_LAST_MJPEG = 2;

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

/**
 * Pulls JPEG frames from a camera and calls onFrame(buffer). Restarts ffmpeg if it dies.
 * Sources: rtsp://… (Tapo), v4l2:/dev/video0 (USB webcam on Linux / Orange Pi),
 * avf:0 (macOS webcam), lavfi:… (simulation).
 */
export class Camera {
  constructor(role, url, { fps = 1, width = 960, onFrame, onH264, onH264Gagal, onWebp, onWebpGagal, log = console }) {
    Object.assign(this, { role, url, fps, width, onFrame, onH264, onH264Gagal, onWebp, onWebpGagal, log });
    /** Video asked for by the server: { codec, encoder, width, fps, bitrate, gop }, or null (JPEG only). */
    this.h264 = null;
    this.h264Gagal = 0;
    /** WebP asked for by the server: { fps, quality }, or null. Not next to H.264. */
    this.webp = null;
    this.webpGagal = 0;
    this.gst = null;
    this.proc = null;
    this.running = false;
    this.buf = Buffer.alloc(0);
    this.lastFrameAt = 0;
    this.lastError = '';
  }

  get status() {
    if (!this.running) return 'Standby';
    if (Date.now() - this.lastFrameAt < 5000) return 'Live';
    return this.lastError ? `Putus: ${this.lastError}` : 'Menyambung…';
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.spawn();
  }

  stop() {
    this.running = false;
    this.matikan();
  }

  matikan() {
    this.proc?.kill('SIGKILL');
    this.gst?.kill('SIGKILL');
    this.proc = this.gst = null;
  }

  /**
   * H.265/H.264 next to the JPEG pictures on (parameters from the server) or off. The camera can be opened only
   * once, so ffmpeg starts again with or without the second output: the picture pauses for about a second.
   */
  setH264(p) {
    if (JSON.stringify(p) === JSON.stringify(this.h264)) return;
    this.h264 = p;
    this.h264Gagal = 0;
    this.ulang();
  }
  /** The same for WebP pictures. */
  setWebp(p) {
    if (JSON.stringify(p) === JSON.stringify(this.webp)) return;
    this.webp = p;
    this.webpGagal = 0;
    if (!this.h264) this.ulang();
  }

  /** ffmpeg again, with other outputs. */
  ulang() {
    if (!this.running) return;
    const lama = this.proc;
    this.matikan();
    // a webcam is free again only when the old process has really ended
    const mulai = () => this.running && !this.proc && this.spawn();
    if (lama && lama.exitCode == null) lama.once('exit', () => setTimeout(mulai, 50));
    else mulai();
  }

  spawn() {
    const u = this.url;
    const h = this.h264;
    const w = h ? null : this.webp;
    const input = u.startsWith('lavfi:')
      ? ['-re', '-f', 'lavfi', '-i', u.slice(6)]
      : u.startsWith('v4l2:')
        ? // MJPEG keeps USB bandwidth and CPU low: 1280x720, then 640x480 (several webcams on one USB 2.0
          // bus run out of bandwidth), and only a webcam without MJPEG gets its own default format
          // -framerate: a UVC webcam reserves USB bandwidth for its frame rate (30 fps by default) although
          // the edge usually needs 1–4 pictures a second; asking for 5 (or the rate that is set, up to 20) lets several webcams share one USB 2.0 bus
          ['-f', 'v4l2', '-framerate', String(Math.max(5, Math.ceil(this.fps), Math.ceil(this.h264?.fps ?? 0))), ...V4L2_STEPS[Math.min(this.v4l2Step ?? 0, V4L2_STEPS.length - 1)], '-i', u.slice(5)]
        : u.startsWith('avf:')
          ? ['-f', 'avfoundation', '-framerate', '30', '-i', u.slice(4)]
          : ['-rtsp_transport', 'tcp', '-timeout', '5000000', '-i', u];
    const args = [
      '-hide_banner', '-loglevel', 'error',
      ...input,
      ...(h || w ? ['-map', '0:v:0'] : []),
      '-an',
      '-vf', `fps=${this.fps},scale=${this.width}:-2`,
      '-q:v', '6',
      '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1',
      ...(h ? keluaranFfmpeg(h.encoder, h) : w ? keluaranWebp(w, this.fps, this.width) : []),
    ];
    let gstErr = '';
    let gst = null;
    if (h?.encoder.gst) {
      gst = spawn(GST, argumenGst(h.encoder, h), { stdio: ['pipe', 'ignore', 'pipe', 'pipe'] });
      gst.stderr.on('data', (d) => (gstErr = (gstErr + d).slice(-1000)));
      gst.on('error', (e) => (gstErr = e.message));
      gst.stdin.on('error', () => {});
      this.gst = gst;
    }
    // GStreamer reads ffmpeg's raw pictures from the pipe directly: they never pass through this process
    const p = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe', ...(gst?.pid ? [gst.stdin] : h || w ? ['pipe'] : [])] });
    if (gst?.pid) gst.stdin.destroy();
    this.proc = p;
    let auMasuk = false;
    if (h) {
      const potong = new PemotongAu((au, key) => {
        auMasuk = true;
        this.h264Gagal = 0;
        this.onH264?.(au, key, h.codec ?? 'h264');
      }, h.codec ?? 'h264');
      const keluar = gst ? gst.stdio[3] : p.stdio[3];
      keluar.on('data', (d) => this.proc === p && potong.push(d));
      keluar.on('error', () => {});
    }
    let webpMasuk = false;
    if (w) {
      const potong = new PemotongWebp((g) => {
        webpMasuk = true;
        this.webpGagal = 0;
        this.onWebp?.(g);
      });
      p.stdio[3].on('data', (d) => this.proc === p && potong.push(d));
      p.stdio[3].on('error', () => {});
    }
    p.on('error', (e) => (this.lastError = e.message));
    this.startedAt = Date.now();
    this.buf = Buffer.alloc(0);
    p.stdout.on('data', (chunk) => this.onData(chunk));
    let errText = '';
    p.stderr.on('data', (d) => {
      const text = maskSecret(d.toString().trim());
      errText = (errText + '\n' + text).slice(-2000);
      this.lastError = text.split('\n').at(-1).slice(0, 120);
      if (u.startsWith('v4l2:')) {
        const dev = u.slice(5);
        // UVC webcams make a second /dev/videoN for metadata; it cannot be opened as a camera
        if (/Inappropriate ioctl for device/i.test(text)) this.lastError = `${dev} bukan node gambar (node metadata webcam) — pilih webcam lain di pengaturan kamera`;
        // the number now belongs to another device (webcam re-plugged / dropped off USB) — e.g. the SoC decoder
        else if (/Permission denied/i.test(text)) this.lastError = `tidak boleh membuka ${dev} — nomor webcam berubah setelah terputus? Pilih ulang webcam (per port USB) di pengaturan`;
        else if (/No such file|No such device/i.test(text)) this.lastError = `webcam ${dev} tidak ada — terputus dari USB? Cek kabel/hub (pakai hub USB berdaya)`;
        else if (/No space left on device/i.test(text)) this.lastError = 'bandwidth USB penuh (terlalu banyak webcam di satu port) — resolusi diturunkan; pakai port USB lain bila tetap gagal';
      }
      this.log.warn(`[cam ${this.role}] ${text}`);
    });
    p.on('exit', (code) => {
      gst?.kill('SIGKILL');
      if (this.proc !== p) return; // stopped or replaced on purpose
      this.proc = this.gst = null;
      // No picture at all from this try, and not a missing / wrong / forbidden device: step down the format
      // (MJPEG 1280x720 → 640x480 → 320x240 → the webcam's own format). USB bandwidth errors stop at the
      // last MJPEG step — the uncompressed default needs far more bandwidth.
      const step = this.v4l2Step ?? 0;
      const deviceProblem = /Inappropriate ioctl|Permission denied|No such file|No such device/i.test(errText);
      const bandwidth = /No space left on device/i.test(errText);
      // the encoder, not the camera: try twice, then go on with JPEG only and tell the server
      const encoderProblem = !!h && !auMasuk && !deviceProblem && !bandwidth && (!!gstErr || /rkmpp|mpp|omx|cedar|encod|h26[45]|pipe:3|Broken pipe/i.test(errText));
      if (encoderProblem && ++this.h264Gagal >= 2) {
        const alasan = (gstErr || errText).trim().split('\n').at(-1).slice(0, 200);
        const codec = h.codec ?? 'h264';
        this.h264 = null;
        this.log.warn(`[cam ${this.role}] encoder ${codec === 'h265' ? 'H.265' : 'H.264'} gagal, kembali ke JPEG: ${alasan}`);
        this.onH264Gagal?.(alasan, codec);
      }
      const webpProblem = !!w && !webpMasuk && !deviceProblem && !bandwidth && /webp|encod|pipe:3|Broken pipe/i.test(errText);
      if (webpProblem && ++this.webpGagal >= 2) {
        const alasan = errText.trim().split('\n').at(-1).slice(0, 200);
        this.webp = null;
        this.log.warn(`[cam ${this.role}] encoder WebP gagal, kembali ke JPEG: ${alasan}`);
        this.onWebpGagal?.(alasan);
      }
      if (!encoderProblem && !webpProblem && u.startsWith('v4l2:') && this.lastFrameAt < (this.startedAt ?? 0) && !deviceProblem && step < (bandwidth ? V4L2_LAST_MJPEG : V4L2_STEPS.length - 1)) {
        this.v4l2Step = step + 1;
        this.log.warn(`[cam ${this.role}] webcam: format ${V4L2_LABEL[step]} gagal — dicoba ${V4L2_LABEL[step + 1]}`);
      }
      if (this.running) {
        this.log.warn(`[cam ${this.role}] ffmpeg keluar (${code}), coba lagi 3 detik`);
        setTimeout(() => this.running && !this.proc && this.spawn(), 3000);
      }
    });
  }

  onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const s = this.buf.indexOf(SOI);
      if (s < 0) { this.buf = Buffer.alloc(0); return; }
      const e = this.buf.indexOf(EOI, s + 2);
      if (e < 0) { if (s > 0) this.buf = this.buf.subarray(s); return; }
      const frame = this.buf.subarray(s, e + 2);
      this.buf = this.buf.subarray(e + 2);
      this.lastFrameAt = Date.now();
      this.lastError = '';
      this.onFrame(Buffer.from(frame));
    }
  }
}
