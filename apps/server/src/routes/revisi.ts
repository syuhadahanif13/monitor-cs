// Revision of an unpaid sell transaction. Finance sends it back to the branch, or the Head Store pulls it back / asks
// the CS to fix it, when data is missing or does not match. While revised the transaction waits for the Head Store
// again (its validation and the Pusat signature are dropped). The data uploaded at the counter stays locked for the CS
// except during a revision handed to the CS (revisi_ke = 'cs'). What can change: the customer's contact, the identity
// photo, item photos and the payout account (checked against the KTP name again). Weight, purity and price cannot:
// they are what the seller signed.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { totalTx, type BankValidasi, type Phase } from '@rajaemas/shared';
import { audit, one, q } from '../db.ts';
import { type StaffSession } from '../auth.ts';
import { loadTx } from '../txview.ts';
import { saveFile } from '../storage.ts';
import { publishTx } from '../realtime.ts';
import { bankValEnabled } from '../bankval.ts';
import {
  HttpError,
  MISMATCH,
  NO_ANSWER,
  bad,
  bankCheckFor,
  decodeUpload,
  isAdmin,
  needsRecheck,
  parsePhase,
  phaseCols,
  resolveBankCode,
  staffOf,
} from './bersama.ts';

const UUID = /^[0-9a-f-]{36}$/;

/**
 * Sends an unpaid sell transaction back for revision: to the Head Store ('headstore') or on to the CS ('cs'). Passing it
 * on within a revision (Head Store → CS) does not count as another one.
 * Back to waiting for the Head Store; validation, Pusat signature and any finance hold are cleared.
 */
export async function kembalikanRevisi(
  t: any,
  o: { ke: 'headstore' | 'cs'; dari: 'finance' | 'headstore'; alasan: string; oleh: string; aktor: string; teruskan?: boolean },
) {
  if (t.jenis === 'beli') throw bad('Transaksi beli tidak direvisi lewat sini');
  if (!['menunggu_validasi', 'menunggu_pembayaran'].includes(t.status) || t.paid_at)
    throw bad(t.paid_at ? 'Transaksi sudah dibayar — batalkan status dibayar dulu bila perlu' : 'Hanya transaksi yang menunggu validasi atau pembayaran yang bisa direvisi');
  const alasan = o.alasan.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (alasan.length < 5) throw bad('Tulis apa yang perlu diperbaiki');
  const r = await q(
    `UPDATE transactions SET status = 'menunggu_validasi', step = 'headstore',
            hs_validated_at = NULL, hs_validated_by = NULL, hs_validated_nama = NULL, hs_catatan = NULL, hs_ttd_path = NULL,
            pusat_ttd_path = NULL, pusat_ttd_nama = NULL, pusat_ttd_at = NULL,
            fin_pegang_by = NULL, fin_pegang_nama = NULL, fin_pegang_at = NULL,
            revisi_ke = $2, revisi_dari = $3, revisi_alasan = $4,
            revisi_oleh = CASE WHEN $6 THEN revisi_oleh ELSE $5 END, revisi_at = CASE WHEN $6 THEN revisi_at ELSE now() END,
            revisi_n = revisi_n + CASE WHEN revisi_ke IS NULL THEN 1 ELSE 0 END
      WHERE id = $1 AND status IN ('menunggu_validasi', 'menunggu_pembayaran') AND paid_at IS NULL RETURNING id`,
    [t.id, o.ke, o.dari, alasan, o.oleh, !!o.teruskan],
  );
  if (!r.length) throw bad('Transaksi tidak bisa direvisi lagi (sudah berubah)');
  await audit(t.id, o.aktor, 'tx.revisi', { ke: o.ke, dari: o.dari, alasan, status: t.status, validasiHs: t.hs_validated_nama ?? null });
  await publishTx(t.counter_id);
}

