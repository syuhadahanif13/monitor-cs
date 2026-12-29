// Encoder selection (h264.js): Allwinner Cedar VE first, Rockchip MPP as fallback, never a software encoder.
// The board is faked through cariEncoder's injectable dependencies: which /dev nodes exist, and what
// gst-inspect / gst-launch / ffmpeg answer.
import assert from 'node:assert/strict';
import test from 'node:test';
import { PemotongAu, argumenGst, cariEncoder, jalurEncoder, pesanVideo, propertiGst, propsOmx } from './h264.js';

const INSPECT_OMX = `Factory Details:
  Long-name                OpenMAX H.264 Video Encoder

Element Properties:
  name                : The name of the object
  target-bitrate      : Target bitrate
  control-rate        : Bitrate control method
  interval-intraframes: Interval of coding Intra frames
`;

/** A fake board: nodes = /dev paths present; jawab(cmd, args) → { ok, out, err } (default: everything works). */
const papan = (nodes, jawab) => {
  const panggilan = [];
  return {
    panggilan,
    deps: {
      platform: 'linux',
      ada: (p) => nodes.includes(p),
      jalankan: async (cmd, args) => {
        panggilan.push([cmd, args]);
        if (jawab) return jawab(cmd, args);
        if ((args.includes('omxh264videoenc') || args.includes('omxh265videoenc')) && cmd === 'gst-inspect-1.0') return { ok: true, out: INSPECT_OMX, err: '' };
        return { ok: true, out: '', err: '' };
      },
    },
  };
};
const gagal = (err) => ({ ok: false, out: '', err });

test('jalur: Cedar didahulukan, Rockchip cadangan, tanpa node tidak ada jalur', () => {
  assert.deepEqual(jalurEncoder({ cedar: true, mpp: true }), ['omxh264videoenc', 'mpph264enc', 'h264_rkmpp']);
  assert.deepEqual(jalurEncoder({ cedar: true }), ['omxh264videoenc']);
  assert.deepEqual(jalurEncoder({ mpp: true }), ['mpph264enc', 'h264_rkmpp']);
  assert.deepEqual(jalurEncoder({}), []);
  assert.deepEqual(jalurEncoder({ cedar: true, mpp: true }, 'h265'), ['omxh265videoenc', 'omxhevcvideoenc']);
  assert.deepEqual(jalurEncoder({ mpp: true }, 'h265'), [], 'H.265 hanya Cedar');
});

test('Orange Pi 4 Pro (cedar_dev): omxh264videoenc dipilih, props dari gst-inspect', async () => {
  const { deps, panggilan } = papan(['/dev/cedar_dev']);
  const { encoder, alasan, encoderH265, alasanH265 } = await cariEncoder(deps);
  assert.equal(alasan, null);
  assert.equal(alasanH265, null);
  assert.equal(encoderH265.name, 'omxh265videoenc');
  assert.equal(encoderH265.codec, 'h265');
  assert.equal(encoder.name, 'omxh264videoenc');
  assert.equal(encoder.gst, true);
  assert.deepEqual(encoder.props, ['name', 'target-bitrate', 'control-rate', 'interval-intraframes']);
  // the test encode really ran the Cedar element with the server's bitrate/GOP shape
  const uji = panggilan.find(([cmd, args]) => cmd.endsWith('gst-launch-1.0') && args.includes('omxh264videoenc'));
  assert.ok(uji, 'uji encode Cedar jalan');
  assert.ok(uji[1].includes('target-bitrate=800000') && uji[1].includes('control-rate=constant') && uji[1].includes('interval-intraframes=25'));
  // Rockchip was never tried on an Allwinner board
  assert.equal(panggilan.some(([, args]) => args.join(' ').includes('rkmpp') || args.includes('mpph264enc')), false);
});

test('cedar_dev_ve2 saja juga jalur Cedar', async () => {
  const { encoder } = await cariEncoder(papan(['/dev/cedar_dev_ve2']).deps);
  assert.equal(encoder?.name, 'omxh264videoenc');
});

test('pipeline jalan Cedar: y4m → videoconvert → omxh264videoenc → h264parse Annex B', () => {
  const args = argumenGst({ element: 'omxh264videoenc', props: ['target-bitrate', 'control-rate', 'interval-intraframes'] }, { bitrate: 1_200_000, gop: 30 });
  assert.deepEqual(args, [
    '-q', 'fdsrc', 'fd=0', '!', 'y4mdec', '!', 'videoconvert', '!', 'omxh264videoenc',
    'target-bitrate=1200000', 'control-rate=constant', 'interval-intraframes=30',
    '!', 'h264parse', 'config-interval=-1', '!', 'video/x-h264,stream-format=byte-stream,alignment=au', '!', 'fdsink', 'fd=3', 'sync=false',
  ]);
});

