-- Chat Finance ↔ Head Store ↔ CS. Dua jenis ruang: per transaksi (tx_id terisi) dan per cabang (tx_id NULL).
-- Finance melihat semua cabang; Head Store dan CS hanya cabangnya sendiri.
-- chat_baca.ruang = 'tx:<id>' atau 'cabang:<id>': kapan petugas terakhir membuka ruang itu (untuk hitungan belum dibaca).
CREATE TABLE IF NOT EXISTS chat_pesan (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  tx_id uuid REFERENCES transactions(id) ON DELETE CASCADE,
  staff_id uuid REFERENCES staff(id) ON DELETE SET NULL,
  nama text NOT NULL,
  role text NOT NULL,
  teks text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_pesan_ruang_idx ON chat_pesan (branch_id, tx_id, created_at);
CREATE INDEX IF NOT EXISTS chat_pesan_waktu_idx ON chat_pesan (created_at DESC);
CREATE TABLE IF NOT EXISTS chat_baca (
  staff_id uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  ruang text NOT NULL,
  dibaca_at timestamptz NOT NULL,
  PRIMARY KEY (staff_id, ruang)
);
