// Finance pusat: pembayaran transaksi semua cabang dalam cakupannya.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { audit, one, q } from '../db.ts';
import { type StaffSession } from '../auth.ts';
import { notaUrlOf, pihak2View } from '../txview.ts';
import { saveFile, fileUrl } from '../storage.ts';
import { publishTx } from '../realtime.ts';
import { HttpError, PEGANG_MENIT, bad, cabangGrup, cakupanFinance, decodeUpload, dipegangLain, payout, staffOf } from './bersama.ts';
import { env } from '../env.ts';
import { financePdf, financeXlsx, type BarisEkspor, type DataEkspor } from '../financeexport.ts';
import { kembalikanRevisi } from './revisi.ts';

export async function financeRoutes(app: FastifyInstance) {
  // ---------- Finance pusat: payouts of every branch ----------
  const financeOf = (req: FastifyRequest) => {
    const s = staffOf(req);
    if (s.role !== 'finance' && s.role !== 'superadmin') throw new HttpError(403, 'Khusus finance');
    return s;
  };
  /**
   * Branches a finance account may see and pay. In a group (finance_grup): that group's branches. Without a group
   * (finance pusat): every branch except those held by a group that has an active finance account, so a branch
   * assigned to a group's finance is theirs alone. null = everything (admin pusat).
   */
  const txFinance = async (s: StaffSession, id: string) => {
    const { cabang } = await cakupanFinance(s);
    const t = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT * FROM transactions WHERE id = $1', [id]) : null;
    if (!t || t.jenis === 'beli' || (cabang && !cabang.includes(t.branch_id))) throw new HttpError(404, 'Transaksi tidak ditemukan');
    return t;
  };

  type Saring = { grup?: string; status?: string; branch?: string; q?: string; demo?: string; oleh?: string; sejak?: string; dari?: string; sampai?: string; tgl?: string };
  const tglOk = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
  /**
   * Filter of the list, the totals and the export: status tab, branch, search, demo, payer, and a period in WIB
   * days (dari/sampai, inclusive) on the transaction date or, with tgl=bayar, the payout date.
   */
  const saring = (f: Saring) => ({
    status: ['menunggu_pembayaran', 'dibayar', 'lunas'].includes(f.status ?? '') ? [f.status!] : ['menunggu_pembayaran', 'dibayar', 'lunas'],
    branch: /^[0-9a-f-]{36}$/.test(f.branch ?? '') ? f.branch! : null,
    q: f.q?.trim() || null,
    demo: f.demo === '1',
    oleh: /^[0-9a-f-]{36}$/.test(f.oleh ?? '') ? f.oleh! : null,
    perlu: f.status === 'menunggu_pembayaran',
    dari: tglOk(f.dari),
    sampai: tglOk(f.sampai),
    bayar: f.tgl === 'bayar',
  });
  // the period, on t (transactions): $a = dari, $b = sampai, $c = on the payout date
  const periode = (a: number, b: number, c: number) =>
    `($${a}::date IS NULL OR (CASE WHEN $${c} THEN t.paid_at ELSE t.created_at END) >= ($${a}::date::timestamp AT TIME ZONE 'Asia/Jakarta'))
     AND ($${b}::date IS NULL OR (CASE WHEN $${c} THEN t.paid_at ELSE t.created_at END) < (($${b}::date + 1)::timestamp AT TIME ZONE 'Asia/Jakarta'))`;

  const daftar = async (s: ReturnType<typeof saring>, cabang: string[] | null, limit: number) =>
    q(
      `SELECT t.id, t.no, t.status, t.step, t.jenis, t.total, t.bank, t.bank2, t.split_jumlah1, t.split_pihak2, t.paid_proof2_path, t.pembayaran, t.paid_at, t.received_at, t.created_at, t.demo, t.paid_by, t.paid_by_nama,
              t.hs_validated_at, t.hs_validated_nama, t.paid_proof_path, t.pusat_ttd_at, t.pusat_ttd_nama,
              t.revisi_n, t.revisi_ubah, t.revisi_ke, t.revisi_dari, t.revisi_alasan, t.revisi_oleh, t.revisi_at,
              CASE WHEN t.fin_pegang_at > now() - interval '${PEGANG_MENIT} minutes' THEN t.fin_pegang_by END AS pegang_by,
              CASE WHEN t.fin_pegang_at > now() - interval '${PEGANG_MENIT} minutes' THEN t.fin_pegang_nama END AS pegang_nama, t.customer->>'nama' AS nama, t.customer->>'hp' AS hp, b.id AS branch_id, b.nama AS branch, c.nama AS counter,
              s.nama AS staff, (SELECT d.signed_at FROM documents d WHERE d.tx_id = t.id AND d.kind = 'persetujuan') AS signed_at,
              (SELECT count(*)::int FROM items i WHERE i.tx_id = t.id) AS n_item,
              ARRAY(SELECT w.jenis FROM berkas_wajib w WHERE w.tx_id = t.id AND w.diganti_at IS NULL ORDER BY w.jenis) AS berkas,
              (t.pembayaran->>'metode' = 'tunai' AND c.active_tx_id IS DISTINCT FROM t.id) AS tunai_ditinggal
         FROM transactions t JOIN branches b ON b.id = t.branch_id JOIN counters c ON c.id = t.counter_id JOIN staff s ON s.id = t.staff_id
        WHERE t.jenis <> 'beli' AND t.status = ANY($1::text[])
          -- "Perlu dibayar" is Finance's to-do list: cash is handed over by CS at the counter, so it is left out
          -- there while the counter still serves it (still listed under "Semua" and, once paid, "Selesai").
          -- CS closed the service without recording the cash payout: Finance's to settle.
          AND NOT ($6 AND t.status = 'menunggu_pembayaran' AND t.pembayaran->>'metode' = 'tunai' AND c.active_tx_id IS NOT DISTINCT FROM t.id)
          AND ($2::uuid IS NULL OR t.branch_id = $2) AND ($4 OR NOT t.demo)
          AND ($3::text IS NULL OR t.no ILIKE '%' || $3 || '%' OR t.customer->>'nama' ILIKE '%' || $3 || '%')
          AND ($5::uuid IS NULL OR t.paid_by = $5) AND ($7::uuid[] IS NULL OR t.branch_id = ANY($7))
          AND ${periode(8, 9, 10)}
        ORDER BY (t.status = 'menunggu_pembayaran') DESC, COALESCE(t.paid_at, t.created_at) DESC LIMIT ${limit}`,
      [s.status, s.branch, s.q, s.demo, s.oleh, s.perlu, cabang, s.dari, s.sampai, s.bayar],
    );

  app.get('/api/finance/tx', async (req) => {
    const fs = financeOf(req);
    const { grup, dipegangGrup } = await cakupanFinance(fs);
    const f = req.query as Saring;
    const sr = saring(f);
    const cabang = await cabangGrup(f.grup);
    const rows = await daftar(sr, cabang, 300);
    // Who paid out what by transfer: every finance account (also those with nothing yet) + anyone else who recorded a
    // transfer payout. Cash handed over by the CS is not a finance payout and stays out.
    const rekap = await q(
      `SELECT s.id, s.nama, s.username, s.role,
              count(t.id)::int AS n, COALESCE(sum(t.total), 0)::bigint AS total,
              count(t.id) FILTER (WHERE t.paid_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Jakarta') AT TIME ZONE 'Asia/Jakarta')::int AS n_hari_ini,
              max(t.paid_at) AS terakhir
         FROM staff s
         LEFT JOIN transactions t ON t.paid_by = s.id AND t.jenis <> 'beli' AND t.status IN ('dibayar','lunas') AND ($1 OR NOT t.demo)
              AND t.pembayaran->>'metode' IS DISTINCT FROM 'tunai'
              AND ($2::uuid IS NULL OR t.branch_id = $2) AND ($3::uuid[] IS NULL OR t.branch_id = ANY($3)) AND ${periode(4, 5, 6)}
        WHERE s.role = 'finance' OR t.id IS NOT NULL
        GROUP BY s.id ORDER BY (s.role = 'finance') DESC, s.nama`,
      [sr.demo, sr.branch, cabang, sr.dari, sr.sampai, sr.bayar],
    );
    const sum = await q(
      `SELECT status, count(*)::int AS n, COALESCE(sum(total),0)::bigint AS total FROM transactions t
        WHERE jenis <> 'beli' AND status IN ('menunggu_pembayaran','dibayar','lunas') AND ($1 OR NOT demo)
          AND NOT (status = 'menunggu_pembayaran' AND pembayaran->>'metode' = 'tunai' AND EXISTS (SELECT 1 FROM counters c WHERE c.active_tx_id = t.id))
          AND ($2::uuid IS NULL OR branch_id = $2) AND ($3::uuid[] IS NULL OR branch_id = ANY($3)) AND ${periode(4, 5, 6)} GROUP BY status`,
      [sr.demo, sr.branch, cabang, sr.dari, sr.sampai, sr.bayar],
    );
    // Demo transactions waiting for a payout while the page hides them: the page says so, so they are not taken for lost.
    const demoPerlu =
      f.demo === '1'
        ? 0
        : (
            await one(
              `SELECT count(*)::int AS n FROM transactions t
                WHERE t.demo AND t.jenis <> 'beli' AND t.status = 'menunggu_pembayaran' AND ($1::uuid[] IS NULL OR t.branch_id = ANY($1))
                  AND NOT (t.pembayaran->>'metode' = 'tunai' AND EXISTS (SELECT 1 FROM counters c WHERE c.active_tx_id = t.id))`,
              [cabang],
            )
          ).n;
    // Beli emas waiting for Finance to confirm the buyer's money came in (the "Uang masuk" page, which has no group
    // filter: counted over everything this account reaches, not the group picked here).
    const { cabang: cakupan } = await cakupanFinance(fs);
    const masukMenunggu = (
      await one(
        `SELECT count(*)::int AS n FROM transactions t WHERE t.jenis = 'beli' AND t.status = 'menunggu_pembayaran' AND t.masuk_diajukan_at IS NOT NULL
            AND t.hs_validated_at IS NOT NULL AND ($1 OR NOT t.demo) AND ($2::uuid[] IS NULL OR t.branch_id = ANY($2))`,
        [f.demo === '1', cakupan],
      )
    ).n;
    // Transfers that became payable since the page last looked (?sejak=ISO): the page notifies Finance of them.
    const sejak = f.sejak && !Number.isNaN(Date.parse(f.sejak)) ? new Date(f.sejak) : null;
    const baru = sejak
      ? await q(
          `SELECT t.id, t.no, t.total, b.nama AS branch FROM transactions t JOIN branches b ON b.id = t.branch_id
            WHERE t.jenis <> 'beli' AND t.status = 'menunggu_pembayaran' AND t.pembayaran->>'metode' IS DISTINCT FROM 'tunai'
              AND ($1 OR NOT t.demo) AND ($2::uuid[] IS NULL OR t.branch_id = ANY($2))
              AND COALESCE(t.hs_validated_at, t.created_at) > $3
            ORDER BY COALESCE(t.hs_validated_at, t.created_at) LIMIT 20`,
          [f.demo === '1', cabang, sejak],
        )
      : [];
    return {
      grup,
      dipegangGrup,
      now: new Date().toISOString(),
      baru: baru.map((r) => ({ ...r, total: Number(r.total) })),
      demoPerlu,
      masukMenunggu,
      ringkasan: Object.fromEntries(sum.map((r) => [r.status, { n: r.n, total: Number(r.total) }])),
      rekap: rekap.map((r) => ({ ...r, total: Number(r.total) })),
      rows: rows.map(({ paid_proof_path, paid_proof2_path, split_jumlah1, split_pihak2, ...r }) => ({
        ...r,
        total: Number(r.total),
        split: split_jumlah1 != null ? { jumlah1: Number(split_jumlah1), pihak2: pihak2View(split_pihak2) } : null,
        paidProofUrl: fileUrl(paid_proof_path),
        paidProof2Url: fileUrl(paid_proof2_path),
        notaUrl: notaUrlOf(r.id, r.status),
      })),
    };
  });

  // The list as Excel (?format=xlsx) or PDF (?format=pdf), with the page's filter and without its 300-row cap.
  app.get('/api/finance/export', async (req, reply) => {
    const fs = financeOf(req);
    const f = req.query as Saring & { format?: string };
    const cabang = await cabangGrup(f.grup);
    const grupNama = cabang ? ((await one('SELECT nama FROM finance_grup WHERE id = $1', [f.grup]))?.nama as string) : null;
    const format = f.format === 'pdf' ? 'pdf' : 'xlsx';
    const sr = saring(f);
    const rows = await daftar(sr, cabang, 20_000);
    const label = (v: string) => new Date(`${v}T00:00:00+07:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' });
    const keterangan = [
      `Status: ${sr.status.length > 1 ? 'semua' : sr.status[0] === 'menunggu_pembayaran' ? 'perlu dibayar' : 'selesai'}`,
      ...(grupNama ? [`Grup: ${grupNama}`] : []),
      `Cabang: ${sr.branch ? ((await one('SELECT nama FROM branches WHERE id = $1', [sr.branch]))?.nama ?? '–') : 'semua'}`,
      ...(sr.dari || sr.sampai
        ? [`Periode (${sr.bayar ? 'tanggal dibayar' : 'tanggal transaksi'}): ${sr.dari ? label(sr.dari) : 'awal'} – ${sr.sampai ? label(sr.sampai) : 'hari ini'}`]
        : []),
      ...(sr.oleh ? [`Dibayar oleh: ${(await one('SELECT nama FROM staff WHERE id = $1', [sr.oleh]))?.nama ?? '–'}`] : []),
      ...(sr.q ? [`Cari: "${sr.q}"`] : []),
      ...(sr.demo ? ['Termasuk transaksi demo'] : []),
    ];
    const data: DataEkspor = {
      wilayah: grupNama ? `Finance · grup ${grupNama}` : 'Finance · semua cabang',
      saring: keterangan,
      dibuatOleh: fs.nama,
      dibuatPada: new Date(),
      rows: rows.map((r) => {
        const nota = notaUrlOf(r.id, r.status);
        return { ...r, total: Number(r.total), notaUrl: nota ? `${env.publicWebUrl}${nota}` : null } as BarisEkspor;
      }),
    };
    const buf = format === 'pdf' ? await financePdf(data) : await financeXlsx(data);
    // customer names, phone numbers and accounts leave the system: on record who took them
    await audit(null, `${fs.nama} (${fs.role})`, 'finance.export', { format, n: rows.length, saring: keterangan });
    const hari = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });
    return reply
      .header('content-type', format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', `attachment; filename="Pembayaran-penjual-${grupNama ? `grup-${grupNama.replace(/[^A-Za-z0-9]+/g, '')}-` : ''}${hari}.${format}"`)
      .header('cache-control', 'no-store')
      .send(buf);
  });

  app.get('/api/finance/branches', async (req) => {
    const { cabang } = await cakupanFinance(financeOf(req));
    return q(
      `SELECT b.id, b.nama, g.grup_id FROM branches b LEFT JOIN finance_grup_cabang g ON g.branch_id = b.id WHERE $1::uuid[] IS NULL OR b.id = ANY($1) ORDER BY b.nama`,
      [cabang],
    );
  });

  // Finance groups (categories): the group filter of the list and export, and each account's own group.
  app.get('/api/finance/grup', async (req) => {
    const { grup } = await cakupanFinance(financeOf(req));
    const rows = await q(
      `SELECT g.id, g.nama, g.jam, count(c.branch_id)::int AS n_cabang FROM finance_grup g LEFT JOIN finance_grup_cabang c ON c.grup_id = g.id GROUP BY g.id ORDER BY g.nama`,
    );
    return { milik: grup?.id ?? null, grup: rows };
  });

  // One finance officer works a transaction at a time: opening it takes the hold, which others see and which
  // blocks their pay / sign / undo until released or idle for PEGANG_MENIT minutes. Re-taken while open (heartbeat).
  app.post('/api/finance/tx/:id/pegang', async (req) => {
    const s = financeOf(req);
    const t = await txFinance(s, (req.params as { id: string }).id);
    const r = await q(
      `UPDATE transactions SET fin_pegang_by = $2, fin_pegang_nama = $3, fin_pegang_at = now()
        WHERE id = $1 AND (fin_pegang_by IS NULL OR fin_pegang_by = $2 OR fin_pegang_at IS NULL OR fin_pegang_at < now() - interval '${PEGANG_MENIT} minutes')
        RETURNING id`,
      [t.id, s.sid, s.nama],
    );
    if (!r.length) {
      const k = await one('SELECT fin_pegang_nama FROM transactions WHERE id = $1', [t.id]);
      return { ok: false, oleh: k?.fin_pegang_nama ?? 'petugas lain' };
    }
    if (t.fin_pegang_by !== s.sid) await audit(t.id, `${s.nama} (${s.role})`, 'finance.pegang', {});
    await publishTx(t.counter_id);
    return { ok: true };
  });
  app.post('/api/finance/tx/:id/lepas', async (req) => {
    const s = financeOf(req);
    const t = await txFinance(s, (req.params as { id: string }).id);
    const r = await q(`UPDATE transactions SET fin_pegang_by = NULL, fin_pegang_nama = NULL, fin_pegang_at = NULL WHERE id = $1 AND fin_pegang_by = $2 RETURNING id`, [t.id, s.sid]);
    if (r.length) await publishTx(t.counter_id);
    return { ok: true };
  });
  const cekPegang = (t: any, s: StaffSession) => {
    const lain = dipegangLain(t, s.sid);
    if (lain) throw new HttpError(409, `Transaksi sedang dipegang ${lain}`);
  };

  app.post('/api/finance/tx/:id/paid', { bodyLimit: 24 * 1024 * 1024 }, async (req) => {
    const s = financeOf(req);
    const t = await txFinance(s, (req.params as { id: string }).id);
    if (t.status !== 'menunggu_pembayaran') throw bad('Transaksi tidak sedang menunggu pembayaran');
    cekPegang(t, s);
    await payout(t, s, (req.body as any)?.bukti, (req.body as any)?.bukti2);
    await q('UPDATE transactions SET fin_pegang_by = NULL, fin_pegang_nama = NULL, fin_pegang_at = NULL WHERE id = $1', [t.id]);
    return { ok: true };
  });

  // "Diketahui Pusat" on the nota: admin pusat or a finance account holding the branch signs once, after the Head
  // Store validated (also after payment). Does not hold the payout.
  app.post('/api/finance/tx/:id/ttd-pusat', { bodyLimit: 2 * 1024 * 1024 }, async (req) => {
    const s = financeOf(req);
    const t = await txFinance(s, (req.params as { id: string }).id);
    if (!t.hs_validated_at || !['menunggu_pembayaran', 'dibayar', 'lunas'].includes(t.status)) throw bad('Nota ditandatangani Pusat setelah Head Store memvalidasi');
    if (t.pusat_ttd_path) throw bad('Nota ini sudah ditandatangani Pusat');
    cekPegang(t, s);
    const ttd = String((req.body as any)?.ttd ?? '');
    if (!ttd) throw bad('Tanda tangan wajib diisi');
    const img = decodeUpload(ttd, false);
    if (img.buf.length > 1024 * 1024) throw bad('Gambar tanda tangan terlalu besar');
    const path = await saveFile('ttd', img.buf, img.ext);
    const r = await q(
      `UPDATE transactions SET pusat_ttd_path = $2, pusat_ttd_nama = $3, pusat_ttd_at = now() WHERE id = $1 AND pusat_ttd_path IS NULL RETURNING id`,
      [t.id, path, s.nama],
    );
    if (!r.length) throw bad('Nota ini sudah ditandatangani Pusat');
    await audit(t.id, `${s.nama} (pusat)`, 'pusat.ttd', { path, role: s.role });
    await publishTx(t.counter_id);
    return { ok: true };
  });

  // Data missing or not matching: back to the branch before paying. To the Head Store, which fixes it or passes it on
  // to the CS ('cs' sends it straight to the CS). The Head Store validates again, then it is payable again.
  app.post('/api/finance/tx/:id/kembalikan', async (req) => {
    const s = financeOf(req);
    const t = await txFinance(s, (req.params as { id: string }).id);
    cekPegang(t, s);
    const b = (req.body ?? {}) as { ke?: string; alasan?: string };
    await kembalikanRevisi(t, { ke: b.ke === 'cs' ? 'cs' : 'headstore', dari: 'finance', alasan: String(b.alasan ?? ''), oleh: s.nama, aktor: `${s.nama} (finance)` });
    return { ok: true };
  });

  // Undo a payout recorded by mistake (wrong proof / transfer failed). Sell flow has no receipt signature any
  // more, so a paid (lunas) payout can be undone; the old flow's signed receipts (received_at) cannot.
  app.post('/api/finance/tx/:id/batal-bayar', async (req) => {
    const s = financeOf(req);
    const t = await txFinance(s, (req.params as { id: string }).id);
    if (!['dibayar', 'lunas'].includes(t.status) || !t.paid_at || t.received_at) throw bad('Hanya pembayaran yang belum ditandatangani penjual yang bisa dibatalkan');
    const alasan = String((req.body as any)?.alasan ?? '').trim().slice(0, 200);
    if (alasan.length < 5) throw bad('Tulis alasan pembatalan pembayaran');
    cekPegang(t, s);
    await q(
      `UPDATE transactions SET status = 'menunggu_pembayaran', step = 'pembayaran', paid_at = NULL, completed_at = NULL, paid_proof_path = NULL, paid_proof2_path = NULL, bukti_rekening = '[]', bukti_bagian = '[]', paid_by = NULL, paid_by_nama = NULL
        WHERE id = $1 AND status IN ('dibayar', 'lunas') AND received_at IS NULL`,
      [t.id],
    );
    await audit(t.id, `${s.nama} (finance)`, 'tx.unpaid', { alasan, bukti: t.paid_proof_path, sebelumnya: t.paid_by_nama });
    await publishTx(t.counter_id);
    return { ok: true };
  });
}
