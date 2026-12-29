// Live video of the counter cameras as WebRTC (H.264 encoded on the edge, forwarded by the server), with the JPEG pictures
// as the fallback. One connection per camera, only while the page draws that camera (LiveImg). JPEG shows until the video
// really plays, and again whenever it fails or stalls; WebRTC is then tried again later.
import type { FrameFeed } from './api';

const SEMUA = ['baki', 'timbangan', 'xrf', 'air'];
const HUBUNG_MS = 12_000; // from the offer to the first picture
const MACET_MS = 4_000; // no new picture for this long: show JPEG
const COBA_LAGI_MS = [15_000, 30_000, 60_000, 300_000];

interface Sambungan {
  id: string;
  pc: RTCPeerConnection;
  sejak: number;
  stream: MediaStream | null;
  main: boolean;
  /** Last new picture of the video, and JPEG pictures that arrived since. */
  gambarAt: number;
  jpegSejak: number;
}
type Dengar = (stream: MediaStream | null) => void;

export class JalurVideo {
  private cams: string[] = [];
  private iceServers: RTCIceServer[] = [];
  private pakai = new Map<string, Set<Dengar>>();
  private sambung = new Map<string, Sambungan>();
  private gagal = new Map<string, { kali: number; lagi: number }>();
  private jpegAt: Record<string, number> = {};
  /** Cameras whose picture reached this screen since the edge connected: a page draws a camera only after its first one. */
  private datang = new Set<string>();
  private lapor = '';
  private timer: number | undefined;
  private kirim: (msg: unknown) => boolean = () => false;
  constructor(private feed: FrameFeed) {}

  /** A new socket (or null: closed). The server forgets a screen's connections with its socket. */
  pasang(kirim: ((msg: unknown) => boolean) | null) {
    for (const cam of [...this.sambung.keys()]) this.tutup(cam);
    this.cams = [];
    this.datang.clear();
    this.lapor = '';
    this.kirim = kirim ?? (() => false);
    clearInterval(this.timer);
    if (kirim) this.timer = window.setInterval(() => this.periksa(), 1000);
  }

  /** {type: "video_jalur"}: the cameras this counter's edge can send as H.264; none = JPEG only. */
  aturJalur(cams: string[], iceServers: RTCIceServer[]) {
    this.cams = typeof RTCPeerConnection === 'undefined' ? [] : cams;
    this.iceServers = iceServers;
    this.gagal.clear();
    this.datang.clear();
    for (const cam of [...this.sambung.keys()]) if (!this.cams.includes(cam)) this.tutup(cam);
    this.periksa();
  }

  jpeg(cam: string) {
    this.datang.add(cam);
    const s = this.sambung.get(cam);
    if (s) s.jpegSejak++;
    const baru = Date.now() - (this.jpegAt[cam] ?? 0) > 5000;
    this.jpegAt[cam] = Date.now();
    if (baru) this.periksa();
  }

  /** LiveImg draws this camera; fn gets the stream while the video plays, null for JPEG. */
  tonton(cam: string, fn: Dengar) {
    const set = this.pakai.get(cam) ?? new Set();
    this.pakai.set(cam, set.add(fn));
    const s = this.sambung.get(cam);
    fn(s?.main ? s.stream : null);
    this.periksa();
    return () => {
      set.delete(fn);
      // a moment later: the next step of the page often draws the same camera again
      window.setTimeout(() => {
        if (!set.size && this.sambung.has(cam)) this.tutup(cam, 'pergi');
        this.kabari();
      }, 1500);
    };
  }

  private periksa() {
    const now = Date.now();
    for (const [cam, s] of this.sambung) {
      if (!s.main && now - s.sejak > HUBUNG_MS) this.jatuh(cam, 'waktu_habis');
      else if (s.main && now - s.gambarAt > MACET_MS) {
        // still, or only paused because the edge's cameras are off? JPEG tells: asked for again, and when it moves, the video is stuck
        s.main = false;
        s.sejak = now + 3_600_000;
        s.jpegSejak = 0;
        this.siarkan(cam, null);
      } else if (!s.main && s.sejak > now && s.jpegSejak >= 5) this.jatuh(cam, 'macet');
    }
    for (const cam of this.cams) {
      if (this.sambung.has(cam) || !this.pakai.get(cam)?.size) continue;
      if (now - (this.jpegAt[cam] ?? 0) > 5000) continue; // the camera is off
      if (now < (this.gagal.get(cam)?.lagi ?? 0)) continue;
      void this.mulai(cam);
    }
    this.kabari();
  }

