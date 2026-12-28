// H.264 pictures of an edge → RTP packets (RFC 6184, packetization-mode 1). Only cuts and wraps: nothing is decoded.
import { RtpHeader, RtpPacket } from 'werift';

/** NAL units of an Annex B picture, without their start codes. */
export function pecahNal(au: Buffer): Buffer[] {
  const out: Buffer[] = [];
  let start = -1;
  for (let i = au.indexOf(KODE); i >= 0; i = au.indexOf(KODE, i + 3)) {
    if (start >= 0) out.push(potongNol(au.subarray(start, i)));
    start = i + 3;
  }
  if (start >= 0) out.push(potongNol(au.subarray(start)));
  return out.filter((n) => n.length > 0);
}
const KODE = Buffer.from([0, 0, 1]);
/** The zero before a 4-byte start code belongs to the next unit (a NAL unit itself never ends in 0). */
function potongNol(n: Buffer): Buffer {
  let e = n.length;
  while (e > 0 && n[e - 1] === 0) e--;
  return n.subarray(0, e);
}
export const jenisNal = (n: Buffer) => n[0] & 0x1f;

/** RTP payloads of one picture: small units whole, large ones as FU-A fragments. */
export function muatanRtp(nals: Buffer[], maks = 1150): Buffer[] {
  const out: Buffer[] = [];
  for (const n of nals) {
    if (jenisNal(n) === 9) continue; // access unit delimiter: not needed in RTP
    if (n.length <= maks) {
      out.push(n);
      continue;
    }
    const ind = (n[0] & 0xe0) | 28;
    const type = n[0] & 0x1f;
    for (let i = 1; i < n.length; i += maks - 2) {
      const akhir = i + maks - 2 >= n.length;
      out.push(Buffer.concat([Buffer.from([ind, (i === 1 ? 0x80 : 0) | (akhir ? 0x40 : 0) | type]), n.subarray(i, i + maks - 2)]));
    }
  }
  return out;
}

/** One camera's pictures → numbered RTP packets. Sender-specific fields (SSRC, payload type) are set by werift. */
export class PengemasRtp {
  private seq = Math.floor(Math.random() * 65536);
  private sps: Buffer | null = null;
  private pps: Buffer | null = null;
  kemas(au: Buffer, key: boolean, atMs: number): RtpPacket[] {
    let nals = pecahNal(au);
    const sps = nals.find((n) => jenisNal(n) === 7);
    const pps = nals.find((n) => jenisNal(n) === 8);
    if (sps) this.sps = Buffer.from(sps);
    if (pps) this.pps = Buffer.from(pps);
    // a viewer starts at any keyframe: each one carries its parameter sets, also when the encoder sent them only once
    if (key && !sps && this.sps && this.pps) nals = [this.sps, this.pps, ...nals];
    const muatan = muatanRtp(nals);
    const timestamp = Math.round((atMs * 90) % 2 ** 32) >>> 0;
    return muatan.map((payload, i) => {
      this.seq = (this.seq + 1) & 0xffff;
      return new RtpPacket(new RtpHeader({ sequenceNumber: this.seq, timestamp, payloadType: 96, ssrc: 1, marker: i === muatan.length - 1 }), payload);
    });
  }
}