test('propsOmx: hanya properti yang ada di element papan ini', () => {
  assert.deepEqual(propsOmx({ bitrate: 800_000, gop: 25 }, ['target-bitrate']), ['target-bitrate=800000']);
  assert.deepEqual(propsOmx({ bitrate: 800_000, gop: 25 }, []), []);
  assert.deepEqual(propertiGst(INSPECT_OMX), ['name', 'target-bitrate', 'control-rate', 'interval-intraframes']);
  assert.deepEqual(propertiGst('tidak ada'), []);
});

test('element Cedar menolak nilai props: dicoba polos, tetap hardware', async () => {
  const { deps } = papan(['/dev/cedar_dev'], (cmd, args) => {
    if (cmd === 'gst-inspect-1.0' && args.some((a) => a.startsWith('omxh'))) return { ok: true, out: INSPECT_OMX, err: '' };
    if (args.some((a) => a.startsWith('target-bitrate='))) return gagal('ERROR: wrong type for property');
    return { ok: true, out: '', err: '' };
  });
  const { encoder, alasan, encoderH265, alasanH265 } = await cariEncoder(deps);
  assert.equal(alasan, null);
  assert.equal(alasanH265, null);
  assert.equal(encoderH265.name, 'omxh265videoenc');
  assert.equal(encoderH265.codec, 'h265');
  assert.equal(encoder.name, 'omxh264videoenc');
  assert.deepEqual(encoder.props, []);
});

test('Cedar ada tapi element tidak ada: alasan menyebut omxh264videoenc, bukan Rockchip', async () => {
  const { deps } = papan(['/dev/cedar_dev'], (cmd, args) =>
    cmd === 'gst-inspect-1.0' && args.some((a) => a.startsWith('omxh')) ? gagal('No such element or plugin') : { ok: true, out: '', err: '' },
  );
  const { encoder, alasan, encoderH265, alasanH265 } = await cariEncoder(deps);
  assert.equal(encoder, null);
  assert.equal(encoderH265, null);
  assert.match(alasan, /omxh264videoenc: element tidak ada/);
  assert.match(alasanH265, /omxh265videoenc: element tidak ada/);
  assert.doesNotMatch(alasan, /mpp_service/);
});

test('Cedar gagal uji, Rockchip ada: jatuh ke mpph264enc', async () => {
  const { deps } = papan(['/dev/cedar_dev', '/dev/mpp_service'], (cmd, args) => {
    if (cmd === 'gst-inspect-1.0' && args.some((a) => a.startsWith('omxh'))) return { ok: true, out: INSPECT_OMX, err: '' };
    if (args.some((a) => a.startsWith('omxh'))) return gagal('cedar: open failed');
    return { ok: true, out: '', err: '' };
  });
  const { encoder } = await cariEncoder(deps);
  assert.equal(encoder?.name, 'mpph264enc');
});

test('Rockchip saja: mpph264enc, lalu h264_rkmpp bila GStreamer gagal', async () => {
  assert.equal((await cariEncoder(papan(['/dev/mpp_service']).deps)).encoder?.name, 'mpph264enc');
  const { deps } = papan(['/dev/mpp_service'], (cmd, args) => (args.includes('mpph264enc') ? gagal('mpp gagal') : { ok: true, out: '', err: '' }));
  assert.equal((await cariEncoder(deps)).encoder?.name, 'h264_rkmpp');
});

test('tanpa node encoder: h264 mati dengan alasan kedua node, tidak ada encoder software yang dicoba', async () => {
  const { deps, panggilan } = papan([]);
  const { encoder, alasan } = await cariEncoder(deps);
  assert.equal(encoder, null);
  assert.match(alasan, /\/dev\/cedar_dev dan \/dev\/mpp_service tidak ada/);
  assert.equal(panggilan.length, 0, 'tidak ada uji encode sama sekali');
});

test('y4mdec tidak ada: Cedar tidak dipilih, alasan menyebut paketnya', async () => {
  const { deps } = papan(['/dev/cedar_dev'], (cmd, args) => {
    if (cmd === 'gst-inspect-1.0' && args.some((a) => a.startsWith('omxh'))) return { ok: true, out: INSPECT_OMX, err: '' };
    if (cmd === 'gst-inspect-1.0' && args.includes('y4mdec')) return gagal('No such element');
    return { ok: true, out: '', err: '' };
  });
  const { encoder, alasan } = await cariEncoder(deps);
  assert.equal(encoder, null);
  assert.match(alasan, /y4mdec tidak ada \(pasang gstreamer1\.0-plugins-bad\)/);
});

