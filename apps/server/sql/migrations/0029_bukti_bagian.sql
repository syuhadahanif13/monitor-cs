-- Beli, split bill (LM Non-REI): the buyer pays in two or more payments, each a transfer or cash with its own proof:
-- [{ cara: 'tunai' | 'transfer', jumlah, path }]. Empty = not a split bill.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS bukti_bagian jsonb NOT NULL DEFAULT '[]';
