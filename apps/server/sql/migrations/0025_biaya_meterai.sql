-- Jual: biaya e-meterai dipotong dari total yang dibayarkan ke penjual (Rp12.000), dicatat per transaksi saat transaksi dimulai.
-- Transaksi lama tetap 0, sehingga totalnya tidak berubah.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS biaya_meterai integer NOT NULL DEFAULT 0;
