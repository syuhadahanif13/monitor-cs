-- Rekening perusahaan tempat pembeli logam mulia mentransfer, per grup finance cabang: tampil di nota pembelian LM
-- (dan di layar pembayaran). Keping LM Raja Emas selalu dibayar ke rekening LM REI (konstanta REKENING_LM_REI di kode);
-- keping brand lain ke rekening grup cabangnya. Grup A (EMA): PT Emas Murni Asli; grup B–I: PT Raja Emas Indonesia.
ALTER TABLE finance_grup ADD COLUMN IF NOT EXISTS rekening jsonb;
UPDATE finance_grup SET rekening = '{"bank":"BCA","norek":"8693633999","atasNama":"PT Emas Murni Asli"}'
 WHERE rekening IS NULL AND nama ~ '^A\M';
UPDATE finance_grup SET rekening = '{"bank":"BCA","norek":"8693069988","atasNama":"PT Raja Emas Indonesia"}'
 WHERE rekening IS NULL AND nama ~ '^[B-I]\M';
