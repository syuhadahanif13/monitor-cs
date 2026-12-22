// Redis pub/sub backplane: lets many server processes (cluster workers × replicas) act as one.
// Room state and broadcasts are published here; every process applies the events of the others to
// its local room replica and delivers them to the sockets it holds. Without REDIS_URL the server
// runs exactly as before — one process, everything local — so a missing Redis never stops a counter.
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { env } from './env.ts';

/** This process, so it can ignore the echo of its own events. */
export const originId = randomUUID();

type Handler = (ev: any) => void;
const handlers: Handler[] = [];
let pub: Redis | null = null;
let pendingFrames = 0;

export const backplaneEnabled = () => !!env.redisUrl;

export function onBackplane(fn: Handler) {
  handlers.push(fn);
}

export function startBackplane() {
  if (!env.redisUrl || pub) return;
  pub = new Redis(env.redisUrl, { maxRetriesPerRequest: null });
  const sub = new Redis(env.redisUrl, { maxRetriesPerRequest: null });
  pub.on('error', (e) => console.warn('[backplane] redis:', e.message));
  sub.on('error', (e) => console.warn('[backplane] redis:', e.message));
  sub.on('message', (_channel, raw) => {
    try {
      const ev = JSON.parse(raw);
      if (ev.o === originId) return;
      for (const fn of handlers) fn(ev);
    } catch {
      /* event rusak diabaikan */
    }
  });
  void sub.subscribe('mcs:room').catch((e) => console.warn('[backplane] subscribe gagal:', e.message));
  console.log(`[backplane] Redis pub/sub aktif (proses ${originId.slice(0, 8)})`);
}

/** Publish a room event to the other processes. Fire-and-forget: local delivery already happened. */
export function publish(ev: Record<string, unknown>) {
  if (!pub) return;
  pub.publish('mcs:room', JSON.stringify({ ...ev, o: originId })).catch(gagalKirim);
}

/** A lost message is not retried, but it is logged (at most once a minute), so a full Redis (OOM) shows in the log. */
let gagalTerakhir = 0;
function gagalKirim(e: any) {
  if (Date.now() - gagalTerakhir < 60_000) return;
  gagalTerakhir = Date.now();
  console.warn(`[backplane] pesan antar-proses tidak terkirim: ${e?.message ?? e}`);
}

/**
 * Camera frames are expendable and arrive 10–20× a second: when the publisher falls behind,
 * drop frames instead of buffering pictures that are already stale when they land.
 */
export function publishFrame(ev: Record<string, unknown>) {
  if (!pub || pendingFrames > 60) return;
  pendingFrames++;
  pub
    .publish('mcs:room', JSON.stringify({ ...ev, o: originId }))
    .catch(() => {})
    .finally(() => pendingFrames--);
}
