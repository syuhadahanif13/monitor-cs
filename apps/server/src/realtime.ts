import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import type { ScaleReading, ScaleSource, Transaction } from '@rajaemas/shared';
import { one, q } from './db.ts';
import { forDisplay, loadActiveTx } from './txview.ts';
import { fileUrl } from './storage.ts';
import { onPanggilan, panggilanCounter } from './antrian.ts';
import { onBackplane, originId, publish, publishFrame } from './backplane.ts';
import { isLeader } from './leader.ts';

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
  /** Cameras this screen shows now (the customer tablet tells, see ClientOpts); null = every camera. */
  cams: Set<CamRole> | null;
  /** Pictures as binary messages instead of base64 inside JSON (see frameBin). */
  biner: boolean;
  /** Staff screen of a CS account: that CS sees only its own active transaction (see untukPenonton). */
  csId: string | null;
}

/** What a screen asks for when it connects (query of /ws/display) and later in a {type: "lihat"} message. */
export interface ClientOpts {
  cams?: CamRole[] | null;
  biner?: boolean;
  /** Who opened this staff screen: a CS account sees only its own active transaction. */
  staff?: { sid: string; role: string };
}

/**
 * CS serve their own customers side by side; only the measuring devices are shared. So a CS screen never shows
 * another CS's transaction that is still running: it gets tx null plus who is serving (dipakai) instead.
 * Supervisors (Head Store, admin, checker) still see everything.
 */
function untukPenonton(c: Client, data: string, parsed: { v?: any }): string {
  if (!c.csId || !data.startsWith('{"type":"tx"')) return data;
  if (parsed.v === undefined) parsed.v = JSON.parse(data);
  const tx = parsed.v.tx as Transaction | null;
  if (!tx || tx.status !== 'aktif' || !tx.staff?.id || tx.staff.id === c.csId) return data;
  return JSON.stringify({ type: 'tx', tx: null, dipakai: { nama: tx.staff.nama } });
}

const CAMS: CamRole[] = ['baki', 'timbangan', 'xrf', 'air'];
/** "baki,air" → the known camera names; undefined = not given (every camera). */
export function parseCams(v: unknown): CamRole[] | undefined {
  if (Array.isArray(v)) return CAMS.filter((c) => v.includes(c));
  if (typeof v !== 'string') return undefined;
  const list = v.split(',');
  return CAMS.filter((c) => list.includes(c));
}

/** Newest picture of a camera; decoded only when the server itself needs it (AI reading, photo proof). */
class Frame {
  readonly at: number;
  readonly data: string;
  private decoded?: Buffer;
  private binary?: Buffer;
  constructor(data: string, at = Date.now()) {
    this.data = data;
    this.at = at;
  }
  get buf(): Buffer {
    return (this.decoded ??= Buffer.from(this.data, 'base64'));
  }
  /**
   * The picture as one binary WebSocket message: [length of the camera name][camera name][JPEG]. A third smaller
   * than base64 in JSON, and the tablet shows it without parsing or decoding text. Built once per picture.
   */
  bin(cam: CamRole): Buffer {
    return (this.binary ??= Buffer.concat([Buffer.from([cam.length]), Buffer.from(cam, 'ascii'), this.buf]));
  }
}

/**
 * An XRF test in progress. The branch shares one analyzer: while one counter tests, the others wait, and readings
 * the edge pulls from the analyzer go to that counter.
 */
export interface XrfRun {
  itemId: string;
  phase: string;
  startedAt: number;
  branchId?: string;
  counterNama?: string;
  oleh?: string;
  txId?: string;
}

