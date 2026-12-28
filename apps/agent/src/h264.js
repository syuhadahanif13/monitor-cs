// H.264 on the edge: which hardware encoder this board really has, the encoder pipelines, and cutting the encoder's
// output into pictures. The board encodes (Rockchip MPP): GStreamer mpph264enc, else ffmpeg h264_rkmpp. No VAAPI, no
// software encoder: a board without a working MPP encoder reports h264: false and keeps sending JPEG.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { ffmpegPath } from './camera.js';

export const GST = process.env.GST_LAUNCH || 'gst-launch-1.0';
/** Only for tests on a computer without MPP: "libx264" (ffmpeg) or "gst:x264enc". Never set on a counter's edge. */
const UJI = process.env.RAJAEMAS_EDGE_H264_UJI || '';

const run = (cmd, args, timeout = 15_000) =>
  new Promise((resolve) =>
    execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout), err: String(stderr || err?.message || '') })),
  );
const read = (p) => {
  try {
    return fs.readFileSync(p, 'utf8').replace(/\0/g, ' ').trim();
  } catch {
    return null;
  }
};
const lastLine = (t) => t.trim().split('\n').at(-1)?.slice(0, 200) ?? '';

/** Board facts for the report (the checks asked for before choosing an encoder path). */
export async function periksaPerangkat() {
  const video = fs.existsSync('/dev') ? fs.readdirSync('/dev').filter((d) => /^video\d+$/.test(d)).sort() : [];
  const [uname, enc, gst] = await Promise.all([run('uname', ['-r']), run(ffmpegPath, ['-hide_banner', '-encoders']), run('gst-inspect-1.0', ['mpph264enc'])]);
  return {
    model: read('/proc/device-tree/model'),
    soc: read('/proc/device-tree/compatible'),
    kernel: uname.out.trim() || null,
    mppService: fs.existsSync('/dev/mpp_service'),
    video: video.map((d) => ({ node: `/dev/${d}`, name: read(`/sys/class/video4linux/${d}/name`) })),
    ffmpegRkmpp: /\bh264_rkmpp\b/.test(enc.out),
    gstMpp: gst.ok,
  };
}

/** Encoder arguments of the second ffmpeg output (name = encoder). */
function ffmpegEncoder(name, p) {
  const umum = ['-c:v', name, '-b:v', String(p.bitrate), '-g', String(p.gop)];
  if (name === 'libx264') return [...umum, '-maxrate', String(p.bitrate), '-bufsize', String(p.bitrate), '-preset', 'ultrafast', '-tune', 'zerolatency', '-profile:v', 'baseline', '-pix_fmt', 'yuv420p'];
  return [...umum, '-rc_mode', 'CBR', '-profile:v', 'baseline', '-pix_fmt', 'nv12'];
}

/**
 * Second output of the camera's ffmpeg: H.264 (Annex B) on pipe 3, or raw pictures on pipe 3 for GStreamer.
 * The camera can be opened only once, so JPEG and H.264 come from the same ffmpeg.
 */
export function keluaranFfmpeg(encoder, p) {
  const vf = `fps=${p.fps},scale='trunc(min(${p.width},iw)/2)*2':-2`;
  return ['-map', '0:v:0', '-an', '-vf', vf, ...(encoder.gst ? ['-pix_fmt', 'yuv420p', '-f', 'yuv4mpegpipe'] : [...ffmpegEncoder(encoder.element, p), '-f', 'h264']), '-flush_packets', '1', 'pipe:3'];
}

/** GStreamer: raw pictures (y4m) on stdin → H.264 (Annex B, one picture per buffer) on pipe 3. */
export function argumenGst(encoder, p) {
  const props =
    encoder.element === 'mpph264enc'
      ? [`bps=${p.bitrate}`, `gop=${p.gop}`, 'rc-mode=cbr', 'header-mode=each-idr', 'profile=baseline']
      : [`bitrate=${Math.round(p.bitrate / 1000)}`, `key-int-max=${p.gop}`, 'tune=zerolatency', 'speed-preset=ultrafast'];
  return ['-q', 'fdsrc', 'fd=0', '!', 'y4mdec', '!', 'videoconvert', '!', encoder.element, ...props, '!', 'h264parse', 'config-interval=-1', '!', 'video/x-h264,stream-format=byte-stream,alignment=au', '!', 'fdsink', 'fd=3', 'sync=false'];
}