test('H.265 Cedar gagal, H.264 Cedar tetap jalan (codec tidak saling memblokir)', async () => {
  const { deps } = papan(['/dev/cedar_dev'], (cmd, args) => {
    if (cmd === 'gst-inspect-1.0' && args.some((a) => a.startsWith('omxh'))) return { ok: true, out: INSPECT_OMX, err: '' };
    if (args.includes('omxh265videoenc') || args.includes('omxhevcvideoenc')) return gagal('cedar h265: open failed');
    return { ok: true, out: '', err: '' };
  });
  const r = await cariEncoder(deps);
  assert.equal(r.encoderH265, null);
  assert.match(r.alasanH265, /omxh265videoenc: cedar h265/);
  assert.match(r.alasanH265, /omxhevcvideoenc: cedar h265/);
  assert.equal(r.encoder?.name, 'omxh264videoenc');
});

test('pipeline jalan H.265: omxh265videoenc → h265parse Annex B', () => {
  const args = argumenGst({ element: 'omxh265videoenc', codec: 'h265', props: ['target-bitrate', 'control-rate', 'interval-intraframes'] }, { bitrate: 520_000, gop: 25 });
  assert.deepEqual(args, [
    '-q', 'fdsrc', 'fd=0', '!', 'y4mdec', '!', 'videoconvert', '!', 'omxh265videoenc',
    'target-bitrate=520000', 'control-rate=constant', 'interval-intraframes=25',
    '!', 'h265parse', 'config-interval=-1', '!', 'video/x-h265,stream-format=byte-stream,alignment=au', '!', 'fdsink', 'fd=3', 'sync=false',
  ]);
});

test('PemotongAu H.265: VPS/SPS/PPS+IDR satu gambar, slice berikutnya gambar baru, keyframe IRAP', () => {
  const nal265 = (type, first, n = 4) => Buffer.concat([Buffer.from([(type << 1) & 0x7e, 0x01, first ? 0x80 : 0x00]), Buffer.alloc(n, type)]);
  const au1 = Buffer.concat([Buffer.from([0, 0, 0, 1]), nal265(32, false), Buffer.from([0, 0, 1]), nal265(33, false), Buffer.from([0, 0, 1]), nal265(34, false), Buffer.from([0, 0, 1]), nal265(19, true, 20)]);
  const au2 = Buffer.concat([Buffer.from([0, 0, 0, 1]), nal265(1, true, 10)]);
  const au3 = Buffer.concat([Buffer.from([0, 0, 0, 1]), nal265(1, true, 10)]);
  const dapat = [];
  const p = new PemotongAu((au, key) => dapat.push([au, key]), 'h265');
  const semua = Buffer.concat([au1, au2, au3]);
  for (let i = 0; i < semua.length; i += 3) p.push(semua.subarray(i, i + 3));
  assert.equal(dapat.length, 2);
  assert.deepEqual(dapat[0], [au1, true]);
  assert.deepEqual(dapat[1], [au2, false]);
  assert.deepEqual(pesanVideo('h265', 'baki', true, 1000, au1).subarray(0, 10), Buffer.concat([Buffer.from([9]), Buffer.from('h265:baki')]));
});

test('nama H.265 Allwinner (hevc) dikenali, dan daftar element gst-omx terbaca', async () => {
  const { codecDariElement, elemenOmx } = await import('./h264.js');
  assert.equal(codecDariElement('omxhevcvideoenc'), 'h265');
  assert.equal(codecDariElement('omxh265videoenc'), 'h265');
  assert.equal(codecDariElement('omxh264videoenc'), 'h264');
  const teks = 'Plugin Details:\n  Name                     omx\n\n  omxh264videoenc: OpenMAX H.264 Video Encoder\n  omxhevcvideodec: OpenMAX H.265 Video Decoder\n  omxmjpegvideoenc: OpenMAX MJPEG Video Encoder\n\n  3 features:\n';
  assert.deepEqual(elemenOmx(teks), ['omxh264videoenc', 'omxhevcvideodec', 'omxmjpegvideoenc']);
  assert.deepEqual(elemenOmx(''), []);
});

