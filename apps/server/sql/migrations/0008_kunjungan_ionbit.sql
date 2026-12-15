-- Kunjungan nasabah dari CRM IONBIT (sebelum dan di luar Monitoring CS): siapa datang ke cabang mana, tanggal berapa.
-- IONBIT tidak punya data antrian lewat API-nya; yang ada transaksi. Satu baris di sini = satu nasabah di satu outlet
-- pada satu tanggal, dengan semua transaksi IONBIT-nya (satu transaksi IONBIT = satu produk). Diisi ionbitkunjungan.ts,
-- disajikan ke CRM NEW lewat GET /api/crm/v1/ionbit-visits (bertahap lewat updated_at, seperti /visits).
CREATE TABLE IF NOT EXISTS ionbit_kunjungan (
  kunci text PRIMARY KEY,                -- "<customer_id>:<outlet_id>:<tanggal>", atau "trx:<id>" bila tanpa nasabah
  tanggal date NOT NULL,                 -- tanggal transaksi di IONBIT (bisa keliru diketik, mis. 1957)
  customer_id integer,                   -- id nasabah di IONBIT
  customer_nama text,
  customer_hp text,
  outlet_id integer NOT NULL,            -- id outlet di IONBIT = branches.crm_outlet_id
  outlet_nama text,
  cs jsonb NOT NULL DEFAULT '[]',        -- [{id, name}] CS IONBIT yang mencatat
  transaksi jsonb NOT NULL DEFAULT '[]', -- transaksi IONBIT kunjungan ini, urut id
  jumlah_transaksi integer NOT NULL DEFAULT 0,
  total bigint NOT NULL DEFAULT 0,
  grand_total bigint NOT NULL DEFAULT 0,
  pertama_at timestamptz,                -- created_at transaksi paling awal (waktu dicatat di IONBIT)
  hash text NOT NULL,                    -- isi di atas; updated_at hanya bergeser bila isinya berubah
  dihapus boolean NOT NULL DEFAULT false, -- semua transaksinya hilang dari IONBIT
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ionbit_kunjungan_updated_idx ON ionbit_kunjungan (updated_at, kunci);
CREATE INDEX IF NOT EXISTS ionbit_kunjungan_tanggal_idx ON ionbit_kunjungan (tanggal);
CREATE INDEX IF NOT EXISTS ionbit_kunjungan_customer_idx ON ionbit_kunjungan (customer_id);
CREATE INDEX IF NOT EXISTS ionbit_kunjungan_outlet_idx ON ionbit_kunjungan (outlet_id, tanggal);

-- Kemajuan tarikan (satu baris).
CREATE TABLE IF NOT EXISTS ionbit_tarik (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  backfill_sampai date,                  -- hari terakhir yang sudah ditarik utuh (naik dari 2024-07-01)
  backfill_selesai_at timestamptz,
  ulang_30_at timestamptz,               -- terakhir menarik ulang 30 hari ke belakang
  terakhir_at timestamptz,
  terakhir_error text,
  permintaan bigint NOT NULL DEFAULT 0
);
INSERT INTO ionbit_tarik (id) VALUES (1) ON CONFLICT DO NOTHING;
