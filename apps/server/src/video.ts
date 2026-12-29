// Live video of a counter: H.265/H.264 from the edge (Orange Pi, encoded there) forwarded to the browsers as WebRTC.
//
// - H.265 is preferred where edge (Cedar VE omxh265videoenc) and browser (Chrome 136+/Safari 18+ with hardware
//   HEVC; Firefox has no HEVC WebRTC) both can; otherwise H.264, otherwise JPEG/WebP. The first viewer's offer
//   picks the stream's codec; later viewers must offer that codec or stay on JPEG while the stream runs.
// - The edge says what it can do ({type: "edge_capabilities", h264, h265, encoder, encoderH265}); without a codec,
//   or with H264_STREAM off, nothing here runs and the cameras stay JPEG (realtime.ts, Redis frame shards).
// - The process holding the edge's socket also holds the WebRTC connections of its cameras, so the video itself never
//   goes through Redis. A browser on another process is reached through it: only offers and answers (a few KB) pass
//   over the room channel (video_sinyal / video_jawab).
// - The edge encodes a camera only while somebody watches it: h264_start with the first viewer (size, rate and bitrate
//   come from here), h264_stop after the last one.
// - Beside the video the edge keeps sending one JPEG a second per camera (photo proof, AI reading: the same snapshots
//   as before), and the full JPEG rate only while a screen shows that camera without WebRTC.
import { createHmac, randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import type { MediaStreamTrack, RTCPeerConnection } from 'werift';
import { env } from './env.ts';
import { onBackplane, originId, publish } from './backplane.ts';
import { PengemasRtp } from './h264.ts';
import { PengemasRtpH265 } from './h265.ts';

export type CodecVideo = 'h265' | 'h264';

type Cam = string;
export interface KemampuanEdge {
  h264: boolean;
  encoder: string | null;
  h265: boolean;
  encoderH265: string | null;
  version: string | null;
  cams: string[];
  camsH265: string[];
  /** Cameras it can also send as WebP (webp.js on the edge); [] = JPEG only. */
  webp: string[];
  webpAlasan: string | null;
  alasan: string | null;
  alasanH265: string | null;
  perangkat: unknown;
}

/** What this module needs from the room (realtime.ts), given at start to avoid a circular import. */
interface Ruang {
  /** The edge socket this process holds for the counter. */
  agent: (counterId: string) => WebSocket | null;
  /** Counters that socket serves. */
  counters: (ws: WebSocket) => string[];
  /** Send to one screen of this process; false when it is gone. */
  keLayar: (layar: string, msg: unknown) => boolean;
  /** Cameras the screens of this counter (on this process) show as pictures: only JPEG, or WebP if there is any. */
  butuhJpeg: (counterId: string) => { jpeg: Cam[]; webp: Cam[] };
}
let ruang: Ruang;
export function mulaiVideo(r: Ruang) {
  ruang = r;
}

// ---------- Which counters ----------
const kodeCabang = new Map<string, string>(); // counter → branch code, for the pilot list
export const ingatCabang = (counterId: string, kode: string) => void kodeCabang.set(counterId, kode.toLowerCase());
const diizinkan = (counterId: string) =>
  env.h264Stream === 'on' || (env.h264Stream === 'pilot' && (env.h264Pilot.includes(counterId.toLowerCase()) || env.h264Pilot.includes(kodeCabang.get(counterId) ?? '')));

const webpDiizinkan = (counterId: string) =>
  env.frameWebp === 'on' || (env.frameWebp === 'pilot' && (env.frameWebpPilot.includes(counterId.toLowerCase()) || env.frameWebpPilot.includes(kodeCabang.get(counterId) ?? '')));

const kemampuan = new WeakMap<WebSocket, KemampuanEdge>();
export function bacaKemampuan(msg: any): KemampuanEdge {
  const teks = (v: unknown, n: number) => (typeof v === 'string' && v ? v.slice(0, n) : null);
  const kamera = (v: unknown[]) => v.filter((c): c is string => typeof c === 'string' && /^[a-z]{1,20}$/.test(c)).slice(0, 8);
  return {
    h264: msg?.h264 === true,
    encoder: teks(msg?.encoder, 40),
    h265: msg?.h265 === true,
    encoderH265: teks(msg?.encoderH265, 40),
    version: teks(msg?.version, 20),
    // not named: every camera
    cams: Array.isArray(msg?.cams) ? kamera(msg.cams) : ['baki', 'timbangan', 'xrf', 'air'],
    camsH265: Array.isArray(msg?.camsH265) ? kamera(msg.camsH265) : msg?.h265 === true && Array.isArray(msg?.cams) ? kamera(msg.cams) : [],
    webp: msg?.webp === true && Array.isArray(msg.webpCams) ? kamera(msg.webpCams) : [],
    webpAlasan: teks(msg?.webpAlasan, 200),
    alasan: teks(msg?.alasan, 300),
    alasanH265: teks(msg?.alasanH265, 300),
    perangkat: msg?.perangkat && JSON.stringify(msg.perangkat).length < 4000 ? msg.perangkat : null,
  };
}
export const kemampuanEdge = (ws: WebSocket | null) => (ws && kemampuan.get(ws)) || null;

// ---------- Capability logging ----------
// Why an edge is (not) on H.264 must be readable in the server log: before this, an edge reporting h264: false
// (e.g. an Allwinner board whose Cedar encoder the agent did not know) left no trace here at all.
type LogVideo = Pick<typeof console, 'log' | 'warn'>;
let logVideo: LogVideo = console;
/** Tests: capture the capability/offer log lines. */
export const setLogVideo = (l: LogVideo) => void (logVideo = l);

/**
 * The Cedar library check of edge 1.8.3+: can the board's own Allwinner encoder library do H.265 at all, which OpenMAX
 * encoder components it has, and which ones gstomx.conf turns into GStreamer elements.
 */
function ringkasCedarLib(c: any): string {
  if (!c || typeof c !== 'object') return '';
  const daftar = (v: unknown, n: number) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, n).map((x: string) => x.slice(0, 60)) : []);
  const lib = Array.isArray(c.lib) ? c.lib.slice(0, 12).map((l: any) => `${String(l?.path ?? '?').split('/').pop()}${daftar(l?.h265, 4).length ? `:${daftar(l.h265, 4).join('|')}` : ''}`) : [];
  const conf = Array.isArray(c.gstomx) ? c.gstomx.slice(0, 3).map((g: any) => daftar(g?.komponen, 10).join('|') || '-') : [];
  return `, cedar_lib_h265=${c.h265 === true ? 'ada' : c.h265 === false ? 'tidak' : '?'}, cedar_lib=[${lib.join(',')}], omx_encoder=[${daftar(c.komponenEncoder, 10).join(',')}], gstomx_conf=[${conf.join(';')}]`;
}

