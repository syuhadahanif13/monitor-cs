// H.265/H.264 on the edge: which hardware encoders this board really has, the encoder pipelines, and cutting the
// encoder's output into pictures. The board encodes, never the server and never the CPU. H.265 is preferred
// (about a third less bitrate at the same quality); H.264 stays for browsers without HEVC WebRTC:
//   Allwinner Cedar VE (Orange Pi 4 Pro / A733): GStreamer omxh265videoenc + omxh264videoenc (OpenMAX, cedarc),
//     when /dev/cedar_dev (or /dev/cedar_dev_ve2) is there;
//   Rockchip MPP: GStreamer mpph264enc, else ffmpeg h264_rkmpp, when /dev/mpp_service is there (H.264 only).
// No VAAPI, no software encoder: a board without a working hardware encoder reports h264/h265 false with the
// reason and keeps sending JPEG (WebP where the server asks for it).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { ffmpegPath } from './camera.js';

export const GST = process.env.GST_LAUNCH || 'gst-launch-1.0';
/** Only for tests on a computer without a hardware encoder: "libx264" (ffmpeg) or "gst:x264enc". Never set on a counter's edge. */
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
const lastLine = (t) => String(t ?? '').trim().split('\n').at(-1)?.slice(0, 200) ?? '';

/** Device nodes that say which encoder family this board has. */
export const NODE_CEDAR = ['/dev/cedar_dev', '/dev/cedar_dev_ve2'];
export const NODE_MPP = '/dev/mpp_service';

/**
 * Which encoder candidates to try, in order, for these device nodes. Cedar first (the Orange Pi 4 Pro in the
 * branches is Allwinner), then Rockchip. Empty = no hardware encoder family on this board.
 */
export function jalurEncoder({ cedar = false, mpp = false } = {}, codec = 'h264') {
  // Allwinner's own gst-omx names H.265 "hevc" (omxhevcvideodec on A733 images): both names are tried
  if (codec === 'h265') return cedar ? ['omxh265videoenc', 'omxhevcvideoenc'] : [];
  return [...(cedar ? ['omxh264videoenc'] : []), ...(mpp ? ['mpph264enc', 'h264_rkmpp'] : [])];
}

/** Which codec an encoder element makes. */
export const codecDariElement = (element) => (/265|hevc/i.test(element) ? 'h265' : 'h264');

/** Element names of the OpenMAX plugin (`gst-inspect-1.0 omx`): what the board's gst-omx build offers. */
export const elemenOmx = (teks) => [...new Set([...String(teks ?? '').matchAll(/^\s*(omx[a-z0-9]+)\s*:/gim)].map((m) => m[1]))].slice(0, 40);

/** Property names of a GStreamer element, from `gst-inspect-1.0 <element>` output. */
export function propertiGst(teks) {
  const bagian = String(teks ?? '').split(/Element Properties:/)[1] ?? '';
  return [...bagian.matchAll(/^\s{2}([a-z][a-z0-9-]*)\s*:/gm)].map((m) => m[1]);
}

/**
 * omxh264videoenc/omxh265videoenc properties for the size/rate the server asked for. Only properties the element on this board
 * really has (vendor builds differ): an unknown property makes gst-launch refuse the whole pipeline.
 * target-bitrate is bits a second on the Allwinner OpenMAX element.
 */
export function propsOmx(p, tersedia) {
  const ada = (n) => !tersedia || tersedia.includes(n);
  return [
    ...(ada('target-bitrate') ? [`target-bitrate=${p.bitrate}`] : []),
    ...(ada('control-rate') ? ['control-rate=constant'] : []),
    ...(ada('interval-intraframes') ? [`interval-intraframes=${p.gop}`] : []),
  ];
}

