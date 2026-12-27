// Rekonsiliasi bank: read a bank statement exported from internet banking (CSV or Excel; BCA, BRI, Mandiri, BNI and
// others name their columns differently, so the columns are recognised by name), and match each movement to a payment
// in the system: money out ↔ transfer to a seller (jual), money in ↔ transfer from a buyer of logam mulia (beli).
import { q } from './db.ts';

export interface MutasiFile {
  tanggal: string; // YYYY-MM-DD
  keterangan: string;
  arah: 'keluar' | 'masuk';
  jumlah: number;
  saldo: number | null;
}

const H = {
  tanggal: /^(tgl|tanggal|date|trans(action)?\.? ?date|posting ?date|tgl\.? ?(trans|transaksi)|tanggal ?(transaksi|mutasi|posting|valuta))/i,
  keterangan: /(keterangan|deskripsi|description|uraian|remark|narasi|berita|detail|transaksi$)/i,
  debit: /^(debet|debit|mutasi ?debe?t|db|withdrawals?|keluar|pengeluaran|dana keluar)$/i,
  kredit: /^(kredit|credit|mutasi ?kredit|cr|deposits?|masuk|pemasukan|dana masuk)$/i,
  jumlah: /^(jumlah|nominal|amount|mutasi|nilai|jumlah ?mutasi)$/i,
  dk: /^(db ?\/ ?cr|cr ?\/ ?db|d ?\/ ?k|dk|d\/c|type|tipe|jenis)$/i,
  saldo: /(saldo|balance)/i,
};

/** Rupiah amount as written by banks: 1.250.000,00 / 1,250,000.00 / 1250000 / -1.000 / (1.000) / 1,000.00 DB */
export function angka(v: unknown): { n: number; tanda: 'keluar' | 'masuk' | null } | null {
  if (typeof v === 'number') return Number.isFinite(v) ? { n: Math.abs(Math.round(v)), tanda: v < 0 ? 'keluar' : null } : null;
  let s = String(v ?? '').trim().toUpperCase();
  if (!s) return null;
  let tanda: 'keluar' | 'masuk' | null = null;
  const akhir = /\s*(DB|DR|CR|D|K|C)\.?$/.exec(s);
  if (akhir) {
    tanda = ['DB', 'DR', 'D'].includes(akhir[1]) ? 'keluar' : 'masuk';
    s = s.slice(0, akhir.index);
  }
  if (/^\(.*\)$/.test(s) || /^-/.test(s) || /-$/.test(s)) tanda = 'keluar';
  s = s.replace(/^RP\.?/, '').replace(/[()\s-]/g, '').replace(/^RP\.?/, '');
  if (!/^[\d.,]+$/.test(s)) return null;
  const titik = s.lastIndexOf('.');
  const koma = s.lastIndexOf(',');
  let x: number;
  if (titik >= 0 && koma >= 0) x = titik > koma ? Number(s.replace(/,/g, '')) : Number(s.replace(/\./g, '').replace(',', '.'));
  else if (koma >= 0) x = /^\d{1,3}(,\d{3})+$/.test(s) ? Number(s.replace(/,/g, '')) : Number(s.replace(',', '.'));
  else if (titik >= 0) x = /^\d{1,3}(\.\d{3})+$/.test(s) ? Number(s.replace(/\./g, '')) : Number(s);
  else x = Number(s);
  return Number.isFinite(x) ? { n: Math.round(x), tanda } : null;
}

const BULAN: Record<string, number> = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MEI: 5, MAY: 5, JUN: 6, JUL: 7, AGU: 8, AGT: 8, AUG: 8, SEP: 9, OKT: 10, OCT: 10, NOV: 11, DES: 12, DEC: 12 };
const dua = (n: number) => String(n).padStart(2, '0');
/** Statement date: 15/12/2026, 15-12-26, 2026-12-15, 15 Des 2026, 15-DEC-2026, a date cell, or 15/12 (year from `tahun`). */
export function tanggal(v: unknown, tahun: number): string | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return `${v.getUTCFullYear()}-${dua(v.getUTCMonth() + 1)}-${dua(v.getUTCDate())}`;
  const s = String(v ?? '').trim().toUpperCase();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  let y: number, mo: number, d: number;
  if (m) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = /^(\d{1,2})[-/. ]([A-Z]{3})[A-Z]*[-/. ](\d{2,4})/.exec(s))) [d, mo, y] = [+m[1], BULAN[m[2]] ?? 0, +m[3]];
  else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/.exec(s))) [d, mo, y] = [+m[1], +m[2], +m[3]];
  else if ((m = /^(\d{1,2})[-/.](\d{1,2})$/.exec(s))) [d, mo, y] = [+m[1], +m[2], tahun];
  else return null;
  if (y < 100) y += 2000;
  if (!mo || mo > 12 || !d || d > 31 || y < 2000 || y > 2100) return null;
  return `${y}-${dua(mo)}-${dua(d)}`;
}

