// Tablet pelanggan: pemasangan ke akun CS dan layar pelanggan.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import crypto from 'node:crypto';
import {
  type BankValidasi,
  type RekeningBayar,
  jumlahSplit,
  type MetodeBayar,
  isMetodeBayar,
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
} from '@rajaemas/shared';
import { audit, one, pool, q, urutCounter } from '../db.ts';
import { randomToken, issueStaffToken, notaSlug, type StaffSession } from '../auth.ts';
import { saveFile, readStored, fileUrl, kompres } from '../storage.ts';
import { publishTx } from '../realtime.ts';
import { bankValEnabled, listBanks } from '../bankval.ts';
import { antreMeterai } from '../meterai.ts';
import { cleanOwnership, createDocument, kepemilikanContent, pembelianContent, persetujuanContent } from '../documents.ts';
import {
  HttpError,
  MISMATCH,
  MISMATCH2,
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

  /** Head Store's counter assignment (counter_tugas): an assigned CS pairs only at its counter, and only it pairs there. */
  async function cekTugas(staffId: string, counterId: string) {
    const r = await q(
      `SELECT tg.staff_id, tg.counter_id, c.nama AS counter, st.nama AS cs FROM counter_tugas tg
         JOIN counters c ON c.id = tg.counter_id JOIN staff st ON st.id = tg.staff_id
        WHERE st.active AND (tg.staff_id = $1 OR tg.counter_id = $2)`,
      [staffId, counterId],
    );
    const saya = r.find((x) => x.staff_id === staffId);
    if (saya && saya.counter_id !== counterId) throw bad(`Anda ditugaskan Head Store di ${saya.counter} — pilih counter itu`);
    const lain = r.find((x) => x.staff_id !== staffId);
    if (lain) throw bad(`${lain.counter} ditugaskan Head Store untuk ${lain.cs} — minta Head Store mengubah penugasan`);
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
  async function pairTablet(me: { id: string; nama: string }, counterId: string, via: 'login' | 'qr') {
    const c = await one('SELECT c.id, c.nama, b.id AS branch_id, b.nama AS branch_nama FROM counters c JOIN branches b ON b.id = c.branch_id WHERE c.id = $1', [
      String(counterId ?? ''),
    ]);
    if (!c) throw new HttpError(404, 'Counter tidak ditemukan');
    await cekTugas(me.id, c.id);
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
    await cekTugas(me.id, c.id);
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
    const me = await one('SELECT id, nama, active FROM staff WHERE id = $1', [row.staff_id]);
    if (!me?.active) throw new HttpError(401, 'Akun CS nonaktif');
    return pairTablet(me, row.counter_id, 'qr');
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
    const buf = await readStored(f.path);
    await audit(f.tx_id, s.nama, 'foto_tablet.buka', { id });
    return reply.type(f.path.endsWith('.png') ? 'image/png' : 'image/jpeg').header('cache-control', 'private, no-store').send(buf);
  });

  // Jewellery after XRF 1: the customer answers on the tablet whether the piece may be taken apart (XRF 2 and the
  // water scale follow). "Tidak" ends the transaction: tidak jadi, reason ALASAN_TOLAK_BONGKAR.
  app.post('/api/display/:token/bongkar', async (req) => {
    const { token } = req.params as { token: string };
    const { counter, tx } = await txForDisplay(token);
    const b = (req.body ?? {}) as { itemId?: string; setuju?: boolean };
    const it = tx.items.find((x) => x.id === b.itemId);
    if (!it || !perluBongkar(it.jenis, 'awal')) throw bad('Barang tidak memerlukan persetujuan bongkar');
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
    const b = req.body as { sumber?: string; kepemilikan?: string; jumlah?: number };
    const survey = {
      sumber: b.sumber ? String(b.sumber).slice(0, 60) : undefined,
      kepemilikan: b.kepemilikan ? String(b.kepemilikan).slice(0, 60) : undefined,
      jumlah: b.jumlah ? Math.max(1, Math.min(50, Math.floor(Number(b.jumlah)))) : undefined,
    };
    await q('UPDATE transactions SET survey = $1 WHERE id = $2', [JSON.stringify(survey), tx.id]);
    await publishTx(counter.id);
    return { ok: true };
  });

  app.post('/api/display/:token/approve', async (req) => {
    const { token } = req.params as { token: string };
    const { counter, tx } = await txForDisplay(token);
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
        if (!isMetodeBayar(metode)) throw bad('Pilih cara pembayaran');
        if (!pernyataan) throw bad('Centang pernyataan pembelian');
        if (!tx.beli.length || tx.beli.some(kurangSerial)) throw bad('Daftar logam mulia belum lengkap');
        const m = /^data:image\/png;base64,(.+)$/.exec(signature ?? '');
        if (!m) throw bad('Tanda tangan wajib');
        const doc = await createDocument(tx.id, pembelianContent(tx, metode), Buffer.from(m[1], 'base64'), signer(req)).catch((e) => {
          throw bad(e.message);
        });
        await q(
          `UPDATE transactions SET approved_at = now(), signature_path = $1, total = $2, pembayaran = $3,
                  step = 'pembayaran', status = 'menunggu_pembayaran' WHERE id = $4 AND status = 'aktif'`,
          [doc.signaturePath, total, JSON.stringify({ metode }), tx.id],
        );
        await audit(tx.id, 'pelanggan', 'tx.approve', { total, spb: doc.no, metode, keping: tx.beli.map((b) => ({ sku: b.sku, serial: b.serial, harga: b.harga })) });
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
      if (!pernyataan) throw bad('Centang pernyataan kepemilikan');
      const m = /^data:image\/png;base64,(.+)$/.exec(signature ?? '');
      if (!m) throw bad('Tanda tangan wajib');
      const doc = await createDocument(tx.id, kepemilikanContent(tx, own), Buffer.from(m[1], 'base64'), signer(req)).catch((e) => {
        throw bad(e.message);
      });
      await q('UPDATE transactions SET approved_at = now() WHERE id = $1', [tx.id]);
      await audit(tx.id, 'pelanggan', 'tx.approve', { estimasi: totalTx(tx, 'awal'), skk: doc.no, kepemilikan: own });
      // E-meterai in the background; a problem there never stops the sale.
      await antreMeterai(tx, doc).catch((e) => req.log.error(e, 'antrean e-meterai'));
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
    const b = (req.body ?? {}) as { bank?: string; bankCode?: string; norek?: string; ke?: number };
    const norek = String(b.norek ?? '').replace(/\D/g, '');
    if (!b.bank) throw bad('Pilih bank');
    if (norek.length < 6 || norek.length > 20) throw bad('Nomor rekening tidak valid');
    if (!bankValEnabled()) return { status: 'tidak_dicek', alasan: 'Cek rekening belum diaktifkan' };
    const code = await resolveBankCode(b.bank, b.bankCode);
    // Rekening 2 (dana dibagi) has its own last check, so checking it does not throw away rekening 1's.
    const ke2 = b.ke === 2;
    // rekening 2 atas nama orang lain: dicocokkan dengan nama di KTP kedua
    const pihak2 = ke2 ? tx.split?.pihak2 : null;
    const nama = pihak2?.nama ?? tx.customer.nama;
    const c = await bankCheckFor(ke2 ? `${tx.id}:2` : tx.id, code, norek, nama);
    await audit(tx.id, 'pelanggan', 'bank.check', {
      ...(ke2 ? { rekening: 2 } : {}),
      bankCode: code,
      norek4: norek.slice(-4),
      valid: c.result?.valid ?? null,
      score: c.result?.score ?? null,
      error: c.err?.message ?? null,
    });
    if (c.result) return c.result.valid ? { status: 'cocok', score: c.result.score, namaBank: c.result.name } : { status: 'tidak_cocok', pesan: pihak2 ? MISMATCH2(nama) : MISMATCH(nama) };
    if (needsRecheck(c)) return { status: 'tidak_cocok', pesan: NO_ANSWER };
    if (c.err && !c.err.providerDown) throw bad(c.err.message);
    return { status: 'tidak_dicek', alasan: c.err?.message ?? 'Layanan cek rekening tidak tersedia' };
  });

  app.post('/api/display/:token/finalize', { bodyLimit: 5 * 1024 * 1024 }, async (req) => {
    const { token } = req.params as { token: string };
    const { counter, tx } = await txForDisplay(token);
    if (tx.step !== 'tinjau') throw bad('Bukan tahap tinjau');
    const b = req.body as {
      bank: string;
      bankCode?: string;
      norek: string;
      bank2?: string;
      bankCode2?: string;
      norek2?: string;
      signature: string;
      setuju: boolean;
      metode?: MetodeBayar;
    };
    if (!b.setuju) throw bad('Centang persetujuan BAST');
    // Payout: transfer to the seller's own account (default) or cash at the counter.
    const metode: MetodeBayar = b.metode === 'tunai' ? 'tunai' : 'transfer';
    const total = totalTx(tx, 'final');
    // Dana dibagi ke dua rekening (set by CS): only for transfers; cash is paid at once.
    const bagi = metode === 'transfer' && tx.split ? jumlahSplit(total, tx.split) : null;
    if (metode === 'transfer' && tx.split && !bagi) throw bad('Pembagian dana tidak lagi sesuai total — minta petugas mengatur ulang pembagian dana');
    const norek = String(b.norek ?? '').replace(/\D/g, '');
    const norek2 = String(b.norek2 ?? '').replace(/\D/g, '');
    if (metode === 'transfer') {
      if (!b.bank) throw bad(bagi ? 'Pilih bank rekening 1' : 'Pilih bank');
      if (norek.length < 6 || norek.length > 20) throw bad(bagi ? 'Nomor rekening 1 tidak valid' : 'Nomor rekening tidak valid');
    }
    if (bagi) {
      if (!b.bank2) throw bad('Pilih bank rekening 2');
      if (norek2.length < 6 || norek2.length > 20) throw bad('Nomor rekening 2 tidak valid');
      if (norek2 === norek && b.bank2 === b.bank) throw bad('Rekening 2 harus berbeda dari rekening 1');
    }
    const m = /^data:image\/png;base64,(.+)$/.exec(b.signature ?? '');
    if (!m) throw bad('Tanda tangan wajib');
    // Transfer only to the seller's own account: the bank must confirm the holder matches the KTP name.
    // Service down / quota out → accepted unchecked (validasi.status = tidak_dicek), finance checks it.
    // Rekening 2 boleh atas nama orang lain bila CS memotret KTP kedua (split.pihak2): dicocokkan dengan nama itu.
    const pihak2 = bagi ? ((await one('SELECT split_pihak2 FROM transactions WHERE id = $1', [tx.id]))?.split_pihak2 as { nama: string; nik: string; hubungan: string } | null) : null;
    const rekening = async (
      cacheId: string,
      bank: string,
      bankCodeIn: string | undefined,
      no: string,
      label: string,
      pemilik: { nama: string; hubungan: string } | null = null,
    ): Promise<RekeningBayar> => {
      const nama = pemilik?.nama ?? tx.customer.nama;
      let bankCode: string | undefined;
      let validasi: BankValidasi | undefined;
      if (bankValEnabled()) {
        bankCode = await resolveBankCode(bank, bankCodeIn);
        const c = await bankCheckFor(cacheId, bankCode, no, nama);
        if (c.result && !c.result.valid) throw bad(pemilik ? MISMATCH2(nama) : label + MISMATCH(nama));
        if (needsRecheck(c)) throw bad(label + NO_ANSWER);
        if (c.err && !c.err.providerDown) throw bad(label + c.err.message);
        validasi = c.result
          ? { status: 'cocok', score: c.result.score, namaBank: c.result.name, at: new Date(c.at).toISOString() }
          : { status: 'tidak_dicek', alasan: c.err?.message ?? null, at: new Date().toISOString() };
      } else validasi = { status: 'tidak_dicek', alasan: 'Cek rekening belum diaktifkan', at: new Date().toISOString() };
      return { bank, norek: no, atasNama: nama, ...(bankCode ? { bankCode } : {}), validasi, ...(pemilik ? { hubungan: pemilik.hubungan } : {}) };
    };
    const bankData: RekeningBayar | null = metode === 'transfer' ? await rekening(tx.id, b.bank, b.bankCode, norek, bagi ? 'Rekening 1: ' : '') : null;
    const bank2Data: RekeningBayar | null = bagi ? await rekening(`${tx.id}:2`, b.bank2!, b.bankCode2, norek2, 'Rekening 2: ', pihak2) : null;
    // The BAST signature signs the Surat Persetujuan Transaksi (frozen copy + hash).
    const skk = tx.documents.find((d) => d.kind === 'kepemilikan')?.no ?? null;
    const doc = await createDocument(tx.id, persetujuanContent(tx, bankData, skk, bagi && bank2Data ? { bank2: bank2Data, jumlah: bagi, pihak2 } : null), Buffer.from(m[1], 'base64'), signer(req)).catch((e) => {
      throw bad(e.message);
    });
    const sig = doc.signaturePath;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE transactions SET bank = $1, signature_path = $2, total = $3, step = 'headstore', pembayaran = $5,
                bank2 = $6, split_jumlah1 = $7, split_pihak2 = CASE WHEN $7::bigint IS NULL THEN NULL ELSE split_pihak2 END, status = 'menunggu_validasi' WHERE id = $4 AND status = 'aktif'`,
        [bankData && JSON.stringify(bankData), sig, total, tx.id, JSON.stringify({ metode }), bank2Data && JSON.stringify(bank2Data), bagi ? bagi[0] : null],
      );
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    bankChecks.delete(tx.id);
    bankChecks.delete(`${tx.id}:2`);
    await audit(tx.id, 'pelanggan', 'tx.finalize', {
      total,
      metode,
      rekening: bankData?.validasi ? { status: bankData.validasi.status, score: bankData.validasi.score ?? null } : undefined,
      ...(bagi ? { split: bagi, rekening2: bank2Data?.validasi ? { status: bank2Data.validasi.status, score: bank2Data.validasi.score ?? null } : undefined } : {}),
      spt: doc.no,
      items: tx.items.map((it) => ({ no: it.no, ...finalPhase(it), xrf: undefined })),
    });
    await publishTx(counter.id);
    return { ok: true, notaUrl: `/nota/${notaSlug(tx.id)}` };
  });

  app.post('/api/display/:token/rating', async (req) => {
    const { token } = req.params as { token: string };
    const { counter, tx } = await txForDisplay(token, ['dicek', 'menunggu_validasi', 'menunggu_pembayaran', 'dibayar', 'lunas']);
    const b = req.body as { rating: number; comment?: string };
    const rating = Math.round(Number(b.rating));
    if (!(rating >= 1 && rating <= 5)) throw bad('Pilih 1–5 bintang');
    const comment = b.comment ? String(b.comment).trim().slice(0, 500) : null;
    await q('UPDATE transactions SET rating = $1, rating_comment = $2, rated_at = now() WHERE id = $3', [rating, comment, tx.id]);
    await audit(tx.id, 'pelanggan', 'tx.rating', { rating, comment });
    await publishTx(counter.id);
    return { ok: true };
  });

  // Beli LM, final step: the buyer confirms receiving the bars with a digital signature.
  app.post('/api/display/:token/receipt', { bodyLimit: 5 * 1024 * 1024 }, async (req) => {
    const { token } = req.params as { token: string };
    const { counter, tx } = await txForDisplay(token, ['dibayar']);
    if (tx.jenis !== 'beli') throw bad('Penjualan emas tidak memakai tanda terima — selesai setelah dana dibayarkan');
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
      ...(tx.jenis === 'beli' ? { keping: tx.beli.map((x) => ({ sku: x.sku, serial: x.serial })) } : {}),
    });
    await publishTx(counter.id);
    void autoWhatsApp(tx.id);
    return { ok: true };
  });
}