/**
 * The encoder to use, or null with the reason. Listed is not enough (a build may contain an encoder the board's
 * kernel cannot run): each candidate encodes a short test picture first.
 */
export async function cariEncoder() {
  if (UJI) {
    const gst = UJI.startsWith('gst:');
    const element = gst ? UJI.slice(4) : UJI;
    return { encoder: { name: `${element} (uji)`, element, gst }, alasan: null };
  }
  if (process.platform !== 'linux') return { encoder: null, alasan: 'bukan Linux' };
  if (!fs.existsSync('/dev/mpp_service')) return { encoder: null, alasan: '/dev/mpp_service tidak ada (bukan Rockchip, atau kernel tanpa MPP)' };
  const gagal = [];
  const g = await run(GST, ['-q', 'videotestsrc', 'num-buffers=15', '!', 'video/x-raw,format=NV12,width=640,height=480,framerate=15/1', '!', 'mpph264enc', '!', 'h264parse', '!', 'fakesink']);
  // the running pipeline needs these two as well (gstreamer1.0-plugins-bad)
  const y = g.ok && (await run('gst-inspect-1.0', ['y4mdec']));
  if (g.ok && y.ok) return { encoder: { name: 'mpph264enc', element: 'mpph264enc', gst: true }, alasan: null };
  gagal.push(`mpph264enc: ${g.ok ? 'y4mdec tidak ada (pasang gstreamer1.0-plugins-bad)' : lastLine(g.err)}`);
  const f = await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x480:rate=15', '-t', '1', '-pix_fmt', 'nv12', '-c:v', 'h264_rkmpp', '-f', 'null', '-']);
  if (f.ok) return { encoder: { name: 'h264_rkmpp', element: 'h264_rkmpp', gst: false }, alasan: null };
  gagal.push(`h264_rkmpp: ${lastLine(f.err)}`);
  return { encoder: null, alasan: gagal.join('; ') };
}

/**
 * Cuts an Annex B stream into access units (one picture each, with its parameter sets) and calls
 * onAu(buffer, isKeyframe). A picture is complete when the next one starts.
 */
export class PemotongAu {
  constructor(onAu) {
    this.onAu = onAu;
    this.buf = Buffer.alloc(0);
    this.scan = 0; // up to here no undiscovered start code
    this.vcl = false; // the unit being collected has picture data
    this.key = false;
  }
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      const i = this.buf.indexOf(KODE, this.scan);
      // the NAL type and the first slice byte must be there too
      if (i < 0 || i + 4 >= this.buf.length) {
        this.scan = i < 0 ? Math.max(0, this.buf.length - 2) : i;
        break;
      }
      const type = this.buf[i + 3] & 0x1f;
      const slice = type === 1 || type === 5;
      // first_mb_in_slice = 0 (a leading 1 bit): first slice of a picture
      const mulai = slice ? (this.buf[i + 4] & 0x80) !== 0 : type >= 6 && type <= 9;
      let at = i;
      if (this.vcl && mulai) {
        const cut = i > 0 && this.buf[i - 1] === 0 ? i - 1 : i; // 4-byte start code
        this.onAu(this.buf.subarray(0, cut), this.key);
        this.buf = this.buf.subarray(cut);
        at = i - cut;
        this.vcl = this.key = false;
      }
      if (slice) this.vcl = true;
      if (type === 5) this.key = true;
      this.scan = at + 3;
    }
    if (this.buf.length > 4_000_000) this.buf = Buffer.alloc(0), (this.scan = 0), (this.vcl = this.key = false); // not H.264
  }
}
const KODE = Buffer.from([0, 0, 1]);

/** [length of the tag]["h264:" + camera][1 = keyframe][time in ms, double][Annex B] */
export function pesanH264(cam, key, at, au) {
  const tag = Buffer.from(`h264:${cam}`, 'ascii');
  const head = Buffer.alloc(9);
  head[0] = key ? 1 : 0;
  head.writeDoubleBE(at, 1);
  return Buffer.concat([Buffer.from([tag.length]), tag, head, au]);
}