/** Board facts for the report (the checks asked for before choosing an encoder path). */
// ---------- Can the board's Cedar library encode H.265 at all? ----------
/** Folders the BSP puts the Cedar / OpenMAX libraries in. */
export const FOLDER_LIB = ['/usr/lib', '/usr/lib/aarch64-linux-gnu', '/usr/local/lib', '/usr/lib/arm-linux-gnueabihf', '/vendor/lib64', '/vendor/lib'];
/** Allwinner encoder / OpenMAX libraries (libcedarc: libvencoder, libvenc_*, libcdc_*, libOmxVenc, libOmxCore, libVE). */
const NAMA_LIB = /^lib(vencoder|venc_[a-z0-9_]+|venc|cdc_[a-z0-9_]+|omxvenc|omxcore|ve|cedar[a-z0-9_]*|memadapter)\.so(\.[0-9.]+)?$/i;
/** gst-omx configuration files: which OpenMAX components become GStreamer elements. */
export const BERKAS_GSTOMX = ['/etc/xdg/gstomx.conf', '/usr/share/gstreamer-1.0/gstomx.conf', '/etc/gstomx.conf', '/usr/lib/aarch64-linux-gnu/gstreamer-1.0/gstomx.conf'];
const MAKS_LIB = 32 * 1024 * 1024;

/** Readable names in a library that mention H.265 / HEVC (function names, component names, messages). */
export function tandaH265(buf) {
  const teks = Buffer.isBuffer(buf) ? buf.toString('latin1') : String(buf ?? '');
  const hasil = new Set();
  for (const m of teks.matchAll(/[A-Za-z0-9_.]{0,30}(?:h265|hevc)[A-Za-z0-9_.]{0,30}/gi)) {
    if (m[0].length >= 4) hasil.add(m[0].slice(0, 40));
    if (hasil.size >= 4) break;
  }
  return [...hasil];
}
/** OpenMAX component names (OMX.allwinner.video.encoder.avc …) in a library or gstomx.conf. */
export const komponenOmx = (buf) =>
  [...new Set([...(Buffer.isBuffer(buf) ? buf.toString('latin1') : String(buf ?? '')).matchAll(/OMX\.[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+){1,5}/g)].map((m) => m[0]))].slice(0, 20);

/**
 * What the board's own Cedar libraries say about H.265 encoding (edge 1.8.3+): each Allwinner library found with the
 * H.265/HEVC names inside it, the OpenMAX encoder components they offer, and the components gstomx.conf turns into
 * GStreamer elements. A library naming an HEVC encoder that gstomx.conf does not list = the element is only missing
 * from the configuration; no H.265 names anywhere = this BSP has no H.265 encoder. Reads only.
 */
export function periksaCedarLib({ folder = FOLDER_LIB, conf = BERKAS_GSTOMX, isi = (d) => fs.readdirSync(d), ukuran = (p) => fs.statSync(p).size, baca = (p) => fs.readFileSync(p) } = {}) {
  const lib = [];
  const komponen = new Set();
  for (const d of folder) {
    let nama = [];
    try {
      nama = isi(d).filter((n) => NAMA_LIB.test(n)).sort();
    } catch {
      continue;
    }
    for (const n of nama.slice(0, 30)) {
      const p = `${d}/${n}`;
      try {
        if (ukuran(p) > MAKS_LIB) continue;
        const buf = baca(p);
        const h265 = tandaH265(buf);
        for (const k of komponenOmx(buf)) if (/encoder|enc/i.test(k)) komponen.add(k);
        lib.push({ path: p, h265 });
      } catch {}
    }
  }
  const gstomx = [];
  for (const p of conf) {
    try {
      const t = baca(p).toString('utf8');
      gstomx.push({ path: p, komponen: komponenOmx(t), h265: /h265|hevc/i.test(t) });
    } catch {}
  }
  const hasil = {
    // the libraries name H.265/HEVC encoding at all
    h265: lib.some((l) => l.h265.some((t) => /enc/i.test(t))) || [...komponen].some((k) => /hevc|h265/i.test(k)),
    komponenEncoder: [...komponen].slice(0, 10),
    gstomx: gstomx.slice(0, 3).map((g) => ({ ...g, komponen: g.komponen.slice(0, 10) })),
    lib: lib.slice(0, 12),
  };
  // the whole device report must stay under the server's 4 kB limit (older servers drop it entirely): shorten the
  // least important part first
  if (JSON.stringify(hasil).length > 2500) hasil.lib = hasil.lib.map((l) => ({ path: l.path, h265: l.h265.slice(0, 1) }));
  if (JSON.stringify(hasil).length > 2500) hasil.lib = hasil.lib.filter((l) => l.h265.length).slice(0, 4);
  return hasil;
}

