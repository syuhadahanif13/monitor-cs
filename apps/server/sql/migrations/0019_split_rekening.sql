-- Jual: dana bisa dikirim ke dua rekening atas nama penjual (mis. batas transfer harian bank).
-- CS menetapkan jumlah ke rekening 1 di tahap Surat persetujuan; sisanya ke rekening 2. Pelanggan mengisi kedua
-- rekening di tablet, Finance mengunggah bukti untuk tiap transfer.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS split_jumlah1 bigint;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS bank2 jsonb;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS paid_proof2_path text;
