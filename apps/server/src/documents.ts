// Signed documents: Surat Pernyataan Kepemilikan, Asal-Usul, dan Keabsahan Barang (signed when the customer agrees to the estimate)
// and Surat Persetujuan Transaksi Jual Beli Emas (signed with the BAST, before payment). Both are signed
// by the customer on the counter tablet.
//
// What makes them hold up later:
//  - `content` is a frozen copy of exactly what the customer saw and signed (texts from @rajaemas/shared),
//    so the document never changes even if the transaction is edited afterwards;
//  - `content_hash` = SHA-256 over the canonical content + the signature image; the document page
//    recomputes it and shows whether the document is still the one that was signed;
//  - signing time, IP and device are stored with it (not shown publicly).
import crypto from 'node:crypto';
import {
  DOC_TITLE,
  labelJenisTx,
  beratBersih,
  finalPhase,
  hargaItem,
  kadar,
  kadarAcuan,
  subNo,
  labelAcuan,
  karatAcuan,
  nilaiPhase,
  METODE_BAYAR_LABEL,
  suratKepemilikan,
  butirTeks,
  pernyataanPembelian, pernyataanPemesanan,
  pernyataanPersetujuan,
  pernyataanPihak2,
  umur,
  type MetodeBayar,
  terbilang,
  totalTx,
  type DocKind,
  type DocRef,
  type MeteraiStatus,
  type Ownership,
  type Transaction,
  identitas,
  nilaiEmasTx,
  meteraiMilikPribadi,
  potonganMeterai,
  potonganTransfer,
  potonganTx,
} from '@rajaemas/shared';
import { one } from './db.ts';
import { env } from './env.ts';
import { saveFile, readStored, fileUrl } from './storage.ts';
import { sign, verify } from './auth.ts';

export const docSlug = (id: string) => id + '.' + sign('dok:' + id);
export function parseDocSlug(slug: string): string | null {
  const i = slug.lastIndexOf('.');
  if (i < 0) return null;
  const id = slug.slice(0, i);
  return verify('dok:' + id, slug.slice(i + 1)) ? id : null;
}
export const docUrl = (id: string) => `/dokumen/${docSlug(id)}`;

/** E-meterai state of a letter as customers may see it (the reason of a failure is staff-only). null = not stamped,
 * also while e-meterai is switched off and the letter was not sent yet. */
export const meteraiRef = (id: string, status: MeteraiStatus | null, selesai: Date | null): DocRef['meterai'] =>
  status && (env.ezMeteraiAktif || status === 'proses' || status === 'selesai') ? { status, at: selesai?.toISOString() ?? null, pdfUrl: status === 'selesai' ? `/api/public/dokumen/${docSlug(id)}/pdf` : null } : null;

/** JSON with sorted keys — jsonb does not keep key order, so the hash must not depend on it. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object')
    return (
      '{' +
      Object.keys(v as object)
        .filter((k) => (v as any)[k] !== undefined)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical((v as any)[k]))
        .join(',') +
      '}'
    );
  return JSON.stringify(v ?? null);
}
const sha = (b: string | Buffer) => crypto.createHash('sha256').update(b).digest('hex');
export const hashDoc = (content: unknown, sig: Buffer) => sha(canonical(content) + '\n' + sha(sig));

const DOC_PREFIX: Record<DocKind, string> = { kepemilikan: 'SKK', persetujuan: 'SPT', pembelian: 'SPB' };
const docNo = (kind: DocKind, txNo: string) => `${DOC_PREFIX[kind]}/${txNo.replace(/^RE\//, '')}`;

/** Ownership form from the tablet → validated Ownership. Throws a message for the customer. */
export function cleanOwnership(o: any): Ownership {
  const status = (['Milik sendiri', 'Bukan milik pribadi', 'Milik keluarga'] as const).find((x) => x === o?.status) ?? null;
  if (!status) throw new Error('Pilih status kepemilikan emas');
  const asal = String(o?.asal ?? '').trim().slice(0, 80);
  if (!asal) throw new Error('Pilih asal perolehan emas');
  if (status === 'Milik sendiri') return { status, asal };
  const pemilik = String(o?.pemilik ?? '').trim().toUpperCase().slice(0, 80);
  const hubungan = String(o?.hubungan ?? '').trim().slice(0, 40);
  if (pemilik.length < 3) throw new Error('Isi nama pemilik emas');
  if (!hubungan) throw new Error('Pilih hubungan Anda dengan pemilik');
  return { status, pemilik, hubungan, asal };
}

function parties(tx: Transaction) {
  return {
    gerai: { nama: tx.branch.nama, alamat: tx.branch.alamat },
    petugas: tx.staff.nama,
    pihak: {
      nama: tx.customer.nama,
      nik: tx.customer.nik,
      // identity document (KTP → NIK; SIM / passport → their number, no NIK)
      id_dokumen: identitas(tx.customer).dokumen,
      id_label: identitas(tx.customer).label,
      id_nomor: identitas(tx.customer).nomor,
      kewarganegaraan: tx.customer.idJenis === 'paspor' ? (tx.customer.kewarganegaraan ?? null) : null,
      tgl_lahir: tx.customer.tglLahir ?? null,
      umur: umur(tx.customer.tglLahir),
      agama: tx.customer.agama || null,
      alamat: tx.customer.alamat || null,
      hp: tx.customer.hp || null,
    },
  };
}