export async function periksaPerangkat(jalankan = run, ada = fs.existsSync) {
  const video = ada('/dev') ? fs.readdirSync('/dev').filter((d) => /^video\d+$/.test(d)).sort() : [];
  const [uname, enc, gstMpp, gstOmx, gstOmxH265, gstOmxHevc, omx] = await Promise.all([
    jalankan('uname', ['-r']),
    jalankan(ffmpegPath, ['-hide_banner', '-encoders']),
    jalankan('gst-inspect-1.0', ['mpph264enc']),
    jalankan('gst-inspect-1.0', ['omxh264videoenc']),
    jalankan('gst-inspect-1.0', ['omxh265videoenc']),
    jalankan('gst-inspect-1.0', ['omxhevcvideoenc']),
    jalankan('gst-inspect-1.0', ['omx']),
  ]);
  return {
    model: read('/proc/device-tree/model'),
    soc: read('/proc/device-tree/compatible'),
    kernel: uname.out.trim() || null,
    cedarDev: ada('/dev/cedar_dev'),
    cedarDevVe2: ada('/dev/cedar_dev_ve2'),
    mppService: ada(NODE_MPP),
    video: video.map((d) => ({ node: `/dev/${d}`, name: read(`/sys/class/video4linux/${d}/name`) })),
    ffmpegRkmpp: /\bh264_rkmpp\b/.test(enc.out),
    gstMpp: gstMpp.ok,
    gstOmx: gstOmx.ok,
    // either H.265 name (upstream-style omxh265videoenc, Allwinner-style omxhevcvideoenc)
    gstOmxH265: gstOmxH265.ok || gstOmxHevc.ok,
    gstOmxHevc: gstOmxHevc.ok,
    // every element of the board's gst-omx build, so the server log shows what the image offers (e.g. only H.264)
    gstOmxElemen: omx.ok ? elemenOmx(omx.out) : [],
    // only where a Cedar node exists: what its libraries say about H.265 encoding
    cedarLib: NODE_CEDAR.some((n) => ada(n)) ? periksaCedarLib() : null,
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
 * The camera can be opened only once, so JPEG and video come from the same ffmpeg.
 */
export function keluaranFfmpeg(encoder, p) {
  const vf = `fps=${p.fps},scale='trunc(min(${p.width},iw)/2)*2':-2`;
  return ['-map', '0:v:0', '-an', '-vf', vf, ...(encoder.gst ? ['-pix_fmt', 'yuv420p', '-f', 'yuv4mpegpipe'] : [...ffmpegEncoder(encoder.element, p), '-f', 'h264']), '-flush_packets', '1', 'pipe:3'];
}

/** GStreamer: raw pictures (y4m) on stdin → H.265/H.264 (Annex B, one picture per buffer) on pipe 3. */
export function argumenGst(encoder, p) {
  const codec = encoder.codec ?? codecDariElement(encoder.element);
  const props =
    encoder.element === 'mpph264enc'
      ? [`bps=${p.bitrate}`, `gop=${p.gop}`, 'rc-mode=cbr', 'header-mode=each-idr', 'profile=baseline']
      : encoder.element.startsWith('omxh')
        ? propsOmx(p, encoder.props)
        : [`bitrate=${Math.round(p.bitrate / 1000)}`, `key-int-max=${p.gop}`, 'tune=zerolatency', 'speed-preset=ultrafast'];
  const parse = codec === 'h265' ? 'h265parse' : 'h264parse';
  return ['-q', 'fdsrc', 'fd=0', '!', 'y4mdec', '!', 'videoconvert', '!', encoder.element, ...props, '!', parse, 'config-interval=-1', '!', `video/x-${codec},stream-format=byte-stream,alignment=au`, '!', 'fdsink', 'fd=3', 'sync=false'];
}

const UJI_GST = (element, props) => [
  '-q', 'videotestsrc', 'num-buffers=15', '!', 'video/x-raw,format=NV12,width=640,height=480,framerate=15/1', '!', element, ...props, '!',
  codecDariElement(element) === 'h265' ? 'h265parse' : 'h264parse', 'config-interval=-1', '!', 'fakesink',
];

/**
 * The encoders to use, per codec: { encoder, alasan } for H.264 and { encoderH265, alasanH265 } for H.265.
 * Listed is not enough (a build may contain an encoder the board's kernel cannot run): each candidate encodes a
 * short test picture first, through the same elements the running pipeline needs (y4mdec + videoconvert come
 * from gstreamer1.0-plugins-bad / -base). One codec failing never blocks the other.
 * Dependencies are injectable for tests: { platform, ada(path), jalankan(cmd, args) }.
 */
export async function cariEncoder({ platform = process.platform, ada = fs.existsSync, jalankan = run } = {}) {
  if (UJI) {
    const gst = UJI.startsWith('gst:');
    const element = gst ? UJI.slice(4) : UJI;
    return { encoder: { name: `${element} (uji)`, element, gst, codec: 'h264' }, alasan: null, encoderH265: null, alasanH265: 'mode uji' };
  }
  if (platform !== 'linux') return { encoder: null, alasan: 'bukan Linux', encoderH265: null, alasanH265: 'bukan Linux' };
  const cedar = NODE_CEDAR.some((n) => ada(n));
  const mpp = ada(NODE_MPP);
  if (!cedar && !mpp) {
    const alasan = '/dev/cedar_dev dan /dev/mpp_service tidak ada (bukan Allwinner Cedar / Rockchip MPP, atau kernel tanpa encoder hardware)';
    return { encoder: null, alasan, encoderH265: null, alasanH265: alasan };
  }
  // the running GStreamer pipeline reads ffmpeg's raw pictures through y4mdec, whichever element encodes
  let y4m = null;
  const adaY4m = async () => (y4m ??= (await jalankan('gst-inspect-1.0', ['y4mdec'])).ok);
  const tanpaY4m = (nama) => `${nama}: y4mdec tidak ada (pasang gstreamer1.0-plugins-bad)`;

  const cariSatu = async (codec) => {
    const gagal = [];
    for (const calon of jalurEncoder({ cedar, mpp }, codec)) {
      if (calon.startsWith('omxh')) {
        const periksa = await jalankan('gst-inspect-1.0', [calon]);
        if (!periksa.ok) {
          gagal.push(`${calon}: element tidak ada di GStreamer papan ini (${lastLine(periksa.err) || 'gst-inspect gagal'})`);
          continue;
        }
        const props = propertiGst(periksa.out);
        const denganProps = propsOmx({ bitrate: 800_000, gop: 25 }, props);
        let uji = await jalankan(GST, UJI_GST(calon, denganProps));
        let dipakai = props;
        if (!uji.ok && denganProps.length) {
          // a vendor build that lists a property but refuses its value: bare element still encodes in hardware,
          // only bitrate/GOP stay at the element's defaults
          const polos = await jalankan(GST, UJI_GST(calon, []));
          if (polos.ok) (uji = polos), (dipakai = []);
        }
        if (uji.ok && (await adaY4m())) return { encoder: { name: calon, element: calon, gst: true, codec, props: dipakai }, alasan: null };
        gagal.push(uji.ok ? tanpaY4m(calon) : `${calon}: ${lastLine(uji.err) || 'uji encode gagal'}`);
      } else if (calon === 'mpph264enc') {
        const g = await jalankan(GST, UJI_GST('mpph264enc', []));
        if (g.ok && (await adaY4m())) return { encoder: { name: 'mpph264enc', element: 'mpph264enc', gst: true, codec }, alasan: null };
        gagal.push(g.ok ? tanpaY4m('mpph264enc') : `mpph264enc: ${lastLine(g.err) || 'uji encode gagal'}`);
      } else {
        const f = await jalankan(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x480:rate=15', '-t', '1', '-pix_fmt', 'nv12', '-c:v', 'h264_rkmpp', '-f', 'null', '-']);
        if (f.ok) return { encoder: { name: 'h264_rkmpp', element: 'h264_rkmpp', gst: false, codec }, alasan: null };
        gagal.push(`h264_rkmpp: ${lastLine(f.err) || 'uji encode gagal'}`);
      }
    }
    if (!gagal.length) gagal.push(codec === 'h265' ? 'H.265 hanya dari Cedar VE (omxh265videoenc), papan ini tanpa /dev/cedar_dev' : 'tidak ada jalur encoder');
    return { encoder: null, alasan: gagal.join('; ') };
  };

  // sequential: two test encodes at once on one Cedar VE could fail each other
  const h265 = await cariSatu('h265');
  const h264 = await cariSatu('h264');
  return { encoder: h264.encoder, alasan: h264.alasan, encoderH265: h265.encoder, alasanH265: h265.alasan };
}

/**
 * Cuts an Annex B stream into access units (one picture each, with its parameter sets) and calls
 * onAu(buffer, isKeyframe). A picture is complete when the next one starts.
 */
export class PemotongAu {
  constructor(onAu, codec = 'h264') {
    this.onAu = onAu;
    this.codec = codec;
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
      if (i < 0 || i + (this.codec === 'h265' ? 5 : 4) >= this.buf.length) {
        this.scan = i < 0 ? Math.max(0, this.buf.length - 2) : i;
        break;
      }
      // H.264: 1-byte NAL header, type = low 5 bits. H.265: 2-byte header, type = bits 1..6 of the first byte,
      // first_slice_segment_in_pic_flag is the first bit after the header.
      const h265 = this.codec === 'h265';
      const type = h265 ? (this.buf[i + 3] >> 1) & 0x3f : this.buf[i + 3] & 0x1f;
      const slice = h265 ? type <= 21 : type === 1 || type === 5;
      const pertama = h265 ? this.buf[i + 5] : this.buf[i + 4];
      // first slice of a picture (a leading 1 bit); parameter sets / AUD also start a picture
      const mulai = slice ? (pertama & 0x80) !== 0 : h265 ? type >= 32 && type <= 35 : type >= 6 && type <= 9;
      let at = i;
      if (this.vcl && mulai) {
        const cut = i > 0 && this.buf[i - 1] === 0 ? i - 1 : i; // 4-byte start code
        this.onAu(this.buf.subarray(0, cut), this.key);
        this.buf = this.buf.subarray(cut);
        at = i - cut;
        this.vcl = this.key = false;
      }
      if (slice) this.vcl = true;
      if (h265 ? type >= 16 && type <= 21 : type === 5) this.key = true; // IRAP / IDR
      this.scan = at + 3;
    }
    if (this.buf.length > 4_000_000) this.buf = Buffer.alloc(0), (this.scan = 0), (this.vcl = this.key = false); // not H.264
  }
}
const KODE = Buffer.from([0, 0, 1]);

/** [length of the tag]["h264:"|"h265:" + camera][1 = keyframe][time in ms, double][Annex B] */
export function pesanVideo(codec, cam, key, at, au) {
  const tag = Buffer.from(`${codec}:${cam}`, 'ascii');
  const head = Buffer.alloc(9);
  head[0] = key ? 1 : 0;
  head.writeDoubleBE(at, 1);
  return Buffer.concat([Buffer.from([tag.length]), tag, head, au]);
}

export const pesanH264 = (cam, key, at, au) => pesanVideo('h264', cam, key, at, au);