function bacaCsv(teks: string): string[][] {
  const baris = teks.replace(/^﻿/, '').split(/\r?\n/).slice(0, 5);
  const pemisah = [',', ';', '\t', '|'].map((p) => ({ p, n: baris.reduce((a, b) => a + b.split(p).length, 0) })).sort((a, b) => b.n - a.n)[0].p;
  const out: string[][] = [];
  let sel = '';
  let row: string[] = [];
  let kutip = false;
  const t = teks.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (kutip) {
      if (c === '"' && t[i + 1] === '"') (sel += '"'), i++;
      else if (c === '"') kutip = false;
      else sel += c;
    } else if (c === '"') kutip = true;
    else if (c === pemisah) row.push(sel), (sel = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      row.push(sel);
      out.push(row);
      row = [];
      sel = '';
    } else sel += c;
  }
  if (sel || row.length) row.push(sel), out.push(row);
  return out.map((r) => r.map((x) => x.trim().replace(/^'/, '')));
}

async function bacaXlsx(buf: Buffer): Promise<unknown[][]> {
  // Lazy: exceljs loads on the first bank statement upload, not at startup.
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  const ws = wb.worksheets[0];
  if (!ws) return [];
  const out: unknown[][] = [];
  ws.eachRow({ includeEmpty: false }, (r) => {
    const v = (r.values as unknown[]).slice(1).map((c) => {
      if (c && typeof c === 'object' && !(c instanceof Date)) {
        const o = c as { result?: unknown; text?: unknown; richText?: { text: string }[] };
        return o.result ?? o.text ?? o.richText?.map((x) => x.text).join('') ?? '';
      }
      return c ?? '';
    });
    out.push(v);
  });
  return out;
}

export class FileMutasiError extends Error {}

/** Movements in the file, oldest first as written; rows that are not movements (titles, totals, pending) are skipped. */
export async function bacaMutasi(buf: Buffer, tahun = new Date().getFullYear()): Promise<{ rows: MutasiFile[]; dilewati: number; kolom: Record<string, string> }> {
  const xlsx = buf.subarray(0, 2).toString() === 'PK';
  if (!xlsx && buf.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) throw new FileMutasiError('File .xls lama belum didukung: simpan ulang sebagai .xlsx atau CSV');
  const sel = xlsx ? await bacaXlsx(buf) : bacaCsv(buf.toString('utf8'));
  // header row: a date column and an amount (single, or debit + credit)
  let hi = -1;
  let col: Partial<Record<keyof typeof H, number>> = {};
  for (let i = 0; i < Math.min(sel.length, 40) && hi < 0; i++) {
    const c: typeof col = {};
    sel[i].forEach((v, j) => {
      const s = String(v ?? '').trim();
      if (!s || s.length > 40) return;
      for (const k of Object.keys(H) as (keyof typeof H)[]) if (c[k] == null && H[k].test(s)) {
        // "Saldo" also matches nothing else; "Mutasi" is the amount, not the description
        c[k] = j;
        break;
      }
    });
    if (c.tanggal != null && (c.jumlah != null || (c.debit != null && c.kredit != null))) (hi = i), (col = c);
  }
  if (hi < 0) throw new FileMutasiError('Kolom tanggal dan jumlah (atau debet/kredit) tidak ditemukan. Pastikan file mutasi dari internet banking memuat baris judul kolom.');
  const rows: MutasiFile[] = [];
  let dilewati = 0;
  for (const r of sel.slice(hi + 1)) {
    if (!r.some((v) => String(v ?? '').trim())) continue;
    const tgl = tanggal(r[col.tanggal!], tahun);
    const ket = col.keterangan != null ? String(r[col.keterangan] ?? '').replace(/\s+/g, ' ').trim() : '';
    let arah: 'keluar' | 'masuk' | null = null;
    let jumlah = 0;
    if (col.debit != null && col.kredit != null) {
      const d = angka(r[col.debit]);
      const k = angka(r[col.kredit]);
      if (d && d.n > 0) (arah = 'keluar'), (jumlah = d.n);
      else if (k && k.n > 0) (arah = 'masuk'), (jumlah = k.n);
    } else {
      const a = angka(r[col.jumlah!]);
      const dk = col.dk != null ? String(r[col.dk] ?? '').trim().toUpperCase() : '';
      if (a && a.n > 0) {
        jumlah = a.n;
        arah = /^(D|DB|DR|DEBET|DEBIT)/.test(dk) ? 'keluar' : /^(K|C|CR|KREDIT|CREDIT)/.test(dk) ? 'masuk' : (a.tanda ?? 'masuk');
      }
    }
    if (!tgl || !arah || !jumlah) {
      dilewati++;
      continue;
    }
    const s = col.saldo != null ? angka(r[col.saldo]) : null;
    rows.push({ tanggal: tgl, keterangan: ket || '(tanpa keterangan)', arah, jumlah, saldo: s ? (s.tanda === 'keluar' ? -s.n : s.n) : null });
  }
  if (!rows.length) throw new FileMutasiError('Tidak ada baris mutasi yang terbaca di file ini');
  const nama = Object.fromEntries(Object.entries(col).map(([k, j]) => [k, String(sel[hi][j as number] ?? '')]));
  return { rows, dilewati, kolom: nama };
}

/** Same movement twice in one file (two equal transfers on a day) stays two rows: the repeat count is in the key. */
export function kunciMutasi(rekening: string, rows: MutasiFile[]) {
  const n = new Map<string, number>();
  return rows.map((r) => {
    const dasar = [rekening.trim().toUpperCase(), r.tanggal, r.arah, r.jumlah, r.keterangan.toUpperCase()].join('|');
    const k = (n.get(dasar) ?? 0) + 1;
    n.set(dasar, k);
    return `${dasar}|${k}`;
  });
}

const kata = (s: string | null | undefined) =>
  (s ?? '')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((w) => w.length >= 3 && !['BIN', 'BINTI', 'DAN', 'PT', 'CV', 'IBU', 'BAPAK', 'SDR'].includes(w));

/** How well a payment fits a movement: name and account number in the description, and the days between them. */
export function skor(ket: string, k: { nama: string | null; atasNama: string | null; norek: string | null; selisihHari: number }) {
  const K = ket.toUpperCase();
  const digit = K.replace(/\D/g, '');
  let s = 0;
  const nama = new Set([...kata(k.atasNama), ...kata(k.nama)]);
  for (const w of nama) if (K.includes(w)) s += 10;
  const nr = (k.norek ?? '').replace(/\D/g, '');
  if (nr.length >= 6 && (digit.includes(nr) || digit.includes(nr.slice(-6)))) s += 25;
  return s - Math.abs(k.selisihHari);
}

const HARI = 3;
/** The part of a payment that goes through the bank: the transfer part of a split payment (part cash), else the total. */
export const JUMLAH_TRANSFER = `COALESCE((t.pembayaran->>'transfer')::numeric, t.total)`;
/**
 * Match every open movement (not matched, not ignored) to a payment with the same amount, the right kind, recorded
 * within 3 days, not matched yet. A movement is matched only when one payment clearly fits best; a tie is left
 * for finance to pick. Returns how many were matched.
 */
export async function cocokkanOtomatis(): Promise<number> {
  const pasang = await q(
    `SELECT m.id AS mid, m.keterangan, t.id AS tid, t.customer->>'nama' AS nama, t.bank->>'atasNama' AS atas_nama, t.bank->>'norek' AS norek,
            ((t.paid_at AT TIME ZONE 'Asia/Jakarta')::date - m.tanggal) AS selisih, m.tanggal
       FROM bank_mutasi m
       JOIN transactions t ON ${JUMLAH_TRANSFER} = m.jumlah AND NOT t.demo AND t.paid_at IS NOT NULL AND t.status IN ('dibayar','lunas')
            AND t.pembayaran->>'metode' IS DISTINCT FROM 'tunai'
            AND ((m.arah = 'keluar' AND t.jenis = 'jual') OR (m.arah = 'masuk' AND t.jenis = 'beli'))
            AND (t.paid_at AT TIME ZONE 'Asia/Jakarta')::date BETWEEN m.tanggal - ${HARI} AND m.tanggal + ${HARI}
      WHERE m.tx_id IS NULL AND m.abaikan_alasan IS NULL
        AND NOT EXISTS (SELECT 1 FROM bank_mutasi x WHERE x.tx_id = t.id)`,
  );
  const per = new Map<string, { tid: string; s: number }[]>();
  for (const p of pasang) {
    const s = skor(p.keterangan, { nama: p.nama, atasNama: p.atas_nama, norek: p.norek, selisihHari: p.selisih });
    per.set(p.mid, [...(per.get(p.mid) ?? []), { tid: p.tid, s }]);
  }
  // strongest fits first, so a payment that fits two movements goes to the one it fits best
  const urut = [...per.entries()].map(([mid, c]) => ({ mid, c: c.sort((a, b) => b.s - a.s) })).sort((a, b) => b.c[0].s - a.c[0].s);
  const dipakai = new Set<string>();
  let n = 0;
  for (const { mid, c } of urut) {
    const bebas = c.filter((x) => !dipakai.has(x.tid));
    if (!bebas.length || (bebas.length > 1 && bebas[0].s === bebas[1].s)) continue;
    const r = await q(
      `UPDATE bank_mutasi SET tx_id = $2, cocok_oleh = 'otomatis', cocok_at = now()
        WHERE id = $1 AND tx_id IS NULL AND NOT EXISTS (SELECT 1 FROM bank_mutasi x WHERE x.tx_id = $2) RETURNING id`,
      [mid, bebas[0].tid],
    );
    if (r.length) dipakai.add(bebas[0].tid), n++;
  }
  return n;
}
