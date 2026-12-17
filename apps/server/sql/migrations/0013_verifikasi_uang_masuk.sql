-- Beli emas: Finance memverifikasi uang pembeli sudah masuk sebelum logam mulia diserahkan. CS mencatat pembayaran
-- (tunai, atau transfer dengan bukti) → masuk_diajukan_at terisi, transaksi tetap menunggu_pembayaran. Finance menandai
-- "uang sudah masuk" → dibayar (serah terima di tablet terbuka), atau "belum masuk" dengan alasan → catatan CS dihapus,
-- CS mencatat lagi atau membatalkan transaksi.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS masuk_diajukan_at timestamptz;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS masuk_diajukan_by uuid REFERENCES staff(id) ON DELETE SET NULL;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS masuk_diajukan_nama text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS masuk_verif_at timestamptz;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS masuk_verif_nama text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS masuk_ditolak_at timestamptz;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS masuk_ditolak_nama text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS masuk_ditolak_alasan text;
CREATE INDEX IF NOT EXISTS tx_masuk_menunggu_idx ON transactions (masuk_diajukan_at) WHERE masuk_diajukan_at IS NOT NULL AND status = 'menunggu_pembayaran';
