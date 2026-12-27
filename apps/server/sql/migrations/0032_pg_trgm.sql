-- Index trigram untuk pencarian ILIKE '%kata%'.
-- Sudah dipasang langsung ke database staging dan production oleh DevOps
-- pada 2026-12-27; file ini supaya database fresh/restore ikut mendapatnya.
-- Idempotent: no-op di database yang index-nya sudah ada.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_transactions_no_trgm
  ON transactions USING gin (no gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_transactions_customer_nama_trgm
  ON transactions USING gin ((customer->>'nama') gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_items_kode_barang_trgm
  ON items USING gin (kode_barang gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_items_nama_trgm
  ON items USING gin (nama gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_bank_mutasi_keterangan_trgm
  ON bank_mutasi USING gin (keterangan gin_trgm_ops);
