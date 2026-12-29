// "rajaemas-edge cek-h264 [/dev/video0] [width] [fps] [kbps] [detik] [h265|h264]": can this board encode H.265/H.264, and at what cost?
// Prints the report asked for before H.264 is switched on: board and SoC, kernel, /dev/cedar_dev, /dev/mpp_service, encoder, input,
// output bitrate, CPU. Reads only; changes nothing. The camera must be free (no transaction, no camera test).
import fs from 'node:fs';
import os from 'node:os';
import { Camera } from './camera.js';
import { cariEncoder, periksaPerangkat } from './h264.js';

const [dev, width = 960, fps = 15, kbps = 800, detik = 20, codecArg] = process.argv.slice(2);
const codecMinta = codecArg === 'h264' ? 'h264' : 'h265'; // H.265 first, like the server
const sumber = !dev ? null : /^(rtsp|v4l2|lavfi|avf):/.test(dev) ? dev : `v4l2:${dev}`;
const cpu = () => os.cpus().reduce((a, c) => ({ idle: a.idle + c.times.idle, total: a.total + Object.values(c.times).reduce((x, y) => x + y, 0) }), { idle: 0, total: 0 });
const pakai = (a, b) => Math.round((1 - (b.idle - a.idle) / Math.max(1, b.total - a.total)) * 1000) / 10;
const tunggu = (ms) => new Promise((r) => setTimeout(r, ms));

const p = await periksaPerangkat();
const hasil = await cariEncoder();
const encoder = codecMinta === 'h265' ? (hasil.encoderH265 ?? hasil.encoder) : hasil.encoder;
const alasan = codecMinta === 'h265' ? hasil.alasanH265 : hasil.alasan;
const baris = [
  ['Model', p.model ?? '(tidak terbaca)'],
  ['SoC', p.soc ?? '(tidak terbaca)'],
  ['Kernel', p.kernel],
  ['/dev/cedar_dev', p.cedarDev ? 'ada' : 'TIDAK ada'],
  ['/dev/cedar_dev_ve2', p.cedarDevVe2 ? 'ada' : 'tidak ada'],
  ['/dev/mpp_service', p.mppService ? 'ada' : 'TIDAK ada'],
  ['GStreamer H.265 Cedar', p.gstOmxHevc ? 'omxhevcvideoenc ada' : p.gstOmxH265 ? 'omxh265videoenc ada' : 'tidak ada (omxh265videoenc / omxhevcvideoenc)'],
  ['Element gst-omx', p.gstOmxElemen.join(', ') || '(plugin omx tidak ada)'],
  ...(p.cedarLib
    ? [
        ['Pustaka Cedar', p.cedarLib.lib.map((l) => `${l.path}${l.h265.length ? ` [${l.h265.join(', ')}]` : ''}`).join('; ') || '(tidak ditemukan)'],
        ['Komponen encoder OMX', p.cedarLib.komponenEncoder.join(', ') || '(tidak ada)'],
        ['gstomx.conf', p.cedarLib.gstomx.map((g) => `${g.path}: ${g.komponen.join(', ') || '-'}`).join('; ') || '(tidak ada)'],
        ['Pustaka bisa H.265', p.cedarLib.h265 ? 'ADA tanda encoder H.265/HEVC' : 'tidak ada tanda encoder H.265/HEVC'],
      ]
    : []),
  ['GStreamer omxh264videoenc', p.gstOmx ? 'ada' : 'tidak ada'],
  ['ffmpeg h264_rkmpp', p.ffmpegRkmpp ? 'ada' : 'tidak ada'],
  ['GStreamer mpph264enc', p.gstMpp ? 'ada' : 'tidak ada'],
  ['Node video', p.video.map((v) => `${v.node} (${v.name ?? '?'})`).join(', ') || '(tidak ada)'],
  ['Encoder H.265', hasil.encoderH265 ? hasil.encoderH265.name : `tidak ada: ${hasil.alasanH265}`],
  ['Encoder H.264', hasil.encoder ? hasil.encoder.name : `tidak ada: ${hasil.alasan}`],
  ['Encoder diukur', encoder ? `${encoder.name} (${encoder.codec})` : `tidak ada: ${alasan}`],
];
const cetak = (b) => b.forEach(([k, v]) => console.log(`${k.padEnd(22)}: ${v}`));
cetak(baris);

// Without Cedar and without MPP: what else the kernel offers, for deciding the next path (nothing is chosen here).
if (!p.cedarDev && !p.cedarDevVe2 && !p.mppService) {
  const lain = fs.existsSync('/dev') ? fs.readdirSync('/dev').filter((d) => /cedar|^ve$|vcodec|dma_heap|^media\d/.test(d)) : [];
  console.log(`${'Node codec lain'.padEnd(22)}: ${lain.map((d) => `/dev/${d}`).join(', ') || '(tidak ada)'}`);
}
if (!encoder) {
  console.log('\nEdge ini tetap memakai JPEG. Kirim keluaran ini sebelum jalur encoder lain ditentukan.');
  process.exit(2);
}
if (!sumber) {
  console.log('\nUntuk mengukur bitrate dan CPU: rajaemas-edge cek-h264 /dev/video0');
  process.exit(0);
}

let bytes = 0;
let au = 0;
let kunci = 0;
let jpeg = 0;
const cam = new Camera('uji', sumber, {
  fps: 1,
  width: Number(width),
  onFrame: () => jpeg++,
  onH264: (b, key) => ((bytes += b.length), au++, key && kunci++),
  onH264Gagal: (e) => (console.log(`Encoder gagal: ${e}`), process.exit(1)),
  log: { info() {}, warn: (...a) => console.warn(...a) },
});
const diam = cpu();
await tunggu(3000);
const cpuDiam = pakai(diam, cpu());
cam.setH264({ codec: encoder.codec, encoder, width: Number(width), fps: Number(fps), bitrate: Number(kbps) * 1000, gop: 25 });
cam.start();
for (let i = 0; i < 150 && !au; i++) await tunggu(100);
if (!au) {
  console.log(`Tidak ada gambar dari ${dev}: ${cam.status}`);
  cam.stop();
  process.exit(1);
}
bytes = au = kunci = jpeg = 0;
const t0 = Date.now();
const c0 = cpu();
await tunggu(Number(detik) * 1000);
const s = (Date.now() - t0) / 1000;
console.log('');
cetak([
  ['Input', `${dev}, lebar ${width}px, ${fps} fps diminta`],
  ['Hasil', `${(au / s).toFixed(1)} fps, ${kunci} keyframe dalam ${s.toFixed(0)} detik`],
  [`Bitrate ${encoder.codec === 'h265' ? 'H.265' : 'H.264'}`, `${((bytes * 8) / s / 1000).toFixed(0)} kbps (diminta ${kbps})`],
  ['Snapshot JPEG', `${(jpeg / s).toFixed(1)} per detik`],
  ['CPU seluruh board', `${pakai(c0, cpu())}% saat encode, ${cpuDiam}% sebelum encode (${os.cpus().length} core)`],
]);
cam.stop();
process.exit(0);