interface Room {
  clients: Set<Client>;
  agent: WebSocket | null;
  /** Identity of the local agent connection, so a replacement elsewhere can retire exactly it. */
  agentConnId: string | null;
  /** The counter's edge is connected to another process (presence heartbeat, expires by itself). */
  remoteAgentUntil: number;
  remoteAgentConnId: string | null;
  /** Takes the local agent off this room only (an edge shared by the branch keeps its other counters). */
  agentDetach: (() => void) | null;
  /** This counter wants the cameras on (last 'active' sent): a shared edge streams while any of its counters does. */
  activeOn: boolean;
  /** Browser cameras (laptop/tablet webcam via /admin/kamera); they add frames next to the edge. */
  deviceCams: Set<WebSocket>;
  remoteDeviceCamsUntil: number;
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
  xrfRun: XrfRun | null;
  xrfRunTimer?: NodeJS.Timeout;
  /** Process that started the XRF run: it owns the idle-stop broadcast. */
  xrfRunOrigin: string | null;
  /** Water-scale test started by CS ("Mulai uji timbangan air"): the customer tablet animates until it stops. */
  airRun: { itemId: string; phase: string; startedAt: number } | null;
  airRunTimer?: NodeJS.Timeout;
  airRunOrigin: string | null;
}

const rooms = new Map<string, Room>();

export function room(counterId: string): Room {
  let r = rooms.get(counterId);
  if (!r) {
    r = { clients: new Set(), agent: null, agentConnId: null, agentDetach: null, activeOn: false, remoteAgentUntil: 0, remoteAgentConnId: null, deviceCams: new Set(), remoteDeviceCamsUntil: 0, frames: new Map(), scale: null, weighing: false, previewUntil: 0, edgeStatus: null, edgeAt: 0, deviceScale: null, deviceAir: null, deviceAirFoto: null, airCam: null, xrfRun: null, xrfRunOrigin: null, airRun: null, airRunOrigin: null };
    rooms.set(counterId, r);
  }
  return r;
}

function send(ws: WebSocket, msg: unknown) {
  if (ws.readyState === ws.OPEN) ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
}

/** Deliver to the screens this process holds. */
function localBroadcast(counterId: string, data: string, only?: Kind) {
  const parsed: { v?: any } = {};
  for (const c of room(counterId).clients) if (!only || c.kind === only) send(c.ws, untukPenonton(c, data, parsed));
}

/** Deliver to every screen of the counter, whichever process holds it (Redis backplane). */
export function broadcast(counterId: string, msg: unknown, only?: Kind) {
  const data = JSON.stringify(msg);
  localBroadcast(counterId, data, only);
  publish({ t: 'bcast', counterId, data, only: only ?? null });
}

/**
 * Edge sockets signed in with a Head Store account: one socket serves every counter of the branch (joined into
 * each room), so CS at any counter use it.
 */
const sharedAgents = new WeakSet<WebSocket>();
export function markSharedAgent(ws: WebSocket) {
  sharedAgents.add(ws);
}

/** Deliver a command to the room's local edge. A shared edge keeps its cameras on while any of its counters wants them. */
function toAgent(r: Room, msg: any) {
  const ws = r.agent;
  if (!ws) return;
  if (msg?.type === 'active' && sharedAgents.has(ws)) {
    r.activeOn = !!msg.on;
    return send(ws, { type: 'active', on: sharedActive(ws) });
  }
  send(ws, msg);
}
const sharedActive = (ws: WebSocket) => [...rooms.values()].some((x) => x.agent === ws && x.activeOn);
/** Counters a shared edge serves on this process. */
const sharedRooms = (ws: WebSocket) => [...rooms].filter(([, x]) => x.agent === ws).map(([id]) => id);

/** Retire the room's local edge for a newer one: a shared edge only leaves this counter, any other socket is closed. */
function retireAgent(r: Room) {
  if (!r.agent) return;
  if (sharedAgents.has(r.agent) && r.agentDetach) r.agentDetach();
  else r.agent.close(4000, 'replaced');
}

/** A command for the counter's edge / browser cameras, wherever they are connected. */
function agentCommand(counterId: string, msg: unknown, agentOnly = false) {
  const r = room(counterId);
  toAgent(r, msg);
  if (!agentOnly) for (const d of r.deviceCams) send(d, msg);
  publish({ t: 'agent_cmd', counterId, msg, agentOnly });
}

const agentPresent = (r: Room) => !!r.agent || r.remoteAgentUntil > Date.now();
/** The counter's edge is connected, on this process or another one (for status pages). */
export const edgeOnline = (counterId: string) => agentPresent(room(counterId));

