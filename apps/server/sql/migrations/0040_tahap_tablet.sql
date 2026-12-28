-- The check stage CS has open on the console, followed by the customer tablet: {"itemId", "phase": awal|validasi,
-- "tahap": merek|foto|berat|xrf|bongkar|xrf2|air|kode}. A finished stage stays on the tablet until CS opens the next one.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS tahap_tablet jsonb;
