import { randomUUID } from 'node:crypto';
import { terimaSumberDaya } from './sumberdaya.ts';
import type { WebSocket } from 'ws';
import type { ScaleReading, ScaleSource, Transaction } from '@rajaemas/shared';
import { one, q } from './db.ts';
import { forDisplay, loadActiveTx } from './txview.ts';
import { fileUrl } from './storage.ts';
import { onPanggilan, panggilanCounter } from './antrian.ts';
import {
  ambilAirFoto,
  ambilSnapshot,
  ambilSnapshotSegar,
  aturPemegang,
  backplaneEnabled,
  berhentiFrame,
  frameStat,
  langganFrame,
  onBackplane,
  onFrameBackplane,
  originId,
  publish,
  publishFrame,
  simpanAirFoto,
  simpanSnapshot,
} from './backplane.ts';
import { env } from './env.ts';
import { isLeader } from './leader.ts';
import { denyutVideo, iceServers, idLayar, ingatCabang, kabariJpeg, kameraVideo, kemampuanEdge, layarTutup, mulaiVideo, sinyalLayar, terimaH264, terimaKemampuan, type KemampuanEdge } from './video.ts';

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
  sending: Map<string, boolean>;
  /** Cameras this screen shows now (the customer tablet tells, see ClientOpts); null = every camera. */
  cams: Set<CamRole> | null;
  /** Pictures as binary messages instead of base64 inside JSON (see frameBin). */
  biner: boolean;
  /** It can show WebP pictures (sent beside the JPEG ones, see sendWebp). */
  webp: boolean;
  /** Staff screen of a CS account: that CS sees only its own active transaction (see untukPenonton). */
  csId: string | null;
  /** Address of this screen for WebRTC signalling. */
  id: string;
  /** Cameras this screen plays as WebRTC now: no JPEG for them (staff: one a second, see wants). */
  video: Set<CamRole>;
  /** When a JPEG of the camera was last sent to it. */
  jpegAt: Map<CamRole, number>;
  /** It has asked for WebRTC (there may be a connection to close). */
  sinyal?: boolean;
}

