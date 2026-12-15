// Kunjungan nasabah dari CRM IONBIT: siapa datang ke cabang mana, tanggal berapa, dari GET /transactions IONBIT
// (API IONBIT tidak punya data antrian). Disimpan per nasabah + outlet + tanggal di ionbit_kunjungan dan disajikan ke
// CRM NEW lewat GET /api/crm/v1/ionbit-visits (crm.ts).
//
// Tarikan per hari (start_date = end_date), bukan per halaman seluruh data: satu hari bisa ditarik ulang utuh, dan
// transaksi yang dihapus atau dipindah tanggalnya di IONBIT ikut terlihat (kunjungan yang kehilangan semua
// transaksinya ditandai dihapus).
//   - backfill: dari 2024-07-01 (transaksi IONBIT tertua yang wajar) sampai hari ini, hari demi hari, bisa dilanjutkan;
//     tanggal mustahil sebelum itu (salah ketik, mis. 1957) ditarik sebagai satu rentang.
//   - setelahnya: tiap 30 menit 3 hari terakhir, sekali sehari 30 hari terakhir dan rentang tanggal mustahil.
// Jalan di leader saja. Laju dibatasi (IONBIT: 600 permintaan/menit, dipakai bersama pencarian pelanggan di konsol CS).
import crypto from 'node:crypto';
import { crmSourceEnabled, get } from './crmsource.ts';
import { one, pool, q } from './db.ts';

export const AWAL_IONBIT = '2024-07-01';
const PER_PAGE = 100;
/** Jeda antarpermintaan: ±150/menit, seperempat batas IONBIT. */
const JEDA_MS = 400;
const SETIAP_MS = 30 * 60_000;

export interface TrxIonbit {
  id: number;
  transaction_code: string | null;
  date: string;
  created_at: string | null;
  total_transaction: number | null;
  grand_total_transaction: number | null;
  qty: number | null;
  outlet: { id: number; name: string } | null;
  customer: { id: number; name: string; phone: string | null } | null;
  product: { id: number; name: string; sku?: string | null } | null;
  transaction_type: { id: number; name: string } | null;
  customer_service: { id: number; name: string } | null;
  reference?: { id: number; name: string } | null;
}

const tidur = (ms: number) => new Promise((r) => setTimeout(r, ms));
let permintaan = 0;

/** Semua transaksi IONBIT dalam rentang tanggal (inklusif). */
export async function tarikRentang(dari: string | null, sampai: string): Promise<TrxIonbit[]> {
  const out: TrxIonbit[] = [];
  for (let page = 1; ; page++) {
    const r = await get<TrxIonbit[]>(
      `/transactions?${dari ? `start_date=${dari}&` : ''}end_date=${sampai}&order_by=id&order_dir=asc&per_page=${PER_PAGE}&page=${page}`,
    );
    permintaan++;
    if (!Array.isArray(r.data)) throw new Error('format /transactions IONBIT tidak dikenal');
    out.push(...r.data);
    const last = (r as any).meta?.last_page ?? page;
    if (page >= last || r.data.length < PER_PAGE) break;
    await tidur(JEDA_MS);
  }
  return out;
}

export interface Kunjungan {
  kunci: string;
  tanggal: string;
  customer_id: number | null;
  customer_nama: string | null;
  customer_hp: string | null;
  outlet_id: number;
  outlet_nama: string | null;
  cs: { id: number; name: string }[];
  transaksi: Record<string, unknown>[];
  jumlah_transaksi: number;
  total: number;
  grand_total: number;
  pertama_at: string | null;
  hash: string;
}

