// Login, sesi, profil, dan PIN petugas.
import type { FastifyInstance } from 'fastify';
import { idvEnabled } from '../idv.ts';
import { waEnabled } from '../wa.ts';
import { audit, one, q, urutCounter } from '../db.ts';
import { checkPin, loginFailed, loginOk, hashPin, issueStaffToken } from '../auth.ts';
import { saveFile, fileUrl } from '../storage.ts';
import { edgeOnline, publishTx, room } from '../realtime.ts';
import { notaDitandatangani } from '../meterai.ts';
import { env } from '../env.ts';
import { branchTable, hargaApiEnabled, hargaStatus, syncHargaMurni, tabelCabang } from '../harga.ts';
import { hargaJual, hargaJualCabang, hargaJualStatus } from '../hargajual.ts';
import { TABEL_MANUAL, hargaPusat, manualCabang, type TabelManual } from '../hargamanual.ts';
import { HttpError, bad, decodeUpload, isAdmin, loginCheck, staffOf, txForStaff } from './bersama.ts';

/** Store roles that change their own store's gold prices (CS, Head Store, admin cabang). Not finance / checker / superadmin. */
export const PERAN_HARGA_MANUAL = ['cs', 'headstore', 'admin'];
/** A manual price must stay within this factor of the central price: catches a digit too many or missing. */
export const BATAS_HARGA_MANUAL = 0.5;
const NAMA_TABEL: Record<TabelManual, string> = { karat: 'Harga per Karat', lm: 'Harga Kami Beli (LM)', jual: 'Harga jual LM' };

