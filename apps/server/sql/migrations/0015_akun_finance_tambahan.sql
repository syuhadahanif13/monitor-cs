-- Akun finance untuk karyawan finance yang di data API Karyawan tidak tercatat sebagai finance (admin pusat,
-- 2026-12-17). Di kantor pusat (PST), username = NIP huruf kecil, tanpa PIN sampai admin pusat membuatkannya
-- (Admin pusat → Akun). Sinkron karyawan selalu memperlakukan NIP ini sebagai finance (FINANCE_NIP di karyawancs.ts)
-- dan tidak menonaktifkannya walau tidak ada di data. Akun yang sudah ada dengan NIP itu dijadikan finance di PST.
WITH v(nip, nama) AS (VALUES
  ('EMA.1124010', 'ADE DWI APRIANTI'),
  ('EMA.0925018', 'INDAH NUR RAHMAWATI'),
  ('EMA.0924001', 'MEFIA RAHMANI'),
  ('EMA.1225017', 'LENI MARCANDA')
), pst AS (SELECT id FROM branches WHERE kode = 'PST')
UPDATE staff s SET role = 'finance', branch_id = pst.id, active = true
  FROM v, pst
 WHERE upper(replace(s.nip, ' ', '')) = v.nip AND s.role IN ('cs', 'headstore', 'checker', 'finance');

WITH v(nip, nama) AS (VALUES
  ('EMA.1124010', 'ADE DWI APRIANTI'),
  ('EMA.0925018', 'INDAH NUR RAHMAWATI'),
  ('EMA.0924001', 'MEFIA RAHMANI'),
  ('EMA.1225017', 'LENI MARCANDA')
)
INSERT INTO staff (branch_id, nama, username, pin_hash, role, nip, active)
SELECT b.id, v.nama, lower(v.nip), '', 'finance', v.nip, true
  FROM v JOIN branches b ON b.kode = 'PST'
 WHERE NOT EXISTS (SELECT 1 FROM staff s WHERE upper(replace(s.nip, ' ', '')) = v.nip)
   AND NOT EXISTS (SELECT 1 FROM staff s WHERE s.username = lower(v.nip));
