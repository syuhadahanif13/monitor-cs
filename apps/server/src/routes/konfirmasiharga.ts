// Price change in the middle of a jual: the price list is frozen when the transaction starts. When the branch price
// changes before the customer signs the BAST, the CS console shows it and CS asks Finance whether the transaction keeps
// the price it started with or follows the latest one. Finance has KONFIRMASI_HARGA_MENIT minutes; without an answer
// the latest price applies. While a request waits, the customer cannot sign (step guard and tablet).
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { KONFIRMASI_HARGA_MENIT, nilaiEmasTx, type PriceTable, type Transaction } from '@rajaemas/shared';
import { audit, one, q } from '../db.ts';
import { loadTx } from '../txview.ts';
import { publishTx } from '../realtime.ts';
import { HttpError, bad, hargaCabang, staffOf, txForStaff } from './bersama.ts';

interface Harga {
  hargaMurni: number;
  hargaTabel: PriceTable | null;
}
/** Two price lists give the same prices (the time they were fetched does not count). */
const samaHarga = (a: Harga, b: Harga) =>
  Number(a.hargaMurni) === Number(b.hargaMurni) &&
  JSON.stringify([a.hargaTabel?.karat ?? null, a.hargaTabel?.lm ?? null]) === JSON.stringify([b.hargaTabel?.karat ?? null, b.hargaTabel?.lm ?? null]);

/** The price can still change for this transaction: a running jual whose customer has not signed the BAST. */
const bisaBerubah = (t: { jenis: string; status: string; signature_path?: string | null; demo?: boolean }) => t.jenis === 'jual' && t.status === 'aktif' && !t.signature_path;

/**
 * Requests Finance did not answer within the limit: the latest price applies (otomatis). Run before anything that
 * depends on the decision, and every minute by the leader. Returns the counters whose transaction changed.
 */
export async function putuskanKedaluwarsa(txId?: string): Promise<string[]> {
  const rows = await q<{ counter_id: string | null; id: string }>(
    `UPDATE transactions
        SET harga_murni = CASE WHEN status = 'aktif' AND signature_path IS NULL THEN (konfirmasi_harga->'baru'->>'hargaMurni')::numeric ELSE harga_murni END,
            harga_tabel = CASE WHEN status = 'aktif' AND signature_path IS NULL THEN konfirmasi_harga->'baru'->'hargaTabel' ELSE harga_tabel END,
            konfirmasi_harga = konfirmasi_harga || jsonb_build_object('status', 'baru', 'diputusAt', now(), 'diputusOleh', NULL, 'otomatis', true)
      WHERE konfirmasi_harga->>'status' = 'menunggu' AND (konfirmasi_harga->>'batasAt')::timestamptz <= now() AND ($1::uuid IS NULL OR id = $1)
      RETURNING id, counter_id`,
    [txId ?? null],
  );
  for (const r of rows) await audit(r.id, 'sistem', 'harga.konfirmasi', { pilih: 'baru', otomatis: true });
  for (const r of rows) if (r.counter_id) await publishTx(r.counter_id).catch(() => {});
  return rows.map((r) => r.counter_id).filter((x): x is string => !!x);
}

let timer: NodeJS.Timeout | null = null;
/** Leader: the 30-minute limit is applied even when nobody opens the transaction. */
export function startKonfirmasiHarga() {
  if (timer) return;
  timer = setInterval(() => void putuskanKedaluwarsa().catch((e) => console.warn('[harga] konfirmasi:', e.message)), 60_000);
  timer.unref();
}

/** Gold value of the transaction (first check, else validation) with another price list. */
const nilaiDengan = (tx: Transaction, h: Harga) => {
  const t = { ...tx, hargaMurni: Number(h.hargaMurni), hargaTabel: h.hargaTabel };
  return nilaiEmasTx(t, tx.step === 'validasi' || tx.step === 'tinjau' ? 'final' : 'awal');
};

