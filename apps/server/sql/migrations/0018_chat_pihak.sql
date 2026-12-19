-- Chat Finance v2: tiap ruang (per transaksi atau per cabang) dibagi dua percakapan, Finance ↔ CS dan Finance ↔ Head Store.
-- CS hanya melihat percakapan CS, Head Store hanya percakapan Head Store; Finance, admin pusat, dan admin cabang keduanya.
-- Pesan bisa membawa lampiran (foto/PDF) atau kartu transaksi.
ALTER TABLE chat_pesan ADD COLUMN IF NOT EXISTS pihak text;
ALTER TABLE chat_pesan ADD COLUMN IF NOT EXISTS lampiran_path text;
ALTER TABLE chat_pesan ADD COLUMN IF NOT EXISTS lampiran_nama text;
ALTER TABLE chat_pesan ADD COLUMN IF NOT EXISTS kartu_tx uuid REFERENCES transactions(id) ON DELETE SET NULL;

-- Ruang lama (bersama): yang hanya dijawab Head Store menjadi percakapan Head Store, selebihnya percakapan CS.
UPDATE chat_pesan p
   SET pihak = CASE
     WHEN EXISTS (SELECT 1 FROM chat_pesan h WHERE h.branch_id = p.branch_id AND h.tx_id IS NOT DISTINCT FROM p.tx_id AND h.role = 'headstore')
      AND NOT EXISTS (SELECT 1 FROM chat_pesan c WHERE c.branch_id = p.branch_id AND c.tx_id IS NOT DISTINCT FROM p.tx_id AND c.role = 'cs')
     THEN 'hs' ELSE 'cs' END
 WHERE pihak IS NULL;
ALTER TABLE chat_pesan ALTER COLUMN pihak SET DEFAULT 'cs';
ALTER TABLE chat_pesan ALTER COLUMN pihak SET NOT NULL;
ALTER TABLE chat_pesan DROP CONSTRAINT IF EXISTS chat_pesan_pihak_cek;
ALTER TABLE chat_pesan ADD CONSTRAINT chat_pesan_pihak_cek CHECK (pihak IN ('cs', 'hs'));

DROP INDEX IF EXISTS chat_pesan_ruang_idx;
CREATE INDEX IF NOT EXISTS chat_pesan_ruang_pihak_idx ON chat_pesan (branch_id, tx_id, pihak, created_at);

-- Penanda baca ikut pihak: 'tx:<id>:cs', 'cabang:<id>:hs', …
INSERT INTO chat_baca (staff_id, ruang, dibaca_at)
SELECT staff_id, ruang || ':' || p, dibaca_at FROM chat_baca, (VALUES ('cs'), ('hs')) v(p) WHERE ruang !~ ':(cs|hs)$'
ON CONFLICT (staff_id, ruang) DO NOTHING;
DELETE FROM chat_baca WHERE ruang !~ ':(cs|hs)$';
