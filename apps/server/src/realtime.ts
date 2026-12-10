import type { WebSocket } from 'ws';
import type { ScaleReading, ScaleSource } from '@rajaemas/shared';
import { one, q } from './db.ts';
import { forDisplay, loadActiveTx } from './txview.ts';
import { fileUrl } from './storage.ts';
import { onPanggilan, panggilanCounter } from './antrian.ts';

/** Device XRF readings not yet attached to an item, for this counter (or un-stamped). */
/**
 * Device readings CS may still attach on counter $1: not attached yet, and received during the transaction
 * now on the counter — readings from an earlier customer never carry over (no transaction: none).
 */
export const XRF_SESI_SQL = `item_id IS NULL AND (counter_id = $1 OR counter_id IS NULL)
  AND created_at >= (SELECT t.created_at FROM counters c JOIN transactions t ON t.id = c.active_tx_id WHERE c.id = $1)`;

export async function unassignedXrf(counterId: string) {
  const rows = await q<any>(
    `SELECT id, au, elements, method, name AS sample_name, measured_at, photo_path,
            best_match, reading_no, serial_number
       FROM xrf_device_readings
      WHERE ${XRF_SESI_SQL}
      ORDER BY measured_at DESC
      LIMIT 50`,
    [counterId],
  );
  return rows.map((r) => ({
    id: r.id,
    au: r.au,
    elements: r.elements,
    method: r.method,
    sampleName: r.sample_name,
    measuredAt: r.measured_at.toISOString(),
    screenshotUrl: fileUrl(r.photo_path),
    bestMatch: r.best_match,
    readingNo: r.reading_no,
    serialNumber: r.serial_number,
  }));
}

export async function publishUnassigned(counterId: string) {
  broadcast(counterId, { type: 'xrf_unassigned', list: await unassignedXrf(counterId) }, 'staff');
}

// Device readings are written by a separate ingestor process (not in-process), so the server
// polls for new ones while a counter console is open and pushes them live. Keeps the "angka
// bergerak saat pengetesan" feel: a fresh reading pops into the console as soon as it is pulled.
const xrfSig = new Map<string, string>();
let xrfTimer: NodeJS.Timeout | null = null;
export function startXrfWatch() {
  if (xrfTimer) return;
  xrfTimer = setInterval(async () => {
    for (const [counterId, r] of rooms) {
      if (![...r.clients].some((c) => c.kind === 'staff')) continue;
      try {
        const row = await one<{ n: number; m: Date | null }>(
          `SELECT count(*)::int AS n, max(created_at) AS m FROM xrf_device_readings WHERE ${XRF_SESI_SQL}`,
          [counterId],
        );
        const sig = `${row?.n ?? 0}:${row?.m ? row.m.getTime() : 0}`;
        if (xrfSig.get(counterId) !== sig) {
          xrfSig.set(counterId, sig);
          await publishUnassigned(counterId);
        }
      } catch {
        /* abaikan error polling sementara */
      }
    }
  }, 2500);
  xrfTimer.unref?.();
}

export type CamRole = 'baki' | 'timbangan' | 'xrf' | 'air';
type Kind = 'staff' | 'display';

interface Client {
  ws: WebSocket;
  kind: Kind;
  /** Cameras whose picture is still on its way to this screen → a newer one arrived meanwhile. */
  sending: Map<CamRole, boolean>;
}

/** Newest picture of a camera; decoded only when the server itself needs it (AI reading, photo proof). */
class Frame {
  readonly at = Date.now();
  readonly data: string;
  private decoded?: Buffer;
  constructor(data: string) {
    this.data = data;
  }
  get buf(): Buffer {
    return (this.decoded ??= Buffer.from(this.data, 'base64'));
  }
}

