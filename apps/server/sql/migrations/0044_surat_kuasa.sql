-- Jual of gold that is not the customer's own: CS uploads the owner's power of attorney (surat kuasa) as evidence.
-- Private file (folder kuasa/), opened by staff through /api/tx/:id/surat-kuasa.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS surat_kuasa_path text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS surat_kuasa_at timestamptz;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS surat_kuasa_oleh text;