test('Cedar: omxhevcvideoenc dipakai untuk H.265 bila omxh265videoenc tidak ada dan uji encode lulus', async () => {
  const panggil = [];
  const jalankan = async (cmd, args) => {
    panggil.push([cmd, ...args].join(' '));
    if (cmd === 'gst-inspect-1.0') {
      if (args[0] === 'omxh265videoenc') return { ok: false, out: '', err: 'No such element or plugin' };
      return { ok: true, out: 'Element Properties:\n  name                : x\n', err: '' };
    }
    return { ok: true, out: '', err: '' };
  };
  const r = await cariEncoder({ platform: 'linux', ada: (n) => n === '/dev/cedar_dev', jalankan });
  assert.equal(r.encoderH265?.element, 'omxhevcvideoenc');
  assert.equal(r.encoderH265?.codec, 'h265');
  assert.ok(panggil.some((c) => c.includes('omxhevcvideoenc') && c.includes('h265parse')), 'uji encode lewat h265parse');
  assert.equal(r.encoder?.element, 'omxh264videoenc');
});

test('pustaka Cedar: tanda encoder H.265 di libvencoder, komponen OMX, dan gstomx.conf', async () => {
  const { periksaCedarLib, tandaH265, komponenOmx } = await import('./h264.js');
  assert.deepEqual(tandaH265(Buffer.from('\0\0H265EncInit\0xx\0VENC_CODEC_H265\0h264only\0')), ['H265EncInit', 'VENC_CODEC_H265']);
  assert.deepEqual(komponenOmx('component-name=OMX.allwinner.video.encoder.avc\n'), ['OMX.allwinner.video.encoder.avc']);
  const berkas = {
    '/usr/lib/libvencoder.so': Buffer.from('\0VencInit\0H265EncInit\0VENC_CODEC_H265\0'),
    '/usr/lib/libOmxVenc.so': Buffer.from('\0OMX.allwinner.video.encoder.avc\0OMX.allwinner.video.encoder.hevc\0'),
    '/usr/lib/libc.so.6': Buffer.from('h265 bukan cedar'),
    '/etc/xdg/gstomx.conf': Buffer.from('[omxh264videoenc]\ncore-name=/usr/lib/libOmxCore.so\ncomponent-name=OMX.allwinner.video.encoder.avc\n'),
  };
  const io = {
    folder: ['/usr/lib', '/tidak/ada'],
    conf: ['/etc/xdg/gstomx.conf', '/usr/share/gstreamer-1.0/gstomx.conf'],
    isi: (d) => {
      if (d !== '/usr/lib') throw new Error('ENOENT');
      return ['libvencoder.so', 'libOmxVenc.so', 'libc.so.6'];
    },
    ukuran: () => 100,
    baca: (p) => {
      if (!(p in berkas)) throw new Error('ENOENT');
      return berkas[p];
    },
  };
  const r = periksaCedarLib(io);
  assert.equal(r.h265, true);
  assert.deepEqual(r.lib.map((l) => l.path), ['/usr/lib/libOmxVenc.so', '/usr/lib/libvencoder.so']);
  assert.deepEqual(r.komponenEncoder, ['OMX.allwinner.video.encoder.avc', 'OMX.allwinner.video.encoder.hevc']);
  // gstomx.conf only turns the AVC (H.264) encoder into an element: H.265 is missing from the configuration only
  assert.deepEqual(r.gstomx, [{ path: '/etc/xdg/gstomx.conf', komponen: ['OMX.allwinner.video.encoder.avc'], h265: false }]);

  // a BSP without H.265 anywhere
  berkas['/usr/lib/libvencoder.so'] = Buffer.from('\0VencInit\0H264EncInit\0');
  berkas['/usr/lib/libOmxVenc.so'] = Buffer.from('\0OMX.allwinner.video.encoder.avc\0');
  assert.equal(periksaCedarLib(io).h265, false);

  // many libraries with long names: the report stays small enough for the server
  const banyak = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`libvenc_x${i}.so`, Buffer.from(Array.from({ length: 10 }, (_, j) => `\0Fungsi_H265_panjang_sekali_nomor_${i}_${j}\0`).join(''))]));
  const besar = periksaCedarLib({ ...io, isi: () => Object.keys(banyak), baca: (p) => banyak[p.split('/').pop()] ?? berkas[p] ?? (() => { throw new Error('x'); })() });
  assert.ok(JSON.stringify(besar).length <= 2500, `laporan ${JSON.stringify(besar).length} byte`);
  assert.equal(besar.h265, false, 'nama fungsi tanpa enc bukan tanda encoder');
});
