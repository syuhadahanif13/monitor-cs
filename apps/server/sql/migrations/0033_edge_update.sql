-- Riwayat update jarak jauh (OTA) aplikasi edge Linux: perintah dari server dan laporan edge
-- (dikirim, ditunda, mulai, sukses, gagal, rollback). Dipakai panel /edge dan watcher DevOps.
CREATE TABLE IF NOT EXISTS edge_updates (
  id bigserial PRIMARY KEY,
  counter_id uuid REFERENCES counters(id) ON DELETE CASCADE,
  host text,
  dari text,
  ke text NOT NULL,
  status text NOT NULL,
  alasan text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS edge_updates_counter_at ON edge_updates (counter_id, at DESC);