// Presence heartbeat: the process holding an edge or browser camera says so every 10 s;
// the others treat it as present for 25 s, so a dead process stops claiming it by itself.
setInterval(() => {
  for (const [counterId, r] of rooms) {
    if (r.agent) publish({ t: 'agent_presence', counterId, connId: r.agentConnId });
    if (r.deviceCams.size) publish({ t: 'devicecam_presence', counterId });
  }
}, 10_000).unref?.();

// Apply the other processes' room events to this process's replica.
onBackplane((ev) => {
  const counterId = String(ev.counterId ?? '');
  if (!counterId) return;
  const r = room(counterId);
  switch (ev.t) {
    case 'bcast':
      localBroadcast(counterId, String(ev.data), ev.only ?? undefined);
      break;
    case 'frame': {
      // A shared Head Store edge sends one picture for all the counters it serves.
      const f = new Frame(String(ev.data), Number(ev.at) || Date.now());
      const text = frameText(ev.cam, f);
      for (const id of Array.isArray(ev.counterIds) ? ev.counterIds.map(String) : [counterId]) {
        const x = room(id);
        x.frames.set(ev.cam, f);
        for (const c of x.clients) sendFrame(x, c, ev.cam, text);
      }
      break;
    }
    case 'agent_cmd':
      toAgent(r, ev.msg);
      if (!ev.agentOnly) for (const d of r.deviceCams) send(d, ev.msg);
      break;
    case 'agent_join':
      // The edge reconnected elsewhere: retire the socket held here, exactly like a local replacement.
      r.remoteAgentConnId = ev.connId;
      r.remoteAgentUntil = Date.now() + 25_000;
      retireAgent(r);
      r.agent = null;
      r.agentConnId = null;
      break;
    case 'agent_presence':
      r.remoteAgentConnId = ev.connId;
      r.remoteAgentUntil = Date.now() + 25_000;
      break;
    case 'agent_leave':
      if (r.remoteAgentConnId === ev.connId) {
        r.remoteAgentUntil = 0;
        r.remoteAgentConnId = null;
        r.edgeStatus = null;
        lastSource.delete(counterId);
      }
      break;
    case 'devicecam_presence':
      r.remoteDeviceCamsUntil = Date.now() + 25_000;
      break;
    case 'state':
      applyRemoteState(counterId, r, ev.key, ev.value);
      break;
    case 'xrf_run':
      applyXrfRun(counterId, ev.run, ev.o);
      break;
    case 'xrf_touch':
      if (r.xrfRun && r.xrfRunOrigin === originId) armXrfTimer(counterId);
      break;
    case 'air_run':
      applyAirRun(counterId, ev.run, ev.o);
      break;
  }
});

function applyRemoteState(counterId: string, r: Room, key: string, value: any) {
  switch (key) {
    case 'scale':
      r.scale = value.reading;
      r.weighing = !!value.weighing;
      break;
    case 'weighing':
      r.weighing = !!value;
      break;
    case 'deviceScale':
      r.deviceScale = value;
      // The weighing loop follows RS232 weights on the leader only, wherever the edge landed.
      if (isLeader()) deviceScaleHook?.(counterId);
      break;
    case 'deviceAir':
      r.deviceAir = value;
      r.deviceAirFoto = latestFrame(counterId, 'air', 15_000);
      break;
    case 'airCam':
      r.airCam = value;
      break;
    case 'edge':
      r.edgeStatus = value.status;
      r.edgeAt = value.at;
      lastSource.set(counterId, JSON.stringify(scaleSource(counterId)));
      break;
    case 'previewUntil':
      r.previewUntil = Number(value) || 0;
      break;
  }
}

// A ticket called to this counter by the queue machine (or scanned by CS): shown on the CS console.
onPanggilan((counterId, call) => broadcast(counterId, { type: 'antrian_call', call }, 'staff'));