/** Transaksi → kunjungan: per nasabah + outlet + tanggal. Tanpa nasabah: satu transaksi satu kunjungan. */
export function kelompokkan(rows: TrxIonbit[]): Kunjungan[] {
  const m = new Map<string, TrxIonbit[]>();
  for (const t of rows) {
    if (!t.outlet?.id || !/^\d{4}-\d{2}-\d{2}/.test(t.date ?? '')) continue;
    const tgl = t.date.slice(0, 10);
    const k = t.customer?.id ? `${t.customer.id}:${t.outlet.id}:${tgl}` : `trx:${t.id}`;
    m.set(k, [...(m.get(k) ?? []), t]);
  }
  return [...m].map(([kunci, ts]) => {
    ts.sort((a, b) => a.id - b.id);
    const t0 = ts[0];
    const cs = new Map<number, string>();
    for (const t of ts) if (t.customer_service?.id) cs.set(t.customer_service.id, t.customer_service.name);
    const transaksi = ts.map((t) => ({
      id: t.id,
      code: t.transaction_code ?? null,
      type: t.transaction_type ? { id: t.transaction_type.id, name: t.transaction_type.name } : null,
      product: t.product ? { id: t.product.id, name: t.product.name, sku: t.product.sku ?? null } : null,
      qty: t.qty ?? null,
      total: t.total_transaction ?? 0,
      grand_total: t.grand_total_transaction ?? 0,
      reference: t.reference ? { id: t.reference.id, name: t.reference.name } : null,
      customer_service: t.customer_service ? { id: t.customer_service.id, name: t.customer_service.name } : null,
      created_at: t.created_at ?? null,
    }));
    const last = ts[ts.length - 1];
    const isi = {
      tanggal: t0.date.slice(0, 10),
      customer_id: t0.customer?.id ?? null,
      // nama dan HP terbaru dari transaksi terakhir hari itu
      customer_nama: last.customer?.name?.trim() || null,
      customer_hp: last.customer?.phone ? String(last.customer.phone).trim() : null,
      outlet_id: t0.outlet!.id,
      outlet_nama: last.outlet?.name ?? null,
      cs: [...cs].map(([id, name]) => ({ id, name })),
      transaksi,
      jumlah_transaksi: ts.length,
      total: ts.reduce((a, t) => a + (Number(t.total_transaction) || 0), 0),
      grand_total: ts.reduce((a, t) => a + (Number(t.grand_total_transaction) || 0), 0),
      pertama_at: ts.map((t) => t.created_at).filter(Boolean).sort()[0] ?? null,
    };
    return { kunci, ...isi, hash: crypto.createHash('sha1').update(JSON.stringify(isi)).digest('hex') } as Kunjungan;
  });
}

/**
 * Simpan kunjungan satu rentang tanggal: yang baru/berubah di-upsert (updated_at bergeser hanya bila hash berubah),
 * kunjungan lama dalam rentang yang tidak ada lagi ditandai dihapus. Satu transaksi database.
 */
export async function simpanRentang(dari: string | null, sampai: string, ks: Kunjungan[]) {
  const c = await pool.connect();
  let berubah = 0;
  let dihapus = 0;
  try {
    await c.query('BEGIN');
    for (let i = 0; i < ks.length; i += 500) {
      const potong = ks.slice(i, i + 500);
      const r = await c.query(
        `INSERT INTO ionbit_kunjungan AS k (kunci, tanggal, customer_id, customer_nama, customer_hp, outlet_id, outlet_nama, cs, transaksi,
                jumlah_transaksi, total, grand_total, pertama_at, hash, dihapus, updated_at)
         SELECT x.kunci, x.tanggal::date, x.customer_id, x.customer_nama, x.customer_hp, x.outlet_id, x.outlet_nama, x.cs, x.transaksi,
                x.jumlah_transaksi, x.total, x.grand_total, x.pertama_at, x.hash, false, clock_timestamp()
           FROM jsonb_to_recordset($1::jsonb) AS x(kunci text, tanggal text, customer_id int, customer_nama text, customer_hp text, outlet_id int,
                outlet_nama text, cs jsonb, transaksi jsonb, jumlah_transaksi int, total bigint, grand_total bigint, pertama_at timestamptz, hash text)
         ON CONFLICT (kunci) DO UPDATE SET tanggal = EXCLUDED.tanggal, customer_id = EXCLUDED.customer_id, customer_nama = EXCLUDED.customer_nama,
                customer_hp = EXCLUDED.customer_hp, outlet_id = EXCLUDED.outlet_id, outlet_nama = EXCLUDED.outlet_nama, cs = EXCLUDED.cs,
                transaksi = EXCLUDED.transaksi, jumlah_transaksi = EXCLUDED.jumlah_transaksi, total = EXCLUDED.total, grand_total = EXCLUDED.grand_total,
                pertama_at = EXCLUDED.pertama_at, hash = EXCLUDED.hash, dihapus = false, updated_at = clock_timestamp()
          WHERE k.hash IS DISTINCT FROM EXCLUDED.hash OR k.dihapus
         RETURNING 1`,
        [JSON.stringify(potong)],
      );
      berubah += r.rowCount ?? 0;
    }
    const h = await c.query(
      `UPDATE ionbit_kunjungan SET dihapus = true, updated_at = clock_timestamp()
        WHERE NOT dihapus AND ($1::date IS NULL OR tanggal >= $1) AND tanggal <= $2 AND NOT (kunci = ANY($3::text[]))`,
      [dari, sampai, ks.map((k) => k.kunci)],
    );
    dihapus = h.rowCount ?? 0;
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
  return { kunjungan: ks.length, berubah, dihapus };
}

/** Tarik dan simpan satu rentang (dari null = semua tanggal sampai `sampai`). */
export async function segarkan(dari: string | null, sampai: string) {
  const rows = await tarikRentang(dari, sampai);
  if (!rows.length) {
    // IONBIT answering empty for a range we hold visits of is more likely an outage than a mass delete
    const ada = await one(
      `SELECT count(*)::int AS n FROM ionbit_kunjungan WHERE NOT dihapus AND ($1::date IS NULL OR tanggal >= $1) AND tanggal <= $2`,
      [dari, sampai],
    );
    if (ada.n >= 5) throw new Error(`IONBIT tidak mengembalikan transaksi untuk ${dari ?? 'awal'}–${sampai} padahal tersimpan ${ada.n} kunjungan; tidak ditandai hapus`);
  }
  return simpanRentang(dari, sampai, kelompokkan(rows));
}

/** Hari dalam WIB sebagai YYYY-MM-DD, `geser` hari dari sekarang. */
const hariWib = (geser = 0) => new Date(Date.now() + geser * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });
const besok = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const kemarin = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

