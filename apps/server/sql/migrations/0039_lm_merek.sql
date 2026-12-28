-- Logam mulia in a Jual: brand (rei / antam / lain), condition (bagus / rusak) and the serial of an LM REI
-- (training cheatsheet REI: the brand and condition decide the check and the price).
ALTER TABLE items ADD COLUMN IF NOT EXISTS lm_merek text;
ALTER TABLE items ADD COLUMN IF NOT EXISTS lm_kondisi text;
ALTER TABLE items ADD COLUMN IF NOT EXISTS lm_serial text;
