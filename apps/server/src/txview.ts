import type { BeliItem, Item, PhaseData, TimelineEntry, Transaction, XrfPoint } from '@rajaemas/shared';
import { METODE_BAYAR_LABEL, gram, rekeningBeli, hasNota, karat, maskNik, persen, rupiah, stepLabel, tanggalPanjang } from '@rajaemas/shared';
import { q } from './db.ts';
import { env } from './env.ts';
import { fileUrl } from './storage.ts';
import { notaSlug, reportSlug } from './auth.ts';
import { docUrl, meteraiRef } from './documents.ts';
import { cocokCabang } from './places.ts';

function phase(row: any, prefix: 'awal' | 'val', xrf: XrfPoint[]): PhaseData {
  return {
    berat: row[`${prefix}_berat`],
    beratSumber: row[`${prefix}_berat_src`],
    beratFoto: fileUrl(row[`${prefix}_berat_foto`]),
    nonEmas: row[`${prefix}_non_emas`] ?? 0,
    foto: fileUrl(row[`${prefix}_foto`]),
    xrf,
    // water-scale readings: an array (older rows may hold a single object)
    airs: ((v) => (Array.isArray(v) ? v : v ? [{ id: 'lama', ...v }] : []))(row[`${prefix}_air`]).map((a: any) => (a.foto ? { ...a, foto: fileUrl(a.foto) } : a)),
    // logam mulia checked by its code: the photo's storage path becomes its URL
    acuan: ((a) => (a?.sumber === 'lm' ? { ...a, foto: fileUrl(a.foto) } : (a ?? null)))(row[`${prefix}_acuan`]),
    airLewat: row[`${prefix}_air_lewat`] ?? null,
    // damaged logam mulia: the photo after opening it becomes its URL
    ...(prefix === 'awal' ? { bongkar: ((b) => (b?.foto ? { ...b, foto: fileUrl(b.foto) } : (b ?? null)))(row.awal_bongkar) } : {}),
  };
}

/** Public nota link: only statuses that have a nota. */
/** NIK tersamar untuk layar: 4 digit awal dan akhir. */
export const samarNik = (nik: string) => (nik.length > 8 ? `${nik.slice(0, 4)}${'•'.repeat(nik.length - 8)}${nik.slice(-4)}` : nik);
/** Pemilik rekening 2 (split, atas nama orang lain) untuk tampilan: tanpa NIK lengkap dan tanpa path foto KTP. */
export const pihak2View = (p: { nama: string; nik: string; hubungan: string } | null | undefined) =>
  p ? { nama: p.nama, nikSamar: samarNik(p.nik), hubungan: p.hubungan } : null;

export const notaUrlOf = (id: string, status: string) => (hasNota(status as Transaction['status']) ? `/nota/${notaSlug(id)}` : null);

/** Cek Emas result link: only after the check is finished. */
export const hasilUrlOf = (id: string, status: string) => (status === 'dicek' ? `/hasil/${notaSlug(id)}` : null);

/** Every document of a transaction in one page (nota / hasil cek, XRF reports, letters), one link: same slug as the nota. */
export const berkasUrlOf = (id: string, status: string) => (notaUrlOf(id, status) || hasilUrlOf(id, status) ? `/berkas/${notaSlug(id)}` : null);

export async function loadTx(id: string): Promise<Transaction | null> {
  return (await loadTxMany([id]))[0] ?? null;
}

/** Same as loadTx for many transactions in 4 queries (API CRM pages). Order follows `ids`. */
export async function loadTxMany(ids: string[]): Promise<Transaction[]> {
  if (!ids.length) return [];
  return loadWhere('ANY($1::uuid[])', ids, ids);
}

/**
 * The transaction a counter is serving (null if none), in one database round trip: the counter lookup
 * runs inside each query instead of before them. Used on every realtime update (publishTx).
 */
