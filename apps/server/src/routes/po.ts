// PO (pre-order) beli LM: the list of a store's orders, the Head Store marking the goods arrived (and changing the
// estimated arrival), and a CS starting the pickup at a counter. The order itself is an ordinary beli transaction
// with `po` set (see routes/beli.ts, the tablet's approve, Head Store / Finance verification of the payment).
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { PO_TAHAP_LABEL, poTahap, type PoTahap } from '@rajaemas/shared';
import { audit, one, pool, q } from '../db.ts';
import { type StaffSession } from '../auth.ts';
import { notaUrlOf, tglIso } from '../txview.ts';
import { publishTx } from '../realtime.ts';
import { catatLayanan } from '../antrian.ts';
import { HttpError, autoWhatsApp, bad, cekEstimasi, counterForStaff, isAdmin, staffOf } from './bersama.ts';

const UUID = /^[0-9a-f-]{36}$/;
const TAHAP = Object.keys(PO_TAHAP_LABEL) as PoTahap[];

/** SQL condition per tahap (same rules as poTahap). */
const TAHAP_SQL: Record<PoTahap, string> = {
  dipesan: "t.status IN ('aktif','menunggu_pembayaran')",
  menunggu_barang: "t.status = 'dibayar' AND t.po_tiba_at IS NULL",
  tiba: "t.status = 'dibayar' AND t.po_tiba_at IS NOT NULL",
  diambil: "t.status = 'lunas'",
  batal: "t.status = 'batal'",
};

