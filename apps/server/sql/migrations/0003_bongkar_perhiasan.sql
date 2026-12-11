-- Jewellery, first check: the customer's answer on the tablet to taking the piece apart after XRF 1
-- ({"status": "setuju" | "tolak", "at": ISO time}), and which XRF points were shot after it (XRF 2).
ALTER TABLE items ADD COLUMN IF NOT EXISTS awal_bongkar jsonb;
ALTER TABLE xrf_measurements ADD COLUMN IF NOT EXISTS setelah_bongkar boolean NOT NULL DEFAULT false;