/** One line with everything that decides the path: encoder, reason, and the board facts behind it. */
export function ringkasKemampuan(k: KemampuanEdge): string {
  const p: any = k.perangkat && typeof k.perangkat === 'object' ? k.perangkat : {};
  const ya = (v: unknown) => (v === true ? 'ada' : v === false ? 'tidak' : '?');
  return (
    `h265=${k.h265} encoderH265=${k.encoderH265 ?? '-'} camsH265=[${k.camsH265.join(',')}] alasanH265=${k.alasanH265 ?? '-'} ` +
    `h264=${k.h264} encoder=${k.encoder ?? '-'} versi=${k.version ?? '-'} cams=[${k.cams.join(',')}] ` +
    `alasan=${k.alasan ?? '-'} webp=[${k.webp.join(',')}] webpAlasan=${k.webpAlasan ?? '-'} ` +
    `perangkat={model=${p.model ?? '?'}, cedar_dev=${ya(p.cedarDev)}, cedar_dev_ve2=${ya(p.cedarDevVe2)}, ` +
    `mpp_service=${ya(p.mppService)}, gst_omxh265videoenc=${ya(p.gstOmxH265)}, gst_omxhevcvideoenc=${ya(p.gstOmxHevc)}, gst_omxh264videoenc=${ya(p.gstOmx)}, gst_mpph264enc=${ya(p.gstMpp)}, ffmpeg_h264_rkmpp=${ya(p.ffmpegRkmpp)}, ` +
    // every element of the board's gst-omx build (edge 1.8.3+): shows whether the image has any H.265/HEVC encoder at all
    `gst_omx=[${Array.isArray(p.gstOmxElemen) ? p.gstOmxElemen.filter((x: unknown) => typeof x === 'string' && /^omx[a-z0-9]{1,40}$/i.test(x)).slice(0, 40).join(',') : '?'}]` +
    ringkasCedarLib(p.cedarLib) +
    '}'
  );
}

