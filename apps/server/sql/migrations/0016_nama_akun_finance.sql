-- Nama akun finance mengikuti daftar admin pusat (2026-12-17), bukan data HR: sinkron karyawan tidak lagi mengubah
-- akun finance (nama, peran, cabang) dan tidak menonaktifkannya; data HR hanya menambah akun finance baru.
WITH v(nip, nama) AS (VALUES
  ('EMA.0424002', 'YULITA DWI PURNAMAWATI'),
  ('EMA.0921002', 'ANIK WIJAYANTI'),
  ('EMA.0226054', 'AYU INTAN PARAMITHA PATMAWATI SUSANTO'),
  ('EMA.1124010', 'ADE DWI APRIANTI'),
  ('EMA.0526004', 'DIFA RENDRA MAYANG PUTRI'),
  ('EMA.0925018', 'INDAH NUR RAHMAWATI'),
  ('EMA.0924001', 'MEFIA RAHMANI'),
  ('EMA.0526017', 'PEBRINA BR KARO'),
  ('EMA.1023004', 'AAN AMANAH'),
  ('EMA.0326036', 'SOPYAH INDAH SARI GULTOM'),
  ('EMA.1225017', 'LENI MARCANDA'),
  ('EMA.1126033', 'AFIFAH RAHMAH')
)
UPDATE staff s SET nama = v.nama
  FROM v
 WHERE s.role = 'finance' AND upper(replace(COALESCE(s.nip, s.username), ' ', '')) = v.nip AND s.nama IS DISTINCT FROM v.nama;
