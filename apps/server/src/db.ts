import pg from 'pg';
import { env } from './env.ts';
import { migrate } from './migrate.ts';

// numeric -> JS number (weights/kadar fit easily); bigint (Rupiah) -> number
pg.types.setTypeParser(1700, (v) => Number(v));
pg.types.setTypeParser(20, (v) => Number(v));

export const pool = new pg.Pool({
  connectionString: env.databaseUrl,
  // Remote database (Layerbase, another continent): opening a connection costs several round trips (TCP, TLS,
  // login), so keep a few open between CS actions instead of closing them after 30 s idle. TCP keep-alive probes
  // every 10 s stop routers from silently dropping them; a dropped one is reported to pool.on('error') and replaced.
  min: 4,
  idleTimeoutMillis: 10 * 60_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
});

// An idle connection that breaks (network change, database restart) is reported here.
// Without this listener pg re-throws it and the whole server process exits.
// The pool simply opens a new connection for the next query.
pool.on('error', (err) => {
  console.warn(`[db] koneksi database menganggur terputus: ${err.message}`);
});

export async function q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

export async function one<T = any>(sql: string, params: unknown[] = []): Promise<T | null> {
  const rows = await q<T>(sql, params);
  return rows[0] ?? null;
}

/** Applies the numbered migrations in sql/migrations that this database has not had yet (see migrate.ts). */
export async function applySchema(log: (m: string) => void = () => {}) {
  return migrate(pool, { log });
}

export async function audit(txId: string | null, actor: string, action: string, data?: unknown) {
  await q('INSERT INTO audit_log (tx_id, actor, action, data) VALUES ($1,$2,$3,$4)', [
    txId,
    actor,
    action,
    data == null ? null : JSON.stringify(data),
  ]);
}

/** ORDER BY untuk nama counter: "Counter 2" sebelum "Counter 10". */
export const urutCounter = (kolom = 'nama') =>
  `regexp_replace(${kolom}, '[0-9].*$', ''), substring(${kolom} from '[0-9]+')::numeric NULLS FIRST, ${kolom}`;