export async function poRoutes(app: FastifyInstance) {
  /** Store staff see their own store; Finance and admin pusat every store (optionally one). */
  const lihatOf = (req: FastifyRequest) => {
    const s = staffOf(req);
    if (!['cs', 'headstore', 'admin', 'superadmin', 'finance'].includes(s.role)) throw new HttpError(403, 'Tidak punya akses ke daftar PO');
    return s;
  };
  /** Marking arrival and changing the estimate: the Head Store (or admin) of the store. */
  const headStoreOf = (req: FastifyRequest) => {
    const s = staffOf(req);
    if (s.role !== 'headstore' && !isAdmin(s.role)) throw new HttpError(403, 'Khusus Head Store');
    return s;
  };
  const poOf = async (s: StaffSession, id: string) => {
    const t = UUID.test(id) ? await one('SELECT * FROM transactions WHERE id = $1 AND branch_id = $2 AND po', [id, s.branchId]) : null;
    if (!t) throw new HttpError(404, 'PO tidak ditemukan');
    return t;
  };

  app.get('/api/po', async (req) => {
    const s = lihatOf(req);
    const f = req.query as { tahap?: string; q?: string; cabang?: string; demo?: string };
    const semua = s.role === 'finance' || s.role === 'superadmin';
    const cabang = semua ? (f.cabang && UUID.test(f.cabang) ? f.cabang : null) : s.branchId;
    const tahap = TAHAP.includes(f.tahap as PoTahap) ? (f.tahap as PoTahap) : null;
    const cari = f.q?.trim() || null;
    // demo orders show at the store (a demo account there made them), elsewhere only on request
    const demo = !semua || f.demo === '1';
    const rows = await q(
      `SELECT t.id, t.no, t.status, t.step, t.total, t.pembayaran, t.demo, t.created_at, t.po_estimasi, t.po_dipesan_at, t.po_tiba_at, t.po_tiba_nama,
              t.po_ambil_at, t.po_ambil_nama, t.received_at, t.customer->>'nama' AS nama, t.customer->>'hp' AS hp, b.nama AS branch, st.nama AS staff,
              (SELECT c.nama FROM counters c WHERE c.active_tx_id = t.id LIMIT 1) AS di_counter,
              (SELECT json_agg(json_build_object('nama', x.nama, 'jenis', x.jenis, 'berat', x.berat, 'harga', x.harga, 'serial', x.serial) ORDER BY x.no)
                 FROM beli_items x WHERE x.tx_id = t.id) AS keping
         FROM transactions t JOIN branches b ON b.id = t.branch_id JOIN staff st ON st.id = t.staff_id
        WHERE t.po AND t.jenis = 'beli' AND ($1::uuid IS NULL OR t.branch_id = $1) AND ($2 OR NOT t.demo)
          AND ${tahap ? TAHAP_SQL[tahap] : 'TRUE'}
          AND ($3::text IS NULL OR t.no ILIKE '%' || $3 || '%' OR t.customer->>'nama' ILIKE '%' || $3 || '%' OR t.customer->>'hp' ILIKE '%' || $3 || '%')
        ORDER BY CASE WHEN t.status = 'dibayar' AND t.po_tiba_at IS NOT NULL THEN 0 WHEN t.status = 'dibayar' THEN 1 WHEN t.status IN ('aktif','menunggu_pembayaran') THEN 2 ELSE 3 END,
                 t.po_estimasi NULLS LAST, t.created_at DESC
        LIMIT 300`,
      [cabang, demo, cari],
    );
    const n = await one(
      `SELECT ${TAHAP.map((k) => `count(*) FILTER (WHERE ${TAHAP_SQL[k]})::int AS ${k}`).join(', ')}
         FROM transactions t WHERE t.po AND t.jenis = 'beli' AND ($1::uuid IS NULL OR t.branch_id = $1) AND ($2 OR NOT t.demo)`,
      [cabang, demo],
    );
    return {
      jumlah: n,
      rows: rows.map(({ po_estimasi, po_dipesan_at, po_tiba_at, po_ambil_at, received_at, created_at, keping, ...r }) => ({
        ...r,
        total: Number(r.total),
        tahap: poTahap({ status: r.status, po: { tibaAt: po_tiba_at?.toISOString() ?? null } }),
        estimasi: po_estimasi ? tglIso(po_estimasi) : null,
        // late: paid, not arrived, the estimated day has passed
        terlambat: r.status === 'dibayar' && !po_tiba_at && !!po_estimasi && tglIso(po_estimasi) < new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10),
        createdAt: created_at.toISOString(),
        dipesanAt: po_dipesan_at?.toISOString() ?? null,
        tibaAt: po_tiba_at?.toISOString() ?? null,
        ambilAt: po_ambil_at?.toISOString() ?? null,
        diambilAt: received_at?.toISOString() ?? null,
        keping: (keping ?? []).map((k: any) => ({ ...k, berat: Number(k.berat), harga: Number(k.harga) })),
        notaUrl: notaUrlOf(r.id, r.status),
      })),
    };
  });

  // The ordered bars arrived at the store: the customer is told over WhatsApp and any CS of the store can start the pickup.
  app.post('/api/po/:id/tiba', async (req) => {
    const s = headStoreOf(req);
    const t = await poOf(s, (req.params as { id: string }).id);
    if (t.status !== 'dibayar') throw bad(t.status === 'lunas' ? 'PO ini sudah diambil' : 'PO belum lunas — barang ditandai tiba setelah pembayaran tercatat');
    const r = await q(
      `UPDATE transactions SET po_tiba_at = now(), po_tiba_nama = $2 WHERE id = $1 AND po AND status = 'dibayar' AND po_tiba_at IS NULL RETURNING id`,
      [t.id, s.nama],
    );
    if (!r.length) throw bad('Barang PO ini sudah ditandai tiba');
    await audit(t.id, `${s.nama} (${s.role === 'headstore' ? 'Head Store' : s.role})`, 'po.tiba', { estimasi: t.po_estimasi ? tglIso(t.po_estimasi) : null });
    await publishTx(t.counter_id);
    void autoWhatsApp(t.id, 'po_tiba');
    return { ok: true };
  });

  // Marked by mistake: undone while the pickup has not started.
  app.post('/api/po/:id/tiba-batal', async (req) => {
    const s = headStoreOf(req);
    const t = await poOf(s, (req.params as { id: string }).id);
    const alasan = String((req.body as any)?.alasan ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (alasan.length < 3) throw bad('Tulis alasannya');
    const r = await q(
      `UPDATE transactions SET po_tiba_at = NULL, po_tiba_nama = NULL
        WHERE id = $1 AND po AND status = 'dibayar' AND step = 'selesai' AND po_tiba_at IS NOT NULL RETURNING id`,
      [t.id],
    );
    if (!r.length) throw bad('Tanda tiba hanya bisa dibatalkan sebelum pengambilan dimulai');
    await audit(t.id, `${s.nama} (${s.role === 'headstore' ? 'Head Store' : s.role})`, 'po.tiba_batal', { alasan });
    await publishTx(t.counter_id);
    return { ok: true };
  });

  app.post('/api/po/:id/estimasi', async (req) => {
    const s = headStoreOf(req);
    const t = await poOf(s, (req.params as { id: string }).id);
    if (!['aktif', 'menunggu_pembayaran', 'dibayar'].includes(t.status) || t.po_tiba_at) throw bad('Perkiraan tiba hanya diubah selama barang belum tiba');
    const ke = cekEstimasi((req.body as any)?.estimasi);
    if (!ke) throw bad('Pilih tanggal perkiraan tiba');
    const dari = t.po_estimasi ? tglIso(t.po_estimasi) : null;
    await q('UPDATE transactions SET po_estimasi = $2 WHERE id = $1', [t.id, ke]);
    await audit(t.id, `${s.nama} (${s.role === 'headstore' ? 'Head Store' : s.role})`, 'po.estimasi', { dari, ke });
    await publishTx(t.counter_id);
    return { ok: true, estimasi: ke };
  });

  // The customer came back for the bars: the order moves to this counter (its tablet shows the handover), the CS enters
  // every serial number, the customer checks them on the packs and signs. Only at the store that took the order.
  app.post('/api/counters/:cid/po-ambil', async (req) => {
    const s = staffOf(req);
    if (!['cs', 'headstore', 'admin'].includes(s.role)) throw new HttpError(403, 'Pengambilan PO dilakukan CS di counter');
    const { cid } = req.params as { cid: string };
    const c = await counterForStaff(s, cid);
    const id = String((req.body as any)?.id ?? '');
    const t = await poOf(s, id);
    if (t.status !== 'dibayar') throw bad(t.status === 'lunas' ? 'PO ini sudah diambil' : 'PO belum lunas');
    if (!t.po_tiba_at) throw bad('Barang PO ini belum ditandai tiba oleh Head Store');
    const client = await pool.connect();
    let lama: string | null = null;
    let dariCounter: string | null = null;
    try {
      await client.query('BEGIN');
      const kunci = (await client.query('SELECT active_tx_id FROM counters WHERE id = $1 FOR UPDATE', [cid])).rows[0];
      if (kunci?.active_tx_id && kunci.active_tx_id !== t.id) {
        const cur = (await client.query('SELECT status FROM transactions WHERE id = $1', [kunci.active_tx_id])).rows[0];
        if (cur?.status === 'aktif') throw bad('Masih ada transaksi aktif di counter ini');
        lama = kunci.active_tx_id;
      }
      // still open on the counter that took the order (never closed), or a pickup started elsewhere and left
      dariCounter = (await client.query('UPDATE counters SET active_tx_id = NULL WHERE active_tx_id = $1 AND id <> $2 RETURNING id', [t.id, cid])).rows[0]?.id ?? null;
      const r = await client.query(
        `UPDATE transactions SET counter_id = $2, step = 'tanda_terima', po_ambil_at = COALESCE(po_ambil_at, now()), po_ambil_nama = $3
          WHERE id = $1 AND po AND status = 'dibayar' AND po_tiba_at IS NOT NULL RETURNING id`,
        [t.id, cid, s.nama],
      );
      if (!r.rowCount) throw bad('Status PO sudah berubah — muat ulang halaman');
      await client.query('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [t.id, cid]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    await audit(t.id, s.nama, 'po.ambil', { counter: c.nama, counterId: cid, ...(t.counter_id !== cid ? { dariCounter: t.counter_id } : {}) });
    if (lama) await catatLayanan('service.finished', lama, { diganti: true });
    if (dariCounter) await publishTx(dariCounter);
    await publishTx(cid);
    return { ok: true };
  });
}
