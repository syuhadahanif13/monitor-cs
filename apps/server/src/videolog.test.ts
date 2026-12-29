// Capability logging (video.ts): why an edge is not on H.264 must be in the server log and the offer metric,
// not silent. No database: the edge socket is a fake, the room is stubbed through mulaiVideo.
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';

process.env.REDIS_URL = '';
process.env.H264_STREAM = 'pilot';
const pilot = `vl-${randomUUID().slice(0, 8)}`;
process.env.H264_PILOT = pilot;
process.env.FRAME_WEBP = 'off';

const video = await import('./video.ts');
const { metricsText } = await import('./metrics.ts');

const baris: string[] = [];
video.setLogVideo({ log: (...a: unknown[]) => baris.push(a.join(' ')), warn: (...a: unknown[]) => baris.push(a.join(' ')) });

const wsPalsu = () => ({ readyState: 1, OPEN: 1, send() {}, once() {} }) as any;
const perangkatCedar = { model: 'Orange Pi 4 Pro', cedarDev: true, cedarDevVe2: false, mppService: false, gstOmx: true, gstMpp: false, ffmpegRkmpp: false };

test('terimaKemampuan mencatat encoder Cedar + perangkat; laporan sama tidak dicatat dua kali', () => {
  baris.length = 0;
  const ws = wsPalsu();
  const msg = { type: 'edge_capabilities', h264: true, encoder: 'omxh264videoenc', version: '1.8.1', cams: ['baki', 'timbangan'], alasan: null, perangkat: perangkatCedar };
  video.terimaKemampuan(ws, msg);
  video.terimaKemampuan(ws, msg);
  assert.equal(baris.length, 1);
  assert.match(baris[0], /\[video\] edge_capabilities h264=true encoder=omxh264videoenc versi=1\.8\.1 cams=\[baki,timbangan\]/);
  assert.match(baris[0], /cedar_dev=ada/);
  assert.match(baris[0], /gst_omxh264videoenc=ada/);
  assert.deepEqual(video.kameraVideo(pilot, video.kemampuanEdge(ws)), ['baki', 'timbangan']);
});

test('h264=false: alasan edge masuk log terimaKemampuan dan log kameraVideo kosong (sekali per alasan)', () => {
  baris.length = 0;
  const ws = wsPalsu();
  video.terimaKemampuan(ws, {
    type: 'edge_capabilities',
    h264: false,
    encoder: null,
    version: '1.8.0',
    cams: [],
    alasan: '/dev/mpp_service tidak ada (bukan Rockchip, atau kernel tanpa MPP)',
    perangkat: { model: 'Orange Pi 4 Pro', mppService: false, gstMpp: false, ffmpegRkmpp: false },
  });
  assert.match(baris[0], /h264=false/);
  assert.match(baris[0], /alasan=\/dev\/mpp_service tidak ada/);
  assert.match(baris[0], /cedar_dev=\?/, 'edge lama belum melaporkan cedar_dev: ditandai ?, bukan dikarang');

  const counter = `counter-${randomUUID().slice(0, 8)}`;
  assert.deepEqual(video.kameraVideo(counter, video.kemampuanEdge(ws)), []);
  assert.deepEqual(video.kameraVideo(counter, video.kemampuanEdge(ws)), []);
  const kosong = baris.filter((b) => b.includes('kameraVideo kosong'));
  assert.equal(kosong.length, 1, 'alasan sama hanya dicatat sekali');
  assert.match(kosong[0], new RegExp(`counter=${counter}: edge melaporkan h264=false: /dev/mpp_service tidak ada`));
});

test('alasanKameraVideoKosong: belum lapor, cams kosong, di luar pilot', () => {
  assert.match(video.alasanKameraVideoKosong(pilot, null)!, /belum melaporkan edge_capabilities/);
  const tanpaKamera = video.bacaKemampuan({ h264: true, encoder: 'omxh264videoenc', cams: [] });
  assert.match(video.alasanKameraVideoKosong(pilot, tanpaKamera)!, /cams kosong/);
  const sehat = video.bacaKemampuan({ h264: true, encoder: 'omxh264videoenc', cams: ['baki'] });
  assert.equal(video.alasanKameraVideoKosong(pilot, sehat), null);
  assert.match(video.alasanKameraVideoKosong('counter-bukan-pilot', sehat)!, /H264_STREAM=pilot/);
});

test('offer ditolak: log + metrik per kategori, layar tetap dijawab gagal', async () => {
  baris.length = 0;
  const jawaban: any[] = [];
  const ws = wsPalsu();
  video.terimaKemampuan(ws, { type: 'edge_capabilities', h264: false, encoder: null, version: '1.8.1', cams: [], alasan: 'omxh264videoenc: element tidak ada di GStreamer papan ini' });
  video.mulaiVideo({
    agent: (id) => (id === pilot ? ws : null),
    counters: () => [pilot],
    keLayar: (_layar, msg) => (jawaban.push(msg), true),
    butuhJpeg: () => ({ jpeg: [], webp: [] }),
  });
  const sebelum = video.videoMetrik.offerDitolak.get('tanpa_h264') ?? 0;
  video.sinyalLayar(pilot, 'layar-1', { aksi: 'offer', id: 'o1', cam: 'baki', sdp: 'v=0\r\n' });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(video.videoMetrik.offerDitolak.get('tanpa_h264'), sebelum + 1);
  assert.ok(baris.some((b) => b.includes('offer ditolak') && b.includes('kategori=tanpa_h264') && b.includes('omxh264videoenc: element tidak ada')));
  assert.deepEqual(jawaban.at(-1), { type: 'webrtc', id: 'o1', cam: 'baki', aksi: 'gagal', alasan: 'H.264 tidak tersedia di edge ini' });
  assert.match(metricsText(), /mcs_webrtc_offer_rejected_total\{[^}]*kategori="tanpa_h264"\} [1-9]/);

  // offer cacat juga tercatat, bukan hilang diam-diam
  video.sinyalLayar(pilot, 'layar-1', { aksi: 'offer', id: 'o2', cam: 'baki' });
  assert.equal(video.videoMetrik.offerDitolak.get('offer_tidak_sah'), 1);
  assert.ok(baris.some((b) => b.includes('kategori=offer_tidak_sah')));
});
