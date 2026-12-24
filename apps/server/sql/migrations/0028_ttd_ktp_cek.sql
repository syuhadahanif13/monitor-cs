-- CS confirms the customer's signature (tablet) matches the signature on the KTP before signing the nota.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS ttd_ktp_cek_at timestamptz;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS ttd_ktp_cek_nama text;
