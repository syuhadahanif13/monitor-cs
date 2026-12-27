// PDF of the customer's XRF test report (one A4 page), the file sent over WhatsApp. Same content and look as the web
// report (apps/web/src/pages/customer/Laporan.tsx), in the monitor-cs style: purple header band, white cards, karat
// pill. It shows the final result CS settled on and one test point (camera picture with the shot marked, metal
// composition), never every reading.
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { beratBersih, gram, karatRange, persen, subNo, type Item, type PhaseData, type TahapXrf, type XrfPoint } from '@rajaemas/shared';
import { readStored } from './storage.ts';

const require = createRequire(import.meta.url);
const font = (w: number) => require.resolve(`@fontsource/nunito/files/nunito-latin-${w}-normal.woff`);
// light gold logo, for the purple band
const LOGO = fileURLToPath(new URL('../assets/logo-rei.png', import.meta.url));

// monitor-cs colours (apps/web/src/styles.css, --c-*)
const PRIMER = '#5436AA';
const PRIMER_GELAP = '#371F76';
const MALAM = '#17083B';
const WADAH_PRIMER = '#ECEAFE';
const PERMUKAAN = '#F6F6FF';
const WADAH = '#F5F5F5';
const GARIS = '#E5E5E5';
const TEKS = '#0F052C';
const TEKS_2 = '#525252';
const DI_GELAP = '#D7D4FC';
const EMAS_LEMBUT = '#FBF7EC';
const EMAS_TEKS = '#966E0E';

const ELEMEN: Record<string, string> = { Au: 'Emas', Ag: 'Perak', Cu: 'Tembaga', Zn: 'Seng', Ni: 'Nikel', Pd: 'Paladium', Pt: 'Platina', Cd: 'Kadmium', Fe: 'Besi' };
const WARNA: Record<string, string> = { Au: '#D4AF37', Ag: '#A9B1BB', Cu: '#C46A3A', Zn: '#7F8FA6' };

export const ALAT_XRF = { alat: 'LANscientific XRF', software: 'PEDX' };
const CATATAN = 'XRF mengukur kadar di permukaan pada titik yang ditembak. Kadar pada laporan ini adalah hasil akhir yang ditetapkan penguji.';

export interface LaporanPdfInput {
  item: Item;
  /** The phase whose result the report shows. */
  p: PhaseData;
  hasil: { kadar: number | null; karat: number | null; catatan: string | null };
  /** The test point shown, null before CS settled the kadar. */
  titik: XrfPoint | null;
  /** Every XRF shot per stage and their average (empty before CS settled the kadar). */
  tahap?: TahapXrf[];
  tx: { no: string; branch: { nama: string; alamat?: string | null }; staff: { nama: string }; createdAt: string };
  serial: string | null;
  /** Web address of the report: the QR code points here. */
  url: string;
}

const tanggal = (iso: string) => new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta' });
const jam = (iso: string) => new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Jakarta' });

/** A stored picture (/files/…) as JPEG for the PDF; null when it cannot be read. */
async function gambar(url: string | null | undefined, lebar: number): Promise<Buffer | null> {
  if (!url?.startsWith('/files/')) return null;
  try {
    const raw = await readStored(url.slice('/files/'.length));
    return await sharp(raw).rotate().resize({ width: lebar, withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 82 }).toBuffer();
  } catch {
    return null;
  }
}

