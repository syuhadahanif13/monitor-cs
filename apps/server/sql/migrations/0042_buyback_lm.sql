-- Jual split in two for the counter: true = Buyback LM (logam mulia only), false = Jual Perhiasan (no logam mulia).
-- null = other types, and jual transactions from before the split (shown as "Jual (buyback)").
-- jenis stays 'jual' for both: price, fees, finance and the CRM follow it.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS buyback_lm boolean;