export async function loadActiveTx(counterId: string): Promise<Transaction | null> {
  const r = await loadWhere('(SELECT active_tx_id FROM counters WHERE id = $1)', counterId, null);
  return r[0] ?? null;
}

/** `ids` = result order; null = whatever the condition matched. */
async function loadWhere(cond: string, param: unknown, ids: string[] | null): Promise<Transaction[]> {
  // Remote database (Layerbase): run the independent queries in parallel.
  const [txRows, itemRows, xrfRows, logs, docRows, beliRows, berkasRows] = await Promise.all([
    q(
      `SELECT t.*, b.nama AS b_nama, b.alamat AS b_alamat, b.google_review_url AS b_review_url, b.google_place_nama AS b_place_nama, b.google_place_alamat AS b_place_alamat, b.maps_url AS b_maps_url, c.nama AS c_nama, s.nama AS s_nama, s.foto_path AS s_foto,
              (SELECT count(*)::int FROM tablet_foto f WHERE f.tx_id = t.id) AS n_foto_tablet,
              (SELECT g.rekening FROM finance_grup_cabang gc JOIN finance_grup g ON g.id = gc.grup_id WHERE gc.branch_id = t.branch_id LIMIT 1) AS g_rekening
         FROM transactions t
         JOIN branches b ON b.id = t.branch_id
         JOIN counters c ON c.id = t.counter_id
         JOIN staff s ON s.id = t.staff_id
        WHERE t.id = ${cond}`,
      [param],
    ),
    q(`SELECT * FROM items WHERE tx_id = ${cond} ORDER BY no`, [param]),
    q(
      `SELECT x.*, i.tx_id,
              (SELECT r.photo_path FROM xrf_device_readings r WHERE r.measurement_id = x.id AND r.photo_path IS NOT NULL LIMIT 1) AS photo_path
         FROM xrf_measurements x JOIN items i ON i.id = x.item_id
        WHERE i.tx_id = ${cond} AND NOT x.excluded ORDER BY x.measured_at, x.created_at`,
      [param],
    ),
    q(`SELECT tx_id, action, data, at FROM audit_log WHERE tx_id = ${cond} ORDER BY at, id`, [param]),
    q(
      `SELECT d.id, d.tx_id, d.kind, d.no, d.signed_at, m.status AS m_status, m.selesai_at AS m_selesai, m.error AS m_error
         FROM documents d LEFT JOIN meterai m ON m.doc_id = d.id WHERE d.tx_id = ${cond} ORDER BY d.signed_at`,
      [param],
    ),
    q(`SELECT * FROM beli_items WHERE tx_id = ${cond} ORDER BY no`, [param]),
    q(`SELECT tx_id, jenis, oleh, created_at FROM berkas_wajib WHERE tx_id = ${cond} AND diganti_at IS NULL`, [param]),
  ]);
  const byId = new Map(txRows.map((t) => [t.id, t]));
  return (ids ?? txRows.map((t) => t.id)).filter((id) => byId.has(id)).map((id) =>
    buildTx(
      byId.get(id),
      itemRows.filter((r) => r.tx_id === id),
      xrfRows.filter((x) => x.tx_id === id),
      logs.filter((l) => l.tx_id === id),
      docRows.filter((d) => d.tx_id === id),
      beliRows.filter((b) => b.tx_id === id),
      berkasRows.filter((b) => b.tx_id === id),
    ),
  );
}