interface Room {
  clients: Set<Client>;
  agent: WebSocket | null;
  /** Browser cameras (laptop/tablet webcam via /admin/kamera); they add frames next to the edge. */
  deviceCams: Set<WebSocket>;
  frames: Map<CamRole, Frame>;
  scale: ScaleReading | null;
  weighing: boolean;
  previewUntil: number; // cameras on without a transaction (e.g. KTP photo)
  previewTimer?: NodeJS.Timeout;
  /** Last status reported by the edge app (Linux edge ≥ 1.1), for the /edge panel. */
  edgeStatus: Record<string, unknown> | null;
  edgeAt: number;
  /** Last weight from the edge (Linux edge): the scale's RS232 cable, or the edge's own reading of the
   *  scale LCD in the camera (no AI). Preferred over the server's AI camera reading. */
  deviceScale: { value: number | null; stable: boolean; note: string | null; at: number; source: 'rs232' | 'kamera' } | null;
  /** Last measurement from the water scale (density meter) on the edge. */
  deviceAir: DeviceAir | null;
  deviceAirFoto: Buffer | null; // water-scale camera when deviceAir came in
  /** Water-scale display read from its camera on the edge (latest number). */
  airCam: { value: number | null; stable: boolean; note: string | null; at: string } | null;
  /** XRF test started by CS ("Mulai uji XRF"): the customer tablet animates until it stops. */
  xrfRun: { itemId: string; phase: string; startedAt: number } | null;
  xrfRunTimer?: NodeJS.Timeout;
  /** Water-scale test started by CS ("Mulai uji timbangan air"): the customer tablet animates until it stops. */
  airRun: { itemId: string; phase: string; startedAt: number } | null;
  airRunTimer?: NodeJS.Timeout;
}

const rooms = new Map<string, Room>();

export function room(counterId: string): Room {
  let r = rooms.get(counterId);
  if (!r) {
    r = { clients: new Set(), agent: null, deviceCams: new Set(), frames: new Map(), scale: null, weighing: false, previewUntil: 0, edgeStatus: null, edgeAt: 0, deviceScale: null, deviceAir: null, deviceAirFoto: null, airCam: null, xrfRun: null, airRun: null };
    rooms.set(counterId, r);
  }
  return r;
}

function send(ws: WebSocket, msg: unknown) {
  if (ws.readyState === ws.OPEN) ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
}

export function broadcast(counterId: string, msg: unknown, only?: Kind) {
  const data = JSON.stringify(msg);
  for (const c of room(counterId).clients) if (!only || c.kind === only) send(c.ws, data);
}

// A ticket called to this counter by the queue machine (or scanned by CS): shown on the CS console.
onPanggilan((counterId, call) => broadcast(counterId, { type: 'antrian_call', call }, 'staff'));

export async function publishTx(counterId: string) {
  // One database round trip (remote database): the counter's active transaction is looked up inside the queries.
  const tx = await loadActiveTx(counterId);
  broadcast(counterId, { type: 'tx', tx }, 'staff');
  broadcast(counterId, { type: 'tx', tx: tx && forDisplay(tx) }, 'display');
  // Cameras only stream while a customer is being served or CS asked for a short
  // preview (KTP photo before the transaction exists). Saves branch bandwidth.
  const r = room(counterId);
  const on = (!!tx && tx.status === 'aktif') || r.previewUntil > Date.now();
  if (r.agent) send(r.agent, { type: 'active', on });
  for (const d of r.deviceCams) send(d, { type: 'active', on });
}

export function setPreview(counterId: string, seconds: number) {
  const r = room(counterId);
  clearTimeout(r.previewTimer);
  r.previewUntil = seconds > 0 ? Date.now() + seconds * 1000 : 0;
  if (seconds > 0) r.previewTimer = setTimeout(() => void publishTx(counterId), seconds * 1000 + 50);
  void publishTx(counterId);
}

export async function joinClient(counterId: string, ws: WebSocket, kind: Kind) {
  const r = room(counterId);
  const entry: Client = { ws, kind, sending: new Map() };
  r.clients.add(entry);
  ws.on('close', () => r.clients.delete(entry));
  send(ws, { type: 'agent', online: camsOnline(r) });
  send(ws, { type: 'scale', reading: r.scale, weighing: r.weighing });
  send(ws, { type: 'scale_live', reading: deviceScaleReading(r) });
  send(ws, { type: 'scale_source', source: scaleSource(counterId) });
  send(ws, { type: 'air_live', reading: r.deviceAir });
  if (r.airCam) send(ws, { type: 'air_cam_live', reading: r.airCam });
  send(ws, xrfRunMsg(r));
  send(ws, airRunMsg(r));
  if (kind === 'staff') {
    send(ws, { type: 'xrf_unassigned', list: await unassignedXrf(counterId) });
    send(ws, { type: 'antrian_call', call: await panggilanCounter(counterId) });
    startXrfWatch();
  }
  await publishTx(counterId); // transaction first, camera frames after
  for (const cam of r.frames.keys()) sendFrame(r, entry, cam);
}

