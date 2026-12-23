-- Customer verified Monitor-CS -> Rapig/antrian (keputusan Haruki 2026-12-23):
-- Monitor-CS sumber kebenaran verifikasi KTP/IDV. Customer verified diterbitkan
-- lewat outbox ini ke rapig-system POST /customer-verified; payload tanpa
-- NIK/KTP/HP plaintext (hanya phone_hash sha256 digit 62… + phone_mask).
-- public_id = ID customer Monitor-CS yang stabil untuk keluar (PK nik tetap
-- internal, tidak pernah dikirim).
ALTER TABLE customers ADD COLUMN IF NOT EXISTS public_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS customers_public_id_key ON customers (public_id);

-- Verifikasi KTP standalone untuk candidate antrian (tanpa transaksi palsu):
-- satu candidate hanya diverifikasi sekali; NIK hanya sha256 di sini.
CREATE TABLE IF NOT EXISTS candidate_ktp_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id text NOT NULL UNIQUE,
  monitor_customer_id uuid NOT NULL,
  nik_sha256 text NOT NULL,
  phone_hash text NOT NULL,
  branch_code text,
  branch_name text,
  verified_by text NOT NULL,
  verified_by_staff_id uuid,
  idv_reference text,
  idv_mock boolean NOT NULL DEFAULT false,
  ktp_path text,
  verified_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS candidate_ktp_customer_idx
  ON candidate_ktp_verifications (monitor_customer_id, verified_at DESC);

-- Outbox event customer.verified / customer.deleted. dedupe_key = sha256
-- payload kanonik: enqueue/backfill yang sama persis tidak menggandakan baris,
-- termasuk sesudah published (backfill startup idempoten).
CREATE TABLE IF NOT EXISTS customer_verified_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dedupe_key text NOT NULL UNIQUE,
  event_type text NOT NULL CHECK (event_type IN ('customer.verified', 'customer.deleted')),
  candidate_id text,
  monitor_customer_id uuid NOT NULL,
  payload jsonb NOT NULL,
  version bigint NOT NULL,
  attempts int NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  locked_by text,
  published_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_verified_outbox_pending_idx
  ON customer_verified_outbox (available_at, created_at)
  WHERE published_at IS NULL;
CREATE INDEX IF NOT EXISTS customer_verified_outbox_customer_idx
  ON customer_verified_outbox (monitor_customer_id, version DESC);
