// Official Raja Emas buy prices from api-harga.rajaemasindonesia.co.id (Cloudflare Worker over the
// price sheets). Two independent tables with their own region IDs:
//   karat     — "Harga per Karat": K24*, K24 (99.5%), K23 … K5 (jewellery, Rp/gram)
//   kami-beli — "Harga Kami Beli": LM ANTAM BARU / LAMA / NON SERTIF (+ silver etc.)
// Synced every 5 minutes; the last good copy is kept in the database so a restart or an API
// outage never leaves the counter without prices. Each transaction freezes its branch's list.
import type { PriceTable } from '@rajaemas/shared';
import { one, q } from './db.ts';
import { bersihkanManual, manualCabang, terapkanTabel } from './hargamanual.ts';

export const HARGA_API_URL = (process.env.HARGA_API_URL ?? 'https://api-harga.rajaemasindonesia.co.id').replace(/\/$/, '');
export const hargaApiEnabled = () => !!HARGA_API_URL;

interface ApiItem {
  produk: string;
  harga: number;
  kadar?: string;
  karat?: string | null;
}
interface ApiWilayah {
  id: string;
  nama: string;
  harga: ApiItem[];
}
interface ApiData {
  diperbarui: string;
  sumber: string;
  tabel: { karat: { wilayah: ApiWilayah[] }; 'kami-beli': { wilayah: ApiWilayah[] } };
}

let latest: { data: ApiData; fetchedAt: Date } | null = null;
let lastError: string | null = null;

function valid(d: any): d is ApiData {
  const ok = (t: any) => Array.isArray(t?.wilayah) && t.wilayah.every((w: any) => w?.id && Array.isArray(w.harga));
  return !!d && typeof d.diperbarui === 'string' && ok(d.tabel?.karat) && ok(d.tabel?.['kami-beli']);
}