const XRF_RUN_IDLE_MS = 5 * 60_000; // stops by itself when CS forgets "Selesai"

function xrfRunMsg(r: Room) {
  return r.xrfRun
    ? { type: 'xrf_processing', on: true, itemId: r.xrfRun.itemId, phase: r.xrfRun.phase, startedAt: new Date(r.xrfRun.startedAt).toISOString(), mode: 'device' }
    : { type: 'xrf_processing', on: false };
}

/** CS starts / stops the XRF test of an item; every screen of the counter follows. */
export function setXrfRun(counterId: string, run: { itemId: string; phase: string } | null) {
  const r = room(counterId);
  clearTimeout(r.xrfRunTimer);
  r.xrfRun = run ? { ...run, startedAt: Date.now() } : null;
  if (run) r.xrfRunTimer = setTimeout(() => setXrfRun(counterId, null), XRF_RUN_IDLE_MS);
  broadcast(counterId, xrfRunMsg(r));
}

/** Back to the CS-started state (after a PDF was read): running test → keep animating, else off. */
export function publishXrfRun(counterId: string) {
  broadcast(counterId, xrfRunMsg(room(counterId)));
}

/** A reading arrived from the analyzer while the test runs: keep it running (reset the idle stop). */
export function touchXrfRun(counterId: string) {
  const r = room(counterId);
  if (!r.xrfRun) return;
  clearTimeout(r.xrfRunTimer);
  r.xrfRunTimer = setTimeout(() => setXrfRun(counterId, null), XRF_RUN_IDLE_MS);
}

const AIR_RUN_IDLE_MS = 5 * 60_000; // stops by itself when CS forgets to save or cancel

function airRunMsg(r: Room) {
  return r.airRun
    ? { type: 'air_run', on: true, itemId: r.airRun.itemId, phase: r.airRun.phase, startedAt: new Date(r.airRun.startedAt).toISOString() }
    : { type: 'air_run', on: false };
}

/** CS starts / stops the water-scale test of an item; every screen of the counter follows. */
export function setAirRun(counterId: string, run: { itemId: string; phase: string } | null) {
  const r = room(counterId);
  clearTimeout(r.airRunTimer);
  r.airRun = run ? { ...run, startedAt: Date.now() } : null;
  if (run) r.airRunTimer = setTimeout(() => setAirRun(counterId, null), AIR_RUN_IDLE_MS);
  broadcast(counterId, airRunMsg(r));
}

/** A water-scale result was saved: the test of that item is over. */
export function endAirRun(counterId: string, itemId: string) {
  if (room(counterId).airRun?.itemId === itemId) setAirRun(counterId, null);
}

/** The scale LCD area (counter scale_roi) to the edge, which reads the display itself. */
export async function sendScaleRoi(counterId: string) {
  const r = room(counterId);
  if (!r.agent) return;
  const c = await one<{ scale_roi: unknown }>('SELECT scale_roi FROM counters WHERE id = $1', [counterId]);
  if (r.agent) send(r.agent, { type: 'scale_roi', roi: c?.scale_roi ?? null });
}

/** The water-scale display area (counter air_roi) to the edge, which reads that display itself. */
export async function sendAirRoi(counterId: string) {
  const r = room(counterId);
  if (!r.agent) return;
  const c = await one<{ air_roi: unknown }>('SELECT air_roi FROM counters WHERE id = $1', [counterId]);
  if (r.agent) send(r.agent, { type: 'air_roi', roi: c?.air_roi ?? null });
}

