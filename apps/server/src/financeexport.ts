// Finance export: the payout list as shown on the Finance page (same filter: tab, branch, search, payer, period),
// as an Excel workbook (sheets Transaksi, Per cabang, Per petugas) or an A4 landscape PDF in the monitor-cs look.
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import type ExcelJS from 'exceljs';
import { STATUS_LABEL, type TxStatus } from '@rajaemas/shared';

const require = createRequire(import.meta.url);
const font = (w: number) => require.resolve(`@fontsource/nunito/files/nunito-latin-${w}-normal.woff`);
const LOGO = fileURLToPath(new URL('../assets/logo-rei.png', import.meta.url));

// monitor-cs colours (apps/web/src/styles.css, --c-*)
const PRIMER = '#5436AA';
const PRIMER_GELAP = '#371F76';
const MALAM = '#17083B';
const PERMUKAAN = '#F6F6FF';
const GARIS = '#E5E5E5';
const TEKS = '#0F052C';
const TEKS_2 = '#525252';
const DI_GELAP = '#D7D4FC';

export interface BarisEkspor {
  no: string;
  status: TxStatus;
  total: number;
  bank: { bank: string; norek: string; atasNama: string; validasi?: { status: string } } | null;
  /** Dana dibagi ke dua rekening: rekening kedua. */
  bank2?: { bank: string; norek: string; atasNama: string; validasi?: { status: string } } | null;
  created_at: string | Date;
  signed_at: string | Date | null;
  hs_validated_at: string | Date | null;
  hs_validated_nama: string | null;
  paid_at: string | Date | null;
  paid_by_nama: string | null;
  pusat_ttd_nama: string | null;
  demo: boolean;
  nama: string | null;
  hp: string | null;
  branch: string;
  counter: string;
  staff: string;
  n_item: number;
  notaUrl: string | null;
}

export interface DataEkspor {
  /** "Finance pusat" or "Finance · <grup>" */
  wilayah: string;
  /** One line per active filter, e.g. "Status: Selesai", "Periode (tanggal dibayar): 1 Des 2026 – 15 Des 2026". */
  saring: string[];
  dibuatOleh: string;
  dibuatPada: Date;
  rows: BarisEkspor[];
}

const nama = (b: string) => b.replace(/^RAJA EMAS\s*-\s*/i, '');
const tgl = (v: string | Date | null) => (v ? new Date(v) : null);
const fmtTgl = (v: string | Date | null) =>
  v ? new Date(v).toLocaleString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' }) : '–';
/** Short WIB date for the PDF table: 15/12/2026 16.48 */
const fmtPendek = (v: string | Date | null) =>
  v ? new Date(v).toLocaleString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' }).replace(',', '') : '–';
const rupiah = (n: number) => `Rp ${Math.round(n).toLocaleString('id-ID')}`;
const metode = (r: BarisEkspor) => (r.bank ? 'Transfer' : 'Tunai');
const statusRek = (r: BarisEkspor) =>
  !r.bank ? '' : r.bank.validasi?.status === 'cocok' && (!r.bank2 || r.bank2.validasi?.status === 'cocok') ? 'Cocok' : 'Belum dicek';
/** Wall-clock WIB as a "local" date for Excel, which has no time zones: the cell shows the WIB time. */
const wib = (v: string | Date | null) => {
  const d = tgl(v);
  return d ? new Date(d.getTime() + 7 * 3600_000) : null;
};

type Grup = { kunci: string; n: number; total: number; lunas: number; totalLunas: number; perlu: number; totalPerlu: number };
function kelompok(rows: BarisEkspor[], kunci: (r: BarisEkspor) => string | null) {
  const m = new Map<string, Grup>();
  for (const r of rows) {
    const k = kunci(r);
    if (k == null) continue;
    const g = m.get(k) ?? { kunci: k, n: 0, total: 0, lunas: 0, totalLunas: 0, perlu: 0, totalPerlu: 0 };
    g.n++;
    g.total += r.total;
    if (r.status === 'lunas' || r.status === 'dibayar') (g.lunas++, (g.totalLunas += r.total));
    if (r.status === 'menunggu_pembayaran') (g.perlu++, (g.totalPerlu += r.total));
    m.set(k, g);
  }
  return [...m.values()].sort((a, b) => b.total - a.total);
}

