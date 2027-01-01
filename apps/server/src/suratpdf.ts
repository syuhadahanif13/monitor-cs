// PDF of the signed ownership letter (Surat Pernyataan Kepemilikan, Asal-Usul, dan Keabsahan Barang) — the file that receives the e-meterai.
// It shows the frozen document content (documents.ts), so it says exactly what the customer signed,
// and leaves an empty box for the e-meterai directly left of the signature.
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { gram, persen } from '@rajaemas/shared';
import type { kepemilikanContent } from './documents.ts';

type Baru = 'pembuka' | 'pengantar' | 'butir' | 'penutup';
/** Letters signed before Legal's wording have no opening, numbered points or closing: only `pernyataan`. */
type Content = Omit<ReturnType<typeof kepemilikanContent>, Baru> & Partial<Pick<ReturnType<typeof kepemilikanContent>, Baru>>;

/** Where the e-meterai goes. Points (1/72 inch), origin top-left, `page` starts at 1. */
export interface MeteraiBox {
  page: number;
  x: number;
  y: number;
  size: number;
  pageWidth: number;
  pageHeight: number;
}

const require = createRequire(import.meta.url);
const font = (w: number) => require.resolve(`@fontsource/nunito/files/nunito-latin-${w}-normal.woff`);
const LOGO = fileURLToPath(new URL('../assets/logo-rei.png', import.meta.url));

const UNGU = '#3a1b47';
const TINTA = '#241a2b';
const REDUP = '#6d6275';
const GARIS = '#ddd5e3';
const M = 42; // page margin
const METERAI = 78; // about 2.75 cm, the size of the printed stamp area

