// H.265 pictures of an edge → RTP packets (RFC 7798, non-interleaved). Only cuts and wraps: nothing is decoded.
import { RtpHeader, RtpPacket } from 'werift';
import { pecahNal } from './h264.ts';

/** HEVC NAL unit type: bits 1..6 of the first header byte. */
export const jenisNalH265 = (n: Buffer) => (n[0] >> 1) & 0x3f;
export const NAL_H265 = { VPS: 32, SPS: 33, PPS: 34, AUD: 35, FU: 49 } as const;

/**
 * RTP payloads of one picture: small units whole (single NAL unit packet), large ones as FU fragments
 * (payload header with type 49, then the FU header S/E/FuType, then the rest of the NAL after its 2-byte header).
 */
export function muatanRtpH265(nals: Buffer[], maks = 1150): Buffer[] {
  const out: Buffer[] = [];
  for (const n of nals) {
    if (n.length < 2 || jenisNalH265(n) === NAL_H265.AUD) continue; // access unit delimiter: not needed in RTP
    if (n.length <= maks) {
      out.push(n);
      continue;
    }
    const type = jenisNalH265(n);
    // payload header: forbidden bit + FU type + layerId/tid of the original NAL
    const hdr = Buffer.from([(n[0] & 0x81) | (NAL_H265.FU << 1), n[1]]);
    const isi = maks - 3; // payload header (2) + FU header (1)
    for (let i = 2; i < n.length; i += isi) {
      const akhir = i + isi >= n.length;
      out.push(Buffer.concat([hdr, Buffer.from([(i === 2 ? 0x80 : 0) | (akhir ? 0x40 : 0) | type]), n.subarray(i, i + isi)]));
    }
  }
  return out;
}

/** One camera's H.265 pictures → numbered RTP packets. Sender-specific fields (SSRC, payload type) are set by werift. */
export class PengemasRtpH265 {
  private seq = Math.floor(Math.random() * 65536);
  private vps: Buffer | null = null;
  private sps: Buffer | null = null;
  private pps: Buffer | null = null;
  kemas(au: Buffer, key: boolean, atMs: number): RtpPacket[] {
    let nals = pecahNal(au);
    const cari = (type: number) => nals.find((n) => jenisNalH265(n) === type);
    const vps = cari(NAL_H265.VPS);
    const sps = cari(NAL_H265.SPS);
    const pps = cari(NAL_H265.PPS);
    if (vps) this.vps = Buffer.from(vps);
    if (sps) this.sps = Buffer.from(sps);
    if (pps) this.pps = Buffer.from(pps);
    // a viewer starts at any keyframe: each one carries VPS/SPS/PPS, also when the encoder sent them only once
    if (key && (!vps || !sps || !pps) && this.vps && this.sps && this.pps)
      nals = [this.vps, this.sps, this.pps, ...nals.filter((n) => ![NAL_H265.VPS, NAL_H265.SPS, NAL_H265.PPS].includes(jenisNalH265(n) as any))];
    const muatan = muatanRtpH265(nals);
    const timestamp = Math.round((atMs * 90) % 2 ** 32) >>> 0;
    return muatan.map((payload, i) => {
      this.seq = (this.seq + 1) & 0xffff;
      return new RtpPacket(new RtpHeader({ sequenceNumber: this.seq, timestamp, payloadType: 96, ssrc: 1, marker: i === muatan.length - 1 }), payload);
    });
  }
}