export function kepemilikanContent(tx: Transaction, own: Ownership) {
  const surat = suratKepemilikan(own, { cabang: tx.branch.nama, txNo: tx.no });
  return {
    kind: 'kepemilikan',
    title: DOC_TITLE.kepemilikan,
    no: docNo('kepemilikan', tx.no),
    tx_no: tx.no,
    ...parties(tx),
    kepemilikan: own,
    // tablet answer: does the customer hold the purchase letter; and the owner's power of attorney when not their own
    surat_pembelian: tx.survey?.suratPembelian ?? null,
    surat_kuasa: tx.berkasWajib?.surat_kuasa ? 'Terlampir (diunggah petugas)' : null,
    // Items as weighed and tested in the first check (before the customer agreed to sell).
    items: tx.items.map((it) => ({
      no: it.no,
      jenis: it.jenis,
      nama: it.nama,
      kondisi: it.kondisi,
      sub_item: (it.parts ?? []).map((pt, i) => ({ no: subNo(it.no, i), nama: pt.nama, berat: pt.berat })),
      berat_kotor: it.awal.berat,
      non_emas: it.awal.nonEmas ?? 0,
      berat_bersih: beratBersih(it.awal),
      kadar: kadarAcuan(it.awal),
      kadar_dari: labelAcuan(it.awal),
    })),
    // Legal's wording (Surat Pernyataan Kepemilikan, Asal-Usul, dan Keabsahan Barang). `pernyataan` = the same
    // points as plain lines, for readers that only know the older letters.
    ...surat,
    pernyataan: surat.butir.map(butirTeks),
  };
}

export function persetujuanContent(
  tx: Transaction,
  bank: { bank: string; norek: string; atasNama: string } | null,
  kepemilikanNo: string | null,
  /** dana dibagi: rekening kedua dan [jumlah ke rekening 1, jumlah ke rekening 2] */
  bagi: {
    bank2: { bank: string; norek: string; atasNama: string };
    jumlah: [number, number];
    /** rekening 2 atas nama orang lain: pemilik KTP kedua dan hubungannya dengan penjual */
    pihak2?: { nama: string; nik: string; hubungan: string } | null;
  } | null = null,
) {
  // the payout account (not yet saved on tx when the seller signs) decides the bank admin fee
  const txB = { ...tx, bank: bank ? { ...tx.bank, ...bank } as Transaction['bank'] : null };
  const total = totalTx(txB, 'final');
  return {
    kind: 'persetujuan',
    title: DOC_TITLE.persetujuan,
    no: docNo('persetujuan', tx.no),
    tx_no: tx.no,
    jenis_transaksi: labelJenisTx(tx.jenis, tx.buybackLm),
    ...parties(tx),
    harga_murni: tx.hargaMurni,
    daftar_harga: tx.hargaTabel
      ? { sumber: tx.hargaTabel.sumber, wilayah: tx.hargaTabel.wilayahKarat.nama, wilayah_lm: tx.hargaTabel.wilayahBeli.nama, diperbarui: tx.hargaTabel.diperbarui }
      : null,
    items: tx.items.map((it) => {
      const p = finalPhase(it);
      const k = kadarAcuan(p);
      return {
        no: it.no,
        jenis: it.jenis,
        nama: it.nama,
        kondisi: it.kondisi,
        sub_item: (it.parts ?? []).map((pt, i) => ({ no: subNo(it.no, i), nama: pt.nama, berat: pt.berat })),
        berat_kotor: p.berat,
        non_emas: p.nonEmas ?? 0,
        berat_bersih: beratBersih(p),
        kadar: k,
        kadar_dari: labelAcuan(p),
        karat: karatAcuan(p),
        kelas_harga: hargaItem(tx, it, p).kelas,
        harga_per_gram: hargaItem(tx, it, p).perGram,
        nilai: nilaiPhase(tx, it, p),
      };
    }),
    // jual: e-meterai fee and bank admin fee taken off the gold value (absent on older transactions)
    ...(potonganTx(txB) ? { nilai_emas: nilaiEmasTx(tx, 'final') } : {}),
    ...(potonganMeterai(tx) ? { biaya_meterai: potonganMeterai(tx) } : {}),
    ...(meteraiMilikPribadi(tx) ? { meterai_sendiri: true } : {}),
    ...(potonganTransfer(txB) ? { biaya_transfer: potonganTransfer(txB) } : {}),
    total,
    terbilang: terbilang(total) + ' rupiah',
    rekening: bank ? { bank: bank.bank, norek: bank.norek, atas_nama: bank.atasNama, ...(bagi ? { jumlah: bagi.jumlah[0] } : {}) } : null,
    ...(bagi
      ? {
          rekening_2: {
            bank: bagi.bank2.bank,
            norek: bagi.bank2.norek,
            atas_nama: bagi.bank2.atasNama,
            jumlah: bagi.jumlah[1],
            ...(bagi.pihak2
              ? { pemilik: { nama: bagi.pihak2.nama, nik: bagi.pihak2.nik, hubungan: bagi.pihak2.hubungan }, pernyataan: pernyataanPihak2(bagi.pihak2) }
              : {}),
          },
        }
      : {}),
    metode_bayar: bank ? METODE_BAYAR_LABEL.transfer : METODE_BAYAR_LABEL.tunai,
    kepemilikan_no: kepemilikanNo,
    pernyataan: pernyataanPersetujuan(kepemilikanNo, bank ? 'transfer' : 'tunai', !!bagi?.pihak2),
  };
}

