// Numbered migrations (migrate.ts) on throwaway databases: empty, already on the old schema, a new migration,
// a failing one, an edited one. Never the production database: TEST_DATABASE_URL only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur';

/** A fresh database on the test server, dropped afterwards. */
async function dbBaru(fn: (pool: pg.Pool) => Promise<void>) {
  const nama = `uji_migrasi_${randomUUID().slice(0, 8)}`;
  const admin = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${nama}`);
  const u = new URL(TEST_DATABASE_URL!);
  u.pathname = '/' + nama;
  const pool = new pg.Pool({ connectionString: u.toString(), max: 2 });
  try {
    await fn(pool);
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${nama}`);
    await admin.end();
  }
}

/** A migrations folder: the real baseline plus the given extra files. */
function folder(extra: Record<string, string> = {}): URL {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'migrasi-'));
  fs.copyFileSync(new URL('../sql/migrations/0001_baseline.sql', import.meta.url), path.join(d, '0001_baseline.sql'));
  for (const [n, s] of Object.entries(extra)) fs.writeFileSync(path.join(d, n), s);
  return pathToFileURL(d + '/');
}

test('nama berkas migrasi diperiksa', () => {
  return import('./migrate.ts').then(({ readMigrations }) => {
    assert.equal(readMigrations()[0].nama, '0001_baseline.sql');
    assert.throws(() => readMigrations(folder({ 'tambah.sql': 'SELECT 1' })), /nama migrasi tidak sah/);
    assert.throws(() => readMigrations(folder({ '0001_lagi.sql': 'SELECT 1' })), /dipakai dua kali/);
  });
});

test('database kosong: baseline lalu migrasi baru, sekali saja', { skip }, async () => {
  const { migrate } = await import('./migrate.ts');
  await dbBaru(async (pool) => {
    const dir = folder({ '0002_catatan.sql': `CREATE TABLE catatan_uji (id int PRIMARY KEY); INSERT INTO catatan_uji VALUES (1);` });
    const r1 = await migrate(pool, { dir });
    assert.deepEqual(r1.applied, ['0001_baseline.sql', '0002_catatan.sql']);
    assert.ok((await pool.query(`SELECT 1 FROM information_schema.tables WHERE table_name = 'transactions'`)).rowCount);
    const r2 = await migrate(pool, { dir });
    assert.deepEqual(r2.applied, [], 'tidak ada yang dijalankan ulang');
    assert.equal((await pool.query('SELECT count(*)::int n FROM catatan_uji')).rows[0].n, 1);
    assert.deepEqual((await pool.query('SELECT versi FROM schema_migrations ORDER BY versi')).rows.map((r) => r.versi), ['0001', '0002']);
  });
});

test('database lama (skema sudah ada, belum ada schema_migrations): baseline hanya dicatat', { skip }, async () => {
  const { migrate } = await import('./migrate.ts');
  await dbBaru(async (pool) => {
    const baseline = fs.readFileSync(new URL('../sql/migrations/0001_baseline.sql', import.meta.url), 'utf8');
    await pool.query(baseline); // as the old schema.sql did on every start
    const b = await pool.query(`INSERT INTO branches (kode, nama) VALUES ('LAMA', 'Cabang lama') RETURNING id`);
    const r = await migrate(pool, { dir: folder() });
    assert.deepEqual(r.applied, ['0001_baseline.sql']);
    assert.equal((await pool.query('SELECT nama FROM branches WHERE id = $1', [b.rows[0].id])).rows[0].nama, 'Cabang lama', 'data tetap');
  });
});

test('migrasi gagal: tidak ada yang berubah, dicoba lagi saat menyala berikutnya', { skip }, async () => {
  const { migrate } = await import('./migrate.ts');
  await dbBaru(async (pool) => {
    await migrate(pool, { dir: folder() });
    const rusak = folder({ '0002_rusak.sql': `CREATE TABLE setengah_jadi (id int); SELECT kolom_tidak_ada FROM branches;` });
    await assert.rejects(migrate(pool, { dir: rusak }), /0002_rusak\.sql gagal, tidak ada yang diubah/);
    assert.equal((await pool.query(`SELECT 1 FROM information_schema.tables WHERE table_name = 'setengah_jadi'`)).rowCount, 0);
    assert.equal((await pool.query(`SELECT 1 FROM schema_migrations WHERE versi = '0002'`)).rowCount, 0);
    const baik = folder({ '0002_rusak.sql': `CREATE TABLE setengah_jadi (id int);` });
    assert.deepEqual((await migrate(pool, { dir: baik })).applied, ['0002_rusak.sql']);
  });
});

test('berkas yang sudah diterapkan lalu diubah: dilaporkan, tidak dijalankan ulang', { skip }, async () => {
  const { migrate } = await import('./migrate.ts');
  await dbBaru(async (pool) => {
    await migrate(pool, { dir: folder({ '0002_a.sql': `CREATE TABLE ubah_uji (id int);` }) });
    const pesan: string[] = [];
    const r = await migrate(pool, { dir: folder({ '0002_a.sql': `CREATE TABLE ubah_uji (id int); DROP TABLE ubah_uji;` }), log: (m) => pesan.push(m) });
    assert.deepEqual(r.changed, ['0002_a.sql']);
    assert.ok(pesan.some((m) => m.includes('0002_a.sql')));
    assert.ok((await pool.query(`SELECT 1 FROM information_schema.tables WHERE table_name = 'ubah_uji'`)).rowCount, 'tidak dijalankan ulang');
    // a database migrated by a newer version: reported, nothing fails
    await pool.query(`INSERT INTO schema_migrations (versi, nama, checksum) VALUES ('0099', '0099_baru.sql', 'x')`);
    assert.deepEqual((await migrate(pool, { dir: folder({ '0002_a.sql': `CREATE TABLE ubah_uji (id int);` }) })).unknown, ['0099 0099_baru.sql']);
  });
});
