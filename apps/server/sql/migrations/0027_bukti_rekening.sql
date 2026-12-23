-- Beli with bars of different brands in one nota: the buyer transfers to more than one company account (LM Raja Emas
-- → LM REI account, other brands → finance group account). One transfer proof per account:
-- [{ untuk: 'lm_rei' | 'lain', bank, norek, atasNama, jumlah, path }]. Empty = one proof only (paid_proof_path).
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS bukti_rekening jsonb NOT NULL DEFAULT '[]';
