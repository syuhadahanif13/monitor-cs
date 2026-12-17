-- Setiap cabang punya 5 counter secara default (admin pusat, 2026-12-17; sebelumnya 3). Cabang dengan kurang dari 5
-- counter dilengkapi: "Counter N" yang belum ada (N = 1–5, urut) ditambahkan sampai jumlahnya 5. Counter yang sudah
-- ada tidak diubah; cabang dengan 5 counter atau lebih tidak disentuh. Kantor pusat (PST) dan gudang tidak melayani
-- pelanggan di counter, jadi tidak dilengkapi.
INSERT INTO counters (branch_id, nama, display_token, agent_token)
SELECT x.branch_id, x.nama,
       replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
       replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
  FROM (
    SELECT b.id AS branch_id, 'Counter ' || k AS nama,
           row_number() OVER (PARTITION BY b.id ORDER BY k) AS urut,
           5 - (SELECT count(*) FROM counters c WHERE c.branch_id = b.id) AS kurang
      FROM branches b CROSS JOIN generate_series(1, 5) AS k
     WHERE b.kode <> 'PST' AND NOT b.gudang
       AND NOT EXISTS (SELECT 1 FROM counters c WHERE c.branch_id = b.id AND lower(trim(c.nama)) = lower('Counter ' || k))
  ) x
 WHERE x.urut <= x.kurang;
