// Harga manual per store: CS / Head Store change one price for their own store only (table harga_manual).
// A manual price holds while the central price of that product is still the one it was set against
// (harga_pusat); once the center changes that price, the new central price is used again. The pure
// functions below never apply a stale row, so the sync's clean-up (with its audit entry) is only tidying.
import type { HargaJual, HargaManualInfo, PriceTable } from '@rajaemas/shared';
import { audit, q } from './db.ts';

export type TabelManual = 'karat' | 'lm' | 'jual';
export const TABEL_MANUAL: TabelManual[] = ['karat', 'lm', 'jual'];
export interface HargaManualRow {
  tabel: TabelManual;
  produk: string;
  harga: number;
  harga_pusat: number;
  oleh: string;
  at: Date | string;
}

export async function manualCabang(branchId: string): Promise<HargaManualRow[]> {
  const rows = await q('SELECT tabel, produk, harga, harga_pusat, oleh, at FROM harga_manual WHERE branch_id = $1', [branchId]);
  return rows.map((r) => ({ ...r, harga: Number(r.harga), harga_pusat: Number(r.harga_pusat) }));
}

const info = (r: HargaManualRow): HargaManualInfo => ({ pusat: r.harga_pusat, oleh: r.oleh, at: new Date(r.at).toISOString() });

/** Pure: the branch's central buy-price table with its still-valid manual prices put in. */
export function terapkanTabel(t: PriceTable | null, rows: HargaManualRow[]): PriceTable | null {
  if (!t) return t;
  let out: PriceTable | null = null;
  for (const r of rows) {
    if (r.tabel !== 'karat' && r.tabel !== 'lm') continue;
    if (t[r.tabel][r.produk] !== r.harga_pusat) continue; // the center changed it (or no longer lists it)
    out ??= { ...t, karat: { ...t.karat }, lm: { ...t.lm }, manual: {} };
    out[r.tabel][r.produk] = r.harga;
    (out.manual![r.tabel] ??= {})[r.produk] = info(r);
  }
  return out ?? t;
}

/** Pure: the central LM sell-price list with the branch's still-valid manual prices put in. */
export function terapkanJual(hj: HargaJual | null, rows: HargaManualRow[]): HargaJual | null {
  if (!hj) return hj;
  const m = new Map(rows.filter((r) => r.tabel === 'jual').map((r) => [r.produk, r]));
  if (!m.size) return hj;
  return {
    ...hj,
    produk: hj.produk.map((p) => {
      const r = m.get(p.sku);
      return r && p.harga === r.harga_pusat ? { ...p, harga: r.harga, manual: info(r) } : p;
    }),
  };
}

/** Central price of one product right now, from the given (central, not overridden) lists. */
export function hargaPusat(tabel: TabelManual, produk: string, t: PriceTable | null, hj: HargaJual | null): number | null {
  if (tabel === 'jual') return hj?.produk.find((p) => p.sku === produk)?.harga ?? null;
  return t?.[tabel][produk] ?? null;
}

/**
 * After a sync: drop the manual prices of the given tables whose central price changed, so the list of
 * manual prices stays true. `pusatOf` gives the central price for a branch/product (null = not listed).
 */
export async function bersihkanManual(tabel: TabelManual[], pusatOf: (branchId: string, tabel: TabelManual, produk: string) => number | null) {
  const rows = await q('SELECT branch_id, tabel, produk, harga, harga_pusat FROM harga_manual WHERE tabel = ANY($1::text[])', [tabel]);
  for (const r of rows) {
    const kini = pusatOf(r.branch_id, r.tabel, r.produk);
    if (kini === Number(r.harga_pusat)) continue;
    const del = await q('DELETE FROM harga_manual WHERE branch_id = $1 AND tabel = $2 AND produk = $3 AND harga_pusat = $4 RETURNING 1', [
      r.branch_id,
      r.tabel,
      r.produk,
      r.harga_pusat,
    ]);
    if (del.length)
      await audit(null, 'sistem', 'harga.manual.berakhir', {
        branchId: r.branch_id,
        tabel: r.tabel,
        produk: r.produk,
        manual: Number(r.harga),
        pusatLama: Number(r.harga_pusat),
        pusatBaru: kini,
      });
  }
}