/** Why kameraVideo is empty for this counter, or null when it is not. */
export function alasanKameraVideoKosong(counterId: string, k: KemampuanEdge | null): string | null {
  if (k && diizinkan(counterId) && ((k.h265 && env.h265Stream !== 'off' && k.camsH265.length) || (k.h264 && k.cams.length))) return null;
  if (!k) return 'edge belum melaporkan edge_capabilities';
  if (env.h264Stream === 'off') return 'H264_STREAM=off di server';
  if (!k.h264 && !k.h265) return `edge melaporkan h265=false (${k.alasanH265 ?? 'tanpa alasan'}) dan h264=false (${k.alasan ?? 'tanpa alasan'})`;
  if (!diizinkan(counterId)) return `H264_STREAM=pilot dan counter/cabang ini tidak ada di H264_PILOT (cabang=${kodeCabang.get(counterId) ?? '?'})`;
  return 'edge melaporkan codec tapi cams kosong (tidak ada kamera yang bisa di-encode)';
}

/** Codecs this edge may send for one camera, H.265 first. */
export function codecKamera(counterId: string, k: KemampuanEdge | null, cam: string): CodecVideo[] {
  if (!k || !diizinkan(counterId)) return [];
  return [
    ...(k.h265 && env.h265Stream !== 'off' && k.camsH265.includes(cam) ? (['h265'] as const) : []),
    ...(k.h264 && k.cams.includes(cam) ? (['h264'] as const) : []),
  ];
}

