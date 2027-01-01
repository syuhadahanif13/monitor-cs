// Tablet pelanggan: pemasangan ke akun CS dan layar pelanggan.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import crypto from 'node:crypto';
import {
  type BankValidasi,
  type RekeningBayar,
  type MetodeBayar,
  isMetodeBayar,
  bolehSplitBill,
  finalPhase,
  totalTx,
  type Transaction,
  teksPembatalan,
  kurangSerial,
  ALASAN_TOLAK_BONGKAR,
  perluBongkar,
  siapTanyaBongkar,
  kadarAcuan,
  labelAcuan,
  cekSurvei,
  nilaiEmasTx,
  perluMeterai,
  type SurveiLayanan,
  BATAS_TUNAI,
  BERKAS_LABEL,
  berkasKurang,
  lewatBatasTunai,
  rupiah,
  tglLahirKurang,
  jualHanyaTunai,
  SURAT_PEMBELIAN_OPTIONS,
  jenisAlur,
} from '@rajaemas/shared';
import { audit, one, pool, q, urutCounter } from '../db.ts';
import { randomToken, issueStaffToken, notaSlug, type StaffSession } from '../auth.ts';
import { saveFile, fileUrl, kompres, kirimFilePribadi } from '../storage.ts';
import { publishTx } from '../realtime.ts';
import { bankValEnabled, listBanks } from '../bankval.ts';
import { antreMeterai } from '../meterai.ts';
import { putuskanKedaluwarsa } from './konfirmasiharga.ts';
import { cleanOwnership, createDocument, kepemilikanContent, pembelianContent, persetujuanContent } from '../documents.ts';
import {
  HttpError,
  MISMATCH,
  NO_ANSWER,
  autoWhatsApp,
  bad,
  bankCheckFor,
  bankChecks,
  batalkan,
  cleanAlasan,
  counterForDisplay,
  counterForStaff,
  decodeUpload,
  needsRecheck,
  reconnectEdges,
  resolveBankCode,
  signer,
  staffOf,
  txForDisplay,
  tugaskanCounter,
} from './bersama.ts';