// A queue call reaches screens on other processes over Redis; a lost message (Redis full or briefly down) left a ticket
// the queue machine had cancelled on the CS console until a reload (MOM). Every 20 s each process re-reads the call of the
// counters its CS screens have open and sends it when it differs from what it last sent.
const panggilanTerkirim = new Map<string, string>();
export async function selaraskanPanggilan() {
  for (const [counterId, r] of rooms) {
    if (![...r.clients].some((c) => c.kind === 'staff')) {
      panggilanTerkirim.delete(counterId);
      continue;
    }
    try {
      const data = JSON.stringify({ type: 'antrian_call', call: await panggilanCounter(counterId) });
      if (panggilanTerkirim.get(counterId) === data) continue;
      panggilanTerkirim.set(counterId, data);
      localBroadcast(counterId, data, 'staff');
    } catch (e: any) {
      console.warn('[antrian] selaras', e.message);
    }
  }
}
setInterval(() => void selaraskanPanggilan(), 20_000).unref?.();

export async function publishTx(counterId: string) {
  // One database round trip (remote database): the counter's active transaction is looked up inside the queries.
  sendTx(counterId, await loadActiveTx(counterId));
}

/**
 * The counter's screens get this transaction now, without reading it back from the database. For a change whose
 * result the caller already knows (a step change): the screens move one round trip sooner. Follow it with
 * publishTx, which sends the full stored state (timeline included).
 */
export function sendTx(counterId: string, tx: Transaction | null) {
  broadcast(counterId, { type: 'tx', tx }, 'staff');
  broadcast(counterId, { type: 'tx', tx: tx && forDisplay(tx) }, 'display');
  // Cameras only stream while a customer is being served or CS asked for a short
  // preview (KTP photo before the transaction exists). Saves branch bandwidth.
  const r = room(counterId);
  // The transaction whose XRF test runs has ended or left the counter: the analyzer is free for the branch again.
  const run = r.xrfRun;
  if (run?.txId && (!tx || tx.status !== 'aktif' || tx.id !== run.txId)) setXrfRun(counterId, null);
  const on = (!!tx && tx.status === 'aktif') || r.previewUntil > Date.now();
  agentCommand(counterId, { type: 'active', on });
}

export function setPreview(counterId: string, seconds: number) {
  const r = room(counterId);
  clearTimeout(r.previewTimer);
  r.previewUntil = seconds > 0 ? Date.now() + seconds * 1000 : 0;
  publish({ t: 'state', counterId, key: 'previewUntil', value: r.previewUntil });
  if (seconds > 0) r.previewTimer = setTimeout(() => void publishTx(counterId), seconds * 1000 + 50);
  void publishTx(counterId);
}