/** Video codecs in a browser offer SDP, in offer order. */
export function codecOffer(sdp: string): CodecVideo[] {
  const out: CodecVideo[] = [];
  for (const m of String(sdp).matchAll(/^a=rtpmap:\d+ (H265|H264)\//gim)) {
    const c = m[1].toLowerCase() as CodecVideo;
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

/**
 * Codec for a new viewer: H.265 first when browser offer + edge both can, else H.264, else null.
 * A stream already running keeps its codec (one encode per camera); a viewer without it gets null.
 */
export function pilihCodec(counterId: string, k: KemampuanEdge | null, cam: string, sdp: string, streamCodec: CodecVideo | null): CodecVideo | null {
  const bisa = codecKamera(counterId, k, cam);
  const offer = codecOffer(sdp);
  if (streamCodec) return bisa.includes(streamCodec) && offer.includes(streamCodec) ? streamCodec : null;
  return bisa.find((c) => offer.includes(c)) ?? null;
}

/** The edge told what it can encode (on connect, and again when its encoder stops working or its cameras change). */
export function terimaKemampuan(ws: WebSocket, msg: any) {
  const baru = bacaKemampuan(msg);
  const lama = kemampuan.get(ws);
  kemampuan.set(ws, baru);
  // the same report again (assign, camera change) is not news; a changed one is, with its reason
  if (!lama || ringkasKemampuan(lama) !== ringkasKemampuan(baru))
    (baru.h264 || baru.h265 ? logVideo.log : logVideo.warn)(`[video] edge_capabilities ${ringkasKemampuan(baru)}`);
  for (const [cam, s] of streams.get(ws) ?? [])
    if (s.codec === 'h265' ? !baru.h265 || !baru.camsH265.includes(cam) : !baru.h264 || !baru.cams.includes(cam)) tutupStream(s, 'edge tidak lagi mengirim codec stream ini');
  return baru;
}

/** Last empty reason logged per counter, so kameraVideo (called on every screen/edge change) logs once per change. */
const kosongTerakhir = new Map<string, string>();

/** The cameras a screen of this counter may open as WebRTC ([] = JPEG only, logged once per reason). */
export function kameraVideo(counterId: string, k: KemampuanEdge | null): Cam[] {
  const cams = k && diizinkan(counterId) ? [...new Set([...(k.h265 && env.h265Stream !== 'off' ? k.camsH265 : []), ...(k.h264 ? k.cams : [])])] : [];
  if (cams.length) kosongTerakhir.delete(counterId);
  else if (k) {
    // only once an edge has reported: before that there is nothing to diagnose yet
    const alasan = alasanKameraVideoKosong(counterId, k) ?? 'tidak diketahui';
    if (kosongTerakhir.get(counterId) !== alasan) {
      kosongTerakhir.set(counterId, alasan);
      logVideo.warn(`[video] kameraVideo kosong counter=${counterId}: ${alasan} (${ringkasKemampuan(k)}, H264_STREAM=${env.h264Stream})`);
    }
  }
  return cams;
}

/** The cameras this counter's edge sends as WebP: only those it cannot send as H.264, which is lighter still. */
function kameraWebp(counterId: string, k: KemampuanEdge | null): Cam[] {
  if (!k?.webp.length || !webpDiizinkan(counterId)) return [];
  const h264 = kameraVideo(counterId, k);
  return k.webp.filter((c) => !h264.includes(c));
}
/** Both paths off: nothing of this file runs for the pictures. */
const mati = () => env.h264Stream === 'off' && env.frameWebp === 'off';

// ---------- Counters for /metrics ----------
export const videoMetrik = { sinyalGagal: 0, iceGagal: 0, fallback: new Map<string, number>(), offerDitolak: new Map<string, number>() };
const catatFallback = (alasan: string) => videoMetrik.fallback.set(alasan, (videoMetrik.fallback.get(alasan) ?? 0) + 1);
/** An offer the server refused, by bounded category (metric label), always with a log line naming counter/camera. */
function offerDitolak(kategori: string, counterId: string, cam: string, detail: string) {
  videoMetrik.offerDitolak.set(kategori, (videoMetrik.offerDitolak.get(kategori) ?? 0) + 1);
  logVideo.warn(`[video] offer ditolak counter=${counterId} cam=${cam} kategori=${kategori}: ${detail}`);
}

// ---------- Streams of the edges held here ----------
interface Penonton {
  id: string; // of the browser's connection attempt
  layar: string;
  proses: string;
  counterId: string;
  pc: RTCPeerConnection;
  track: MediaStreamTrack;
  tersambung: boolean;
  tenggat?: NodeJS.Timeout;
  /** Late candidates of the browser that arrived before its offer was applied. */
  siap: Promise<void>;
}
interface Stream {
  ws: WebSocket;
  cam: Cam;
  counterId: string; // main counter of the edge (metrics label)
  /** Codec of the running encode (first viewer picked it); null while nobody watches. */
  codec: CodecVideo | null;
  penonton: Map<string, Penonton>;
  mulai: boolean; // h264_start sent
  berhenti?: NodeJS.Timeout;
  kemas: PengemasRtp;
  kemasH265: PengemasRtpH265;
  bytes: number;
  gambar: number;
  terakhir: number;
  /** bits a second over the last few seconds */
  bitrate: number;
  jendela: { at: number; bytes: number };
}
const streams = new Map<WebSocket, Map<Cam, Stream>>();
const semuaStream = () => [...streams.values()].flatMap((m) => [...m.values()]);
export const statVideo = () =>
  semuaStream().map((s) => ({
    counterId: s.counterId,
    cam: s.cam,
    codec: s.codec ?? 'h264',
    aktif: s.mulai && Date.now() - s.terakhir < 5000,
    bitrate: Date.now() - s.terakhir < 5000 ? Math.round(s.bitrate) : 0,
    bytes: s.bytes,
    penonton: [...s.penonton.values()].filter((p) => p.tersambung).length,
  }));

function streamOf(ws: WebSocket, cam: Cam): Stream {
  let m = streams.get(ws);
  if (!m) {
    streams.set(ws, (m = new Map()));
    ws.once('close', () => {
      for (const s of streams.get(ws)?.values() ?? []) tutupStream(s, 'edge terputus');
      streams.delete(ws);
    });
  }
  let s = m.get(cam);
  if (!s)
    m.set(
      cam,
      (s = { ws, cam, counterId: ruang.counters(ws)[0] ?? '', codec: null, penonton: new Map(), mulai: false, kemas: new PengemasRtp(), kemasH265: new PengemasRtpH265(), bytes: 0, gambar: 0, terakhir: 0, bitrate: 0, jendela: { at: 0, bytes: 0 } }),
    );
  return s;
}
const keEdge = (ws: WebSocket, msg: unknown) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(msg));

function aturStream(s: Stream) {
  if (s.penonton.size) {
    clearTimeout(s.berhenti);
    s.berhenti = undefined;
    if (s.mulai) return;
    s.mulai = true;
    s.counterId = ruang.counters(s.ws)[0] ?? s.counterId;
    const codec = s.codec ?? 'h264';
    logVideo.log(`[video] stream mulai counter=${s.counterId} cam=${s.cam} codec=${codec} bitrate=${codec === 'h265' ? env.h265Bitrate : env.h264Bitrate}`);
    keEdge(s.ws, {
      type: 'h264_start',
      codec,
      counterId: s.counterId,
      cam: s.cam,
      width: env.h264Width,
      fps: env.h264Fps,
      bitrate: codec === 'h265' ? env.h265Bitrate : env.h264Bitrate,
      gop: env.h264Gop,
    });
  } else if (s.mulai && !s.berhenti) {
    // a page reload leaves and comes back within a second or two: the camera would restart twice for it
    s.berhenti = setTimeout(() => {
      s.berhenti = undefined;
      if (s.penonton.size) return;
      s.mulai = false;
      s.codec = null;
      s.bitrate = 0;
      keEdge(s.ws, { type: 'h264_stop', counterId: s.counterId, cam: s.cam });
    }, BERHENTI_MS);
    s.berhenti.unref?.();
  }
}
const BERHENTI_MS = 3000;

function tutupStream(s: Stream, alasan: string) {
  for (const p of [...s.penonton.values()]) lepasPenonton(s, p, alasan);
}

/** Pictures: ["h265:"|"h264:" + cam] binary message of the edge. True when it was one. */
export function terimaVideo(ws: WebSocket, raw: unknown): boolean {
  const b = Buffer.isBuffer(raw) ? raw : Array.isArray(raw) ? Buffer.concat(raw) : null;
  if (!b || b.length < 7 || b[0] < 6 || !['h264:', 'h265:'].includes(b.toString('latin1', 1, 6))) return false;
  const codec = b.toString('latin1', 1, 5) as CodecVideo;
  const n = b[0];
  const s = streams.get(ws)?.get(b.toString('latin1', 6, 1 + n));
  if (s && s.codec !== codec) return true; // late pictures of the previous codec after a switch
  if (!s?.mulai || b.length <= 10 + n) return true; // nobody asked for it (any more)
  const key = (b[1 + n] & 1) === 1;
  const at = b.readDoubleBE(2 + n);
  const au = b.subarray(10 + n);
  const now = Date.now();
  s.bytes += au.length;
  s.gambar++;
  s.terakhir = now;
  if (now - s.jendela.at >= 3000) {
    if (now - s.jendela.at < 10_000) s.bitrate = ((s.bytes - s.jendela.bytes) * 8000) / (now - s.jendela.at);
    s.jendela = { at: now, bytes: s.bytes };
  }
  if (!Number.isFinite(at)) return true;
  const paket = codec === 'h265' ? s.kemasH265.kemas(au, key, at) : s.kemas.kemas(au, key, at);
  for (const p of s.penonton.values()) if (p.tersambung) for (const x of paket) p.track.writeRtp(x.clone());
  return true;
}

// ---------- WebRTC ----------
/** STUN/TURN servers; TURN with a shared secret gets a login that expires (coturn use-auth-secret). */
export function iceServers(now = Date.now()): { urls: string; username?: string; credential?: string }[] {
  const out: { urls: string; username?: string; credential?: string }[] = env.webrtcStun.map((urls) => ({ urls }));
  for (const urls of env.webrtcTurn) {
    if (env.webrtcTurnSecret) {
      const username = `${Math.floor(now / 1000) + 6 * 3600}:monitor-cs`;
      out.push({ urls, username, credential: createHmac('sha1', env.webrtcTurnSecret).update(username).digest('base64') });
    } else out.push({ urls, username: env.webrtcTurnUser, credential: env.webrtcTurnPassword });
  }
  return out;
}

/**
 * UDP ports of this process. Cluster workers of a pod share its address, and Node hands a UDP port bound by two workers
 * to both of them, so each worker gets its own part of the range. Never leave werift to bind an ephemeral UDP port
 * (port 0) inside a cluster worker: Node's cluster shared-handle path asserts (ERR_INTERNAL_ASSERTION in
 * node:internal/cluster/child) and the worker dies on every stream start, dropping the realtime sockets it holds
 * (photo updates to the client view included). WEBRTC_UDP_PORTS unset therefore still gets this default range.
 */
export const RENTANG_PORT_BAWAAN: [number, number] = [40000, 40399];
export function rentangPort(rentang: [number, number] | null, slot: number, jumlah: number): [number, number] | undefined {
  if (!rentang) return undefined;
  const per = Math.floor((rentang[1] - rentang[0] + 1) / Math.max(1, jumlah));
  if (per < 2) return rentang;
  const a = rentang[0] + per * slot;
  return [a, a + per - 1];
}

let werift: typeof import('werift') | null = null;

/**
 * RTP codec parameters for the answer. werift has no useH265 helper (supportedVideoCodecs has no H265), but it
 * negotiates a generic RTCRtpCodecParameters video/H265 fine (verified against a werift peer offering H265+H264:
 * answer carries a=rtpmap H265/90000). fmtp: Main profile, main tier, level 3.1, single RTP stream (RFC 7798).
 */
export function codecRtp(w: typeof import('werift'), codec: CodecVideo) {
  if (codec === 'h264') return w.useH264();
  return new w.RTCRtpCodecParameters({
    mimeType: 'video/H265',
    clockRate: 90000,
    rtcpFeedback: [{ type: 'nack' }, { type: 'nack', parameter: 'pli' }, { type: 'goog-remb' }],
    parameters: 'profile-id=1;tier-flag=0;level-id=93;tx-mode=SRST',
  } as any);
}

async function tambahPenonton(proses: string, layar: string, counterId: string, m: any) {
  const ws = ruang.agent(counterId);
  const id = String(m.id);
  const cam = String(m.cam);
  const balas = (msg: Record<string, unknown>) => jawab(proses, layar, { type: 'webrtc', id, cam, ...msg });
  if (!ws || !kameraVideo(counterId, kemampuanEdge(ws)).includes(cam)) {
    videoMetrik.sinyalGagal++;
    offerDitolak(!ws ? 'tanpa_edge' : 'tanpa_h264', counterId, cam, !ws ? 'edge counter ini tidak tersambung ke proses mana pun' : (alasanKameraVideoKosong(counterId, kemampuanEdge(ws)) ?? `kamera ${cam} tidak ada di daftar video edge`));
    return balas({ aksi: 'gagal', alasan: 'Video H.265/H.264 tidak tersedia di edge ini' });
  }
  const s = streamOf(ws, cam);
  // H.265 first where browser + edge both can; a running stream keeps its codec for every viewer
  const codec = pilihCodec(counterId, kemampuanEdge(ws), cam, String(m.sdp ?? ''), s.penonton.size ? s.codec : null);
  if (!codec) {
    videoMetrik.sinyalGagal++;
    const offer = codecOffer(String(m.sdp ?? '')).join(',') || 'tanpa H265/H264';
    offerDitolak(
      s.penonton.size && s.codec ? 'codec_tidak_cocok' : 'tanpa_codec',
      counterId,
      cam,
      s.penonton.size && s.codec
        ? `stream berjalan ${s.codec}, offer browser: ${offer} (layar ini tetap JPEG selama stream jalan)`
        : `offer browser: ${offer}; edge bisa: ${codecKamera(counterId, kemampuanEdge(ws), cam).join(',') || 'tidak ada'}`,
    );
    return balas({ aksi: 'gagal', alasan: 'Browser ini tidak mendukung codec video edge (H.265/H.264)' });
  }
  if (!s.penonton.size && s.mulai && s.codec !== codec) {
    // idle stream of the other codec (stop timer pending): restart the encode in the new codec
    clearTimeout(s.berhenti);
    s.berhenti = undefined;
    s.mulai = false;
    keEdge(ws, { type: 'h264_stop', counterId, cam });
  }
  s.codec = codec;
  if (s.penonton.size >= env.webrtcMaxPenonton) {
    videoMetrik.sinyalGagal++;
    offerDitolak('penonton_penuh', counterId, cam, `${s.penonton.size} penonton (batas ${env.webrtcMaxPenonton})`);
    return balas({ aksi: 'gagal', alasan: 'penonton kamera ini sudah penuh' });
  }
  let p: Penonton | undefined;
  try {
    werift ??= await import('werift');
    const { RTCPeerConnection, MediaStreamTrack } = werift;
    const pc = new RTCPeerConnection({
      // only the stream's codec: the browser must not pick the other one
      codecs: { video: [codecRtp(werift, codec)] },
      iceServers: iceServers(),
      iceUseDefaultStunServer: false,
      iceUseIpv6: false,
      iceUseTcp: false,
      icePortRange: rentangPort(env.webrtcPorts ?? RENTANG_PORT_BAWAAN, Number(process.env.WORKER_SLOT) || 0, env.clusterWorkers),
      iceAdditionalHostAddresses: env.webrtcPublicIps.length ? env.webrtcPublicIps : undefined,
    });
    const track = new MediaStreamTrack({ kind: 'video' });
    let siap = () => {};
    const ini: Penonton = { id, layar, proses, counterId, pc, track, tersambung: false, siap: new Promise<void>((r) => (siap = r)) };
    p = ini;
    pc.addTransceiver(track, { direction: 'sendonly' });
    pc.connectionStateChange.subscribe((st) => {
      if (st === 'connected') {
        clearTimeout(ini.tenggat);
        ini.tersambung = true;
      } else if (st === 'failed' || st === 'disconnected' || st === 'closed') {
        if (!s.penonton.has(id)) return;
        videoMetrik.iceGagal++;
        lepasPenonton(s, ini, `koneksi WebRTC ${st}`);
      }
    });
    ini.tenggat = setTimeout(() => {
      if (!s.penonton.has(id) || ini.tersambung) return;
      videoMetrik.iceGagal++;
      lepasPenonton(s, ini, 'koneksi WebRTC tidak tersambung (UDP/TURN)');
    }, 15_000);
    ini.tenggat.unref?.();
    s.penonton.set(id, ini);
    aturStream(s); // the camera starts while the connection is made
    await pc.setRemoteDescription({ type: 'offer', sdp: String(m.sdp) });
    siap();
    await pc.setLocalDescription(await pc.createAnswer());
    const sdp = pc.localDescription?.sdp ?? '';
    if (!new RegExp(`^a=rtpmap:\\d+ ${codec.toUpperCase()}/`, 'im').test(sdp) || /^m=video 0 /m.test(sdp))
      throw new Error(`browser tidak mendukung ${codec === 'h265' ? 'H.265' : 'H.264'}`);
    if (!s.penonton.has(id)) return; // left meanwhile
    balas({ aksi: 'answer', sdp });
  } catch (e: any) {
    videoMetrik.sinyalGagal++;
    offerDitolak('sdp', counterId, cam, String(e?.message ?? e).slice(0, 200));
    if (p && s.penonton.has(id)) lepasPenonton(s, p, String(e?.message ?? e).slice(0, 200));
    else balas({ aksi: 'gagal', alasan: String(e?.message ?? e).slice(0, 200) });
  }
}

function lepasPenonton(s: Stream, p: Penonton, alasan: string | null) {
  if (!s.penonton.delete(p.id)) return;
  clearTimeout(p.tenggat);
  void Promise.resolve(p.pc.close()).catch(() => {});
  if (alasan) jawab(p.proses, p.layar, { type: 'webrtc', id: p.id, cam: s.cam, aksi: 'gagal', alasan });
  aturStream(s);
}

/** Offer, candidate or goodbye of a screen, on the process holding the edge. */
function sinyal(proses: string, layar: string, counterId: string, m: any) {
  if (m.aksi === 'offer') return void tambahPenonton(proses, layar, counterId, m);
  for (const s of semuaStream()) {
    // m.id missing: everything of that screen (its socket closed)
    for (const p of [...s.penonton.values()]) {
      if (p.layar !== layar || (m.id && p.id !== m.id)) continue;
      if (m.aksi === 'tutup') lepasPenonton(s, p, null);
      else if (m.aksi === 'ice' && m.candidate) void p.siap.then(() => p.pc.addIceCandidate(m.candidate)).catch(() => {});
    }
  }
}
function jawab(proses: string, layar: string, msg: unknown) {
  if (proses === originId) ruang.keLayar(layar, msg);
  else publish({ t: 'video_jawab', counterId: '', proses, layar, msg });
}

/** A signalling message {type: "webrtc", aksi, …} of a screen on this process. */
export function sinyalLayar(counterId: string, layar: string, m: any) {
  if (!['offer', 'ice', 'tutup'].includes(m?.aksi)) return;
  if (m.aksi === 'offer' && (typeof m.id !== 'string' || typeof m.cam !== 'string' || typeof m.sdp !== 'string' || m.sdp.length > 60_000)) {
    videoMetrik.sinyalGagal++;
    offerDitolak('offer_tidak_sah', counterId, String(m.cam ?? '?').slice(0, 20), 'id/cam/sdp tidak lengkap atau sdp terlalu besar');
    return;
  }
  const bersih = { aksi: m.aksi, id: m.id, cam: m.cam, sdp: m.sdp, candidate: m.candidate };
  // a screen never closes another screen's connection: "layar" is set here, not by the browser
  if (m.aksi === 'tutup' && typeof m.alasan === 'string') catatFallback(ALASAN.has(m.alasan) ? m.alasan : 'lain');
  if (ruang.agent(counterId)) sinyal(originId, layar, counterId, bersih);
  else publish({ t: 'video_sinyal', counterId, layar, m: bersih });
}
/** Why a browser went back to JPEG (metric label; anything else counts as "lain"). */
const ALASAN = new Set(['ice', 'waktu_habis', 'server', 'tanpa_h264', 'macet']);
export const layarTutup = (counterId: string, layar: string) => sinyalLayar(counterId, layar, { aksi: 'tutup' });

onBackplane((ev) => {
  if (ev.t === 'video_sinyal' && ruang?.agent(String(ev.counterId))) sinyal(String(ev.o), String(ev.layar), String(ev.counterId), ev.m ?? {});
  else if (ev.t === 'video_jawab' && ev.proses === originId) ruang?.keLayar(String(ev.layar), ev.msg);
  else if (ev.t === 'jpeg_butuh') {
    const k = String(ev.counterId);
    const m = butuhLain.get(k) ?? new Map();
    m.set(String(ev.o), { jpeg: Array.isArray(ev.cams) ? ev.cams : [], webp: Array.isArray(ev.webp) ? ev.webp : [], until: Date.now() + 25_000 });
    butuhLain.set(k, m);
    aturJpeg(k);
  }
});

// ---------- JPEG rate beside the video ----------
/** counter → other process → cameras its screens show as JPEG (heartbeat, expires by itself). */
const butuhLain = new Map<string, Map<string, { jpeg: Cam[]; webp: Cam[]; until: number }>>();
const jpegTerakhir = new WeakMap<WebSocket, string>();
const butuhTerakhir = new Map<string, string>();

/** A screen came, left, or changed what it shows: the edge's process hears which cameras still need full-rate JPEG. */
export function kabariJpeg(counterId: string, denyut = false) {
  if (mati()) return;
  const { jpeg: cams, webp } = ruang.butuhJpeg(counterId);
  const key = `${cams}|${webp}`;
  if (ruang.agent(counterId)) aturJpeg(counterId);
  else if (denyut ? cams.length || webp.length : butuhTerakhir.get(counterId) !== key) publish({ t: 'jpeg_butuh', counterId, cams, webp });
  butuhTerakhir.set(counterId, key);
}

/** edge → camera → when a screen last wanted its WebP pictures. A camera stops WEBP_LEPAS_MS after that (each start or stop pauses its picture for a moment). */
const webpJalan = new WeakMap<WebSocket, Map<Cam, number>>();
const WEBP_LEPAS_MS = 10_000;
/** Cameras an edge held here sends as WebP now (for /metrics). */
export const webpAktif = (counterId: string) => [...(webpJalan.get(ruang.agent(counterId)!)?.keys() ?? [])];

/** One JPEG a second for a camera no screen shows as JPEG; the configured rate otherwise. WebP only while a screen wants it. */
function aturJpeg(counterId: string) {
  const ws = ruang.agent(counterId);
  if (!ws) return;
  const ids = ruang.counters(ws);
  const k = kemampuanEdge(ws);
  const bisaWebp = new Set(ids.flatMap((id) => kameraWebp(id, k)));
  const hidup = [...new Set([...ids.flatMap((id) => kameraVideo(id, k)), ...bisaWebp])];
  if (!hidup.length && !jpegTerakhir.has(ws)) return;
  const butuh = ids.flatMap((id) => [ruang.butuhJpeg(id), ...[...(butuhLain.get(id)?.values() ?? [])].filter((x) => x.until > Date.now())]);
  const mauWebp = new Set(butuh.flatMap((x) => x.webp));
  const penuh = new Set([...butuh.flatMap((x) => x.jpeg), ...[...mauWebp].filter((c) => !bisaWebp.has(c))]);

  const jalan = webpJalan.get(ws) ?? new Map<Cam, number>();
  webpJalan.set(ws, jalan);
  for (const cam of bisaWebp)
    if (mauWebp.has(cam)) {
      if (!jalan.has(cam)) keEdge(ws, { type: 'webp_start', counterId, cam, fps: env.frameMaxFps, quality: env.frameWebpQuality });
      jalan.set(cam, Date.now());
    }
  for (const [cam, at] of jalan)
    if (!bisaWebp.has(cam) || (!mauWebp.has(cam) && Date.now() - at > WEBP_LEPAS_MS)) {
      jalan.delete(cam);
      keEdge(ws, { type: 'webp_stop', counterId, cam });
    }

  const jarang = hidup.filter((c) => !penuh.has(c)).sort();
  const lama = (jpegTerakhir.get(ws) ?? '').split(',').filter(Boolean);
  if (lama.join() === jarang.join()) return;
  jpegTerakhir.set(ws, jarang.join());
  for (const cam of new Set([...lama, ...jarang])) if (lama.includes(cam) !== jarang.includes(cam)) keEdge(ws, { type: 'jpeg_rate', cam, fps: jarang.includes(cam) ? 1 : null });
}
/** Every few seconds from realtime.ts, for the counters with a screen or edge here. */
export function denyutVideo(counterId: string) {
  if (mati()) return;
  kabariJpeg(counterId, true);
}
export const idLayar = () => randomUUID();

/** Old name (realtime.ts). */
export const terimaH264 = terimaVideo;
