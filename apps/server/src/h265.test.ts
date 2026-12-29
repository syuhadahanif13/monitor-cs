// H.265 pictures → RTP (h265.ts, RFC 7798): single NAL, FU fragmentation, VPS/SPS/PPS on every keyframe.
import assert from 'node:assert/strict';
import test from 'node:test';
import { PengemasRtpH265, jenisNalH265, muatanRtpH265 } from './h265.ts';
import { pecahNal } from './h264.ts';

const nal = (type: number, n: number, first = true) =>
  Buffer.concat([Buffer.from([(type << 1) & 0x7e, 0x01, first ? 0x80 : 0x00]), Buffer.alloc(n, type + 1)]);
const au = (...nals: Buffer[]) => Buffer.concat(nals.flatMap((n) => [Buffer.from([0, 0, 0, 1]), n]));

test('RTP H.265: NAL kecil utuh, AUD dibuang, NAL besar jadi FU type 49 yang bisa disusun lagi', () => {
  const besar = nal(19, 3000);
  const m = muatanRtpH265([nal(32, 10), nal(35, 2), besar]);
  assert.deepEqual(m.map((x) => jenisNalH265(x)), [32, 49, 49, 49]);
  assert.ok(m.every((x) => x.length <= 1150));
  const fu = m.slice(1);
  assert.equal(fu[0][2] & 0x80, 0x80, 'S bit di fragmen pertama');
  assert.equal(fu.at(-1)![2] & 0x40, 0x40, 'E bit di fragmen terakhir');
  assert.ok(fu.every((x) => (x[2] & 0x3f) === 19), 'FuType = tipe NAL asal (IDR 19)');
  const susun = Buffer.concat([Buffer.from([(19 << 1) & 0x7e, 0x01]), ...fu.map((x) => x.subarray(3))]);
  assert.deepEqual(susun, besar);
});

test('keyframe selalu membawa VPS/SPS/PPS, juga bila encoder mengirimnya sekali saja', () => {
  const k = new PengemasRtpH265();
  const p1 = k.kemas(au(nal(32, 10), nal(33, 8), nal(34, 4), nal(19, 100)), true, 1000);
  assert.deepEqual(p1.map((x) => jenisNalH265(x.payload)), [32, 33, 34, 19]);
  const p2 = k.kemas(au(nal(19, 100)), true, 1100); // parameter sets only sent once by the encoder
  assert.deepEqual(p2.map((x) => jenisNalH265(x.payload)), [32, 33, 34, 19]);
  const p3 = k.kemas(au(nal(1, 50)), false, 1200);
  assert.deepEqual(p3.map((x) => jenisNalH265(x.payload)), [1]);
  assert.equal(p3[0].header.marker, true);
  assert.equal(new Set(p2.map((x) => x.header.timestamp)).size, 1);
  assert.deepEqual(pecahNal(au(nal(32, 3))).map(jenisNalH265), [32]);
});