export async function refreshHarga(): Promise<boolean> {
  if (!hargaApiEnabled()) return false;
  try {
    // The zone's WAF blocks curl, and also "Mozilla/5.0 (compatible; …)" bot-style agents (403);
    // a plain product token passes (checked 2026-11-29).
    const res = await fetch(HARGA_API_URL + '/harga', {
      headers: { 'user-agent': 'RajaEmas-CSMonitor/1.0', accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!valid(data)) throw new Error('format data tidak dikenal');
    const k24 = data.tabel.karat.wilayah.flatMap((w) => w.harga).filter((i) => i.produk === 'K24*');
    if (!k24.length || k24.some((i) => !(i.harga > 100_000))) throw new Error('harga K24* tidak ada / tidak wajar');
    latest = { data, fetchedAt: new Date() };
    lastError = null;
    await q(
      `INSERT INTO harga_api (id, data, fetched_at) VALUES (1, $1, now())
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, fetched_at = EXCLUDED.fetched_at`,
      [JSON.stringify(data)],
    );
    await bersihkanTabelManual();
    await syncBranchK24();
    return true;
  } catch (e) {
    const msg = (e as Error).message;
    if (msg !== lastError) console.warn(`[harga] gagal mengambil ${HARGA_API_URL}/harga: ${msg} — memakai salinan terakhir`);
    lastError = msg;
    return false;
  }
}

/** Keep branches.harga_murni (shown in the console bar) equal to K24* of the branch (its manual price included). */
async function syncBranchK24() {
  const branches = await q('SELECT id FROM branches');
  for (const b of branches) await syncHargaMurni(b.id);
}

/** branches.harga_murni = K24* of the branch's price list (manual price of the store included). */
export async function syncHargaMurni(branchId: string) {
  const b = await one('SELECT id, harga_murni, harga_wilayah_karat, harga_wilayah_beli FROM branches WHERE id = $1', [branchId]);
  if (!b) return;
  const k24 = (await tabelCabang(b))?.karat['K24*'];
  if (k24 && k24 !== Number(b.harga_murni)) await q('UPDATE branches SET harga_murni = $1, harga_updated_at = now() WHERE id = $2', [k24, b.id]);
}

/** Manual karat / LM buy prices whose central price changed since are dropped (audited). */
async function bersihkanTabelManual() {
  const branches = await q('SELECT id, harga_wilayah_karat, harga_wilayah_beli FROM branches WHERE id IN (SELECT branch_id FROM harga_manual)');
  const tabel = new Map(branches.map((b) => [b.id as string, branchTable(b)]));
  await bersihkanManual(['karat', 'lm'], (id, t, produk) => (t === 'jual' ? null : (tabel.get(id)?.[t][produk] ?? null)));
}

/** The price list a branch uses: the central list of its regions with the store's manual prices put in. */
export async function tabelCabang(b: { id: string; harga_wilayah_karat: string; harga_wilayah_beli: string }): Promise<PriceTable | null> {
  const t = branchTable(b);
  return t ? terapkanTabel(t, await manualCabang(b.id)) : null;
}

async function loadSavedHarga() {
  const saved = await one<{ data: ApiData; fetched_at: Date }>('SELECT data, fetched_at FROM harga_api WHERE id = 1');
  if (saved && valid(saved.data)) latest = { data: saved.data, fetchedAt: saved.fetched_at };
}

/**
 * Every process keeps the price list in memory. Only the leader fetches the API (and writes the
 * database copy); followers re-read that copy, so all processes serve the same prices.
 */
export async function startHargaSync(isLeader: () => boolean = () => true) {
  if (!hargaApiEnabled()) {
    console.log('[harga] HARGA_API_URL kosong — harga emas murni diatur manual oleh admin');
    return;
  }
  await loadSavedHarga();
  const ok = isLeader() ? await refreshHarga() : false;
  console.log(`[harga] sumber ${HARGA_API_URL} — ${ok ? 'terambil' : latest ? 'memakai salinan ' + latest.fetchedAt.toISOString() : 'BELUM ADA DATA'}`);
  setInterval(() => void (isLeader() ? refreshHarga() : loadSavedHarga().catch(() => {})), 5 * 60_000).unref();
}

export function hargaStatus() {
  return {
    sumber: hargaApiEnabled() ? 'api' : 'manual',
    url: HARGA_API_URL || null,
    diperbarui: latest?.data.diperbarui ?? null,
    diambil: latest?.fetchedAt.toISOString() ?? null,
    error: lastError,
    wilayah: latest
      ? {
          karat: latest.data.tabel.karat.wilayah.map((w) => ({ id: w.id, nama: w.nama })),
          beli: latest.data.tabel['kami-beli'].wilayah.map((w) => ({ id: w.id, nama: w.nama })),
        }
      : { karat: [], beli: [] },
  };
}

/** The central price list for a branch's regions (no manual prices), or null when there is no data / unknown region. */
export function branchTable(b: { harga_wilayah_karat: string; harga_wilayah_beli: string }): PriceTable | null {
  return latest ? buildTable(latest.data, latest.fetchedAt, b) : null;
}

/** Pure: the branch's price list out of one API response. Exported for tests. */
export function buildTable(data: ApiData, fetchedAt: Date, b: { harga_wilayah_karat: string; harga_wilayah_beli: string }): PriceTable | null {
  const wk = data.tabel.karat.wilayah.find((w) => w.id === b.harga_wilayah_karat);
  const wb = data.tabel['kami-beli'].wilayah.find((w) => w.id === b.harga_wilayah_beli);
  if (!wk || !wb) return null;
  const karat: Record<string, number> = {};
  for (const i of wk.harga) if (/^K\d/.test(i.produk) && i.harga > 0) karat[i.produk] = i.harga;
  const lm: Record<string, number> = {};
  // Gold bars only (karat K24); silver, palladium and platinum are not bought through this flow.
  for (const i of wb.harga) if (i.karat === 'K24' && i.harga > 0) lm[i.produk] = i.harga;
  if (!karat['K24*']) return null;
  return {
    sumber: 'api-harga',
    diperbarui: data.diperbarui,
    diambil: fetchedAt.toISOString(),
    wilayahKarat: { id: wk.id, nama: wk.nama },
    karat,
    wilayahBeli: { id: wb.id, nama: wb.nama },
    lm,
  };
}