export async function authRoutes(app: FastifyInstance) {
  // ---------- Auth ----------
  app.post('/api/login', async (req) => {
    const { username, pin } = req.body as { username: string; pin: string };
    // CS from the CRM can also log in with their CRM email.
    const login = String(username ?? '').trim().toLowerCase();
    loginCheck(login);
    const s = await one('SELECT * FROM staff WHERE username = $1 OR (email IS NOT NULL AND lower(email) = $1) ORDER BY username = $1 DESC LIMIT 1', [login]);
    if (s && s.active && !s.pin_hash) throw new HttpError(401, 'PIN belum diatur — minta admin cabang mengatur PIN Anda di Pengaturan');
    if (!s || !s.pin_hash || !checkPin(String(pin ?? ''), s.pin_hash)) {
      loginFailed(login);
      throw new HttpError(401, 'Username atau PIN/password salah');
    }
    loginOk(login);
    if (!s.active)
      throw new HttpError(
        401,
        s.nip
          ? s.role === 'cs'
            ? 'Akun nonaktif (tidak tercatat lagi sebagai Frontliner di data karyawan REI) — hubungi admin'
            : 'Akun nonaktif (tidak tercatat lagi sebagai Head Store / Vice Head di data karyawan REI) — hubungi admin'
          : s.nonaktif_sinkron
            ? 'Akun Head Store cabang ini tidak dipakai lagi — Head Store login dengan akun pribadi (username = NIP)'
            : 'Akun nonaktif (tidak terdaftar lagi di CRM untuk outlet ini) — hubungi admin',
      );
    return { token: issueStaffToken({ sid: s.id, branchId: s.branch_id, nama: s.nama, role: s.role }), role: s.role };
  });

  // Own profile photo: shown on the customer tablet next to "Dilayani oleh".
  app.post('/api/me/foto', async (req) => {
    const s = staffOf(req);
    const { image } = (req.body ?? {}) as { image?: string };
    if (!image) {
      await q('UPDATE staff SET foto_path = NULL WHERE id = $1', [s.sid]);
      await audit(null, s.nama, 'staff.foto', { hapus: true });
      return { foto: null };
    }
    const img = decodeUpload(image, false);
    if (img.buf.length > 8 * 1024 * 1024) throw bad('Foto terlalu besar (maks. 8 MB)');
    const path = await saveFile('staff', img.buf, img.ext);
    await q('UPDATE staff SET foto_path = $1 WHERE id = $2', [path, s.sid]);
    await audit(null, s.nama, 'staff.foto', { path });
    return { foto: fileUrl(path) };
  });

  // Own profile (Profil page, every role). The name follows the employee data (NIP) or the CRM when synced from
  // there, the e-mail follows the CRM: those fields are read-only, a sync would overwrite them.
  const profil = async (sid: string) => {
    const r = await one(
      `SELECT s.nama, s.username, s.email, s.nip, s.jabatan, s.role, s.foto_path, s.crm_cs_id, b.nama AS cabang
         FROM staff s JOIN branches b ON b.id = s.branch_id WHERE s.id = $1`,
      [sid],
    );
    if (!r) throw new HttpError(401, 'Akun tidak ditemukan, silakan login ulang');
    return {
      nama: r.nama as string,
      username: r.username as string,
      email: (r.email as string | null) ?? null,
      nip: (r.nip as string | null) ?? null,
      jabatan: (r.jabatan as string | null) ?? null,
      role: r.role as string,
      cabang: r.cabang as string,
      foto: fileUrl(r.foto_path),
      namaDari: (r.nip ? 'karyawan' : r.crm_cs_id != null ? 'crm' : null) as 'karyawan' | 'crm' | null,
      emailDari: (r.crm_cs_id != null ? 'crm' : null) as 'crm' | null,
    };
  };
  app.get('/api/me/profil', async (req) => profil(staffOf(req).sid));
  app.put('/api/me/profil', async (req) => {
    const s = staffOf(req);
    const b = (req.body ?? {}) as { nama?: string; email?: string | null };
    const p = await profil(s.sid);
    const set: string[] = [];
    const val: unknown[] = [s.sid];
    if (b.nama !== undefined) {
      const nama = String(b.nama).trim().replace(/\s+/g, ' ').toUpperCase();
      if (nama !== p.nama) {
        if (p.namaDari) throw bad(p.namaDari === 'karyawan' ? 'Nama mengikuti data karyawan REI — ubah lewat HR' : 'Nama mengikuti data CRM — ubah di CRM');
        if (nama.length < 2 || nama.length > 80) throw bad('Nama 2–80 huruf');
        val.push(nama);
        set.push(`nama = $${val.length}`);
      }
    }
    if (b.email !== undefined) {
      const email = String(b.email ?? '').trim().toLowerCase() || null;
      if (email !== p.email) {
        if (p.emailDari) throw bad('Email mengikuti data CRM — ubah di CRM');
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('Format email tidak valid');
        // the e-mail also works as a login name: never one another account uses
        if (email && (await one('SELECT 1 FROM staff WHERE id <> $1 AND (lower(email) = $2 OR username = $2)', [s.sid, email]))) throw bad('Email sudah dipakai akun lain');
        val.push(email);
        set.push(`email = $${val.length}`);
      }
    }
    if (set.length) {
      await q(`UPDATE staff SET ${set.join(', ')} WHERE id = $1`, val);
      await audit(null, s.nama, 'staff.profil', { nama: b.nama, email: b.email });
    }
    const baru = await profil(s.sid);
    // the name rides in the session token: a fresh one with the same expiry
    const sisaJam = Math.max(0.1, (s.exp - Date.now()) / 3600_000);
    const token = baru.nama !== s.nama ? issueStaffToken({ sid: s.sid, branchId: s.branchId, nama: baru.nama, role: s.role }, sisaJam) : undefined;
    return { ...baru, token };
  });
  app.put('/api/me/pin', async (req) => {
    const s = staffOf(req);
    const { lama, baru } = (req.body ?? {}) as { lama?: string; baru?: string };
    const r = await one('SELECT pin_hash, demo FROM staff WHERE id = $1', [s.sid]);
    if (!r) throw new HttpError(401, 'Akun tidak ditemukan, silakan login ulang');
    if (r.demo) throw bad('PIN akun demo tidak bisa diubah');
    if (!r.pin_hash || !checkPin(String(lama ?? ''), r.pin_hash)) throw bad('PIN lama salah');
    if (!/^\d{6}$/.test(String(baru ?? ''))) throw bad('PIN baru harus 6 angka');
    if (baru === lama) throw bad('PIN baru sama dengan PIN lama');
    await q('UPDATE staff SET pin_hash = $2 WHERE id = $1', [s.sid, hashPin(String(baru))]);
    await audit(null, s.nama, 'staff.pin', {});
    return { ok: true };
  });

  // CS signs the nota ("Dibayar oleh") after the customer signed, before the Head Store validates.
  app.post('/api/tx/:id/ttd-cs', async (req) => {
    const s = staffOf(req);
    const t = await txForStaff(s, (req.params as { id: string }).id);
    if (t.jenis === 'cek') throw bad('Cek emas tidak memakai tanda tangan CS');
    // Jual: after the customer signed, before the Head Store ("Dibayar oleh"). Beli: once the payment is recorded,
    // when the gold is handed over ("Diterbitkan oleh"), also after the buyer signed the handover.
    const boleh = t.jenis === 'beli' ? ['dibayar', 'lunas'] : ['menunggu_validasi'];
    if (!boleh.includes(t.status))
      throw bad(t.jenis === 'beli' ? 'Nota ditandatangani CS setelah pembayaran dicatat' : 'Nota ditandatangani CS setelah pelanggan menandatangani dan sebelum validasi Head Store');
    if (t.cs_ttd_path) throw bad('Nota sudah ditandatangani CS');
    // CS must have compared the customer's signature with the one on the KTP (not for SIM/paspor-less demo shortcuts)
    if ((req.body as any)?.ttdSesuaiKtp !== true) throw bad('Cocokkan dulu tanda tangan pelanggan dengan tanda tangan di KTP');
    const img = decodeUpload(String((req.body as any)?.ttd ?? ''), false);
    const path = await saveFile('ttd', img.buf, 'png');
    const r = await q(
      `UPDATE transactions SET cs_ttd_path = $2, cs_ttd_at = now(), cs_ttd_nama = $3, ttd_ktp_cek_at = now(), ttd_ktp_cek_nama = $3 WHERE id = $1 AND status = ANY($4::text[]) AND cs_ttd_path IS NULL RETURNING id`,
      [t.id, path, s.nama, boleh],
    );
    if (!r.length) throw bad('Nota sudah ditandatangani atau tahapnya berubah');
    await audit(t.id, s.nama, 'cs.ttd', { path, ttdSesuaiKtp: true });
    await notaDitandatangani(t.id); // the ownership letter is stamped with this signature on it
    await publishTx(t.counter_id);
    return { ok: true };
  });

  app.get('/api/me', async (req) => {
    const s = staffOf(req);
    const branch = await one('SELECT id, kode, nama, alamat, harga_murni, harga_updated_at, google_review_url, harga_wilayah_karat, harga_wilayah_beli FROM branches WHERE id = $1', [
      s.branchId,
    ]);
    const counters = await q(`SELECT id, nama, display_token, active_tx_id, scale_roi, air_roi FROM counters WHERE branch_id = $1 ORDER BY ${urutCounter()}`, [
      s.branchId,
    ]);
    return {
      staff: await one('SELECT demo, foto_path FROM staff WHERE id = $1', [s.sid]).then((x) => ({ id: s.sid, nama: s.nama, role: s.role, demo: !!x?.demo, foto: fileUrl(x?.foto_path) })),
      branch: {
        ...branch,
        hargaMurni: branch.harga_murni,
        hargaUpdatedAt: branch.harga_updated_at,
        googleReviewUrl: branch.google_review_url,
        hargaWilayahKarat: branch.harga_wilayah_karat,
        hargaWilayahBeli: branch.harga_wilayah_beli,
        hargaTabel: await tabelCabang(branch),
      },
      harga: hargaStatus(),
      hargaJual: hargaJualStatus(),
      counters: counters.map((c) => ({
        id: c.id,
        nama: c.nama,
        displayToken: c.display_token,
        activeTxId: c.active_tx_id,
        scaleRoi: c.scale_roi,
        airRoi: c.air_roi,
        agentOnline: edgeOnline(c.id) || room(c.id).deviceCams.size > 0,
      })),
      scaleOcr: env.aiEnabled,
      waGateway: waEnabled(),
      idv: idvEnabled(),
    };
  });

  app.put('/api/branch/harga', async (req) => {
    const s = staffOf(req);
    if (!isAdmin(s.role) && !PERAN_HARGA_MANUAL.includes(s.role)) throw new HttpError(403, 'Anda tidak berhak mengubah harga');
    if (hargaApiEnabled()) throw bad('Harga mengikuti api-harga Raja Emas — ubah harga produk store ini di menu Harga, atau pilih wilayah cabang');
    const { hargaMurni } = req.body as { hargaMurni: number };
    if (!Number.isInteger(hargaMurni) || hargaMurni < 100_000) throw bad('Harga tidak valid');
    const lama = await one('SELECT harga_murni FROM branches WHERE id = $1', [s.branchId]);
    await q('UPDATE branches SET harga_murni = $1, harga_updated_at = now() WHERE id = $2', [hargaMurni, s.branchId]);
    await audit(null, s.nama, 'harga.update', { branchId: s.branchId, role: s.role, staffId: s.sid, dari: lama?.harga_murni == null ? null : Number(lama.harga_murni), hargaMurni });
    return { ok: true };
  });

  // ---------- Harga manual store: CS / Head Store change one price for their own store only ----------
  // The store's LM sell-price list (Beli), central prices with the store's manual prices put in.
  app.get('/api/branch/harga-lm', async (req) => {
    const s = staffOf(req);
    return { hargaJual: await hargaJualCabang(s.branchId), status: hargaJualStatus() };
  });

  // tabel karat / lm (Jual: Raja Emas buys, Rp/gram) or jual (Beli: LM sold to the customer, Rp per keping, produk = SKU).
  // harga null (or equal to the central price) = back to the central price. Holds until the center changes that price.
  app.put('/api/branch/harga-manual', async (req) => {
    const s = staffOf(req);
    if (!PERAN_HARGA_MANUAL.includes(s.role)) throw new HttpError(403, 'Hanya CS dan Head Store yang bisa mengubah harga store-nya');
    const b = (req.body ?? {}) as { tabel?: string; produk?: string; harga?: number | null };
    const tabel = b.tabel as TabelManual;
    if (!TABEL_MANUAL.includes(tabel)) throw bad('Tabel harga tidak dikenal');
    const produk = String(b.produk ?? '').trim();
    if (!produk) throw bad('Pilih produk');
    const branch = await one('SELECT id, nama, harga_wilayah_karat, harga_wilayah_beli FROM branches WHERE id = $1', [s.branchId]);
    if (!branch) throw new HttpError(404, 'Cabang tidak ditemukan');
    if (tabel !== 'jual' && !hargaApiEnabled()) throw bad('Harga beli diatur manual per cabang — ubah Harga emas murni');
    const pusat = hargaPusat(tabel, produk, tabel === 'jual' ? null : branchTable(branch), tabel === 'jual' ? hargaJual() : null);
    if (pusat == null) throw bad(`${produk} tidak ada di daftar ${NAMA_TABEL[tabel]} pusat untuk cabang ini`);
    const ada = (await manualCabang(s.branchId)).find((r) => r.tabel === tabel && r.produk === produk && r.harga_pusat === pusat);
    const dari = ada?.harga ?? pusat;
    const harga = b.harga == null ? null : Number(b.harga);
    if (harga != null && (!Number.isInteger(harga) || harga <= 0)) throw bad('Harga tidak valid');
    if (harga != null && (harga < pusat * BATAS_HARGA_MANUAL || harga > pusat / BATAS_HARGA_MANUAL))
      throw bad(`Harga terlalu jauh dari harga pusat (Rp ${pusat.toLocaleString('id-ID')}) — periksa jumlah digitnya`);
    const ke = harga ?? pusat;
    if (harga == null || harga === pusat) {
      await q('DELETE FROM harga_manual WHERE branch_id = $1 AND tabel = $2 AND produk = $3', [s.branchId, tabel, produk]);
    } else {
      await q(
        `INSERT INTO harga_manual (branch_id, tabel, produk, harga, harga_pusat, oleh, oleh_id) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (branch_id, tabel, produk) DO UPDATE SET harga = EXCLUDED.harga, harga_pusat = EXCLUDED.harga_pusat,
           oleh = EXCLUDED.oleh, oleh_id = EXCLUDED.oleh_id, at = now()`,
        [s.branchId, tabel, produk, harga, pusat, s.nama, s.sid],
      );
    }
    if (dari !== ke || ada)
      await audit(null, s.nama, harga == null || harga === pusat ? 'harga.manual.reset' : 'harga.manual', {
        branchId: s.branchId,
        cabang: branch.nama,
        role: s.role,
        staffId: s.sid,
        tabel,
        produk,
        dari,
        ke,
        pusat,
      });
    if (tabel === 'karat' && produk === 'K24*') await syncHargaMurni(s.branchId);
    return { ok: true, harga: ke, pusat, manual: ke !== pusat };
  });

  // Which price regions this branch uses (IDs are per table: the two tables split regions differently).
  app.put('/api/branch/harga-wilayah', async (req) => {
    const s = staffOf(req);
    if (!isAdmin(s.role)) throw new HttpError(403, 'Khusus admin');
    const b = (req.body ?? {}) as { karat?: string; beli?: string };
    const st = hargaStatus();
    if (!st.wilayah.karat.some((w) => w.id === b.karat)) throw bad('Wilayah tabel Harga per Karat tidak dikenal');
    if (!st.wilayah.beli.some((w) => w.id === b.beli)) throw bad('Wilayah tabel Harga Kami Beli tidak dikenal');
    await q('UPDATE branches SET harga_wilayah_karat = $1, harga_wilayah_beli = $2 WHERE id = $3', [b.karat, b.beli, s.branchId]);
    await syncHargaMurni(s.branchId);
    await audit(null, s.nama, 'branch.harga_wilayah', { karat: b.karat, beli: b.beli });
    return { ok: true };
  });

  app.put('/api/branch/google-review-url', async (req) => {
    const s = staffOf(req);
    if (!isAdmin(s.role)) throw new HttpError(403, 'Khusus admin');
    const url = String((req.body as any)?.url ?? '').trim();
    if (url && !/^https:\/\/\S+$/.test(url)) throw bad('Link harus diawali https://');
    await q('UPDATE branches SET google_review_url = $1, google_place_id = NULL, google_place_nama = NULL, google_place_alamat = NULL WHERE id = $2', [url || null, s.branchId]);
    await audit(null, s.nama, 'branch.google_review_url', { url });
    return { ok: true };
  });
}
