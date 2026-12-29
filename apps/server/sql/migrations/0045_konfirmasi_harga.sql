-- The branch price changed while a jual was running: CS asks Finance whether the transaction keeps the price it started
-- with or follows the latest one. {status: menunggu | awal | baru, dimintaAt, batasAt, dimintaOleh, lama, baru,
-- diputusAt, diputusOleh, otomatis}. No answer within 30 minutes: the latest price (otomatis).
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS konfirmasi_harga jsonb;
CREATE INDEX IF NOT EXISTS transactions_konfirmasi_harga_menunggu ON transactions ((konfirmasi_harga->>'status')) WHERE konfirmasi_harga->>'status' = 'menunggu';
