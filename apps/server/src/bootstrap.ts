// First start on an empty database (fresh Docker deploy): create the branch, its first counter
// and the first admin, so `docker compose up` is enough — no manual seed step.
// Never creates default logins: the admin comes from ADMIN_USERNAME / ADMIN_PASSWORD in .env.
import { one, pool, q } from './db.ts';
import { hashPin } from './auth.ts';
import { COUNTER_DEFAULT, buatCounterAwal } from './counterawal.ts';

export async function bootstrap(log: (msg: string) => void) {
  let branch = await one<{ id: string }>('SELECT id FROM branches WHERE NOT gudang ORDER BY kode LIMIT 1');
  if (!branch) {
    branch = await one<{ id: string }>(
      `INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at)
       VALUES ($1, $2, $3, $4, now()) RETURNING id`,
      [
        (process.env.BRANCH_KODE || 'PST').toUpperCase(),
        process.env.BRANCH_NAMA || 'RAJA EMAS - PUSAT',
        process.env.BRANCH_ALAMAT || 'Alamat cabang (ubah di Pengaturan)',
        Number(process.env.HARGA_MURNI) || 2_050_000,
      ],
    );
    log('[bootstrap] cabang pertama dibuat');
  }
  const hasCounter = await one('SELECT 1 FROM counters WHERE branch_id = $1 LIMIT 1', [branch!.id]);
  if (!hasCounter) {
    await buatCounterAwal(pool, branch!.id);
    log(`[bootstrap] Counter 1–${COUNTER_DEFAULT} dibuat`);
  }
  const hasAdmin = await one("SELECT 1 FROM staff WHERE role = 'admin' LIMIT 1");
  if (!hasAdmin) {
    const user = (process.env.ADMIN_USERNAME || '').trim().toLowerCase();
    const pass = process.env.ADMIN_PASSWORD || '';
    if (user && pass.length >= 8) {
      await q(
        `INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1, 'ADMIN PUSAT', $2, $3, 'admin')
         ON CONFLICT (username) DO NOTHING`,
        [branch!.id, user, hashPin(pass)],
      );
      log(`[bootstrap] admin pertama dibuat: ${user}`);
    } else {
      log('[bootstrap] BELUM ADA ADMIN — isi ADMIN_USERNAME dan ADMIN_PASSWORD (min. 8 karakter) di .env lalu jalankan ulang');
    }
  }
}