/** A Postgres date (node-postgres gives a local-midnight Date) as YYYY-MM-DD. */
export const tglIso = (d: Date | string) =>
  typeof d === 'string' ? d.slice(0, 10) : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function buildTx(t: any, itemRows: any[], xrfRows: any[], logs: any[], docRows: any[], beliRows: any[], berkasRows: any[]): Transaction {
  const beli: BeliItem[] = beliRows.map((b) => ({
    id: b.id,
    no: b.no,
    sku: b.sku,
    jenis: b.jenis,
    nama: b.nama,
    berat: Number(b.berat),
    harga: Number(b.harga),
    serial: b.serial,
    tanpaSerial: b.tanpa_serial,
  }));
  const items: Item[] = itemRows.map((r) => {
    // Numbered per stage: jewellery XRF 2 (after taking the piece apart) starts again at 1, not after XRF 1's points.
    const pts = (ph: 'awal' | 'validasi') => {
      const no = { satu: 0, dua: 0 };
      return xrfRows
        .filter((x) => x.item_id === r.id && x.phase === ph)
        .map((x) => ({
          id: x.id,
          pointNo: x.setelah_bongkar ? ++no.dua : ++no.satu,
          au: x.au,
          elements: x.elements,
          method: x.method,
          measuredAt: x.measured_at.toISOString(),
          pdfUrl: fileUrl(x.pdf_path),
          fotoUrl: fileUrl(x.photo_path),
          ...(x.setelah_bongkar ? { setelahBongkar: true } : {}),
        }));
    };
    return {
      id: r.id,
      no: r.no,
      jenis: r.jenis,
      produkLm: r.produk_lm ?? null,
      lmMerek: r.lm_merek ?? null,
      lmKondisi: r.lm_kondisi ?? null,
      lmSerial: r.lm_serial ?? null,
      parts: Array.isArray(r.parts) ? r.parts : [],
      nama: r.nama,
      kondisi: r.kondisi,
      reportCode: r.report_code,
      // a logam mulia checked by its code has no XRF test: no XRF report
      reportUrl: r.awal_acuan?.sumber === 'lm' && !pts('awal').length && !pts('validasi').length ? null : `/laporan/${reportSlug(r.id)}`,
      kodeBarang: r.kode_barang ?? null,
      awal: phase(r, 'awal', pts('awal')),
      validasi: phase(r, 'val', pts('validasi')),
    };
  });

  const timeline = buildTimeline(logs, items, t.jenis);

  return {
    id: t.id,
    no: t.no,
    step: t.step,
    status: t.status,
    branch: { id: t.branch_id, nama: t.b_nama, alamat: t.b_alamat, // a review link of a Google place from another area is never shown to the customer (the branch's Maps link is)
      googleReviewUrl: t.b_place_nama && !cocokCabang(t.b_nama, { nama: t.b_place_nama, alamat: t.b_place_alamat }) ? null : t.b_review_url, mapsUrl: t.b_maps_url },
    counter: { id: t.counter_id, nama: t.c_nama },
    staff: { id: t.staff_id, nama: t.s_nama, foto: fileUrl(t.s_foto) },
    customer: t.customer,
    survey: t.survey,
    // the request without the stored price lists (only their K24* goes to the screens)
    konfirmasiHarga: t.konfirmasi_harga
      ? {
          ...t.konfirmasi_harga,
          lama: { hargaMurni: Number(t.konfirmasi_harga.lama?.hargaMurni) },
          baru: { hargaMurni: Number(t.konfirmasi_harga.baru?.hargaMurni) },
        }
      : null,
    hargaMurni: t.harga_murni,
    biayaMeterai: Number(t.biaya_meterai ?? 0),
    biayaTransfer: Number(t.biaya_transfer ?? 0),
    // e-meterai switched off: paper, except a letter already sent to ezMeterai
    meteraiKertas: !!t.meterai_kertas || (!env.ezMeteraiAktif && !docRows.some((d) => d.m_status === 'proses' || d.m_status === 'selesai')),
    meteraiSendiri: !!t.meterai_sendiri,
    milikPribadi: t.milik_pribadi ?? null,
    berkasWajib: Object.fromEntries(berkasRows.map((b) => [b.jenis, { at: b.created_at.toISOString(), oleh: b.oleh ?? null }])),
    lmKonfirmasi: Object.fromEntries(itemRows.filter((r) => r.lm_konfirmasi).map((r) => [r.id, r.lm_konfirmasi])),
    emeteraiMati: !env.ezMeteraiAktif,
    hargaTabel: t.harga_tabel ?? null,
    approvedAt: t.approved_at?.toISOString() ?? null,
    bank: t.bank,
    bank2: t.bank2 ?? null,
    split: t.split_jumlah1 != null ? { jumlah1: Number(t.split_jumlah1), pihak2: pihak2View(t.split_pihak2) } : null,
    signatureUrl: fileUrl(t.signature_path),
    notaUrl: notaUrlOf(t.id, t.status),
    hasilUrl: hasilUrlOf(t.id, t.status),
    fotoTablet: t.n_foto_tablet ?? 0,
    hasKtp: !!t.ktp_path,
    idv: t.idv,
    rating: t.rating,
    ratingComment: t.rating_comment,
    survei: t.survei ?? null,
    paidProofUrl: fileUrl(t.paid_proof_path),
    paidProof2Url: fileUrl(t.paid_proof2_path),
    buktiBagian: (t.bukti_bagian ?? []).map(({ path, ...b }: any) => ({ ...b, jumlah: Number(b.jumlah), url: fileUrl(path) })),
    buktiRekening: (t.bukti_rekening ?? []).map(({ path, ...r }: any) => ({ ...r, jumlah: Number(r.jumlah), url: fileUrl(path) })),
    receiptSignatureUrl: fileUrl(t.receipt_signature_path),
    receivedAt: t.received_at?.toISOString() ?? null,
    waSentAt: t.wa_sent_at?.toISOString() ?? null,
    jenis: t.jenis ?? 'jual',
    buybackLm: t.buyback_lm ?? null,
    demo: !!t.demo,
    googleReview: {
      status: t.google_review ?? 'belum',
      requestedAt: t.google_review_requested_at?.toISOString() ?? null,
      reviewedAt: t.google_reviewed_at?.toISOString() ?? null,
      buktiUrl: fileUrl(t.google_review_bukti_path),
    },
    documents: docRows.map((d) => {
      const m = meteraiRef(d.id, d.m_status, d.m_selesai);
      return { kind: d.kind, no: d.no, url: docUrl(d.id), signedAt: d.signed_at.toISOString(), meterai: m && { ...m, error: d.m_error } };
    }),
    items,
    tahapTablet: t.tahap_tablet ?? null,
    beli,
    hargaJual: t.harga_jual ?? null,
    pembayaran: t.pembayaran ?? null,
    rekeningBeli: t.jenis === 'beli' ? rekeningBeli(beli, t.g_rekening ?? null) : [],
    masuk:
      t.jenis === 'beli'
        ? {
            diajukanAt: t.masuk_diajukan_at?.toISOString() ?? null,
            diajukanOleh: t.masuk_diajukan_nama ?? null,
            verifAt: t.masuk_verif_at?.toISOString() ?? null,
            verifOleh: t.masuk_verif_nama ?? null,
            ditolak: t.masuk_ditolak_at ? { at: t.masuk_ditolak_at.toISOString(), oleh: t.masuk_ditolak_nama ?? null, alasan: t.masuk_ditolak_alasan ?? '' } : null,
          }
        : null,
    timeline,
    createdAt: t.created_at.toISOString(),
    completedAt: t.completed_at?.toISOString() ?? null,
    batal:
      t.status === 'batal'
        ? { kode: t.batal_kode ?? null, alasan: t.batal_alasan ?? null, catatan: t.batal_catatan ?? null, oleh: t.batal_oleh ?? null, nama: t.batal_nama ?? null }
        : null,
    paidAt: t.paid_at?.toISOString() ?? null,
    paidBy: t.paid_by_nama ?? null,
    headStore: t.hs_validated_at ? { validatedAt: t.hs_validated_at.toISOString(), by: t.hs_validated_nama ?? null, catatan: t.hs_catatan ?? null, ttdUrl: fileUrl(t.hs_ttd_path) } : null,
    invalid: t.invalid_at ? { at: t.invalid_at.toISOString(), alasan: t.invalid_alasan ?? '', oleh: t.invalid_nama ?? null } : null,
    ttdPusat: t.pusat_ttd_path ? { url: fileUrl(t.pusat_ttd_path)!, nama: t.pusat_ttd_nama ?? null, at: t.pusat_ttd_at.toISOString() } : null,
    ttdKtpCek: t.ttd_ktp_cek_at ? { at: t.ttd_ktp_cek_at.toISOString(), nama: t.ttd_ktp_cek_nama ?? null } : null,
    ttdCs: t.cs_ttd_path ? { url: fileUrl(t.cs_ttd_path)!, nama: t.cs_ttd_nama ?? null, at: t.cs_ttd_at.toISOString() } : null,
    po:
      t.jenis === 'beli' && t.po
        ? {
            estimasi: t.po_estimasi ? tglIso(t.po_estimasi) : null,
            dipesanAt: t.po_dipesan_at?.toISOString() ?? null,
            tibaAt: t.po_tiba_at?.toISOString() ?? null,
            tibaOleh: t.po_tiba_nama ?? null,
            ambilAt: t.po_ambil_at?.toISOString() ?? null,
            ambilOleh: t.po_ambil_nama ?? null,
          }
        : null,
    revisi: t.revisi_at
      ? { ke: t.revisi_ke ?? null, dari: t.revisi_dari, alasan: t.revisi_alasan ?? '', oleh: t.revisi_oleh ?? null, at: t.revisi_at.toISOString(), n: t.revisi_n ?? 0, ubah: t.revisi_ubah ?? [] }
      : null,
  };
}

