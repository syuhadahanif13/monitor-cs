-- Watermark per pekerjaan latar: sampai titik mana data sudah diproses, supaya putaran berikutnya hanya
-- membaca baris yang baru atau berubah sesudahnya (bukan memindai seluruh tabel tiap putaran).
-- Dipakai backfill customer verified (customerverified.ts): value = customers.updated_at terbesar yang sudah di-enqueue.
CREATE TABLE IF NOT EXISTS job_watermark (
  name text PRIMARY KEY,
  value timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
