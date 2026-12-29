import { useEffect, useRef, useState } from 'react';
import type { ScaleReading, ScaleSource, Transaction } from '@rajaemas/shared';
import { JalurVideo } from './video';

export const getToken = () => localStorage.getItem('re_token');
export const setToken = (t: string | null) => {
  if (t) localStorage.setItem('re_token', t);
  else {
    localStorage.removeItem('re_token');
    localStorage.removeItem('re_peran');
  }
};
/**
 * Role of the signed-in account as last seen on this device. Only for the first paint: the page layout (CS header
 * vs. the other staff header) is chosen before /api/me answers, so the wrong header does not flash while it loads.
 */
export const peranTerakhir = () => localStorage.getItem('re_peran');
/**
 * Roles in the main layout (Figma "CS monitoring"): light header with the gold logo, the name opening the account
 * menu, and the pages as a floating pill menu at the bottom. Other staff roles keep the dark header with text links.
 */
// Every staff role uses the main (Figma) header now; CS keeps its own account menu, the others the pill menu.
export const GAYA_UTAMA = ['cs', 'headstore', 'finance', 'checker', 'admin', 'superadmin'];
export const gayaUtama = (role: string | null | undefined) => GAYA_UTAMA.includes(role ?? '');
export const ingatPeran = (role: string | undefined) => {
  if (role) localStorage.setItem('re_peran', role);
};

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const tok = getToken();
  if (opts.auth !== false && tok) headers.authorization = `Bearer ${tok}`;
  const res = await fetch(path, {
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && opts.auth !== false) {
    setToken(null);
    location.href = '/admin/login';
  }
  if (!res.ok) throw Object.assign(new Error(data.error ?? `HTTP ${res.status}`), { status: res.status });
  return data as T;
}

/**
 * A private file (KTP, raw / tablet photos): the server checks access, then answers with a short-lived link
 * (presigned bucket URL) that works in an <img src> or a new tab without the login header.
 */
export const tautanFile = (path: string) => api<{ url: string; expiresIn: number }>(`${path}${path.includes('?') ? '&' : '?'}url=1`).then((r) => r.url);

/** Download a file from a signed-in endpoint (Excel, PDF): fetched with the session, saved under the server's file name. */
export async function unduh(path: string, cadangan: string) {
  const tok = getToken();
  const res = await fetch(path, { headers: tok ? { authorization: `Bearer ${tok}` } : {} });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  const nama = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? cadangan;
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: nama });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export interface UnassignedXrf {
  id: string;
  /** null = no gold found in this shot (still attachable, as Au 0 %) */
  au: number | null;
  elements: Record<string, number>;
  method: string | null;
  sampleName: string | null;
  measuredAt: string;
  screenshotUrl: string | null;
  bestMatch: string | null;
  readingNo: number;
  serialNumber: string;
}

/**
 * Every camera picture, outside React state: at 10–20 pictures a second per camera, rendering the whole
 * console or tablet for each one would be far too heavy. <LiveImg> draws straight from here.
 */
export class FrameFeed {
  /** Newest picture to show (JPEG or WebP). */
  latest: Record<string, string> = {};
  /** Newest JPEG: the one to save as photo proof. */
  foto: Record<string, string> = {};
  private webpAt: Record<string, number> = {};
  private subs = new Map<string, Set<(src: string) => void>>();
  /** The same cameras as WebRTC video, when the counter's edge can encode H.264 (see video.ts). */
  readonly video = new JalurVideo(this);
  /** Staff screens show which path a camera uses now (WebRTC or JPEG). */
  tandai = false;
  /** WebP pictures are playing: the JPEG that comes beside them once a second is not drawn. */
  webp = (cam: string) => Date.now() - (this.webpAt[cam] ?? 0) < 2000;
  kosongkan() {
    this.latest = {};
    this.foto = {};
    this.webpAt = {};
  }
  push(cam: string, src: string, webp = false) {
    this.video.jpeg(cam);
    if (webp) this.webpAt[cam] = Date.now();
    else {
      this.foto[cam] = src;
      if (this.webp(cam)) return;
    }
    this.latest[cam] = src;
    this.subs.get(cam)?.forEach((fn) => fn(src));
  }
  subscribe(cam: string, fn: (src: string) => void) {
    const set = this.subs.get(cam) ?? new Set();
    this.subs.set(cam, set.add(fn));
    return () => void set.delete(fn);
  }
}

/** Can this browser show WebP? (Every current one; asked once, with a 1×1 picture.) */
const bisaWebp = new Promise<boolean>((resolve) => {
  const img = new Image();
  img.onload = () => resolve(img.width === 1);
  img.onerror = () => resolve(false);
  img.src = 'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';
});

