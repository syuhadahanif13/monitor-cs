-- Revisi transaksi jual yang belum dibayar. Finance mengembalikannya ke cabang, atau Head Store menariknya / meminta
-- CS memperbaiki, bila ada data yang kurang atau tidak sesuai. Selama revisi transaksi kembali menunggu validasi Head
-- Store (validasi dan tanda tangan Pusat dihapus). revisi_ke = siapa yang sedang memperbaiki: 'headstore' atau 'cs';
-- NULL = tidak sedang direvisi. CS hanya bisa mengubah data transaksi yang sudah diunggah selama revisi_ke = 'cs'.
-- Yang bisa diubah: kontak pelanggan, foto identitas, foto barang, rekening tujuan (dicek lagi dengan nama KTP).
-- Berat, kadar, dan harga tidak bisa diubah: itu isi persetujuan yang ditandatangani penjual.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS revisi_ke text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS revisi_dari text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS revisi_alasan text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS revisi_oleh text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS revisi_at timestamptz;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS revisi_n int NOT NULL DEFAULT 0;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS revisi_ubah jsonb NOT NULL DEFAULT '[]';
CREATE INDEX IF NOT EXISTS tx_revisi_idx ON transactions (branch_id) WHERE revisi_ke IS NOT NULL;
