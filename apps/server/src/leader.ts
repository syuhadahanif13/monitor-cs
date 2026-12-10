// One leader among many processes: the background loops (price sync, CRM/REI/employee sync,
// e-meterai queue, queue-machine sender, S3 retry uploader) must run exactly once, however many
// cluster workers and replicas serve traffic. Leadership is a Postgres advisory lock held inside
// an open transaction on a dedicated connection — that survives transaction pooling (the Layerbase
// pooler), unlike a session lock. Verified against the pooler 2026-12-10.
import type { PoolClient } from 'pg';
import { pool } from './db.ts';
import { env } from './env.ts';

const LEADER_KEY = 727_272_001;
const SCHEMA_KEY = 727_272_002;

let leader = false;
let acquiring = false;
let client: PoolClient | null = null;
let keepalive: NodeJS.Timeout | null = null;
const callbacks: (() => void)[] = [];

export const isLeader = () => leader;

/** Run fn once this process leads (immediately when it already does). */
export function onLeadership(fn: () => void) {
  if (leader) fn();
  else callbacks.push(fn);
}

export function startLeaderElection() {
  void tryAcquire();
  setInterval(() => void tryAcquire(), 5_000).unref();
}

async function tryAcquire() {
  if (leader || acquiring) return;
  acquiring = true;
  try {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const r = await c.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [LEADER_KEY]);
      if (!r.rows[0]?.ok) {
        await c.query('ROLLBACK');
        c.release();
        return;
      }
    } catch (e) {
      c.release(true);
      throw e;
    }
    client = c;
    leader = true;
    console.log('[leader] proses ini pemimpin loop latar');
    c.on('error', stepDown);
    keepalive = setInterval(() => {
      c.query('SELECT 1').catch(stepDown);
    }, 10_000);
    keepalive.unref();
    for (const fn of callbacks.splice(0)) {
      try {
        fn();
      } catch (e) {
        console.error('[leader] starter loop gagal:', e);
      }
    }
  } catch (e: any) {
    console.warn(`[leader] belum bisa ambil kunci: ${e.message}`);
  } finally {
    acquiring = false;
  }
}

function stepDown() {
  if (!leader) return;
  leader = false;
  if (keepalive) clearInterval(keepalive);
  keepalive = null;
  try {
    client?.release(true);
  } catch {
    /* sudah putus */
  }
  client = null;
  // In multi-process mode another process may already lead: exit instead of risking doubled loops.
  // The cluster primary / Kubernetes restarts this process and it rejoins as a follower.
  if (env.clusterWorkers > 1 || env.redisUrl) {
    console.error('[leader] kepemimpinan hilang di mode multi-proses — proses keluar agar loop tidak ganda');
    process.exit(1);
  }
  console.warn('[leader] kepemimpinan hilang — mencoba lagi');
}

/**
 * Serialize schema apply + bootstrap across processes booting at the same time.
 * The lock is only a mutex: fn itself queries through the pool as usual.
 */
export async function withSchemaLock<T>(fn: () => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock($1)', [SCHEMA_KEY]);
    return await fn();
  } finally {
    try {
      await c.query('ROLLBACK');
    } catch {
      /* koneksi sudah putus: kunci lepas sendiri */
    }
    c.release();
  }
}