const waktu = (d: Date) => d.toLocaleString('id-ID', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Jakarta' }) + ' WIB';

export async function suratKepemilikanPdf(
  c: Content,
  signature: Buffer,
  signedAt: Date,
  contentHash: string,
  /** The officer's signature from the nota ("Disaksikan petugas"); without it the officer's slot stays empty. */
  saksi?: { ttd: Buffer; nama: string | null } | null,
): Promise<{ pdf: Buffer; box: MeteraiBox }> {
  // Lazy: pdfkit loads on the first letter, not at startup.
  const { default: PDFDocument } = await import('pdfkit');
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: M, left: M, right: M, bottom: M },
    bufferPages: true,
    info: { Title: `${c.title} ${c.no}`, Author: 'Raja Emas Indonesia', CreationDate: signedAt },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((ok, fail) => {
    doc.on('data', (b: Buffer) => chunks.push(b));
    doc.on('end', () => ok(Buffer.concat(chunks)));
    doc.on('error', fail);
  });
  doc.registerFont('r', font(400));
  doc.registerFont('b', font(700));
  const W = doc.page.width - M * 2;
  const right = M + W;
  const bottom = () => doc.page.height - M - 18; // 18 = footer line
  const need = (h: number) => {
    if (doc.y + h > bottom()) doc.addPage();
  };

  // ---- Header
  doc.roundedRect(M, M, 168, 46, 8).fill(UNGU);
  doc.image(LOGO, M + 12, M + 7, { fit: [144, 32], align: 'center', valign: 'center' });
  // No name as text: the logo carries it.
  doc.font('r').fontSize(8.5).fillColor(REDUP).text([c.gerai.nama, c.gerai.alamat].filter(Boolean).join(' · '), M + 190, M + 2, { width: W - 190, align: 'right' });
  doc.y = Math.max(doc.y, M + 46) + 18;
  doc.font('b').fontSize(14).fillColor(TINTA).text(c.title.toUpperCase(), M, doc.y, { width: W, align: 'center', characterSpacing: 0.6 });
  doc.font('r').fontSize(9.5).fillColor(REDUP).text(`No. ${c.no} · Transaksi ${c.tx_no}`, M, doc.y + 2, { width: W, align: 'center' });
  doc.y += 14;

  // ---- Who signs
  const kv = (k: string, v: string | null | undefined, bold = false) => {
    if (!v) return;
    doc.font(bold ? 'b' : 'r').fontSize(10);
    const h = doc.heightOfString(v, { width: W - 130 });
    need(h + 3);
    const y = doc.y;
    doc.font('r').fillColor(REDUP).text(k, M, y, { width: 124 });
    doc.font(bold ? 'b' : 'r').fillColor(TINTA).text(v, M + 130, y, { width: W - 130 });
    doc.y = y + h + 3;
  };
  const para = (t: string, gap = 6) => {
    doc.font('r').fontSize(10);
    need(doc.heightOfString(t, { width: W }) + gap);
    doc.fillColor(TINTA).text(t, M, doc.y, { width: W });
    doc.y += gap;
  };
  const baru = !!c.butir;
  para('Yang bertanda tangan di bawah ini:');
  kv(baru ? 'Nama lengkap (sesuai ID)' : 'Nama', c.pihak.nama, true);
  kv(baru ? `Nomor ID (${c.pihak.id_label ?? 'NIK'})` : (c.pihak.id_label ?? 'NIK'), c.pihak.id_nomor ?? c.pihak.nik);
  kv('Kewarganegaraan', c.pihak.kewarganegaraan);
  kv('Tanggal lahir', c.pihak.tgl_lahir);
  kv('Usia', c.pihak.umur != null ? `${c.pihak.umur} tahun` : null);
  kv('Agama', c.pihak.agama);
  kv(baru ? 'Alamat lengkap (sesuai ID)' : 'Alamat', c.pihak.alamat);
  kv('No. HP', c.pihak.hp);
  const own = c.kepemilikan;
  kv('Status emas', own.status + (own.pemilik ? ` — pemilik ${own.pemilik} (${own.hubungan})` : ''));
  kv('Asal perolehan', own.asal);
  kv('Surat pembelian', c.surat_pembelian);
  kv('Surat kuasa pemilik', c.surat_kuasa);
  doc.y += 6;

  // ---- Items
  para(c.pembuka ?? 'atas barang berikut:');
  const col = [
    { t: 'No', x: M + 8, w: 22, a: 'left' as const },
    { t: 'Uraian barang', x: M + 34, w: W - 34 - 150, a: 'left' as const },
    { t: 'Berat bersih', x: right - 146, w: 74, a: 'right' as const },
    { t: 'Kadar', x: right - 66, w: 58, a: 'right' as const },
  ];
  const thead = () => {
    const y = doc.y;
    doc.roundedRect(M, y, W, 20, 4).fill('#f1ecf5');
    for (const k of col) doc.font('b').fontSize(8.5).fillColor(REDUP).text(k.t, k.x, y + 5, { width: k.w, align: k.a });
    doc.y = y + 20;
  };
  need(60);
  thead();
  for (const it of c.items) {
    const judul = `${it.jenis}, ${it.nama}`;
    const rinci = [
      [it.kondisi, `berat kotor ${gram(it.berat_kotor)}`, it.non_emas ? `non-emas ${gram(it.non_emas)}` : '', it.kadar_dari ? `kadar: ${it.kadar_dari}` : ''].filter(Boolean).join(' · '),
      ...it.sub_item.map((p) => `- ${p.no} ${p.nama}${p.berat != null ? ` · ${gram(p.berat)}` : ''} (termasuk berat item)`),
    ].join('\n');
    const h1 = doc.font('b').fontSize(10).heightOfString(judul, { width: col[1].w });
    const h2 = doc.font('r').fontSize(8.5).heightOfString(rinci, { width: col[1].w });
    const h = h1 + h2 + 12;
    if (doc.y + h > bottom()) {
      doc.addPage();
      thead();
    }
    const y = doc.y;
    doc.font('r').fontSize(10).fillColor(TINTA).text(String(it.no), col[0].x, y + 6, { width: col[0].w });
    doc.font('b').text(judul, col[1].x, y + 6, { width: col[1].w });
    doc.font('r').fontSize(8.5).fillColor(REDUP).text(rinci, col[1].x, y + 6 + h1, { width: col[1].w });
    doc.fontSize(10).fillColor(TINTA);
    doc.text(gram(it.berat_bersih), col[2].x, y + 6, { width: col[2].w, align: 'right' });
    doc.text(persen(it.kadar), col[3].x, y + 6, { width: col[3].w, align: 'right' });
    doc.moveTo(M, y + h).lineTo(right, y + h).lineWidth(0.6).strokeColor(GARIS).stroke();
    doc.y = y + h;
  }
  doc.y += 12;

  // ---- Statements
  const nomor = (label: string, t: string, x: number, font: 'r' | 'b' = 'r', gap = 4) => {
    doc.font(font).fontSize(10);
    const w = right - x - 18;
    const h = doc.heightOfString(t, { width: w, lineGap: 1.5 });
    need(h + gap);
    const y = doc.y;
    doc.font('r').fillColor(TINTA).text(label, x, y, { width: 16 });
    doc.font(font).text(t, x + 18, y, { width: w, lineGap: 1.5 });
    doc.y = y + h + gap;
  };
  const teks = (t: string, x: number, gap = 4) => {
    doc.font('r').fontSize(10);
    const w = right - x;
    const h = doc.heightOfString(t, { width: w, lineGap: 1.5 });
    need(h + gap);
    doc.fillColor(TINTA).text(t, x, doc.y, { width: w, lineGap: 1.5 });
    doc.y += gap;
  };
  if (c.butir) {
    para(c.pengantar ?? '', 4);
    c.butir.forEach((b, i) => {
      need(40); // a heading never sits alone at the bottom of a page
      nomor(`${i + 1}.`, b.judul, M, 'b', 2);
      teks(b.isi, M + 18);
      (b.sub ?? []).forEach((t, j) => nomor(`${String.fromCharCode(97 + j)}.`, t, M + 18));
      doc.y += 2;
    });
    if (c.penutup) para(c.penutup);
  } else {
    para('dengan ini menyatakan:', 4);
    c.pernyataan.forEach((t, i) => nomor(`${i + 1}.`, t, M));
  }

  // ---- Signatures: officer on the left, customer (e-meterai + signature) on the right. Never split over pages.
  doc.y += 12;
  need(138);
  const y0 = doc.y;
  const kiriW = 170;
  const kananX = M + kiriW + 30;
  const kananW = right - kananX;
  doc.font('r').fontSize(10).fillColor(TINTA);
  doc.text('Disaksikan petugas,', M, y0 + 14, { width: kiriW, align: 'center' });
  doc.text(`${c.gerai.nama}, ${waktu(signedAt)}`, kananX, y0, { width: kananW, align: 'center', height: 13, ellipsis: true });
  doc.text(baru ? 'Yang membuat pernyataan,' : 'Yang menyatakan,', kananX, y0 + 14, { width: kananW, align: 'center' });
  const boxY = y0 + 34;
  const box: MeteraiBox = {
    page: doc.bufferedPageRange().count,
    x: kananX + 6,
    y: boxY,
    size: METERAI,
    pageWidth: doc.page.width,
    pageHeight: doc.page.height,
  };
  doc.image(signature, kananX + METERAI + 14, boxY, { fit: [kananW - METERAI - 20, METERAI], align: 'center', valign: 'center' });
  if (saksi) doc.image(saksi.ttd, M, boxY, { fit: [kiriW, METERAI], align: 'center', valign: 'center' });
  const yn = boxY + METERAI + 6;
  doc.lineWidth(0.8).strokeColor(TINTA);
  doc.moveTo(M, yn).lineTo(M + kiriW, yn).stroke();
  doc.moveTo(kananX, yn).lineTo(right, yn).stroke();
  doc.font('b').fontSize(10).fillColor(TINTA);
  doc.text(saksi?.nama || c.petugas, M, yn + 4, { width: kiriW, align: 'center' });
  doc.text(c.pihak.nama, kananX, yn + 4, { width: kananW, align: 'center' });

  // ---- Footer on every page
  const n = doc.bufferedPageRange().count;
  for (let i = 0; i < n; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // text below the margin must not open a new page
    doc.font('r').fontSize(7.5).fillColor(REDUP);
    const y = doc.page.height - M - 2;
    doc.text(`Ditandatangani secara elektronik di tablet gerai. Kode verifikasi: ${contentHash}`, M, y, { width: W - 60, lineBreak: false });
    doc.text(`${c.no} · ${i + 1}/${n}`, right - 110, y + 10, { width: 110, align: 'right', lineBreak: false });
  }
  doc.end();
  return { pdf: await done, box };
}
