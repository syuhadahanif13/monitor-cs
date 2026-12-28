// Sell prices of gold bars (what the customer pays when buying one), from the published Google
// Sheet (CSV): LM Raja Emas (SKU LMB-…) and every other product in it (Kitkat Gold, LM Budaya, …).
// The price is per bar ("Sell price"). Brands that are not in the sheet are typed by CS. Synced every 5 minutes; the last good copy is kept in the database so a restart or a
// sheet outage never leaves the counter without prices. Each purchase freezes the list when it starts.
import { LM_RAJA_EMAS, gramasi, type HargaJual, type ProdukLm } from '@rajaemas/shared';
import { one, q } from './db.ts';
import { bersihkanManual, manualCabang, terapkanJual } from './hargamanual.ts';

export const HARGA_JUAL_CSV_URL =
  process.env.HARGA_JUAL_CSV_URL ??
  'https://docs.google.com/spreadsheets/d/e/2PACX-1vSaNvhAkgXFCB-tQ0ku9G6Zk7PH7mqnU3ozj_J62wk0U-y0ZnvuyDq6mjvWPcFGTybEbIj4eqlXJTNq/pub?gid=0&single=true&output=csv';

let latest: HargaJual | null = null;
let lastError: string | null = null;

/** RFC 4180 CSV → rows of cells (quoted cells may contain commas, quotes and newlines). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') row.push(cell), (cell = '');
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell), rows.push(row), (row = []), (cell = '');
    } else cell += ch;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  return rows.filter((r) => r.some((c) => c.trim()));
}

const num = (v: string) => {
  const s = String(v ?? '').replace(/[^\d.,]/g, '');
  // "2467500" / "2.467.500" / "2,467,500" (price) — weights use a decimal point ("0.1").
  return Number(/^\d{1,3}([.,]\d{3})+$/.test(s) ? s.replace(/[.,]/g, '') : s.replace(',', '.'));
};

/** Rp per gram of a bar that cannot be right (a digit too many or missing). Small bars cost more per gram. */
export const hargaWajar = (harga: number, berat: number) => harga / berat >= 500_000 && harga / berat <= 20_000_000;

/** Pure: the products out of the sheet, LM Raja Emas first, then by jenis and weight. Exported for tests. */
export function parseHargaJual(csv: string): ProdukLm[] {
  const rows = parseCsv(csv);
  const head = (rows.shift() ?? []).map((h) => h.trim().toLowerCase());
  const col = (name: string) => head.findIndex((h) => h.startsWith(name));
  const [cSku, cProd, cBerat, cHarga] = [col('sku'), col('product'), col('weight'), col('sell')];
  if ([cSku, cBerat, cHarga].some((c) => c < 0)) throw new Error('kolom SKU / Weight / Sell price tidak ada');
  const out: ProdukLm[] = [];
  for (const r of rows) {
    const sku = (r[cSku] ?? '').trim().toUpperCase();
    if (!sku || out.some((p) => p.sku === sku)) continue;
    const berat = num(r[cBerat]);
    const harga = Math.round(num(r[cHarga]));
    if (!(berat > 0) || !(harga > 0)) continue;
    const lmb = /^LMB-\d+$/.test(sku);
    // A wrong LM Raja Emas price stops the update (see refreshHargaJual); another product is only left out.
    if (!lmb && !hargaWajar(harga, berat)) continue;
    const jenis = (cProd >= 0 && r[cProd]?.trim()) || (lmb ? LM_RAJA_EMAS : '');
    if (!jenis) continue;
    // Design series: "LMS-B-1-Candi Borobudur" → the design is part of the name.
    const desain = /^LMS-[^-]+-[\d.]+-(.+)$/i.exec((r[cSku] ?? '').trim())?.[1]?.trim();
    const nama = [jenis, desain && !jenis.toLowerCase().includes(desain.toLowerCase()) ? desain : null, gramasi(berat)].filter(Boolean).join(' ');
    out.push({ sku, jenis, nama, berat, harga });
  }
  const urut = (p: ProdukLm) => (p.jenis === LM_RAJA_EMAS ? '' : p.jenis!);
  return out.sort((a, b) => urut(a).localeCompare(urut(b)) || a.berat - b.berat || a.nama.localeCompare(b.nama));
}

export async function refreshHargaJual(): Promise<boolean> {
  if (!HARGA_JUAL_CSV_URL) return false;
  try {
    const res = await fetch(HARGA_JUAL_CSV_URL, { redirect: 'follow', signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const produk = parseHargaJual(await res.text());
    if (!produk.some((p) => p.sku.startsWith('LMB-'))) throw new Error('tidak ada produk LMB di sheet');
    // A gram of gold is never cheaper than Rp 500.000 or above Rp 20.000.000: catches a broken sheet.
    const bad = produk.find((p) => !hargaWajar(p.harga, p.berat));
    if (bad) throw new Error(`harga ${bad.sku} tidak wajar (${bad.harga})`);
    latest = { sumber: 'google-sheet', diambil: new Date().toISOString(), produk };
    lastError = null;
    await q(
      `INSERT INTO harga_jual_api (id, data, fetched_at) VALUES (1, $1, now())
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, fetched_at = EXCLUDED.fetched_at`,
      [JSON.stringify(latest)],
    );
    const pusat = new Map(produk.map((p) => [p.sku, p.harga]));
    await bersihkanManual(['jual'], (_b, _t, sku) => pusat.get(sku) ?? null);
    return true;
  } catch (e) {
    const msg = (e as Error).message;
    if (msg !== lastError) console.warn(`[harga-jual] gagal mengambil sheet harga LM: ${msg} — memakai salinan terakhir`);
    lastError = msg;
    return false;
  }
}

async function loadSavedHargaJual() {
  const saved = await one<{ data: HargaJual }>('SELECT data FROM harga_jual_api WHERE id = 1');
  if (saved?.data?.produk?.length) latest = saved.data;
}

/** Only the leader fetches the sheet; followers re-read the database copy (see harga.ts). */
export async function startHargaJualSync(isLeader: () => boolean = () => true) {
  if (!HARGA_JUAL_CSV_URL) {
    console.log('[harga-jual] HARGA_JUAL_CSV_URL kosong — fitur beli LM tidak punya harga');
    return;
  }
  await loadSavedHargaJual();
  const ok = isLeader() ? await refreshHargaJual() : false;
  console.log(`[harga-jual] ${ok ? `${latest!.produk.length} produk terambil` : latest ? 'memakai salinan ' + latest.diambil : 'BELUM ADA DATA'}`);
  setInterval(() => void (isLeader() ? refreshHargaJual() : loadSavedHargaJual().catch(() => {})), 5 * 60_000).unref();
}

/** The central sell-price list (no manual prices). */
export const hargaJual = (): HargaJual | null => latest;
/** The sell-price list a branch uses: the central list with the store's manual prices put in. */
export const hargaJualCabang = async (branchId: string): Promise<HargaJual | null> => (latest ? terapkanJual(latest, await manualCabang(branchId)) : null);
export const hargaJualStatus = () => ({ diambil: latest?.diambil ?? null, jumlah: latest?.produk.length ?? 0, error: lastError });