/** A queue ticket called to this counter (queue machine API, or typed by CS). */
export interface AntrianCall {
  id: string;
  ticket: string;
  service: string | null;
  /** Transaction type of the ticket (chosen by the customer at the kiosk). */
  jenis: 'jual' | 'beli' | 'cek' | null;
  /** jual only: true = Buyback LM, false = Jual Perhiasan, null = the ticket does not say. */
  buybackLm?: boolean | null;
  source: 'api' | 'manual';
  /** dipanggil = waiting for CS; dilayani = its customer is the transaction now open. */
  status: 'dipanggil' | 'dilayani' | 'diganti' | 'batal';
  txId: string | null;
  recalls: number;
  calledAt: string;
  /** CS pressed "Mulai layanan" at the queue machine. */
  startedAt: string | null;
  /** Called, not started yet at the queue machine: the identity form stays locked. */
  menungguMulai: boolean;
}

export interface CounterLive {
  connected: boolean;
  ready: boolean; // first transaction state received
  tx: Transaction | null;
  /** Another CS is serving a customer at this counter (its transaction is not shown to this CS); null = no. */
  dipakai: { nama: string } | null;
  /** cam -> data URL, refreshed about once a second; every picture goes through `feed` (see LiveImg) */
  frames: Record<string, string>;
  feed: FrameFeed;
  scale: ScaleReading | null;
  /** Live weight from the scale's RS232 cable (edge Linux), shown on the scale camera frame; null = none. */
  scaleLive: ScaleReading | null;
  /** Weight source set on the counter's edge (rs232 / kamera); null = not reported (AI or manual). */
  scaleSource: ScaleSource | null;
  weighing: boolean;
  /** Last measurement from the water scale (density meter) on the edge; null = none. */
  airLive: { densitas: number | null; kadar: number | null; karat: number | null; beratUdara: number | null; beratAir: number | null; alat: string | null; raw: string | null; at: string } | null;
  /** Number on the water scale's display, read from its camera on the edge; null = not set up. */
  airCam: { value: number | null; stable: boolean; note: string | null; at: string } | null;
  agentOnline: boolean;
  unassigned: UnassignedXrf[];
  /** XRF analysis in progress: CS pressed "Mulai uji XRF" (mode device) or a PEDX PDF is being read. */
  xrfProcessing: { itemId: string; phase: string; startedAt?: string; mode?: 'device' | 'pdf' } | null;
  antrianCall: AntrianCall | null;
  /** Another counter of the branch is using the shared XRF analyzer (CS console only); null = free. */
  xrfLock: { counterId: string; counterNama: string; oleh: string | null; startedAt: string } | null;
  /** Water-scale test in progress: CS pressed "Mulai uji timbangan air". */
  airRun: { itemId: string; phase: string; startedAt: string } | null;
  /** Customer tablet (opts.kamera): the cameras shown now; the server sends only their pictures. */
  lihat: (cams: string[]) => void;
}

/**
 * Live counter state over WebSocket (reconnects automatically).
 * opts.kamera (customer tablet): no camera pictures until the page calls lihat(cams), then only those, as binary
 * messages (no JSON parse or base64 decode per picture: much lighter on an Android tablet).
 */
