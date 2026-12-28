// Live pictures as WebP, for boards without an H.264 encoder: less than half the size of the JPEG pictures, but encoded
// by the CPU. The server asks for it per camera while a screen shows that camera; the JPEG pictures go on beside it
// (photo proof, reading the displays), thinned by the server's jpeg_rate.
import { execFile } from 'node:child_process';
import os from 'node:os';
import { ffmpegPath } from './camera.js';

/** Can this ffmpeg make WebP? Tried for real, not only listed. Returns null when it can, else the reason. */
export const cekWebp = () =>
  new Promise((resolve) =>
    execFile(
      ffmpegPath,
      ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=1', '-frames:v', '1', '-c:v', 'libwebp', '-f', 'image2pipe', 'pipe:1'],
      { timeout: 15_000, encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 },
      (err, out, stderr) => resolve(!err && out.subarray(0, 4).equals(RIFF) ? null : String(stderr ?? '').trim().split('\n').at(-1)?.slice(0, 200) || 'ffmpeg tanpa libwebp'),
    ),
  );

/** Second output of the camera's ffmpeg (the camera can be opened only once): one WebP file per picture on pipe 3. */
export const keluaranWebp = (p, fps, width) => [
  '-map', '0:v:0', '-an',
  '-vf', `fps=${Math.min(fps, p.fps)},scale=${width}:-2`,
  '-pix_fmt', 'yuv420p', '-c:v', 'libwebp', '-quality', String(p.quality), '-compression_level', '2',
  '-f', 'image2pipe', '-flush_packets', '1', 'pipe:3',
];

const RIFF = Buffer.from('RIFF');
/** Cuts a stream of WebP files into pictures: each one tells its own length. */
export class PemotongWebp {
  constructor(onGambar) {
    this.onGambar = onGambar;
    this.buf = Buffer.alloc(0);
  }
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      const i = this.buf.indexOf(RIFF);
      if (i !== 0) this.buf = i > 0 ? this.buf.subarray(i) : this.buf.subarray(Math.max(0, this.buf.length - 3));
      if (i < 0 || this.buf.length < 12) return;
      const n = 8 + this.buf.readUInt32LE(4);
      if (n > 4_000_000 || this.buf.toString('latin1', 8, 12) !== 'WEBP') {
        this.buf = this.buf.subarray(4); // not a picture: look for the next one
        continue;
      }
      if (this.buf.length < n) return;
      this.onGambar(Buffer.from(this.buf.subarray(0, n)));
      this.buf = this.buf.subarray(n);
    }
  }
}

/** [length of the tag]["webp:" + camera][WebP] */
export function pesanWebp(cam, gambar) {
  const tag = Buffer.from(`webp:${cam}`, 'ascii');
  return Buffer.concat([Buffer.from([tag.length]), tag, gambar]);
}

/**
 * Watches the board's CPU while WebP is encoded: above `batas` percent for `kali` checks in a row, onPenuh(percent) is
 * called once. The board also reads the displays and keeps the connection; those come first.
 */
export class PenjagaCpu {
  constructor(onPenuh, { batas = 85, kali = 3, ukur = ukurCpu } = {}) {
    Object.assign(this, { onPenuh, batas, kali, ukur, tinggi: 0, lama: null, persen: null });
  }
  mulai() {
    this.lama = this.ukur();
    this.tinggi = 0;
    this.persen = null;
  }
  periksa() {
    const kini = this.ukur();
    const lama = this.lama;
    this.lama = kini;
    if (!lama || kini.total <= lama.total) return;
    this.persen = Math.round((1 - (kini.idle - lama.idle) / (kini.total - lama.total)) * 100);
    this.tinggi = this.persen > this.batas ? this.tinggi + 1 : 0;
    if (this.tinggi < this.kali) return;
    this.tinggi = 0;
    this.onPenuh(this.persen);
  }
}
const ukurCpu = () => os.cpus().reduce((a, c) => ({ idle: a.idle + c.times.idle, total: a.total + Object.values(c.times).reduce((x, y) => x + y, 0) }), { idle: 0, total: 0 });
