-- Jual: biaya admin bank Rp6.500 dipotong bila dana ditransfer ke rekening selain BCA dan nilai emas di bawah Rp20.000.000.
-- Dicatat per transaksi saat transaksi dimulai; transaksi lama tetap 0, sehingga totalnya tidak berubah.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS biaya_transfer integer NOT NULL DEFAULT 0;
