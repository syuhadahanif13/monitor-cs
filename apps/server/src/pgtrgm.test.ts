// Migration 0032: the pg_trgm indexes for ILIKE '%kata%' search exist and are valid on a fresh database, and the
// migration is a no-op where DevOps had already created them by hand (staging/production, 27 Dec 2026).
// Database tests need TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;
else process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';

const INDEXES = [
  'idx_bank_mutasi_keterangan_trgm',
  'idx_items_kode_barang_trgm',
  'idx_items_nama_trgm',
  'idx_transactions_customer_nama_trgm',
  'idx_transactions_no_trgm',
];

test('0032 pg_trgm: lima index trigram valid, migrasi aman diulang', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, q, pool } = await import('./db.ts');
  t.after(() => pool.end());
  await applySchema();
  const cek = async () =>
    (
      await q(
        `SELECT c.relname, i.indisvalid, am.amname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_am am ON am.oid = c.relam
          WHERE c.relname LIKE 'idx_%_trgm' ORDER BY 1`,
      )
    ).map((r: any) => `${r.relname} ${r.amname} ${r.indisvalid}`);
  assert.deepEqual(await cek(), INDEXES.map((n) => `${n} gin true`));
  assert.equal((await q(`SELECT versi FROM schema_migrations WHERE versi = '0032'`)).length, 1);

  // the same file again (as on production, where the indexes already existed): nothing changes, no error
  const sql = fs.readFileSync(new URL('../sql/migrations/0032_pg_trgm.sql', import.meta.url), 'utf8');
  await q(sql);
  assert.deepEqual(await cek(), INDEXES.map((n) => `${n} gin true`));

  // the search uses the index
  const c = await pool.connect();
  let plan = '';
  try {
    await c.query('SET enable_seqscan = off');
    plan = (await c.query(`EXPLAIN SELECT id FROM transactions WHERE customer->>'nama' ILIKE '%budi%'`)).rows.map((r: any) => r['QUERY PLAN']).join('\n');
  } finally {
    await c.query('RESET enable_seqscan');
    c.release();
  }
  assert.match(plan, /idx_transactions_customer_nama_trgm/);
});
