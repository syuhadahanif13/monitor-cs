-- Idempotent schema; applied on server start.

CREATE TABLE IF NOT EXISTS branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kode text UNIQUE NOT NULL,
  nama text NOT NULL,
  alamat text NOT NULL DEFAULT '',
  harga_murni bigint NOT NULL DEFAULT 0,          -- Rp per gram Au 100%
  harga_updated_at timestamptz
);

CREATE TABLE IF NOT EXISTS counters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branches(id),
  nama text NOT NULL,
  display_token text UNIQUE NOT NULL,
  agent_token text UNIQUE NOT NULL,
  active_tx_id uuid
);

CREATE TABLE IF NOT EXISTS staff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branches(id),
  nama text NOT NULL,
  username text UNIQUE NOT NULL,
  pin_hash text NOT NULL,
  role text NOT NULL DEFAULT 'cs'                  -- cs | admin
);

-- Tablet pelanggan terikat ke akun CS: satu tablet per akun, satu tablet per counter.
-- CS memasang tablet dengan login lalu memilih cabang + counter; konsol CS itu ikut counter tablet.
CREATE TABLE IF NOT EXISTS tablets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token text UNIQUE NOT NULL,                      -- dipakai tablet di /tablet/<token>
  staff_id uuid NOT NULL UNIQUE REFERENCES staff(id) ON DELETE CASCADE,
  counter_id uuid NOT NULL UNIQUE REFERENCES counters(id) ON DELETE CASCADE,
  paired_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS doc_sequences (
  year int PRIMARY KEY,
  last int NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  no text UNIQUE NOT NULL,
  branch_id uuid NOT NULL REFERENCES branches(id),
  counter_id uuid NOT NULL REFERENCES counters(id),
  staff_id uuid NOT NULL REFERENCES staff(id),
  step text NOT NULL DEFAULT 'welcome',
  status text NOT NULL DEFAULT 'aktif',
  customer jsonb NOT NULL,
  survey jsonb,
  harga_murni bigint NOT NULL,
  approved_at timestamptz,
  bank jsonb,
  signature_path text,
  total bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  paid_at timestamptz
);

CREATE TABLE IF NOT EXISTS items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tx_id uuid NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  no int NOT NULL,
  jenis text NOT NULL DEFAULT 'Perhiasan',
  nama text NOT NULL DEFAULT 'Perhiasan',
  kondisi text NOT NULL DEFAULT 'Baik',
  report_code text UNIQUE NOT NULL,
  -- per phase: awal / validasi
  awal_berat numeric(10,2),
  awal_berat_src text,
  awal_berat_foto text,
  awal_non_emas numeric(10,2) NOT NULL DEFAULT 0,
  awal_foto text,
  val_berat numeric(10,2),
  val_berat_src text,
  val_berat_foto text,
  val_non_emas numeric(10,2) NOT NULL DEFAULT 0,
  val_foto text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS xrf_measurements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  counter_id uuid NOT NULL REFERENCES counters(id),
  item_id uuid REFERENCES items(id) ON DELETE SET NULL,
  phase text,
  au numeric(7,3) NOT NULL,
  elements jsonb NOT NULL,
  method text,
  sample_name text,
  measured_at timestamptz NOT NULL,
  pdf_path text,                                   -- original PEDX PDF
  source_file text,
  row_hash text NOT NULL,
  excluded boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (counter_id, row_hash)
);
CREATE INDEX IF NOT EXISTS xrf_item_idx ON xrf_measurements(item_id, phase);

