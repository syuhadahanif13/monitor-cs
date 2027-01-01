// Redis pub/sub backplane: lets many server processes (cluster workers × replicas) act as one.
// Room state and broadcasts are published here; every process applies the events of the others to
// its local room replica and delivers them to the sockets it holds. Without REDIS_URL the server
// runs exactly as before — one process, everything local — so a missing Redis never stops a counter.
//
// Camera frames do NOT go over the shared room channel: each counter has its own binary channel
// (mcs:frame:<counterId>), subscribed only by the processes that hold a screen of that counter, and the
// process holding the edge stops publishing while nobody else listens. Server code that needs a picture
// without a screen (photo proof, AI scale reading) asks the process holding the edge for the current picture, which
// writes it to a Redis key (snapshot) once (FRAME_SNAPSHOT=berkala: every picture, at most once a second). With FRAME_REDIS_URLS the frame channels and snapshots live on their own Redis
// servers (shards): a counter always uses the shard its id hashes to, and the room channel stays on REDIS_URL. Before, every frame went to every process (±14× fan-out in production).
import { createHash, randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { env } from './env.ts';

/** This process, so it can ignore the echo of its own events. */
export const originId = randomUUID();

type Handler = (ev: any) => void;
const handlers: Handler[] = [];
let pub: Redis | null = null;
let sub: Redis | null = null;

const ROOM = 'mcs:room';
const FRAME = 'mcs:frame:';
/** No other process listens to a counter's frames: stop publishing for this long (a new listener says so at once). */
const SEPI_MS = 10_000;
/** Snapshot of the newest picture per camera in Redis: written at most this often (FRAME_SNAPSHOT=berkala), kept this long. */
const SNAP_EVERY_MS = 900; // below 1 s, so an edge that sends one picture a second refreshes it every time
const SNAP_TTL_MS = 20_000;
/** A snapshot at most this old is used as it is; an older one, the process holding the edge is asked for the current picture. */
const SNAP_SEGAR_MS = 1500;
/** How long a process waits for the process holding the edge to write the snapshot it asked for. */
const SNAP_TUNGGU_MS = 1500;

export const backplaneEnabled = () => !!env.redisUrl;

// ---------- Frame shards ----------
interface Shard {
  index: number;
  pub: Redis;
  sub: Redis;
  /** Pictures handed to Redis and not answered yet; per shard, so a stuck shard never holds up the others. */
  pending: number;
  /** PUBLISH calls answered, and the subscribers they reached (sum), for the fan-out. */
  publishes: number;
  receivers: number;
  /** Bytes this shard sent to subscribers for this process's pictures (message size × subscribers). */
  outBytes: number;
  /** Pictures not published because the shard was down, slow or refused them. */
  lost: number;
}
let shards: Shard[] = [];

/** Shard of a counter: the same on every process and after every restart, as long as the number of shards is the same. */
export function shardIndex(counterId: string, n: number): number {
  return n <= 1 ? 0 : createHash('sha1').update(counterId).digest().readUInt32BE(0) % n;
}
export const shardCount = () => Math.max(1, env.frameRedisUrls.length);
export const shardOf = (counterId: string) => shardIndex(counterId, shardCount());
const shard = (counterId: string): Shard | undefined => shards[shardIndex(counterId, shards.length)];
const siap = (s: Shard) => s.pub.status === 'ready' && s.sub.status === 'ready';
/** Per shard, for /metrics. */
export const shardStats = () => shards.map((s) => ({ shard: s.index, up: siap(s), publishes: s.publishes, receivers: s.receivers, outBytes: s.outBytes, lost: s.lost }));
/** Frames have their own Redis (not the room one). */
const terpisah = () => shards.length > 0 && shards[0].pub !== pub;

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
  /** WebP pictures taken from the edge held here. */
  webp: number;
  webpBytes: number;
  snapshotBytes: number;
  /** Snapshots this process asked another process for, asked of this process and written, and not answered in time. */
  snapshotMinta: number;
  snapshotJawab: number;
  snapshotGagal: number;
}
const stats = new Map<string, FrameStat>();
export function frameStat(counterId: string): FrameStat {
  let s = stats.get(counterId);
  if (!s) stats.set(counterId, (s = { published: 0, publishedBytes: 0, received: 0, receivedBytes: 0, skippedSepi: 0, skippedFps: 0, webp: 0, webpBytes: 0, snapshotBytes: 0, snapshotMinta: 0, snapshotJawab: 0, snapshotGagal: 0 }));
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
  const terima = (channelBuf: Buffer, msg: Buffer) => {
    const channel = channelBuf.toString();
    if (channel === ROOM) return onRoomMessage(msg);
    if (channel.startsWith(FRAME)) onFrameMessage(channel.slice(FRAME.length), msg);
  };
  sub.on('messageBuffer', terima);
  const baru = (index: number, p: Redis, s: Redis): Shard => ({ index, pub: p, sub: s, pending: 0, publishes: 0, receivers: 0, outBytes: 0, lost: 0 });
  shards = env.frameRedisUrls.length
    ? env.frameRedisUrls.map((url, i) => {
        // A picture is worthless a second later: with the shard down it is dropped at once instead of queued, and a photo
        // proof asking for a snapshot gets "none" within 2 s instead of hanging.
        const p = new Redis(url, { maxRetriesPerRequest: null, enableOfflineQueue: false, commandTimeout: 2000 });
        const s = new Redis(url, { maxRetriesPerRequest: null });
        const lapor = berkala((e: any) => console.warn(`[backplane] redis frame shard ${i}:`, e?.message ?? e));
        p.on('error', lapor);
        s.on('error', lapor);
        s.on('messageBuffer', terima);
        // The shard came back (ioredis subscribes again by itself): wake the processes that paused these counters meanwhile.
        // Shortly after, so the subscriptions are in place when they publish.
        s.on('ready', () =>
          setTimeout(() => {
            for (const id of langganan) if (shardIndex(id, env.frameRedisUrls.length) === i) publish({ t: 'frame_watch', counterId: id });
          }, 300).unref(),
        );
        return baru(i, p, s);
      })
    : [baru(0, pub, sub)];
  if (env.appEnv === 'production' && process.env.NODE_ENV === 'production' && shards.length !== 2)
    console.warn(`[backplane] Redis frame memakai ${shards.length} shard; production ditetapkan 2 (FRAME_REDIS_URLS)`);
  void sub.subscribe(ROOM).catch((e) => console.warn('[backplane] subscribe gagal:', e.message));
  console.log(`[backplane] Redis pub/sub aktif (proses ${originId.slice(0, 8)}), frame: ${terpisah() ? `${shards.length} shard` : 'Redis utama'}`);
}