/** What a screen asks for when it connects (query of /ws/display) and later in a {type: "lihat"} message. */
export interface ClientOpts {
  cams?: CamRole[] | null;
  biner?: boolean;
  webp?: boolean;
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
  private b64?: string;
  private decoded?: Buffer;
  private binary?: Buffer;
  /** From base64 (JSON from an Android edge or a browser camera) or straight from the JPEG bytes. */
  constructor(src: { data: string } | { buf: Buffer }, at = Date.now()) {
    if ('buf' in src) this.decoded = src.buf;
    else this.b64 = src.data;
    this.at = at;
  }
  /** base64, only for screens that still take pictures inside JSON. */
  get data(): string {
    return (this.b64 ??= this.decoded!.toString('base64'));
  }
  get buf(): Buffer {
    return (this.decoded ??= Buffer.from(this.b64!, 'base64'));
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
  /** The physical edge behind a remote agent (one Head Store edge serves several counters: they share its devices). */
  remoteEdgeKey: string | null;
  /** Takes the local agent off this room only (an edge shared by the branch keeps its other counters). */
  agentDetach: (() => void) | null;
  /** This counter wants the cameras on (last 'active' sent): a shared edge streams while any of its counters does. */
  activeOn: boolean;
  /** Browser cameras (laptop/tablet webcam via /admin/kamera); they add frames next to the edge. */
  deviceCams: Set<WebSocket>;
  remoteDeviceCamsUntil: number;
  frames: Map<CamRole, Frame>;
  /** Newest WebP pictures, ready to send: only for the screens, never for photo proof or readings. */
  webp: Map<CamRole, { at: number; pesan: Buffer }>;
  scale: ScaleReading | null;
  weighing: boolean;
  /** When the current weighing started (0 = not weighing): a weighing left open stops holding a shared scale. */
  weighingAt: number;
  previewUntil: number; // cameras on without a transaction (e.g. KTP photo)
  previewTimer?: NodeJS.Timeout;
  /** Last status reported by the edge app (Linux edge ≥ 1.1), for the /edge panel. */
  edgeStatus: Record<string, unknown> | null;
  edgeAt: number;
  /** H.264 support of the counter's edge, wherever it is connected (null = JPEG only or no edge). */
  edgeVideo: KemampuanEdge | null;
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
    r = { clients: new Set(), agent: null, agentConnId: null, agentDetach: null, activeOn: false, remoteAgentUntil: 0, remoteAgentConnId: null, remoteEdgeKey: null, deviceCams: new Set(), remoteDeviceCamsUntil: 0, frames: new Map(), webp: new Map(), scale: null, weighing: false, weighingAt: 0, previewUntil: 0, edgeStatus: null, edgeAt: 0, edgeVideo: null, deviceScale: null, deviceAir: null, deviceAirFoto: null, airCam: null, xrfRun: null, xrfRunOrigin: null, airRun: null, airRunOrigin: null };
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
 * Edge sockets signed in with a staff account: a Head Store edge serves every counter of the branch (joined into
 * each room), so CS at any counter use it; a CS edge serves one counter at a time and moves between them.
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

/** One key per edge connection: counters served by the same (Head Store) edge share its scale and cameras. */
const edgeKeys = new WeakMap<WebSocket, string>();
function edgeKeyOfWs(ws: WebSocket): string {
  let k = edgeKeys.get(ws);
  if (!k) edgeKeys.set(ws, (k = randomUUID()));
  return k;
}
/** The edge serving this counter (on this process or another one); null when none. */
export function edgeKeyOf(counterId: string): string | null {
  const r = room(counterId);
  if (r.agent) return edgeKeyOfWs(r.agent);
  return r.remoteAgentUntil > Date.now() ? r.remoteEdgeKey : null;
}

/** A weighing left open this long no longer holds a shared scale (CS forgot Batal / Tetapkan). */
export const TIMBANGAN_KUNCI_MS = Number(process.env.TIMBANGAN_KUNCI_MS) || 3 * 60_000;
/**
 * The other counter weighing now with the same scale: counters served by one edge (a Head Store edge serves the whole
 * branch) share its scale, so one counter weighs at a time, from "Mulai uji timbangan" until the weight is saved or
 * the weighing is cancelled. Counters with their own edge never wait for each other.
 */
export function timbanganDipakai(counterId: string): string | null {
  const key = edgeKeyOf(counterId);
  if (!key) return null;
  for (const [id, r] of rooms)
    if (id !== counterId && r.weighing && Date.now() - r.weighingAt < TIMBANGAN_KUNCI_MS && edgeKeyOf(id) === key) return id;
  return null;
}
/** Weighings left open too long on counters sharing this counter's scale: stopped when another counter weighs. */
export function timbanganBasi(counterId: string): string[] {
  const key = edgeKeyOf(counterId);
  if (!key) return [];
  return [...rooms].filter(([id, r]) => id !== counterId && r.weighing && edgeKeyOf(id) === key).map(([id]) => id);
}

const agentPresent = (r: Room) => !!r.agent || r.remoteAgentUntil > Date.now();
/** The counter's edge is connected, on this process or another one (for status pages). */
export const edgeOnline = (counterId: string) => agentPresent(room(counterId));

// Presence heartbeat: the process holding an edge or browser camera says so every 10 s;
// the others treat it as present for 25 s, so a dead process stops claiming it by itself.
setInterval(() => {
  for (const [counterId, r] of rooms) {
    if (r.agent) publish({ t: 'agent_presence', counterId, connId: r.agentConnId, edgeKey: edgeKeyOfWs(r.agent) });
    if (r.deviceCams.size) publish({ t: 'devicecam_presence', counterId });
    if (r.agent || r.clients.size) denyutVideo(counterId);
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
      // Old servers (before the per-counter frame channels) during a rolling deploy: still shown.
      // A shared Head Store edge sends one picture for all the counters it serves.
      const f = new Frame({ data: String(ev.data) }, Number(ev.at) || Date.now());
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
      r.remoteEdgeKey = ev.edgeKey ?? null;
      retireAgent(r);
      r.agent = null;
      r.agentConnId = null;
      break;
    case 'agent_presence':
      r.remoteAgentConnId = ev.connId;
      r.remoteAgentUntil = Date.now() + 25_000;
      r.remoteEdgeKey = ev.edgeKey ?? null;
      break;
    case 'agent_leave':
      if (r.remoteAgentConnId === ev.connId) {
        r.remoteAgentUntil = 0;
        r.remoteAgentConnId = null;
        r.remoteEdgeKey = null;
        r.edgeStatus = null;
        lastSource.delete(counterId);
        setEdgeVideo(counterId, null);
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
      // every process keeps the running test alive, not only the one that started it: a reading may reach any process
      if (r.xrfRun) armXrfTimer(counterId);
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
      if (!!value !== r.weighing) r.weighingAt = value ? Date.now() : 0;
      r.weighing = !!value;
      break;
    case 'deviceScale':
      r.deviceScale = value;
      // The weighing loop follows RS232 weights on the leader only, wherever the edge landed.
      if (isLeader()) deviceScaleHook?.(counterId);
      break;
    case 'deviceAir':
      r.deviceAir = value;
      // the process holding the edge keeps the picture in Redis (deviceAirFotoAsync reads it)
      r.deviceAirFoto = null;
      break;
    case 'airCam':
      r.airCam = value;
      break;
    case 'edge':
      r.edgeStatus = value.status;
      r.edgeAt = value.at;
      setEdgeVideo(counterId, value.video ?? null);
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
    webp: !!opts.webp,
    csId: kind === 'staff' && opts.staff?.role === 'cs' ? opts.staff.sid : null,
    id: idLayar(),
    video: new Set(),
    jpegAt: new Map(),
  };
  r.clients.add(entry);
  layar.set(entry.id, entry);
  perbaruiLangganan(counterId);
  kabariJpeg(counterId);
  ws.on('close', () => {
    r.clients.delete(entry);
    layar.delete(entry.id);
    perbaruiLangganan(counterId);
    kabariJpeg(counterId);
    if (entry.sinyal) layarTutup(counterId, entry.id);
  });
  // The customer tablet says which cameras it shows now: only those pictures are sent (a camera just added gets
  // its newest picture right away).
  ws.on('message', (raw) => {
    const m = parse(raw);
    if (m?.type === 'webrtc') {
      entry.sinyal = true;
      return sinyalLayar(counterId, entry.id, m);
    }
    // cameras that really play as WebRTC on this screen now; one that stopped gets JPEG again at once
    if (m?.type === 'video_main') {
      const lama = entry.video;
      entry.video = new Set(parseCams(m.cams) ?? []);
      for (const cam of lama) if (!entry.video.has(cam)) sendFrame(r, entry, cam);
      return kabariJpeg(counterId);
    }
    if (m?.type !== 'lihat') return;
    const cams = parseCams(m.cams);
    const before = entry.cams;
    entry.cams = cams ? new Set(cams) : null;
    for (const cam of r.frames.keys()) if (wants(entry, cam) && !(before ? before.has(cam) : true)) sendFrame(r, entry, cam);
    kabariJpeg(counterId);
  });
  send(ws, { type: 'agent', online: camsOnline(r) });
  send(ws, videoMsg(counterId));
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
  void muatCabang(counterId).catch(() => {});
  // The edge is on another process and this one just started listening: show its newest pictures at once.
  if (backplaneEnabled() && !r.agent && !r.deviceCams.size) await isiDariSnapshot(counterId);
  for (const cam of r.frames.keys()) sendFrame(r, entry, cam);
}

// ---------- H.264 / WebRTC (video.ts) ----------
/** Screens on this process by their signalling address. */
const layar = new Map<string, Client>();
mulaiVideo({
  agent: (id) => rooms.get(id)?.agent ?? null,
  counters: (ws) => sharedRooms(ws),
  keLayar: (id, msg) => {
    const c = layar.get(id);
    if (c) send(c.ws, msg);
    return !!c;
  },
  butuhJpeg: (id) => {
    const clients = rooms.get(id)?.clients;
    const perlu = (webp: boolean) => (clients?.size ? CAMS.filter((cam) => [...clients].some((c) => c.webp === webp && wants(c, cam) && !c.video.has(cam))) : []);
    return { jpeg: perlu(false), webp: perlu(true) };
  },
});
/** Cameras a screen may open as WebRTC, and through which STUN/TURN servers. */
function videoMsg(counterId: string) {
  const cams = kameraVideo(counterId, room(counterId).edgeVideo);
  return { type: 'video_jalur', cams, iceServers: cams.length ? iceServers() : [] };
}
const videoTerkirim = new Map<string, string>();
function setEdgeVideo(counterId: string, v: KemampuanEdge | null) {
  const r = room(counterId);
  r.edgeVideo = v;
  const key = kameraVideo(counterId, v).join();
  if ((videoTerkirim.get(counterId) ?? '') === key) return;
  videoTerkirim.set(counterId, key);
  localBroadcast(counterId, JSON.stringify(videoMsg(counterId)));
}
/** State 'edge' as the other processes keep it. */
const publishEdge = (counterId: string, r: Room) => publish({ t: 'state', counterId, key: 'edge', value: { status: r.edgeStatus, at: r.edgeAt, video: r.edgeVideo } });
/** Branch code per counter, for H264_PILOT; read once per edge or screen that joins. */
async function muatCabang(counterId: string) {
  if (env.h264Stream !== 'pilot' && env.frameWebp !== 'pilot') return;
  const c = await one<{ kode: string }>('SELECT b.kode FROM counters c JOIN branches b ON b.id = c.branch_id WHERE c.id = $1', [counterId]);
  if (c) ingatCabang(counterId, c.kode);
  setEdgeVideo(counterId, room(counterId).edgeVideo);
  kabariJpeg(counterId);
}

/** Newest picture of each camera from Redis, when this process has none (or only older ones). */
async function isiDariSnapshot(counterId: string) {
  const r = room(counterId);
  await Promise.all(
    CAMS.map(async (cam) => {
      const s = await ambilSnapshot(counterId, cam);
      if (!s || Date.now() - s.at > 10_000 || (r.frames.get(cam)?.at ?? 0) >= s.at) return;
      r.frames.set(cam, new Frame({ buf: s.buf }, s.at));
    }),
  );
}

/**
 * A process listens to a counter's frame channel only while it holds a screen of that counter. The last screen
 * closing stops it a few seconds later (a reload does not unsubscribe and subscribe again).
 */
const lepasTimer = new Map<string, NodeJS.Timeout>();
function perbaruiLangganan(counterId: string) {
  if (!backplaneEnabled()) return;
  const r = room(counterId);
  clearTimeout(lepasTimer.get(counterId));
  lepasTimer.delete(counterId);
  if (r.clients.size) return langganFrame(counterId);
  const t = setTimeout(() => {
    lepasTimer.delete(counterId);
    if (r.clients.size) return;
    berhentiFrame(counterId);
    // pictures from another process are not kept once nobody here shows them
    if (!r.agent && !r.deviceCams.size) r.frames.clear(), r.webp.clear();
  }, 5000);
  t.unref?.();
  lepasTimer.set(counterId, t);
}

// Frames another process published for a counter whose screen is here.
onFrameBackplane((counterId, h, jpeg) => {
  // its own camera name: a server from before WebP skips it
  if (h.cam.startsWith('webp:')) return terimaWebp(counterId, h.cam.slice(5) as CamRole, h.at, jpeg);
  if (!CAMS.includes(h.cam as CamRole)) return;
  const cam = h.cam as CamRole;
  const r = room(counterId);
  if ((r.frames.get(cam)?.at ?? 0) > h.at) return; // an older picture that arrived late
  const f = new Frame({ buf: jpeg }, h.at);
  r.frames.set(cam, f);
  let text: string | undefined;
  for (const c of r.clients) {
    if (!c.biner) text ??= frameText(cam, f);
    sendFrame(r, c, cam, text);
  }
});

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
  const origin = r.xrfRunOrigin === originId;
  r.xrfRunTimer = setTimeout(() => {
    // Only the process that started the run broadcasts the idle stop; the others just forget it (a little later, so
    // the origin's stop arrives first), still sending late readings to that counter for a while.
    if (r.xrfRunOrigin === originId) setXrfRun(counterId, null);
    else {
      if (r.xrfRun?.branchId) xrfLastRun.set(r.xrfRun.branchId, { counterId, until: Date.now() + XRF_LATE_MS });
      r.xrfRun = null;
      r.xrfRunOrigin = null;
    }
  }, origin ? XRF_RUN_IDLE_MS : XRF_RUN_IDLE_MS + 30_000);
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

/** The counter of the branch whose XRF test ended last, within the past `ms` (default 30 minutes); null = none. */
export function xrfTerakhir(branchId: string, ms = 30 * 60_000): string | null {
  const last = xrfLastRun.get(branchId);
  return last && last.until - XRF_LATE_MS > Date.now() - ms ? last.counterId : null;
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
  armXrfTimer(counterId);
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
  publish({ t: 'agent_join', counterId, connId: r.agentConnId, edgeKey: edgeKeyOfWs(ws) });
  broadcast(counterId, { type: 'agent', online: true });
  void publishTx(counterId).catch(() => {}); // a transient DB failure on edge join must not crash the process
  if (!shared) {
    void sendScaleRoi(counterId).catch(() => {});
    void sendAirRoi(counterId).catch(() => {});
  }

  r.edgeStatus = null;
  publish({ t: 'state', counterId, key: 'edge', value: { status: null, at: 0 } });
  setEdgeVideo(counterId, kemampuanEdge(ws)); // a shared edge that moved here has told it before
  void muatCabang(counterId).catch(() => {});
  kabariJpeg(counterId);
  const onMessage = (raw: unknown, isBinary?: boolean) => {
    // a picture as a binary message (Linux edge 1.7.7+): no JSON, no base64
    if (isBinary) {
      if (terimaH264Sekali(ws, counterId, raw) || terimaWebpSekali(ws, counterId, raw)) return;
      if (sharedAgents.has(ws)) {
        const ids = sharedRooms(ws);
        if (ids[0] === counterId) onFrameMessage(ids, raw, true);
      } else onFrameMessage([counterId], raw, true);
      return;
    }
    const msg = parse(raw);
    if (msg?.type === 'edge_status' && msg.status && typeof msg.status === 'object' && String(raw).length < 50_000) {
      r.edgeStatus = msg.status;
      r.edgeAt = Date.now();
      publishEdge(counterId, r);
      publishScaleSource(counterId);
      for (const fn of edgeStatusHooks) fn(counterId, msg.status);
      return;
    }
    if (msg?.type === 'edge_sumber_daya') {
      // board CPU/RAM/temperature every 60 s (edge 1.8.2+); once per socket like the capabilities
      if (sharedRooms(ws)[0] === counterId) terimaSumberDaya(msg, counterId);
      return;
    }
    if (msg?.type === 'edge_capabilities') {
      // Every handler records the capability before reading it back for its own counter: the first
      // handler to run is not necessarily sharedRooms(ws)[0] (room order ≠ join order), so guarding
      // terimaKemampuan left that counter on the previous (stale) capability — kameraVideo kosong
      // "encoder belum diperiksa" while its siblings already had the good report. terimaKemampuan is
      // idempotent per socket (same report: no second log line). Only the resource metrics stay
      // once-per-socket, so one edge is not counted once per counter it serves.
      terimaKemampuan(ws, msg);
      if (sharedRooms(ws)[0] === counterId && msg.sumber_daya) terimaSumberDaya(msg, counterId);
      setEdgeVideo(counterId, kemampuanEdge(ws));
      kabariJpeg(counterId);
      return publishEdge(counterId, r);
    }
    for (const fn of edgeMessageHooks) if (fn(counterId, msg)) return;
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
      simpanAirFoto(counterId, r.deviceAirFoto);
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
      setEdgeVideo(counterId, null);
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

/** A picture as H.265/H.264: taken by the first counter of the socket, consumed (never read as JPEG) by all. */
function terimaH264Sekali(ws: WebSocket, counterId: string, raw: unknown): boolean {
  const b = raw as Buffer;
  if (!Buffer.isBuffer(b) || b[0] < 6 || !['h264:', 'h265:'].includes(b.toString('latin1', 1, 6))) return false;
  if (sharedRooms(ws)[0] === counterId) terimaH264(ws, b);
  return true;
}

/** A picture as WebP: ["webp:" + camera][WebP]. Taken by the first counter of the socket for all of them. */
function terimaWebpSekali(ws: WebSocket, counterId: string, raw: unknown): boolean {
  const b = raw as Buffer;
  if (!Buffer.isBuffer(b) || b[0] < 6 || b.toString('latin1', 1, 6) !== 'webp:') return false;
  const ids = sharedRooms(ws);
  const cam = b.toString('latin1', 6, 1 + b[0]) as CamRole;
  const gambar = b.subarray(1 + b[0]);
  if (ids[0] !== counterId || !CAMS.includes(cam) || !webpBytes(gambar)) return true;
  if (!bolehAmbil(`${counterId}:webp:${cam}`, counterId)) return true;
  const st = frameStat(counterId);
  st.webp++;
  st.webpBytes += gambar.length;
  const at = Date.now();
  for (const id of ids) {
    terimaWebp(id, cam, at, gambar);
    if (backplaneEnabled()) publishFrame(id, `webp:${cam}`, at, () => gambar);
  }
  return true;
}
const webpBytes = (b: Buffer) => b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP';

/** A shared edge leaves one counter (it keeps serving the others); nothing when it does not serve that counter. */
export const servesCounter = (counterId: string, ws: WebSocket) => room(counterId).agent === ws;
export function leaveAgent(counterId: string, ws: WebSocket) {
  const r = room(counterId);
  if (r.agent === ws && r.agentDetach) r.agentDetach();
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
  ws.on('message', (raw, isBinary) => onFrameMessage([counterId], raw, isBinary));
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

const edgeStatusHooks: ((counterId: string, status: Record<string, any>) => void)[] = [];
const edgeMessageHooks: ((counterId: string, msg: any) => boolean)[] = [];
/** Every status report of an edge connected to this process (remote update check, see edgeota.ts). */
export function onEdgeStatus(fn: (counterId: string, status: Record<string, any>) => void) {
  edgeStatusHooks.push(fn);
}
/** Other messages of an edge; the handler returns true when it took the message. */
export function onEdgeMessage(fn: (counterId: string, msg: any) => boolean) {
  edgeMessageHooks.push(fn);
}
/** Counters the edge of this counter serves on this process (a Head Store edge serves several), main one first. */
export function edgeRooms(counterId: string): string[] {
  const ws = room(counterId).agent;
  if (!ws) return [];
  return sharedAgents.has(ws) ? sharedRooms(ws) : [counterId];
}

/** A camera picture from an edge or browser camera, for every counter it serves (a Head Store edge serves several). */
function onFrameMessage(counterIds: string[], raw: unknown, isBinary = false) {
  if (!counterIds.length) return;
  const got = isBinary ? binaryFrame(raw) : jsonFrame(raw);
  if (!got) return;
  const { cam } = got;
  // Preview at the counter: at most FRAME_MAX_FPS pictures a second per camera, whatever the edge is set to.
  if (!bolehAmbil(`${counterIds[0]}:${cam}`, counterIds[0])) return;
  const f = got.make(Date.now());
  let text: string | undefined;
  for (const id of counterIds) {
    const r = room(id);
    r.frames.set(cam, f);
    // Other processes: only those with a screen of this counter (own channel), and a snapshot for photo proof / AI.
    if (backplaneEnabled()) {
      publishFrame(id, cam, f.at, () => f.buf);
      simpanSnapshot(id, cam, f.at, () => f.buf);
    }
    for (const c of r.clients) {
      if (!c.biner) text ??= frameText(cam, f);
      sendFrame(r, c, cam, text);
    }
  }
}
const lastTaken = new Map<string, number>();
function bolehAmbil(key: string, counterId: string): boolean {
  const now = Date.now();
  if (now - (lastTaken.get(key) ?? 0) < 1000 / env.frameMaxFps - 15) {
    frameStat(counterId).skippedFps++;
    return false;
  }
  lastTaken.set(key, now);
  return true;
}

/** A WebP picture for the screens of this counter on this process. */
function terimaWebp(counterId: string, cam: CamRole, at: number, gambar: Buffer) {
  if (!CAMS.includes(cam)) return;
  const r = room(counterId);
  if ((r.webp.get(cam)?.at ?? 0) > at) return;
  const tag = Buffer.from(`webp:${cam}`, 'ascii');
  r.webp.set(cam, { at, pesan: Buffer.concat([Buffer.from([tag.length]), tag, gambar]) });
  for (const c of r.clients) sendWebp(r, c, cam);
}
/** As sendFrame: one picture on its way per camera, then the newest. */
function sendWebp(r: Room, c: Client, cam: CamRole) {
  if (!c.webp || c.ws.readyState !== c.ws.OPEN || !wants(c, cam) || c.video.has(cam)) return;
  const key = `webp:${cam}`;
  if (c.sending.has(key)) return void c.sending.set(key, true);
  const g = r.webp.get(cam);
  if (!g) return;
  c.sending.set(key, false);
  c.ws.send(g.pesan, { binary: true }, () => {
    const newer = c.sending.get(key);
    c.sending.delete(key);
    if (newer) sendWebp(r, c, cam);
  });
}

/** {type:"frame", cam, data: base64} — Android edge, browser camera, Linux edge before 1.7.7. */
function jsonFrame(raw: unknown): { cam: CamRole; make: (at: number) => Frame } | null {
  const msg = parse(raw);
  if (msg?.type !== 'frame' || !CAMS.includes(msg.cam) || typeof msg.data !== 'string') return null;
  return { cam: msg.cam, make: (at) => new Frame({ data: msg.data }, at) };
}

/** [length of the camera name][camera name][JPEG], the same shape the server sends to screens. */
function binaryFrame(raw: unknown): { cam: CamRole; make: (at: number) => Frame } | null {
  const b = Buffer.isBuffer(raw) ? raw : Array.isArray(raw) ? Buffer.concat(raw) : raw instanceof ArrayBuffer ? Buffer.from(raw) : null;
  if (!b || b.length < 4) return null;
  const n = b[0];
  const cam = b.subarray(1, 1 + n).toString('ascii') as CamRole;
  if (!CAMS.includes(cam) || b.length <= 1 + n) return null;
  return { cam, make: (at) => new Frame({ buf: b.subarray(1 + n) }, at) };
}

const frameText = (cam: CamRole, f: Frame) => JSON.stringify({ type: 'frame', cam, data: f.data, at: f.at });

/**
 * One picture per camera at a time to each screen: a screen on a slow connection skips pictures (and gets
 * the newest one next) instead of falling further and further behind at 10–20 pictures a second.
 */
const wants = (c: Client, cam: CamRole) => !c.cams || c.cams.has(cam);

function sendFrame(r: Room, c: Client, cam: CamRole, text?: string) {
  if (c.ws.readyState !== c.ws.OPEN || !wants(c, cam)) return;
  if (c.video.has(cam)) {
    // WebRTC plays: a tablet needs no picture beside it, the console one a second (photo to save, display area editor)
    if (c.kind === 'display' || Date.now() - (c.jpegAt.get(cam) ?? 0) < 900) return;
  }
  // a tablet that gets WebP pictures needs a JPEG only now and then (its page shows a camera after the first one)
  if (c.webp && c.kind === 'display' && Date.now() - (r.webp.get(cam)?.at ?? 0) < 3000 && Date.now() - (c.jpegAt.get(cam) ?? 0) < 10_000) return;
  if (c.sending.has(cam)) {
    c.sending.set(cam, true);
    return;
  }
  const f = r.frames.get(cam);
  if (!f) return;
  c.jpegAt.set(cam, Date.now());
  c.sending.set(cam, false);
  c.ws.send(c.biner ? f.bin(cam) : (text ?? frameText(cam, f)), () => {
    const newer = c.sending.get(cam);
    c.sending.delete(cam);
    if (newer) sendFrame(r, c, cam);
  });
}

/** Newest picture this process holds (its edge, or a screen of the counter is here). */
export function latestFrame(counterId: string, cam: CamRole, maxAgeMs = 10_000): Buffer | null {
  const f = room(counterId).frames.get(cam);
  return f && Date.now() - f.at < maxAgeMs ? f.buf : null;
}

/** The counter's edge (or a device camera) is connected to this process. */
function pegangEdge(counterId: string): boolean {
  const r = rooms.get(counterId);
  return !!r && (!!r.agent || r.deviceCams.size > 0);
}
aturPemegang(pegangEdge);

/**
 * Newest picture of a camera wherever the edge is connected: this process's own, else the one the process holding
 * the edge writes to Redis on request (ambilSnapshotSegar). For photo proof and the AI reading.
 */
export async function latestFrameInfo(counterId: string, cam: CamRole, maxAgeMs = 10_000): Promise<{ at: number; buf: Buffer } | null> {
  const f = room(counterId).frames.get(cam);
  const own = f && Date.now() - f.at < maxAgeMs ? { at: f.at, buf: f.buf } : null;
  // own picture is current when this process holds the edge or listens to the counter's frames
  if (own || !backplaneEnabled() || pegangEdge(counterId)) return own;
  return ambilSnapshotSegar(counterId, cam, maxAgeMs);
}
export async function frameTerbaru(counterId: string, cam: CamRole, maxAgeMs = 10_000): Promise<Buffer | null> {
  return (await latestFrameInfo(counterId, cam, maxAgeMs))?.buf ?? null;
}

export function setScale(counterId: string, reading: ScaleReading | null) {
  const r = room(counterId);
  r.scale = reading;
  publish({ t: 'state', counterId, key: 'scale', value: { reading, weighing: r.weighing } });
  broadcast(counterId, { type: 'scale', reading, weighing: r.weighing });
}

/** Weighing on/off for a counter, replicated so the leader's device-scale hook sees it. */
export function setWeighing(counterId: string, on: boolean) {
  const r = room(counterId);
  r.weighingAt = on ? Date.now() : 0;
  r.weighing = on;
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
/** Same, wherever the edge is connected (the process holding it keeps the picture in Redis). */
export async function deviceAirFotoAsync(counterId: string): Promise<Buffer | null> {
  return room(counterId).deviceAirFoto ?? (backplaneEnabled() ? await ambilAirFoto(counterId) : null);
}
