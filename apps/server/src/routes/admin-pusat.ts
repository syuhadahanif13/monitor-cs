// Admin pusat: ulasan Google, grup Finance, promo, daftar akun, data cabang REI, data karyawan, pilih cabang, bahan latih timbangan air.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import crypto from 'node:crypto';
import { cariTempat, cocokCabang, placesEnabled, reviewUrl } from '../places.ts';
import { audit, one, q } from '../db.ts';
import { hashPin, issueStaffToken } from '../auth.ts';
import { saveFile, fileUrl } from '../storage.ts';
import { newApiKey } from '../crm.ts';
import { reiEnabled, reiStatus, syncRei } from '../reisource.ts';
import { karyawanEnabled, karyawanStatus, menungguAkun, syncKaryawan, usernameNip } from '../karyawansource.ts';
import { csDariKaryawan } from '../karyawancs.ts';
import { STATUS_LATIH, cleanLabel, daftarLatih, unduhLatih } from '../airlatih.ts';
import { HttpError, bad, decodeUpload, pusatOf, simpanGrup, staffOf } from './bersama.ts';

export async function adminPusatRoutes(app: FastifyInstance) {
  // ---------- Admin pusat: link ulasan Google tiap cabang, dicari lewat Google Places (pusatOf: below) ----------
  app.get('/api/admin/ulasan-google', async (req) => {
    await pusatOf(req);
    const cabang = await q<any>(
      `SELECT id, kode, nama, alamat, google_review_url AS url, google_place_id AS "placeId", google_place_nama AS "placeNama", google_place_alamat AS "placeAlamat"
         FROM branches WHERE NOT gudang ORDER BY nama`,
    );
    // a place saved earlier whose name/address does not name this branch's area: shown to admin pusat to fix
    return { aktif: placesEnabled(), cabang: cabang.map((c) => ({ ...c, cocok: c.placeNama ? cocokCabang(c.nama, { nama: c.placeNama, alamat: c.placeAlamat }) : null })) };
  });
  // One branch per call (the page goes through the list), so no request runs for minutes.
  app.post('/api/admin/ulasan-google/:id/cari', async (req) => {
    const s = await pusatOf(req);
    if (!placesEnabled()) throw bad('GOOGLE_PLACES_API_KEY belum diisi di server');
    const { id } = req.params as { id: string };
    const timpa = (req.body as any)?.timpa === true;
    const b = /^[0-9a-f-]{36}$/.test(id)
      ? await one('SELECT id, nama, alamat, google_review_url, google_place_nama, google_place_alamat FROM branches WHERE id = $1', [id])
      : null;
    if (!b) throw new HttpError(404, 'Cabang tidak ditemukan');
    const salahTempat = !!b.google_place_nama && !cocokCabang(b.nama, { nama: b.google_place_nama, alamat: b.google_place_alamat });
    if (b.google_review_url && !timpa && !salahTempat) return { ok: true, dilewati: true };
    const t = await cariTempat(b.nama, b.alamat);
    if ('error' in t) return { ok: false, error: t.error };
    // the same Google place already belongs to another branch: not saved, for admin pusat to check
    const kembar = await one('SELECT nama FROM branches WHERE google_place_id = $1 AND id <> $2', [t.placeId, b.id]);
    if (kembar) return { ok: false, error: `tempat yang sama sudah dipakai ${kembar.nama} (${t.nama})` };
    await q('UPDATE branches SET google_review_url = $2, google_place_id = $3, google_place_nama = $4, google_place_alamat = $5 WHERE id = $1', [
      b.id,
      reviewUrl(t.placeId),
      t.placeId,
      t.nama,
      t.alamat,
    ]);
    await audit(null, s.nama, 'branch.google_review_url', { branchId: b.id, placeId: t.placeId, place: t.nama, otomatis: true });
    return { ok: true, ...t, url: reviewUrl(t.placeId) };
  });

  // ---------- Admin pusat: Finance groups (finance_grup) ----------
  // A group is a free set of branches; its finance accounts see and pay only those branches' transactions.
  app.get('/api/admin/finance-grup', async (req) => {
    await pusatOf(req);
    const [grup, cabang, finance] = await Promise.all([
      q(`SELECT g.id, g.nama, COALESCE(array_agg(c.branch_id ORDER BY c.branch_id) FILTER (WHERE c.branch_id IS NOT NULL), '{}') AS cabang
           FROM finance_grup g LEFT JOIN finance_grup_cabang c ON c.grup_id = g.id GROUP BY g.id ORDER BY g.nama`),
      q(`SELECT id, kode, nama, kota FROM branches WHERE NOT gudang ORDER BY nama`),
      q(`SELECT id, nama, username, active, finance_grup_id AS grup FROM staff WHERE role = 'finance' ORDER BY nama`),
    ]);
    return { grup, cabang, finance };
  });
  app.post('/api/admin/finance-grup', async (req) => simpanGrup(null, req.body, (await pusatOf(req)).nama));
  app.put('/api/admin/finance-grup/:id', async (req) => {
    const s = await pusatOf(req);
    const { id } = req.params as { id: string };
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, 'Grup tidak ditemukan');
    return simpanGrup(id, req.body, s.nama);
  });
  app.delete('/api/admin/finance-grup/:id', async (req) => {
    const s = await pusatOf(req);
    const { id } = req.params as { id: string };
    const g = /^[0-9a-f-]{36}$/.test(id) ? await one('DELETE FROM finance_grup WHERE id = $1 RETURNING nama', [id]) : null;
    if (!g) throw new HttpError(404, 'Grup tidak ditemukan');
    await audit(null, s.nama, 'finance_grup.hapus', { id, nama: g.nama });
    return { ok: true };
  });
  // Which group a finance account works for; null = finance pusat (all branches).
  app.post('/api/admin/staff/:id/finance-grup', async (req) => {
    const s = await pusatOf(req);
    const { id } = req.params as { id: string };
    const grup = (req.body as any)?.grup ?? null;
    if (grup !== null && (typeof grup !== 'string' || !/^[0-9a-f-]{36}$/.test(grup) || !(await one('SELECT 1 FROM finance_grup WHERE id = $1', [grup]))))
      throw bad('Grup tidak dikenal');
    const r = /^[0-9a-f-]{36}$/.test(id)
      ? await one(`UPDATE staff SET finance_grup_id = $2 WHERE id = $1 AND role = 'finance' RETURNING username`, [id, grup])
      : null;
    if (!r) throw new HttpError(404, 'Akun finance tidak ditemukan');
    await audit(null, s.nama, 'staff.finance_grup', { id, username: r.username, grup });
    return { ok: true };
  });

  // ---------- Admin pusat: promos shown on the customer tablet after a finished transaction ----------
  const promoRow = (r: any) => ({
    id: r.id,
    judul: r.judul,
    teks: r.teks,
    gambarUrl: fileUrl(r.gambar_path),
    tautan: r.tautan,
    mulai: r.mulai ? String(r.mulai instanceof Date ? r.mulai.toISOString() : r.mulai).slice(0, 10) : null,
    selesai: r.selesai ? String(r.selesai instanceof Date ? r.selesai.toISOString() : r.selesai).slice(0, 10) : null,
    durasi: r.durasi,
    aktif: r.aktif,
    cabang: r.cabang_ids as string[],
    tempat: r.tempat,
  });
  // tempat: 'selesai' = after a finished transaction; 'tunggu' = full screen while the Head Store validates.
  const TEMPAT_PROMO = ['selesai', 'tunggu'];
  app.get('/api/admin/promo', async (req) => {
    await pusatOf(req);
    const tempat = TEMPAT_PROMO.includes(String((req.query as any)?.tempat)) ? String((req.query as any).tempat) : 'selesai';
    const [promo, cabang] = await Promise.all([q('SELECT * FROM promo WHERE tempat = $1 ORDER BY aktif DESC, created_at DESC', [tempat]), q('SELECT id, kode, nama, kota FROM branches WHERE NOT gudang ORDER BY nama')]);
    return { promo: promo.map(promoRow), cabang };
  });
  const simpanPromo = async (id: string | null, b: any, oleh: string) => {
    const judul = String(b?.judul ?? '').trim().slice(0, 80);
    if (judul.length < 3) throw bad('Judul promo wajib');
    const tempat = TEMPAT_PROMO.includes(String(b?.tempat ?? 'selesai')) ? String(b?.tempat ?? 'selesai') : null;
    if (!tempat) throw bad('Tempat tampil tidak dikenal');
    const teks = String(b?.teks ?? '').trim().slice(0, 300) || null;
    const tautan = String(b?.tautan ?? '').trim() || null;
    if (tautan && !/^https?:\/\/[^\s]{3,500}$/.test(tautan)) throw bad('Tautan harus diawali http:// atau https://');
    const tgl = (v: unknown) => {
      const x = String(v ?? '').trim();
      if (!x) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(x)) throw bad('Tanggal tidak valid');
      return x;
    };
    const mulai = tgl(b?.mulai);
    const selesai = tgl(b?.selesai);
    if (mulai && selesai && selesai < mulai) throw bad('Tanggal selesai sebelum tanggal mulai');
    const durasi = Math.round(Number(b?.durasi ?? 8));
    if (!(durasi >= 3 && durasi <= 60)) throw bad('Durasi 3–60 detik');
    const cabang: string[] = Array.isArray(b?.cabang) ? [...new Set<string>(b.cabang.map(String))] : [];
    if (cabang.some((x) => !/^[0-9a-f-]{36}$/.test(x))) throw bad('Cabang tidak dikenal');
    let gambar: string | null | undefined; // undefined = unchanged
    if (b?.gambar === null || b?.gambar === '') gambar = null;
    else if (typeof b?.gambar === 'string') {
      const img = decodeUpload(b.gambar, false);
      if (img.buf.length > 8 * 1024 * 1024) throw bad('Gambar terlalu besar (maks. 8 MB)');
      gambar = await saveFile('promo', img.buf, img.ext);
    }
    if (!gambar && gambar !== null && !id) throw bad('Gambar promo wajib');
    const vals = [judul, teks, tautan, mulai, selesai, durasi, b?.aktif !== false, cabang, tempat];
    const r = id
      ? await one(
          `UPDATE promo SET judul=$2, teks=$3, tautan=$4, mulai=$5, selesai=$6, durasi=$7, aktif=$8, cabang_ids=$9, tempat=$10,
                  gambar_path = CASE WHEN $11 THEN $12 ELSE gambar_path END WHERE id = $1 RETURNING *`,
          [id, ...vals, gambar !== undefined, gambar ?? null],
        )
      : await one(
          `INSERT INTO promo (judul, teks, tautan, mulai, selesai, durasi, aktif, cabang_ids, tempat, gambar_path) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
          [...vals, gambar],
        );
    if (!r) throw new HttpError(404, 'Promo tidak ditemukan');
    if (!r.gambar_path) throw bad('Gambar promo wajib');
    await audit(null, oleh, id ? 'promo.ubah' : 'promo.buat', { id: r.id, judul, aktif: r.aktif, tempat });
    return promoRow(r);
  };
  const promoBody = { bodyLimit: 12 * 1024 * 1024 };
  app.post('/api/admin/promo', promoBody, async (req) => simpanPromo(null, req.body, (await pusatOf(req)).nama));
  app.put('/api/admin/promo/:id', promoBody, async (req) => {
    const s = await pusatOf(req);
    const { id } = req.params as { id: string };
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, 'Promo tidak ditemukan');
    return simpanPromo(id, req.body, s.nama);
  });
  app.delete('/api/admin/promo/:id', async (req) => {
    const s = await pusatOf(req);
    const { id } = req.params as { id: string };
    const r = /^[0-9a-f-]{36}$/.test(id) ? await one('DELETE FROM promo WHERE id = $1 RETURNING judul', [id]) : null;
    if (!r) throw new HttpError(404, 'Promo tidak ditemukan');
    await audit(null, s.nama, 'promo.hapus', { id, judul: r.judul });
    return { ok: true };
  });

  // ---------- Admin pusat: Daftar akun — every account, live from the database (replaces the akun-monitor.html file) ----------
  // PINs are stored only as hashes, so the list shows whether an account has one; "Reset PIN" makes a new one and
  // returns it once. CS and Head Store follow the REI employee data (karyawansource.ts): pairing a CRM CS account with
  // a NIP, or creating the account of an employee who waits, is done here.
  const pinAcak = () => {
    let p: string;
    do p = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    while (/^(\d)\1{5}$/.test(p) || '01234567890'.includes(p) || '09876543210'.includes(p));
    return p;
  };
  app.get('/api/admin/akun', async (req) => {
    await pusatOf(req);
    const [akun, karyawan] = await Promise.all([
      q(
        `SELECT s.id, s.nama, s.username, s.role, s.jabatan, s.nip, s.active, s.demo, s.crm_cs_id IS NOT NULL AS dari_crm,
                (s.pin_hash <> '') AS ada_pin, s.nonaktif_sinkron, b.id AS branch_id, b.kode, b.nama AS cabang
           FROM staff s JOIN branches b ON b.id = s.branch_id
          ORDER BY s.role, b.kode, s.nama`,
      ),
      karyawanStatus(),
    ]);
    return {
      csDariKaryawan: csDariKaryawan(),
      sinkron: { ...karyawan.lastSync, menunggu: undefined },
      menunggu: menungguAkun(),
      akun,
    };
  });
  const akunPusat = async (req: FastifyRequest) => {
    const s = await pusatOf(req);
    const { id } = req.params as { id: string };
    const a = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT id, username, role, nip, crm_cs_id, active FROM staff WHERE id = $1', [id]) : null;
    if (!a) throw new HttpError(404, 'Akun tidak ditemukan');
    return { s, a };
  };
  app.post('/api/admin/akun/:id/pin', async (req) => {
    const { s, a } = await akunPusat(req);
    const pin = pinAcak();
    await q('UPDATE staff SET pin_hash = $2 WHERE id = $1', [a.id, hashPin(pin)]);
    await audit(null, s.nama, 'staff.pin', { id: a.id, username: a.username, reset: true });
    return { username: a.username, pin };
  });
  // A CRM CS account is this employee: the account keeps its username, PIN and history and follows the employee data.
  app.post('/api/admin/akun/:id/nip', async (req) => {
    const { s, a } = await akunPusat(req);
    const nip = String((req.body as any)?.nip ?? '').trim();
    if (a.role !== 'cs' || a.nip) throw bad('Hanya akun CS yang belum tertaut ke data karyawan');
    if (!menungguAkun().some((m) => m.nip === nip)) throw bad('NIP tidak ada di daftar karyawan yang menunggu akun');
    if (await one('SELECT 1 FROM staff WHERE nip = $1', [nip])) throw bad('NIP ini sudah punya akun');
    await q('UPDATE staff SET nip = $2 WHERE id = $1', [a.id, nip]);
    await audit(null, s.nama, 'staff.nip', { id: a.id, username: a.username, nip });
    return syncKaryawan(s.nama);
  });
  // An employee who waits (their branch still had unpaired CRM accounts) gets a new account: username = NIP, PIN shown once.
  app.post('/api/admin/akun-karyawan/:nip', async (req) => {
    const s = await pusatOf(req);
    const { nip } = req.params as { nip: string };
    const m = menungguAkun().find((x) => x.nip === nip);
    if (!m) throw bad('NIP tidak ada di daftar karyawan yang menunggu akun');
    if (await one('SELECT 1 FROM staff WHERE nip = $1', [nip])) throw bad('NIP ini sudah punya akun');
    const base = usernameNip(nip) || 'cs';
    let username = base;
    for (let i = 2; await one('SELECT 1 FROM staff WHERE username = $1', [username]); i++) username = `${base.slice(0, 27)}-${i}`;
    const pin = pinAcak();
    await q(`INSERT INTO staff (branch_id, nama, username, pin_hash, role, nip, active) VALUES ($1,$2,$3,$4,'cs',$5,true)`, [m.branchId, m.nama, username, hashPin(pin), nip]);
    await audit(null, s.nama, 'staff.create', { username, role: 'cs', nip });
    await syncKaryawan(s.nama);
    return { username, pin };
  });
  // CRM CS accounts that no employee was paired with: switch off (no login) or on again.
  app.post('/api/admin/akun/:id/active', async (req) => {
    const { s, a } = await akunPusat(req);
    const active = (req.body as any)?.active;
    if (typeof active !== 'boolean') throw bad('active harus true atau false');
    if (a.id === s.sid) throw bad('Akun sendiri tidak bisa dinonaktifkan');
    if (a.nip) throw bad('Akun ini mengikuti data karyawan REI — ubah datanya di data karyawan');
    if (a.crm_cs_id != null && !csDariKaryawan()) throw bad('CS ini mengikuti CRM — nonaktifkan atau aktifkan di CRM');
    await q('UPDATE staff SET active = $2, nonaktif_sinkron = false WHERE id = $1', [a.id, active]);
    await audit(null, s.nama, active ? 'staff.aktif' : 'staff.nonaktif', { id: a.id, username: a.username });
    return { ok: true };
  });

  app.get('/api/admin/api-keys', async (req) => {
    await pusatOf(req);
    return q(
      `SELECT k.id, k.name, k.prefix, k.created_by, k.created_at, k.last_used_at, k.request_count, k.revoked_at,
              b.kode AS branch_kode, b.nama AS branch_nama
         FROM api_keys k LEFT JOIN branches b ON b.id = k.branch_id ORDER BY k.revoked_at NULLS FIRST, k.created_at DESC`,
    );
  });

  app.post('/api/admin/api-keys', async (req) => {
    const s = await pusatOf(req);
    const b = (req.body ?? {}) as { name?: string; branchOnly?: boolean };
    const name = String(b.name ?? '').trim().slice(0, 80);
    if (name.length < 3) throw bad('Nama kunci wajib (mis. "CRM — Tim Marketing")');
    const k = newApiKey();
    const row = await one('INSERT INTO api_keys (name, prefix, key_hash, branch_id, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id', [
      name,
      k.prefix,
      k.hash,
      b.branchOnly ? s.branchId : null,
      s.nama,
    ]);
    await audit(null, s.nama, 'apikey.create', { id: row.id, name, prefix: k.prefix, branchOnly: !!b.branchOnly });
    // The full key is shown once; only its hash is stored.
    return { id: row.id, key: k.key };
  });

  app.post('/api/admin/api-keys/:id/revoke', async (req) => {
    const s = await pusatOf(req);
    const { id } = req.params as { id: string };
    const r = await one('UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING name, prefix', [id]);
    if (!r) throw new HttpError(404, 'Kunci tidak ditemukan atau sudah dicabut');
    await audit(null, s.nama, 'apikey.revoke', { id, ...r });
    return { ok: true };
  });

  // ---------- Admin pusat: branch details from the REI API (reisource.ts) ----------
  app.get('/api/admin/rei-branches', async (req) => {
    await pusatOf(req);
    return reiStatus();
  });

  // reiId null = this branch is not in REI. Either way the sync leaves the choice alone from now on.
  app.put('/api/admin/rei-branches/:branchId', async (req) => {
    const s = await pusatOf(req);
    if (!reiEnabled()) throw bad('Integrasi REI belum diatur (REI_API_KEY)');
    const { branchId } = req.params as { branchId: string };
    const raw = (req.body as any)?.reiId;
    const reiId = raw == null || raw === '' ? null : Number(raw);
    const b = /^[0-9a-f-]{36}$/.test(branchId) ? await one('SELECT kode FROM branches WHERE id = $1', [branchId]) : null;
    if (!b) throw new HttpError(404, 'Cabang tidak ditemukan');
    if (reiId != null) {
      if (!Number.isInteger(reiId) || !(await one('SELECT 1 FROM rei_branches WHERE id = $1', [reiId]))) throw bad('Cabang REI tidak dikenal');
      const taken = await one('SELECT kode FROM branches WHERE rei_branch_id = $1 AND id <> $2', [reiId, branchId]);
      if (taken) throw bad(`Cabang REI ini sudah ditautkan ke ${taken.kode} — lepas dulu di sana`);
    }
    // rei_title: the link follows this shop if REI gives it another id later (reisource.ts).
    await q('UPDATE branches SET rei_branch_id = $1, rei_manual = true, rei_title = (SELECT title FROM rei_branches WHERE id = $1) WHERE id = $2', [reiId, branchId]);
    await audit(null, s.nama, 'branch.rei', { kode: b.kode, reiId });
    return syncRei(s.nama);
  });

  app.post('/api/admin/rei-branches/sync', async (req) => syncRei((await pusatOf(req)).nama));

  // ---------- Admin pusat: Head Store & Vice Head accounts from the REI employee data (karyawansource.ts) ----------
  app.get('/api/admin/karyawan-headstore', async (req) => {
    await pusatOf(req);
    return karyawanStatus();
  });

  // Which branch an employee-data branch name means; branchId null = not a shop. The sync keeps this choice.
  app.put('/api/admin/karyawan-headstore/cabang', async (req) => {
    const s = await pusatOf(req);
    if (!karyawanEnabled()) throw bad('Integrasi data karyawan belum diatur (KARYAWAN_API_KEY)');
    const b = (req.body ?? {}) as { nama?: string; branchId?: string | null };
    const nama = String(b.nama ?? '').trim();
    if (!(await one('SELECT 1 FROM karyawan_cabang WHERE nama = $1', [nama]))) throw new HttpError(404, 'Nama cabang tidak dikenal');
    const branchId = b.branchId ? String(b.branchId) : null;
    const br = branchId && /^[0-9a-f-]{36}$/.test(branchId) ? await one('SELECT kode FROM branches WHERE id = $1 AND NOT gudang', [branchId]) : null;
    if (branchId && !br) throw bad('Cabang tidak dikenal');
    await q('UPDATE karyawan_cabang SET branch_id = $2, manual = true WHERE nama = $1', [nama, branchId]);
    await audit(null, s.nama, 'karyawan.cabang', { nama, kode: br?.kode ?? null });
    return syncKaryawan(s.nama);
  });

  app.post('/api/admin/karyawan-headstore/sync', async (req) => {
    const s = await pusatOf(req);
    return syncKaryawan(s.nama, (req.body as any)?.paksa === true);
  });

  // ---------- Admin pusat & checker: pilih cabang ----------
  // Checker emas are few and move between branches: each picks the branch it works at today, and the session
  // then belongs to that branch (labels, stock, surat mutasi, history), like admin pusat.
  const PILIH_CABANG = ['superadmin', 'checker'];
  app.get('/api/admin/branches', async (req) => {
    const s = staffOf(req);
    if (!PILIH_CABANG.includes(s.role)) throw new HttpError(403, 'Khusus admin pusat atau checker');
    // Gudang first: checkers go there to receive surat mutasi.
    return { current: s.branchId, branches: await q('SELECT id, kode, nama, gudang FROM branches ORDER BY gudang DESC, nama') };
  });

  app.post('/api/admin/branch', async (req) => {
    const s = staffOf(req);
    const me = await one('SELECT id, nama, role, active FROM staff WHERE id = $1', [s.sid]);
    if (!me?.active || !PILIH_CABANG.includes(me.role)) throw new HttpError(403, 'Khusus admin pusat atau checker');
    const id = String((req.body as any)?.branchId ?? '');
    const b = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT id, nama FROM branches WHERE id = $1', [id]) : null;
    if (!b) throw new HttpError(404, 'Cabang tidak ditemukan');
    await audit(null, me.nama, me.role === 'checker' ? 'checker.branch' : 'admin.branch', { branchId: b.id, branch: b.nama });
    return { token: issueStaffToken({ sid: me.id, branchId: b.id, nama: me.nama, role: me.role }), branch: b.nama };
  });

  // ---------- Bahan latih pembaca layar timbangan air (admin pusat) ----------
  const pusat = (req: FastifyRequest) => {
    const s = staffOf(req);
    if (s.role !== 'superadmin') throw new HttpError(403, 'Khusus admin pusat');
    return s;
  };
  app.get('/api/admin/latih-air', async (req) => {
    pusat(req);
    const { status = 'belum', before } = req.query as { status?: string; before?: string };
    if (!(STATUS_LATIH as readonly string[]).includes(status)) throw bad('Status tidak dikenal');
    return daftarLatih(status, before && /^\d{1,18}$/.test(before) ? before : null);
  });

  app.post('/api/admin/latih-air/:id', async (req) => {
    const s = pusat(req);
    const { id } = req.params as { id: string };
    if (!/^\d{1,18}$/.test(id)) throw bad('Foto tidak dikenal');
    const b = (req.body ?? {}) as { status?: string; label?: unknown };
    if (b.status !== 'benar' && b.status !== 'buang') throw bad('Status tidak dikenal');
    const label = b.status === 'benar' ? cleanLabel(b.label) : null;
    if (b.status === 'benar' && !label) throw bad('Angka tidak sesuai jenis layar. Berat perlu titik desimal (1.335), karat 1–24');
    const r = await one('UPDATE air_latih SET status = $2, label = coalesce($3, label), dicek_oleh = $4 WHERE id = $1 RETURNING id', [id, b.status, label && JSON.stringify(label), s.nama]);
    if (!r) throw new HttpError(404, 'Foto tidak ditemukan');
    return { ok: true };
  });

  app.get('/api/admin/latih-air.tar', async (req, reply) => {
    const s = pusat(req);
    await audit(null, s.nama, 'latih.unduh');
    return reply.type('application/x-tar').header('cache-control', 'no-store').header('content-disposition', 'attachment; filename="latih-timbangan-air.tar"').send(await unduhLatih());
  });
}