export async function joinClient(counterId: string, ws: WebSocket, kind: Kind, opts: ClientOpts = {}) {
  const r = room(counterId);
  const entry: Client = {
    ws,
    kind,
    sending: new Map(),
    cams: opts.cams ? new Set(opts.cams) : null,
    biner: !!opts.biner,
    csId: kind === 'staff' && opts.staff?.role === 'cs' ? opts.staff.sid : null,
  };
  r.clients.add(entry);
  ws.on('close', () => r.clients.delete(entry));
  // The customer tablet says which cameras it shows now: only those pictures are sent (a camera just added gets
  // its newest picture right away).
  ws.on('message', (raw) => {
    const m = parse(raw);
    if (m?.type !== 'lihat') return;
    const cams = parseCams(m.cams);
    const before = entry.cams;
    entry.cams = cams ? new Set(cams) : null;
    for (const cam of r.frames.keys()) if (wants(entry, cam) && !(before ? before.has(cam) : true)) sendFrame(r, entry, cam);
  });
  send(ws, { type: 'agent', online: camsOnline(r) });
  send(ws, { type: 'scale', reading: r.scale, weighing: r.weighing });
  send(ws, { type: 'scale_live', reading: deviceScaleReading(r) });
  send(ws, { type: 'scale_source', source: scaleSource(counterId) });
  send(ws, { type: 'air_live', reading: r.deviceAir });
  if (r.airCam) send(ws, { type: 'air_cam_live', reading: r.airCam });
  send(ws, xrfRunMsg(r));
  send(ws, airRunMsg(r));
  if (kind === 'staff') {
    const c = await one<{ branch_id: string }>('SELECT branch_id FROM counters WHERE id = $1', [counterId]);
    if (c) send(ws, xrfLockMsg(counterId, c.branch_id));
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
function armXrfTimer(counterId: string) {
  const r = room(counterId);
  clearTimeout(r.xrfRunTimer);
  r.xrfRunTimer = setTimeout(() => {
    // Only the process that started the run broadcasts the idle stop; the others just forget it.
    if (r.xrfRunOrigin === originId) setXrfRun(counterId, null);
    else {
      r.xrfRun = null;
      r.xrfRunOrigin = null;
    }
  }, XRF_RUN_IDLE_MS);
  r.xrfRunTimer.unref?.();
}

/** Apply an XRF run state (own or replicated) without broadcasting: the origin already did. */
function applyXrfRun(counterId: string, run: XrfRun | null, from: string) {
  const r = room(counterId);
  clearTimeout(r.xrfRunTimer);
  if (!run && r.xrfRun?.branchId) xrfLastRun.set(r.xrfRun.branchId, { counterId, until: Date.now() + XRF_LATE_MS });
  r.xrfRun = run;
  r.xrfRunOrigin = run ? from : null;
  if (run) armXrfTimer(counterId);
}

export function setXrfRun(counterId: string, run: Omit<XrfRun, 'startedAt'> | null) {
  const before = room(counterId).xrfRun;
  const full = run ? { ...run, startedAt: Date.now() } : null;
  applyXrfRun(counterId, full, originId);
  publish({ t: 'xrf_run', counterId, run: full });
  broadcast(counterId, xrfRunMsg(room(counterId)));
  const branchId = full?.branchId ?? before?.branchId;
  if (branchId && (full?.branchId !== before?.branchId || !full !== !before)) void tellBranchXrf(branchId).catch(() => {});
}

/** Readings the edge pulls this long after CS pressed "Selesai" still belong to that counter. */
const XRF_LATE_MS = 2 * 60_000;
const xrfLastRun = new Map<string, { counterId: string; until: number }>();

/** Counter a reading from the branch's analyzer belongs to: the running test, else the one just finished. */
export function xrfReadingCounter(branchId: string): string | null {
  const now = xrfInUse(branchId);
  if (now) return now.counterId;
  const last = xrfLastRun.get(branchId);
  return last && last.until > Date.now() ? last.counterId : null;
}

/** The counter of the branch whose XRF test runs now (other than `except`); null = the analyzer is free. */
export function xrfInUse(branchId: string, except?: string): (XrfRun & { counterId: string }) | null {
  for (const [id, r] of rooms) if (id !== except && r.xrfRun?.branchId === branchId) return { ...r.xrfRun, counterId: id };
  return null;
}

function xrfLockMsg(counterId: string, branchId: string) {
  const l = xrfInUse(branchId, counterId);
  return {
    type: 'xrf_lock',
    lock: l && { counterId: l.counterId, counterNama: l.counterNama ?? 'counter lain', oleh: l.oleh ?? null, startedAt: new Date(l.startedAt).toISOString() },
  };
}

/** Every CS console of the branch learns whether another counter is using the analyzer. */
async function tellBranchXrf(branchId: string) {
  const list = await q<{ id: string }>('SELECT id FROM counters WHERE branch_id = $1', [branchId]);
  for (const c of list) broadcast(c.id, xrfLockMsg(c.id, branchId), 'staff');
}

/** Back to the CS-started state (after a PDF was read): running test → keep animating, else off. */
export function publishXrfRun(counterId: string) {
  broadcast(counterId, xrfRunMsg(room(counterId)));
}

/** A reading arrived from the analyzer while the test runs: keep it running (reset the idle stop). */
export function touchXrfRun(counterId: string) {
  const r = room(counterId);
  if (!r.xrfRun) return;
  if (r.xrfRunOrigin === originId) armXrfTimer(counterId);
  publish({ t: 'xrf_touch', counterId });
}

const AIR_RUN_IDLE_MS = 5 * 60_000; // stops by itself when CS forgets to save or cancel

function airRunMsg(r: Room) {
  return r.airRun
    ? { type: 'air_run', on: true, itemId: r.airRun.itemId, phase: r.airRun.phase, startedAt: new Date(r.airRun.startedAt).toISOString() }
    : { type: 'air_run', on: false };
}

/** CS starts / stops the water-scale test of an item; every screen of the counter follows. */
function armAirTimer(counterId: string) {
  const r = room(counterId);
  clearTimeout(r.airRunTimer);
  r.airRunTimer = setTimeout(() => {
    if (r.airRunOrigin === originId) setAirRun(counterId, null);
    else {
      r.airRun = null;
      r.airRunOrigin = null;
    }
  }, AIR_RUN_IDLE_MS);
}

function applyAirRun(counterId: string, run: { itemId: string; phase: string; startedAt: number } | null, from: string) {
  const r = room(counterId);
  clearTimeout(r.airRunTimer);
  r.airRun = run;
  r.airRunOrigin = run ? from : null;
  if (run) armAirTimer(counterId);
}

export function setAirRun(counterId: string, run: { itemId: string; phase: string } | null) {
  const full = run ? { ...run, startedAt: Date.now() } : null;
  applyAirRun(counterId, full, originId);
  publish({ t: 'air_run', counterId, run: full });
  broadcast(counterId, airRunMsg(room(counterId)));
}

/** A water-scale result was saved: the test of that item is over. */
export function endAirRun(counterId: string, itemId: string) {
  if (room(counterId).airRun?.itemId === itemId) setAirRun(counterId, null);
}

/** The scale LCD area (counter scale_roi) to the edge, which reads the display itself. */
export async function sendScaleRoi(counterId: string) {
  if (!agentPresent(room(counterId))) return;
  const c = await one<{ scale_roi: unknown }>('SELECT scale_roi FROM counters WHERE id = $1', [counterId]);
  agentCommand(counterId, { type: 'scale_roi', roi: c?.scale_roi ?? null }, true);
}

/** The water-scale display area (counter air_roi) to the edge, which reads that display itself. */
export async function sendAirRoi(counterId: string) {
  if (!agentPresent(room(counterId))) return;
  const c = await one<{ air_roi: unknown }>('SELECT air_roi FROM counters WHERE id = $1', [counterId]);
  agentCommand(counterId, { type: 'air_roi', roi: c?.air_roi ?? null }, true);
}

/**
 * The counter's edge connected here. `shared`: a Head Store edge also serving this counter of its branch — it only
 * takes a counter that has no edge of its own (false = not joined), and leaves the scale/water-scale areas to its
 * own counter.
 */
export function joinAgent(counterId: string, ws: WebSocket, shared = false): boolean {
  const r = room(counterId);
  if (r.agent === ws) return true;
  if (shared && agentPresent(r)) return false;
  retireAgent(r);
  r.agent = ws;
  r.activeOn = false;
  r.agentConnId = randomUUID();
  r.remoteAgentUntil = 0;
  r.remoteAgentConnId = null;
  publish({ t: 'agent_join', counterId, connId: r.agentConnId });
  broadcast(counterId, { type: 'agent', online: true });
  void publishTx(counterId);
  if (!shared) {
    void sendScaleRoi(counterId).catch(() => {});
    void sendAirRoi(counterId).catch(() => {});
  }

  r.edgeStatus = null;
  publish({ t: 'state', counterId, key: 'edge', value: { status: null, at: 0 } });
  const onMessage = (raw: unknown) => {
    const msg = parse(raw);
    if (msg?.type === 'edge_status' && msg.status && typeof msg.status === 'object' && String(raw).length < 50_000) {
      r.edgeStatus = msg.status;
      r.edgeAt = Date.now();
      publish({ t: 'state', counterId, key: 'edge', value: { status: r.edgeStatus, at: r.edgeAt } });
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
      publish({ t: 'state', counterId, key: 'deviceAir', value: r.deviceAir });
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
      publish({ t: 'state', counterId, key: 'airCam', value: r.airCam });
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
      publish({ t: 'state', counterId, key: 'deviceScale', value: r.deviceScale });
      // The weighing loop follows the weight on the leader; when the leader is elsewhere it
      // fires from the replicated event instead (see applyRemoteState).
      if (isLeader()) deviceScaleHook?.(counterId);
      // Live weight on the scale camera frame (console + customer tablet), weighing or not.
      broadcast(counterId, { type: 'scale_live', reading: deviceScaleReading(r) });
      return;
    }
    // A shared edge's picture is handled once (by its first counter) for all its counters: one copy over Redis, not one per counter.
    if (sharedAgents.has(ws)) {
      const ids = sharedRooms(ws);
      if (ids[0] === counterId) onFrameMessage(ids, raw);
      return;
    }
    onFrameMessage([counterId], raw);
  };
  const onClose = () => {
    if (r.agent === ws) {
      const connId = r.agentConnId;
      r.agent = null;
      r.agentConnId = null;
      r.agentDetach = null;
      r.activeOn = false;
      r.edgeStatus = null;
      publish({ t: 'agent_leave', counterId, connId });
      publishScaleSource(counterId);
      broadcast(counterId, { type: 'agent', online: camsOnline(r) });
    }
  };
  ws.on('message', onMessage);
  ws.on('close', onClose);
  r.agentDetach = () => {
    ws.off('message', onMessage);
    ws.off('close', onClose);
    onClose();
    // the shared edge keeps streaming only for the counters it still serves
    if (sharedAgents.has(ws)) send(ws, { type: 'active', on: sharedActive(ws) });
  };
  return true;
}

const camsOnline = (r: Room) =>
  !!r.agent || r.deviceCams.size > 0 || r.remoteAgentUntil > Date.now() || r.remoteDeviceCamsUntil > Date.now();

/** A browser using its own camera(s) as frame source for this counter. */
export function joinDeviceCam(counterId: string, ws: WebSocket) {
  const r = room(counterId);
  r.deviceCams.add(ws);
  publish({ t: 'devicecam_presence', counterId });
  broadcast(counterId, { type: 'agent', online: true });
  void publishTx(counterId);
  ws.on('message', (raw) => onFrameMessage([counterId], raw));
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
  if (!agentPresent(r) || !st || Date.now() - r.edgeAt > 30_000) return null;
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
  if (!agentPresent(room(counterId))) return false;
  agentCommand(counterId, msg, true);
  return true;
}

/** A camera picture from an edge or browser camera, for every counter it serves (a Head Store edge serves several). */
function onFrameMessage(counterIds: string[], raw: unknown) {
  if (!counterIds.length) return;
  const msg = parse(raw);
  if (!msg) return;
  if (msg.type === 'frame' && ['baki', 'timbangan', 'xrf', 'air'].includes(msg.cam) && typeof msg.data === 'string') {
    const f = new Frame(msg.data);
    // Other processes need the picture too: their screens, and latestFrame() for AI/photo proof. One message for all counters.
    publishFrame({ t: 'frame', counterId: counterIds[0], counterIds: counterIds.length > 1 ? counterIds : undefined, cam: msg.cam, data: msg.data, at: f.at });
    let text: string | undefined;
    for (const id of counterIds) {
      const r = room(id);
      r.frames.set(msg.cam, f);
      if (!r.clients.size) continue;
      text ??= frameText(msg.cam, f);
      for (const c of r.clients) sendFrame(r, c, msg.cam, text);
    }
  }
}

const frameText = (cam: CamRole, f: Frame) => JSON.stringify({ type: 'frame', cam, data: f.data, at: f.at });

/**
 * One picture per camera at a time to each screen: a screen on a slow connection skips pictures (and gets
 * the newest one next) instead of falling further and further behind at 10–20 pictures a second.
 */
const wants = (c: Client, cam: CamRole) => !c.cams || c.cams.has(cam);

function sendFrame(r: Room, c: Client, cam: CamRole, text?: string) {
  if (c.ws.readyState !== c.ws.OPEN || !wants(c, cam)) return;
  if (c.sending.has(cam)) {
    c.sending.set(cam, true);
    return;
  }
  const f = r.frames.get(cam);
  if (!f) return;
  c.sending.set(cam, false);
  c.ws.send(c.biner ? f.bin(cam) : (text ?? frameText(cam, f)), () => {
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
  publish({ t: 'state', counterId, key: 'scale', value: { reading, weighing: r.weighing } });
  broadcast(counterId, { type: 'scale', reading, weighing: r.weighing });
}

/** Weighing on/off for a counter, replicated so the leader's device-scale hook sees it. */
export function setWeighing(counterId: string, on: boolean) {
  room(counterId).weighing = on;
  publish({ t: 'state', counterId, key: 'weighing', value: on });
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
