// Redis pub/sub backplane: lets many server processes (cluster workers × replicas) act as one.
// Room state and broadcasts are published here; every process applies the events of the others to
// its local room replica and delivers them to the sockets it holds. Without REDIS_URL the server
// runs exactly as before — one process, everything local — so a missing Redis never stops a counter.
//
// Camera frames do NOT go over the shared room channel: each counter has its own binary channel
// (mcs:frame:<counterId>), subscribed only by the processes that hold a screen of that counter, and the
// process holding the edge stops publishing while nobody else listens. Server code that needs a picture
// without a screen (photo proof, AI scale reading) reads the latest one from a Redis key (snapshot), kept
// at most once a second per camera. Before, every frame went to every process (±14× fan-out in production).
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { env } from './env.ts';

/** This process, so it can ignore the echo of its own events. */
export const originId = randomUUID();

type Handler = (ev: any) => void;
const handlers: Handler[] = [];
let pub: Redis | null = null;
let sub: Redis | null = null;
let pendingFrames = 0;

const ROOM = 'mcs:room';
const FRAME = 'mcs:frame:';
/** No other process listens to a counter's frames: stop publishing for this long (a new listener says so at once). */
const SEPI_MS = 10_000;
/** Snapshot of the newest picture per camera in Redis: written at most this often, kept this long. */
const SNAP_EVERY_MS = 1000;
const SNAP_TTL_MS = 20_000;

export const backplaneEnabled = () => !!env.redisUrl;

export function onBackplane(fn: Handler) {
  handlers.push(fn);
}

export interface FrameHeader {
  /** Process that published it. */
  o: string;
  cam: string;
  at: number;
}
type FrameHandler = (counterId: string, h: FrameHeader, jpeg: Buffer) => void;
const frameHandlers: FrameHandler[] = [];
/** Frames of a counter another process published (only for counters this process subscribed to). */
export function onFrameBackplane(fn: FrameHandler) {
  frameHandlers.push(fn);
}

// ---------- Counters for /metrics (per process, per counter) ----------
export interface FrameStat {
  published: number;
  publishedBytes: number;
  received: number;
  receivedBytes: number;
  /** Not published: no other process listened. */
  skippedSepi: number;
  /** Not taken at all: above FRAME_MAX_FPS. */
  skippedFps: number;
  snapshotBytes: number;
}
const stats = new Map<string, FrameStat>();
export function frameStat(counterId: string): FrameStat {
  let s = stats.get(counterId);
  if (!s) stats.set(counterId, (s = { published: 0, publishedBytes: 0, received: 0, receivedBytes: 0, skippedSepi: 0, skippedFps: 0, snapshotBytes: 0 }));
  return s;
}
export const frameStats = () => stats;

export function startBackplane() {
  if (!env.redisUrl || pub) return;
  pub = new Redis(env.redisUrl, { maxRetriesPerRequest: null });
  sub = new Redis(env.redisUrl, { maxRetriesPerRequest: null });
  pub.on('error', (e) => console.warn('[backplane] redis:', e.message));
  sub.on('error', (e) => console.warn('[backplane] redis:', e.message));
  // Buffers only: a frame is never turned into a string.
  sub.on('messageBuffer', (channelBuf: Buffer, msg: Buffer) => {
    const channel = channelBuf.toString();
    if (channel === ROOM) return onRoomMessage(msg);
    if (channel.startsWith(FRAME)) onFrameMessage(channel.slice(FRAME.length), msg);
  });
  void sub.subscribe(ROOM).catch((e) => console.warn('[backplane] subscribe gagal:', e.message));
  console.log(`[backplane] Redis pub/sub aktif (proses ${originId.slice(0, 8)})`);
}

/** Tests: deliver an event as if another process had published it on the backplane. */
export const terimaUji = (ev: Record<string, unknown>) => onRoomMessage(Buffer.from(JSON.stringify(ev)));

function onRoomMessage(raw: Buffer) {
  try {
    const ev = JSON.parse(raw.toString());
    if (ev.o === originId) return;
    // Someone started listening to a counter's frames: publish them again right away.
    if (ev.t === 'frame_watch') sepiSampai.delete(String(ev.counterId));
    for (const fn of handlers) fn(ev);
  } catch {
    /* event rusak diabaikan */
  }
}

function onFrameMessage(counterId: string, msg: Buffer) {
  const frame = decodeFrame(msg);
  if (!frame || frame.h.o === originId) return;
  const s = frameStat(counterId);
  s.received++;
  s.receivedBytes += msg.length;
  for (const fn of frameHandlers) fn(counterId, frame.h, frame.jpeg);
}

