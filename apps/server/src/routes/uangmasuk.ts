// Uang masuk (beli emas): after the Head Store validated the CS's record, Finance verifies that the buyer's money came in — the transfer is on the company account, or
// the cash was handed in — before the CS hands the bars over. The CS's record waits here; "sudah masuk" opens the
// handover on the tablet, "belum masuk" drops the record with a reason so the CS records it again or cancels.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { audit, one, q } from '../db.ts';
import { fileUrl } from '../storage.ts';
import { notaUrlOf } from '../txview.ts';
import { publishTx } from '../realtime.ts';
import { HttpError, autoWhatsApp, bad, cakupanFinance, staffOf } from './bersama.ts';

const UUID = /^[0-9a-f-]{36}$/;

export async function uangMasukRoutes(app: FastifyInstance) {
  const financeOf = (req: FastifyRequest) => {
    const s = staffOf(req);
    if (s.role !== 'finance' && s.role !== 'superadmin') throw new HttpError(403, 'Khusus finance');
    return s;
  };

  app.get('/api/finance/masuk', async (req) => {
    const s = financeOf(req);
    const { cabang } = await cakupanFinance(s);
    const f = req.query as { status?: string; q?: string; demo?: string };
    const selesai = f.status === 'selesai';
    const demo = f.demo === '1';
    const cari = f.q?.trim() || null;
    const rows = await q(
      `SELECT t.id, t.no, t.total, t.pembayaran, t.demo, t.status, t.po, t.paid_proof_path, t.paid_proof2_path, t.bukti_rekening, t.bukti_bagian, t.masuk_diajukan_at, t.masuk_diajukan_nama,
              t.masuk_verif_at, t.masuk_verif_nama, t.hs_validated_nama, t.hs_validated_at, t.masuk_ditolak_at, t.masuk_ditolak_nama, t.masuk_ditolak_alasan,
              t.customer->>'nama' AS nama, t.customer->>'hp' AS hp, b.nama AS branch, c.nama AS counter,
              (SELECT count(*)::int FROM beli_items x WHERE x.tx_id = t.id) AS n_keping
         FROM transactions t JOIN branches b ON b.id = t.branch_id JOIN counters c ON c.id = t.counter_id
        WHERE t.jenis = 'beli' AND ($1::uuid[] IS NULL OR t.branch_id = ANY($1)) AND ($2 OR NOT t.demo)
          AND (CASE WHEN $3 THEN t.masuk_verif_at IS NOT NULL ELSE t.status = 'menunggu_pembayaran' AND t.masuk_diajukan_at IS NOT NULL AND t.hs_validated_at IS NOT NULL END)
          AND ($4::text IS NULL OR t.no ILIKE '%' || $4 || '%' OR t.customer->>'nama' ILIKE '%' || $4 || '%')
        ORDER BY CASE WHEN $3 THEN t.masuk_verif_at END DESC, t.masuk_diajukan_at LIMIT 200`,
      [cabang, demo, selesai, cari],
    );
    const n = await one(
      `SELECT count(*) FILTER (WHERE NOT t.demo OR $2)::int AS menunggu, count(*) FILTER (WHERE t.demo AND NOT $2)::int AS demo
         FROM transactions t
        WHERE t.jenis = 'beli' AND t.status = 'menunggu_pembayaran' AND t.masuk_diajukan_at IS NOT NULL AND t.hs_validated_at IS NOT NULL
          AND ($1::uuid[] IS NULL OR t.branch_id = ANY($1))`,
      [cabang, demo],
    );
    return {
      menunggu: n.menunggu,
      demoMenunggu: n.demo,
      rows: rows.map(({ paid_proof_path, paid_proof2_path, bukti_rekening, bukti_bagian, ...r }) => ({
        ...r,
        total: Number(r.total),
        buktiUrl: fileUrl(paid_proof_path),
        // split payment: photo of the cash part (buktiUrl is then the transfer proof)
        bukti2Url: fileUrl(paid_proof2_path),
        // bars of different brands: one transfer proof per company account (buktiUrl = the first of them)
        buktiBagian: (bukti_bagian ?? []).map(({ path, ...b }: any) => ({ ...b, jumlah: Number(b.jumlah), url: fileUrl(path) })),
        buktiRekening: (bukti_rekening ?? []).map(({ path, ...b }: any) => ({ ...b, jumlah: Number(b.jumlah), url: fileUrl(path) })),
        notaUrl: notaUrlOf(r.id, r.status),
      })),
    };
  });

  const txMasuk = async (req: FastifyRequest) => {
    const s = financeOf(req);
    const { cabang } = await cakupanFinance(s);
    const { id } = req.params as { id: string };
    const t = UUID.test(id) ? await one('SELECT id, jenis, status, branch_id, counter_id, total, pembayaran, masuk_diajukan_at, hs_validated_at FROM transactions WHERE id = $1', [id]) : null;
    if (!t || t.jenis !== 'beli' || (cabang && !cabang.includes(t.branch_id))) throw new HttpError(404, 'Transaksi tidak ditemukan');
    if (t.status !== 'menunggu_pembayaran' || !t.masuk_diajukan_at || !t.hs_validated_at) throw bad('Transaksi ini tidak sedang menunggu verifikasi — muat ulang halaman');
    return { s, t };
  };

  // The money is in: paid (as recorded by the CS, at the time they recorded it); the tablet opens the handover.
  app.post('/api/finance/masuk/:id/verifikasi', async (req) => {
    const { s, t } = await txMasuk(req);
    const r = await q(
      // PO: paid, the bars are not there yet — the order is official and waits for the goods (step selesai)
      `UPDATE transactions SET status = 'dibayar', step = CASE WHEN po THEN 'selesai' ELSE 'tanda_terima' END,
              po_dipesan_at = CASE WHEN po THEN now() END, paid_at = masuk_diajukan_at, paid_by = masuk_diajukan_by,
              paid_by_nama = masuk_diajukan_nama, masuk_verif_at = now(), masuk_verif_nama = $2,
              masuk_ditolak_at = NULL, masuk_ditolak_nama = NULL, masuk_ditolak_alasan = NULL
        WHERE id = $1 AND status = 'menunggu_pembayaran' AND masuk_diajukan_at IS NOT NULL AND hs_validated_at IS NOT NULL RETURNING id, po`,
      [t.id, s.nama],
    );
    if (!r.length) throw bad('Status transaksi sudah berubah — muat ulang halaman');
    await audit(t.id, `${s.nama} (${s.role})`, 'masuk.verif', { metode: t.pembayaran?.metode ?? null, total: Number(t.total), ...(r[0].po ? { po: true } : {}) });
    if (r[0].po) {
      await audit(t.id, `${s.nama} (${s.role})`, 'po.dipesan', { metode: t.pembayaran?.metode ?? null, total: Number(t.total), finance: true });
      void autoWhatsApp(t.id, 'po_dibuat');
    }
    await publishTx(t.counter_id);
    return { ok: true };
  });

  // No money (yet): the CS's record is dropped with the reason; the CS records it again or cancels the transaction.
  app.post('/api/finance/masuk/:id/tolak', async (req) => {
    const { s, t } = await txMasuk(req);
    const alasan = String((req.body as { alasan?: string })?.alasan ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (alasan.length < 3) throw bad('Tulis alasannya, mis. "transfer belum ada di mutasi rekening"');
    const r = await q(
      `UPDATE transactions SET masuk_diajukan_at = NULL, masuk_diajukan_by = NULL, masuk_diajukan_nama = NULL, paid_proof_path = NULL, paid_proof2_path = NULL, bukti_rekening = '[]', bukti_bagian = '[]',
              pembayaran = CASE WHEN pembayaran ? 'bagian' AND pembayaran->>'metode' = 'bagi' THEN jsonb_build_object('metode', pembayaran->'metode', 'bagian', pembayaran->'bagian', 'tunai', pembayaran->'tunai', 'transfer', pembayaran->'transfer')
                                WHEN pembayaran ? 'metode' THEN jsonb_build_object('metode', pembayaran->'metode') ELSE pembayaran END,
              hs_validated_at = NULL, hs_validated_by = NULL, hs_validated_nama = NULL, hs_catatan = NULL,
              masuk_ditolak_at = now(), masuk_ditolak_nama = $2, masuk_ditolak_alasan = $3
        WHERE id = $1 AND status = 'menunggu_pembayaran' AND masuk_diajukan_at IS NOT NULL RETURNING id`,
      [t.id, s.nama, alasan],
    );
    if (!r.length) throw bad('Status transaksi sudah berubah — muat ulang halaman');
    await audit(t.id, `${s.nama} (${s.role})`, 'masuk.tolak', { alasan, metode: t.pembayaran?.metode ?? null });
    await publishTx(t.counter_id);
    return { ok: true };
  });
}