let berjalan: Promise<void> | null = null;

async function catat(err: string | null) {
  await q(`UPDATE ionbit_tarik SET terakhir_at = now(), terakhir_error = $1, permintaan = permintaan + $2 WHERE id = 1`, [err, permintaan]);
  permintaan = 0;
}

async function putaran() {
  const s = await one(`SELECT backfill_sampai::text AS sampai, backfill_selesai_at, ulang_30_at FROM ionbit_tarik WHERE id = 1`);
  const hari = hariWib();
  // backfill: hari demi hari sampai kemarin, lalu ditutup dengan 3 hari terakhir
  if (!s?.backfill_selesai_at) {
    let d = s?.sampai ? besok(s.sampai) : AWAL_IONBIT;
    if (!s?.sampai) await segarkan(null, kemarin(AWAL_IONBIT)); // tanggal mustahil (salah ketik)
    let n = 0;
    while (d < hari) {
      await segarkan(d, d);
      await q(`UPDATE ionbit_tarik SET backfill_sampai = $1 WHERE id = 1`, [d]);
      if (++n % 30 === 0) {
        console.log(`[ionbit] backfill kunjungan sampai ${d}`);
        await catat(null);
      }
      d = besok(d);
      await tidur(JEDA_MS);
    }
    await q(`UPDATE ionbit_tarik SET backfill_selesai_at = now(), ulang_30_at = now() WHERE id = 1`);
    console.log('[ionbit] backfill kunjungan selesai');
  } else if (!s.ulang_30_at || Date.now() - new Date(s.ulang_30_at).getTime() > 24 * 3600_000) {
    // sekali sehari: 30 hari terakhir (koreksi yang terlambat) dan tanggal mustahil
    await segarkan(null, kemarin(AWAL_IONBIT));
    for (let i = 30; i >= 3; i--) {
      const d = hariWib(-i);
      await segarkan(d, d);
      await tidur(JEDA_MS);
    }
    await q(`UPDATE ionbit_tarik SET ulang_30_at = now() WHERE id = 1`);
  }
  // 3 hari terakhir, termasuk hari ini; tanggal masa depan (salah ketik) ikut di hari ini
  for (let i = 2; i >= 1; i--) await segarkan(hariWib(-i), hariWib(-i));
  await segarkan(hari, '2099-12-31');
}

/** Satu putaran sekaligus; pemanggil kedua menunggu yang sedang berjalan. */
export function tarikKunjunganIonbit(): Promise<void> {
  berjalan ??= putaran()
    .then(() => catat(null))
    .catch(async (e) => {
      console.error('[ionbit] tarik kunjungan gagal:', e.message);
      await catat(String(e.message).slice(0, 500)).catch(() => {});
    })
    .finally(() => (berjalan = null));
  return berjalan;
}

export const ionbitKunjunganAktif = () => crmSourceEnabled() && process.env.IONBIT_KUNJUNGAN !== '0';

export function startIonbitKunjungan() {
  if (!ionbitKunjunganAktif()) return;
  void tarikKunjunganIonbit();
  setInterval(() => void tarikKunjunganIonbit(), SETIAP_MS).unref();
}

export async function statusTarikIonbit() {
  const s = await one(
    `SELECT backfill_sampai::text AS backfill_until, backfill_selesai_at AS backfill_finished_at, terakhir_at AS last_run_at,
            terakhir_error AS last_error, (SELECT count(*)::int FROM ionbit_kunjungan WHERE NOT dihapus) AS visits
       FROM ionbit_tarik WHERE id = 1`,
  );
  return s;
}
