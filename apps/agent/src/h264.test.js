// Encoder selection (h264.js): Allwinner Cedar VE first, Rockchip MPP as fallback, never a software encoder.
// The board is faked through cariEncoder's injectable dependencies: which /dev nodes exist, and what
// gst-inspect / gst-launch / ffmpeg answer.
import assert from 'node:assert/strict';
import test from 'node:test';
import { argumenGst, cariEncoder, jalurEncoder, propertiGst, propsOmx } from './h264.js';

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
        if (args.includes('omxh264videoenc') && cmd === 'gst-inspect-1.0') return { ok: true, out: INSPECT_OMX, err: '' };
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
});

test('Orange Pi 4 Pro (cedar_dev): omxh264videoenc dipilih, props dari gst-inspect', async () => {
  const { deps, panggilan } = papan(['/dev/cedar_dev']);
  const { encoder, alasan } = await cariEncoder(deps);
  assert.equal(alasan, null);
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
    if (cmd === 'gst-inspect-1.0' && args.includes('omxh264videoenc')) return { ok: true, out: INSPECT_OMX, err: '' };
    if (args.some((a) => a.startsWith('target-bitrate='))) return gagal('ERROR: wrong type for property');
    return { ok: true, out: '', err: '' };
  });
  const { encoder, alasan } = await cariEncoder(deps);
  assert.equal(alasan, null);
  assert.equal(encoder.name, 'omxh264videoenc');
  assert.deepEqual(encoder.props, []);
});

test('Cedar ada tapi element tidak ada: alasan menyebut omxh264videoenc, bukan Rockchip', async () => {
  const { deps } = papan(['/dev/cedar_dev'], (cmd, args) =>
    cmd === 'gst-inspect-1.0' && args.includes('omxh264videoenc') ? gagal('No such element or plugin') : { ok: true, out: '', err: '' },
  );
  const { encoder, alasan } = await cariEncoder(deps);
  assert.equal(encoder, null);
  assert.match(alasan, /omxh264videoenc: element tidak ada/);
  assert.doesNotMatch(alasan, /mpp_service/);
});

test('Cedar gagal uji, Rockchip ada: jatuh ke mpph264enc', async () => {
  const { deps } = papan(['/dev/cedar_dev', '/dev/mpp_service'], (cmd, args) => {
    if (cmd === 'gst-inspect-1.0' && args.includes('omxh264videoenc')) return { ok: true, out: INSPECT_OMX, err: '' };
    if (args.includes('omxh264videoenc')) return gagal('cedar: open failed');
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
    if (cmd === 'gst-inspect-1.0' && args.includes('omxh264videoenc')) return { ok: true, out: INSPECT_OMX, err: '' };
    if (cmd === 'gst-inspect-1.0' && args.includes('y4mdec')) return gagal('No such element');
    return { ok: true, out: '', err: '' };
  });
  const { encoder, alasan } = await cariEncoder(deps);
  assert.equal(encoder, null);
  assert.match(alasan, /y4mdec tidak ada \(pasang gstreamer1\.0-plugins-bad\)/);
});
