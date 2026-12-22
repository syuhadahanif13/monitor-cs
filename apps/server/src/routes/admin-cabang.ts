// Admin cabang: counter dan petugas cabangnya, data CS dari CRM, kunci API.
import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import { audit, one, pool, q, urutCounter } from '../db.ts';
import { hashPin, randomToken } from '../auth.ts';
import { edgeOnline, room } from '../realtime.ts';
import { crmSourceEnabled, crmStaffStatus, syncCrmStaff } from '../crmsource.ts';
import { csDariKaryawan } from '../karyawancs.ts';
import { HttpError, adminOf, bad, simpanGrup } from './bersama.ts';

export async function adminCabangRoutes(app: FastifyInstance) {
  // ---------- Admin: counters & staff of the admin's branch ----------

  app.get('/api/admin/overview', async (req) => {
    const s = adminOf(req);
    const counters = await q(`SELECT id, nama, display_token, agent_token, active_tx_id FROM counters WHERE branch_id = $1 ORDER BY ${urutCounter()}`, [s.branchId]);
    const staff = await q(
      `SELECT s.id, s.nama, s.username, s.role, s.email, s.active, s.crm_cs_id, s.crm_synced_at, (s.pin_hash <> '') AS has_pin,
              round(avg(t.rating)::numeric, 2)::float AS rating_avg, count(t.rating)::int AS rating_n
         FROM staff s LEFT JOIN transactions t ON t.staff_id = s.id
        WHERE s.branch_id = $1 GROUP BY s.id ORDER BY s.active DESC, s.nama`,
      [s.branchId],
    );
    const today = await one(
      `SELECT count(*)::int AS n,
              count(*) FILTER (WHERE status IN ('menunggu_validasi','menunggu_pembayaran','dibayar','lunas'))::int AS deal,
              round(avg(rating)::numeric, 2)::float AS rating_avg,
              count(rating)::int AS rating_n,
              count(*) FILTER (WHERE status = 'batal')::int AS batal,
              COALESCE(sum(total) FILTER (WHERE status IN ('menunggu_validasi','menunggu_pembayaran','dibayar','lunas')),0)::bigint AS nilai
         FROM transactions WHERE branch_id = $1 AND created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Jakarta') AT TIME ZONE 'Asia/Jakarta'`,
      [s.branchId],
    );
    return {
      today,
      counters: counters.map((c) => ({
        id: c.id,
        nama: c.nama,
        displayToken: c.display_token,
        agentToken: c.agent_token,
        busy: !!c.active_tx_id,
        agentOnline: edgeOnline(c.id) || room(c.id).deviceCams.size > 0,
      })),
      staff,
    };
  });

  /** Body { nama } = satu counter bernama bebas; { jumlah } = beberapa sekaligus, melanjutkan nomor "Counter N". */
  app.post('/api/admin/counters', async (req) => {
    const s = adminOf(req);
    const b = (req.body ?? {}) as { nama?: string; jumlah?: number };
    const nama = String(b.nama ?? '').trim();
    const jumlah = b.jumlah === undefined ? null : Number(b.jumlah);
    if (jumlah === null && !nama) throw bad('Nama counter wajib');
    if (jumlah !== null && (!Number.isInteger(jumlah) || jumlah < 1 || jumlah > 10)) throw bad('Jumlah counter 1–10 sekali tambah');
    const client = await pool.connect();
    const dibuat: { id: string; nama: string }[] = [];
    try {
      await client.query('BEGIN');
      // Kunci cabang supaya dua admin yang menambah bersamaan tidak membuat nama kembar.
      await client.query('SELECT 1 FROM branches WHERE id = $1 FOR UPDATE', [s.branchId]);
      const ada: string[] = (await client.query('SELECT nama FROM counters WHERE branch_id = $1', [s.branchId])).rows.map((r) => r.nama);
      const akhir = Math.max(0, ...ada.map((n) => Number(/^counter\s*(\d{1,4})$/i.exec(n.trim())?.[1] ?? 0)));
      const baru = jumlah === null ? [nama] : Array.from({ length: jumlah }, (_, i) => `Counter ${akhir + i + 1}`);
      if (ada.some((n) => n.trim().toLowerCase() === baru[0].toLowerCase())) throw bad(`${baru[0]} sudah ada di cabang ini`);
      for (const n of baru) {
        const r = await client.query(
          'INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1,$2,$3,$4) RETURNING id, nama',
          [s.branchId, n, randomToken(), randomToken()],
        );
        dibuat.push(r.rows[0]);
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    for (const c of dibuat) await audit(null, s.nama, 'counter.create', c);
    return { id: dibuat[0].id, counters: dibuat };
  });

  app.post('/api/admin/staff', async (req) => {
    const s = adminOf(req);
    const b = req.body as { nama: string; username: string; pin: string; role: string; financeGrup?: string | null; financeCabang?: string[] };
    const username = String(b.username ?? '').trim().toLowerCase();
    if (!b.nama?.trim() || !/^[a-z0-9._-]{3,30}$/.test(username)) throw bad('Nama & username (3–30 huruf/angka) wajib');
    if (!/^\d{6}$/.test(String(b.pin ?? ''))) throw bad('PIN harus 6 digit');
    // finance = finance pusat & superadmin = admin pusat (semua cabang, hanya admin pusat yang membuat);
    // checker = pemeriksa emas keliling, memilih cabang tempat bertugas (semua cabang, jadi hanya admin pusat yang membuat);
    // headstore = kepala toko cabang, memvalidasi transaksi jual sebelum dibayar finance
    const role = ['admin', 'headstore', ...(s.role === 'superadmin' ? ['checker', 'finance', 'superadmin'] : [])].includes(b.role) ? b.role : 'cs';
    const exists = await one('SELECT 1 FROM staff WHERE username = $1', [username]);
    if (exists) throw bad('Username sudah dipakai');
    // Finance: which branches it holds — an existing group, or branches picked here (a group of its own, named after
    // the account). Neither = finance pusat (branches outside any group).
    let grup: string | null = null;
    if (role === 'finance') {
      const cabang = Array.isArray(b.financeCabang) ? b.financeCabang.map(String) : [];
      if (cabang.length) {
        grup = (await simpanGrup(null, { nama: `Finance ${b.nama.trim().toUpperCase()}`, cabang }, s.nama)).id;
      } else if (b.financeGrup) {
        if (!/^[0-9a-f-]{36}$/.test(String(b.financeGrup)) || !(await one('SELECT 1 FROM finance_grup WHERE id = $1', [b.financeGrup]))) throw bad('Grup tidak dikenal');
        grup = String(b.financeGrup);
      }
    }
    await q('INSERT INTO staff (branch_id, nama, username, pin_hash, role, finance_grup_id) VALUES ($1,$2,$3,$4,$5,$6)', [
      s.branchId,
      b.nama.trim().toUpperCase(),
      username,
      hashPin(b.pin),
      role,
      grup,
    ]);
    await audit(null, s.nama, 'staff.create', { username, role, ...(role === 'finance' ? { financeGrup: grup } : {}) });
    return { ok: true };
  });

  // Admin pusat: one Head Store account per branch that has none yet (headstore.<kode>, random 6-digit PIN).
  // The PINs are returned once — the page downloads them as CSV; only their hashes are stored.
  app.post('/api/admin/headstore-accounts', async (req) => {
    const s = adminOf(req);
    if (s.role !== 'superadmin') throw new HttpError(403, 'Khusus admin pusat');
    const branches = await q(
      `SELECT b.id, b.kode, b.nama FROM branches b
        WHERE NOT b.gudang AND NOT EXISTS (SELECT 1 FROM staff x WHERE x.branch_id = b.id AND x.role = 'headstore')
        ORDER BY b.kode`,
    );
    const dibuat: { kode: string; cabang: string; nama: string; username: string; pin: string }[] = [];
    // Personal accounts from the REI employee data (karyawansource.ts) arrive without a PIN: give them one too.
    const tanpaPin = await q(
      `SELECT s.id, s.nama, s.username, b.kode, b.nama AS cabang FROM staff s JOIN branches b ON b.id = s.branch_id
        WHERE s.role = 'headstore' AND s.nip IS NOT NULL AND s.active AND s.pin_hash = '' ORDER BY b.kode, s.nama`,
    );
    for (const p of tanpaPin) {
      const pin = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
      await q("UPDATE staff SET pin_hash = $2 WHERE id = $1 AND pin_hash = ''", [p.id, hashPin(pin)]);
      dibuat.push({ kode: p.kode, cabang: p.cabang, nama: p.nama, username: p.username, pin });
    }
    for (const b of branches) {
      const base = `headstore.${String(b.kode).toLowerCase().replace(/[^a-z0-9._-]/g, '-')}`.slice(0, 30);
      let username = base;
      for (let i = 2; await one('SELECT 1 FROM staff WHERE username = $1', [username]); i++) username = `${base.slice(0, 27)}-${i}`;
      const pin = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
      const nama = `HEAD STORE ${String(b.nama).replace(/^RAJA EMAS\s*-\s*/i, '')}`.toUpperCase().slice(0, 80);
      await q('INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5)', [b.id, nama, username, hashPin(pin), 'headstore']);
      dibuat.push({ kode: b.kode, cabang: b.nama, nama, username, pin });
    }
    await audit(null, s.nama, 'staff.headstore_bulk', { jumlah: dibuat.length, usernames: dibuat.map((d) => d.username) });
    return { dibuat };
  });

  // PIN for a staff member of this branch — needed first for CS synced from the CRM (they arrive without one).
  app.post('/api/admin/staff/:id/pin', async (req) => {
    const s = adminOf(req);
    const { id } = req.params as { id: string };
    const pin = String((req.body as any)?.pin ?? '');
    if (!/^\d{6}$/.test(pin)) throw bad('PIN harus 6 digit');
    // Akun admin pusat dan checker (bisa bekerja di semua cabang) hanya bisa diubah oleh admin pusat.
    const r = await one(
      "UPDATE staff SET pin_hash = $1 WHERE id = $2 AND branch_id = $3 AND (role NOT IN ('superadmin', 'checker') OR $4) RETURNING nama, username",
      [hashPin(pin), id, s.branchId, s.role === 'superadmin'],
    );
    if (!r) throw new HttpError(404, 'Petugas tidak ditemukan di cabang ini');
    await audit(null, s.nama, 'staff.pin', { id, username: r.username });
    return { ok: true };
  });

  // Admin pusat: switch an account off (no new login) or on again. CS from the CRM follow the CRM: the next
  // sync would undo it.
  app.post('/api/admin/staff/:id/active', async (req) => {
    const s = adminOf(req);
    const me = await one('SELECT role, active FROM staff WHERE id = $1', [s.sid]);
    if (!me?.active || me.role !== 'superadmin') throw new HttpError(403, 'Khusus admin pusat');
    const { id } = req.params as { id: string };
    const active = (req.body as any)?.active;
    if (typeof active !== 'boolean') throw bad('active harus true atau false');
    if (id === s.sid) throw bad('Akun sendiri tidak bisa dinonaktifkan');
    const p = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT username, crm_cs_id, nip FROM staff WHERE id = $1 AND branch_id = $2', [id, s.branchId]) : null;
    if (!p) throw new HttpError(404, 'Petugas tidak ditemukan di cabang ini');
    if (p.nip) throw bad('Akun ini mengikuti data karyawan REI — ubah datanya di data karyawan');
    if (p.crm_cs_id != null && !csDariKaryawan()) throw bad('CS ini mengikuti CRM — nonaktifkan atau aktifkan di CRM');
    // An admin choice: the employee sync no longer switches this shared account back on or off by itself.
    await q('UPDATE staff SET active = $2, nonaktif_sinkron = false WHERE id = $1', [id, active]);
    await audit(null, s.nama, active ? 'staff.aktif' : 'staff.nonaktif', { id, username: p.username });
    return { ok: true };
  });

  // ---------- Admin: CS data from the RajaEmas CRM (crmsource.ts) ----------
  app.get('/api/admin/crm-staff', async (req) => crmStaffStatus(adminOf(req).branchId));

  // Links are made automatically by the sync; this corrects a wrong pairing (admin pusat only).
  app.put('/api/admin/crm-staff/outlet', async (req) => {
    const s = adminOf(req);
    if (s.role !== 'superadmin') throw new HttpError(403, 'Khusus admin pusat');
    if (!crmSourceEnabled()) throw bad('Integrasi CRM belum diatur (CRM_API_URL / CRM_API_KEY)');
    const outletId = Number((req.body as any)?.outletId);
    if (!Number.isInteger(outletId) || !(await one('SELECT 1 FROM crm_outlets WHERE id = $1', [outletId]))) throw bad('Outlet CRM tidak dikenal');
    const taken = await one('SELECT kode FROM branches WHERE crm_outlet_id = $1 AND id <> $2', [outletId, s.branchId]);
    if (taken) throw bad(`Outlet ini sudah ditautkan ke cabang ${taken.kode}`);
    await q('UPDATE branches SET crm_outlet_id = $1 WHERE id = $2', [outletId, s.branchId]);
    await audit(null, s.nama, 'branch.crm_outlet', { outletId });
    return syncCrmStaff(s.nama);
  });

  // force: past the mass-deactivation guard (crmsource.ts), admin pusat only.
  app.post('/api/admin/crm-staff/sync', async (req) => {
    const s = adminOf(req);
    const force = (req.body as any)?.force === true;
    if (force && s.role !== 'superadmin') throw new HttpError(403, 'Khusus admin pusat');
    return syncCrmStaff(s.nama, { force });
  });

  // ---------- Admin: API keys for the CRM team (docs/CRM-API.md) ----------
}