/** What the customer tablet receives: same data, NIK masked, without what is for staff only. */
export function forDisplay(tx: Transaction): Transaction {
  const documents = tx.documents.map((d) => (d.meterai ? { ...d, meterai: { ...d.meterai, error: null } } : d));
  const berkasWajib = Object.fromEntries(Object.entries(tx.berkasWajib ?? {}).map(([k, v]) => [k, { at: v.at, oleh: null }]));
  return { ...tx, batal: null, revisi: null, berkasWajib, lmKonfirmasi: undefined, documents, customer: { ...tx.customer, nik: maskNik(tx.customer.nik), idNomor: tx.customer.idNomor && maskNik(tx.customer.idNomor) } };
}

/**
 * Turns the audit log into plain-language lines the customer sees on the tablet,
 * including corrections (removed XRF points, changed weights) so nothing is hidden.
 */
function buildTimeline(logs: any[], items: Item[], jenis: Transaction['jenis']): TimelineEntry[] {
  const beli = jenis === 'beli';
  const noOf = (itemId?: string) => items.find((i) => i.id === itemId)?.no ?? '?';
  const fase = (p?: string) => (p === 'validasi' ? ' (validasi)' : '');
  const out: TimelineEntry[] = [];
  for (const l of logs) {
    const d = l.data ?? {};
    const at = l.at.toISOString();
    const push = (kind: TimelineEntry['kind'], text: string, foto?: string | null) => out.push({ at, kind, text, foto });
    switch (l.action) {
      case 'tx.create':
        push(
          'info',
          d.jenis === 'beli'
            ? 'Transaksi pembelian logam mulia dimulai · daftar harga jual hari ini dikunci untuk transaksi ini'
            : d.jenis === 'cek' || jenis === 'cek' // a check never shows a price, also when it started as jual
              ? 'Cek Emas dimulai · berat dan kadar emas Anda diperiksa di hadapan Anda'
              : `Transaksi dimulai · harga emas murni hari ini Rp ${Number(d.hargaMurni).toLocaleString('id-ID')}/g`,
        );
        break;
      case 'beli.add':
        push('info', `${d.jumlah} keping ${d.nama} ditambahkan · ${rupiah(Number(d.harga))}/keping`);
        break;
      case 'beli.serial':
        if (d.serial) push('info', `Nomor seri keping ${d.no} dicatat: ${d.serial}`);
        break;
      case 'beli.delete':
        push('koreksi', `Keping ${d.no} (${d.nama}) dihapus dari daftar`);
        break;
      case 'idv.verified':
        push(
          'info',
          d.source === 'pelanggan_terdaftar'
            ? 'Identitas Anda sudah terverifikasi (Dukcapil) pada kunjungan sebelumnya'
            : 'Identitas Anda terverifikasi ke data kependudukan resmi (Dukcapil)',
        );
        break;
      case 'item.add':
        push('info', `Item ${d.no} dicatat`);
        break;
      case 'item.bongkar':
        if (d.status === 'setuju') push('pelanggan', `Anda menyetujui item ${d.no} dibongkar untuk uji tahap 2`);
        else if (d.dikembalikan) push('pelanggan', `Anda tidak bersedia item ${d.no} dibongkar — item ${d.no} dikembalikan kepada Anda, pemeriksaan item lain dilanjutkan`);
        break;
      case 'item.part':
        push('info', d.hapus ? `Sub item ${d.label} dihapus` : `Sub item ${d.label} ${d.nama}${d.berat != null ? ` · ${gram(Number(d.berat))}` : ''} (bagian dari item ${String(d.label).split('.')[0]})`);
        break;
      case 'item.photo':
        push('info', `Foto item ${noOf(d.itemId)} diambil${fase(d.phase)}`, fileUrl(d.foto));
        break;
      case 'item.weight':
        push('timbang', `Berat item ${noOf(d.itemId)} ditetapkan ${gram(d.value)}${fase(d.phase)}`, fileUrl(d.foto));
        break;
      case 'item.update':
        if ('awalNonEmas' in d || 'validasiNonEmas' in d)
          push('koreksi', `Berat non-emas (batu/pengait) item ${noOf(d.itemId)}: ${gram(Number(d.awalNonEmas ?? d.validasiNonEmas))}`);
        break;
      case 'xrf.upload':
        push(
          'xrf',
          // the customer sees how many points were tested, not each reading (only the final result is shown)
          `Uji kadar XRF item ${noOf(d.itemId)}${fase(d.phase)}: ${(d.points as number[]).length} titik diuji`,
        );
        break;
      case 'xrf.exclude':
        push('koreksi', `Satu titik XRF dibatalkan petugas${d.alasan ? ` — alasan: ${d.alasan}` : ''}`);
        break;
      case 'xrfdev.attach':
        push(
          'xrf',
          `Uji kadar XRF item ${noOf(d.itemId)}${fase(d.phase)}: ${(d.readings as unknown[]).length} titik diuji`,
        );
        break;
      case 'xrfdev.detach':
        push('koreksi', 'Satu titik XRF dilepas petugas');
        break;
      case 'tx.step':
        push('info', `Tahap ${stepLabel(d.to, jenis)}`);
        break;
      case 'tx.approve':
        if (beli) {
          push('pelanggan', `Anda menyetujui pembelian (${rupiah(Number(d.total))}, bayar ${METODE_BAYAR_LABEL[d.metode as 'tunai'] ?? d.metode}) dan menandatangani ${d.spb}`);
          break;
        }
        push('pelanggan', d.skk ? `Anda menyetujui estimasi harga dan menandatangani Surat Keterangan Kepemilikan Emas (${d.skk})` : 'Anda menyetujui estimasi harga');
        break;
      case 'doc.meterai':
        push('info', `E-meterai dibubuhkan pada Surat Keterangan Kepemilikan Emas (${d.no})`);
        break;
      case 'tx.jenis':
        if (d.to === 'cek') push('info', 'Diubah menjadi Cek Emas — pemeriksaan saja, tanpa penjualan');
        else if (d.from === 'cek' && jenis === 'jual') push('info', `Dilanjutkan ke penjualan · harga emas murni hari ini ${rupiah(Number(d.hargaMurni))}/g`);
        break;
      case 'tx.dicek':
        push('info', 'Pemeriksaan selesai — emas dikembalikan kepada Anda');
        break;
      case 'tx.decline':
        push('pelanggan', `${beli ? 'Anda memilih tidak jadi membeli' : 'Anda memilih tidak menjual'}${d.alasan ? ` — ${d.alasan}` : ''}`);
        break;
      case 'tx.finalize':
        push(
          'pelanggan',
          `Anda menandatangani ${d.spt ? `Surat Persetujuan Transaksi (${d.spt})` : 'BAST'} dan ${d.metode === 'tunai' ? 'memilih dibayar tunai' : 'mengisi rekening tujuan'}`,
        );
        break;
      case 'tx.paid':
        if (beli) {
          push(
            'info',
            d.metode === 'tunai'
              ? `Pembayaran tunai ${rupiah(Number(d.total))} diterima petugas${d.diterima > d.total ? ` · kembalian ${rupiah(d.diterima - d.total)}` : ''}`
              : d.metode === 'bagi'
                ? `Pembayaran diterima dalam ${d.bagian?.length ?? 0} pembayaran (split): ${(d.bagian ?? []).map((b: any) => `${b.cara} ${rupiah(Number(b.jumlah))}`).join(', ')} — bukti tersimpan`
              : d.metode === 'campuran'
                ? `Pembayaran diterima: tunai ${rupiah(Number(d.tunai))}${d.diterima > d.tunai ? ` (kembalian ${rupiah(d.diterima - d.tunai)})` : ''} dan transfer ${rupiah(Number(d.transfer))} — bukti tersimpan`
                : 'Pembayaran transfer Anda diterima — bukti transfer tersimpan',
            fileUrl(d.bukti),
          );
          if (d.menungguFinance) push('info', 'Pembayaran sedang diverifikasi Head Store dan Finance');
          break;
        }
        push('info', d.metode === 'tunai' ? 'Dana dibayarkan tunai oleh petugas — transaksi selesai' : 'Dana telah ditransfer ke rekening Anda — transaksi selesai', fileUrl(d.bukti));
        break;
      case 'masuk.verif':
        push('info', `Finance memastikan pembayaran ${d.metode === 'tunai' ? 'tunai' : d.metode === 'campuran' ? 'tunai dan transfer' : d.metode === 'bagi' ? 'split' : 'transfer'} sudah masuk${d.po ? '' : ' — logam mulia siap diserahkan'}`);
        break;
      case 'masuk.tolak':
        push('koreksi', `Pembayaran ${d.headStore ? 'dikembalikan Head Store' : 'belum diterima Finance'}${d.alasan ? ` — ${d.alasan}` : ''}; pembayaran dicatat ulang`);
        break;
      case 'hs.validasi':
        push('info', beli ? (d.tanpaFinance ? `Pembayaran tunai divalidasi Head Store${d.po ? '' : ' — logam mulia siap diserahkan'}` : 'Pembayaran divalidasi Head Store — menunggu Finance memastikan uang masuk') : 'Transaksi divalidasi Head Store — dana diteruskan untuk dibayarkan');
        break;
      case 'hs.tolak':
        push('koreksi', `Transaksi tidak disetujui Head Store${d.alasan ? ` — ${d.alasan}` : ''}`);
        break;
      case 'tx.unpaid':
        push('koreksi', `Catatan pembayaran dibatalkan finance${d.alasan ? ` — ${d.alasan}` : ''}; pembayaran diproses ulang`);
        break;
      case 'item.air':
        push(
          'timbang',
          `Timbangan air item ${noOf(d.itemId)}${fase(d.phase)}: ${d.kadar != null ? `${karat(Number(d.kadar))}K` : '–'}${d.sumber === 'manual' ? ' (dicatat petugas)' : ''}`,
        );
        break;
      case 'item.acuan':
        push('info', `Kadar ${jenis === 'cek' ? 'hasil cek' : 'untuk harga'} item ${noOf(d.itemId)}${fase(d.phase)}: ${d.label}${d.kadar != null ? ` (${persen(Number(d.kadar))})` : ''}`);
        break;
      case 'item.air_hapus':
        push('koreksi', `Satu hasil timbangan air item ${noOf(d.itemId)}${fase(d.phase)} dibatalkan petugas`);
        break;
      case 'item.air_lewat':
        push('info', `Timbangan air item ${noOf(d.itemId)}${fase(d.phase)} dilewati petugas${d.alasan ? ` — ${d.alasan}` : ''}; kadar memakai hasil XRF`);
        break;
      case 'item.air_lewat_batal':
        push('koreksi', `Lewati timbangan air item ${noOf(d.itemId)}${fase(d.phase)} dibatalkan petugas — timbangan air dilakukan`);
        break;
      case 'tx.rating':
        push('pelanggan', `Anda memberi penilaian ${'★'.repeat(Number(d.rating) || 0)}`);
        break;
      case 'tx.receipt':
        push('pelanggan', beli ? 'Anda menerima logam mulia dan menandatangani serah terima — transaksi selesai' : 'Anda menandatangani tanda terima dana — transaksi selesai');
        break;
      case 'tx.whatsapp':
        push(
          'info',
          d.kind === 'dana_diproses'
            ? 'Pemberitahuan dana sedang diproses dikirim ke WhatsApp Anda'
            : d.kind === 'minta_ulasan'
              ? 'Permintaan ulasan Google dikirim ke WhatsApp Anda'
              : d.kind === 'hasil_cek'
                ? 'Hasil Cek Emas dikirim ke WhatsApp Anda'
                : d.kind === 'hasil_periksa'
                  ? 'Hasil pemeriksaan kandungan emas dikirim ke WhatsApp Anda'
                : d.kind === 'po_dibuat'
                  ? 'Bukti pemesanan (PO) dikirim ke WhatsApp Anda'
                  : d.kind === 'po_tiba'
                    ? 'Pemberitahuan barang PO sudah tiba dikirim ke WhatsApp Anda'
                    : 'Nota & laporan dikirim ke WhatsApp Anda',
        );
        break;
      case 'tx.cancel':
        push('koreksi', `Transaksi dibatalkan${d.alasan ? ` — ${d.alasan}` : ''}`);
        break;
      case 'tx.po':
        push('info', d.po ? `Pembelian dicatat sebagai PO (pre-order) — barang dipesan${d.estimasi ? `, perkiraan tiba ${tanggalPanjang(d.estimasi)}` : ''}` : 'Pembelian tidak lagi sebagai PO — barang tersedia di store');
        break;
      case 'po.dipesan':
        push('info', `Pesanan (PO) lunas dan tercatat${d.finance ? ' setelah Finance memastikan uang masuk' : ' setelah Head Store memvalidasi pembayaran tunai'} — menunggu barang tiba di store`);
        break;
      case 'po.estimasi':
        push('info', `Perkiraan tiba pesanan diubah menjadi ${tanggalPanjang(d.ke)}`);
        break;
      case 'po.tiba':
        push('info', 'Barang pesanan sudah tiba di store — siap diambil');
        break;
      case 'po.tiba_batal':
        push('koreksi', `Tanda barang tiba dibatalkan Head Store${d.alasan ? ` — ${d.alasan}` : ''}`);
        break;
      case 'po.ambil':
        push('info', `Pengambilan pesanan dimulai di ${d.counter ?? 'counter'} — petugas mencatat nomor seri setiap keping`);
        break;
    }
  }
  return out;
}
