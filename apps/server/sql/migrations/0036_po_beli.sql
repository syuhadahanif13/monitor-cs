-- PO (pre-order) beli LM: the customer orders bars the store does not have yet, pays in full now (price locked at
-- order time) and picks them up later at the same store. A PO is a beli transaction with po = true:
--   aktif / menunggu_pembayaran (ordered, being paid) → dibayar + step 'selesai' (paid, waiting for the goods,
--   po_dipesan_at) → po_tiba_at (Head Store: goods arrived) → dibayar + step 'tanda_terima' (being picked up at a
--   counter, serial numbers entered then) → lunas (handover signed).
-- No cancellation once paid. Cash: Head Store validation is enough; any transfer part: Finance verifies too.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS po boolean NOT NULL DEFAULT false;
-- estimated arrival, filled by CS at order time (Head Store may change it)
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS po_estimasi date;
-- paid and official (Head Store validated a cash PO, or Finance verified the transfer)
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS po_dipesan_at timestamptz;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS po_tiba_at timestamptz;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS po_tiba_nama text;
-- pickup started at a counter (the transaction moves to that counter)
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS po_ambil_at timestamptz;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS po_ambil_nama text;
CREATE INDEX IF NOT EXISTS transactions_po_idx ON transactions (branch_id, created_at DESC) WHERE po;