export async function laporanXrfPdf({ item, p, hasil, titik: t, tahap = [], tx, serial, url }: LaporanPdfInput): Promise<Buffer> {
  const { kadar: k, karat: kr, catatan } = hasil;
  const code = `XRF-${item.reportCode}`;
  const diuji = t?.measuredAt ?? tx.createdAt;
  const unsur = t ? Object.entries(t.elements).sort((a, b) => (a[0] === 'Au' ? -1 : b[0] === 'Au' ? 1 : b[1] - a[1])) : [];
  const [fotoBarang, fotoTitik, qr] = await Promise.all([
    gambar(p.foto, 400),
    gambar(t?.fotoUrl, 900),
    import('qrcode').then(({ default: QRCode }) => QRCode.toBuffer(url, { margin: 0, width: 360, color: { dark: MALAM, light: '#ffffff' } })),
  ]);

  // Lazy: pdfkit loads on the first report, not at startup.
  const { default: PDFDocument } = await import('pdfkit');
  const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: `Laporan Uji Kadar Emas ${code}`, Author: 'Raja Emas Indonesia', Subject: `Transaksi ${tx.no}` } });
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
  doc.registerFont('h', font(900));
  const PW = doc.page.width;
  const PH = doc.page.height;
  const L = 32;
  const R = PW - 32;
  const W = R - L;
  const kartu = (y: number, h: number, isi = '#ffffff') => doc.roundedRect(L, y, W, h, 12).fillAndStroke(isi, GARIS);
  const judulKartu = (teks: string, y: number, tambahan?: string) => {
    doc.font('x').fontSize(10).fillColor(PRIMER_GELAP).text(teks, L + 14, y + 12, { continued: !!tambahan, lineBreak: false });
    if (tambahan) doc.font('s').fontSize(8).fillColor(TEKS_2).text(`   ${tambahan}`, { lineBreak: false });
  };

  // ---- purple band: logo, title, report number
  let y = 32;
  const pita = doc.linearGradient(L, 0, R, 0).stop(0, MALAM).stop(0.55, PRIMER_GELAP).stop(1, PRIMER);
  doc.roundedRect(L, y, W, 54, 10).fill(pita);
  doc.image(LOGO, L + 16, y + 13, { fit: [190, 28], valign: 'center' });
  doc.font('x').fontSize(15).fillColor('#ffffff').text('Laporan Uji Kadar Emas', L, y + 11, { width: W - 16, align: 'right' });
  const noW = doc.font('b').fontSize(8.5).widthOfString(code);
  doc.font('b').fontSize(8.5).fillColor('#ffffff').text(code, R - 16 - noW, y + 32, { lineBreak: false });
  const pre = 'X-Ray Fluorescence · No. ';
  doc.font('r').fontSize(8.5).fillColor(DI_GELAP).text(pre, R - 16 - noW - doc.widthOfString(pre), y + 32, { lineBreak: false });
  y += 64;

  // ---- branch, and the QR to check the report in the system
  doc.font('b').fontSize(9.5).fillColor(TEKS).text(tx.branch.nama, L, y + 8, { width: W - 230 });
  if (tx.branch.alamat) doc.font('r').fontSize(8).fillColor(TEKS_2).text(tx.branch.alamat, L, doc.y + 1, { width: W - 230 });
  const cw = 212;
  const cx = R - cw;
  doc.roundedRect(cx, y, cw, 52, 10).fillAndStroke(PERMUKAAN, GARIS);
  doc.image(qr, cx + 7, y + 6, { width: 40, height: 40 });
  doc.font('b').fontSize(9).fillColor(PRIMER).text('Cek keaslian', cx + 56, y + 9);
  doc.font('r').fontSize(7.5).fillColor(TEKS_2).text('Pindai kode ini untuk membuka laporan langsung dari sistem Raja Emas.', cx + 56, y + 21, { width: cw - 64, lineGap: 1 });
  y += 62;

  // ---- result: photo, kadar, karat pill, karat scale
  const HH = 132;
  kartu(y, HH, PERMUKAAN);
  const S = 96;
  const fx = L + 14;
  const fy = y + (HH - S) / 2;
  doc.save().roundedRect(fx, fy, S, S, 10).clip();
  if (fotoBarang) doc.image(fotoBarang, fx, fy, { cover: [S, S], align: 'center', valign: 'center' });
  else doc.rect(fx, fy, S, S).fill(WADAH);
  doc.restore();
  const hx = fx + S + 16;
  const hw = R - 14 - hx;
  doc.font('b').fontSize(8.5).fillColor(TEKS_2).text('Kadar emas hasil uji', hx, y + 13);
  const angka = persen(k);
  doc.font('h').fontSize(28).fillColor(PRIMER_GELAP).text(angka, hx, y + 23, { lineBreak: false });
  if (kr != null) {
    const aw = doc.widthOfString(angka);
    const pil = `${kr}K`;
    const pw = doc.font('x').fontSize(13).widthOfString(pil) + 22;
    doc.roundedRect(hx + aw + 10, y + 31, pw, 22, 11).fill(PRIMER);
    doc.font('x').fontSize(13).fillColor('#ffffff').text(pil, hx + aw + 10, y + 34, { width: pw, align: 'center' });
    const [a, b] = karatRange(kr);
    doc.font('r').fontSize(9).fillColor(TEKS_2).text(`Kelas ${kr} karat · SNI 8880:2025 (${persen(a)} – ${persen(b)})`, hx, y + 62, { width: hw });
  }
  if (catatan) {
    const ct = `Catatan penguji: ${catatan}`;
    const ctw = Math.min(hw, doc.font('b').fontSize(8.5).widthOfString(ct) + 20);
    doc.roundedRect(hx, y + 77, ctw, 16, 8).fill(EMAS_LEMBUT);
    doc.font('b').fontSize(8.5).fillColor(EMAS_TEKS).text(ct, hx + 10, y + 80.5, { width: ctw - 14, lineBreak: false, ellipsis: true });
  }
  const n = 19;
  const gap = 2.5;
  const seg = (hw - gap * (n - 1)) / n;
  const sy = y + HH - 28;
  for (let i = 0; i < n; i++) {
    const ks = i + 6;
    const x = hx + i * (seg + gap);
    const ini = kr != null && ks === Math.min(24, kr);
    if (ini) doc.roundedRect(x, sy - 2, seg, 9, 3).fill(PRIMER);
    else doc.roundedRect(x, sy, seg, 5, 2.5).fill(kr != null && ks < kr ? '#C9BFF5' : GARIS);
    if (ks % 2 === 0 || ini) doc.font(ini ? 'h' : 'r').fontSize(7).fillColor(ini ? PRIMER : TEKS_2).text(`${ks}K`, x - 6, sy + 10, { width: seg + 12, align: 'center' });
  }
  y += HH + 10;

  // ---- test data: three columns, label over value
  const parts = item.parts ?? [];
  const data: [string, string][] = [
    ['Tanggal uji', `${tanggal(diuji)}${t ? `, ${jam(t.measuredAt)} WIB` : ''}`],
    ['No. transaksi', tx.no],
    ['Barang', `${item.jenis} · ${item.nama}`],
    ['Kode item', item.reportCode],
    ['Berat kotor · bersih', `${gram(p.berat)} · ${gram(beratBersih(p))}`],
    ['Penguji', tx.staff.nama],
  ];
  const baris = Math.ceil(data.length / 3);
  const subTeks = parts.length ? parts.map((pt, i) => `${subNo(item.no, i)} ${pt.nama}${pt.berat != null ? ` (${gram(pt.berat)})` : ''}`).join(', ') : '';
  const DH = 34 + baris * 30 + (subTeks ? 30 : 0);
  kartu(y, DH);
  judulKartu('Data uji', y);
  const colW = (W - 28) / 3;
  data.forEach(([a, b], i) => {
    const x = L + 14 + (i % 3) * colW;
    const yy = y + 32 + Math.floor(i / 3) * 30;
    doc.font('r').fontSize(7.5).fillColor(TEKS_2).text(a, x, yy, { width: colW - 10 });
    doc.font('b').fontSize(9.5).fillColor(TEKS).text(b, x, yy + 10, { width: colW - 10, height: 14, ellipsis: true });
  });
  if (subTeks) {
    const yy = y + 32 + baris * 30;
    doc.font('r').fontSize(7.5).fillColor(TEKS_2).text('Sub item (termasuk berat barang)', L + 14, yy);
    doc.font('b').fontSize(9.5).fillColor(TEKS).text(subTeks, L + 14, yy + 10, { width: W - 28, height: 14, ellipsis: true });
  }
  y += DH + 10;

  // ---- every shot's reading and the average, one row per stage
  if (tahap.length) {
    const SH = 32 + tahap.length * 36;
    kartu(y, SH);
    judulKartu('Hasil tiap tembakan XRF', y, 'kadar emas (Au) per tembakan dan rata-ratanya');
    tahap.forEach((th, r) => {
      const ry = y + 32 + r * 36;
      const banyak = th.titik.length + 1;
      const lbl = tahap.length > 1 ? 70 : 0;
      if (lbl) doc.font('b').fontSize(7.5).fillColor(TEKS_2).text(th.judul.replace(/^Uji /, '').replace(/ \(.*\)$/, ''), L + 14, ry + 9, { width: lbl - 6 });
      const bw = Math.min(78, (W - 28 - lbl - (banyak - 1) * 6) / banyak);
      th.titik.forEach((x, i) => {
        const bx = L + 14 + lbl + i * (bw + 6);
        doc.roundedRect(bx, ry, bw, 28, 6).fill(WADAH);
        doc.font('r').fontSize(6.5).fillColor(TEKS_2).text(`Tembakan ${i + 1}`, bx, ry + 4, { width: bw, align: 'center' });
        doc.font('b').fontSize(9.5).fillColor(TEKS).text(persen(x.au), bx, ry + 13, { width: bw, align: 'center' });
      });
      const ax = L + 14 + lbl + th.titik.length * (bw + 6);
      doc.roundedRect(ax, ry, bw, 28, 6).fill(WADAH_PRIMER);
      doc.font('s').fontSize(6.5).fillColor(PRIMER_GELAP).text('Rata-rata', ax, ry + 4, { width: bw, align: 'center' });
      doc.font('x').fontSize(9.5).fillColor(PRIMER_GELAP).text(persen(th.rata), ax, ry + 13, { width: bw, align: 'center' });
    });
    y += SH + 10;
  }

  // ---- test point: camera picture with the shot marked, metal composition
  if (t) {
    // shrinks when the cards above took more room, so the page never spills over the foot
    const ph = Math.max(90, Math.min(168, PH - 32 - 40 - 10 - y - 66));
    const TH = 40 + ph + 26;
    kartu(y, TH);
    judulKartu('Titik uji', y, `${jam(t.measuredAt)} WIB`);
    const px = L + 14;
    const py = y + 34;
    const pw = ph * (4 / 3);
    doc.save().roundedRect(px, py, pw, ph, 10).clip();
    if (fotoTitik) {
      doc.image(fotoTitik, px, py, { cover: [pw, ph], align: 'center', valign: 'center' });
      // the shot: the middle of the camera picture (crosshair and spot)
      const cx2 = px + pw / 2;
      const cy2 = py + ph / 2;
      const r = pw * 0.09;
      doc.lineWidth(1.1).strokeColor('#FF3B30');
      doc.moveTo(cx2, py).lineTo(cx2, cy2 - r - 4).moveTo(cx2, cy2 + r + 4).lineTo(cx2, py + ph).stroke();
      doc.moveTo(px, cy2).lineTo(cx2 - r - 4, cy2).moveTo(cx2 + r + 4, cy2).lineTo(px + pw, cy2).stroke();
      doc.circle(cx2, cy2, r + 1.5).lineWidth(1.6).strokeColor('#ffffff').strokeOpacity(0.6).stroke().strokeOpacity(1);
      doc.circle(cx2, cy2, r).lineWidth(1.6).strokeColor('#FF3B30').stroke();
      doc.circle(cx2, cy2, 2.2).fill('#FF3B30');
      doc.roundedRect(px + 8, py + ph - 24, 80, 16, 4).fillOpacity(0.65).fill('#000000').fillOpacity(1);
      doc.font('s').fontSize(7.5).fillColor('#ffffff').text('Titik tembak XRF', px + 8, py + ph - 20, { width: 80, align: 'center' });
    } else {
      doc.rect(px, py, pw, ph).fill(WADAH);
      doc.font('r').fontSize(8.5).fillColor(TEKS_2).text('Gambar titik tembak tidak tersedia untuk uji ini.', px + 16, py + ph / 2 - 10, { width: pw - 32, align: 'center' });
    }
    doc.restore();
    doc.font('r').fontSize(7.5).fillColor(TEKS_2).text('Gambar kamera alat XRF saat menembak. Lingkaran merah menandai area yang diukur.', px, py + ph + 5, { width: pw });
    const qx = px + pw + 16;
    const qw = R - 14 - qx;
    let qy = py;
    doc.save().roundedRect(qx, qy, qw, 6, 3).clip();
    doc.rect(qx, qy, qw, 6).fill(GARIS);
    let bx = qx;
    for (const [el, v] of unsur) {
      const w = (qw * Math.max(0, v)) / 100;
      doc.rect(bx, qy, w, 6).fill(WARNA[el] ?? '#A3A3A3');
      bx += w;
    }
    doc.restore();
    qy += 12;
    doc.roundedRect(qx, qy, qw, 18, 6).fill(WADAH);
    doc.font('b').fontSize(8).fillColor(TEKS_2).text('Komposisi logam', qx + 8, qy + 5, { lineBreak: false });
    doc.text('%', qx, qy + 5, { width: qw - 8, align: 'right' });
    qy += 20;
    for (const [el, v] of unsur) {
      const au = el === 'Au';
      if (au) doc.rect(qx, qy, qw, 18).fill(WADAH_PRIMER);
      doc.circle(qx + 12, qy + 9, 3.5).fill(WARNA[el] ?? '#A3A3A3');
      const nama = ELEMEN[el] ?? el;
      doc.font(au ? 'x' : 'r').fontSize(9).fillColor(au ? PRIMER_GELAP : TEKS).text(nama, qx + 21, qy + 4, { lineBreak: false });
      doc.font('r').fontSize(7.5).fillColor(TEKS_2).text(` ${el}`, qx + 21 + doc.font(au ? 'x' : 'r').fontSize(9).widthOfString(nama), qy + 5, { lineBreak: false });
      doc.font(au ? 'x' : 'r').fontSize(9).fillColor(au ? PRIMER_GELAP : TEKS).text(persen(v), qx, qy + 4, { width: qw - 8, align: 'right' });
      qy += 18;
      doc.moveTo(qx, qy).lineTo(qx + qw, qy).lineWidth(0.5).strokeColor(GARIS).stroke();
    }
    if (t.method) doc.font('r').fontSize(8).fillColor(TEKS_2).text(`Mode alat: ${t.method}`, qx, qy + 6);
    y += TH + 10;
  }

  // ---- foot: instrument, how the report is issued
  const ky = PH - 32 - 40;
  doc.moveTo(L, ky).lineTo(R, ky).lineWidth(0.6).strokeColor(GARIS).stroke();
  doc.font('b').fontSize(7.5).fillColor(TEKS).text('Alat uji ', L, ky + 8, { continued: true })
    .font('r').fillColor(TEKS_2).text(`${ALAT_XRF.alat} · software ${ALAT_XRF.software}${serial ? ` · No. seri ${serial}` : ''}`);
  doc.font('r').fontSize(7.5).fillColor(TEKS_2).text(`Laporan ini diterbitkan oleh sistem Raja Emas Indonesia dan berlaku tanpa tanda tangan basah. ${CATATAN}`, L, ky + 19, { width: W, lineGap: 1 });

  doc.end();
  return done;
}