  private async mulai(cam: string) {
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    let pc: RTCPeerConnection;
    try {
      pc = new RTCPeerConnection({ iceServers: this.iceServers });
    } catch {
      return this.jatuh(cam, 'lain');
    }
    const s: Sambungan = { id, pc, sejak: Date.now(), stream: null, main: false, gambarAt: 0, jpegSejak: 0 };
    this.sambung.set(cam, s);
    const ini = () => this.sambung.get(cam) === s;
    const tr = pc.addTransceiver('video', { direction: 'recvonly' });
    // H.265 first where this browser can decode it (Chrome 136+/Safari 18+ with hardware HEVC; Firefox offers
    // no H265 and simply keeps H.264). The server picks H.265 only when the edge can encode it too.
    try {
      const codecs = (window as any).RTCRtpReceiver?.getCapabilities?.('video')?.codecs as RTCRtpCodec[] | undefined;
      if (codecs?.length && typeof tr.setCodecPreferences === 'function') {
        const urut = [...codecs].sort((a, b) => Number(/H265/i.test(b.mimeType)) - Number(/H265/i.test(a.mimeType)));
        if (/H265/i.test(urut[0].mimeType)) tr.setCodecPreferences(urut);
      }
    } catch {
      /* codec preferences are a hint; the offer below still carries H.264 */
    }
    pc.onicecandidate = (e) => ini() && e.candidate && this.kirim({ type: 'webrtc', aksi: 'ice', id, cam, candidate: e.candidate.toJSON() });
    pc.onconnectionstatechange = () => ini() && pc.connectionState === 'failed' && this.jatuh(cam, 'ice');
    pc.ontrack = (e) => {
      s.stream = e.streams[0] ?? new MediaStream([e.track]);
      this.pantau(cam, s);
    };
    try {
      await pc.setLocalDescription(await pc.createOffer());
      if (!ini()) return;
      if (!/ H26[45]\//i.test(pc.localDescription!.sdp)) return this.jatuh(cam, 'tanpa_h264');
      if (!this.kirim({ type: 'webrtc', aksi: 'offer', id, cam, sdp: pc.localDescription!.sdp })) this.tutup(cam);
    } catch {
      if (ini()) this.jatuh(cam, 'lain');
    }
  }

  /** Plays the stream unseen to know when pictures really arrive (and go on arriving). */
  private pantau(cam: string, s: Sambungan) {
    let terakhir = 0;
    const t = window.setInterval(async () => {
      if (this.sambung.get(cam) !== s) return clearInterval(t);
      let n = 0;
      (await s.pc.getStats().catch(() => null))?.forEach((x: any) => {
        if (x.type === 'inbound-rtp' && x.kind === 'video') n = x.framesDecoded ?? 0;
      });
      if (this.sambung.get(cam) !== s || n <= terakhir) return;
      terakhir = n;
      s.gambarAt = Date.now();
      if (s.main) return;
      s.main = true;
      this.gagal.delete(cam);
      this.siarkan(cam, s.stream);
    }, 500);
  }

  /** {type: "webrtc"} from the server. */
  pesan(m: { id: string; cam: string; aksi: string; sdp?: string }) {
    const s = this.sambung.get(m.cam);
    if (!s || s.id !== m.id) return;
    if (m.aksi === 'answer') s.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp! }).catch(() => this.sambung.get(m.cam) === s && this.jatuh(m.cam, 'server'));
    else if (m.aksi === 'gagal') this.jatuh(m.cam, 'server');
  }

  /** Back to JPEG, and WebRTC again later (15 s, then longer). */
  private jatuh(cam: string, alasan: string) {
    const kali = (this.gagal.get(cam)?.kali ?? 0) + 1;
    this.gagal.set(cam, { kali, lagi: Date.now() + COBA_LAGI_MS[Math.min(kali, COBA_LAGI_MS.length) - 1] });
    this.tutup(cam, 'gagal', alasan);
  }
  private tutup(cam: string, sebab?: 'pergi' | 'gagal', alasan?: string) {
    const s = this.sambung.get(cam);
    if (s) {
      this.sambung.delete(cam);
      s.pc.close();
      if (sebab) this.kirim({ type: 'webrtc', aksi: 'tutup', id: s.id, cam, ...(alasan ? { alasan } : {}) });
    }
    this.siarkan(cam, null);
  }
  private siarkan(cam: string, stream: MediaStream | null) {
    this.pakai.get(cam)?.forEach((fn) => fn(stream));
    this.kabari();
  }

  /** The cameras that need no full-rate JPEG on this screen: playing as video, or not drawn at all (after their first picture). */
  private kabari() {
    if (!this.cams.length && !this.lapor) return;
    const cams = this.cams.length ? SEMUA.filter((c) => this.sambung.get(c)?.main || (this.datang.has(c) && !this.pakai.get(c)?.size)) : [];
    const key = `x${cams.join()}`;
    if (key !== this.lapor && this.kirim({ type: 'video_main', cams })) this.lapor = key;
  }
}