/** [2 bytes length of the header][header JSON][JPEG] */
export function encodeFrame(h: FrameHeader, jpeg: Buffer): Buffer {
  const head = Buffer.from(JSON.stringify(h));
  const len = Buffer.alloc(2);
  len.writeUInt16BE(head.length);
  return Buffer.concat([len, head, jpeg]);
}
export function decodeFrame(msg: Buffer): { h: FrameHeader; jpeg: Buffer } | null {
  if (msg.length < 2) return null;
  const n = msg.readUInt16BE(0);
  if (msg.length < 2 + n) return null;
  try {
    const h = JSON.parse(msg.subarray(2, 2 + n).toString());
    if (typeof h?.cam !== 'string' || typeof h?.o !== 'string') return null;
    return { h: { o: h.o, cam: h.cam, at: Number(h.at) || Date.now() }, jpeg: msg.subarray(2 + n) };
  } catch {
    return null;
  }
}

/** Publish a room event to the other processes. Fire-and-forget: local delivery already happened. */
export function publish(ev: Record<string, unknown>) {
  if (!pub) return;
  pub.publish(ROOM, JSON.stringify({ ...ev, o: originId })).catch(gagalKirim);
}

/** A lost message is not retried, but it is logged (at most once a minute), so a full Redis (OOM) shows in the log. */
let gagalTerakhir = 0;
function gagalKirim(e: any) {
  if (Date.now() - gagalTerakhir < 60_000) return;
  gagalTerakhir = Date.now();
  console.warn(`[backplane] pesan antar-proses tidak terkirim: ${e?.message ?? e}`);
}

// ---------- Frame channels ----------
/** Counters whose frame channel this process listens to. */
const langganan = new Set<string>();
/** Counter → until when nobody but this process listened (frames are not published meanwhile). */
const sepiSampai = new Map<string, number>();

/** Listen to a counter's frames (a screen of that counter is on this process). */
export function langganFrame(counterId: string) {
  if (!sub || langganan.has(counterId)) return;
  langganan.add(counterId);
  sub
    .subscribe(FRAME + counterId)
    // the process holding the edge may have paused this counter (nobody listened): wake it up
    .then(() => publish({ t: 'frame_watch', counterId }))
    .catch((e) => console.warn('[backplane] subscribe frame gagal:', e.message));
}
export function berhentiFrame(counterId: string) {
  if (!sub || !langganan.has(counterId)) return;
  langganan.delete(counterId);
  void sub.unsubscribe(FRAME + counterId).catch(() => {});
}
export const melangganFrame = (counterId: string) => langganan.has(counterId);

/**
 * Camera frames are expendable: when the publisher falls behind, drop frames instead of buffering pictures that are
 * already stale when they land. Not published at all while no other process listens to the counter.
 */
export function publishFrame(counterId: string, cam: string, at: number, jpeg: () => Buffer) {
  if (!pub) return;
  const s = frameStat(counterId);
  if ((sepiSampai.get(counterId) ?? 0) > Date.now()) {
    s.skippedSepi++;
    return;
  }
  if (pendingFrames > 60) return;
  pendingFrames++;
  const msg = encodeFrame({ o: originId, cam, at }, jpeg());
  s.published++;
  s.publishedBytes += msg.length;
  pub
    .publish(FRAME + counterId, msg)
    .then((n) => {
      // n counts this process too when it listens itself (it has a screen of the counter)
      const lain = n - (langganan.has(counterId) ? 1 : 0);
      if (lain <= 0) sepiSampai.set(counterId, Date.now() + SEPI_MS);
      else sepiSampai.delete(counterId);
    })
    .catch(() => {})
    .finally(() => pendingFrames--);
}

// ---------- Snapshots: the newest picture of a camera for any process ----------
const snapAt = new Map<string, number>();
const snapKey = (counterId: string, cam: string) => `mcs:snap:${counterId}:${cam}`;

/** Keep the newest picture in Redis (at most once a second per camera) for photo proof / AI on other processes. */
export function simpanSnapshot(counterId: string, cam: string, at: number, jpeg: () => Buffer) {
  if (!pub) return;
  const k = snapKey(counterId, cam);
  if (at - (snapAt.get(k) ?? 0) < SNAP_EVERY_MS) return;
  snapAt.set(k, at);
  const head = Buffer.alloc(8);
  head.writeDoubleBE(at);
  const v = Buffer.concat([head, jpeg()]);
  frameStat(counterId).snapshotBytes += v.length;
  pub.set(k, v, 'PX', SNAP_TTL_MS).catch(gagalKirim);
}

export async function ambilSnapshot(counterId: string, cam: string): Promise<{ at: number; buf: Buffer } | null> {
  if (!pub) return null;
  const v = await pub.getBuffer(snapKey(counterId, cam)).catch(() => null);
  if (!v || v.length < 9) return null;
  return { at: v.readDoubleBE(0), buf: v.subarray(8) };
}

/** Water-scale camera at the moment of the last measurement: one picture per measurement, kept 6 hours. */
export function simpanAirFoto(counterId: string, buf: Buffer | null) {
  if (!pub) return;
  const k = `mcs:airfoto:${counterId}`;
  (buf ? pub.set(k, buf, 'EX', 6 * 3600) : pub.del(k)).catch(gagalKirim);
}
export async function ambilAirFoto(counterId: string): Promise<Buffer | null> {
  if (!pub) return null;
  return pub.getBuffer(`mcs:airfoto:${counterId}`).catch(() => null);
}
