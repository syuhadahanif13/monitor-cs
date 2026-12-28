-- Jual: CS memilih surat kepemilikan ditandatangani di kertas dengan meterai tempel, bukan e-meterai (ezMeterai).
-- Bawaan false = e-meterai seperti sebelumnya.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS meterai_kertas boolean NOT NULL DEFAULT false;
