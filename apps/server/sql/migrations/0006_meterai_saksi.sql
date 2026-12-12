-- The stamped letter carries the officer's signature (from the nota): stamping waits until the CS signed the nota.
-- saksi_di_pdf: this letter's PDF was made with that signature (older letters show it beside the PDF instead).
ALTER TABLE meterai ADD COLUMN IF NOT EXISTS saksi_di_pdf boolean NOT NULL DEFAULT false;
