-- Jual: letters the law needs before the customer signs, the customer's own materai, and the Head Store's
-- confirmation of the price of a damaged logam mulia. Additive only.

-- Private files of a transaction: parent's consent (seller under 21), power of attorney and the owner's KTP (gold that
-- is not the seller's own). A replaced file stays, with diganti_at set.
CREATE TABLE IF NOT EXISTS berkas_wajib (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tx_id      uuid NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  jenis      text NOT NULL CHECK (jenis IN ('izin_ortu', 'surat_kuasa', 'ktp_pemilik')),
  path       text NOT NULL,
  oleh       text,
  created_at timestamptz NOT NULL DEFAULT now(),
  diganti_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS berkas_wajib_aktif ON berkas_wajib (tx_id, jenis) WHERE diganti_at IS NULL;
-- Surat kuasa uploaded before this table (transactions.surat_kuasa_*, 0044): opened and checked from here from now on.
INSERT INTO berkas_wajib (tx_id, jenis, path, oleh, created_at)
  SELECT id, 'surat_kuasa', surat_kuasa_path, surat_kuasa_oleh, COALESCE(surat_kuasa_at, now()) FROM transactions WHERE surat_kuasa_path IS NOT NULL
  ON CONFLICT DO NOTHING;

-- What the customer chose on the tablet before signing: true = own gold, false = not theirs, null = not chosen yet.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS milik_pribadi boolean;
-- The customer brought their own materai: paper letter, no materai fee.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS meterai_sendiri boolean NOT NULL DEFAULT false;
-- Damaged LM of class K24*, K24 (99.5%) or K23: {status, sidik, diajukanAt, diajukanOleh, putusanAt, putusanOleh, alasan}.
ALTER TABLE items ADD COLUMN IF NOT EXISTS lm_konfirmasi jsonb;
