-- Pelanggan lama dari CRM IONBIT: id-nya di sana, dan apakah sudah pernah mengulas outlet di Google Maps
-- (dari IONBIT atau dari transaksi di Monitoring CS). Transaksi baru orang ini mulai dengan ulasan "sudah".
ALTER TABLE customers ADD COLUMN IF NOT EXISTS ionbit_id integer;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS google_review_sudah boolean NOT NULL DEFAULT false;
