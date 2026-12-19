-- Split pembayaran: rekening 2 boleh atas nama orang lain. CS memotret KTP kedua; penjual menyatakan hubungannya.
-- {nama, nik, hubungan, ktp_path} — foto KTP privat seperti ktp_path, dibuka lewat GET /api/tx/:id/ktp?ke=2.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS split_pihak2 jsonb;