-- Every change that affects money/weight/kadar is recorded here.
CREATE TABLE IF NOT EXISTS audit_log (
  id bigserial PRIMARY KEY,
  tx_id uuid,
  actor text NOT NULL,
  action text NOT NULL,
  data jsonb,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_tx_idx ON audit_log(tx_id);

-- v2: KTP, rating, bukti transfer, tanda terima akhir, WhatsApp
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS ktp_path text;              -- private, staff only
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS rating int;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS rating_comment text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS rated_at timestamptz;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS paid_proof_path text;       -- bukti transfer
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS receipt_signature_path text; -- TTD tanda terima (tahap akhir)
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS received_at timestamptz;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS wa_sent_at timestamptz;

-- v3: verifikasi identitas ke data kependudukan (api.co.id)
CREATE TABLE IF NOT EXISTS idv_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nik text NOT NULL,
  name text NOT NULL,
  dob text NOT NULL,                 -- DD-MM-YYYY
  result text NOT NULL,              -- verified | rejected
  reference_number text,
  message text,
  reject_code text,
  reject_reason text,
  raw jsonb,
  staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idv_lookup_idx ON idv_checks(nik, dob, created_at DESC);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS idv jsonb;   -- hasil verifikasi atau override

-- v4: data pelanggan; identitas yang sudah terverifikasi tidak diverifikasi ulang
CREATE TABLE IF NOT EXISTS customers (
  nik text PRIMARY KEY,
  nama text NOT NULL,
  tgl_lahir text,                    -- DD-MM-YYYY
  hp text,
  verified_at timestamptz,           -- null = belum terverifikasi
  idv_reference text,
  idv_check_id uuid,
  tx_count int NOT NULL DEFAULT 0,
  last_tx_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Pindahkan hasil verifikasi yang sudah ada (paling baru per NIK).
INSERT INTO customers (nik, nama, tgl_lahir, verified_at, idv_reference, idv_check_id)
SELECT DISTINCT ON (nik) nik, name, dob, created_at, reference_number, id
  FROM idv_checks WHERE result = 'verified' AND reference_number NOT LIKE 'IDV-UJI-%'
 ORDER BY nik, created_at DESC
ON CONFLICT (nik) DO NOTHING;

-- v5: feed hasil ukur langsung dari alat XRF TrueX (LANScientific) handheld.
-- Aliran mentah per pembacaan, belum tertaut ke transaksi/item. CS menautkan
-- (menempelkan) pembacaan ke sebuah item pada tahap lanjutan. Idempoten:
-- satu baris per (serial_number, reading_no) dari alat.
CREATE TABLE IF NOT EXISTS xrf_device_readings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  serial_number text NOT NULL,            -- SN alat (TrueX: "1537369")
  reading_no int NOT NULL,                -- nomor pembacaan di alat (cocok dgn foto pic/#N.png)
  name text,                              -- label alat (mis. "#1")
  mode text,                              -- mode uji (mis. 贵金属 = logam mulia)
  method text,                            -- metode (mis. "Factory_Default")
  best_match text,                        -- grade terbaik (mis. "23.61K")
  au numeric(7,3),                        -- kadar Au (%), null bila Au tak terdeteksi
  elements jsonb NOT NULL,                -- {Au:98.42, Ag:0.96, ...} simbol->nilai (%)
  unit text,                              -- satuan nilai (biasanya "%")
  measured_at timestamptz NOT NULL,       -- dari timestamp epoch-ms alat
  device_time text,                       -- string waktu lokal alat (mis. "2026-11-24 18:02:22")
  photo_path text,                        -- foto pembacaan bila sudah ditarik (pic/#N.png)
  item_id uuid REFERENCES items(id) ON DELETE SET NULL,  -- terisi saat CS menautkan ke item
  phase text,                             -- awal | validasi, terisi saat ditautkan
  attached_at timestamptz,                -- kapan ditautkan ke item
  raw jsonb NOT NULL,                     -- record JSON utuh dari ekstraksi (± dan LOD per unsur)
  source_file text,                       -- nama file sumber ekstraksi
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (serial_number, reading_no)
);
CREATE INDEX IF NOT EXISTS xrf_device_measured_idx ON xrf_device_readings(serial_number, measured_at DESC);
CREATE INDEX IF NOT EXISTS xrf_device_item_idx ON xrf_device_readings(item_id, phase);
-- Counter tempat alat dipakai (diisi ingestor di laptop counter bila diketahui; boleh null untuk
-- ingest ad-hoc). measurement_id = titik xrf_measurements yang dibuat saat pembacaan ditautkan.
ALTER TABLE xrf_device_readings ADD COLUMN IF NOT EXISTS counter_id uuid REFERENCES counters(id);
ALTER TABLE xrf_device_readings ADD COLUMN IF NOT EXISTS measurement_id uuid REFERENCES xrf_measurements(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS xrf_device_unassigned_idx ON xrf_device_readings(counter_id, item_id, measured_at DESC);

-- v6: API untuk CRM (tim lain menarik data pelanggan & kunjungan).
-- Kunci API: hanya hash SHA-256 yang disimpan; kunci utuh ditampilkan sekali saat dibuat.
CREATE TABLE IF NOT EXISTS api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  prefix text NOT NULL,                       -- 12 karakter awal, untuk dikenali di daftar
  key_hash text UNIQUE NOT NULL,
  branch_id uuid REFERENCES branches(id),     -- null = semua cabang
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  request_count bigint NOT NULL DEFAULT 0,
  revoked_at timestamptz
);
-- Jejak akses data pribadi (UU PDP): siapa menarik apa, kapan.
CREATE TABLE IF NOT EXISTS api_access_log (
  id bigserial PRIMARY KEY,
  key_id uuid NOT NULL,
  method text NOT NULL,
  path text NOT NULL,
  status int NOT NULL,
  rows int,
  ip text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_access_log_key_idx ON api_access_log(key_id, at DESC);

-- updated_at untuk sinkronisasi bertahap (updated_since). Diisi sekali dari waktu kejadian terakhir.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'transactions' AND column_name = 'updated_at') THEN
    ALTER TABLE transactions ADD COLUMN updated_at timestamptz;
    UPDATE transactions SET updated_at = GREATEST(created_at, approved_at, completed_at, paid_at, rated_at, received_at, wa_sent_at);
    ALTER TABLE transactions ALTER COLUMN updated_at SET DEFAULT now();
    ALTER TABLE transactions ALTER COLUMN updated_at SET NOT NULL;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS tx_updated_idx ON transactions(updated_at, id);
CREATE INDEX IF NOT EXISTS tx_customer_nik_idx ON transactions((customer->>'nik'));
CREATE INDEX IF NOT EXISTS customers_updated_idx ON customers(updated_at, nik);

-- Setiap perubahan transaksi (langsung, lewat item, atau lewat audit log) menggeser updated_at
-- transaksi DAN pelanggannya, sehingga CRM yang menarik "yang berubah sejak X" tidak ketinggalan.
CREATE OR REPLACE FUNCTION crm_touch_row() RETURNS trigger AS $$
BEGIN
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION crm_touch_customer() RETURNS trigger AS $$
BEGIN
  UPDATE customers SET updated_at = clock_timestamp() WHERE nik = NEW.customer->>'nik';
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION crm_touch_tx() RETURNS trigger AS $$
DECLARE tid uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN tid := OLD.tx_id; ELSE tid := NEW.tx_id; END IF;
  IF tid IS NOT NULL THEN UPDATE transactions SET updated_at = clock_timestamp() WHERE id = tid; END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS crm_tx_touch ON transactions;
CREATE TRIGGER crm_tx_touch BEFORE UPDATE ON transactions FOR EACH ROW EXECUTE FUNCTION crm_touch_row();
DROP TRIGGER IF EXISTS crm_customer_touch ON customers;
CREATE TRIGGER crm_customer_touch BEFORE UPDATE ON customers FOR EACH ROW EXECUTE FUNCTION crm_touch_row();
DROP TRIGGER IF EXISTS crm_tx_customer ON transactions;
CREATE TRIGGER crm_tx_customer AFTER INSERT OR UPDATE ON transactions FOR EACH ROW EXECUTE FUNCTION crm_touch_customer();
DROP TRIGGER IF EXISTS crm_items_tx ON items;
CREATE TRIGGER crm_items_tx AFTER INSERT OR UPDATE OR DELETE ON items FOR EACH ROW EXECUTE FUNCTION crm_touch_tx();
DROP TRIGGER IF EXISTS crm_audit_tx ON audit_log;
CREATE TRIGGER crm_audit_tx AFTER INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION crm_touch_tx();

-- v7: jenis transaksi (label), status ulasan Google, dokumen bertanda tangan elektronik.
-- jenis dari sisi pelanggan: jual = pelanggan menjual emas ke toko (alur sistem ini), beli, tukar (dicatat sebagai label).
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS jenis text NOT NULL DEFAULT 'jual';
-- Ulasan Google Maps: belum | diminta | sudah (dikonfirmasi petugas).
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS google_review text NOT NULL DEFAULT 'belum';
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS google_review_requested_at timestamptz;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS google_reviewed_at timestamptz;
ALTER TABLE branches ADD COLUMN IF NOT EXISTS google_review_url text;

-- Surat keterangan kepemilikan & surat persetujuan transaksi, ditandatangani pelanggan di tablet counter.
-- content = salinan beku isi dokumen persis seperti yang ditandatangani; content_hash = SHA-256 atas
-- isi + gambar tanda tangan, untuk membuktikan dokumen tidak diubah setelah ditandatangani.
CREATE TABLE IF NOT EXISTS documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tx_id uuid NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  kind text NOT NULL,                       -- kepemilikan | persetujuan
  no text UNIQUE NOT NULL,                  -- SKK/2026/00012, SPT/2026/00012
  content jsonb NOT NULL,
  signature_path text NOT NULL,
  content_hash text NOT NULL,
  signed_at timestamptz NOT NULL DEFAULT now(),
  signer_ip text,
  signer_agent text,
  UNIQUE (tx_id, kind)
);
DROP TRIGGER IF EXISTS crm_documents_tx ON documents;
CREATE TRIGGER crm_documents_tx AFTER INSERT OR UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION crm_touch_tx();

-- v8: timbangan emas analitik (resolusi 0,001 g) → berat disimpan 3 desimal.
DO $$
BEGIN
  IF (SELECT numeric_scale FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'awal_berat') = 2 THEN
    ALTER TABLE items
      ALTER COLUMN awal_berat TYPE numeric(10,3),
      ALTER COLUMN awal_non_emas TYPE numeric(10,3),
      ALTER COLUMN val_berat TYPE numeric(10,3),
      ALTER COLUMN val_non_emas TYPE numeric(10,3);
  END IF;
END $$;
-- Area layar LCD di frame kamera timbangan (pecahan 0..1: {x,y,w,h}); dipotong & diperbesar sebelum dibaca.
ALTER TABLE counters ADD COLUMN IF NOT EXISTS scale_roi jsonb;

-- v9: harga resmi dari api-harga.rajaemasindonesia.co.id (Harga per Karat + Harga Kami Beli).
-- Salinan terakhir yang berhasil diambil (dipakai bila API sementara tidak terjangkau).
CREATE TABLE IF NOT EXISTS harga_api (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  data jsonb NOT NULL,
  fetched_at timestamptz NOT NULL
);
-- Wilayah harga tiap cabang; ID wilayah berlaku per tabel (pembagiannya berbeda di kedua tabel).
ALTER TABLE branches ADD COLUMN IF NOT EXISTS harga_wilayah_karat text NOT NULL DEFAULT 'jawa';
ALTER TABLE branches ADD COLUMN IF NOT EXISTS harga_wilayah_beli text NOT NULL DEFAULT 'jawa';
-- Daftar harga yang dibekukan saat transaksi dimulai (null = transaksi lama: kadar × harga murni).
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS harga_tabel jsonb;
-- Logam mulia: produk di tabel Harga Kami Beli (mis. LM ANTAM BARU).
ALTER TABLE items ADD COLUMN IF NOT EXISTS produk_lm text;

-- v10: data CS dari RajaEmas CRM (API v1: /outlets, /customer-services).
-- Cabang ditautkan ke satu outlet CRM; CS outlet itu disinkronkan ke tabel staff.
ALTER TABLE branches ADD COLUMN IF NOT EXISTS crm_outlet_id int UNIQUE;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS crm_cs_id int UNIQUE;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;  -- false = tidak ada lagi di CRM / pindah outlet
ALTER TABLE staff ADD COLUMN IF NOT EXISTS crm_synced_at timestamptz;
CREATE INDEX IF NOT EXISTS staff_email_idx ON staff (lower(email));
-- Salinan daftar outlet CRM (untuk pilihan tautan cabang) + status sinkron terakhir.
CREATE TABLE IF NOT EXISTS crm_outlets (
  id int PRIMARY KEY,
  name text NOT NULL,
  city text,
  province text,
  synced_at timestamptz NOT NULL DEFAULT now()
);

-- v11: cabang dari RajaEmas CRM — setiap outlet CRM = satu cabang (ditautkan otomatis ke cabang
-- yang sudah ada bila namanya cocok, selain itu dibuat baru). Nama, alamat, telepon, kota mengikuti CRM.
ALTER TABLE branches ADD COLUMN IF NOT EXISTS telepon text;
ALTER TABLE branches ADD COLUMN IF NOT EXISTS kota text;
ALTER TABLE branches ADD COLUMN IF NOT EXISTS crm_synced_at timestamptz;

-- v12: pelanggan membeli LM Raja Emas (jenis 'beli'). Harga jual dari Google Sheet (SKU LMB-01 … LMB-1000),
-- dibekukan saat transaksi dimulai. Satu baris per keping; nomor seri wajib dan unik di semua penjualan
-- yang tidak dibatalkan (aktif = false saat transaksi batal, nomor seri bisa dipakai lagi).
CREATE TABLE IF NOT EXISTS harga_jual_api (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  data jsonb NOT NULL,
  fetched_at timestamptz NOT NULL
);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS harga_jual jsonb;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS pembayaran jsonb;   -- {metode: tunai|transfer, diterima?}
CREATE TABLE IF NOT EXISTS beli_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tx_id uuid NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  no int NOT NULL,
  sku text NOT NULL,
  nama text NOT NULL,
  berat numeric(10,3) NOT NULL,
  harga bigint NOT NULL,
  serial text,
  aktif boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS beli_items_tx_idx ON beli_items (tx_id);
-- (indeks unik nomor seri: lihat v27)
DROP TRIGGER IF EXISTS crm_beli_items_tx ON beli_items;
CREATE TRIGGER crm_beli_items_tx AFTER INSERT OR UPDATE OR DELETE ON beli_items FOR EACH ROW EXECUTE FUNCTION crm_touch_tx();

-- v13: akun demo — boleh tanpa foto KTP / verifikasi Dukcapil, dan bisa mengisi berat + XRF otomatis
-- (tanpa emas sungguhan) untuk peragaan. Transaksinya ditandai demo.
ALTER TABLE staff ADD COLUMN IF NOT EXISTS demo boolean NOT NULL DEFAULT false;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS demo boolean NOT NULL DEFAULT false;

-- v14: role finance (finance pusat, semua cabang) & checker (pemeriksa emas cabang, cetak label termal).
ALTER TABLE items ADD COLUMN IF NOT EXISTS label_printed_at timestamptz;

-- v15: timbangan air (Alfa Mirage / Matsuhaku TWS-153, RS232 atau input manual) per item per fase,
-- dan acuan kadar untuk harga per transaksi: xrf (default) atau air.
ALTER TABLE items ADD COLUMN IF NOT EXISTS awal_air jsonb;
ALTER TABLE items ADD COLUMN IF NOT EXISTS val_air jsonb;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS acuan_kadar text NOT NULL DEFAULT 'xrf';

-- v16: pengujian bisa diulang — awal_air / val_air berisi daftar hasil timbangan air (array), dan CS memilih
-- satu pengukuran sebagai acuan kadar harga per item per fase: {sumber: xrf|air, id} (null = rata-rata XRF).
-- transactions.acuan_kadar (v15) tidak dipakai lagi.
ALTER TABLE items ADD COLUMN IF NOT EXISTS awal_acuan jsonb;
ALTER TABLE items ADD COLUMN IF NOT EXISTS val_acuan jsonb;

-- v17: siapa yang mencatat pembayaran (finance pusat yang mentransfer, atau CS untuk tunai / pembelian LM).
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS paid_by uuid REFERENCES staff(id);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS paid_by_nama text;
CREATE INDEX IF NOT EXISTS transactions_paid_by_idx ON transactions (paid_by) WHERE paid_by IS NOT NULL;

-- v18: sub item — rincian bagian sebuah item (mis. 1.a Pengait cincin) dengan berat sendiri yang sudah
-- termasuk dalam berat item induk; tanpa uji & harga sendiri. [{id, nama, berat}]
ALTER TABLE items ADD COLUMN IF NOT EXISTS parts jsonb NOT NULL DEFAULT '[]';

-- v19: pasang tablet pelanggan dengan pindai QR dari aplikasi CS. Kode sekali pakai, berlaku 3 menit,
-- terikat ke akun CS yang login dan counter yang dipilih di konsol.
CREATE TABLE IF NOT EXISTS tablet_pair_codes (
  code text PRIMARY KEY,
  staff_id uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  counter_id uuid NOT NULL REFERENCES counters(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

-- v20: edge dengan model login. Edge masuk sekali dengan akun petugas (username + PIN) dan mendapat
-- token sendiri (awalan edl_). Setiap tersambung, server mengarahkan edge ke counter tablet pelanggan
-- milik akun yang sama; saat tablet akun itu pindah counter, edge ikut pindah.
CREATE TABLE IF NOT EXISTS edge_logins (
  token text PRIMARY KEY,
  staff_id uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  host text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz
);
CREATE INDEX IF NOT EXISTS edge_logins_staff_idx ON edge_logins (staff_id);

-- v21: identity documents besides KTP (SIM / passport, no Dukcapil). For those customers.nik holds
-- the key SIM-<number> / PASPOR-<number>; id_jenis says which document it is.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS id_jenis text NOT NULL DEFAULT 'ktp';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS kewarganegaraan text;

-- v22: kode barang — kode unik per item emas yang dibeli cabang, untuk checker (label & stok), mis.
-- PST-261201-0007 = cabang PST, transaksi 1 Des 2026, urutan ke-7 hari itu. Dibuat saat item pertama kali
-- tampil di halaman Checker; nomor urut per cabang per hari transaksi (kode_barang_seq).
ALTER TABLE items ADD COLUMN IF NOT EXISTS kode_barang text;
CREATE UNIQUE INDEX IF NOT EXISTS items_kode_barang_uq ON items (kode_barang) WHERE kode_barang IS NOT NULL;
CREATE TABLE IF NOT EXISTS kode_barang_seq (
  branch_id uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  hari text NOT NULL,                  -- YYMMDD, tanggal transaksi (WIB)
  n int NOT NULL DEFAULT 0,
  PRIMARY KEY (branch_id, hari)
);

-- v23: Head Store. Jual/tukar: setelah pelanggan menandatangani BAST, transaksi menunggu validasi Head Store
-- cabang (status menunggu_validasi); baru setelah divalidasi naik ke Finance. Pelanggan tidak lagi
-- menandatangani tanda terima dana: pembayaran dicatat → transaksi selesai (lunas) + notifikasi WhatsApp.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS hs_validated_at timestamptz;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS hs_validated_by uuid REFERENCES staff(id);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS hs_validated_nama text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS hs_catatan text;
-- Jual yang sudah dibayar tetapi masih menunggu tanda tangan tanda terima (alur lama): selesai.
UPDATE transactions SET status = 'lunas', step = 'selesai', completed_at = COALESCE(completed_at, paid_at, now())
 WHERE jenis <> 'beli' AND status = 'dibayar';
UPDATE transactions SET step = 'selesai' WHERE jenis <> 'beli' AND status = 'lunas' AND step = 'tanda_terima';

-- v24: alamat pelanggan (dari OCR KTP/SIM atau diketik CS), disimpan di transaksi (customer.alamat) dan
-- sebagai alamat terakhir pelanggan untuk kunjungan berikutnya.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS alamat text;

-- v25: timbangan air dibaca dari kamera ("air") di edge: area layar alat yang diatur di Console.
ALTER TABLE counters ADD COLUMN IF NOT EXISTS air_roi jsonb;

-- v26: e-meterai (ezMeterai) pada Surat Keterangan Kepemilikan. Satu baris per surat; antrean dikerjakan meterai.ts.
CREATE TABLE IF NOT EXISTS meterai (
  doc_id uuid PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  external_id text UNIQUE NOT NULL,          -- ID kita di ezMeterai; ID yang sama tidak pernah dibubuhkan (dan dibayar) dua kali
  status text NOT NULL DEFAULT 'antre',      -- antre | proses | selesai | gagal
  percobaan int NOT NULL DEFAULT 0,
  next_at timestamptz NOT NULL DEFAULT now(),
  file_key text,
  reference_id text,
  ditolak boolean NOT NULL DEFAULT false,    -- pembubuhan dinyatakan gagal oleh ezMeterai: ulangi dengan external_id baru
  error text,
  pdf_path text,                             -- PDF bermeterai (folder meterai/, tidak dibuka lewat /files)
  created_at timestamptz NOT NULL DEFAULT now(),
  proses_at timestamptz,
  selesai_at timestamptz
);
CREATE INDEX IF NOT EXISTS meterai_antrean ON meterai (next_at) WHERE status IN ('antre', 'proses');

-- v27: Beli Emas — selain LM Raja Emas, pelanggan bisa membeli brand lain. jenis = brand / jenis emas.
-- Produk di daftar harga (sheet) punya SKU; brand lain tanpa SKU: gramasi dan harga diketik CS.
-- Nomor seri unik per jenis (dua brand bisa memakai nomor yang sama).
ALTER TABLE beli_items ADD COLUMN IF NOT EXISTS jenis text NOT NULL DEFAULT 'LM Raja Emas';
ALTER TABLE beli_items ADD COLUMN IF NOT EXISTS tanpa_serial boolean NOT NULL DEFAULT false;
ALTER TABLE beli_items ALTER COLUMN sku DROP NOT NULL;
DROP INDEX IF EXISTS beli_items_serial_uq;
CREATE UNIQUE INDEX IF NOT EXISTS beli_items_jenis_serial_uq ON beli_items (lower(jenis), serial) WHERE aktif AND serial IS NOT NULL;

-- v28: alasan tidak jadi (jual, beli, cek). Kode dari ALASAN_BATAL di packages/shared; batal_alasan = teksnya saat itu.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS batal_kode text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS batal_alasan text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS batal_catatan text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS batal_oleh text;   -- pelanggan | petugas | head_store
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS batal_nama text;   -- petugas / Head Store yang mencatat
CREATE INDEX IF NOT EXISTS transactions_batal_idx ON transactions (batal_kode) WHERE status = 'batal';
-- Transaksi batal dari sebelum v28: ambil dari audit log (sekali; setelah itu batal_oleh terisi).
UPDATE transactions t SET
    batal_oleh = CASE a.action WHEN 'tx.decline' THEN 'pelanggan' WHEN 'hs.tolak' THEN 'head_store' ELSE 'petugas' END,
    batal_nama = CASE a.action WHEN 'tx.decline' THEN NULL ELSE regexp_replace(a.actor, ' \(Head Store\)$', '') END,
    batal_kode = CASE a.action WHEN 'hs.tolak' THEN 'ditolak_head_store' WHEN 'tx.cancel' THEN 'lainnya' END,
    batal_alasan = CASE a.action WHEN 'hs.tolak' THEN 'Ditolak Head Store' WHEN 'tx.cancel' THEN 'Lainnya' END,
    batal_catatan = a.data->>'alasan'
  FROM (SELECT DISTINCT ON (tx_id) tx_id, action, actor, data FROM audit_log
         WHERE action IN ('tx.decline', 'tx.cancel', 'hs.tolak') ORDER BY tx_id, at DESC, id DESC) a
 WHERE a.tx_id = t.id AND t.status = 'batal' AND t.batal_oleh IS NULL;

-- v29: status kirim WhatsApp dari Dial by ACS dicocokkan lewat refId di audit log.
CREATE INDEX IF NOT EXISTS audit_wa_ref_idx ON audit_log ((data->>'refId')) WHERE action = 'tx.whatsapp';

-- v30: foto layar timbangan air + angkanya, bahan latih pembaca layar di edge (airlatih.ts).
-- status: belum = baru bacaan AI · cs = sama dengan angka yang dicatat CS · benar = dicek admin pusat · buang
CREATE TABLE IF NOT EXISTS air_latih (
  id bigserial PRIMARY KEY,
  counter_id uuid NOT NULL REFERENCES counters(id) ON DELETE CASCADE,
  foto text NOT NULL,
  roi jsonb,                                 -- area layar saat foto diambil
  ai jsonb NOT NULL,                         -- bacaan AI, tidak diubah
  label jsonb NOT NULL,                      -- {layar, besar, persen, stabil}
  status text NOT NULL DEFAULT 'belum',
  dicek_oleh text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS air_latih_status_idx ON air_latih (status, id DESC);
CREATE INDEX IF NOT EXISTS air_latih_counter_idx ON air_latih (counter_id, created_at);

-- v31: status layanan untuk mesin antrian (antrian.ts, docs/ANTRIAN-API.md). Tanpa data pelanggan; dihapus setelah 30 hari.
CREATE TABLE IF NOT EXISTS antrian_event (
  id bigserial PRIMARY KEY,
  branch_id uuid NOT NULL,
  counter_id uuid NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL,                      -- antre | terkirim | gagal | dilewati (ada yang lebih baru) | tarik (tanpa webhook) | uji
  percobaan int NOT NULL DEFAULT 0,
  next_at timestamptz NOT NULL DEFAULT now(),
  error text,
  terkirim_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS antrian_event_kirim_idx ON antrian_event (next_at) WHERE status = 'antre';
CREATE INDEX IF NOT EXISTS antrian_event_counter_idx ON antrian_event (counter_id, id);
CREATE INDEX IF NOT EXISTS antrian_event_branch_idx ON antrian_event (branch_id, id);

-- v32: data cabang dari API-REI (reisource.ts). Nama, alamat, telepon, jam buka, dan peta mengikuti REI untuk cabang
-- yang tertaut (rei_branch_id); CRM tetap menentukan cabang mana yang ada, ID CRM, kota, dan CS-nya.
-- rei_manual = tautan dipilih admin pusat (termasuk "tidak ada di REI"): sinkron otomatis tidak mengubahnya.
CREATE TABLE IF NOT EXISTS rei_branches (
  id int PRIMARY KEY,
  branch_number int,
  title text NOT NULL,
  address text,
  phone text,
  synced_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE branches ADD COLUMN IF NOT EXISTS rei_branch_id int UNIQUE;
ALTER TABLE branches ADD COLUMN IF NOT EXISTS rei_manual boolean NOT NULL DEFAULT false;
ALTER TABLE branches ADD COLUMN IF NOT EXISTS rei_synced_at timestamptz;
ALTER TABLE branches ADD COLUMN IF NOT EXISTS jam_buka text;
ALTER TABLE branches ADD COLUMN IF NOT EXISTS catatan_buka text;
ALTER TABLE branches ADD COLUMN IF NOT EXISTS maps_url text;

-- v33: panggilan dari mesin antrian ("A012 ke Counter 2"), tampil di konsol CS counter itu (antrian.ts).
-- Masuk lewat POST /api/antrian/v1/calls atau diketik CS di konsol. Hanya nomor tiket, tanpa data pelanggan.
CREATE TABLE IF NOT EXISTS antrian_panggilan (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL,
  counter_id uuid NOT NULL,
  ticket text NOT NULL,
  service text,
  source text NOT NULL,                      -- api | manual (diketik CS)
  status text NOT NULL DEFAULT 'dipanggil',  -- dipanggil | dilayani (transaksi dimulai) | diganti (panggilan lain) | batal
  tx_id uuid,
  panggil_ke int NOT NULL DEFAULT 1,         -- dipanggil ulang
  called_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS antrian_panggilan_counter_idx ON antrian_panggilan (counter_id, called_at DESC);
CREATE INDEX IF NOT EXISTS antrian_panggilan_tx_idx ON antrian_panggilan (tx_id) WHERE tx_id IS NOT NULL;
UPDATE antrian_panggilan SET source = 'manual' WHERE source = 'scan'; -- v33 awal menamainya scan

-- v34: agama & kota dari KTP (usia dihitung dari tgl_lahir), dan foto profil petugas (tampil di tablet pelanggan).
ALTER TABLE customers ADD COLUMN IF NOT EXISTS agama text;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS kota text;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS foto_path text;
-- Tanda tangan di nota pembelian (jual): pelanggan → CS → Head Store. CS menandatangani setelah pelanggan,
-- Head Store menandatangani saat memvalidasi (validasi butuh tanda tangan CS lebih dulu).
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS cs_ttd_path text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS cs_ttd_at timestamptz;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS cs_ttd_nama text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS hs_ttd_path text;

-- v35: invalidasi transaksi yang sudah dibayar (salah input, emas bermasalah, dll.). Status pembayaran tidak
-- diubah (uangnya memang sudah keluar); nota, surat, dan API menandainya TIDAK BERLAKU dengan alasan dan pelakunya.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS invalid_at timestamptz;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS invalid_alasan text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS invalid_nama text;

-- v36: grup Finance, ditentukan bebas oleh admin pusat. Akun finance dengan grup hanya melihat dan membayar
-- transaksi cabang-cabang grupnya; akun finance tanpa grup = finance pusat (semua cabang). Satu cabang ikut
-- paling banyak satu grup, supaya satu transaksi tidak muncul di dua tim finance.
CREATE TABLE IF NOT EXISTS finance_grup (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nama text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS finance_grup_cabang (
  branch_id uuid PRIMARY KEY REFERENCES branches(id) ON DELETE CASCADE,
  grup_id uuid NOT NULL REFERENCES finance_grup(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS finance_grup_cabang_grup_idx ON finance_grup_cabang (grup_id);
ALTER TABLE staff ADD COLUMN IF NOT EXISTS finance_grup_id uuid REFERENCES finance_grup(id) ON DELETE SET NULL;

-- v37: promo di tablet pelanggan setelah transaksi selesai, lalu halaman akhir dengan QR Google Maps cabang.
-- Diatur admin pusat; berlaku untuk semua cabang (cabang_ids kosong) atau cabang tertentu, dalam rentang tanggal.
CREATE TABLE IF NOT EXISTS promo (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  judul text NOT NULL,
  teks text,
  gambar_path text,
  tautan text,                    -- tampil sebagai QR di layar promo
  mulai date,
  selesai date,
  durasi int NOT NULL DEFAULT 8,  -- detik per promo
  aktif boolean NOT NULL DEFAULT true,
  cabang_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- v38: foto mentah — foto asli (resolusi penuh kamera hingga 4K, dikompres JPEG mutu 85) setiap kali CS memotret dengan kamera
-- perangkat (foto emas, foto identitas). Disimpan privat di folder mentah/, dibuka lewat GET /api/foto-mentah/:id.
-- Foto identitas diambil sebelum transaksi ada: tx_id diisi saat transaksi dibuat (dicocokkan lewat ktp_path).
CREATE TABLE IF NOT EXISTS foto_mentah (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL,
  counter_id uuid,
  tx_id uuid,
  item_id uuid,
  jenis text NOT NULL,          -- emas | identitas
  phase text,                   -- awal | validasi (foto emas)
  path text NOT NULL,
  ktp_path text,                -- foto identitas: salinan terkompresi yang dipakai transaksi
  bytes int NOT NULL,
  staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS foto_mentah_tx_idx ON foto_mentah (tx_id);
CREATE INDEX IF NOT EXISTS foto_mentah_ktp_idx ON foto_mentah (ktp_path) WHERE ktp_path IS NOT NULL;

-- v39: tanda tangan elektronik Pusat di nota pembelian ("Diketahui Pusat"), oleh admin pusat atau finance yang
-- memegang cabangnya, setelah Head Store memvalidasi. Tidak menahan pembayaran.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS pusat_ttd_path text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS pusat_ttd_nama text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS pusat_ttd_at timestamptz;

-- v40: posisi tiap barang emas (bukan hanya per transaksi) dan surat mutasi antarcabang.
-- items.posisi NULL = mengikuti transaksinya (diperiksa → stok saat dibayar, dikembalikan bila batal/cek);
-- diisi bila barang berpindah: dikirim (dalam mutasi) → stok di cabang tujuan, bermasalah, dilebur, dijual.
-- items.lokasi_branch_id NULL = cabang transaksinya. item_log mencatat setiap perpindahan.
ALTER TABLE items ADD COLUMN IF NOT EXISTS posisi text;
ALTER TABLE items ADD COLUMN IF NOT EXISTS lokasi_branch_id uuid;
CREATE TABLE IF NOT EXISTS item_log (
  id bigserial PRIMARY KEY,
  item_id uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  posisi text NOT NULL,
  branch_id uuid,
  mutasi_id uuid,
  catatan text,
  oleh text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS item_log_item_idx ON item_log (item_id, at);
CREATE TABLE IF NOT EXISTS mutasi (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  no text NOT NULL UNIQUE,
  dari_branch_id uuid NOT NULL REFERENCES branches(id),
  ke_branch_id uuid NOT NULL REFERENCES branches(id),
  status text NOT NULL DEFAULT 'dikirim',     -- dikirim | diterima | diterima_sebagian | batal
  catatan text,
  dibuat_id uuid,
  dibuat_nama text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  diterima_nama text,
  diterima_at timestamptz,
  catatan_terima text,
  batal_alasan text
);
CREATE INDEX IF NOT EXISTS mutasi_dari_idx ON mutasi (dari_branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS mutasi_ke_idx ON mutasi (ke_branch_id, created_at DESC);
CREATE TABLE IF NOT EXISTS mutasi_item (
  mutasi_id uuid NOT NULL REFERENCES mutasi(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  kode text NOT NULL,
  berat numeric(10,3),          -- berat bersih saat dikirim
  kadar numeric(6,2),
  diterima boolean,             -- NULL = belum diperiksa penerima
  berat_terima numeric(10,3),
  catatan text,
  PRIMARY KEY (mutasi_id, item_id)
);
CREATE TABLE IF NOT EXISTS mutasi_seq (branch_id uuid NOT NULL, hari text NOT NULL, n int NOT NULL, PRIMARY KEY (branch_id, hari));

-- v41: foto dokumentasi dari kamera depan tablet pelanggan, satu per tahap transaksi (tanpa pratinjau di layar pelanggan).
-- Disimpan privat di folder tablet/, hanya admin cabang dan admin pusat yang bisa membukanya (GET /api/foto-tablet/:id).
CREATE TABLE IF NOT EXISTS tablet_foto (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tx_id uuid NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL,
  counter_id uuid,
  tahap text NOT NULL,          -- langkah transaksi (welcome, cek, persetujuan, …) atau langkah:status
  path text NOT NULL,
  bytes int NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tx_id, tahap)
);

-- v42: checker emas keliling. Beberapa akun checker bekerja di semua cabang dan memilih cabang tempat bertugas
-- (POST /api/admin/branch). Akun checker lama satu per cabang (username checker.<kode>) dinonaktifkan sekali saja
-- saat pembaruan ini pertama berjalan; akun yang dibuat atau diaktifkan lagi sesudahnya tidak disentuh.
-- checker3–checker5 sempat dibuat sebagai CS; perannya diperbaiki menjadi checker pada saat yang sama.
CREATE TABLE IF NOT EXISTS migrasi_sekali (kode text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now());
DO $$
DECLARE n int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM migrasi_sekali WHERE kode = 'v42-checker-keliling') THEN
    UPDATE staff SET active = false WHERE role = 'checker' AND active AND username ~ '^checker\.[a-z0-9-]+$';
    GET DIAGNOSTICS n = ROW_COUNT;
    -- checker3–checker5 were created by mistake as CS (no role change in the app yet): they are roaming checkers too
    UPDATE staff SET role = 'checker' WHERE username IN ('checker3', 'checker4', 'checker5') AND role = 'cs' AND crm_cs_id IS NULL;
    INSERT INTO migrasi_sekali (kode) VALUES ('v42-checker-keliling');
    INSERT INTO audit_log (tx_id, actor, action, data)
      VALUES (NULL, 'sistem', 'staff.nonaktif', jsonb_build_object('alasan', 'checker keliling: akun checker per cabang', 'jumlah', n));
  END IF;
END $$;

-- v43: link ulasan Google tiap cabang dicari otomatis lewat Google Places (places.ts). Nama & alamat tempat yang
-- ditemukan disimpan supaya admin pusat bisa memeriksa kecocokannya.
ALTER TABLE branches ADD COLUMN IF NOT EXISTS google_place_id text;
ALTER TABLE branches ADD COLUMN IF NOT EXISTS google_place_nama text;
ALTER TABLE branches ADD COLUMN IF NOT EXISTS google_place_alamat text;

-- v44: QA antrian. Mesin antrian memberi tahu saat CS menekan "Mulai layanan" (mulai_at) dan jenis layanan tiket
-- (jual | beli | cek). Selama tiket yang dipanggil belum dimulai, formulir identitas di konsol CS terkunci; jenis
-- transaksi baru mengikuti jenis tiket.
ALTER TABLE antrian_panggilan ADD COLUMN IF NOT EXISTS mulai_at timestamptz;
ALTER TABLE antrian_panggilan ADD COLUMN IF NOT EXISTS jenis text;
CREATE INDEX IF NOT EXISTS antrian_panggilan_mulai_idx ON antrian_panggilan (branch_id, mulai_at) WHERE mulai_at IS NOT NULL;

-- v45: Gudang sebagai tujuan surat mutasi. Satu baris di branches bertanda gudang = true (bukan toko: tanpa counter,
-- tidak ikut sinkron CRM/REI, tablet, promo, akun Head Store, atau grup Finance). Checker keliling dan admin pusat
-- memilihnya sebagai tempat tugas untuk menerima barang; barang yang diterima menjadi stok di Gudang.
ALTER TABLE branches ADD COLUMN IF NOT EXISTS gudang boolean NOT NULL DEFAULT false;
INSERT INTO branches (kode, nama, alamat, gudang) VALUES ('GUDANG', 'RAJA EMAS - GUDANG', '', true)
  ON CONFLICT (kode) DO NOTHING;

-- v46: materi grafis di layar tunggu. promo.tempat = 'selesai' (setelah transaksi selesai, seperti v37) atau 'tunggu'
-- (satu layar penuh di tablet pelanggan selama transaksi menunggu validasi Head Store, bergantian).
ALTER TABLE promo ADD COLUMN IF NOT EXISTS tempat text NOT NULL DEFAULT 'selesai';

-- v47: Head Store dan Vice Head dari data karyawan REI (API karyawan, karyawansource.ts). Tiap orang mendapat akun
-- headstore pribadi (username = NIP, mis. ema.0223004; PIN dibuat admin pusat). staff.nip menautkan akun ke karyawan;
-- akun yang orangnya tidak lagi Head Store/Vice Head dinonaktifkan. Akun umum headstore.<kode> dinonaktifkan selama
-- cabangnya punya akun pribadi yang aktif (nonaktif_sinkron = true), dan aktif lagi bila tidak.
-- karyawan_cabang: nama cabang di data karyawan ("Bekasi (MBH)") → cabang di sini; manual = dipilih admin pusat,
-- tidak diubah sinkron (branch_id NULL + manual = bukan cabang toko).
ALTER TABLE staff ADD COLUMN IF NOT EXISTS nip text UNIQUE;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS jabatan text;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS nonaktif_sinkron boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS karyawan_cabang (
  nama text PRIMARY KEY,
  branch_id uuid REFERENCES branches(id) ON DELETE SET NULL,
  manual boolean NOT NULL DEFAULT false,
  seen_at timestamptz NOT NULL DEFAULT now()
);

-- v48: tautan cabang ↔ REI mengikuti judul, bukan hanya nomor ID. Pada Desember 2026 nomor ID di REI bergeser, sehingga
-- tautan lama menunjuk ke toko lain (kode GRESIK bernama "Sidoarjo"). rei_title = judul REI saat ditautkan; bila judul
-- pada ID itu berubah, sinkron memindahkan tautan ke ID yang kini memakai judul itu. Tautan lama tanpa rei_title diperiksa
-- sekali terhadap nama outlet CRM-nya. crm_outlets.phone/address = data asli CRM, pembanding saat menautkan.
ALTER TABLE branches ADD COLUMN IF NOT EXISTS rei_title text;
ALTER TABLE crm_outlets ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE crm_outlets ADD COLUMN IF NOT EXISTS address text;

-- v49: cabang mengikuti data karyawan REI, termasuk namanya: satu cabang per nama cabang di data karyawan (nama beda =
-- cabang beda). nama_karyawan = nama itu; selama terisi, sinkron CRM dan REI tidak mengubah branches.nama.
ALTER TABLE branches ADD COLUMN IF NOT EXISTS nama_karyawan text;