/** Tests: deliver an event as if another process had published it on the backplane. */
export const terimaUji = (ev: Record<string, unknown>) => onRoomMessage(Buffer.from(JSON.stringify(ev)));

function onRoomMessage(raw: Buffer) {
  try {
    const ev = JSON.parse(raw.toString());
    if (ev.o === originId) return;
    // Someone started listening to a counter's frames: publish them again right away.
    if (ev.t === 'frame_watch') sepiSampai.delete(String(ev.counterId));
    // snapshot asked for / written: between the processes concerned only
    if (ev.t === 'snap_req') return jawabSnapshot(ev);
    if (ev.t === 'snap_ok') return void menunggu.get(String(ev.id))?.();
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
const gagalKirim = berkala((e: any) => console.warn(`[backplane] pesan antar-proses tidak terkirim: ${e?.message ?? e}`));
function berkala(fn: (e: any) => void) {
  let terakhir = 0;
  return (e: any) => {
    if (Date.now() - terakhir < 60_000) return;
    terakhir = Date.now();
    fn(e);
  };
}

// ---------- Frame channels ----------
/** Counters whose frame channel this process listens to. */
const langganan = new Set<string>();
/** Counter → until when nobody but this process listened (frames are not published meanwhile). */
const sepiSampai = new Map<string, number>();

/** Listen to a counter's frames (a screen of that counter is on this process). */
export function langganFrame(counterId: string) {
  const s = shard(counterId);
  if (!s || langganan.has(counterId)) return;
  langganan.add(counterId);
  s.sub
    .subscribe(FRAME + counterId)
    // the process holding the edge may have paused this counter (nobody listened): wake it up
    .then(() => publish({ t: 'frame_watch', counterId }))
    .catch((e) => console.warn('[backplane] subscribe frame gagal:', e.message));
}
export function berhentiFrame(counterId: string) {
  const s = shard(counterId);
  if (!s || !langganan.has(counterId)) return;
  langganan.delete(counterId);
  void s.sub.unsubscribe(FRAME + counterId).catch(() => {});
}
export const melangganFrame = (counterId: string) => langganan.has(counterId);

/**
 * Camera frames are expendable: when the publisher falls behind, drop frames instead of buffering pictures that are
 * already stale when they land. Not published at all while no other process listens to the counter.
 */
export function publishFrame(counterId: string, cam: string, at: number, jpeg: () => Buffer) {
  const sh = shard(counterId);
  if (!sh) return;
  const s = frameStat(counterId);
  if ((sepiSampai.get(counterId) ?? 0) > Date.now()) {
    s.skippedSepi++;
    return;
  }
  if (sh.pending > 60 || sh.pub.status !== 'ready') return void sh.lost++;
  sh.pending++;
  const msg = encodeFrame({ o: originId, cam, at }, jpeg());
  s.published++;
  s.publishedBytes += msg.length;
  sh.pub
    .publish(FRAME + counterId, msg)
    .then((n) => {
      sh.publishes++;
      sh.receivers += n;
      sh.outBytes += n * msg.length;
      // n counts this process too when it listens itself (it has a screen of the counter)
      const lain = n - (langganan.has(counterId) ? 1 : 0);
      if (lain <= 0) sepiSampai.set(counterId, Date.now() + SEPI_MS);
      else sepiSampai.delete(counterId);
    })
    .catch(() => void sh.lost++)
    .finally(() => sh.pending--);
}

// ---------- Snapshots: the newest picture of a camera for any process ----------
// The process holding the edge keeps the newest picture of each camera in memory. A process that needs one it does not
// have (photo proof, AI reading) publishes snap_req; the holder writes that one picture to Redis and answers snap_ok. Before,
// every picture of every camera went to Redis about once a second whether anybody needed it or not.
const snapKey = (counterId: string, cam: string) => `mcs:snap:${counterId}:${cam}`;
const mulaiProses = Date.now();
/** Newest picture per camera that came straight from the edge (or device camera) connected to this process. */
const lokal = new Map<string, { at: number; jpeg: () => Buffer }>();
/** Picture time last written per snapshot key, by the periodic writer and on request. */
const berkalaAt = new Map<string, number>();
const ditulisAt = new Map<string, number>();
/** Does this process hold the counter's edge now? (realtime.ts sets it; an edge that moved to another process stops answering here.) */
let pemegang: (counterId: string) => boolean = () => true;
export const aturPemegang = (fn: (counterId: string) => boolean) => void (pemegang = fn);

const snapshotBerkala = () => env.frameSnapshot === 'berkala' || Date.now() - mulaiProses < env.frameSnapshotPeralihanMs;

/** A picture from the edge connected here: remembered for requests, and (FRAME_SNAPSHOT=berkala or right after start) written at most once a second. */
export function simpanSnapshot(counterId: string, cam: string, at: number, jpeg: () => Buffer) {
  if (!shard(counterId)) return;
  const k = snapKey(counterId, cam);
  lokal.set(k, { at, jpeg });
  if (!snapshotBerkala() || at - (berkalaAt.get(k) ?? 0) < SNAP_EVERY_MS) return;
  berkalaAt.set(k, at);
  void tulisSnapshot(counterId, cam, at, jpeg);
}

async function tulisSnapshot(counterId: string, cam: string, at: number, jpeg: () => Buffer): Promise<boolean> {
  const sh = shard(counterId);
  if (!sh) return false;
  const k = snapKey(counterId, cam);
  const head = Buffer.alloc(8);
  head.writeDoubleBE(at);
  const v = Buffer.concat([head, jpeg()]);
  frameStat(counterId).snapshotBytes += v.length;
  try {
    await sh.pub.set(k, v, 'PX', SNAP_TTL_MS);
    ditulisAt.set(k, at);
    return true;
  } catch (e) {
    gagalKirim(e);
    return false;
  }
}

/** Another process asked for a camera's picture: the process holding the edge writes its newest one and says so. */
function jawabSnapshot(ev: any) {
  const counterId = String(ev.counterId ?? '');
  const cam = String(ev.cam ?? '');
  const k = snapKey(counterId, cam);
  const f = lokal.get(k);
  const maxAgeMs = Math.min(60_000, Math.max(1000, Number(ev.maxAgeMs) || 10_000));
  if (!f || Date.now() - f.at > maxAgeMs || !pemegang(counterId)) return;
  frameStat(counterId).snapshotJawab++;
  void (async () => {
    // the same picture is already in Redis (asked twice in a row): no second write
    const ok = ditulisAt.get(k) === f.at || (await tulisSnapshot(counterId, cam, f.at, f.jpeg));
    if (ok) publish({ t: 'snap_ok', id: ev.id, counterId, cam, at: f.at });
  })();
}

/** Requests waiting for snap_ok, by request id. */
const menunggu = new Map<string, () => void>();
/** One request per camera at a time; callers at the same moment share it. */
const berjalan = new Map<string, Promise<void>>();

function mintaSnapshot(counterId: string, cam: string, maxAgeMs: number): Promise<void> {
  const k = snapKey(counterId, cam);
  let p = berjalan.get(k);
  if (p) return p;
  const id = randomUUID();
  const s = frameStat(counterId);
  s.snapshotMinta++;
  p = new Promise<void>((selesai) => {
    const t = setTimeout(() => {
      s.snapshotGagal++;
      selesai();
    }, SNAP_TUNGGU_MS);
    menunggu.set(id, () => {
      clearTimeout(t);
      selesai();
    });
    publish({ t: 'snap_req', id, counterId, cam, maxAgeMs });
  }).finally(() => {
    menunggu.delete(id);
    berjalan.delete(k);
  });
  berjalan.set(k, p);
  return p;
}

/**
 * The current picture of a camera whose edge is on another process: the snapshot in Redis when it is at most 1.5 s
 * old (FRAME_SNAPSHOT=berkala, a server of the previous version, or asked for a moment ago), else the process holding
 * the edge is asked to write it (up to 1.5 s). Null when there is no picture at most maxAgeMs old.
 */
export async function ambilSnapshotSegar(counterId: string, cam: string, maxAgeMs = 10_000): Promise<{ at: number; buf: Buffer } | null> {
  const muda = (s: { at: number } | null, batas: number) => !!s && Date.now() - s.at <= batas;
  const ada = await ambilSnapshot(counterId, cam);
  if (muda(ada, Math.min(maxAgeMs, SNAP_SEGAR_MS))) return ada;
  if (!pub || pub.status !== 'ready') return muda(ada, maxAgeMs) ? ada : null;
  await mintaSnapshot(counterId, cam, maxAgeMs);
  // answered, or not in time (the holder may be a server of the previous version that writes every second): read it again
  const baru = await ambilSnapshot(counterId, cam);
  const pilih = baru && (!ada || baru.at >= ada.at) ? baru : ada;
  return muda(pilih, maxAgeMs) ? pilih : null;
}

/**
 * From the counter's shard. Not there: the main Redis once more, where servers without FRAME_REDIS_URLS keep it, so photo
 * proof goes on during the rolling deploy that switches the shards on (or off).
 */
async function ambilBuffer(counterId: string, k: string): Promise<Buffer | null> {
  const sh = shard(counterId);
  if (!sh) return null;
  const v = await sh.pub.getBuffer(k).catch(() => null);
  return v ?? (terpisah() && pub?.status === 'ready' ? await pub.getBuffer(k).catch(() => null) : null);
}

export async function ambilSnapshot(counterId: string, cam: string): Promise<{ at: number; buf: Buffer } | null> {
  const v = await ambilBuffer(counterId, snapKey(counterId, cam));
  if (!v || v.length < 9) return null;
  return { at: v.readDoubleBE(0), buf: v.subarray(8) };
}

/** Water-scale camera at the moment of the last measurement: one picture per measurement, kept 6 hours. */
export function simpanAirFoto(counterId: string, buf: Buffer | null) {
  const sh = shard(counterId);
  if (!sh) return;
  const k = `mcs:airfoto:${counterId}`;
  (buf ? sh.pub.set(k, buf, 'EX', 6 * 3600) : sh.pub.del(k)).catch(gagalKirim);
  // one left on the main Redis by a server without shards would come back as this measurement's picture
  if (terpisah()) pub?.del(k).catch(() => {});
}
export async function ambilAirFoto(counterId: string): Promise<Buffer | null> {
  return ambilBuffer(counterId, `mcs:airfoto:${counterId}`);
}