export function useCounterLive(path: string | null, opts: { kamera?: boolean } = {}): CounterLive {
  const [feed] = useState(() => new FrameFeed());
  const ref = useRef<WebSocket | null>(null);
  const dilihat = useRef<string[]>([]);
  const [lihat] = useState(() => (cams: string[]) => {
    const next = [...new Set(cams)].sort();
    if (next.join() === dilihat.current.join()) return;
    dilihat.current = next;
    const ws = ref.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'lihat', cams: next }));
  });
  const [s, setS] = useState<CounterLive>({
    lihat,
    feed,
    connected: false,
    ready: false,
    dipakai: null,
    tx: null,
    frames: {},
    scale: null,
    scaleLive: null,
    scaleSource: null,
    airLive: null,
    airCam: null,
    weighing: false,
    agentOnline: false,
    unassigned: [],
    xrfProcessing: null,
    antrianCall: null,
    xrfLock: null,
    airRun: null,
  });
  const kamera = !!opts.kamera;
  feed.tandai = !kamera;

  useEffect(() => {
    if (!path) return;
    let stop = false;
    let timer: number | undefined;
    let shownAt: Record<string, number> = {}; // cam -> last time its picture went into React state
    let liveTimer: number | undefined; // the RS232 weight disappears when the cable goes quiet
    // Binary pictures become blob: URLs. One is freed a few seconds after it is neither the newest picture nor the
    // one in React state (an <img> may still be loading it).
    const urlTerbaru: Record<string, string> = {};
    const urlState: Record<string, string> = {};
    const lepas = (url: string | undefined, cam: string) => {
      if (url?.startsWith('blob:')) setTimeout(() => url !== urlTerbaru[cam] && url !== urlState[cam] && URL.revokeObjectURL(url), 3000);
    };
    const gambar = (cam: string, src: string) => {
      const lama = urlTerbaru[cam];
      urlTerbaru[cam] = src;
      lepas(lama, cam);
      feed.push(cam, src);
      if (Date.now() - (shownAt[cam] ?? 0) < 900) return;
      shownAt[cam] = Date.now();
      const lamaState = urlState[cam];
      urlState[cam] = src;
      lepas(lamaState, cam);
      setS((p) => ({ ...p, frames: { ...p.frames, [cam]: src } }));
    };
    // shown only by LiveImg: photo proof and React state keep the JPEG
    const urlWebp: Record<string, string> = {};
    const gambarWebp = (cam: string, src: string) => {
      const lama = urlWebp[cam];
      urlWebp[cam] = src;
      if (lama) setTimeout(() => URL.revokeObjectURL(lama), 3000);
      feed.push(cam, src, true);
    };
    const open = async () => {
      const webp = await bisaWebp;
      if (stop) return;
      const q = `${path!.includes('?') ? '&' : '?'}webp=${webp ? 1 : 0}${kamera ? `&biner=1&lihat=${dilihat.current.join(',')}` : ''}`;
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}${q}`);
      ws.binaryType = 'arraybuffer';
      ref.current = ws;
      let sapa = kamera; // the first message means the server has joined us: tell it the cameras again (may have changed meanwhile)
      ws.onopen = () => {
        feed.video.pasang((msg) => {
          if (ws.readyState !== WebSocket.OPEN) return false;
          ws.send(JSON.stringify(msg));
          return true;
        });
        setS((p) => ({ ...p, connected: true }));
      };
      ws.onclose = () => {
        if (ref.current === ws) feed.video.pasang(null);
        setS((p) => ({ ...p, connected: false }));
        if (!stop) timer = window.setTimeout(open, 2000);
      };
      ws.onmessage = (e) => {
        if (sapa) {
          sapa = false;
          ws.send(JSON.stringify({ type: 'lihat', cams: dilihat.current }));
        }
        if (e.data instanceof ArrayBuffer) {
          // [length of the camera name][camera name][JPEG], or "webp:" + camera name and a WebP picture
          const b = new Uint8Array(e.data);
          const cam = String.fromCharCode(...b.subarray(1, 1 + b[0]));
          if (cam.startsWith('webp:')) return gambarWebp(cam.slice(5), URL.createObjectURL(new Blob([b.subarray(1 + b[0])], { type: 'image/webp' })));
          gambar(cam, URL.createObjectURL(new Blob([b.subarray(1 + b[0])], { type: 'image/jpeg' })));
          return;
        }
        const m = JSON.parse(e.data);
        if (m.type === 'video_jalur') return feed.video.aturJalur(m.cams ?? [], m.iceServers ?? []);
        if (m.type === 'webrtc') return feed.video.pesan(m);
        if (m.type === 'scale_live') {
          clearTimeout(liveTimer);
          if (m.reading) liveTimer = window.setTimeout(() => setS((p) => ({ ...p, scaleLive: null })), 3500);
        }
        if (m.type === 'frame') {
          gambar(m.cam, `data:image/jpeg;base64,${m.data}`);
          return;
        }
        if (m.type === 'agent' && !m.online) {
          shownAt = {};
          feed.kosongkan();
        }
        setS((p) => {
          switch (m.type) {
            case 'tx':
              return { ...p, tx: m.tx, dipakai: m.dipakai ?? null, ready: true };
            case 'scale':
              return { ...p, scale: m.reading, weighing: m.weighing };
            case 'scale_live':
              return { ...p, scaleLive: m.reading };
            case 'scale_source':
              return { ...p, scaleSource: m.source ?? null };
            case 'air_live':
              return { ...p, airLive: m.reading };
            case 'air_cam_live':
              return { ...p, airCam: m.reading };
            case 'agent':
              return { ...p, agentOnline: m.online, frames: m.online ? p.frames : {} };
            case 'xrf_processing':
              return { ...p, xrfProcessing: m.on ? { itemId: m.itemId, phase: m.phase, startedAt: m.startedAt, mode: m.mode ?? 'pdf' } : null };
            case 'xrf_lock':
              return { ...p, xrfLock: m.lock ?? null };
            case 'air_run':
              return { ...p, airRun: m.on ? { itemId: m.itemId, phase: m.phase, startedAt: m.startedAt } : null };
            case 'xrf_unassigned':
              return { ...p, unassigned: m.list };
            case 'antrian_call':
              return { ...p, antrianCall: m.call ?? null };
            default:
              return p;
          }
        });
      };
    };
    open();
    return () => {
      stop = true;
      clearTimeout(timer);
      clearTimeout(liveTimer);
      feed.video.pasang(null);
      ref.current?.close();
      for (const url of new Set([...Object.values(urlTerbaru), ...Object.values(urlState)])) if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    };
  }, [path, kamera]);

  return s;
}

export const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