export function joinAgent(counterId: string, ws: WebSocket) {
  const r = room(counterId);
  r.agent?.close(4000, 'replaced');
  r.agent = ws;
  broadcast(counterId, { type: 'agent', online: true });
  void publishTx(counterId);
  void sendScaleRoi(counterId).catch(() => {});
  void sendAirRoi(counterId).catch(() => {});

  r.edgeStatus = null;
  ws.on('message', (raw) => {
    const msg = parse(raw);
    if (msg?.type === 'edge_status' && msg.status && typeof msg.status === 'object' && String(raw).length < 50_000) {
      r.edgeStatus = msg.status;
      r.edgeAt = Date.now();
      publishScaleSource(counterId);
      return;
    }
    if (msg?.type === 'air_device' && msg.reading && typeof msg.reading === 'object') {
      const x = msg.reading;
      const num = (v: unknown, a: number, z: number) => {
        const n = Number(v);
        return v != null && Number.isFinite(n) && n >= a && n <= z ? Math.round(n * 1000) / 1000 : null;
      };
      r.deviceAir = {
        densitas: num(x.densitas, 1, 22),
        kadar: num(x.kadar, 0, 100),
        karat: num(x.karat, 1, 24),
        beratUdara: num(x.beratUdara, 0.001, 5000),
        beratAir: num(x.beratAir, 0, 5000),
        alat: typeof x.alat === 'string' ? x.alat.slice(0, 30) : null,
        raw: typeof x.raw === 'string' ? x.raw.slice(0, 400) : null,
        at: new Date().toISOString(),
      };
      // proof: the water-scale camera at the moment the measurement finished (the display shows the result)
      r.deviceAirFoto = latestFrame(counterId, 'air', 15_000);
      broadcast(counterId, { type: 'air_live', reading: r.deviceAir });
      return;
    }
    if (msg?.type === 'air_cam' && msg.reading && typeof msg.reading === 'object') {
      const v = Number(msg.reading.value);
      r.airCam = {
        value: msg.reading.value == null || !Number.isFinite(v) || v < 0 || v > 100_000 ? null : Math.round(v * 10000) / 10000,
        stable: !!msg.reading.stable,
        note: typeof msg.reading.note === 'string' ? msg.reading.note.slice(0, 120) : null,
        at: new Date().toISOString(),
      };
      broadcast(counterId, { type: 'air_cam_live', reading: r.airCam });
      return;
    }
    if (msg?.type === 'scale_device' && msg.reading && typeof msg.reading === 'object') {
      const v = Number(msg.reading.value);
      r.deviceScale = {
        value: msg.reading.value == null || !Number.isFinite(v) || v < 0 || v > 100_000 ? null : Math.round(v * 1000) / 1000,
        stable: !!msg.reading.stable,
        note: typeof msg.reading.note === 'string' ? msg.reading.note.slice(0, 120) : null,
        at: Date.now(),
        source: msg.reading.source === 'kamera' ? 'kamera' : 'rs232',
      };
      deviceScaleHook?.(counterId);
      // Live weight on the scale camera frame (console + customer tablet), weighing or not.
      broadcast(counterId, { type: 'scale_live', reading: deviceScaleReading(r) });
      return;
    }
    onFrameMessage(counterId, raw);
  });
  ws.on('close', () => {
    if (r.agent === ws) {
      r.agent = null;
      r.edgeStatus = null;
      publishScaleSource(counterId);
      broadcast(counterId, { type: 'agent', online: camsOnline(r) });
    }
  });
}

const camsOnline = (r: Room) => !!r.agent || r.deviceCams.size > 0;

/** A browser using its own camera(s) as frame source for this counter. */
export function joinDeviceCam(counterId: string, ws: WebSocket) {
  const r = room(counterId);
  r.deviceCams.add(ws);
  broadcast(counterId, { type: 'agent', online: true });
  void publishTx(counterId);
  ws.on('message', (raw) => onFrameMessage(counterId, raw));
  ws.on('close', () => {
    r.deviceCams.delete(ws);
    broadcast(counterId, { type: 'agent', online: camsOnline(r) });
  });
}

function parse(raw: unknown): any {
  try {
    return JSON.parse(String(raw));
  } catch {
    return null;
  }
}

/**
 * The scale source set on the counter's edge (its status, every 5 s): the screens and the weighing
 * loop follow it — with RS232 the camera is never read for the weight.
 */
