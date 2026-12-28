-- Harga manual per store: CS / Head Store mengubah satu harga untuk store-nya sendiri.
--   karat — Harga per Karat (Jual perhiasan, Rp/gram), produk = "K24*", "K23", …
--   lm    — Harga Kami Beli (Jual logam mulia, Rp/gram), produk = "LM ANTAM BARU", …
--   jual  — harga jual LM ke pelanggan (Beli, Rp/keping), produk = SKU sheet ("LMB-1", …)
-- harga_pusat = harga pusat saat harga manual disimpan. Harga manual hanya berlaku selama harga pusat
-- produk itu belum berubah; begitu pusat mengubahnya, harga pusat yang baru yang dipakai (baris dihapus
-- oleh sinkronisasi berikutnya dan tercatat di audit_log).
CREATE TABLE IF NOT EXISTS harga_manual (
  branch_id uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  tabel text NOT NULL CHECK (tabel IN ('karat', 'lm', 'jual')),
  produk text NOT NULL,
  harga bigint NOT NULL CHECK (harga > 0),
  harga_pusat bigint NOT NULL,
  oleh text NOT NULL,
  oleh_id uuid,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (branch_id, tabel, produk)
);