export async function tabletRoutes(app: FastifyInstance) {
  // ---------- Tablet pelanggan milik akun CS ----------
  // CS masuk di tablet, memilih cabang (semua cabang) lalu counter. Tablet terikat ke akun CS itu:
  // satu tablet per akun dan satu tablet per counter. Konsol CS mengikuti counter tablet-nya, dan bila
  // tablet berada di cabang lain, CS bertugas di cabang itu (hak CS saja). Sesi petugas tidak disimpan di tablet.
  async function staffRow(s: StaffSession) {
    const r = await one('SELECT id, nama, role, branch_id, active FROM staff WHERE id = $1', [s.sid]);
    if (!r || !r.active) throw new HttpError(401, 'Akun nonaktif — hubungi admin');
    return r;
  }

  app.get('/api/tablet/branches', async (req) => {
    const s = staffOf(req);
    const me = await staffRow(s);
    const branches = await q('SELECT id, kode, nama FROM branches WHERE NOT gudang ORDER BY nama');
    return { staff: { nama: me.nama }, home: me.branch_id, branches };
  });

  /**
   * Counter assignment (counter_tugas): a CS pairing a tablet at a counter takes that counter, replacing the Head
   * Store's assignment (its own at another counter, or another CS's at this one).
   */
  async function ambilTugas(me: { id: string; nama: string; role?: string }, c: { id: string; nama: string; branch_id: string }) {
    const r = await q(
      'SELECT tg.staff_id, tg.counter_id, st.nama AS cs FROM counter_tugas tg JOIN staff st ON st.id = tg.staff_id WHERE st.active AND (tg.staff_id = $1 OR tg.counter_id = $2)',
      [me.id, c.id],
    );
    if (!r.length || (r.length === 1 && r[0].staff_id === me.id && r[0].counter_id === c.id)) return;
    // only CS accounts take a counter; others (Head Store, admin) still leave another CS's counter alone
    const lain = r.find((x) => x.staff_id !== me.id);
    if (me.role !== 'cs' && lain) throw bad(`${c.nama} ditugaskan untuk ${lain.cs} — minta Head Store mengubah penugasan`);
    if (me.role !== 'cs') return;
    await tugaskanCounter({ cs: me, counterId: c.id, branchId: c.branch_id, oleh: `${me.nama} (CS)`, aksi: 'cs.tugas_counter' });
  }

  app.get('/api/tablet/counters', async (req) => {
    const s = staffOf(req);
    const me = await staffRow(s);
    const branchId = String((req.query as { branchId?: string }).branchId || me.branch_id);
    const branch = await one('SELECT id, nama FROM branches WHERE id = $1', [branchId]);
    if (!branch) throw new HttpError(404, 'Cabang tidak ditemukan');
    const counters = await q(
      `SELECT c.id, c.nama, c.active_tx_id, st.nama AS tablet_cs, st.id AS tablet_staff, ts.nama AS tugas_cs, ts.id AS tugas_staff
         FROM counters c LEFT JOIN tablets t ON t.counter_id = c.id LEFT JOIN staff st ON st.id = t.staff_id
         LEFT JOIN counter_tugas tg ON tg.counter_id = c.id LEFT JOIN staff ts ON ts.id = tg.staff_id AND ts.active
        WHERE c.branch_id = $1 ORDER BY ${urutCounter('c.nama')}`,
      [branchId],
    );
    return {
      staff: { nama: me.nama, role: me.role },
      branch: { id: branch.id, nama: branch.nama },
      counters: counters.map((c) => ({
        id: c.id,
        nama: c.nama,
        melayani: !!c.active_tx_id,
        tablet: c.tablet_staff ? { cs: c.tablet_cs, milikSaya: c.tablet_staff === me.id } : null,
        // assigned by the Head Store: only this CS can pair here (untukSaya: the tablet sign-in goes straight to it)
        tugas: c.tugas_staff ? { cs: c.tugas_cs, untukSaya: c.tugas_staff === me.id } : null,
      })),
    };
  });

  /** Ties a tablet to a CS account and a counter (the account's old tablet and the counter's tablet are released). */
  async function pairTablet(me: { id: string; nama: string; role?: string }, counterId: string, via: 'login' | 'qr') {
    const c = await one('SELECT c.id, c.nama, b.id AS branch_id, b.nama AS branch_nama FROM counters c JOIN branches b ON b.id = c.branch_id WHERE c.id = $1', [
      String(counterId ?? ''),
    ]);
    if (!c) throw new HttpError(404, 'Counter tidak ditemukan');
    await ambilTugas(me, c);
    const token = randomToken();
    const client = await pool.connect();
    let replaced: string | null = null;
    try {
      await client.query('BEGIN');
      // Tablet lama akun ini dan tablet lain di counter ini dilepas (kembali ke layar masuk).
      const old = await client.query('DELETE FROM tablets WHERE staff_id = $1 OR counter_id = $2 RETURNING staff_id', [me.id, c.id]);
      replaced = old.rows.find((r) => r.staff_id !== me.id)?.staff_id ?? null;
      await client.query('INSERT INTO tablets (token, staff_id, counter_id) VALUES ($1,$2,$3)', [token, me.id, c.id]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    await audit(null, me.nama, 'tablet.pair', { counterId: c.id, counter: c.nama, branch: c.branch_nama, menggantikanTabletCs: replaced, via });
    // Edges signed in with these accounts follow (or lose) the tablet's counter.
    reconnectEdges(me.id, 'counter berubah');
    reconnectEdges(replaced, 'tablet dipindah');
    return { displayToken: token, counter: c.nama, branch: c.branch_nama, cs: me.nama };
  }

  app.post('/api/tablet/pair', async (req) => {
    const s = staffOf(req);
    const me = await staffRow(s);
    const { counterId } = (req.body ?? {}) as { counterId?: string };
    return pairTablet(me, String(counterId ?? ''), 'login');
  });

  // QR pairing. The CS app (console) asks for a one-time code for a counter of its branch and shows it
  // as a QR; the customer tablet scans it and is tied to that CS + counter without anyone typing a PIN.
  const PAIR_TTL_MS = 3 * 60_000;
  const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
  app.post('/api/staff/pair-code', async (req) => {
    const s = staffOf(req);
    const me = await staffRow(s);
    const { counterId } = (req.body ?? {}) as { counterId?: string };
    const c = await counterForStaff(s, String(counterId ?? ''));
    await q('DELETE FROM tablet_pair_codes WHERE staff_id = $1 OR expires_at < now() - interval \'1 day\'', [me.id]);
    const code = Array.from(crypto.randomBytes(10), (b) => PAIR_ALPHABET[b % PAIR_ALPHABET.length]).join('');
    const expires = new Date(Date.now() + PAIR_TTL_MS);
    await q('INSERT INTO tablet_pair_codes (code, staff_id, counter_id, expires_at) VALUES ($1,$2,$3,$4)', [code, me.id, c.id, expires]);
    return { code, counter: c.nama, expiresAt: expires.toISOString() };
  });

  // CS app: has my QR been scanned yet? (the dialog closes itself when the tablet is paired)
  app.get('/api/staff/pair-code/:code', async (req) => {
    const s = staffOf(req);
    const r = await one('SELECT used_at, expires_at FROM tablet_pair_codes WHERE code = $1 AND staff_id = $2', [(req.params as any).code, s.sid]);
    if (!r) throw new HttpError(404, 'Kode tidak ditemukan');
    return { used: !!r.used_at, expired: !r.used_at && r.expires_at < new Date() };
  });

  // Tablet (no login): exchange a scanned code for its display token. One use, 3 minutes.
  app.post('/api/tablet/pair-code', async (req) => {
    const raw = String((req.body as any)?.code ?? '').trim();
    // the QR holds a link …/tablet?pasang=CODE; a bare code works too
    const code = (/[?&]pasang=([A-Z0-9]+)/i.exec(raw)?.[1] ?? raw).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length < 6) throw bad('QR tidak dikenali — pindai QR "Pasang tablet" dari aplikasi CS');
    const row = await one(
      `UPDATE tablet_pair_codes SET used_at = now() WHERE code = $1 AND used_at IS NULL AND expires_at > now()
        RETURNING staff_id, counter_id`,
      [code],
    );
    if (!row) throw bad('QR sudah kedaluwarsa atau sudah dipakai — buat QR baru di aplikasi CS');
    const me = await one('SELECT id, nama, role, active FROM staff WHERE id = $1', [row.staff_id]);
    if (!me?.active) throw new HttpError(401, 'Akun CS nonaktif');
    return pairTablet(me, row.counter_id, 'qr');
  });

  // CS picks its own counter in the console (replacing the Head Store's assignment); null releases it.
  app.put('/api/staff/counter', async (req) => {
    const s = staffOf(req);
    if (s.role !== 'cs') throw new HttpError(403, 'Hanya akun CS yang memilih counter sendiri');
    const me = await staffRow(s);
    const { counterId } = (req.body ?? {}) as { counterId?: string | null };
    if (counterId == null || counterId === '') {
      const r = await one('DELETE FROM counter_tugas tg USING counters c WHERE tg.staff_id = $1 AND c.id = tg.counter_id RETURNING c.id, c.nama, tg.oleh', [me.id]);
      if (r) await audit(null, `${me.nama} (CS)`, 'cs.tugas_lepas', { staffId: me.id, cs: me.nama, counterId: r.id, counter: r.nama, tugasSebelumnyaOleh: r.oleh });
      return { ok: true };
    }
    const c = await counterForStaff(s, String(counterId));
    return tugaskanCounter({ cs: me, counterId: c.id, branchId: s.branchId, oleh: `${me.nama} (CS)`, aksi: 'cs.tugas_counter' });
  });

  // Konsol: tablet milik akun ini. Bila sesi belum sesuai cabang tablet, server memberi sesi baru:
  // di cabang tablet; hak admin hanya di cabang asal akun.
  app.get('/api/staff/tablet', async (req) => {
    const s = staffOf(req);
    const me = await staffRow(s);
    const t = await one(
      `SELECT c.id AS counter_id, c.nama AS counter, b.id AS branch_id, b.nama AS branch
         FROM tablets t JOIN counters c ON c.id = t.counter_id JOIN branches b ON b.id = c.branch_id WHERE t.staff_id = $1`,
      [me.id],
    );
    // Admin pusat tanpa tablet tetap di cabang yang sedang dipilihnya.
    const branchId = t?.branch_id ?? (me.role === 'superadmin' ? s.branchId : me.branch_id);
    const role = me.role === 'superadmin' ? 'superadmin' : branchId === me.branch_id ? me.role : 'cs';
    const token = branchId !== s.branchId || role !== s.role ? issueStaffToken({ sid: me.id, branchId, nama: me.nama, role }) : undefined;
    // Counter the Head Store assigned this CS to: the console uses it while the account has no tablet yet.
    const tugas = await one(
      'SELECT c.id, c.nama, c.branch_id FROM counter_tugas tg JOIN counters c ON c.id = tg.counter_id WHERE tg.staff_id = $1',
      [me.id],
    );
    return {
      tablet: t ? { counterId: t.counter_id, counter: t.counter, branchId: t.branch_id, branch: t.branch } : null,
      tugas: tugas ? { counterId: tugas.id as string, counter: tugas.nama as string, branchId: tugas.branch_id as string } : null,
      diLuarCabang: me.role !== 'superadmin' && branchId !== me.branch_id,
      token,
    };
  });

  // Tablet memeriksa apakah pasangannya masih berlaku (dipasang ulang, akun nonaktif, counter dihapus).
  app.get('/api/display/:token/info', async (req) => {
    const { token } = req.params as { token: string };
    const t = await one(
      `SELECT c.nama AS counter, b.nama AS branch, st.nama AS cs, st.foto_path AS cs_foto, st.active
         FROM tablets t JOIN counters c ON c.id = t.counter_id JOIN branches b ON b.id = c.branch_id JOIN staff st ON st.id = t.staff_id
        WHERE t.token = $1`,
      [token],
    );
    if (t) {
      if (!t.active) throw new HttpError(404, 'Akun CS tablet ini nonaktif');
      return { counter: t.counter, branch: t.branch, cs: t.cs, csFoto: fileUrl(t.cs_foto) };
    }
    const c = await one('SELECT c.nama, b.nama AS branch_nama FROM counters c JOIN branches b ON b.id = c.branch_id WHERE c.display_token = $1', [token]);
    if (!c) throw new HttpError(404, 'Tablet tidak dikenal');
    return { counter: c.nama, branch: c.branch_nama, cs: null, csFoto: null };
  });

  // Tablet: "Keluar / ganti akun CS" (ganti shift). Pasangan tablet dilepas; tablet kembali ke layar masuk.
  // Ditolak selama counter masih melayani transaksi, agar pelanggan tidak tertinggal di tengah proses.
  app.post('/api/display/:token/logout', async (req) => {
    const { token } = req.params as { token: string };
    const t = await one(
      `SELECT t.staff_id, st.nama AS cs, c.id AS counter_id, c.nama AS counter, c.active_tx_id, b.nama AS branch
         FROM tablets t JOIN counters c ON c.id = t.counter_id JOIN branches b ON b.id = c.branch_id JOIN staff st ON st.id = t.staff_id
        WHERE t.token = $1`,
      [token],
    );
    if (!t) throw new HttpError(404, 'Tablet tidak dikenal');
    if (t.active_tx_id) throw new HttpError(409, 'Counter ini masih melayani transaksi — selesaikan dulu sebelum keluar');
    await q('DELETE FROM tablets WHERE token = $1', [token]);
    await audit(null, t.cs, 'tablet.logout', { counterId: t.counter_id, counter: t.counter, branch: t.branch });
    reconnectEdges(t.staff_id, 'tablet keluar');
    return { ok: true };
  });

  // Promos for this tablet's branch, today (Jakarta date): ?tempat=selesai (default) after a finished transaction,
  // before the Maps page; ?tempat=tunggu full screen while the Head Store validates.
  app.get('/api/display/:token/promo', async (req) => {
    const { token } = req.params as { token: string };
    const tempat = (req.query as any)?.tempat === 'tunggu' ? 'tunggu' : 'selesai';
    const c = await one(
      `SELECT c.branch_id FROM counters c WHERE c.display_token = $1
        UNION ALL SELECT c.branch_id FROM tablets t JOIN counters c ON c.id = t.counter_id WHERE t.token = $1 LIMIT 1`,
      [token],
    );
    if (!c) throw new HttpError(404, 'Tablet tidak dikenal');
    const rows = await q(
      `SELECT * FROM promo
        WHERE aktif AND gambar_path IS NOT NULL AND tempat = $2 AND (cardinality(cabang_ids) = 0 OR $1 = ANY(cabang_ids))
          AND (mulai IS NULL OR mulai <= (now() AT TIME ZONE 'Asia/Jakarta')::date)
          AND (selesai IS NULL OR selesai >= (now() AT TIME ZONE 'Asia/Jakarta')::date)
        ORDER BY created_at DESC LIMIT ${tempat === 'tunggu' ? 20 : 5}`,
      [c.branch_id, tempat],
    );
    return rows.map(({ id, judul, teks, gambar_path, tautan, durasi }) => ({ id, judul, teks, gambarUrl: fileUrl(gambar_path), tautan, durasi }));
  });

  // ---------- Customer tablet ----------
  // Front-camera photo from the customer tablet: one per transaction now on its counter (QA: one photo, not one per
  // step). Nothing is shown to the customer; once a transaction has its photo, further ones are ignored. The tablet
  // keeps trying until this answers ok; the CS console warns while a transaction still has none (fotoTablet).
  app.post('/api/display/:token/foto', { bodyLimit: 4 * 1024 * 1024 }, async (req) => {
    const { token } = req.params as { token: string };
    const c = await counterForDisplay(token);
    if (!c) throw new HttpError(404, 'Tablet tidak dikenal');
    const b = (req.body ?? {}) as { txId?: string; tahap?: string; foto?: string };
    if (!c.active_tx_id || b.txId !== c.active_tx_id) return { ok: false };
    if (!b.tahap || !/^[a-z_:]{2,60}$/.test(b.tahap) || !b.foto) throw bad('Foto tidak lengkap');
    const ada = await one('SELECT 1 FROM tablet_foto WHERE tx_id = $1', [c.active_tx_id]);
    if (ada) return { ok: true };
    const img = decodeUpload(b.foto, false);
    const k = await kompres('tablet', img.buf, img.ext);
    const path = await saveFile('tablet', k.buf, k.ext, true);
    await q(
      `INSERT INTO tablet_foto (tx_id, branch_id, counter_id, tahap, path, bytes) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tx_id, tahap) DO NOTHING`,
      [c.active_tx_id, c.branch_id, c.id, b.tahap, path, k.buf.length],
    );
    // the CS console's "no photo yet" warning goes away; the photo is stored even if this update fails
    await publishTx(c.id).catch((e) => req.log.warn(e, 'publishTx setelah foto tablet'));
    return { ok: true };
  });

  // Tablet photos: the branch admin, or admin pusat (superadmin) for every branch.
  const fotoTabletOf = (req: FastifyRequest) => {
    const s = staffOf(req);
    if (s.role !== 'admin' && s.role !== 'superadmin') throw new HttpError(403, 'Khusus admin');
    return s;
  };
  app.get('/api/tx/:id/foto-tablet', async (req) => {
    const s = fotoTabletOf(req);
    const { id } = req.params as { id: string };
    const t = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT branch_id FROM transactions WHERE id = $1', [id]) : null;
    if (!t || (s.role !== 'superadmin' && t.branch_id !== s.branchId)) throw new HttpError(404, 'Transaksi tidak ditemukan');
    const rows = await q('SELECT id, tahap, bytes, created_at FROM tablet_foto WHERE tx_id = $1 ORDER BY created_at', [id]);
    return rows.map((r) => ({ ...r, url: `/api/foto-tablet/${r.id}` }));
  });
  app.get('/api/foto-tablet/:id', async (req, reply) => {
    const s = fotoTabletOf(req);
    const { id } = req.params as { id: string };
    const f = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT branch_id, path, tx_id FROM tablet_foto WHERE id = $1', [id]) : null;
    if (!f || (s.role !== 'superadmin' && f.branch_id !== s.branchId)) throw new HttpError(404, 'Foto tidak ditemukan');
    await audit(f.tx_id, s.nama, 'foto_tablet.buka', { id });
    return kirimFilePribadi(req, reply, f.path);
  });

  // Jewellery after XRF 1: the customer answers on the tablet whether the piece may be taken apart (XRF 2 and the
  // water scale follow). Asked again for every jewellery item. "Tidak" on one item while others remain gives only that
  // item back (it leaves the transaction); "Tidak" on the last item ends the transaction: tidak jadi, ALASAN_TOLAK_BONGKAR.
  app.post('/api/display/:token/bongkar', async (req) => {
    const { token } = req.params as { token: string };
    const { counter, tx } = await txForDisplay(token);
    const b = (req.body ?? {}) as { itemId?: string; setuju?: boolean };
    const it = tx.items.find((x) => x.id === b.itemId);
    if (!it || !perluBongkar(jenisAlur(it), 'awal')) throw bad('Barang tidak memerlukan persetujuan bongkar');
    if (tx.step !== 'welcome' && tx.step !== 'cek') throw bad('Pemeriksaan awal sudah ditutup');
    if (it.awal.bongkar) throw bad('Persetujuan bongkar barang ini sudah dijawab');
    if (!siapTanyaBongkar(it.awal)) throw bad('Uji XRF pertama barang ini belum selesai');
    const at = new Date().toISOString();
    if (b.setuju === true) {
      // The XRF 1 kadar of the provisional offer stays on record for the customer (XRF 1 column). A measurement CS
      // chose for XRF 1 only served that offer: the kadar for the price is chosen again after XRF 2 and the water scale.
      const k1 = kadarAcuan(it.awal);
      const kadar1 = k1 != null ? { kadar: k1, label: labelAcuan(it.awal) } : null;
      const r = await q(`UPDATE items SET awal_bongkar = $1, awal_acuan = NULL WHERE id = $2 AND awal_bongkar IS NULL RETURNING id`, [
        JSON.stringify({ status: 'setuju', at, kadar1 }),
        it.id,
      ]);
      if (!r.length) throw bad('Persetujuan bongkar barang ini sudah dijawab');
      await audit(tx.id, 'pelanggan', 'item.bongkar', { itemId: it.id, no: it.no, status: 'setuju', kadar1, acuanSebelumnya: it.awal.acuan ?? null });
    } else if (b.setuju === false && tx.items.length > 1) {
      // Another item is still in the transaction: only this piece goes back to the customer, the rest continue.
      // The question is asked again for each jewellery item, so a customer can stop at the second or a later one.
      const r = await q(
        `DELETE FROM items WHERE id = $1 AND awal_bongkar IS NULL AND (SELECT count(*) FROM items WHERE tx_id = $2) > 1
         RETURNING no, jenis, nama, awal_berat`,
        [it.id, tx.id],
      );
      if (!r.length) throw bad('Persetujuan bongkar barang ini sudah dijawab');
      const k1 = kadarAcuan(it.awal);
      await audit(tx.id, 'pelanggan', 'item.bongkar', {
        itemId: it.id,
        no: it.no,
        status: 'tolak',
        dikembalikan: true,
        barang: { jenis: it.jenis, nama: it.nama ?? null, berat: it.awal.berat, kadar1: k1 ?? null },
      });
    } else if (b.setuju === false) {
      await q(`UPDATE items SET awal_bongkar = $1 WHERE id = $2 AND awal_bongkar IS NULL`, [JSON.stringify({ status: 'tolak', at }), it.id]);
      const alasan = { kode: ALASAN_TOLAK_BONGKAR.kode, alasan: ALASAN_TOLAK_BONGKAR.label, catatan: `Barang ${it.no}${it.nama ? ` (${it.nama})` : ''}` };
      const batal = await batalkan(tx, alasan, 'pelanggan', null);
      await audit(tx.id, 'pelanggan', 'item.bongkar', { itemId: it.id, no: it.no, status: 'tolak' });
      await audit(tx.id, 'pelanggan', 'tx.decline', { ...batal, alasan: teksPembatalan(batal) });
    } else throw bad('Jawaban tidak dikenal');
    await publishTx(counter.id);
    return { ok: true };
  });

  app.post('/api/display/:token/survey', async (req) => {
    const { token } = req.params as { token: string };
    const { counter, tx } = await txForDisplay(token);
    const b = req.body as { sumber?: string; kepemilikan?: string; jumlah?: number; suratPembelian?: string };
    const survey = {
      sumber: b.sumber ? String(b.sumber).slice(0, 60) : undefined,
      kepemilikan: b.kepemilikan ? String(b.kepemilikan).slice(0, 60) : undefined,
      jumlah: b.jumlah ? Math.max(1, Math.min(50, Math.floor(Number(b.jumlah)))) : undefined,
      suratPembelian: SURAT_PEMBELIAN_OPTIONS.includes(String(b.suratPembelian)) ? String(b.suratPembelian) : undefined,
    };
    await q('UPDATE transactions SET survey = $1 WHERE id = $2', [JSON.stringify(survey), tx.id]);
    await publishTx(counter.id);
    return { ok: true };
  });

  // Whose gold it is, chosen on the tablet before the letter: "not mine" makes the console ask for the Surat Kuasa.
  app.post('/api/display/:token/milik', async (req) => {
    const { token } = req.params as { token: string };
    const { counter, tx } = await txForDisplay(token);
    if (tx.jenis !== 'jual' || tx.step !== 'persetujuan' || tx.approvedAt) throw bad('Bukan tahap persetujuan');
    const pribadi = (req.body as { pribadi?: unknown } | null)?.pribadi;
    if (typeof pribadi !== 'boolean') throw bad('Pilih status kepemilikan emas');
    if (pribadi === tx.milikPribadi) return { ok: true };
    await q('UPDATE transactions SET milik_pribadi = $2 WHERE id = $1', [tx.id, pribadi]);
    await audit(tx.id, 'pelanggan', 'tx.milik', { dari: tx.milikPribadi ?? null, pribadi });
    await publishTx(counter.id);
    return { ok: true };
  });

  app.post('/api/display/:token/approve', async (req) => {
    const { token } = req.params as { token: string };
    const { counter, tx } = await txForDisplay(token);
    if (tx.konfirmasiHarga?.status === 'menunggu' && !(await putuskanKedaluwarsa(tx.id)).length)
      throw bad('Harga emas baru saja berubah: mohon tunggu petugas mengonfirmasi harga');
    if (tx.step !== 'persetujuan') throw bad('Bukan tahap persetujuan');
    const { setuju, kepemilikan, signature, pernyataan, metode } = req.body as {
      setuju: boolean;
      kepemilikan?: unknown;
      signature?: string;
      pernyataan?: boolean;
      metode?: MetodeBayar;
    };
    if (tx.jenis === 'beli') {
      const total = totalTx(tx, 'final');
      if (setuju) {
        // CS chose the method (and the split plan) at Persetujuan; the tablet only shows it. An older tablet that still
        // sends its own choice is accepted only while CS has chosen nothing.
        const dipilih = tx.pembayaran?.metode ? tx.pembayaran : isMetodeBayar(metode) && metode !== 'bagi' ? { metode } : null;
        if (!dipilih) throw bad('Petugas belum memilih metode pembayaran');
        if (!pernyataan) throw bad('Centang pernyataan pembelian');
        // PO: no serial numbers yet — they are entered when the bars arrive and are picked up
        if (!tx.beli.length || (!tx.po && tx.beli.some(kurangSerial))) throw bad('Daftar logam mulia belum lengkap');
        if (tx.po && !tx.po.estimasi) throw bad('Perkiraan tanggal tiba PO belum diisi petugas');
        const m = /^data:image\/png;base64,(.+)$/.exec(signature ?? '');
        if (!m) throw bad('Tanda tangan wajib');
        const doc = await createDocument(tx.id, pembelianContent(tx, dipilih.metode), Buffer.from(m[1], 'base64'), signer(req)).catch((e) => {
          throw bad(e.message);
        });
        await q(
          `UPDATE transactions SET approved_at = now(), signature_path = $1, total = $2, pembayaran = $3,
                  step = 'pembayaran', status = 'menunggu_pembayaran' WHERE id = $4 AND status = 'aktif'`,
          [doc.signaturePath, total, JSON.stringify(dipilih), tx.id],
        );
        await audit(tx.id, 'pelanggan', 'tx.approve', { total, spb: doc.no, metode: dipilih.metode, ...(tx.po ? { po: true, estimasi: tx.po.estimasi } : {}), ...(dipilih.metode === 'bagi' ? { bagian: tx.pembayaran?.bagian } : {}), keping: tx.beli.map((b) => ({ sku: b.sku, serial: b.serial, harga: b.harga })) });
      } else {
        const b = await batalkan(tx, cleanAlasan(tx.jenis, req.body, false), 'pelanggan', null);
        await audit(tx.id, 'pelanggan', 'tx.decline', { ...b, alasan: teksPembatalan(b), total });
      }
      await publishTx(counter.id);
      return { ok: true, notaUrl: setuju ? `/nota/${notaSlug(tx.id)}` : undefined };
    }
    if (setuju) {
      if (tx.approvedAt) throw bad('Estimasi sudah disetujui');
      // Agreeing to sell = signing the Surat Keterangan Kepemilikan Emas.
      let own;
      try {
        own = cleanOwnership(kepemilikan);
      } catch (e: any) {
        throw bad(e.message);
      }
      if (tglLahirKurang(tx)) throw bad('Petugas belum mengisi tanggal lahir Anda');
      const pribadi = own.status === 'Milik sendiri';
      const kurang = berkasKurang(tx, pribadi);
      if (kurang.length) throw bad(`Petugas belum mengunggah ${kurang.map((j) => BERKAS_LABEL[j]).join(' dan ')}`);
      if (!pernyataan) throw bad('Centang pernyataan kepemilikan');
      const m = /^data:image\/png;base64,(.+)$/.exec(signature ?? '');
      if (!m) throw bad('Tanda tangan wajib');
      const doc = await createDocument(tx.id, kepemilikanContent(tx, own), Buffer.from(m[1], 'base64'), signer(req)).catch((e) => {
        throw bad(e.message);
      });
      await q('UPDATE transactions SET approved_at = now(), milik_pribadi = $2 WHERE id = $1', [tx.id, pribadi]);
      await audit(tx.id, 'pelanggan', 'tx.approve', { estimasi: totalTx(tx, 'awal'), skk: doc.no, kepemilikan: own });
      // E-meterai in the background; a problem there never stops the sale. Below BATAS_METERAI the letter needs
      // none (looked at again with the final value when the CS signs the nota).
      if (perluMeterai(nilaiEmasTx(tx, 'awal')) && !tx.meteraiKertas) await antreMeterai(tx, doc).catch((e) => req.log.error(e, 'antrean e-meterai'));
    } else {
      const b = await batalkan(tx, cleanAlasan(tx.jenis, req.body, false), 'pelanggan', null);
      await audit(tx.id, 'pelanggan', 'tx.decline', { ...b, alasan: teksPembatalan(b), estimasi: totalTx(tx, 'awal') });
    }
    await publishTx(counter.id);
    return { ok: true };
  });

  // Banks the tablet can check (the "Lainnya" list) — provider list, cached.
  app.get('/api/display/:token/banks', async (req) => {
    const { token } = req.params as { token: string };
    await txForDisplay(token);
    if (!bankValEnabled()) return { enabled: false, banks: [] };
    const banks = await listBanks().catch(() => []);
    return { enabled: true, banks };
  });

  // Customer checks the payout account before signing: holder must match the KTP name.
  app.post('/api/display/:token/check-bank', async (req) => {
    const { token } = req.params as { token: string };
    const { tx } = await txForDisplay(token);
    if (tx.step !== 'tinjau') throw bad('Bukan tahap tinjau');
    const b = (req.body ?? {}) as { bank?: string; bankCode?: string; norek?: string };
    const norek = String(b.norek ?? '').replace(/\D/g, '');
    if (!b.bank) throw bad('Pilih bank');
    if (norek.length < 6 || norek.length > 20) throw bad('Nomor rekening tidak valid');
    if (!bankValEnabled()) return { status: 'tidak_dicek', alasan: 'Cek rekening belum diaktifkan' };
    const code = await resolveBankCode(b.bank, b.bankCode);
    const nama = tx.customer.nama;
    const c = await bankCheckFor(tx.id, code, norek, nama);
    await audit(tx.id, 'pelanggan', 'bank.check', {
      bankCode: code,
      norek4: norek.slice(-4),
      valid: c.result?.valid ?? null,
      score: c.result?.score ?? null,
      error: c.err?.message ?? null,
    });
    if (c.result) return c.result.valid ? { status: 'cocok', score: c.result.score, namaBank: c.result.name } : { status: 'tidak_cocok', pesan: MISMATCH(nama) };
    if (needsRecheck(c)) return { status: 'tidak_cocok', pesan: NO_ANSWER };
    if (c.err && !c.err.providerDown) throw bad(c.err.message);
    return { status: 'tidak_dicek', alasan: c.err?.message ?? 'Layanan cek rekening tidak tersedia' };
  });

  app.post('/api/display/:token/finalize', { bodyLimit: 5 * 1024 * 1024 }, async (req) => {
    const { token } = req.params as { token: string };
    const { counter, tx } = await txForDisplay(token);
    if (tx.step !== 'tinjau') throw bad('Bukan tahap tinjau');
    if (tx.konfirmasiHarga?.status === 'menunggu' && !(await putuskanKedaluwarsa(tx.id)).length)
      throw bad('Harga emas baru saja berubah: mohon tunggu petugas mengonfirmasi harga');
    const b = req.body as {
      bank: string;
      bankCode?: string;
      norek: string;
      signature: string;
      setuju: boolean;
      metode?: MetodeBayar;
    };
    if (!b.setuju) throw bad('Centang persetujuan BAST');
    // Payout: transfer to the seller's own account (default) or cash at the counter.
    const metode: MetodeBayar = b.metode === 'tunai' ? 'tunai' : 'transfer';
    if (metode === 'transfer' && jualHanyaTunai(tx)) throw bad('Penjualan di bawah Rp10.000.000 dibayar tunai, tidak lewat transfer');
    // One payout account only: splitting the payout over two accounts was removed.
    const norek = String(b.norek ?? '').replace(/\D/g, '');
    if (metode === 'transfer') {
      if (!b.bank) throw bad('Pilih bank');
      if (norek.length < 6 || norek.length > 20) throw bad('Nomor rekening tidak valid');
    }
    const m = /^data:image\/png;base64,(.+)$/.exec(b.signature ?? '');
    if (!m) throw bad('Tanda tangan wajib');
    // Transfer only to the seller's own account: the bank must confirm the holder matches the KTP name.
    // Service down / quota out → accepted unchecked (validasi.status = tidak_dicek), finance checks it.
    const rekening = async (cacheId: string, bank: string, bankCodeIn: string | undefined, no: string): Promise<RekeningBayar> => {
      const nama = tx.customer.nama;
      let bankCode: string | undefined;
      let validasi: BankValidasi | undefined;
      if (bankValEnabled()) {
        bankCode = await resolveBankCode(bank, bankCodeIn);
        const c = await bankCheckFor(cacheId, bankCode, no, nama);
        if (c.result && !c.result.valid) throw bad(MISMATCH(nama));
        if (needsRecheck(c)) throw bad(NO_ANSWER);
        if (c.err && !c.err.providerDown) throw bad(c.err.message);
        validasi = c.result
          ? { status: 'cocok', score: c.result.score, namaBank: c.result.name, at: new Date(c.at).toISOString() }
          : { status: 'tidak_dicek', alasan: c.err?.message ?? null, at: new Date().toISOString() };
      } else validasi = { status: 'tidak_dicek', alasan: 'Cek rekening belum diaktifkan', at: new Date().toISOString() };
      return { bank, norek: no, atasNama: nama, ...(bankCode ? { bankCode } : {}), validasi };
    };
    const bankData: RekeningBayar | null = metode === 'transfer' ? await rekening(tx.id, b.bank, b.bankCode, norek) : null;
    // the payout account decides the bank admin fee (non-BCA transfer under Rp20 juta)
    const total = totalTx({ ...tx, bank: bankData }, 'final');
    if (metode === 'tunai' && lewatBatasTunai(total)) throw bad(`Pembayaran tunai maksimal ${rupiah(BATAS_TUNAI)} per transaksi. Pilih transfer bank.`);
    // The BAST signature signs the Surat Persetujuan Transaksi (frozen copy + hash).
    const skk = tx.documents.find((d) => d.kind === 'kepemilikan')?.no ?? null;
    const doc = await createDocument(tx.id, persetujuanContent(tx, bankData, skk, null), Buffer.from(m[1], 'base64'), signer(req)).catch((e) => {
      throw bad(e.message);
    });
    const sig = doc.signaturePath;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE transactions SET bank = $1, signature_path = $2, total = $3, step = 'headstore', pembayaran = $5,
                bank2 = NULL, split_jumlah1 = NULL, split_pihak2 = NULL, status = 'menunggu_validasi' WHERE id = $4 AND status = 'aktif'`,
        [bankData && JSON.stringify(bankData), sig, total, tx.id, JSON.stringify({ metode })],
      );
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    bankChecks.delete(tx.id);
    await audit(tx.id, 'pelanggan', 'tx.finalize', {
      total,
      metode,
      rekening: bankData?.validasi ? { status: bankData.validasi.status, score: bankData.validasi.score ?? null } : undefined,
      spt: doc.no,
      items: tx.items.map((it) => ({ no: it.no, ...finalPhase(it), xrf: undefined })),
    });
    await publishTx(counter.id);
    return { ok: true, notaUrl: `/nota/${notaSlug(tx.id)}` };
  });

  app.post('/api/display/:token/rating', async (req) => {
    const { token } = req.params as { token: string };
    const { counter, tx } = await txForDisplay(token, ['dicek', 'menunggu_validasi', 'menunggu_pembayaran', 'dibayar', 'lunas']);
    const b = req.body as { rating?: number; comment?: string; survei?: unknown };
    // the survey (Google Form questions): the service answer is the CS rating, the criticism its comment
    let survei: SurveiLayanan | null = null;
    if (b.survei !== undefined) {
      const c = cekSurvei(b.survei);
      if ('galat' in c) throw bad(c.galat);
      survei = c.survei;
    }
    const rating = survei ? survei.pelayanan : Math.round(Number(b.rating));
    if (!(rating >= 1 && rating <= 5)) throw bad('Pilih 1–5 bintang');
    const comment = survei ? survei.kritik : b.comment ? String(b.comment).trim().slice(0, 500) : null;
    await q('UPDATE transactions SET rating = $1, rating_comment = $2, survei = $3, rated_at = now() WHERE id = $4', [
      rating,
      comment,
      survei ? JSON.stringify(survei) : null,
      tx.id,
    ]);
    await audit(tx.id, 'pelanggan', 'tx.rating', { rating, comment, ...(survei ? { survei } : {}) });
    await publishTx(counter.id);
    return { ok: true };
  });

  // Beli LM, final step: the buyer confirms receiving the bars with a digital signature.
  app.post('/api/display/:token/receipt', { bodyLimit: 5 * 1024 * 1024 }, async (req) => {
    const { token } = req.params as { token: string };
    const { counter, tx } = await txForDisplay(token, ['dibayar']);
    if (tx.jenis !== 'beli') throw bad('Penjualan emas tidak memakai tanda terima — selesai setelah dana dibayarkan');
    // PO: only once the bars arrived and are being picked up at this counter, every serial number entered
    if (tx.step !== 'tanda_terima') throw bad('Belum tahap serah terima');
    if (tx.beli.some(kurangSerial)) throw bad('Petugas belum mencatat nomor seri semua keping');
    const b = req.body as { signature: string; konfirmasi: boolean };
    if (!b.konfirmasi) throw bad(tx.jenis === 'beli' ? 'Centang konfirmasi bahwa logam mulia sudah diterima' : 'Centang konfirmasi bahwa dana sudah diterima');
    const m = /^data:image\/png;base64,(.+)$/.exec(b.signature ?? '');
    if (!m) throw bad('Tanda tangan wajib');
    const sig = await saveFile('ttd', Buffer.from(m[1], 'base64'), 'png');
    await q(
      `UPDATE transactions SET receipt_signature_path = $1, received_at = now(), completed_at = now(),
              status = 'lunas', step = 'selesai' WHERE id = $2 AND status = 'dibayar'`,
      [sig, tx.id],
    );
    await audit(tx.id, 'pelanggan', 'tx.receipt', {
      total: totalTx(tx, 'final'),
      ...(tx.jenis === 'beli' ? { keping: tx.beli.map((x) => ({ sku: x.sku, serial: x.serial })), ...(tx.po ? { po: true } : {}) } : {}),
    });
    await publishTx(counter.id);
    // PO: the customer was told about the order and the arrival; no message at pickup (CS can still send the nota)
    if (!tx.po) void autoWhatsApp(tx.id);
    return { ok: true };
  });
}
