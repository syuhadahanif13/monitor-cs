-- Settings a superadmin changes in the app (Pengaturan), shared by every server process.
-- emeterai_aktif: true | false. Without a row the server falls back to EZMETERAI_AKTIF.
CREATE TABLE IF NOT EXISTS pengaturan (
  kunci text PRIMARY KEY,
  nilai jsonb NOT NULL,
  diubah_at timestamptz NOT NULL DEFAULT now(),
  diubah_oleh text
);