export async function revisiRoutes(app: FastifyInstance) {
  const peran = (s: StaffSession) => (s.role === 'headstore' ? 'Head Store' : isAdmin(s.role) ? 'admin' : 'CS');
  /**
   * A transaction of the staff's branch that this staff may revise now: the Head Store (or branch admin) any one
   * waiting for its validation; the CS only one handed to the CS.
   */
  const revisiOf = async (req: FastifyRequest) => {
    const s = staffOf(req);
    if (s.role !== 'cs' && s.role !== 'headstore' && !isAdmin(s.role)) throw new HttpError(403, 'Khusus CS dan Head Store cabang');
    const id = (req.params as { id: string }).id;
    const t = UUID.test(id) ? await one('SELECT * FROM transactions WHERE id = $1 AND branch_id = $2', [id, s.branchId]) : null;
    if (!t || t.jenis === 'beli') throw new HttpError(404, 'Transaksi tidak ditemukan');
    if (t.status !== 'menunggu_validasi') throw bad('Transaksi tidak sedang bisa direvisi');
    if (s.role === 'cs' && t.revisi_ke !== 'cs') throw new HttpError(403, 'Data yang sudah diunggah hanya bisa diubah CS setelah dikembalikan untuk revisi');
    return { s, t };
  };
  /** Records one change: in the audit log and in the transaction's list of revised data. */
  const catat = async (t: any, s: StaffSession, apa: string, data: Record<string, unknown>, ket?: string) => {
    const entri = { apa, oleh: `${s.nama} (${peran(s)})`, at: new Date().toISOString(), ...(ket ? { ket } : {}) };
    await q(`UPDATE transactions SET revisi_ubah = revisi_ubah || $2::jsonb WHERE id = $1`, [t.id, JSON.stringify([entri])]);
    await audit(t.id, entri.oleh, 'revisi.ubah', { apa, ...data });
    await publishTx(t.counter_id);
  };

  // Transactions of the branch under revision: the CS console and the Head Store page list them.
  app.get('/api/revisi', async (req) => {
    const s = staffOf(req);
    if (s.role !== 'cs' && s.role !== 'headstore' && !isAdmin(s.role)) throw new HttpError(403, 'Khusus CS dan Head Store cabang');
    const rows = await q(
      `SELECT t.id, t.no, t.total, t.customer->>'nama' AS nama, t.revisi_ke, t.revisi_dari, t.revisi_alasan, t.revisi_oleh, t.revisi_at, t.revisi_n,
              st.nama AS staff
         FROM transactions t JOIN staff st ON st.id = t.staff_id
        WHERE t.branch_id = $1 AND t.revisi_ke IS NOT NULL AND t.status = 'menunggu_validasi' AND ($2 OR t.revisi_ke = 'cs')
        ORDER BY t.revisi_at`,
      [s.branchId, s.role !== 'cs'],
    );
    return rows.map((r) => ({ ...r, total: Number(r.total) }));
  });

  app.get('/api/revisi/:id', async (req) => {
    const { t } = await revisiOf(req);
    return loadTx(t.id);
  });

  // Head Store: pull a transaction back (validated, not yet paid) or hand it to the CS to fix.
  app.post('/api/headstore/tx/:id/kembalikan', async (req) => {
    const s = staffOf(req);
    if (s.role !== 'headstore' && !isAdmin(s.role)) throw new HttpError(403, 'Khusus Head Store');
    const id = (req.params as { id: string }).id;
    const t = UUID.test(id) ? await one('SELECT * FROM transactions WHERE id = $1 AND branch_id = $2', [id, s.branchId]) : null;
    if (!t) throw new HttpError(404, 'Transaksi tidak ditemukan');
    if (t.jenis === 'beli') throw bad('Transaksi beli dikembalikan lewat validasi Head Store');
    const b = (req.body ?? {}) as { ke?: string; alasan?: string };
    const ke = b.ke === 'headstore' ? 'headstore' : 'cs';
    // Passing a revision on to the CS without a new reason keeps who sent it back and why (e.g. Finance's request);
    // with its own reason the Head Store becomes the sender.
    const sendiri = String(b.alasan ?? '').trim();
    const teruskan = !!t.revisi_ke && (!sendiri || sendiri === t.revisi_alasan);
    await kembalikanRevisi(t, {
      ke,
      dari: teruskan ? t.revisi_dari : 'headstore',
      alasan: teruskan ? String(t.revisi_alasan ?? '') : sendiri,
      oleh: s.nama,
      aktor: `${s.nama} (Head Store)`,
      teruskan,
    });
    return { ok: true };
  });

  // The CS is done: back to the Head Store, which checks and validates again.
  app.post('/api/revisi/:id/selesai', async (req) => {
    const { s, t } = await revisiOf(req);
    if (t.revisi_ke !== 'cs') throw bad('Transaksi ini sedang direvisi Head Store');
    const catatan = String((req.body as any)?.catatan ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
    await q(`UPDATE transactions SET revisi_ke = 'headstore' WHERE id = $1 AND revisi_ke = 'cs'`, [t.id]);
    await catat(t, s, 'Revisi CS selesai, dikirim ke Head Store', { catatan }, catatan || undefined);
    return { ok: true };
  });

  app.post('/api/revisi/:id/pelanggan', async (req) => {
    const { s, t } = await revisiOf(req);
    const b = (req.body ?? {}) as { hp?: string; alamat?: string };
    const baru: Record<string, string> = {};
    if (b.hp !== undefined) {
      const hp = String(b.hp).replace(/[^\d+]/g, '');
      if (hp.replace(/\D/g, '').length < 9 || hp.length > 16) throw bad('Nomor HP tidak valid');
      if (hp !== (t.customer?.hp ?? '')) baru.hp = hp;
    }
    if (b.alamat !== undefined) {
      const alamat = String(b.alamat).replace(/\s+/g, ' ').trim().slice(0, 300);
      if (alamat.length < 5) throw bad('Alamat terlalu pendek');
      if (alamat !== (t.customer?.alamat ?? '')) baru.alamat = alamat;
    }
    if (!Object.keys(baru).length) throw bad('Tidak ada yang berubah');
    await q(`UPDATE transactions SET customer = customer || $2::jsonb WHERE id = $1`, [t.id, JSON.stringify(baru)]);
    const lama = Object.fromEntries(Object.keys(baru).map((k) => [k, t.customer?.[k] ?? null]));
    await catat(t, s, Object.keys(baru).map((k) => (k === 'hp' ? 'Nomor HP' : 'Alamat')).join(' dan ') + ' pelanggan', { lama, baru });
    return { ok: true };
  });

  app.post('/api/revisi/:id/ktp', { bodyLimit: 20 * 1024 * 1024 }, async (req) => {
    const { s, t } = await revisiOf(req);
    const img = decodeUpload(String((req.body as any)?.image ?? ''), false);
    const path = await saveFile('ktp', img.buf, img.ext);
    await q('UPDATE transactions SET ktp_path = $2 WHERE id = $1', [t.id, path]);
    await catat(t, s, 'Foto identitas', { lama: t.ktp_path, baru: path });
    return { ok: true };
  });

  app.post('/api/revisi/:id/foto', { bodyLimit: 20 * 1024 * 1024 }, async (req) => {
    const { s, t } = await revisiOf(req);
    const b = (req.body ?? {}) as { itemId?: string; phase?: Phase; image?: string };
    const phase = parsePhase(b.phase);
    const it = UUID.test(b.itemId ?? '') ? await one('SELECT id, no, awal_foto, val_foto FROM items WHERE id = $1 AND tx_id = $2', [b.itemId, t.id]) : null;
    if (!it) throw bad('Item tidak ditemukan di transaksi ini');
    const img = decodeUpload(String(b.image ?? ''), false);
    const foto = await saveFile('baki', img.buf, img.ext);
    const col = `${phaseCols(phase)}_foto`;
    await q(`UPDATE items SET ${col} = $1 WHERE id = $2`, [foto, it.id]);
    await catat(t, s, `Foto barang item ${it.no} (${phase === 'awal' ? 'cek awal' : 'validasi'})`, { itemId: it.id, phase, lama: it[col], baru: foto });
    return { ok: true };
  });

  // Payout account: only the seller's own account, so the bank must confirm the holder matches the KTP name again
  // (as on the tablet). A mismatch is refused; the service being down leaves it unchecked, shown to Finance.
  app.post('/api/revisi/:id/bank', async (req) => {
    const { s, t } = await revisiOf(req);
    if (t.pembayaran?.metode === 'tunai') throw bad('Transaksi ini dibayar tunai di counter');
    const b = (req.body ?? {}) as { bank?: string; bankCode?: string; norek?: string };
    const norek = String(b.norek ?? '').replace(/\D/g, '');
    if (!b.bank) throw bad('Pilih bank');
    if (norek.length < 6 || norek.length > 20) throw bad('Nomor rekening tidak valid');
    const nama = String(t.customer?.nama ?? '');
    let bankCode: string | undefined;
    let validasi: BankValidasi;
    if (bankValEnabled()) {
      bankCode = await resolveBankCode(b.bank, b.bankCode);
      const c = await bankCheckFor(t.id, bankCode, norek, nama);
      if (c.result && !c.result.valid) throw bad(MISMATCH(nama));
      if (needsRecheck(c)) throw bad(NO_ANSWER);
      if (c.err && !c.err.providerDown) throw bad(c.err.message);
      validasi = c.result
        ? { status: 'cocok', score: c.result.score, namaBank: c.result.name, at: new Date(c.at).toISOString() }
        : { status: 'tidak_dicek', alasan: c.err?.message ?? null, at: new Date().toISOString() };
    } else validasi = { status: 'tidak_dicek', alasan: 'Cek rekening belum diaktifkan', at: new Date().toISOString() };
    const bank = { bank: b.bank, norek, atasNama: nama, ...(bankCode ? { bankCode } : {}), validasi };
    // the account decides the bank admin fee (non-BCA under Rp20 juta), so the amount to pay follows it
    const full = await loadTx(t.id);
    const total = full ? totalTx({ ...full, bank }, 'final') : Number(t.total);
    await q('UPDATE transactions SET bank = $2, total = $3 WHERE id = $1', [t.id, JSON.stringify(bank), total]);
    const lama = t.bank ? `${t.bank.bank} ···${String(t.bank.norek).slice(-4)}` : '–';
    await catat(t, s, 'Rekening tujuan', { lama: t.bank, baru: bank }, `${lama} → ${b.bank} ···${norek.slice(-4)}${validasi.status === 'cocok' ? ' (cocok KTP)' : ' (belum dicek)'}`);
    return { ok: true, validasi };
  });
}
