-- CS may skip the water-scale test of an item (e.g. the device is broken): {"at": ISO time, "oleh": staff name,
-- "alasan": reason}. The item then counts as done on its XRF result; NULL = not skipped.
ALTER TABLE items ADD COLUMN IF NOT EXISTS awal_air_lewat jsonb;
ALTER TABLE items ADD COLUMN IF NOT EXISTS val_air_lewat jsonb;