export async function konfirmasiHargaRoutes(app: FastifyInstance) {
  const financeOf = (req: FastifyRequest) => {
    const s = staffOf(req);
    if (s.role !== 'finance' && s.role !== 'superadmin') throw new HttpError(403, 'Khusus finance');
    return s;
  };

  // CS console: did the branch price change since this transaction started? (looked at every minute while it runs)
  app.get('/api/tx/:id/harga-terbaru', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    await putuskanKedaluwarsa(id);
    const t = await txForStaff(s, id);
    if (!bisaBerubah(t) || t.demo) return { berubah: false };
    const lama: Harga = { hargaMurni: Number(t.harga_murni), hargaTabel: t.harga_tabel ?? null };
    const baru = await hargaCabang(t.branch_id).catch(() => null);
    if (!baru || samaHarga(lama, baru)) return { berubah: false };
    return { berubah: true, lama: { hargaMurni: lama.hargaMurni }, baru: { hargaMurni: Number(baru.hargaMurni) } };
  });

  // CS asks Finance: keep the starting price or follow the latest one.
  app.post('/api/tx/:id/konfirmasi-harga', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    await putuskanKedaluwarsa(id);
    const t = await txForStaff(s, id);
    if (!bisaBerubah(t)) throw bad('Harga transaksi ini sudah tidak bisa berubah');
    if (t.konfirmasi_harga?.status === 'menunggu') throw bad('Konfirmasi harga sedang menunggu jawaban Finance');
    const lama: Harga = { hargaMurni: Number(t.harga_murni), hargaTabel: t.harga_tabel ?? null };
    const baru = await hargaCabang(t.branch_id);
    if (samaHarga(lama, baru)) throw bad('Harga cabang tidak berubah sejak transaksi dimulai');
    const now = new Date();
    const k = {
      status: 'menunggu',
      dimintaAt: now.toISOString(),
      batasAt: new Date(now.getTime() + KONFIRMASI_HARGA_MENIT * 60_000).toISOString(),
      dimintaOleh: s.nama,
      lama,
      baru: { hargaMurni: Number(baru.hargaMurni), hargaTabel: baru.hargaTabel },
    };
    await q('UPDATE transactions SET konfirmasi_harga = $1 WHERE id = $2', [JSON.stringify(k), id]);
    await audit(id, s.nama, 'harga.minta_konfirmasi', { lama: lama.hargaMurni, baru: k.baru.hargaMurni, batasAt: k.batasAt });
    await publishTx(t.counter_id);
    return { ok: true };
  });

  // Finance: requests waiting (and the ones decided in the last 24 hours).
  app.get('/api/finance/konfirmasi-harga', async (req) => {
    financeOf(req);
    await putuskanKedaluwarsa();
    const rows = await q<{ id: string; branch: string; counter: string | null; cs: string | null }>(
      `SELECT t.id, b.nama AS branch, c.nama AS counter, st.nama AS cs
         FROM transactions t JOIN branches b ON b.id = t.branch_id LEFT JOIN counters c ON c.id = t.counter_id LEFT JOIN staff st ON st.id = t.staff_id
        WHERE t.konfirmasi_harga IS NOT NULL AND NOT t.demo
          AND (t.konfirmasi_harga->>'status' = 'menunggu' OR (t.konfirmasi_harga->>'diputusAt')::timestamptz > now() - interval '24 hours')
        ORDER BY (t.konfirmasi_harga->>'status' = 'menunggu') DESC, t.konfirmasi_harga->>'dimintaAt' DESC LIMIT 100`,
    );
    const out = [];
    for (const r of rows) {
      const tx = await loadTx(r.id);
      const raw = await one<{ k: any }>('SELECT konfirmasi_harga AS k FROM transactions WHERE id = $1', [r.id]);
      if (!tx || !raw?.k) continue;
      out.push({
        id: tx.id,
        no: tx.no,
        branch: r.branch,
        counter: r.counter,
        cs: r.cs,
        nama: tx.customer.nama,
        status: tx.status,
        konfirmasi: tx.konfirmasiHarga,
        nilaiLama: nilaiDengan(tx, raw.k.lama),
        nilaiBaru: nilaiDengan(tx, raw.k.baru),
      });
    }
    return { menunggu: out.filter((x) => x.konfirmasi?.status === 'menunggu').length, rows: out };
  });

  // Finance decides: awal = keep the starting price, baru = the latest price.
  app.post('/api/finance/konfirmasi-harga/:id', async (req) => {
    const s = financeOf(req);
    const { id } = req.params as { id: string };
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, 'Transaksi tidak ditemukan');
    const pilih = (req.body as { pilih?: string } | null)?.pilih;
    if (pilih !== 'awal' && pilih !== 'baru') throw bad('Pilih harga awal atau harga terbaru');
    await putuskanKedaluwarsa(id);
    const r = await q<{ counter_id: string | null }>(
      `UPDATE transactions
          SET harga_murni = CASE WHEN $2 = 'baru' AND status = 'aktif' AND signature_path IS NULL THEN (konfirmasi_harga->'baru'->>'hargaMurni')::numeric ELSE harga_murni END,
              harga_tabel = CASE WHEN $2 = 'baru' AND status = 'aktif' AND signature_path IS NULL THEN konfirmasi_harga->'baru'->'hargaTabel' ELSE harga_tabel END,
              konfirmasi_harga = konfirmasi_harga || jsonb_build_object('status', $2::text, 'diputusAt', now(), 'diputusOleh', $3::text, 'otomatis', false)
        WHERE id = $1 AND konfirmasi_harga->>'status' = 'menunggu' RETURNING counter_id`,
      [id, pilih, s.nama],
    );
    if (!r.length) throw bad('Permintaan ini sudah diputuskan (atau lewat 30 menit sehingga memakai harga terbaru)');
    await audit(id, s.nama, 'harga.konfirmasi', { pilih, otomatis: false });
    if (r[0].counter_id) await publishTx(r[0].counter_id);
    return { ok: true };
  });
}
