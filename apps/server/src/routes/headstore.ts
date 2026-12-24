// Head Store: validasi transaksi jual cabangnya sebelum Finance membayar, dan pembayaran beli emas yang dicatat CS
// sebelum Finance memverifikasi uang masuk.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ALASAN_HEAD_STORE } from '@rajaemas/shared';
import { audit, one, pool, q, urutCounter } from '../db.ts';
import { type StaffSession } from '../auth.ts';
import { loadTx } from '../txview.ts';
import { saveFile } from '../storage.ts';
import { publishTx } from '../realtime.ts';
import { HttpError, autoWhatsApp, bad, batalkan, decodeUpload, isAdmin, reconnectEdges, staffOf } from './bersama.ts';

export async function headStoreRoutes(app: FastifyInstance) {
  // ---------- Head Store: validates each sell transaction of its branch before Finance pays ----------
  // After the customer signs the BAST the transaction waits here (menunggu_validasi). Validasi → Finance
  // (transfer) or CS (cash) pays; the customer's tablet says the money is on its way. Tolak → batal.
  const headStoreOf = (req: FastifyRequest) => {
    const s = staffOf(req);
    if (s.role !== 'headstore' && !isAdmin(s.role)) throw new HttpError(403, 'Khusus Head Store');
    return s;
  };
  const hsTx = async (s: StaffSession, id: string) => {
    const t = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT * FROM transactions WHERE id = $1 AND branch_id = $2', [id, s.branchId]) : null;
    if (!t) throw new HttpError(404, 'Transaksi tidak ditemukan');
    return t;
  };
  // Beli emas: the CS recorded the buyer's payment; the Head Store checks it before Finance verifies the money came in.
  const BELI_PERLU = "t.jenis = 'beli' AND t.status = 'menunggu_pembayaran' AND t.masuk_diajukan_at IS NOT NULL AND t.hs_validated_at IS NULL";
  const JUAL_PERLU = "t.jenis <> 'beli' AND t.status = 'menunggu_validasi'";

  app.get('/api/headstore/tx', async (req) => {
    const s = headStoreOf(req);
    const f = req.query as { tab?: string; q?: string; demo?: string };
    const tab = ['perlu', 'divalidasi', 'ditolak'].includes(f.tab ?? '') ? f.tab! : 'perlu';
    // Waiting requests always show, demo ones too (labelled DEMO): a demo account at this branch is waiting for them.
    const demo = tab === 'perlu' || f.demo === '1';
    const where =
      tab === 'perlu'
        ? `((${JUAL_PERLU}) OR (${BELI_PERLU}))`
        : tab === 'divalidasi'
          ? 't.hs_validated_at IS NOT NULL'
          : "t.status = 'batal' AND EXISTS (SELECT 1 FROM audit_log a WHERE a.tx_id = t.id AND a.action = 'hs.tolak')";
    const rows = await q(
      `SELECT t.id, t.no, t.jenis, t.status, t.total, t.bank, t.pembayaran, t.demo, t.created_at, t.hs_validated_at, t.hs_validated_nama, t.paid_at,
              t.revisi_ke, t.revisi_dari, t.revisi_alasan, t.revisi_n, t.masuk_diajukan_at, t.masuk_verif_at,
              t.customer->>'nama' AS nama, c.nama AS counter, st.nama AS staff,
              (SELECT d.signed_at FROM documents d WHERE d.tx_id = t.id AND d.kind = 'persetujuan') AS signed_at,
              CASE WHEN t.jenis = 'beli' THEN (SELECT count(*) FROM beli_items x WHERE x.tx_id = t.id)
                   ELSE (SELECT count(*) FROM items i WHERE i.tx_id = t.id) END::int AS n_item
         FROM transactions t JOIN counters c ON c.id = t.counter_id JOIN staff st ON st.id = t.staff_id
        WHERE t.branch_id = $1 AND ${where} AND ($3 OR NOT t.demo)
          AND ($2::text IS NULL OR t.no ILIKE '%' || $2 || '%' OR t.customer->>'nama' ILIKE '%' || $2 || '%')
        ORDER BY ${tab === 'perlu' ? 'COALESCE(t.masuk_diajukan_at, t.created_at) ASC' : 'COALESCE(t.hs_validated_at, t.completed_at, t.created_at) DESC'} LIMIT 200`,
      [s.branchId, f.q?.trim() || null, demo],
    );
    const perlu = await one(
      `SELECT count(*)::int AS n, COALESCE(sum(t.total), 0)::bigint AS total FROM transactions t
        WHERE t.branch_id = $1 AND ((${JUAL_PERLU}) OR (${BELI_PERLU}))`,
      [s.branchId],
    );
    return { tab, perlu: { n: perlu.n, total: Number(perlu.total) }, rows: rows.map((r) => ({ ...r, total: Number(r.total) })) };
  });

  app.get('/api/headstore/tx/:id', async (req) => {
    const s = headStoreOf(req);
    const t = await hsTx(s, (req.params as { id: string }).id);
    const tx = await loadTx(t.id);
    // Rejected by the Head Store: who, when and why (from the audit log)
    const tolak = await one(`SELECT actor, data, at FROM audit_log WHERE tx_id = $1 AND action = 'hs.tolak' ORDER BY at DESC LIMIT 1`, [t.id]);
    return { ...tx, penolakan: tolak ? { alasan: tolak.data?.alasan ?? null, oleh: String(tolak.actor).replace(/ \(Head Store\)$/, ''), at: tolak.at.toISOString() } : null };
  });

  app.post('/api/headstore/tx/:id/validasi', async (req) => {
    const s = headStoreOf(req);
    const t = await hsTx(s, (req.params as { id: string }).id);
    if (t.jenis === 'beli') return validasiBeli(s, t, (req.body as any)?.catatan);
    if (t.status !== 'menunggu_validasi') throw bad('Transaksi tidak sedang menunggu validasi Head Store');
    // Nota signatures in order: customer → CS → Head Store.
    if (t.revisi_ke === 'cs') throw bad('Transaksi sedang direvisi CS — tunggu CS selesai merevisi');
    if (!t.cs_ttd_path && !t.demo) throw bad('CS belum menandatangani nota — minta CS menandatangani di konsol dulu');
    const ttd = (req.body as any)?.ttd;
    if (!ttd && !t.demo) throw bad('Tanda tangan Head Store wajib diisi');
    const ttdPath = ttd ? await saveFile('ttd', decodeUpload(ttd, false).buf, 'png') : null;
    const catatan = String((req.body as any)?.catatan ?? '').trim().slice(0, 300) || null;
    const r = await q(
      `UPDATE transactions SET status = 'menunggu_pembayaran', step = 'pembayaran', hs_validated_at = now(), hs_validated_by = $2,
              hs_validated_nama = $3, hs_catatan = $4, hs_ttd_path = $5, revisi_ke = NULL
        WHERE id = $1 AND status = 'menunggu_validasi' AND revisi_ke IS DISTINCT FROM 'cs' RETURNING id`,
      [t.id, s.sid, s.nama, catatan, ttdPath],
    );
    if (!r.length) throw bad('Transaksi tidak sedang menunggu validasi Head Store');
    await audit(t.id, `${s.nama} (Head Store)`, 'hs.validasi', { catatan, total: Number(t.total), metode: t.pembayaran?.metode ?? null, ...(t.revisi_ke ? { setelahRevisi: t.revisi_n } : {}) });
    await publishTx(t.counter_id);
    // transfer: the customer may leave — tell them the money is on its way (the tablet promises it)
    if (t.pembayaran?.metode !== 'tunai') void autoWhatsApp(t.id, 'dana_diproses');
    return { ok: true };
  });

  // Void a transaction that was already paid out (or paid in, for beli). Money already moved, so the status stays;
  // nota, letters and the CRM API say it is no longer valid. Head Store of the branch or admin, with a reason.
  app.post('/api/headstore/tx/:id/invalidasi', async (req) => {
    const s = headStoreOf(req);
    const t = /^[0-9a-f-]{36}$/.test((req.params as { id: string }).id)
      ? await one('SELECT * FROM transactions WHERE id = $1 AND branch_id = $2', [(req.params as { id: string }).id, s.branchId])
      : null;
    if (!t) throw new HttpError(404, 'Transaksi tidak ditemukan');
    if (t.invalid_at) throw bad('Transaksi sudah diinvalidasi');
    if (!['dibayar', 'lunas'].includes(t.status))
      throw bad(t.status === 'batal' ? 'Transaksi sudah batal' : 'Transaksi belum selesai — batalkan lewat Tidak jadi / Tolak, bukan invalidasi');
    const alasan = String((req.body as any)?.alasan ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (alasan.length < 10) throw bad('Tulis alasan invalidasi (minimal 10 huruf)');
    const r = await q(
      `UPDATE transactions SET invalid_at = now(), invalid_alasan = $2, invalid_nama = $3 WHERE id = $1 AND invalid_at IS NULL RETURNING id`,
      [t.id, alasan, s.nama],
    );
    if (!r.length) throw bad('Transaksi sudah diinvalidasi');
    await audit(t.id, `${s.nama} (${s.role === 'headstore' ? 'Head Store' : 'admin'})`, 'tx.invalidasi', { alasan, status: t.status, total: Number(t.total ?? 0) });
    await publishTx(t.counter_id);
    return { ok: true };
  });

  app.post('/api/headstore/tx/:id/tolak', async (req) => {
    const s = headStoreOf(req);
    const t = await hsTx(s, (req.params as { id: string }).id);
    // Beli: money may already be on the company account — send it back to the CS instead; Finance settles any refund.
    if (t.jenis === 'beli') throw bad('Transaksi beli tidak ditolak di sini — kirim ke CS untuk revisi');
    if (t.status !== 'menunggu_validasi') throw bad('Transaksi tidak sedang menunggu validasi Head Store');
    const alasan = String((req.body as any)?.alasan ?? '').trim().slice(0, 300);
    if (alasan.length < 5) throw bad('Tulis alasan penolakan');
    await batalkan(t, { ...ALASAN_HEAD_STORE, alasan: ALASAN_HEAD_STORE.label, catatan: alasan }, 'head_store', s.nama);
    await audit(t.id, `${s.nama} (Head Store)`, 'hs.tolak', { alasan });
    await publishTx(t.counter_id);
    return { ok: true };
  });
  // Beli: the payment the CS recorded is checked (order, serial numbers, proof); it goes on to Finance, which verifies
  // the money came in before the bars are handed over. No signature: the beli nota has no Head Store line.
  async function validasiBeli(s: StaffSession, t: any, catatanIn: unknown) {
    if (t.status !== 'menunggu_pembayaran' || !t.masuk_diajukan_at || t.hs_validated_at) throw bad('Transaksi tidak sedang menunggu validasi Head Store');
    const catatan = String(catatanIn ?? '').trim().slice(0, 300) || null;
    const r = await q(
      `UPDATE transactions SET hs_validated_at = now(), hs_validated_by = $2, hs_validated_nama = $3, hs_catatan = $4
        WHERE id = $1 AND status = 'menunggu_pembayaran' AND masuk_diajukan_at IS NOT NULL AND hs_validated_at IS NULL RETURNING id`,
      [t.id, s.sid, s.nama, catatan],
    );
    if (!r.length) throw bad('Transaksi tidak sedang menunggu validasi Head Store');
    await audit(t.id, `${s.nama} (Head Store)`, 'hs.validasi', { catatan, total: Number(t.total), metode: t.pembayaran?.metode ?? null, beli: true });
    await publishTx(t.counter_id);
    return { ok: true };
  }

  // Beli: send the recorded payment back to the CS (wrong proof, wrong amount…) — the record is dropped with the reason,
  // like Finance's "belum masuk"; or, already validated but not yet verified by Finance, pull the validation back.
  app.post('/api/headstore/tx/:id/beli-kembalikan', async (req) => {
    const s = headStoreOf(req);
    const t = await hsTx(s, (req.params as { id: string }).id);
    if (t.jenis !== 'beli' || t.status !== 'menunggu_pembayaran' || !t.masuk_diajukan_at) throw bad('Transaksi tidak sedang menunggu validasi Head Store');
    const ke = (req.body as any)?.ke === 'headstore' ? 'headstore' : 'cs';
    const alasan = String((req.body as any)?.alasan ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (alasan.length < 3) throw bad('Tulis alasannya');
    if (ke === 'headstore') {
      const r = await q(
        `UPDATE transactions SET hs_validated_at = NULL, hs_validated_by = NULL, hs_validated_nama = NULL, hs_catatan = NULL
          WHERE id = $1 AND status = 'menunggu_pembayaran' AND hs_validated_at IS NOT NULL AND masuk_verif_at IS NULL RETURNING id`,
        [t.id],
      );
      if (!r.length) throw bad('Validasi tidak bisa ditarik — Finance sudah memverifikasi atau transaksi belum divalidasi');
      await audit(t.id, `${s.nama} (Head Store)`, 'hs.tarik', { alasan, beli: true });
    } else {
      const r = await q(
        `UPDATE transactions SET masuk_diajukan_at = NULL, masuk_diajukan_by = NULL, masuk_diajukan_nama = NULL, paid_proof_path = NULL, paid_proof2_path = NULL, bukti_rekening = '[]', bukti_bagian = '[]',
                pembayaran = CASE WHEN pembayaran ? 'bagian' AND pembayaran->>'metode' = 'bagi' THEN jsonb_build_object('metode', pembayaran->'metode', 'bagian', pembayaran->'bagian', 'tunai', pembayaran->'tunai', 'transfer', pembayaran->'transfer')
                                WHEN pembayaran ? 'metode' THEN jsonb_build_object('metode', pembayaran->'metode') ELSE pembayaran END,
                hs_validated_at = NULL, hs_validated_by = NULL, hs_validated_nama = NULL, hs_catatan = NULL,
                masuk_ditolak_at = now(), masuk_ditolak_nama = $2, masuk_ditolak_alasan = $3
          WHERE id = $1 AND status = 'menunggu_pembayaran' AND masuk_diajukan_at IS NOT NULL AND masuk_verif_at IS NULL RETURNING id`,
        [t.id, `${s.nama} (Head Store)`, alasan],
      );
      if (!r.length) throw bad('Status transaksi sudah berubah — muat ulang halaman');
      await audit(t.id, `${s.nama} (Head Store)`, 'masuk.tolak', { alasan, metode: t.pembayaran?.metode ?? null, headStore: true });
    }
    await publishTx(t.counter_id);
    return { ok: true };
  });

  // ---------- Penugasan counter: the Head Store puts an active CS of its branch at one counter of that branch ----------
  // One CS per counter and one counter per CS, like the tablets. While assigned, that CS can pair a tablet only at
  // its counter (and logging in on the tablet goes straight there), and nobody else can pair a tablet at it.
  app.get('/api/headstore/penugasan', async (req) => {
    const s = headStoreOf(req);
    const counters = await q(
      `SELECT c.id, c.nama, c.active_tx_id, tg.staff_id AS tugas_id, ts.nama AS tugas_nama, tg.oleh AS tugas_oleh, tg.at AS tugas_at,
              tb.staff_id AS tablet_id, tbs.nama AS tablet_nama
         FROM counters c
         LEFT JOIN counter_tugas tg ON tg.counter_id = c.id
         LEFT JOIN staff ts ON ts.id = tg.staff_id AND ts.active
         LEFT JOIN tablets tb ON tb.counter_id = c.id
         LEFT JOIN staff tbs ON tbs.id = tb.staff_id
        WHERE c.branch_id = $1 ORDER BY ${urutCounter('c.nama')}`,
      [s.branchId],
    );
    const cs = await q(
      `SELECT st.id, st.nama, st.username, st.demo, tg.counter_id AS tugas_counter, tb.counter_id AS tablet_counter, tc.nama AS tablet_counter_nama
         FROM staff st
         LEFT JOIN counter_tugas tg ON tg.staff_id = st.id
         LEFT JOIN tablets tb ON tb.staff_id = st.id
         LEFT JOIN counters tc ON tc.id = tb.counter_id
        WHERE st.branch_id = $1 AND st.role = 'cs' AND st.active ORDER BY st.demo, st.nama`,
      [s.branchId],
    );
    return {
      counters: counters.map((c) => ({
        id: c.id as string,
        nama: c.nama as string,
        melayani: !!c.active_tx_id,
        tugas: c.tugas_id && c.tugas_nama ? { staffId: c.tugas_id as string, nama: c.tugas_nama as string, oleh: c.tugas_oleh as string, at: (c.tugas_at as Date).toISOString() } : null,
        tablet: c.tablet_id ? { staffId: c.tablet_id as string, nama: c.tablet_nama as string } : null,
      })),
      cs: cs.map((x) => ({
        id: x.id as string,
        nama: x.nama as string,
        username: x.username as string,
        demo: !!x.demo,
        counterId: (x.tugas_counter as string | null) ?? null,
        tablet: x.tablet_counter ? { counterId: x.tablet_counter as string, counter: x.tablet_counter_nama as string } : null,
      })),
    };
  });

  // Assign (counterId) or release (counterId null) a CS. Moving the CS releases its tablet at another counter, and the
  // counter's tablet of another CS is released too (both back to the sign-in screen); refused while either counter
  // is serving a transaction, so no customer is left mid-way.
  app.put('/api/headstore/penugasan', async (req) => {
    const s = headStoreOf(req);
    const b = (req.body ?? {}) as { staffId?: string; counterId?: string | null };
    const uuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);
    if (!uuid(b.staffId)) throw bad('Pilih CS');
    const cs = await one("SELECT id, nama FROM staff WHERE id = $1 AND branch_id = $2 AND role = 'cs' AND active", [b.staffId, s.branchId]);
    if (!cs) throw new HttpError(404, 'CS aktif cabang ini tidak ditemukan');
    const oleh = `${s.nama} (Head Store)`;

    if (b.counterId == null || b.counterId === '') {
      const r = await one(
        'DELETE FROM counter_tugas tg USING counters c WHERE tg.staff_id = $1 AND c.id = tg.counter_id RETURNING c.id, c.nama',
        [cs.id],
      );
      if (r) await audit(null, oleh, 'hs.tugas_lepas', { staffId: cs.id, cs: cs.nama, counterId: r.id, counter: r.nama });
      return { ok: true };
    }
    if (!uuid(b.counterId)) throw bad('Pilih counter');

    const client = await pool.connect();
    const lepasTablet: string[] = [];
    let c: any;
    let sebelumnya: { counterId: string; counter: string } | null = null;
    let menggantikan: { staffId: string; nama: string } | null = null;
    try {
      await client.query('BEGIN');
      c = (await client.query('SELECT id, nama, active_tx_id FROM counters WHERE id = $1 AND branch_id = $2 FOR UPDATE', [b.counterId, s.branchId])).rows[0];
      if (!c) throw new HttpError(404, 'Counter tidak ditemukan di cabang ini');
      const lama = (await client.query('SELECT tg.counter_id, c.nama FROM counter_tugas tg JOIN counters c ON c.id = tg.counter_id WHERE tg.staff_id = $1', [cs.id])).rows[0];
      if (lama?.counter_id === c.id) {
        await client.query('ROLLBACK');
        return { ok: true };
      }
      sebelumnya = lama ? { counterId: lama.counter_id, counter: lama.nama } : null;
      const lain = (await client.query('SELECT tg.staff_id, st.nama FROM counter_tugas tg JOIN staff st ON st.id = tg.staff_id WHERE tg.counter_id = $1', [c.id])).rows[0];
      menggantikan = lain ? { staffId: lain.staff_id, nama: lain.nama } : null;

      // Tablets in the way: this CS's tablet at another counter, another CS's tablet at this counter.
      const tabs = (
        await client.query(
          `SELECT t.staff_id, t.counter_id, c.nama AS counter, c.active_tx_id, st.nama AS cs
             FROM tablets t JOIN counters c ON c.id = t.counter_id JOIN staff st ON st.id = t.staff_id
            WHERE (t.staff_id = $1 AND t.counter_id <> $2) OR (t.counter_id = $2 AND t.staff_id <> $1)`,
          [cs.id, c.id],
        )
      ).rows;
      for (const t of tabs) {
        if (t.active_tx_id)
          throw new HttpError(
            409,
            t.staff_id === cs.id
              ? `${t.counter} (tablet ${t.cs}) masih melayani transaksi — selesaikan dulu sebelum memindahkan ${cs.nama}`
              : `${t.counter} masih melayani transaksi ${t.cs} — selesaikan dulu sebelum menugaskan ${cs.nama}`,
          );
        lepasTablet.push(t.staff_id);
      }
      if (lepasTablet.length) await client.query('DELETE FROM tablets WHERE staff_id = ANY($1::uuid[])', [lepasTablet]);
      await client.query('DELETE FROM counter_tugas WHERE staff_id = $1 OR counter_id = $2', [cs.id, c.id]);
      await client.query('INSERT INTO counter_tugas (staff_id, counter_id, oleh) VALUES ($1,$2,$3)', [cs.id, c.id, oleh]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    await audit(null, oleh, 'hs.tugas_counter', {
      staffId: cs.id,
      cs: cs.nama,
      counterId: c.id,
      counter: c.nama,
      dariCounter: sebelumnya?.counter ?? null,
      menggantikan: menggantikan?.nama ?? null,
      tabletDilepas: lepasTablet,
    });
    // Edges signed in with these accounts follow their (now released) tablet.
    for (const id of lepasTablet) reconnectEdges(id, 'penugasan counter diubah');
    return { ok: true, tabletDilepas: lepasTablet.length };
  });
}
