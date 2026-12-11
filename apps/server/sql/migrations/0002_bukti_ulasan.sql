-- Photo proof of the customer's Google Maps review, taken by CS (google_review becomes 'sudah' with it).
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS google_review_bukti_path text;
