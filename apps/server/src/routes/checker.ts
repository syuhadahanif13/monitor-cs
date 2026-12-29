// Checker emas: label termal, kode barang, pengecekan dan mutasi barang.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { waPesan, type WaKind, waNumber } from '@rajaemas/shared';
import { sendWhatsApp } from '../wa.ts';
import { audit, one, q } from '../db.ts';
import { loadTx, loadTxMany } from '../txview.ts';
import { LOKASI_SQL, POSISI_SQL, mutasiRoutes } from '../mutasi.ts';
import { publishTx } from '../realtime.ts';
import { env } from '../env.ts';
import { HttpError, bad, finalKind, isAdmin, isFinal, staffOf, txForStaff, txForStaffLintas } from './bersama.ts';

export async function checkerRoutes(app: FastifyInstance) {
  // ---------- Checker emas: label termal (jenis, gramasi, kadar) untuk emas yang sudah dibeli cabang ----------
  const checkerOf = (req: FastifyRequest) => {
    const s = staffOf(req);
    if (s.role !== 'checker' && s.role !== 'headstore' && !isAdmin(s.role)) throw new HttpError(403, 'Khusus checker emas');
    return s;
  };

  /**
   * Kode barang for every item of these transactions that has none yet: <cabang>-<YYMMDD>-<NNNN>, the date
   * being the transaction's (WIB) and NNNN the branch's running number for that day. Items in
   * transaction order, then item order, so the numbers follow the counter's work. Unique in the DB.
   */
  async function assignKodeBarang(branchId: string, txIds: string[]) {
    if (!txIds.length) return;
    const todo = await q<{ id: string; hari: string; kode: string }>(
      `SELECT i.id, to_char(COALESCE(t.completed_at, t.created_at) AT TIME ZONE 'Asia/Jakarta', 'YYMMDD') AS hari, b.kode
         FROM items i JOIN transactions t ON t.id = i.tx_id JOIN branches b ON b.id = t.branch_id
        WHERE t.id = ANY($1::uuid[]) AND t.branch_id = $2 AND i.kode_barang IS NULL
        ORDER BY COALESCE(t.completed_at, t.created_at), t.no, i.no`,
      [txIds, branchId],
    );
    for (const it of todo) {
      const seq = await one<{ n: number }>(
        `INSERT INTO kode_barang_seq (branch_id, hari, n) VALUES ($1, $2, 1)
         ON CONFLICT (branch_id, hari) DO UPDATE SET n = kode_barang_seq.n + 1 RETURNING n`,
        [branchId, it.hari],
      );
      const kode = `${String(it.kode).toUpperCase()}-${it.hari}-${String(seq!.n).padStart(4, '0')}`;
      // guarded: a parallel request may have given this item its code already
      await q('UPDATE items SET kode_barang = $1 WHERE id = $2 AND kode_barang IS NULL', [kode, it.id]);
    }
  }

  await mutasiRoutes(app, { assignKodeBarang });

  // Checker dashboard: the check queue, work per day and per branch, where the gold items are.
  // Branch staff: their branch. Admin pusat: every branch (?branch= for one).
  // Checker dashboard scope: own branch; admin pusat (superadmin) all branches, or one it picks.
  const PERAN_CHECKER = ['checker', 'headstore', 'admin', 'superadmin'];
  const cakupanChecker = (req: FastifyRequest) => {
    const s = staffOf(req);
    if (!PERAN_CHECKER.includes(s.role)) throw new HttpError(403, 'Khusus checker');
    const branch = (req.query as { branch?: string }).branch;
    const cabang: string[] | null = s.role !== 'superadmin' ? [s.branchId] : branch && /^[0-9a-f-]{36}$/.test(branch) ? [branch] : null;
    return { s, cabang };
  };
  // Net weight (approximation of finalPhase: the re-weighed value when there is one).
  const BERAT = `GREATEST(0, COALESCE(i.val_berat, i.awal_berat, 0) - CASE WHEN i.val_berat IS NOT NULL THEN i.val_non_emas ELSE i.awal_non_emas END)`;

  app.get('/api/checker/dashboard', async (req) => {
    const { cabang } = cakupanChecker(req);
    const f = req.query as { hari?: string };
    const hari = Math.min(90, Math.max(1, Number(f.hari) || 14));
    const [antrean, perHari, perCabang, posisi, penerimaan] = await Promise.all([
      q(
        `SELECT t.id, t.no, t.status, t.step, t.jenis, t.buyback_lm, t.created_at, t.customer->>'nama' AS nama, c.nama AS counter, s.nama AS cs, b.nama AS branch,
                count(i.id)::int AS item, count(i.id) FILTER (WHERE i.awal_berat IS NOT NULL)::int AS ditimbang
           FROM transactions t JOIN counters c ON c.id = t.counter_id JOIN staff s ON s.id = t.staff_id JOIN branches b ON b.id = t.branch_id
           LEFT JOIN items i ON i.tx_id = t.id
          WHERE t.status IN ('aktif','menunggu_validasi','menunggu_pembayaran') AND t.jenis <> 'beli' AND NOT t.demo
            AND ($1::uuid[] IS NULL OR t.branch_id = ANY($1)) AND t.created_at > now() - interval '2 days'
          GROUP BY t.id, c.nama, s.nama, b.nama ORDER BY t.created_at LIMIT 100`,
        [cabang],
      ),
      q(
        `WITH tx AS (
           SELECT t.id, t.created_at, t.status IN ('dibayar','lunas') AS dibeli, t.total, count(i.id) AS item, COALESCE(sum(${BERAT}), 0) AS berat
             FROM transactions t LEFT JOIN items i ON i.tx_id = t.id
            WHERE t.jenis <> 'beli' AND NOT t.demo AND ($1::uuid[] IS NULL OR t.branch_id = ANY($1))
              AND t.created_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Jakarta') - ($2::int - 1) * interval '1 day') AT TIME ZONE 'Asia/Jakarta'
            GROUP BY t.id)
         SELECT to_char(created_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD') AS hari, count(*)::int AS transaksi,
                count(*) FILTER (WHERE dibeli)::int AS dibeli, sum(item)::int AS item,
                COALESCE(sum(berat) FILTER (WHERE dibeli), 0)::float AS berat, COALESCE(sum(total) FILTER (WHERE dibeli), 0)::bigint AS nilai
           FROM tx GROUP BY 1 ORDER BY 1 DESC`,
        [cabang, hari],
      ),
      q(
        `SELECT b.id, b.nama, count(DISTINCT t.id)::int AS transaksi,
                count(DISTINCT t.id) FILTER (WHERE t.status IN ('dibayar','lunas'))::int AS dibeli, count(i.id)::int AS item,
                COALESCE(sum(${BERAT}) FILTER (WHERE t.status IN ('dibayar','lunas')), 0)::float AS berat
           FROM transactions t JOIN branches b ON b.id = t.branch_id LEFT JOIN items i ON i.tx_id = t.id
          WHERE t.jenis <> 'beli' AND NOT t.demo AND ($1::uuid[] IS NULL OR t.branch_id = ANY($1))
            AND t.created_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Jakarta') - ($2::int - 1) * interval '1 day') AT TIME ZONE 'Asia/Jakarta'
          GROUP BY b.id ORDER BY berat DESC, b.nama LIMIT 200`,
        [cabang, hari],
      ),
      q(
        `SELECT ${POSISI_SQL} AS posisi, count(*)::int AS n, COALESCE(sum(${BERAT}), 0)::float AS berat
           FROM items i JOIN transactions t ON t.id = i.tx_id
          WHERE t.jenis <> 'beli' AND NOT t.demo AND ($1::uuid[] IS NULL OR ${LOKASI_SQL} = ANY($1))
            AND ${POSISI_SQL} IN ('stok','dikirim','bermasalah')
          GROUP BY 1`,
        [cabang],
      ),
      // Receipts at this branch: letters still waiting, then those received within the period, with the
      // re-weighed difference and the items that did not arrive.
      q(
        `SELECT m.id, m.no, m.status, bd.nama AS dari, bk.nama AS ke, m.created_at, m.dibuat_nama, m.diterima_at, m.diterima_nama,
                count(mi.item_id)::int AS n, count(mi.item_id) FILTER (WHERE mi.diterima)::int AS n_diterima,
                count(mi.item_id) FILTER (WHERE mi.diterima = false)::int AS n_tidak,
                COALESCE(sum(mi.berat), 0)::float AS berat,
                COALESCE(sum(COALESCE(mi.berat_terima, mi.berat)) FILTER (WHERE mi.diterima), 0)::float AS berat_terima,
                COALESCE(sum(mi.berat_terima - mi.berat) FILTER (WHERE mi.diterima AND mi.berat_terima IS NOT NULL), 0)::float AS selisih
           FROM mutasi m JOIN branches bd ON bd.id = m.dari_branch_id JOIN branches bk ON bk.id = m.ke_branch_id
           LEFT JOIN mutasi_item mi ON mi.mutasi_id = m.id
          WHERE ($1::uuid[] IS NULL OR m.ke_branch_id = ANY($1))
            AND (m.status = 'dikirim'
                 OR (m.status <> 'batal' AND m.diterima_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Jakarta') - ($2::int - 1) * interval '1 day') AT TIME ZONE 'Asia/Jakarta'))
          GROUP BY m.id, bd.nama, bk.nama
          ORDER BY (m.status = 'dikirim') DESC, COALESCE(m.diterima_at, m.created_at) DESC LIMIT 100`,
        [cabang, hari],
      ),
    ]);
    const mutasiMasuk = await one(
      `SELECT count(*)::int AS n FROM mutasi WHERE status = 'dikirim' AND ($1::uuid[] IS NULL OR ke_branch_id = ANY($1))`,
      [cabang],
    );
    return { hari, semuaCabang: !cabang, antrean, perHari: perHari.map((r) => ({ ...r, nilai: Number(r.nilai) })), perCabang, posisi, penerimaan, mutasiMasuk: mutasiMasuk.n };
  });

  // One day's transactions (from "Pekerjaan per hari"), to open each one.
  app.get('/api/checker/transaksi', async (req) => {
    const { cabang } = cakupanChecker(req);
    const hari = (req.query as { hari?: string }).hari ?? '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(hari)) throw bad('Tanggal tidak valid');
    const rows = await q(
      `SELECT t.id, t.no, t.status, t.jenis, t.buyback_lm, t.created_at, t.customer->>'nama' AS nama, c.nama AS counter, s.nama AS cs, b.nama AS branch,
              t.total, t.invalid_at, count(i.id)::int AS item, COALESCE(sum(${BERAT}), 0)::float AS berat
         FROM transactions t JOIN counters c ON c.id = t.counter_id JOIN staff s ON s.id = t.staff_id JOIN branches b ON b.id = t.branch_id
         LEFT JOIN items i ON i.tx_id = t.id
        WHERE t.jenis <> 'beli' AND NOT t.demo AND ($1::uuid[] IS NULL OR t.branch_id = ANY($1))
          AND (t.created_at AT TIME ZONE 'Asia/Jakarta')::date = $2::date
        GROUP BY t.id, c.nama, s.nama, b.nama ORDER BY t.created_at LIMIT 500`,
      [cabang, hari],
    );
    return rows.map((r) => ({ ...r, total: r.total == null ? null : Number(r.total) }));
  });

  // Transaction detail for the Checker: every item with its measurements and where it is now. The seller's
  // identity, phone and bank account stay out (the Checker only needs the gold).
  app.get('/api/checker/tx/:id', async (req) => {
    const { s } = cakupanChecker(req);
    const { id } = req.params as { id: string };
    const t = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT branch_id, jenis FROM transactions WHERE id = $1', [id]) : null;
    if (!t || t.jenis === 'beli' || (s.role !== 'superadmin' && t.branch_id !== s.branchId)) throw new HttpError(404, 'Transaksi tidak ditemukan');
    const tx = await loadTx(id);
    if (!tx) throw new HttpError(404, 'Transaksi tidak ditemukan');
    await assignKodeBarang(t.branch_id, [id]);
    const pos = await q(
      `SELECT i.id, i.kode_barang, ${POSISI_SQL} AS posisi, bl.nama AS lokasi
         FROM items i JOIN transactions t ON t.id = i.tx_id JOIN branches bl ON bl.id = ${LOKASI_SQL} WHERE i.tx_id = $1`,
      [id],
    );
    const pm = new Map(pos.map((r) => [r.id, r]));
    return {
      ...tx,
      customer: { nama: tx.customer.nama },
      bank: null,
      idv: null,
      items: tx.items.map((it) => ({ ...it, kodeBarang: pm.get(it.id)?.kode_barang ?? it.kodeBarang ?? null, posisi: pm.get(it.id)?.posisi, lokasi: pm.get(it.id)?.lokasi })),
    };
  });

  app.get('/api/checker/items', async (req) => {
    const s = checkerOf(req);
    const f = req.query as { q?: string; status?: string };
    const ids = await q(
      `SELECT t.id FROM transactions t
        WHERE t.branch_id = $1 AND t.jenis <> 'beli' AND t.status IN ('menunggu_pembayaran','dibayar','lunas')
          AND ($2::text IS NULL OR t.no ILIKE '%' || $2 || '%' OR t.customer->>'nama' ILIKE '%' || $2 || '%'
               OR EXISTS (SELECT 1 FROM items i WHERE i.tx_id = t.id AND i.kode_barang ILIKE '%' || $2 || '%'))
        ORDER BY COALESCE(t.completed_at, t.created_at) DESC LIMIT 60`,
      [s.branchId, f.q?.trim() || null],
    );
    await assignKodeBarang(s.branchId, ids.map((r) => r.id));
    const txs = await loadTxMany(ids.map((r) => r.id));
    const printed = await q(
      `SELECT i.id, i.label_printed_at, ${POSISI_SQL} AS posisi, bl.nama AS lokasi
         FROM items i JOIN transactions t ON t.id = i.tx_id JOIN branches bl ON bl.id = ${LOKASI_SQL} WHERE i.tx_id = ANY($1::uuid[])`,
      [ids.map((r) => r.id)],
    );
    const pmap = new Map(printed.map((r) => [r.id, r.label_printed_at?.toISOString() ?? null]));
    const posisi = new Map(printed.map((r) => [r.id, { posisi: r.posisi, lokasi: r.lokasi }]));
    return txs.map((tx) => ({
      id: tx.id,
      no: tx.no,
      status: tx.status,
      tanggal: tx.completedAt ?? tx.createdAt,
      staff: tx.staff.nama,
      branch: tx.branch.nama,
      demo: tx.demo,
      hargaMurni: tx.hargaMurni,
      hargaTabel: tx.hargaTabel,
      jenis: tx.jenis,
      items: tx.items.map((it) => ({ ...it, labelPrintedAt: pmap.get(it.id) ?? null, ...posisi.get(it.id) })),
    }));
  });

  app.post('/api/checker/printed', async (req) => {
    const s = checkerOf(req);
    const itemIds = ((req.body as any)?.itemIds ?? []) as string[];
    if (!Array.isArray(itemIds) || !itemIds.length) throw bad('Tidak ada item');
    const rows = await q(
      `UPDATE items i SET label_printed_at = now() FROM transactions t
        WHERE i.tx_id = t.id AND t.branch_id = $1 AND i.id = ANY($2::uuid[]) RETURNING i.id, i.no, i.tx_id`,
      [s.branchId, itemIds],
    );
    for (const r of rows) await audit(r.tx_id, `${s.nama} (checker)`, 'item.label', { itemId: r.id, no: r.no });
    return { ok: true, n: rows.length };
  });

  // Sends the closing message (or the review request) to the customer. Admin and admin pusat may send it to another
  // number (body.to), e.g. to check the message: that does not mark the customer as sent to, and it is audited.
  app.post('/api/tx/:id/whatsapp', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    await txForStaffLintas(s, id);
    const tx = (await loadTx(id))!;
    const body = (req.body ?? {}) as { jenis?: string; to?: string };
    const ulasan = body.jenis === 'ulasan';
    if (!tx.notaUrl && !tx.hasilUrl) throw bad(tx.jenis === 'cek' ? 'Pemeriksaan belum selesai' : 'Nota belum terbit');
    if (ulasan && !tx.branch.googleReviewUrl) throw bad('Link ulasan Google cabang belum diatur di Pengaturan');
    if (!ulasan && !isFinal(tx)) throw bad('Nota dikirim setelah dana dibayarkan');
    const pelanggan = waNumber(tx.customer.hp);
    const pilihan = body.to != null && String(body.to).trim() !== '' ? waNumber(String(body.to)) : null;
    if (body.to != null && String(body.to).trim() !== '' && !pilihan) throw bad('Nomor WhatsApp tujuan tidak valid');
    const lain = !!pilihan && pilihan !== pelanggan;
    if (lain && !['admin', 'superadmin'].includes(s.role)) throw new HttpError(403, 'Hanya admin yang boleh mengirim ke nomor selain nomor pelanggan');
    const to = pilihan ?? pelanggan;
    if (!to) throw bad('Nomor HP pelanggan tidak valid');
    const kind: WaKind = ulasan ? 'minta_ulasan' : finalKind(tx);
    const r = await sendWhatsApp(to, waPesan(kind, tx, env.publicWebUrl));
    if (!r.ok) throw bad(r.error ?? 'Gagal mengirim WhatsApp');
    if (lain) {
      await audit(id, s.nama, 'tx.whatsapp', { to, kind, refId: r.refId, nomorLain: true, role: s.role });
      return { ok: true, to };
    }
    if (ulasan) {
      await q(
        `UPDATE transactions SET google_review = 'diminta', google_review_requested_at = COALESCE(google_review_requested_at, now())
          WHERE id = $1 AND google_review = 'belum'`,
        [id],
      );
    } else await q('UPDATE transactions SET wa_sent_at = now() WHERE id = $1', [id]);
    await audit(id, s.nama, 'tx.whatsapp', { to, kind, refId: r.refId });
    await publishTx(tx.counter.id);
    return { ok: true, to };
  });
}