export function scaleSource(counterId: string): ScaleSource | null {
  const r = room(counterId);
  const st = r.edgeStatus as any;
  if (!r.agent || !st || Date.now() - r.edgeAt > 30_000) return null;
  const mode = st.config?.scale?.mode ?? st.scale?.mode;
  if (mode === 'rs232') return { mode: 'rs232', ok: !!st.scale?.ok, state: typeof st.scale?.state === 'string' ? st.scale.state.slice(0, 120) : null };
  if (st.lcd) return { mode: 'kamera', ok: !!st.lcd.roi, state: null };
  return null;
}
const lastSource = new Map<string, string>();
function publishScaleSource(counterId: string) {
  const src = scaleSource(counterId);
  const key = JSON.stringify(src);
  if (lastSource.get(counterId) === key) return;
  lastSource.set(counterId, key);
  broadcast(counterId, { type: 'scale_source', source: src });
}

/** The edge weight as a ScaleReading for the screens (null = no fresh weight from the edge). */
function deviceScaleReading(r: Room): ScaleReading | null {
  const d = r.deviceScale;
  if (!d || Date.now() - d.at > 3000) return null;
  return { value: d.value, stable: d.stable && d.value != null && d.value > 0, at: new Date(d.at).toISOString(), note: d.value == null ? d.note : null, source: d.source };
}

let deviceScaleHook: ((counterId: string) => void) | null = null;
/** scale.ts: called on every RS232 weight from an edge. */
export function onDeviceScale(fn: (counterId: string) => void) {
  deviceScaleHook = fn;
}

/** Send a command to the counter's edge (panel /edge). False when no edge is connected. */
export function sendToAgent(counterId: string, msg: unknown): boolean {
  const a = room(counterId).agent;
  if (!a || a.readyState !== a.OPEN) return false;
  a.send(JSON.stringify(msg));
  return true;
}

function onFrameMessage(counterId: string, raw: unknown) {
  const msg = parse(raw);
  if (!msg) return;
  if (msg.type === 'frame' && ['baki', 'timbangan', 'xrf', 'air'].includes(msg.cam) && typeof msg.data === 'string') {
    const r = room(counterId);
    const f = new Frame(msg.data);
    r.frames.set(msg.cam, f);
    if (!r.clients.size) return;
    const text = frameText(msg.cam, f);
    for (const c of r.clients) sendFrame(r, c, msg.cam, text);
  }
}

const frameText = (cam: CamRole, f: Frame) => JSON.stringify({ type: 'frame', cam, data: f.data, at: f.at });

/**
 * One picture per camera at a time to each screen: a screen on a slow connection skips pictures (and gets
 * the newest one next) instead of falling further and further behind at 10–20 pictures a second.
 */
function sendFrame(r: Room, c: Client, cam: CamRole, text?: string) {
  if (c.ws.readyState !== c.ws.OPEN) return;
  if (c.sending.has(cam)) {
    c.sending.set(cam, true);
    return;
  }
  const f = r.frames.get(cam);
  if (!f) return;
  c.sending.set(cam, false);
  c.ws.send(text ?? frameText(cam, f), () => {
    const newer = c.sending.get(cam);
    c.sending.delete(cam);
    if (newer) sendFrame(r, c, cam);
  });
}

export function latestFrame(counterId: string, cam: CamRole, maxAgeMs = 10_000): Buffer | null {
  const f = room(counterId).frames.get(cam);
  return f && Date.now() - f.at < maxAgeMs ? f.buf : null;
}

export function setScale(counterId: string, reading: ScaleReading | null) {
  const r = room(counterId);
  r.scale = reading;
  broadcast(counterId, { type: 'scale', reading, weighing: r.weighing });
}

export interface DeviceAir {
  densitas: number | null;
  kadar: number | null;
  karat: number | null;
  beratUdara: number | null;
  beratAir: number | null;
  alat: string | null;
  raw: string | null;
  at: string;
}
/** Last water-scale measurement of a counter (null when none since the server started). */
export const deviceAirReading = (counterId: string): DeviceAir | null => room(counterId).deviceAir;
/** The water-scale camera picture taken when that measurement came in (null when the camera sent none). */
export const deviceAirFoto = (counterId: string): Buffer | null => room(counterId).deviceAirFoto;
