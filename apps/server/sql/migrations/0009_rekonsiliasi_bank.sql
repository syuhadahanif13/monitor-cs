-- Rekonsiliasi bank: mutasi rekening perusahaan diimpor dari file (CSV / Excel internet banking) lalu dicocokkan
-- dengan pembayaran di sistem: dana keluar ↔ transfer ke penjual, dana masuk ↔ transfer pembeli logam mulia.
CREATE TABLE IF NOT EXISTS bank_impor (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rekening text NOT NULL,        -- label rekening perusahaan, mis. "BCA 123-456-7890"
  nama_file text,
  n_baris int NOT NULL,
  n_baru int NOT NULL,
  n_cocok int NOT NULL DEFAULT 0,
  oleh text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS bank_mutasi (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  impor_id uuid REFERENCES bank_impor(id) ON DELETE SET NULL,
  rekening text NOT NULL,
  tanggal date NOT NULL,
  keterangan text NOT NULL,
  arah text NOT NULL CHECK (arah IN ('keluar', 'masuk')),
  jumlah bigint NOT NULL CHECK (jumlah > 0),
  saldo bigint,
  kunci text NOT NULL UNIQUE,    -- rekening|tanggal|arah|jumlah|keterangan|urutan baris kembar: impor ulang tidak menggandakan
  tx_id uuid REFERENCES transactions(id),
  cocok_oleh text,               -- 'otomatis' atau nama petugas
  cocok_at timestamptz,
  abaikan_alasan text,           -- bukan pembayaran transaksi (biaya admin, setoran, ...): tidak perlu dicocokkan
  abaikan_nama text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bank_mutasi_tanggal_idx ON bank_mutasi (tanggal DESC);
CREATE UNIQUE INDEX IF NOT EXISTS bank_mutasi_tx_uidx ON bank_mutasi (tx_id) WHERE tx_id IS NOT NULL;