/** Beli: the customer agrees to buy these bars (brand, gramasi, serial numbers, prices) and how they pay. */
export function pembelianContent(tx: Transaction, metode: MetodeBayar) {
  const total = totalTx(tx, 'final');
  const po = !!tx.po;
  return {
    kind: 'pembelian',
    // PO: an order letter — no serial numbers yet (entered at pickup), the estimated arrival, no cancellation once paid
    title: po ? 'Surat Pemesanan Logam Mulia (PO)' : DOC_TITLE.pembelian,
    ...(po ? { po: { estimasi: tx.po!.estimasi } } : {}),
    no: docNo('pembelian', tx.no),
    tx_no: tx.no,
    jenis_transaksi: labelJenisTx(tx.jenis, tx.buybackLm),
    ...parties(tx),
    daftar_harga: tx.hargaJual ? { sumber: tx.hargaJual.sumber, diambil: tx.hargaJual.diambil } : null,
    keping: tx.beli.map((b) => ({ no: b.no, sku: b.sku, jenis: b.jenis, nama: b.nama, berat: b.berat, serial: b.serial, harga: b.harga })),
    items: [],
    total,
    terbilang: terbilang(total) + ' rupiah',
    metode_bayar: METODE_BAYAR_LABEL[metode],
    pernyataan: po ? pernyataanPemesanan(metode, tx.po!.estimasi) : pernyataanPembelian(metode),
  };
}

/**
 * Saves the signature + the frozen document. One document of each kind per transaction:
 * a second signature of the same kind is refused. Returns the stored signature path.
 */
export async function createDocument(
  txId: string,
  content: { kind: string; no: string },
  signaturePng: Buffer,
  meta: { ip?: string; agent?: string },
): Promise<{ id: string; no: string; signaturePath: string }> {
  const signaturePath = await saveFile('ttd', signaturePng, 'png');
  const row = await one<{ id: string }>(
    `INSERT INTO documents (tx_id, kind, no, content, signature_path, content_hash, signer_ip, signer_agent)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (tx_id, kind) DO NOTHING RETURNING id`,
    [txId, content.kind, content.no, JSON.stringify(content), signaturePath, hashDoc(content, signaturePng), meta.ip ?? null, meta.agent?.slice(0, 300) ?? null],
  );
  if (!row) throw new Error('Dokumen ini sudah ditandatangani');
  return { id: row.id, no: content.no, signaturePath };
}

/** Public view of a document + whether its content and signature still match the hash made at signing. */
export async function loadDocument(id: string) {
  const d = await one(
    `SELECT d.*, m.status AS m_status, m.selesai_at AS m_selesai, m.saksi_di_pdf AS m_saksi, t.invalid_at, t.invalid_alasan, t.status AS t_status,
            t.cs_ttd_path, t.cs_ttd_nama, t.cs_ttd_at
       FROM documents d LEFT JOIN meterai m ON m.doc_id = d.id JOIN transactions t ON t.id = d.tx_id WHERE d.id = $1`,
    [id],
  );
  if (!d) return null;
  let verified = false;
  try {
    const sig = await readStored(d.signature_path);
    verified = hashDoc(d.content, sig) === d.content_hash;
  } catch (err) {
    // Storage that cannot be reached says nothing about the letter: never show it as "not verified".
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    verified = false;
  }
  return {
    id: d.id,
    kind: d.kind as DocKind,
    no: d.no,
    content: d.content,
    signatureUrl: fileUrl(d.signature_path),
    signedAt: d.signed_at.toISOString(),
    contentHash: d.content_hash,
    verified,
    meterai: meteraiRef(id, d.m_status, d.m_selesai),
    /**
     * Witness of the ownership letter = the CS signature on the nota (signed later, kept outside the letter's hash).
     * diPdf: the stamped PDF already carries it; older stamped letters were made before the CS signed.
     */
    saksi:
      d.kind === 'kepemilikan' && d.cs_ttd_path
        ? { url: fileUrl(d.cs_ttd_path)!, nama: d.cs_ttd_nama ?? null, at: d.cs_ttd_at?.toISOString() ?? null, diPdf: d.m_status === 'selesai' && !!d.m_saksi }
        : null,
    /** The transaction was voided after payment, or cancelled: the letter no longer counts. */
    tidakBerlaku: d.invalid_at
      ? { at: d.invalid_at.toISOString(), alasan: d.invalid_alasan ?? '' }
      : d.t_status === 'batal'
        ? { at: null, alasan: 'Transaksi dibatalkan' }
        : null,
  };
}
