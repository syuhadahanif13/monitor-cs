// Numbered database migrations: apps/server/sql/migrations/NNNN_name.sql, applied once each, in order.
//
// - Each file runs in its own transaction together with its row in schema_migrations: a failing migration
//   leaves nothing half done and is tried again on the next start.
// - A migration that already ran is never run again. Do not edit it afterwards: write a new file instead
//   (an edited file is reported at start, with its name, and is not re-run).
// - 0001_baseline.sql is the old schema.sql as it stood at v49. It is idempotent, so on a database that
//   already had that schema it changes nothing and is only recorded.
// - Callers serialize concurrent starts (server.ts holds withSchemaLock around this).
import crypto from 'node:crypto';
import fs from 'node:fs';
import type pg from 'pg';

export const MIGRATIONS_DIR = new URL('../sql/migrations/', import.meta.url);
const NAME = /^(\d{4})_[a-z0-9_-]+\.sql$/;

export interface Migration {
  versi: string;
  nama: string;
  sql: string;
  checksum: string;
}

export function readMigrations(dir: URL = MIGRATIONS_DIR): Migration[] {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const seen = new Map<string, string>();
  return files.map((nama) => {
    const m = NAME.exec(nama);
    if (!m) throw new Error(`nama migrasi tidak sah: ${nama} (harus NNNN_nama.sql, huruf kecil)`);
    const versi = m[1];
    if (seen.has(versi)) throw new Error(`nomor migrasi ${versi} dipakai dua kali: ${seen.get(versi)} dan ${nama}`);
    seen.set(versi, nama);
    const sql = fs.readFileSync(new URL(nama, dir), 'utf8');
    return { versi, nama, sql, checksum: crypto.createHash('sha256').update(sql).digest('hex') };
  });
}

export interface MigrateResult {
  applied: string[];
  changed: string[];
  unknown: string[];
}

type Db = Pick<pg.Pool, 'connect'>;

export async function migrate(db: Db, opts: { dir?: URL; log?: (m: string) => void } = {}): Promise<MigrateResult> {
  const log = opts.log ?? (() => {});
  const files = readMigrations(opts.dir);
  const c = await db.connect();
  try {
    await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      versi text PRIMARY KEY,
      nama text NOT NULL,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const done = new Map<string, { nama: string; checksum: string }>(
      (await c.query('SELECT versi, nama, checksum FROM schema_migrations')).rows.map((r) => [r.versi, r]),
    );
    const res: MigrateResult = { applied: [], changed: [], unknown: [] };
    const known = new Set(files.map((f) => f.versi));
    for (const v of done.keys()) if (!known.has(v)) res.unknown.push(`${v} ${done.get(v)!.nama}`);
    if (res.unknown.length) log(`[migrasi] database punya migrasi yang tidak ada di kode ini (versi lebih baru?): ${res.unknown.join(', ')}`);

    for (const m of files) {
      const d = done.get(m.versi);
      if (d) {
        if (d.checksum !== m.checksum) res.changed.push(m.nama);
        continue;
      }
      const t0 = Date.now();
      await c.query('BEGIN');
      try {
        await c.query(m.sql);
        await c.query('INSERT INTO schema_migrations (versi, nama, checksum) VALUES ($1, $2, $3)', [m.versi, m.nama, m.checksum]);
        await c.query('COMMIT');
      } catch (e: any) {
        await c.query('ROLLBACK').catch(() => {});
        throw new Error(`migrasi ${m.nama} gagal, tidak ada yang diubah: ${e.message}`);
      }
      res.applied.push(m.nama);
      log(`[migrasi] ${m.nama} diterapkan (${Date.now() - t0} ms)`);
    }
    if (res.changed.length) log(`[migrasi] berkas yang sudah diterapkan berubah (tidak dijalankan ulang; buat migrasi baru): ${res.changed.join(', ')}`);
    return res;
  } finally {
    c.release();
  }
}