export function ringkas(rows: BarisEkspor[]) {
  const jumlah = (f: (r: BarisEkspor) => boolean) => rows.filter(f).reduce((a, r) => ({ n: a.n + 1, total: a.total + r.total }), { n: 0, total: 0 });
  return {
    semua: jumlah(() => true),
    dibayar: jumlah((r) => r.status === 'lunas' || r.status === 'dibayar'),
    perlu: jumlah((r) => r.status === 'menunggu_pembayaran'),
    transfer: jumlah((r) => !!r.bank),
    tunai: jumlah((r) => !r.bank),
  };
}

export async function financeXlsx(d: DataEkspor): Promise<Buffer> {
  // Lazy: exceljs loads on the first export, not at startup.
  const { default: Excel } = await import('exceljs');
  const wb = new Excel.Workbook();
  wb.creator = 'Raja Emas Indonesia';
  wb.created = d.dibuatPada;
  const RP = '"Rp" #,##0';
  const TGL = 'dd mmm yyyy hh:mm';
  const kepala = (ws: ExcelJS.Worksheet, judul: string, kolom: number) => {
    ws.mergeCells(1, 1, 1, kolom);
    const c = ws.getCell(1, 1);
    c.value = `${judul} · ${d.wilayah}`;
    c.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF371F76' } };
    c.alignment = { vertical: 'middle' };
    ws.getRow(1).height = 26;
    const info = [...d.saring, `Diekspor ${fmtTgl(d.dibuatPada)} WIB oleh ${d.dibuatOleh}`];
    info.forEach((t, i) => {
      ws.mergeCells(2 + i, 1, 2 + i, kolom);
      const x = ws.getCell(2 + i, 1);
      x.value = t;
      x.font = { size: 10, color: { argb: 'FF525252' } };
    });
    return 2 + info.length + 1; // header row of the table
  };
  const judulTabel = (row: ExcelJS.Row) => {
    row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    row.eachCell((c) => {
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF5436AA' } };
      c.alignment = { vertical: 'middle', wrapText: true };
      c.border = { bottom: { style: 'thin', color: { argb: 'FF371F76' } } };
    });
    row.height = 22;
  };

  // ---- Transaksi
  const ws = wb.addWorksheet('Transaksi', { views: [{ state: 'frozen', ySplit: 0 }] });
  const kol: { h: string; w: number; f?: string }[] = [
    { h: 'No. transaksi', w: 20 },
    { h: 'Tanggal transaksi (WIB)', w: 19, f: TGL },
    { h: 'Cabang', w: 26 },
    { h: 'Counter', w: 12 },
    { h: 'CS', w: 20 },
    { h: 'Penjual', w: 24 },
    { h: 'HP penjual', w: 15 },
    { h: 'Jumlah item', w: 8 },
    { h: 'Metode', w: 10 },
    { h: 'Bank', w: 12 },
    { h: 'No. rekening', w: 18 },
    { h: 'Atas nama', w: 24 },
    { h: 'Cek rekening', w: 12 },
    { h: 'Jumlah dibayar', w: 17, f: RP },
    { h: 'Status', w: 22 },
    { h: 'Divalidasi Head Store', w: 20 },
    { h: 'Waktu validasi (WIB)', w: 19, f: TGL },
    { h: 'Dibayar oleh', w: 20 },
    { h: 'Waktu dibayar (WIB)', w: 19, f: TGL },
    { h: 'TTD Pusat', w: 18 },
    { h: 'Demo', w: 7 },
    { h: 'Nota', w: 40 },
  ];
  const h0 = kepala(ws, 'Pembayaran ke penjual', kol.length);
  kol.forEach((k, i) => {
    ws.getColumn(i + 1).width = k.w;
    if (k.f) ws.getColumn(i + 1).numFmt = k.f;
  });
  const hr = ws.getRow(h0);
  hr.values = kol.map((k) => k.h);
  judulTabel(hr);
  ws.views = [{ state: 'frozen', ySplit: h0, xSplit: 1 }];
  d.rows.forEach((r, i) => {
    const row = ws.getRow(h0 + 1 + i);
    row.values = [
      r.no,
      wib(r.signed_at ?? r.created_at),
      nama(r.branch),
      r.counter,
      r.staff,
      r.nama ?? '',
      r.hp ?? '',
      r.n_item,
      metode(r),
      r.bank ? r.bank.bank + (r.bank2 ? ` / ${r.bank2.bank}` : '') : '',
      r.bank ? r.bank.norek + (r.bank2 ? ` / ${r.bank2.norek}` : '') : '',
      r.bank?.atasNama ?? '',
      statusRek(r),
      r.total,
      STATUS_LABEL[r.status] ?? r.status,
      r.hs_validated_nama ?? '',
      wib(r.hs_validated_at),
      r.paid_by_nama ?? '',
      wib(r.paid_at),
      r.pusat_ttd_nama ?? '',
      r.demo ? 'Ya' : '',
      r.notaUrl ? { text: r.notaUrl, hyperlink: r.notaUrl } : '',
    ];
    // account numbers stay text (leading zeros, no 1.23E+15)
    row.getCell(11).numFmt = '@';
    if (i % 2) row.eachCell((c) => (c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF6F6FF' } }));
  });
  const akhir = h0 + d.rows.length;
  const tot = ws.getRow(akhir + 1);
  tot.getCell(1).value = `Total ${d.rows.length} transaksi`;
  tot.getCell(14).value = d.rows.length ? { formula: `SUM(N${h0 + 1}:N${akhir})`, result: d.rows.reduce((a, r) => a + r.total, 0) } : 0;
  tot.font = { bold: true };
  tot.eachCell((c) => (c.border = { top: { style: 'thin', color: { argb: 'FF371F76' } } }));
  ws.autoFilter = { from: { row: h0, column: 1 }, to: { row: Math.max(h0, akhir), column: kol.length } };

  // ---- summaries
  // per branch: everything, paid and still to pay; per payer: only what they paid, so two columns
  const rekap = (judul: string, kolomKunci: string, grup: Grup[], lengkap: boolean) => {
    const s = wb.addWorksheet(judul);
    const kolom = lengkap
      ? (['n', 'total', 'lunas', 'totalLunas', 'perlu', 'totalPerlu'] as const)
      : (['n', 'total'] as const);
    const judulKolom = lengkap ? ['Transaksi', 'Total', 'Sudah dibayar', 'Total dibayar', 'Perlu dibayar', 'Total perlu dibayar'] : ['Transaksi dibayar', 'Total dibayar'];
    const h = kepala(s, judul, kolom.length + 1);
    s.getColumn(1).width = 30;
    kolom.forEach((k, i) => {
      s.getColumn(i + 2).width = k.startsWith('total') ? 19 : 14;
      if (k.startsWith('total')) s.getColumn(i + 2).numFmt = RP;
    });
    const row = s.getRow(h);
    row.values = [kolomKunci, ...judulKolom];
    judulTabel(row);
    grup.forEach((g, i) => (s.getRow(h + 1 + i).values = [g.kunci, ...kolom.map((k) => g[k])]));
    const t = s.getRow(h + 1 + grup.length);
    t.values = ['Total', ...kolom.map((k) => grup.reduce((a, g) => a + g[k], 0))];
    t.font = { bold: true };
    t.eachCell((c) => (c.border = { top: { style: 'thin', color: { argb: 'FF371F76' } } }));
    s.views = [{ state: 'frozen', ySplit: h }];
  };
  rekap('Per cabang', 'Cabang', kelompok(d.rows, (r) => nama(r.branch)), true);
  rekap(
    'Per petugas',
    'Dibayar oleh',
    kelompok(
      d.rows.filter((r) => r.paid_by_nama),
      (r) => r.paid_by_nama,
    ),
    false,
  );
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function financePdf(d: DataEkspor): Promise<Buffer> {
  // Lazy: pdfkit loads on the first PDF, not at startup.
  const { default: PDFDocument } = await import('pdfkit');
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 0, bufferPages: true, info: { Title: `Pembayaran ke penjual · ${d.wilayah}`, Author: 'Raja Emas Indonesia' } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((ok, fail) => {
    doc.on('data', (b: Buffer) => chunks.push(b));
    doc.on('end', () => ok(Buffer.concat(chunks)));
    doc.on('error', fail);
  });
  doc.registerFont('r', font(400));
  doc.registerFont('s', font(600));
  doc.registerFont('b', font(700));
  doc.registerFont('x', font(800));
  const PW = doc.page.width;
  const PH = doc.page.height;
  const L = 28;
  const R = PW - 28;
  const W = R - L;
  const BAWAH = PH - 36;

  // ---- purple band
  let y = 26;
  const pita = doc.linearGradient(L, 0, R, 0).stop(0, MALAM).stop(0.55, PRIMER_GELAP).stop(1, PRIMER);
  doc.roundedRect(L, y, W, 50, 10).fill(pita);
  doc.image(LOGO, L + 16, y + 12, { fit: [180, 26], valign: 'center' });
  doc.font('x').fontSize(15).fillColor('#ffffff').text('Pembayaran ke Penjual', L, y + 9, { width: W - 16, align: 'right' });
  doc.font('r').fontSize(8.5).fillColor(DI_GELAP).text(`${d.wilayah} · diekspor ${fmtTgl(d.dibuatPada)} WIB oleh ${d.dibuatOleh}`, L, y + 30, { width: W - 16, align: 'right' });
  y += 60;
  if (d.saring.length) {
    doc.font('r').fontSize(8.5).fillColor(TEKS_2).text(d.saring.join('   ·   '), L, y, { width: W });
    y = doc.y + 8;
  }

  // ---- summary tiles
  const rs = ringkas(d.rows);
  const tiles: [string, { n: number; total: number }][] = [
    ['Semua transaksi', rs.semua],
    ['Sudah dibayar', rs.dibayar],
    ['Perlu dibayar', rs.perlu],
    ['Transfer', rs.transfer],
    ['Tunai', rs.tunai],
  ];
  const tw = (W - 4 * 10) / 5;
  tiles.forEach(([k, v], i) => {
    const x = L + i * (tw + 10);
    doc.roundedRect(x, y, tw, 46, 10).fillAndStroke(i === 0 ? PERMUKAAN : '#ffffff', GARIS);
    doc.font('s').fontSize(8).fillColor(TEKS_2).text(`${k} · ${v.n}`, x + 12, y + 9, { width: tw - 24, lineBreak: false });
    doc.font('x').fontSize(13).fillColor(PRIMER_GELAP).text(rupiah(v.total), x + 12, y + 22, { width: tw - 24, lineBreak: false });
  });
  y += 58;

  // ---- table
  const kol: { h: string; w: number; a?: 'right' }[] = [
    { h: 'No. transaksi', w: 86 },
    { h: 'Tanggal (WIB)', w: 80 },
    { h: 'Cabang · CS', w: 114 },
    { h: 'Penjual', w: 124 },
    { h: 'Dibayar ke', w: 130 },
    { h: 'Jumlah', w: 78, a: 'right' },
    { h: 'Status', w: 96 },
    { h: 'Dibayar oleh', w: 0 },
  ];
  const tetap = kol.reduce((a, k) => a + k.w, 0);
  kol[kol.length - 1].w = W - tetap;
  const PAD = 6;
  const judulTabel = () => {
    doc.roundedRect(L, y, W, 20, 6).fill(PRIMER);
    let x = L;
    for (const k of kol) {
      doc.font('b').fontSize(8).fillColor('#ffffff').text(k.h, x + PAD, y + 6, { width: k.w - 2 * PAD, align: k.a, lineBreak: false });
      x += k.w;
    }
    y += 22;
  };
  judulTabel();
  const sel = (r: BarisEkspor): [string, string?][] => [
    [r.no, r.demo ? 'DEMO' : undefined],
    [fmtPendek(r.signed_at ?? r.created_at)],
    [nama(r.branch), `${r.counter} · ${r.staff}`],
    [r.nama ?? '–', r.hp ?? undefined],
    r.bank
      ? [`${r.bank.bank} ${r.bank.norek}${r.bank2 ? ` + ${r.bank2.bank} ${r.bank2.norek}` : ''}`, `a.n. ${r.bank.atasNama}`]
      : ['Tunai di counter'],
    [rupiah(r.total)],
    [STATUS_LABEL[r.status] ?? r.status],
    [r.paid_by_nama ?? '–', r.paid_at ? fmtPendek(r.paid_at) : undefined],
  ];
  d.rows.forEach((r, i) => {
    const isi = sel(r);
    // row height from the tallest cell
    let hMax = 0;
    isi.forEach(([a, b], j) => {
      const w = kol[j].w - 2 * PAD;
      const h = doc.font('s').fontSize(8).heightOfString(a, { width: w }) + (b ? doc.font('r').fontSize(7).heightOfString(b, { width: w }) + 1 : 0);
      hMax = Math.max(hMax, h);
    });
    const RH = hMax + 10;
    if (y + RH > BAWAH) {
      doc.addPage({ size: 'A4', layout: 'landscape', margin: 0 });
      y = 28;
      judulTabel();
    }
    if (i % 2) doc.rect(L, y, W, RH).fill(PERMUKAAN);
    let x = L;
    isi.forEach(([a, b], j) => {
      const k = kol[j];
      doc.font(j === 5 || j === 0 ? 'b' : 's').fontSize(8).fillColor(TEKS).text(a, x + PAD, y + 5, { width: k.w - 2 * PAD, align: k.a });
      if (b) doc.font('r').fontSize(7).fillColor(b === 'DEMO' ? PRIMER : TEKS_2).text(b, x + PAD, doc.y + 1, { width: k.w - 2 * PAD, align: k.a });
      x += k.w;
    });
    y += RH;
    doc.moveTo(L, y).lineTo(R, y).lineWidth(0.5).strokeColor(GARIS).stroke();
  });
  if (!d.rows.length) {
    doc.font('r').fontSize(9).fillColor(TEKS_2).text('Tidak ada transaksi untuk filter ini.', L, y + 10, { width: W, align: 'center' });
    y += 30;
  }
  if (y + 24 > BAWAH) {
    doc.addPage({ size: 'A4', layout: 'landscape', margin: 0 });
    y = 28;
  }
  doc.font('x').fontSize(9).fillColor(PRIMER_GELAP).text(`Total ${d.rows.length} transaksi`, L + PAD, y + 8, { lineBreak: false });
  const jx = L + kol.slice(0, 5).reduce((a, k) => a + k.w, 0);
  doc.text(rupiah(rs.semua.total), jx + PAD, y + 8, { width: kol[5].w - 2 * PAD, align: 'right', lineBreak: false });

  // ---- page numbers
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc.font('r').fontSize(7.5).fillColor(TEKS_2).text(`Raja Emas Indonesia · ${d.wilayah} · halaman ${i + 1} dari ${range.count}`, L, PH - 22, { width: W, align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}
