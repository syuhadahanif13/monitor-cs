// Shared types + business rules for server and web.

export const STEPS = [
  { key: 'welcome', label: 'Selamat datang' },
  { key: 'cek', label: 'Cek emas' },
  { key: 'persetujuan', label: 'Persetujuan' },
  { key: 'validasi', label: 'Validasi emas' },
  { key: 'tinjau', label: 'Tinjau' },
  { key: 'headstore', label: 'Validasi Head Store' },
  { key: 'pembayaran', label: 'Pembayaran' },
  { key: 'selesai', label: 'Selesai' },
] as const;

/** Customer buys gold bars from the counter (jenis 'beli', LM Raja Emas or another brand): no weighing/XRF, a serial number per bar. */
export const STEPS_BELI = [
  { key: 'welcome', label: 'Selamat datang' },
  { key: 'produk', label: 'Pilih produk' },
  { key: 'persetujuan', label: 'Persetujuan' },
  { key: 'pembayaran', label: 'Pembayaran' },
  { key: 'tanda_terima', label: 'Serah terima' },
  { key: 'selesai', label: 'Selesai' },
] as const;

/** Cek Emas (jenis 'cek'): the same check as jual, without any price; the result goes to the customer's WhatsApp. */
export const STEPS_CEK = [
  { key: 'welcome', label: 'Selamat datang' },
  { key: 'cek', label: 'Cek emas' },
  { key: 'selesai', label: 'Hasil cek' },
] as const;

export type StepKey = (typeof STEPS)[number]['key'] | (typeof STEPS_BELI)[number]['key'];
export type StepDef = { readonly key: StepKey; readonly label: string };
/** The steps of a transaction: buying LM and Cek Emas have their own, shorter flows. */
export const stepsFor = (jenis: TxJenis | undefined | null): readonly StepDef[] =>
  jenis === 'beli' ? STEPS_BELI : jenis === 'cek' ? STEPS_CEK : STEPS;
export const stepLabel = (key: string, jenis?: TxJenis | null) =>
  stepsFor(jenis).find((s) => s.key === key)?.label ?? STEPS_BELI.find((s) => s.key === key)?.label ?? key;
export type Phase = 'awal' | 'validasi';
/**
 * Jual / tukar: aktif → (BAST ditandatangani) menunggu_validasi → (Head Store memvalidasi) menunggu_pembayaran
 *               → (Finance transfer / CS serahkan tunai) lunas. Pelanggan tidak menandatangani tanda terima.
 * Beli Emas:    aktif → menunggu_pembayaran → (CS mencatat pembayaran, Finance memverifikasi uang masuk) dibayar → (TTD serah terima) lunas.
 * PO beli LM:  sama, tetapi setelah lunas (tunai: validasi Head Store; transfer: + Finance) dibayar di tahap selesai (menunggu barang)
 *               → (Head Store: barang tiba, CS: Ambil PO di counter) tahap tanda_terima → (nomor seri, TTD serah terima) lunas.
 * Cek Emas:     aktif → (CS menyelesaikan pemeriksaan) dicek. Tanpa harga, nota, tanda tangan, atau pembayaran.
 * Atau: batal (juga bila Head Store menolak).
 */
export type TxStatus = 'aktif' | 'batal' | 'dicek' | 'menunggu_validasi' | 'menunggu_pembayaran' | 'dibayar' | 'lunas';
export const STATUS_LABEL: Record<TxStatus, string> = {
  aktif: 'Aktif',
  batal: 'Batal',
  dicek: 'Selesai dicek',
  menunggu_validasi: 'Menunggu validasi Head Store',
  menunggu_pembayaran: 'Menunggu pembayaran',
  dibayar: 'Menunggu serah terima',
  lunas: 'Selesai',
};
/**
 * Ubah status manual (Riwayat, khusus admin pusat): status yang boleh dipilih per jenis, urut sesuai alurnya.
 * Untuk koreksi data (mis. transaksi yang macet di sebuah tahap); selalu dengan alasan dan tercatat di audit log.
 */
export const STATUS_MANUAL: Record<TxJenis, readonly TxStatus[]> = {
  jual: ['aktif', 'menunggu_validasi', 'menunggu_pembayaran', 'lunas', 'batal'],
  tukar: ['aktif', 'menunggu_validasi', 'menunggu_pembayaran', 'lunas', 'batal'],
  beli: ['aktif', 'menunggu_pembayaran', 'dibayar', 'lunas', 'batal'],
  cek: ['aktif', 'dicek', 'batal'],
};
/** Transactions that already have a nota (BAST signed). */
export const hasNota = (s: TxStatus) => s === 'menunggu_validasi' || s === 'menunggu_pembayaran' || s === 'dibayar' || s === 'lunas';

/** Minimum XRF points per phase (XRF 1 for jewellery); CS may shoot more, the test ends when CS presses Selesai. */
/** XRF shots per item: the first check is tested 5 times and averaged (the customer sees all 5 and the average). */
export const XRF_POINTS: Record<Phase, number> = { awal: 5, validasi: 2 };

export const SUMBER_OPTIONS = ['Sudah pernah', 'Kebetulan lewat', 'Dari keluarga/teman', 'BPRS', 'Instagram', 'TikTok', 'Google Maps', 'Lainnya'];
/** Whose gold it is. 'Milik keluarga' is from before the Surat Kuasa rule: old records, and a tablet still on the old page. */
export type StatusKepemilikan = 'Milik sendiri' | 'Bukan milik pribadi' | 'Milik keluarga';
export const KEPEMILIKAN_OPTIONS = ['Milik sendiri', 'Bukan milik pribadi'] as const satisfies readonly StatusKepemilikan[];
/** As shown to people; the stored value of own gold stays 'Milik sendiri' (also sent to the CRM). */
export const labelKepemilikan = (v: string | null | undefined) => (v === 'Milik sendiri' ? 'Milik pribadi' : (v ?? '–'));
/** Finance answers a price-change request within this many minutes; after that the transaction follows the latest price. */
export const KONFIRMASI_HARGA_MENIT = 30;
/**
 * The branch price changed while a jual was running (before the customer signed the BAST): CS asks Finance whether the
 * transaction keeps the price it started with (awal) or follows the latest one (baru). Without an answer within
 * KONFIRMASI_HARGA_MENIT the latest price applies (otomatis).
 */
export interface KonfirmasiHarga {
  status: 'menunggu' | 'awal' | 'baru';
  dimintaAt: string;
  batasAt: string;
  dimintaOleh: string;
  /** K24* (Rp/g) of the price the transaction had and of the latest one */
  lama: { hargaMurni: number };
  baru: { hargaMurni: number };
  diputusAt?: string | null;
  diputusOleh?: string | null;
  /** decided by the 30-minute limit, not by Finance */
  otomatis?: boolean;
}
/** Does the customer have the purchase letter (surat pembelian) of the gold they sell? Asked on the tablet. */
export const SURAT_PEMBELIAN_OPTIONS = ['Ada', 'Tidak ada'];
export const JENIS_OPTIONS = ['Perhiasan', 'Logam mulia', 'Koin', 'Lainnya'];
/**
 * Jenis transaksi dari sisi pelanggan: jual = pelanggan menjual emas (timbang + XRF), beli = pelanggan
 * membeli emas batangan, LM Raja Emas atau brand lain (nomor seri per keping), cek = hanya memeriksa berat & kadar tanpa harga, tukar = label saja (alur jual).
 */
export type TxJenis = 'jual' | 'cek' | 'beli' | 'tukar';
export const JENIS_TX_LABEL: Record<TxJenis, string> = { jual: 'Jual (buyback)', cek: 'Cek Emas', beli: 'Beli Emas', tukar: 'Tukar tambah' };
/** Types offered for new transactions. 'tukar' (tukar tambah) is no longer offered; the label stays for old records. */
export const JENIS_TX_PILIHAN: readonly TxJenis[] = ['jual', 'cek', 'beli'];
/** Jual is offered as two types: jewellery, or logam mulia only (Buyback LM). Both are jenis 'jual', told apart by buybackLm. */
export const JUAL_PERHIASAN_LABEL = 'Jual Perhiasan';
export const BUYBACK_LM_LABEL = 'Buyback LM';
/** The type buttons CS chooses from. */
export const TX_PILIHAN: readonly { key: string; jenis: TxJenis; buybackLm: boolean | null; label: string }[] = [
  { key: 'jual_perhiasan', jenis: 'jual', buybackLm: false, label: JUAL_PERHIASAN_LABEL },
  { key: 'jual_lm', jenis: 'jual', buybackLm: true, label: BUYBACK_LM_LABEL },
  { key: 'cek', jenis: 'cek', buybackLm: null, label: JENIS_TX_LABEL.cek },
  { key: 'beli', jenis: 'beli', buybackLm: null, label: JENIS_TX_LABEL.beli },
];
/** Label of a transaction's type; a jual from before the split (buybackLm null) keeps "Jual (buyback)". */
export const labelJenisTx = (jenis: TxJenis, buybackLm: boolean | null | undefined): string =>
  jenis === 'jual' && buybackLm != null ? (buybackLm ? BUYBACK_LM_LABEL : JUAL_PERHIASAN_LABEL) : (JENIS_TX_LABEL[jenis] ?? jenis);
/** The two kinds of jual as the CRM and queue APIs name them; null = other types, or a jual that does not say. */
export type SubtipeJual = 'jual_perhiasan' | 'buyback_lm';
export const SUBTIPE_JUAL: readonly SubtipeJual[] = ['jual_perhiasan', 'buyback_lm'];
export const subtipeJual = (jenis: string | null | undefined, buybackLm: boolean | null | undefined): SubtipeJual | null =>
  jenis !== 'jual' || buybackLm == null ? null : buybackLm ? 'buyback_lm' : 'jual_perhiasan';

/**
 * Alasan pelanggan tidak jadi bertransaksi. `kode` disimpan di database dan dikirim ke CRM: jangan diganti artinya.
 * petugas = hanya ditawarkan ke petugas, tidak di tablet pelanggan.
 */
export interface AlasanBatal {
  kode: string;
  label: string;
  untuk: readonly TxJenis[];
  petugas?: boolean;
}
export const ALASAN_LAINNYA = 'lainnya';
export const ALASAN_BATAL: readonly AlasanBatal[] = [
  { kode: 'harga_tidak_cocok', label: 'Harga belum cocok', untuk: ['jual', 'beli', 'tukar'] },
  { kode: 'banding_tempat_lain', label: 'Ingin membandingkan dengan tempat lain', untuk: ['jual', 'beli', 'tukar'] },
  { kode: 'hasil_tidak_sesuai', label: 'Berat / kadar tidak sesuai perkiraan', untuk: ['jual', 'tukar'] },
  { kode: 'stok_tidak_ada', label: 'Jenis / gramasi yang dicari tidak ada', untuk: ['beli'] },
  { kode: 'dana_belum_cukup', label: 'Dana belum cukup', untuk: ['beli'] },
  { kode: 'cara_bayar', label: 'Cara pembayaran tidak sesuai', untuk: ['jual', 'beli', 'tukar'] },
  { kode: 'pikir_dulu', label: 'Masih pikir-pikir / diskusi keluarga', untuk: ['jual', 'beli', 'tukar'] },
  { kode: 'berubah_pikiran', label: 'Berubah pikiran', untuk: ['jual', 'beli', 'tukar', 'cek'] },
  { kode: 'proses_lama', label: 'Proses terlalu lama', untuk: ['jual', 'beli', 'tukar', 'cek'] },
  { kode: 'dokumen_kurang', label: 'Identitas / bukti kepemilikan tidak lengkap', untuk: ['jual', 'beli', 'tukar'], petugas: true },
  { kode: 'tanpa_surat_kuasa', label: 'Tidak ada Surat Kuasa', untuk: ['jual'], petugas: true },
  { kode: 'emas_tidak_memenuhi', label: 'Emas tidak memenuhi syarat', untuk: ['jual', 'tukar', 'cek'], petugas: true },
  { kode: 'salah_input', label: 'Salah input / transaksi ganda', untuk: ['jual', 'beli', 'tukar', 'cek'], petugas: true },
  { kode: ALASAN_LAINNYA, label: 'Lainnya', untuk: ['jual', 'beli', 'tukar', 'cek'] },
];
/** Pelanggan menolak perhiasannya dibongkar setelah uji XRF pertama: transaksi tidak jadi (bukan pilihan di daftar). */
export const ALASAN_TOLAK_BONGKAR = { kode: 'tolak_bongkar', label: 'Pelanggan tidak bersedia perhiasan dibongkar' };
/** Ditolak Head Store: bukan pilihan, dicatat otomatis dengan alasan Head Store sebagai catatan. */
export const ALASAN_HEAD_STORE = { kode: 'ditolak_head_store', label: 'Ditolak Head Store' };
/**
 * Jual / tukar of gold that is not the customer's own (tablet answer, or the ownership statement): the owner's power of
 * attorney and KTP (berkasKurang) must be uploaded before the customer signs, as evidence should a problem come up later.
 */
export const perluSuratKuasa = (tx: Pick<Transaction, 'jenis' | 'survey'>, statusMilik?: string | null) =>
  tx.jenis !== 'beli' && tx.jenis !== 'cek' && [tx.survey?.kepemilikan, statusMilik].some((k) => !!k && k !== 'Milik sendiri');
export const alasanBatalFor = (jenis: TxJenis, petugas: boolean) => ALASAN_BATAL.filter((a) => a.untuk.includes(jenis) && (petugas || !a.petugas));
/** Siapa yang membatalkan, dan mengapa. Transaksi lama bisa tanpa kode. */
export interface Pembatalan {
  kode: string | null;
  alasan: string | null;
  catatan: string | null;
  oleh: 'pelanggan' | 'petugas' | 'head_store' | null;
  nama: string | null;
}
/** "Harga belum cocok — minta naik 20 ribu/g"; untuk "Lainnya" cukup catatannya. */
export const teksPembatalan = (b: Pick<Pembatalan, 'kode' | 'alasan' | 'catatan'> | null | undefined) =>
  !b ? null : [b.kode === ALASAN_LAINNYA && b.catatan ? null : b.alasan, b.catatan].filter(Boolean).join(' — ') || null;

/**
 * Beli: how the buyer pays, chosen by CS at Persetujuan. campuran = older split (part cash, the rest by transfer; no
 * longer offered). bagi = Split: two or more payments planned per company account (each a transfer or cash, at most
 * one cash per account), each with its own proof (see cekRencanaSplit).
 */
export type MetodeBayar = 'tunai' | 'transfer' | 'campuran' | 'bagi';
export const METODE_BAYAR_LABEL: Record<MetodeBayar, string> = { tunai: 'Tunai', transfer: 'Transfer bank', campuran: 'Transfer + tunai', bagi: 'Split' };
export const isMetodeBayar = (m: unknown): m is MetodeBayar => m === 'tunai' || m === 'transfer' || m === 'campuran' || m === 'bagi';
/** Split bill: at least 2 payments, at most this many. */
export const SPLIT_BILL_MAKS = 5;
/** Smallest single payment of a split bill (Rp). */
export const SPLIT_BILL_MIN = 10_000;
/** Split is offered for every order (each company account of the order is split on its own). */
export const bolehSplitBill = (beli: { jenis: string }[]) => beli.length > 0;
/** Methods CS can choose at Persetujuan (campuran stays readable for older transactions). */
export const METODE_BELI_CS: MetodeBayar[] = ['transfer', 'tunai', 'bagi'];
/** One payment of a split bill. */
export interface BagianBayar {
  cara: 'tunai' | 'transfer';
  jumlah: number;
  /** company account this payment belongs to (see rekeningBeli); absent on older split bills */
  untuk?: 'lm_rei' | 'lain';
}
/** One payment of a split bill with its proof (transfer proof or cash photo), as screens get it. */
export interface BuktiBagian extends BagianBayar {
  url: string | null;
}
/** Pembayaran beli: cash at the counter and/or transfer. campuran stores the cash part; the transfer is the rest. */
export interface PembayaranBeli {
  metode: MetodeBayar;
  /** Cash physically handed over (for the change), at least the cash part. */
  diterima?: number | null;
  /** campuran: cash part of the total. */
  tunai?: number | null;
  /** campuran: transfer part of the total (total − tunai). bagi: sum of the transfer payments. */
  transfer?: number | null;
  /** bagi: every payment, in the order recorded (tunai/transfer above are their sums). */
  bagian?: BagianBayar[] | null;
}
/**
 * Split plan set by CS: SPLIT_BILL_MIN..; 2..SPLIT_BILL_MAKS payments in all; every payment belongs to an account of
 * the order, the payments of an account add up to its amount, and an account has at most one cash payment.
 * Returns the first problem, or null.
 */
export function cekRencanaSplit(bagian: BagianBayar[], rekening: { untuk: 'lm_rei' | 'lain'; jumlah: number }[]): string | null {
  if (bagian.length < 2) return 'Split minimal 2 pembayaran';
  if (bagian.length > SPLIT_BILL_MAKS) return `Split paling banyak ${SPLIT_BILL_MAKS} pembayaran`;
  for (const [i, b] of bagian.entries()) {
    if (b.cara !== 'tunai' && b.cara !== 'transfer') return `Pembayaran ${i + 1}: pilih tunai atau transfer`;
    if (!Number.isInteger(b.jumlah) || b.jumlah < SPLIT_BILL_MIN) return `Pembayaran ${i + 1}: nominal minimal Rp${SPLIT_BILL_MIN.toLocaleString('id-ID')}`;
    if (!rekening.some((r) => r.untuk === b.untuk)) return `Pembayaran ${i + 1}: rekening tidak dikenal`;
  }
  for (const r of rekening) {
    const milik = bagian.filter((b) => b.untuk === r.untuk);
    if (!milik.length) return 'Setiap rekening perlu minimal satu pembayaran';
    if (milik.filter((b) => b.cara === 'tunai').length > 1) return 'Tunai paling banyak satu per rekening';
    const n = milik.reduce((s, b) => s + b.jumlah, 0);
    if (n !== r.jumlah) return `Jumlah pembayaran rekening ${r.untuk === 'lm_rei' ? 'LM Raja Emas' : 'LM brand lain'} ${n.toLocaleString('id-ID')} harus sama dengan ${r.jumlah.toLocaleString('id-ID')}`;
  }
  return null;
}
/** How much of `total` is cash and how much transfer (split payment, or all of it one way). */
export function rincianBayar(p: PembayaranBeli | null | undefined, total: number): { tunai: number; transfer: number } {
  if (p?.metode === 'tunai') return { tunai: total, transfer: 0 };
  if (p?.metode === 'campuran' && p.tunai != null) return { tunai: p.tunai, transfer: p.transfer ?? total - p.tunai };
  if (p?.metode === 'bagi' && p.bagian?.length) {
    const tunai = p.bagian.filter((b) => b.cara === 'tunai').reduce((s, b) => s + b.jumlah, 0);
    return { tunai, transfer: total - tunai };
  }
  return { tunai: 0, transfer: total };
}
/** Ulasan Google Maps: belum diminta → link diminta/dikirim → sudah mengulas (dikonfirmasi petugas). */
export type GoogleReview = 'belum' | 'diminta' | 'sudah';
export const GOOGLE_REVIEW_LABEL: Record<GoogleReview, string> = { belum: 'Belum diminta', diminta: 'Sudah diminta', sudah: 'Sudah mengulas' };
export const ASAL_EMAS_OPTIONS = ['Beli di toko emas', 'Warisan', 'Hadiah / pemberian', 'Mas kawin', 'Lainnya'];
export const HUBUNGAN_OPTIONS = ['Suami / istri', 'Orang tua', 'Anak', 'Saudara kandung', 'Lainnya'];

export const BANK_OPTIONS = ['BCA', 'BRI', 'BNI', 'Mandiri', 'BSI', 'CIMB Niaga', 'Permata', 'Danamon', 'BTN', 'Jago', 'SeaBank', 'Lainnya'];
/** api.co.id bank_code per option above ("Lainnya" = customer picks from the provider's full list). */
export const BANK_CODES: Record<string, string> = {
  BCA: 'bank_bca',
  BRI: 'bank_bri',
  BNI: 'bank_bni',
  Mandiri: 'bank_mandiri',
  BSI: 'bank_bsm',
  'CIMB Niaga': 'bank_cimb',
  Permata: 'bank_permata',
  Danamon: 'bank_danamon',
  BTN: 'bank_btn',
  Jago: 'bank_artos',
  SeaBank: 'bank_kesejahteraan_ekonomi',
};

/**
 * Payout account check against the bank (api.co.id): does the account holder match the KTP name?
 * cocok = matched; tidak_dicek = the check service was unavailable, so the account was accepted
 * unchecked and finance must verify the holder name before transferring.
 */
export interface RekeningBayar {
  bank: string;
  norek: string;
  atasNama: string;
  bankCode?: string;
  validasi?: BankValidasi;
  /** Rekening 2 atas nama orang lain (split): hubungannya dengan penjual, mis. "Istri". */
  hubungan?: string;
}

/** Hubungan pemilik rekening 2 dengan penjual, bila rekening itu atas nama orang lain. */
export const HUBUNGAN_PIHAK2 = ['Suami', 'Istri', 'Anak', 'Orang tua', 'Saudara kandung'] as const;

/** Pemilik rekening 2 yang bukan penjual (split): dari KTP kedua yang difoto CS. NIK tampil tersamar. */
export interface Pihak2 {
  nama: string;
  nikSamar: string;
  hubungan: string;
}

/** Kalimat pernyataan penjual tentang pemilik rekening 2 (tablet, surat persetujuan). */
export function pernyataanPihak2(p: { nama: string; nik: string; hubungan: string }): string {
  return `Pemilik rekening 2, ${p.nama} (NIK ${p.nik}), benar berstatus sebagai ${p.hubungan.toLowerCase()} saya. Dana yang ditransfer ke rekening tersebut saya terima sebagai pembayaran kepada saya sendiri, dan saya membebaskan Raja Emas dari tuntutan pihak mana pun atas transfer itu.`;
}

/** Usulan jumlah ke rekening 1 saat CS membagi dana: Rp15 juta (batas transfer harian umum), atau separuh bila lebih kecil. */
export function splitBawaan(total: number): number {
  return total > 15_000_000 ? 15_000_000 : Math.floor(total / 2000) * 1000;
}

/** [rekening 1, rekening 2] bila dana dibagi; null bila satu rekening. */
export function jumlahSplit(total: number, split: { jumlah1: number } | null | undefined): [number, number] | null {
  if (!split || !(split.jumlah1 > 0) || split.jumlah1 >= total) return null;
  return [split.jumlah1, total - split.jumlah1];
}

export interface BankValidasi {
  status: 'cocok' | 'tidak_dicek';
  score?: number | null;
  namaBank?: string | null; // masked holder name returned by the bank, e.g. "Rif**** Eln****"
  alasan?: string | null;
  at: string;
}

export interface XrfPoint {
  id: string;
  pointNo: number;
  au: number;
  elements: Record<string, number>;
  method: string | null;
  measuredAt: string;
  pdfUrl: string | null;           // original PEDX PDF
  fotoUrl: string | null;          // TrueX camera photo of this test point
  /** Jewellery: shot after the customer agreed to take the piece apart (XRF 2), not before (XRF 1). */
  setelahBongkar?: boolean;
}

/**
 * Water-scale (hydrostatic / density meter) measurement: Alfa Mirage or Matsuhaku TWS-153 over RS232,
 * or typed by CS. Kadar is the device's own Au % when it sends one, otherwise computed from density.
 */
export interface AirReading {
  id: string;
  beratUdara: number | null; // g, weighed in air
  beratAir: number | null; // g, weighed in water
  densitas: number | null; // g/cm³
  kadar: number | null; // Au %
  karat: number | null; // as shown by the device, if sent
  /** device = the kadar came from the device; densitas = computed from density / the two weights */
  kadarDari: 'alat' | 'densitas';
  /** rs232 = from the device cable; kamera = numbers read from the device display by its camera (CS confirmed); manual = typed */
  sumber: 'rs232' | 'kamera' | 'manual';
  alat: string | null;
  at: string;
  /** RS232 only: when the device sent it (one device result is recorded once). */
  deviceAt?: string;
  /** Proof photo from the water-scale camera at the moment CS recorded it (URL), if that camera is set. */
  foto?: string | null;
  /** Jewellery: weighed after the piece was taken apart (the water scale comes after the second XRF). */
  setelahBongkar?: boolean;
}
/**
 * Which single measurement CS chose as the kadar for the price of one item in one phase:
 * one XRF point, one water-scale reading, or (null = default) the average of the XRF points.
 */
export type AcuanPilihan =
  | { sumber: 'xrf'; id: string }
  | { sumber: 'air'; id: string }
  | { sumber: 'rata' }
  /** Kadar typed by CS in the options row, e.g. one karat lower than the XRF reading when silver is high. */
  | { sumber: 'ketik'; kadar: number; alasan: string | null }
  /**
   * Jual of a logam mulia: no XRF, scale or water scale — CS records the serial number (kode LM) printed on the bar,
   * a photo of it, and the weight printed on it. The kadar counts as LM_KADAR_KODE; the price is the LM product's.
   * foto: the storage path in the database, its URL in the API.
   */
  | { sumber: 'lm'; serial: string; foto: string | null }
  | null;

/** Density of water at ~25 °C, used when the density is computed from the two weights. */
export const RHO_AIR = 0.997;
/** Density from weight in air and in water (Archimedes). */
export function densitasDariBerat(udara: number | null | undefined, air: number | null | undefined): number | null {
  if (!udara || air == null || !(udara > air) || air < 0) return null;
  return Math.round(((udara * RHO_AIR) / (udara - air)) * 1000) / 1000;
}
/**
 * Au % from density, two-component model: gold (19.32 g/cm³) + the rest of the alloy (Ag/Cu ≈ 10.0 g/cm³),
 * the usual assumption of gold density testers. Stones or hollow pieces give wrong values — that is why
 * CS chooses which measurement is the price reference.
 */
export function kadarDariDensitas(rho: number | null | undefined): number | null {
  if (!rho || rho <= 0) return null;
  const RHO_AU = 19.32;
  const RHO_ALLOY = 10.0;
  const x = (1 / rho - 1 / RHO_ALLOY) / (1 / RHO_AU - 1 / RHO_ALLOY);
  return Math.round(Math.min(100, Math.max(0, x * 100)) * 100) / 100;
}

export interface PhaseData {
  berat: number | null;          // gross weight (g) from scale
  /** kamera = dibaca dari layar timbangan (AI); rs232 = dari kabel data timbangan; manual = diketik CS */
  beratSumber: 'kamera' | 'rs232' | 'manual' | null;
  beratFoto: string | null;      // photo of scale at the moment weight was fixed
  nonEmas: number;               // stones / non-gold parts (g)
  foto: string | null;           // tray photo
  xrf: XrfPoint[];
  /** Water-scale measurements for this phase (the test can be repeated). */
  airs?: AirReading[];
  /** CS skipped the water-scale test of this phase (with a reason): the item is done without a water reading. */
  airLewat?: AirLewat | null;
  /** The measurement CS chose for the price ("rata" = the XRF average); null = not chosen, the XRF average counts. */
  acuan?: AcuanPilihan;
  /** Jewellery, first check: the customer's answer on the tablet to taking the piece apart (null = not asked yet). */
  bongkar?: Bongkar | null;
}

/** The water-scale test of one item was skipped by CS (e.g. the device is broken): who, when and why. */
export interface AirLewat {
  at: string;
  oleh: string;
  alasan: string;
}

/** Customer's answer to taking a jewellery piece apart after the first XRF test, per item. "tolak" on the last item ends the transaction. */
export interface Bongkar {
  status: 'setuju' | 'tolak';
  at: string;
  /**
   * Damaged logam mulia: photo CS took of the bar after taking it out of its packaging (an unknown brand: also split
   * open), before XRF 2 — required for the item to be done.
   */
  foto?: string | null;
  fotoAt?: string | null;
  fotoOleh?: string | null;
  /** The XRF 1 kadar the customer saw in the provisional offer when answering (the one CS chose, else the average). */
  kadar1?: { kadar: number; label: string } | null;
}

/** Sub item: a named part of an item (e.g. "Pengait cincin") whose weight is part of the item's weight. No own test or price. */
export interface ItemPart {
  id: string;
  nama: string;
  berat: number | null; // g, included in the parent item's weight
}
/** 1.a, 1.b, … — sub item number under item `no`. */
export const subNo = (no: number, i: number) => `${no}.${String.fromCharCode(97 + (i % 26))}${i >= 26 ? Math.floor(i / 26) : ''}`;

export interface Item {
  id: string;
  no: number;
  /** Sub items (detail only, weight included in this item). */
  parts?: ItemPart[];
  jenis: string;
  /** Logam mulia only: product from the "Harga Kami Beli" table (e.g. LM ANTAM BARU). */
  produkLm?: string | null;
  /** Logam mulia in a Jual: brand and condition (they decide the check and the price), and the serial of an LM REI. */
  lmMerek?: LmMerek | null;
  lmKondisi?: LmKondisi | null;
  lmSerial?: string | null;
  nama: string;
  kondisi: string;
  awal: PhaseData;
  validasi: PhaseData;
  reportCode: string;
  reportUrl: string | null;
  /** Unique stock code for the checker label, e.g. PST-261201-0007 (null until the checker page assigned it). */
  kodeBarang?: string | null;
}

export const LM_RAJA_EMAS = 'LM Raja Emas';
/** Company account a buyer of LM Raja Emas bars transfers to (bars of other brands: the account of the branch's finance group). */
export const REKENING_LM_REI = { bank: 'BCA', norek: '8694991111', atasNama: 'PT Emas Murni Asli' } as const;
/** Branch without a finance group, or a group without an account: PT Raja Emas Indonesia (the account of groups B–I). */
export const REKENING_BELI_DEFAULT = { bank: 'BCA', norek: '8693069988', atasNama: 'PT Raja Emas Indonesia' } as const;
export interface RekeningBeli {
  bank: string;
  norek: string;
  atasNama: string;
  /** 'lm_rei' = LM Raja Emas bars, 'lain' = bars of other brands */
  untuk: 'lm_rei' | 'lain';
  /** price of the bars paid to this account */
  jumlah: number;
}
/** Beli: which company account(s) the buyer pays, split per bar: LM Raja Emas → LM REI account, others → group account. */
export function rekeningBeli(beli: { jenis: string; harga: number }[], grup: { bank: string; norek: string; atasNama: string } | null): RekeningBeli[] {
  const rei = (b: { jenis: string }) => (b.jenis ?? '').trim().toLowerCase() === LM_RAJA_EMAS.toLowerCase();
  const out: RekeningBeli[] = [];
  const lm = beli.filter(rei).reduce((s, b) => s + Number(b.harga), 0);
  const lain = beli.filter((b) => !rei(b)).reduce((s, b) => s + Number(b.harga), 0);
  if (lm > 0) out.push({ ...REKENING_LM_REI, untuk: 'lm_rei', jumlah: lm });
  if (lain > 0) out.push({ ...(grup ?? REKENING_BELI_DEFAULT), untuk: 'lain', jumlah: lain });
  return out;
}
/** Transfer proof for one company account of a beli paid to more than one account. */
export interface BuktiRekening extends RekeningBeli {
  url: string | null;
}
/**
 * Which accounts need their own transfer proof: every account when the buyer pays by transfer; when part is paid in
 * cash (campuran) the cash may cover one account, so at least one proof. Single account: none (the one bukti).
 */
export function buktiRekeningKurang(rekening: RekeningBeli[], metode: string, ada: Partial<Record<RekeningBeli['untuk'], unknown>>): RekeningBeli[] {
  if (rekening.length < 2 || metode === 'tunai') return [];
  const kurang = rekening.filter((r) => !ada[r.untuk]);
  if (metode === 'campuran') return kurang.length === rekening.length ? kurang : [];
  return kurang;
}
/** Brands without a price list: CS types gramasi and price. Any other brand can be typed too. */
export const BRAND_LAIN = ['LM Antam', 'LM UBS', 'LM Galeri 24', 'LM Lotus Archi', 'LM HRTA', 'LM King Halim'];
/** One product from the sell-price sheet (LM Raja Emas, Kitkat Gold, LM Budaya, …). Harga = per keping. */
export interface ProdukLm {
  sku: string;
  /** Jenis emas (kolom Product di sheet). Tidak ada di daftar harga lama: LM Raja Emas. */
  jenis?: string;
  nama: string;
  berat: number; // gram
  harga: number; // Rp per keping
  /** Harga diubah manual oleh store ini (CS / Head Store); harga = harga manual, pusat = harga sheet. */
  manual?: HargaManualInfo;
}
/**
 * A price a store's CS / Head Store set by hand, for that store only. It holds while the central price of
 * that product stays the same (pusat); once the center changes it, the new central price is used again.
 */
export interface HargaManualInfo {
  pusat: number;
  oleh: string;
  at: string; // ISO
}
/** Sell-price list, frozen into a purchase when it starts. */
export interface HargaJual {
  sumber: string; // "google-sheet"
  diambil: string; // ISO, when the server fetched the sheet
  produk: ProdukLm[];
}
/** One bar the customer buys. The serial number is unique per jenis across all (not cancelled) sales. */
export interface BeliItem {
  id: string;
  no: number;
  /** null = brand outside the price list: gramasi and price were typed by CS. */
  sku: string | null;
  /** Jenis emas / brand: "LM Raja Emas", "LM Antam", … */
  jenis: string;
  nama: string;
  berat: number;
  harga: number;
  serial: string | null;
  /** The bar has no serial number (only possible for other brands). */
  tanpaSerial: boolean;
}
/** This bar still needs its serial number before the customer can agree. */
export const kurangSerial = (b: Pick<BeliItem, 'serial' | 'tanpaSerial'>) => !b.serial && !b.tanpaSerial;

/**
 * PO (pre-order) beli LM: the bars are not in stock at the store. The customer pays in full now (price locked at order
 * time, no down payment), cannot cancel once paid, and picks the bars up at the same store when the Head Store marks
 * them arrived; the serial numbers are entered at pickup. A PO is a beli transaction with `po` set.
 */
export interface PoInfo {
  /** estimated arrival (YYYY-MM-DD), filled by CS at order time; the Head Store may change it */
  estimasi: string | null;
  /** paid and official: Head Store validated (cash) or Finance verified the money (any transfer) */
  dipesanAt: string | null;
  tibaAt: string | null;
  tibaOleh: string | null;
  /** pickup started at a counter */
  ambilAt: string | null;
  ambilOleh: string | null;
}
/** Where a PO stands (PO list, console, tablet). */
export type PoTahap = 'dipesan' | 'menunggu_barang' | 'tiba' | 'diambil' | 'batal';
export const PO_TAHAP_LABEL: Record<PoTahap, string> = {
  dipesan: 'Dipesan · belum lunas',
  menunggu_barang: 'Lunas · menunggu barang',
  tiba: 'Barang tiba · siap diambil',
  diambil: 'Sudah diambil',
  batal: 'Batal',
};
export function poTahap(t: { status: TxStatus; po?: Pick<PoInfo, 'tibaAt'> | null }): PoTahap {
  if (t.status === 'batal') return 'batal';
  if (t.status === 'lunas') return 'diambil';
  if (t.status === 'dibayar') return t.po?.tibaAt ? 'tiba' : 'menunggu_barang';
  return 'dipesan';
}
/**
 * Beli (also PO): the payment needs Finance only when money came by transfer; cash alone (tunai, or a split paid
 * entirely in cash) is settled by the Head Store's validation.
 */
export const beliPerluFinance = (p: { metode?: string; bagian?: { cara: string }[] | null } | null | undefined) =>
  !p || (p.metode !== 'tunai' && !(p.metode === 'bagi' && !!p.bagian?.length && p.bagian.every((b) => b.cara === 'tunai')));
export const poPerluFinance = beliPerluFinance;
/** "28 Desember 2026" from YYYY-MM-DD (estimasi tiba). */
export const tanggalPanjang = (d: string | null | undefined) =>
  d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T00:00:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }) : '-';

/** "0,5 g", "20 g", "1,25 g" */
export const gramasi = (g: number) => `${g.toLocaleString('id-ID', { maximumFractionDigits: 3 })} g`;
/** Nomor seri: huruf besar, tanpa spasi berlebih. */
export const normSerial = (v: string) => v.toUpperCase().replace(/\s+/g, ' ').trim();

/** One line of the customer-visible "what happened to your gold" log. */
export interface TimelineEntry {
  at: string;
  kind: 'info' | 'timbang' | 'xrf' | 'koreksi' | 'pelanggan';
  text: string;
  foto?: string | null;
}

/**
 * Raja Emas official buy prices for one branch, from api-harga.rajaemasindonesia.co.id:
 * "Harga per Karat" (jewellery, by karat class) and "Harga Kami Beli" (logam mulia products).
 * Frozen into each transaction when it starts, so a price change later never changes it.
 */
export interface PriceTable {
  sumber: string; // e.g. "api-harga"
  diperbarui: string; // when the API took the data from the sheet (ISO)
  diambil: string; // when this server fetched it (ISO)
  wilayahKarat: { id: string; nama: string };
  karat: Record<string, number>; // "K24*", "K24 (99.5%)", "K23" … "K5" → Rp/gram
  wilayahBeli: { id: string; nama: string };
  lm: Record<string, number>; // "LM ANTAM BARU" … → Rp/gram
  /** Prices of this store set by hand (karat / lm hold the manual price), keyed by product. */
  manual?: { karat?: Record<string, HargaManualInfo>; lm?: Record<string, HargaManualInfo> };
}
export const LM_JENIS = 'Logam mulia';
/** Why an item kind does not belong in this jual: Buyback LM takes logam mulia only, Jual Perhiasan everything else. null = fine. */
export function barangDitolak(buybackLm: boolean | null | undefined, jenisBarang: string): string | null {
  if (buybackLm === true && jenisBarang !== LM_JENIS) return 'Buyback LM hanya untuk logam mulia. Barang lain dijual lewat transaksi Jual Perhiasan';
  if (buybackLm === false && jenisBarang === LM_JENIS) return 'Logam mulia tidak bisa di Jual Perhiasan. Gunakan transaksi Buyback LM';
  return null;
}

/** Ownership statement the customer fills on the tablet before agreeing to sell. */
export interface Ownership {
  status: StatusKepemilikan;
  pemilik?: string; // owner's name when it is not the seller's own
  hubungan?: string; // relationship to the seller
  asal: string; // how the gold was obtained
}
/** Private files a jual may need before the customer signs. */
export type JenisBerkas = 'izin_ortu' | 'surat_kuasa' | 'ktp_pemilik';
export const BERKAS_LABEL: Record<JenisBerkas, string> = {
  izin_ortu: 'Surat izin orang tua',
  surat_kuasa: 'Surat Kuasa',
  ktp_pemilik: 'KTP pemilik emas',
};
/** Selling needs this age; below it a parent's written consent. */
export const USIA_JUAL = 21;
export const MAKS_BERKAS = 10 * 1024 * 1024;
export const dibawahUsiaJual = (tglLahir: string | null | undefined, at: Date = new Date()) => (umur(tglLahir, at) ?? USIA_JUAL) < USIA_JUAL;
export const perluIzinOrtu = (tx: Pick<Transaction, 'jenis' | 'customer' | 'createdAt'>) =>
  tx.jenis === 'jual' && dibawahUsiaJual(tx.customer.tglLahir, new Date(tx.createdAt));
/** Required letters of this jual still missing; `milikPribadi` = what the customer states (default: as chosen on the tablet); the
 * welcome survey saying it is someone else's counts too. Demo needs none. */
export function berkasKurang(tx: Transaction, milikPribadi: boolean | null = tx.milikPribadi ?? null): JenisBerkas[] {
  if (tx.jenis !== 'jual' || tx.demo) return [];
  const perlu: JenisBerkas[] = [...(perluIzinOrtu(tx) ? (['izin_ortu'] as const) : []), ...(perluSuratKuasa(tx, milikPribadi === false ? 'Bukan milik pribadi' : null) ? (['surat_kuasa', 'ktp_pemilik'] as const) : [])];
  return perlu.filter((j) => !tx.berkasWajib?.[j]);
}
/** Birth date every jual needs (the age rule); missing on a transaction started as Cek Emas or before the rule. */
export const tglLahirKurang = (tx: Pick<Transaction, 'jenis' | 'demo' | 'customer'>) => tx.jenis === 'jual' && !tx.demo && umur(tx.customer.tglLahir) == null;

export type DocKind = 'kepemilikan' | 'persetujuan' | 'pembelian';
export const DOC_TITLE: Record<DocKind, string> = {
  kepemilikan: 'Surat Pernyataan Kepemilikan, Asal-Usul, dan Keabsahan Barang',
  persetujuan: 'Surat Persetujuan Transaksi Jual Beli Emas',
  pembelian: 'Surat Persetujuan Pembelian Logam Mulia',
};
export const DOC_SHORT: Record<DocKind, string> = { kepemilikan: 'Surat kepemilikan', persetujuan: 'Surat persetujuan', pembelian: 'Surat pembelian' };
/** antre = waiting to be sent, proses = at ezMeterai, selesai = stamped PDF stored, gagal = needs staff */
export type MeteraiStatus = 'antre' | 'proses' | 'selesai' | 'gagal';
export interface DocRef {
  kind: DocKind;
  no: string;
  url: string; // public, unguessable page (/dokumen/<slug>)
  signedAt: string;
  /** E-meterai on the letter; null when it gets none. `error` only for staff. */
  meterai?: { status: MeteraiStatus; at: string | null; pdfUrl: string | null; error?: string | null } | null;
}

/** Stages of checking one item, as CS opens them on the console ("xrf" = XRF 1 for jewellery). */
export const TAHAP_CEK = ['merek', 'foto', 'berat', 'xrf', 'bongkar', 'xrf2', 'air', 'kode'] as const;
export type TahapCek = (typeof TAHAP_CEK)[number];

export interface Transaction {
  id: string;
  no: string;
  step: StepKey;
  status: TxStatus;
  branch: { id: string; nama: string; alamat: string; googleReviewUrl?: string | null; mapsUrl?: string | null };
  counter: { id: string; nama: string };
  /** foto: the CS's profile photo (shown to the customer), null when not set. */
  staff: { id: string; nama: string; foto?: string | null };
  /**
   * nik: the customer key — the 16-digit NIK for a KTP, else "SIM-<number>" / "PASPOR-<number>"
   * (no NIK on those documents; they are not checked against Dukcapil). Use identitas() to show it.
   */
  customer: { nama: string; nik: string; hp: string; tglLahir?: string; alamat?: string; agama?: string; kota?: string; idJenis?: IdJenis; idNomor?: string; kewarganegaraan?: string };
  /** Identity check against population data (api.co.id), or a reasoned override when the service was down. */
  idv: { result: 'verified' | 'override'; referenceNumber?: string; checkedAt?: string; alasan?: string; by?: string; source?: 'pelanggan_terdaftar' } | null;
  survey: { sumber?: string; kepemilikan?: string; jumlah?: number; suratPembelian?: string } | null;
  /** Branch price changed mid-transaction: CS's request to Finance and its decision (see KonfirmasiHarga). */
  konfirmasiHarga?: KonfirmasiHarga | null;
  /** Jual: e-meterai fee (Rp) taken off the total paid to the seller, fixed when the transaction started; 0 = none. */
  biayaMeterai?: number;
  /** Jual: CS chose to have the ownership letter signed on paper with a physical meterai instead of e-meterai. */
  meteraiKertas?: boolean;
  /** Jual: the customer brought their own materai for the paper letter, so no materai fee is taken off. */
  meteraiSendiri?: boolean;
  /** Jual: chosen on the tablet before signing: true = own gold, false = not theirs (Surat Kuasa needed), null = not chosen. */
  milikPribadi?: boolean | null;
  /** Jual: the required letters already uploaded (the files themselves are staff-only: GET /api/tx/:id/berkas/:jenis). */
  berkasWajib?: Partial<Record<JenisBerkas, { at: string; oleh: string | null }>>;
  /** Jual: Head Store's confirmation of a damaged LM's price, per item id (staff only). See lmKonfirmasiKini. */
  lmKonfirmasi?: Record<string, LmKonfirmasi>;
  /** E-meterai is switched off on the server: no choice to offer, letters are signed on paper. */
  emeteraiMati?: boolean;
  /** Jual: bank admin fee (Rp) for a transfer to a non-BCA account under BATAS_BIAYA_TRANSFER, fixed at start; 0 = none. */
  biayaTransfer?: number;
  hargaMurni: number;            // Rp per gram of 100% Au (K24*); legacy linear pricing when hargaTabel is null
  /** Official price list (api-harga) frozen when the transaction started. Null = legacy: kadar × hargaMurni. */
  hargaTabel: PriceTable | null;
  approvedAt: string | null;
  bank: RekeningBayar | null;
  /** Jual, dana dibagi ke dua rekening: rekening kedua (atas nama penjual, atau pemilik KTP kedua: split.pihak2). */
  bank2?: RekeningBayar | null;
  /** Jual: CS membagi dana ke dua rekening; jumlah1 ke rekening 1, sisanya ke rekening 2 (lihat jumlahSplit). */
  split?: { jumlah1: number; pihak2?: Pihak2 | null } | null;
  signatureUrl: string | null;          // TTD BAST
  notaUrl: string | null;
  /** Cek Emas: public result page (weight & kadar of every item, no price), once the check is finished. */
  hasilUrl: string | null;
  /** Front-camera photos the customer tablet took of this transaction (documentation; one is expected). */
  fotoTablet?: number;
  hasKtp: boolean;                      // KTP photo itself is staff-only (GET /api/tx/:id/ktp)
  rating: number | null;
  ratingComment: string | null;
  /** Survei layanan CS yang diisi pelanggan di tablet (null = belum, atau hanya rating bintang lama). */
  survei?: SurveiLayanan | null;
  paidProofUrl: string | null;          // bukti transfer
  /** Bukti transfer ke rekening 2 (dana dibagi ke dua rekening). */
  paidProof2Url?: string | null;
  receiptSignatureUrl: string | null;   // TTD tanda terima dana (tahap akhir)
  receivedAt: string | null;
  waSentAt: string | null;
  jenis: TxJenis;
  /** Jual only: true = Buyback LM (logam mulia items only), false = Jual Perhiasan (no logam mulia), null = other types and older jual. */
  buybackLm?: boolean | null;
  /** Made by a demo account: gold check may be auto-filled, no KTP/Dukcapil. Not a real transaction. */
  demo: boolean;
  googleReview: { status: GoogleReview; requestedAt: string | null; reviewedAt: string | null; /** photo of the posted review, taken by CS */ buktiUrl?: string | null };
  documents: DocRef[];
  items: Item[];
  /** The check stage CS has open; the customer tablet stays on it until CS opens another (null = none opened yet). */
  tahapTablet?: { itemId: string; phase: Phase; tahap: TahapCek } | null;
  /** Beli: bars bought, with serial numbers. Empty for jual. */
  beli: BeliItem[];
  /** Beli: sell-price list frozen when the transaction started. */
  hargaJual: HargaJual | null;
  /** Beli: how the customer pays (chosen when signing; CS records the actual payment). */
  pembayaran: PembayaranBeli | null;
  /**
   * Beli: Finance verifies that the buyer's money came in before the bars are handed over. diajukan = CS recorded the
   * payment (waiting for Finance while status is still menunggu_pembayaran); verif = Finance confirmed (status dibayar);
   * ditolak = Finance found no money, the CS's record was dropped. null for other kinds.
   */
  masuk?: {
    diajukanAt: string | null;
    diajukanOleh: string | null;
    verifAt: string | null;
    verifOleh: string | null;
    ditolak: { at: string; oleh: string | null; alasan: string } | null;
  } | null;
  /** Beli: company account(s) to transfer to, split by brand (see rekeningBeli). Empty for other kinds. */
  rekeningBeli?: RekeningBeli[];
  /** Beli paid to more than one account: the transfer proof per account (empty = a single proof, paidProofUrl). */
  buktiRekening?: BuktiRekening[];
  timeline: TimelineEntry[];
  createdAt: string;
  completedAt: string | null;
  /** Transaksi batal: alasan tidak jadi (null bila tidak batal). */
  batal: Pembatalan | null;
  paidAt: string | null;
  /** Who recorded the payment (finance account for transfers, CS for cash) — staff only. */
  paidBy?: string | null;
  /** Jual: Head Store check after the customer signed (null = not validated yet). */
  headStore?: { validatedAt: string; by: string | null; catatan: string | null; ttdUrl?: string | null } | null;
  /** A paid transaction declared void afterwards (Head Store / admin): nota and letters no longer valid. */
  invalid?: { at: string; alasan: string; oleh: string | null } | null;
  /** Jual: the CS signed the nota after the customer ("Dibayar oleh"), before the Head Store. */
  ttdCs?: { url: string; nama: string | null; at: string } | null;
  /** CS confirmed the customer's signature matches the signature on the KTP (before signing the nota). */
  ttdKtpCek?: { at: string; nama: string | null } | null;
  /** Beli, split bill: every payment with its proof. */
  buktiBagian?: BuktiBagian[];
  /** "Diketahui Pusat": admin pusat or the branch's finance signs electronically after the Head Store validated. */
  ttdPusat?: { url: string; nama: string | null; at: string } | null;
  /**
   * Revision of an unpaid sell transaction (sent back by Finance, or pulled back by the Head Store). ke = who is fixing it
   * now ('headstore' | 'cs'), null once validated again; ubah = what was changed during revisions. Staff only.
   */
  revisi?: Revisi | null;
  /** Beli: PO (pre-order) — bars ordered and paid now, picked up later; null = an ordinary purchase. */
  po?: PoInfo | null;
}

export interface Revisi {
  ke: 'headstore' | 'cs' | null;
  dari: 'finance' | 'headstore';
  alasan: string;
  oleh: string | null;
  at: string;
  n: number;
  ubah: { apa: string; oleh: string; at: string; ket?: string }[];
}

/**
 * Where the counter's weight comes from, as set on its edge (from the status the Linux edge reports):
 *  rs232  — the scale's data cable (no camera reading at all; ok/state = cable status)
 *  kamera — the edge reads the scale display in the camera
 *  null   — no edge setting known: the server reads the camera with AI, or CS types the weight
 */
export interface ScaleSource {
  mode: 'rs232' | 'kamera';
  ok: boolean;
  state: string | null;
}

export interface ScaleReading {
  value: number | null;
  stable: boolean;
  at: string;
  /** Why there is no usable value (unit is not gram, negative, display not readable). */
  note?: string | null;
  /** Where the value comes from: the scale's RS232 data cable, or the camera reading its display. */
  source?: 'rs232' | 'kamera';
}
/** Area of the scale's LCD inside the scale-camera frame, as fractions 0..1 of width/height. */
export interface ScaleRoi {
  x: number;
  y: number;
  w: number;
  h: number;
}

// ---- Rules -------------------------------------------------------------

export function avg(nums: number[]): number | null {
  if (!nums.length) return null;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

/**
 * The XRF points the average is taken over. Stages are never mixed: once the piece was taken apart only the points
 * of XRF 2 (after taking it apart) count, before that the points of XRF 1.
 */
export function xrfUntukRata(p: PhaseData): XrfPoint[] {
  const setelah = p.xrf.filter((x) => x.setelahBongkar);
  return setelah.length ? setelah : p.xrf;
}

/** One stage of XRF shots as the customer sees it: every point and their average. */
export interface TahapXrf {
  judul: string;
  titik: XrfPoint[];
  rata: number | null;
  /** this stage's average is the one the kadar is taken from (unless CS chose another measurement) */
  dipakai: boolean;
}
/**
 * The XRF results the customer sees for one phase: every shot, per stage (jewellery: before and after taking the piece
 * apart), with the average of each stage.
 */
export function tahapXrf(p: PhaseData): TahapXrf[] {
  const rata = (t: XrfPoint[]) => {
    const v = avg(t.map((x) => x.au));
    return v == null ? null : Math.round(v * 100) / 100;
  };
  const satu = xrfSebelumBongkar(p), dua = xrfSetelahBongkar(p);
  if (!dua.length) return satu.length ? [{ judul: 'Uji XRF', titik: satu, rata: rata(satu), dipakai: true }] : [];
  return [
    ...(satu.length ? [{ judul: 'Uji XRF 1 (sebelum dibongkar)', titik: satu, rata: rata(satu), dipakai: false }] : []),
    { judul: 'Uji XRF 2 (setelah dibongkar)', titik: dua, rata: rata(dua), dipakai: true },
  ];
}

/** Au average of the XRF points for one phase (one stage only, see xrfUntukRata), rounded to 2 decimals. */
export function kadar(p: PhaseData): number | null {
  const v = avg(xrfUntukRata(p).map((x) => x.au));
  return v == null ? null : Math.round(v * 100) / 100;
}

export function beratBersih(p: PhaseData): number | null {
  if (p.berat == null) return null;
  return Math.max(0, Math.round((p.berat - (p.nonEmas || 0)) * 1000) / 1000);
}

/**
 * Standard cap kode SNI 8880:2025 (Raja Emas training cheatsheet): the lowest kadar (%) of each karat, and the code
 * stamped on jewellery of that karat (null = the standard gives none). 99,99% is "emas murni" (24K).
 */
export const KODE_SNI: { karat: number; min: number; kode: string | null }[] = [
  { karat: 24, min: 99.9, kode: null },
  { karat: 23, min: 95.83, kode: null },
  { karat: 22, min: 91.67, kode: null },
  { karat: 21, min: 87.5, kode: '916' },
  { karat: 20, min: 83.33, kode: '875' },
  { karat: 19, min: 79.17, kode: '833' },
  { karat: 18, min: 75.0, kode: null },
  { karat: 17, min: 70.83, kode: '750' },
  { karat: 16, min: 66.67, kode: '700' },
  { karat: 15, min: 62.5, kode: null },
  { karat: 14, min: 58.33, kode: null },
  { karat: 13, min: 54.16, kode: null },
  { karat: 12, min: 50.0, kode: null },
  { karat: 11, min: 45.83, kode: null },
  { karat: 10, min: 41.67, kode: null },
  { karat: 9, min: 37.5, kode: '420' },
  { karat: 8, min: 33.33, kode: '375' },
  { karat: 7, min: 29.16, kode: null },
  { karat: 6, min: 25.0, kode: '300' },
];
/** Kadar of "emas murni" in SNI 8880:2025. */
export const KADAR_EMAS_MURNI = 99.99;

/** Karat of a gold content (SNI 8880:2025 bands, see KODE_SNI); below 6K: n/24 rounded down. */
export function karat(kadarPct: number | null): number | null {
  if (kadarPct == null) return null;
  const g = KODE_SNI.find((x) => kadarPct + 1e-9 >= x.min);
  return g ? g.karat : Math.max(0, Math.floor((kadarPct * 24) / 100 + 1e-9));
}

/** SNI 8880:2025 grade of a measured gold content: its karat and the code stamped for it (null when it has none). */
export function kodeSni(kadarPct: number | null | undefined): { kode: string | null; karat: string } | null {
  if (kadarPct == null) return null;
  const g = KODE_SNI.find((x) => kadarPct + 1e-9 >= x.min);
  return g ? { kode: g.kode, karat: `${g.karat}K` } : null;
}
export const teksSni = (kadarPct: number | null | undefined) => {
  const k = kodeSni(kadarPct);
  if (!k) return 'di bawah 6K';
  if (kadarPct != null && kadarPct + 1e-9 >= KADAR_EMAS_MURNI) return 'Emas murni (24K)';
  return k.kode ? `${k.kode} (${k.karat})` : k.karat;
};

/** Kadar range (%) of a karat in SNI 8880:2025, e.g. 17 → [70.83, 74.99]. */
export function karatRange(k: number): [number, number] {
  const i = KODE_SNI.findIndex((x) => x.karat === k);
  if (i === 0) return [KODE_SNI[0].min, 100];
  if (i > 0) return [KODE_SNI[i].min, Math.round((KODE_SNI[i - 1].min - 0.01) * 100) / 100];
  return [Math.round((k / 24) * 10000) / 100, Math.floor(((k + 1) / 24) * 10000) / 100];
}

/** CS has begun re-measuring this phase (weight, XRF or water scale) — validasi is optional. */
export function phaseStarted(p: PhaseData): boolean {
  return p.berat != null || p.xrf.length > 0 || !!p.airs?.length;
}

/**
 * Which phase is authoritative: validasi once it has weight + a kadar (XRF or water scale), else awal.
 * Validasi (step 4) is CS confirming the first check; re-weighing / XRF there is optional.
 */
export function finalPhase(item: Item): PhaseData {
  const v = item.validasi;
  return v.berat != null && (v.xrf.length > 0 || !!v.airs?.length) ? v : item.awal;
}

/**
 * The kadar that sets the price: the measurement CS chose (one XRF point or one water-scale reading),
 * else the average of the XRF points. A chosen measurement that was removed gives null (choose again).
 */
export function kadarAcuan(p: PhaseData): number | null {
  const a = p.acuan;
  if (!a || a.sumber === 'rata') return kadar(p);
  if (a.sumber === 'xrf') return p.xrf.find((x) => x.id === a.id)?.au ?? null;
  if (a.sumber === 'ketik') return a.kadar;
  if (a.sumber === 'lm') return LM_KADAR_KODE;
  return p.airs?.find((x) => x.id === a.id)?.kadar ?? null;
}

/**
 * One karat lower than a kadar (high silver content): the lowest kadar of the band below, rounded up to 2 decimals so
 * that the karat, the SNI code and the price class all land in that band. null when there is no band below.
 */
export function turunSatuKarat(kadarPct: number | null | undefined): number | null {
  const n = karat(kadarPct ?? null);
  if (n == null || n <= 1) return null;
  const band = KODE_SNI.find((x) => x.karat === n - 1);
  return band ? band.min : Math.ceil((((n - 1) * 100) / 24) * 100) / 100;
}

/**
 * The single XRF test point shown to the customer (report, nota): the point CS chose; otherwise the last point after
 * the piece was taken apart; otherwise the point closest to the kadar that counts.
 */
export function titikUtama(p: PhaseData): XrfPoint | null {
  if (!p.xrf.length) return null;
  const a = p.acuan;
  if (a?.sumber === 'xrf') {
    const x = p.xrf.find((x) => x.id === a.id);
    if (x) return x;
  }
  const setelah = xrfSetelahBongkar(p);
  if (setelah.length) return setelah[setelah.length - 1];
  const k = kadarAcuan(p);
  if (k == null) return p.xrf[p.xrf.length - 1];
  return p.xrf.reduce((best, x) => (Math.abs(x.au - k) < Math.abs(best.au - k) ? x : best));
}

/** Indonesian names of the elements an XRF reading may report (others show by their symbol). */
export const NAMA_UNSUR: Record<string, string> = { Au: 'Emas', Ag: 'Perak', Cu: 'Tembaga', Zn: 'Seng', Ni: 'Nikel', Pd: 'Paladium', Pt: 'Platina', Cd: 'Kadmium', Fe: 'Besi', Ir: 'Iridium', Ru: 'Rutenium', Rh: 'Rodium', Os: 'Osmium', W: 'Tungsten', Re: 'Renium', Sn: 'Timah', Pb: 'Timbal', Co: 'Kobalt', Cr: 'Kromium', Mn: 'Mangan', In: 'Indium', Ga: 'Galium', Ge: 'Germanium', Ti: 'Titanium', Bi: 'Bismut', Sb: 'Antimon', Si: 'Silikon', Al: 'Aluminium', Mo: 'Molibdenum', Ta: 'Tantalum', Nb: 'Niobium', Hf: 'Hafnium', V: 'Vanadium', Zr: 'Zirkonium', Se: 'Selenium', As: 'Arsen', Hg: 'Raksa', Te: 'Telurium', Tl: 'Talium' };
/** Every element of a reading with a value above zero: gold first, then from the largest. */
export const komposisi = (elements: Record<string, number> | null | undefined): [string, number][] =>
  Object.entries(elements ?? {})
    .filter(([, v]) => typeof v === 'number' && v > 0)
    .sort((a, b) => (a[0] === 'Au' ? -1 : b[0] === 'Au' ? 1 : b[1] - a[1]));

/**
 * The XRF point the customer may see (report, nota): only once CS settled the kadar (chose a point, a reading, the
 * average or typed a result) or the item is done; before that the customer sees no test point at all.
 */
export function titikTampil(item: Item): XrfPoint | null {
  const p = finalPhase(item);
  const phase: Phase = p === item.validasi ? 'validasi' : 'awal';
  return p.acuan != null || itemSelesai(p, phase, item.jenis) ? titikUtama(p) : null;
}

/** Karat of the chosen measurement: the karat CS typed from the water scale's display, else from the kadar. */
export function karatAcuan(p: PhaseData): number | null {
  const a = p.acuan;
  if (a?.sumber === 'air') {
    const r = p.airs?.find((x) => x.id === a.id);
    if (r?.karat != null) return r.karat;
  }
  return karat(kadarAcuan(p));
}

/** A water-scale result is in but CS has not chosen yet which measurement counts. */
/**
 * Solid pieces (bars, coins): XRF only reads the surface, so the first check also needs the water scale
 * (density shows a plated or filled core). Jewellery and others: XRF alone is enough.
 */
export const JENIS_WAJIB_AIR: readonly string[] = ['Logam mulia', 'Koin'];
export const wajibAir = (jenis: string | null | undefined) => !!jenis && JENIS_WAJIB_AIR.includes(jenis);

/**
 * Jewellery, first check: XRF 1 (XRF_POINTS.awal points) → the customer agrees on the tablet to take the piece apart
 * → XRF 2 on the opened piece (at least XRF_SETELAH_BONGKAR points) → water scale. Asked for every jewellery item. A
 * customer who refuses while other items remain gets that item back (it leaves the transaction); refusing the last
 * item ends the transaction (tidak jadi, reason ALASAN_TOLAK_BONGKAR).
 */
/** Check flow of a damaged logam mulia in a Jual (see jenisAlur): the jewellery flow, plus a photo after opening it. */
export const JENIS_LM_RUSAK = 'LM rusak';
export const JENIS_BONGKAR: readonly string[] = ['Perhiasan', JENIS_LM_RUSAK];
/** Damaged logam mulia: CS photographs the bar out of its packaging (unknown brand: split open) before XRF 2. */
export const perluFotoBongkar = (jenis: string | null | undefined) => jenis === JENIS_LM_RUSAK;
/** The photo after opening a damaged bar is in (or not needed for this flow). */
export const fotoBongkarAda = (p: PhaseData, jenis: string | null | undefined) => !perluFotoBongkar(jenis) || !!p.bongkar?.foto;
export const perluBongkar = (jenis: string | null | undefined, phase: Phase) => phase === 'awal' && !!jenis && JENIS_BONGKAR.includes(jenis);
/** Minimum XRF 2 points (after taking the piece apart); more are allowed. */
export const XRF_SETELAH_BONGKAR = 1;
export const xrfSebelumBongkar = (p: PhaseData) => p.xrf.filter((x) => !x.setelahBongkar);
export const xrfSetelahBongkar = (p: PhaseData) => p.xrf.filter((x) => x.setelahBongkar);
export const airSetelahBongkar = (p: PhaseData) => (p.airs ?? []).filter((a) => a.setelahBongkar);
/** The water-scale readings that count for this stage (jewellery, first check: only those after taking it apart). */
export const airTahap = (p: PhaseData, phase: Phase, jenis?: string | null) => (perluBongkar(jenis, phase) ? airSetelahBongkar(p) : (p.airs ?? []));
/** The item waits for the water scale in this phase: solid pieces and jewellery (after taking it apart), first check. */
export const airDiwajibkan = (jenis: string | null | undefined, phase: Phase) => phase === 'awal' && (wajibAir(jenis) || perluBongkar(jenis, phase));
/** CS skipped the water scale of this phase (the stage shows "Dilewati"). */
export const airDilewati = (p: PhaseData) => !!p.airLewat;
/** XRF 1 is complete: the tablet asks the customer about taking the piece apart. */
export const siapTanyaBongkar = (p: PhaseData) => p.berat != null && xrfSebelumBongkar(p).length >= XRF_POINTS.awal;
export const bongkarSetuju = (p: PhaseData) => p.bongkar?.status === 'setuju';
/**
 * The XRF 1 result shown to the customer: the kadar they saw when answering the take-apart question; before that the
 * XRF 1 measurement CS chose (a point, the average or a typed result); otherwise the average of the XRF 1 points.
 */
export function kadarXrf1(p: PhaseData): number | null {
  if (p.bongkar?.kadar1) return p.bongkar.kadar1.kadar;
  const tahap1 = xrfSebelumBongkar(p);
  if (!tahap1.length) return null;
  if (p.acuan && !p.xrf.some((x) => x.setelahBongkar) && !p.airs?.length) {
    const k = kadarAcuan(p);
    if (k != null) return k;
  }
  const v = avg(tahap1.map((x) => x.au));
  return v == null ? null : Math.round(v * 100) / 100;
}

/**
 * CS must choose the kadar: a water-scale result is in and nothing valid is chosen. Jewellery after taking it apart
 * (XRF 2) is the exception: the XRF 2 average counts by default (since 28 Dec 2026); CS may still choose another.
 */
export const perluPilihKadar = (p: PhaseData): boolean =>
  !!p.airs?.length && (p.acuan ? kadarAcuan(p) == null : !xrfSetelahBongkar(p).length);

/**
 * An item is done for a phase once it has a weight and its kadar is settled: XRF only → all points are in (the
 * average counts by itself); with a water-scale result → CS chose the kadar. The console moves on to the next
 * item at this moment, and the customer tablet follows the same rule.
 */
export function itemSelesai(p: PhaseData, phase: Phase, jenis?: string): boolean {
  if (p.berat == null) return false;
  if (p.acuan?.sumber === 'lm') return true; // logam mulia checked by its code: no test
  if (perluBongkar(jenis, phase))
    return (
      siapTanyaBongkar(p) &&
      bongkarSetuju(p) &&
      fotoBongkarAda(p, jenis) &&
      xrfSetelahBongkar(p).length >= XRF_SETELAH_BONGKAR &&
      (airSetelahBongkar(p).length > 0 || airDilewati(p)) &&
      !perluPilihKadar(p) &&
      kadarAcuan(p) != null
    );
  if (phase === 'awal' && jenis && wajibAir(jenis) && !p.airs?.length && !airDilewati(p)) return false;
  return p.airs?.length ? !perluPilihKadar(p) : p.xrf.length >= xrfMin(phase, jenis) && kadarAcuan(p) != null;
}

/** Short label of the chosen measurement, e.g. "XRF titik 2", "Timbangan air #1", "Rata-rata XRF (3 titik)". */
export function labelAcuan(p: PhaseData): string {
  const a = p.acuan;
  if (!a || a.sumber === 'rata') {
    const n = xrfUntukRata(p).length;
    const tahap2 = p.xrf.some((x) => x.setelahBongkar);
    return n ? `Rata-rata ${tahap2 ? 'XRF 2' : 'XRF'} (${n} titik)` : 'Rata-rata XRF';
  }
  if (a.sumber === 'xrf') {
    const x = p.xrf.find((x) => x.id === a.id);
    if (!x) return 'XRF (titik dihapus — pilih ulang)';
    // numbered within its stage, as on the console's options row
    const tahap = p.xrf.filter((y) => !!y.setelahBongkar === !!x.setelahBongkar);
    const no = tahap.indexOf(x) + 1;
    return x.setelahBongkar ? `XRF 2 titik ${no}` : p.xrf.some((y) => y.setelahBongkar) ? `XRF 1 titik ${no}` : `XRF titik ${no}`;
  }
  if (a.sumber === 'ketik') return `Diketik petugas${a.alasan ? ` (${a.alasan})` : ''}`;
  if (a.sumber === 'lm') return `Kode LM ${a.serial}`;
  const i = (p.airs ?? []).findIndex((x) => x.id === a.id);
  return i >= 0 ? `Timbangan air #${i + 1}` : 'Timbangan air (dihapus — pilih ulang)';
}

/**
 * Price class of a kadar in the "Harga per Karat" table:
 * ≥ 99.90% → K24*, 99.50–99.89% → K24 (99.5%), below that the SNI 8880:2025 karat band (KODE_SNI: K17 from
 * 70.83%), never above K23. Below K5 the table has no price → null.
 */
export function kelasKarat(kadarPct: number | null): string | null {
  if (kadarPct == null) return null;
  if (kadarPct >= 99.9) return 'K24*';
  if (kadarPct >= 99.5) return 'K24 (99.5%)';
  const n = Math.min(23, karat(kadarPct) ?? 0);
  return n >= 5 ? `K${n}` : null;
}

/** Below this kadar a "logam mulia" item is not priced as a bar but by its karat class. */
export const LM_KADAR_MIN = 99.5;
/** Kadar of a logam mulia checked by its code (no XRF): fine gold, priced as its LM product. */
export const LM_KADAR_KODE = 99.99;
/**
 * Logam mulia in a Jual: CS records its brand and condition first; the condition decides the check (jenisAlur).
 * - Good condition (every brand): XRF only, LM_XRF_BAGUS points, no water scale and no taking apart. LM REI and ANTAM
 *   are priced by their product (CS picks it), other brands K24* + Rp10.000/g. LM REI: serial checked on the invoice.
 * - Damaged (every brand): the jewellery flow (XRF 1 → customer agrees to take it apart → XRF 2 → water scale), priced
 *   per gram by its karat class like jewellery. Taking it apart = out of its packaging, and for an unknown brand
 *   (tidak_dikenal) split open too; CS photographs it before XRF 2 (Bongkar.foto).
 * Before 29 Dec 2026 ANTAM / other brands in good condition were checked by their code (kodeLmItem: kept for those
 * items) and damaged bars were priced by hargaLmRusak.
 */
export type LmMerek = 'rei' | 'antam' | 'lain' | 'tidak_dikenal';
export const LM_MEREK_LABEL: Record<LmMerek, string> = { rei: 'LM Raja Emas', antam: 'LM ANTAM', lain: 'LM brand lain', tidak_dikenal: 'LM tidak dikenal' };
/** Priced K24* + Rp10.000/g in good condition (no product of their own): other known brands and unknown brands. */
export const lmTanpaProduk = (merek: LmMerek | null | undefined) => merek === 'lain' || merek === 'tidak_dikenal';
/** What is done to a damaged bar before XRF 2 (since 29 Dec 2026): out of its packaging; an unknown brand split open too. */
export const tindakanLmRusak = (merek: LmMerek | null | undefined) => (merek === 'tidak_dikenal' ? 'dilepas dari kemasan dan dibelah' : 'dilepas dari kemasan');
export type LmKondisi = 'bagus' | 'rusak';
export const LM_KONDISI_LABEL: Record<LmKondisi, string> = { bagus: 'Bagus', rusak: 'Rusak' };
/** Added to the K24 price per gram: other brands in good condition, and damaged bars testing 99,99%. */
export const LM_TAMBAH_K24 = 10_000;
/** A Jual (also old tukar) item that is a logam mulia: brand and condition are asked. Cek Emas still tests. */
export const lmJual = (txJenis: TxJenis | null | undefined, it: Pick<Item, 'jenis'>) => (txJenis === 'jual' || txJenis === 'tukar') && it.jenis === LM_JENIS;
/** What is still missing before the LM can be checked: brand and condition, and the serial of an LM REI. */
export function lmInfoKurang(txJenis: TxJenis | null | undefined, it: Pick<Item, 'jenis' | 'lmMerek' | 'lmKondisi' | 'lmSerial'>): string | null {
  if (!lmJual(txJenis, it)) return null;
  if (!it.lmMerek || !it.lmKondisi) return 'pilih merek dan kondisi logam mulia';
  if (it.lmMerek === 'rei' && !it.lmSerial) return 'catat nomor seri LM Raja Emas (dicocokkan dengan invoice)';
  return null;
}
/**
 * Checked by its code instead of XRF, scale and water scale. No longer used for new checks: since 29 Dec 2026 a
 * good-condition bar of every brand is tested with XRF (LM_XRF_BAGUS points). Items checked by code before keep it.
 */
export const lmPakaiKode = (_txJenis: TxJenis | null | undefined, _it: Pick<Item, 'jenis' | 'lmMerek' | 'lmKondisi'>) => false;
/** XRF points of a good-condition logam mulia in a Jual (first check): no water scale. */
export const LM_XRF_BAGUS = 3;
/** Check flow of a good-condition logam mulia in a Jual (see jenisAlur): XRF only. */
export const JENIS_LM_BAGUS = 'LM bagus';
/**
 * The kind of item whose check flow this item follows. A logam mulia in a Jual follows its condition: damaged → the
 * jewellery flow (take-apart consent, XRF 2, water scale), good → JENIS_LM_BAGUS (XRF only). Everything else, and a
 * logam mulia in Cek Emas (no condition asked), its own kind. Pass it to perluBongkar, wajibAir, itemSelesai, …
 */
export function jenisAlur(it: { jenis?: string | null; lmKondisi?: LmKondisi | null }): string | null {
  if (it.jenis === LM_JENIS && it.lmKondisi === 'rusak') return JENIS_LM_RUSAK;
  if (it.jenis === LM_JENIS && it.lmKondisi === 'bagus') return JENIS_LM_BAGUS;
  return it.jenis ?? null;
}
/** Minimum XRF points of the first check / Validasi for a flow (jenisAlur). */
export const xrfMin = (phase: Phase, jenis?: string | null) => (phase === 'awal' && jenis === JENIS_LM_BAGUS ? LM_XRF_BAGUS : XRF_POINTS[phase]);
/** The item was checked by its LM code (in the first check; it is never measured again in Validasi). */
export const kodeLmItem = (it: Pick<Item, 'awal'>) => it.awal.acuan?.sumber === 'lm';
/** Item done in this phase: as itemSelesai, and an item checked by its LM code needs nothing in Validasi. */
export const itemBeres = (it: Pick<Item, 'awal' | 'validasi' | 'jenis'> & Partial<Pick<Item, 'lmKondisi'>>, phase: Phase) =>
  (phase === 'validasi' && kodeLmItem(it)) || itemSelesai(it[phase], phase, jenisAlur(it) ?? undefined);
/** Serial number of a bar as CS types it: upper case, letters, digits, - and /, 3–40 characters (null = not valid). */
export const serialLm = (v: unknown): string | null => {
  const s = String(v ?? '').toUpperCase().replace(/\s+/g, '').trim();
  return /^[A-Z0-9\-/.]{3,40}$/.test(s) ? s : null;
};

type Priced = Pick<Transaction, 'hargaMurni' | 'hargaTabel'>;

/** How an item is priced: the table row used, and its Rp/gram. */
type ItemHarga = Pick<Item, 'jenis' | 'produkLm'> & Partial<Pick<Item, 'lmMerek' | 'lmKondisi' | 'awal'>>;

/** Lowest karat bought normally. */
export const KARAT_MIN_TERIMA = 6;
/**
 * Lowest karat bought once the piece was taken apart and tested again (XRF 2): one karat under the normal minimum,
 * accepted as a service to the customer.
 */
export const KARAT_MIN_SETELAH_BONGKAR = 5;
/** The piece was taken apart (customer agreed) and has an XRF 2 result, in this phase or in the first check. */
export const sudahDibongkar = (it: Partial<Pick<Item, 'awal'>>, p: PhaseData) =>
  [p, it.awal].some((x) => !!x && bongkarSetuju(x) && xrfSetelahBongkar(x).length > 0);
/** Lowest karat this item can be bought at: 6K, or 5K after taking the piece apart (XRF 2). */
export const karatMinTerima = (it: Partial<Pick<Item, 'awal'>>, p: PhaseData) =>
  sudahDibongkar(it, p) ? KARAT_MIN_SETELAH_BONGKAR : KARAT_MIN_TERIMA;

/**
 * Damaged ANTAM / other-brand bar by its test, as priced before 29 Dec 2026 (training cheatsheet REI): XRF 99,99% and
 * water scale 99,99% → K24 + Rp10.000; XRF > 99,90% and water scale > 99,50% → K24; otherwise K23. Without a water
 * reading (skipped) the XRF alone decides. null = no XRF yet. No longer used for a price.
 */
export function hargaLmRusak(t: PriceTable, p: PhaseData): { kelas: string; perGram: number | null } | null {
  const xrf = avg(p.xrf.map((x) => x.au));
  if (xrf == null) return null;
  const air = [...(p.airs ?? [])].reverse().find((a) => a.kadar != null)?.kadar ?? null;
  const k24 = t.karat['K24*'] ?? null;
  if (xrf + 1e-9 >= 99.99 && (air == null || air + 1e-9 >= 99.99))
    return { kelas: 'LM rusak: K24* + Rp10.000', perGram: k24 != null ? k24 + LM_TAMBAH_K24 : null };
  if (xrf > 99.9 && (air == null || air > 99.5)) return { kelas: 'LM rusak: K24*', perGram: k24 };
  return { kelas: 'LM rusak: K23', perGram: t.karat['K23'] ?? null };
}

export function hargaItem(tx: Priced, it: ItemHarga, p: PhaseData): { kelas: string | null; perGram: number | null } {
  const k = kadarAcuan(p);
  if (k == null) return { kelas: null, perGram: null };
  const t = tx.hargaTabel;
  // no price list: legacy transactions (kadar × harga murni), or Cek Emas (harga murni 0 = no price at all)
  if (!t) return { kelas: `${karat(k)}K`, perGram: tx.hargaMurni ? Math.round((k / 100) * tx.hargaMurni) : null };
  // A damaged bar (Jual) is priced like jewellery: per gram by its karat class (below).
  const lmRusak = it.jenis === LM_JENIS && it.lmKondisi === 'rusak';
  if (it.jenis === LM_JENIS && lmTanpaProduk(it.lmMerek) && it.lmKondisi === 'bagus')
    return { kelas: `K24* + Rp10.000 (${LM_MEREK_LABEL[it.lmMerek!]})`, perGram: t.karat['K24*'] != null ? t.karat['K24*'] + LM_TAMBAH_K24 : null };
  // A real bar (kadar ≥ 99.5%) is priced by its product; until CS picks the product there is no
  // price, so a bar never silently gets the top K24* price. A "bar" below 99.5% is priced as jewellery.
  if (it.jenis === LM_JENIS && !lmRusak && k >= LM_KADAR_MIN)
    return it.produkLm && t.lm[it.produkLm] != null ? { kelas: it.produkLm, perGram: t.lm[it.produkLm] } : { kelas: 'Pilih produk LM', perGram: null };
  const kelas = kelasKarat(k);
  // 5K is bought only after the piece was taken apart and tested with XRF 2 (normal minimum 6K): no price before that.
  const n = Math.min(23, karat(k) ?? 0);
  if (kelas && /^K\d+$/.test(kelas) && n < karatMinTerima(it, p))
    return { kelas: `${kelas} (diterima hanya setelah dibongkar & uji XRF 2)`, perGram: null };
  return { kelas, perGram: kelas && t.karat[kelas] != null ? t.karat[kelas] : null };
}

/** Head Store's answer on the price of a damaged LM. `sidik` = the measurements it was asked for. */
export interface LmKonfirmasi {
  status: 'diajukan' | 'disetujui' | 'ditolak';
  sidik: string;
  diajukanAt: string;
  diajukanOleh: string | null;
  putusanAt?: string | null;
  putusanOleh?: string | null;
  alasan?: string | null;
}
/** The measurements the price rests on now: the first check until the customer has agreed, then what Validasi measured again. */
export const faseLm = (tx: Pick<Transaction, 'step'>, it: Item): PhaseData => (['welcome', 'cek', 'persetujuan'].includes(tx.step) ? it.awal : finalPhase(it));
/** Price classes of a damaged logam mulia that the Head Store confirms first: the ones worth most. */
export const LM_RUSAK_KONFIRMASI: readonly string[] = ['K24*', 'K24 (99.5%)', 'K23'];
/** A damaged LM (any brand) whose karat class is one of LM_RUSAK_KONFIRMASI: confirmed by the Head Store. */
export const lmPerluKonfirmasi = (tx: Pick<Transaction, 'jenis' | 'hargaMurni' | 'hargaTabel'>, it: Item, p: PhaseData = finalPhase(it)) =>
  lmJual(tx.jenis, it) && it.lmKondisi === 'rusak' && LM_RUSAK_KONFIRMASI.includes(hargaItem(tx, it, p).kelas ?? '');
/** What the confirmation is about: the readings, weight and price. Any change makes an earlier answer void. */
export const sidikLm = (tx: Pick<Transaction, 'hargaMurni' | 'hargaTabel'>, it: Item, p: PhaseData = finalPhase(it)) => {
  const h = hargaItem(tx, it, p);
  return [it.lmMerek, p.berat, p.nonEmas, h.kelas, h.perGram, ...p.xrf.map((x) => `${x.id}:${x.au}`), ...(p.airs ?? []).map((a) => `${a.id}:${a.kadar}`)].join('|');
};
/** The confirmation that counts for the current measurements; null = none asked, or measured again since. */
export const lmKonfirmasiKini = (tx: Transaction, it: Item, p: PhaseData = finalPhase(it)): LmKonfirmasi | null => {
  const k = tx.lmKonfirmasi?.[it.id];
  return k && k.sidik === sidikLm(tx, it, p) ? k : null;
};

/** Rp/gram for this item in this phase. */
export function hargaPerGram(tx: Priced, it: ItemHarga, p: PhaseData): number | null {
  return hargaItem(tx, it, p).perGram;
}

/** Value of one item in one phase: berat bersih × Rp/gram of its price class. */
export function nilaiPhase(tx: Priced, it: ItemHarga, p: PhaseData): number | null {
  const b = beratBersih(p);
  const g = hargaPerGram(tx, it, p);
  if (b == null || g == null) return null;
  return Math.round(b * g);
}

export const totalBeli = (tx: Pick<Transaction, 'beli'>) => (tx.beli ?? []).reduce((a, b) => a + b.harga, 0);

/** Jual: the e-meterai fee taken off the seller's total (Rp), for transactions started from 2026-12-22 on. */
export const BIAYA_METERAI = 12_000;

/** Value of the gold (sum of the items), before the e-meterai fee. */
export function nilaiEmasTx(tx: Transaction, phase: Phase | 'final'): number {
  if (tx.jenis === 'beli') return totalBeli(tx);
  return tx.items.reduce((sum, it) => {
    const p = phase === 'final' ? finalPhase(it) : it[phase];
    return sum + (nilaiPhase(tx, it, p) ?? 0);
  }, 0);
}

/** From this value (Rp) a transaction needs an e-meterai on its letter (and, for jual, its fee); below it neither. */
export const BATAS_METERAI = 5_000_000;
export const perluMeterai = (nilai: number) => nilai >= BATAS_METERAI;

/** E-meterai fee for a transaction of this kind and gold value: jual only, from BATAS_METERAI on. */
export const biayaMeteraiUntuk = (jenis: Transaction['jenis'], biaya: number | undefined, nilai: number) =>
  jenis === 'jual' && biaya && perluMeterai(nilai) ? biaya : 0;

/** E-meterai fee of this transaction (jual only, and only when the gold is worth at least BATAS_METERAI). */
export const potonganMeterai = (tx: Transaction, phase: Phase | 'final' = 'final') =>
  tx.jenis === 'jual' && tx.biayaMeterai && !tx.meteraiSendiri ? biayaMeteraiUntuk(tx.jenis, tx.biayaMeterai, nilaiEmasTx(tx, phase)) : 0;

/** The letter carries the customer's own materai (no fee): written on the nota and the sale agreement. */
export const meteraiMilikPribadi = (tx: Transaction) => tx.jenis === 'jual' && !!tx.meteraiSendiri && perluMeterai(nilaiEmasTx(tx, 'final'));

/** Jual: most that is paid out in cash per transaction (exactly this much is still allowed). Beli has no cash limit. */
export const BATAS_TUNAI = 10_000_000;
export const lewatBatasTunai = (total: number) => total > BATAS_TUNAI;

/** Jual: bank admin fee for paying out to an account outside BCA (Rp), for transactions under BATAS_BIAYA_TRANSFER. */
export const BIAYA_TRANSFER = 6_500;
export const BATAS_BIAYA_TRANSFER = 20_000_000;
/** BCA itself ("BCA", "Bank BCA"); BCA Syariah and other banks are not. */
export const bankBca = (bank: string | null | undefined) => /^\s*(bank\s+)?bca\s*$/i.test(bank ?? '');
/** Jual: the lower bank admin fee for a payout to blu (Bank Digital BCA) or BCA Syariah under BATAS_BIAYA_TRANSFER. */
export const BIAYA_TRANSFER_GRUP_BCA = 2_500;
/** blu by BCA Digital / Bank Digital BCA, or BCA Syariah: by the bank's name or its api.co.id bank code. */
export const bankGrupBca = (bank: string | null | undefined, bankCode?: string | null) =>
  /bca\s*syariah|\bblu\b|digital\s*bca|bca\s*digital/i.test(bank ?? '') || /bca_?syariah|digital_?bca|bca_?digital|(^|_)blu(_|$)/i.test(bankCode ?? '');

/** Bank admin fee for a payout to this bank under BATAS_BIAYA_TRANSFER: none for BCA, Rp2.500 for blu and BCA Syariah. */
export const biayaTransferBank = (biaya: number, bank: string | null | undefined, bankCode?: string | null) =>
  !biaya || bankBca(bank) ? 0 : bankGrupBca(bank, bankCode) ? Math.min(BIAYA_TRANSFER_GRUP_BCA, biaya) : biaya;

/**
 * Bank admin fee of this transaction: jual paid by transfer, gold worth under BATAS_BIAYA_TRANSFER — Rp6.500 to other
 * banks, Rp2.500 to blu (Bank Digital BCA) and BCA Syariah, none to BCA. Cash and transactions started before the rule
 * (biayaTransfer 0) pay none.
 */
export const potonganTransfer = (tx: Transaction, phase: Phase | 'final' = 'final') =>
  tx.jenis === 'jual' && tx.biayaTransfer && tx.bank && nilaiEmasTx(tx, phase) < BATAS_BIAYA_TRANSFER ? biayaTransferBank(tx.biayaTransfer, tx.bank.bank, tx.bank.bankCode) : 0;

/** Everything taken off the gold value before paying the seller: e-meterai fee + bank admin fee. */
export const potonganTx = (tx: Transaction, phase: Phase | 'final' = 'final') => potonganMeterai(tx, phase) + potonganTransfer(tx, phase);

/** What changes hands: jual = gold value minus the e-meterai and bank admin fees (paid to the seller); beli = price of the bars. */
/** Jual below BATAS_TUNAI (total without a transfer fee) is paid out in cash only: no transfer option at the BAST signature. */
export const jualHanyaTunai = (tx: Transaction) => tx.jenis === 'jual' && totalTx({ ...tx, bank: null }, 'final') < BATAS_TUNAI;

export function totalTx(tx: Transaction, phase: Phase | 'final'): number {
  const nilai = nilaiEmasTx(tx, phase);
  const m = potonganTx(tx, phase);
  return m && nilai > 0 ? Math.max(0, nilai - m) : nilai;
}

export function totalBersih(tx: Transaction, phase: Phase | 'final'): number {
  return tx.items.reduce((sum, it) => {
    const p = phase === 'final' ? finalPhase(it) : it[phase];
    return sum + (beratBersih(p) ?? 0);
  }, 0);
}

// ---- Formatting --------------------------------------------------------

export const rupiah = (n: number | null | undefined) =>
  n == null ? '–' : 'Rp ' + Math.round(n).toLocaleString('id-ID');
/** Weights: 3 decimals — the gold scale reads to 0.001 g. */
export const gram = (n: number | null | undefined, d = 3) =>
  n == null ? '–' : n.toLocaleString('id-ID', { minimumFractionDigits: d, maximumFractionDigits: d }) + ' g';
export const persen = (n: number | null | undefined) =>
  n == null ? '–' : n.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';

const SATUAN = ['', 'satu', 'dua', 'tiga', 'empat', 'lima', 'enam', 'tujuh', 'delapan', 'sembilan', 'sepuluh', 'sebelas'];
export function terbilang(n: number): string {
  n = Math.floor(Math.abs(n));
  if (n < 12) return SATUAN[n];
  if (n < 20) return terbilang(n - 10) + ' belas';
  if (n < 100) return (terbilang(Math.floor(n / 10)) + ' puluh ' + terbilang(n % 10)).trim();
  if (n < 200) return ('seratus ' + terbilang(n - 100)).trim();
  if (n < 1000) return (terbilang(Math.floor(n / 100)) + ' ratus ' + terbilang(n % 100)).trim();
  if (n < 2000) return ('seribu ' + terbilang(n - 1000)).trim();
  if (n < 1e6) return (terbilang(Math.floor(n / 1000)) + ' ribu ' + terbilang(n % 1000)).trim();
  if (n < 1e9) return (terbilang(Math.floor(n / 1e6)) + ' juta ' + terbilang(n % 1e6)).trim();
  if (n < 1e12) return (terbilang(Math.floor(n / 1e9)) + ' miliar ' + terbilang(n % 1e9)).trim();
  return (terbilang(Math.floor(n / 1e12)) + ' triliun ' + terbilang(n % 1e12)).trim();
}

// ---- Signed documents: the statements the customer signs (same text on tablet, server, and document page) ----

export function pernyataanKepemilikan(o: Ownership): string[] {
  const milik =
    o.status !== 'Milik sendiri'
      ? `adalah milik ${o.pemilik || '(nama pemilik)'}${o.hubungan ? ` (${o.hubungan.toLowerCase()} saya)` : ''}, diperoleh dari ${o.asal.toLowerCase()}, dan saya telah mendapat izin dari pemiliknya untuk menjualnya`
      : `adalah milik saya sendiri yang sah, diperoleh dari ${o.asal.toLowerCase()}`;
  return [
    `Emas yang saya serahkan kepada Raja Emas sebagaimana tercantum dalam surat ini ${milik}.`,
    'Emas tersebut bukan hasil tindak pidana, tidak sedang dalam sengketa, dan tidak sedang dijaminkan atau digadaikan kepada pihak mana pun.',
    'Saya berhak menjual emas tersebut dan bertanggung jawab penuh secara hukum bila pernyataan ini tidak benar, serta membebaskan Raja Emas dari tuntutan pihak lain atas emas tersebut.',
    'Surat ini saya tandatangani secara elektronik atas kehendak sendiri, dalam keadaan sadar dan tanpa paksaan.',
  ];
}

/** One numbered point of a letter: a heading, its text and optional lettered sub-points. */
export interface ButirSurat {
  judul: string;
  isi: string;
  sub?: string[];
}

/** Why the customer has no purchase receipt, from how the gold was obtained (point 3 of the ownership letter). */
export function alasanTanpaNota(asal: string): string {
  switch (asal) {
    case '':
      return '(sesuai asal perolehan yang dipilih)';
    case 'Beli di toko emas':
      return 'nota/kwitansi pembelian telah hilang atau rusak';
    case 'Warisan':
      return 'barang tersebut diperoleh sebagai warisan';
    case 'Hadiah / pemberian':
      return 'barang tersebut diperoleh sebagai hadiah / pemberian';
    case 'Mas kawin':
      return 'barang tersebut diperoleh sebagai mas kawin';
    default:
      return 'nota/kwitansi pembelian tidak lagi tersimpan';
  }
}

/** Branch name without the brand prefix: "RAJA EMAS - CENGKARENG" → "CENGKARENG". */
const cabangSaja = (nama: string) => nama.replace(/^\s*raja\s+emas\s*[-–:]?\s*/i, '').trim() || nama;

/**
 * Surat Pernyataan Kepemilikan, Asal-Usul, dan Keabsahan Barang (Legal's wording). The same text on the tablet,
 * in the frozen document content, on the document page and in the e-meterai PDF.
 */
export function suratKepemilikan(o: Ownership, ctx: { cabang: string; txNo: string }) {
  const butir: ButirSurat[] = [
    {
      judul: 'Jaminan Kepemilikan Sah dan Bebas Sengketa',
      isi: 'Barang tersebut adalah benar-benar hak milik saya pribadi yang sah secara hukum (atau milik sah dari pemberi kuasa berdasarkan Surat Kuasa bermeterai serta salinan e-KTP asli pemberi kuasa yang dilampirkan), diperoleh melalui cara yang halal dan sah menurut peraturan perundang-undangan.',
    },
    {
      judul: 'Bukan Hasil Tindak Pidana',
      isi: 'Barang tersebut sama sekali bukan merupakan barang yang diperoleh dari atau berkaitan dengan tindak pidana pencurian, penggelapan, penipuan, perampasan, korupsi, pencucian uang, maupun tindak pidana lainnya sebagaimana diatur dalam peraturan perundang-undangan.',
    },
    {
      judul: 'Keterangan Ketiadaan Dokumen Pembelian',
      isi: `Saya menerangkan secara jujur bahwa nota/kwitansi asli dari barang tersebut tidak dapat saya sertakan saat ini semata-mata karena ${alasanTanpaNota(o.asal)}, dan bukan karena upaya menyembunyikan asal-usul barang yang melawan hukum.`,
    },
    {
      judul: 'Transparansi Prosedur dan Kewajaran Harga Pasar (Good Faith Transaction)',
      isi: 'Saya mengakui bahwa PT Raja Emas Indonesia telah menjalankan prosedur verifikasi identitas asli, pemeriksaan fisik dan pengujian kadar secara terbuka menggunakan mesin X-Ray Fluorescence (XRF) di hadapan saya, serta membeli barang tersebut secara terbuka pada jam operasional resmi dengan harga beli (buyback) yang wajar dan sesuai standar harga pasar emas yang berlaku (bukan harga di bawah kewajaran) dan pembayaran telah saya terima secara penuh.',
    },
    {
      judul: 'Konsekuensi Pidana Keterangan Palsu & Pembebasan Tuntutan (Indemnity)',
      isi: 'Saya menyadari sepenuhnya bahwa memberikan keterangan yang tidak benar dalam Surat Pernyataan ini merupakan perbuatan melawan hukum yang dapat dituntut secara pidana (termasuk dugaan penipuan dan/atau memberikan keterangan palsu). Apabila di kemudian hari pernyataan ini terbukti tidak benar atau terdapat klaim/penyitaan dari pihak ketiga maupun aparat penegak hukum, maka:',
      sub: [
        'Saya bertanggung jawab penuh secara pribadi baik secara pidana maupun perdata;',
        'Saya membebaskan dan melepaskan PT Raja Emas Indonesia, direksi, komisaris, kepala cabang, serta seluruh karyawannya dari segala bentuk tuduhan tindak pidana penadahan (Pasal 591 dan Pasal 592 UU No. 1 Tahun 2023) maupun gugatan perdata apa pun, mengingat perusahaan telah bertindak sebagai pembeli yang beritikad baik.',
      ],
    },
  ];
  return {
    pembuka: `Dengan ini menyatakan dengan sebenar-benarnya, dalam keadaan sehat jasmani dan rohani, serta tanpa ada paksaan maupun tekanan dari pihak mana pun, sehubungan dengan transaksi penjualan logam mulia / perhiasan emas kepada PT Raja Emas Indonesia (Cabang ${cabangSaja(ctx.cabang)}), dengan rincian objek transaksi sebagaimana Nota Nomor ${ctx.txNo}:`,
    pengantar: 'Guna memenuhi prinsip kehati-hatian (due diligence) dan sebagai bentuk jaminan hukum atas transaksi ini, saya menyatakan dan menjamin hal-hal sebagai berikut:',
    butir,
    penutup: 'Demikian Surat Pernyataan ini saya buat dengan penuh kesadaran dan tanggung jawab untuk dapat dipergunakan sebagai alat bukti yang sah secara hukum.',
  };
}

/** A point as one line of text (for lists that cannot show headings and sub-points). */
export const butirTeks = (b: ButirSurat) =>
  [`${b.judul}: ${b.isi}`, ...(b.sub ?? []).map((t, i) => `${String.fromCharCode(97 + i)}. ${t}`)].join(' ');

/** pihak2: rekening 2 atas nama orang lain (split), dinyatakan dalam butir tersendiri (pernyataanPihak2). */
export function pernyataanPersetujuan(kepemilikanNo: string | null, metode: MetodeBayar = 'transfer', pihak2 = false): string[] {
  return [
    'Saya telah menyaksikan sendiri penimbangan dan uji kadar emas, serta menyetujui hasil dan harganya sebagaimana tercantum dalam surat ini.',
    metode === 'tunai'
      ? 'Saya menjual dan menyerahkan emas tersebut kepada Raja Emas dengan harga total di atas, yang dibayarkan tunai kepada saya di gerai.'
      : pihak2
        ? 'Saya menjual dan menyerahkan emas tersebut kepada Raja Emas dengan harga total di atas, yang dibayarkan melalui transfer ke rekening atas nama saya sendiri dan rekening pihak yang saya tunjuk di bawah ini.'
        : 'Saya menjual dan menyerahkan emas tersebut kepada Raja Emas dengan harga total di atas, yang dibayarkan melalui transfer ke rekening atas nama saya sendiri.',
    kepemilikanNo
      ? `Emas yang dijual sesuai dengan ${DOC_TITLE.kepemilikan} No. ${kepemilikanNo} yang telah saya tandatangani.`
      : 'Emas yang dijual adalah milik sah saya, bukan hasil kejahatan, dan tidak dalam sengketa atau jaminan.',
    'Saya menyetujui data identitas, foto, dan rekaman transaksi disimpan Raja Emas untuk keperluan administrasi dan hukum.',
    'Surat ini saya tandatangani secara elektronik atas kehendak sendiri, dalam keadaan sadar dan tanpa paksaan.',
  ];
}

export function pernyataanPembelian(metode: MetodeBayar): string[] {
  return [
    'Saya membeli logam mulia dari Raja Emas sebagaimana tercantum dalam surat ini, dengan nomor seri dan harga yang telah saya periksa dan setujui.',
    `Saya akan membayar harga total di atas secara ${
      metode === 'tunai'
        ? 'tunai di gerai'
        : metode === 'campuran'
          ? 'sebagian tunai di gerai dan sisanya transfer ke rekening resmi Raja Emas'
          : metode === 'bagi'
            ? 'beberapa kali pembayaran (split), tunai di gerai dan/atau transfer ke rekening resmi Raja Emas, yang jumlahnya sama dengan harga total'
            : 'transfer ke rekening resmi Raja Emas'
    }; logam mulia diserahkan setelah pembayaran diterima.`,
    'Dana yang saya gunakan berasal dari sumber yang sah dan bukan hasil tindak pidana.',
    'Saya menyetujui data identitas, foto, dan rekaman transaksi disimpan Raja Emas untuk keperluan administrasi dan hukum.',
    'Surat ini saya tandatangani secara elektronik atas kehendak sendiri, dalam keadaan sadar dan tanpa paksaan.',
  ];
}

/** PO (pre-order): the statements of the Surat Pemesanan Logam Mulia, signed at order time. */
export function pernyataanPemesanan(metode: MetodeBayar, estimasi: string | null): string[] {
  const [, kedua, ...lain] = pernyataanPembelian(metode);
  return [
    'Saya memesan (pre-order) logam mulia dari Raja Emas sebagaimana tercantum dalam surat ini, dengan jenis, gramasi, jumlah keping, dan harga yang telah saya periksa dan setujui; harga terkunci sejak surat ini ditandatangani.',
    kedua.replace(/; logam mulia diserahkan setelah pembayaran diterima\.$/, ' dan melunasinya saat pemesanan ini.'),
    `Logam mulia belum tersedia di store; perkiraan tiba ${tanggalPanjang(estimasi)}. Saya mengambilnya di store yang sama dengan menunjukkan identitas yang sama, setelah Raja Emas mengabari bahwa barang sudah tiba. Nomor seri setiap keping dicatat dan dicocokkan saat serah terima.`,
    'Pemesanan yang sudah dibayar tidak dapat dibatalkan.',
    ...lain,
  ];
}

/** Age in whole years from a DD-MM-YYYY date of birth, at `at` (default now). */
export function umur(tglLahir: string | null | undefined, at: Date = new Date()): number | null {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(tglLahir ?? '');
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  let n = at.getFullYear() - y;
  if (at.getMonth() + 1 < mo || (at.getMonth() + 1 === mo && at.getDate() < d)) n--;
  return n >= 0 && n < 130 ? n : null;
}

/** Religions on the KTP (Dukcapil). */
export const AGAMA_OPTIONS = ['Islam', 'Kristen', 'Katolik', 'Hindu', 'Buddha', 'Konghucu', 'Kepercayaan terhadap Tuhan YME'];

export const maskNik = (nik: string) => (nik.length > 8 ? nik.slice(0, 4) + '••••••••' + nik.slice(-4) : nik);

// ---- Identity documents ----
/** KTP (NIK, checked against Dukcapil) or, without Dukcapil, a driving licence (SIM) or a passport. */
export type IdJenis = 'ktp' | 'sim' | 'paspor';
export const ID_JENIS_LABEL: Record<IdJenis, string> = { ktp: 'KTP', sim: 'SIM', paspor: 'Paspor' };
export const ID_NOMOR_LABEL: Record<IdJenis, string> = { ktp: 'NIK', sim: 'No. SIM', paspor: 'No. Paspor' };
/** A number shaped like a NIK: 16 digits, a province code, a day (women +40) and month of birth. */
export function nikWajar(nik: string): boolean {
  if (!/^\d{16}$/.test(nik)) return false;
  const prov = +nik.slice(0, 2);
  const hari = +nik.slice(6, 8);
  const bulan = +nik.slice(8, 10);
  return prov >= 11 && prov <= 94 && ((hari >= 1 && hari <= 31) || (hari >= 41 && hari <= 71)) && bulan >= 1 && bulan <= 12;
}
/** The date of birth in the NIK agrees with the one read from the card ("DD-MM-YYYY"). Unknown date = agrees. */
export function nikCocokTgl(nik: string, tglLahir: string | null): boolean {
  if (!tglLahir) return true;
  const [dd, mm, yyyy] = tglLahir.split('-');
  const hari = +nik.slice(6, 8);
  return (hari === +dd || hari === +dd + 40) && nik.slice(8, 10) === mm && nik.slice(10, 12) === yyyy?.slice(2);
}
/**
 * Newer SIM cards carry the holder's NIK as the SIM number: such a SIM is checked against Dukcapil like a KTP and
 * the customer is keyed by the NIK. Older SIM numbers (12 or 14 digits) are not a NIK: no Dukcapil.
 * tglLahir "DD-MM-YYYY" (required: the NIK must agree with it).
 */
export const simBerNik = (nomor: string, tglLahir: string | null) => !!tglLahir && nikWajar(nomor) && nikCocokTgl(nomor, tglLahir);
/** Customer key for a SIM / passport (customers.nik and transaction customer.nik). */
export const idKey = (jenis: IdJenis, nomor: string) => (jenis === 'ktp' ? nomor : `${jenis === 'sim' ? 'SIM' : 'PASPOR'}-${nomor}`);
/** Document of a transaction's customer, for screens and letters: { jenis, label 'NIK' | 'No. SIM' | 'No. Paspor', nomor }. */
export function identitas(c: { nik: string; idJenis?: IdJenis; idNomor?: string }): { jenis: IdJenis; dokumen: string; label: string; nomor: string } {
  const jenis: IdJenis = c.idJenis ?? (/^SIM-/.test(c.nik) ? 'sim' : /^PASPOR-/.test(c.nik) ? 'paspor' : 'ktp');
  const nomor = jenis === 'ktp' ? c.nik : (c.idNomor ?? c.nik.replace(/^(SIM|PASPOR)-/, ''));
  return { jenis, dokumen: ID_JENIS_LABEL[jenis], label: ID_NOMOR_LABEL[jenis], nomor };
}
/** 08xx / +628xx / 628xx → 628xx (for WhatsApp). */
export function waNumber(hp: string): string | null {
  const d = hp.replace(/\D/g, '');
  if (d.startsWith('62')) return d.length >= 10 ? d : null;
  if (d.startsWith('0')) return d.length >= 10 ? '62' + d.slice(1) : null;
  if (d.startsWith('8')) return d.length >= 9 ? '62' + d : null;
  return null;
}

/** Cek Emas result of one item in one line: "1. Cincin: 5,120 g bersih · Au 75,40% (18K)". */
function hasilItem(it: Item): string {
  const p = finalPhase(it);
  const k = kadarAcuan(p);
  return `${it.no}. ${it.nama}: ${gram(beratBersih(p))} bersih · kadar emas ${persen(k)}${k != null ? ` (${karat(k)}K)` : ''}`;
}

/** WhatsApp text of a finished Cek Emas: every item's weight and kadar, never a price. */
function waMessageCek(tx: Transaction, origin: string): string {
  return [
    `Halo ${tx.customer.nama}, terima kasih telah memeriksakan emas Anda di Raja Emas Indonesia (${tx.branch.nama}).`,
    '',
    `Hasil Cek Emas ${tx.no}:`,
    ...tx.items.map(hasilItem),
    '',
    `Hasil lengkap dan laporan uji: ${origin}${tx.hasilUrl ?? ''}`,
    '',
    'Simpan pesan ini sebagai bukti pemeriksaan.',
  ].join('\n');
}

/** The XRF report as a PDF file (what WhatsApp sends): `reportUrl` is the web page, /laporan/<slug>. */
export const laporanPdfUrl = (reportUrl: string) => `/api/public${reportUrl}/pdf`;

/** WhatsApp message with the customer's documents. `origin` = public web URL. */
export function waMessage(tx: Transaction, origin: string): string {
  if (tx.jenis === 'cek') return waMessageCek(tx, origin);
  const beli = tx.jenis === 'beli';
  const lines = [
    `Halo ${tx.customer.nama}, terima kasih telah bertransaksi di Raja Emas Indonesia (${tx.branch.nama}).`,
    '',
    `No. transaksi: ${tx.no}`,
    `${beli ? 'Total pembayaran' : 'Total dibayarkan'}: ${rupiah(totalTx(tx, 'final'))}`,
  ];
  if (beli) for (const b of tx.beli) lines.push(`${b.no}. ${b.nama} · ${b.serial ? `No. seri ${b.serial}` : 'tanpa nomor seri'}`);
  // Jual: this message is the customer's notification that the money was paid (no receipt signature).
  if (!beli && tx.status === 'lunas')
    lines.push(tx.bank ? `Dana telah ditransfer ke rekening ${tx.bank.bank} ${maskNorek(tx.bank.norek)} a.n. ${tx.bank.atasNama}.` : 'Dana telah dibayarkan tunai di counter.');
  if (tx.notaUrl) lines.push('', `${beli ? 'Nota' : 'Nota pembelian'}: ${origin}${tx.notaUrl}`);
  for (const it of tx.items) if (it.reportUrl) lines.push(`Laporan uji XRF item ${it.no} (${it.nama}), PDF: ${origin}${laporanPdfUrl(it.reportUrl)}`);
  // the signed letters too (ownership statement, sale agreement, purchase letter)
  for (const d of tx.documents ?? []) lines.push(`${DOC_SHORT[d.kind]} ${d.no}: ${d.url.startsWith('/') ? origin + d.url : d.url}`);
  lines.push('', 'Simpan pesan ini sebagai bukti transaksi.');
  return lines.join('\n');
}

/**
 * WhatsApp templates (Meta / WhatsApp Business API, bahasa `id`). A business may start a chat only with
 * an approved template, so every automatic message has one. Register them at Dial by ACS with exactly
 * these names, categories and bodies; a template that is not approved yet is refused by the gateway.
 * The name can be overridden per template with WA_TEMPLATE_<KEY> (e.g. WA_TEMPLATE_DANA_TERKIRIM).
 */
export type WaKind = 'dana_diproses' | 'dana_terkirim' | 'beli_selesai' | 'hasil_cek' | 'hasil_periksa' | 'minta_ulasan' | 'po_dibuat' | 'po_tiba';
export const WA_TEMPLATES: Record<WaKind, { name: string; kategori: 'UTILITY' | 'MARKETING'; kapan: string; body: string; contoh: string[] }> = {
  dana_diproses: {
    name: 're_dana_diproses',
    kategori: 'UTILITY',
    kapan: 'Jual, transfer: Head Store memvalidasi transaksi (tablet menampilkan "tunggu notifikasi via WhatsApp")',
    body:
      'Halo {{1}}, transaksi penjualan emas Anda {{2}} di {{3}} sudah divalidasi. Dana sebesar {{4}} sedang diproses ke rekening {{5}}.\n\nKami akan mengabari Anda kembali melalui WhatsApp setelah dana ditransfer. Terima kasih.',
    contoh: ['Siti Rahayu', 'RE/2026/00042', 'RAJA EMAS - PUSAT', 'Rp 36.983.080', 'BCA ••••••7890 a.n. SITI RAHAYU'],
  },
  dana_terkirim: {
    name: 're_dana_terkirim',
    kategori: 'UTILITY',
    kapan: 'Jual: Finance mentransfer dana / CS menyerahkan uang tunai — transaksi selesai (juga tombol kirim ulang di konsol)',
    body:
      'Halo {{1}}, pembayaran penjualan emas Anda untuk transaksi {{2}} sebesar {{3}} telah {{4}}.\n\nNota dan laporan uji kadar emas Anda: {{5}}\n\nSimpan pesan ini sebagai bukti transaksi. Terima kasih telah bertransaksi di Raja Emas Indonesia.',
    contoh: ['Siti Rahayu', 'RE/2026/00042', 'Rp 36.983.080', 'ditransfer ke rekening BCA ••••••7890 a.n. SITI RAHAYU', 'https://monitor-cs.rajaemas.cloud/nota/abc123'],
  },
  beli_selesai: {
    name: 're_beli_selesai',
    kategori: 'UTILITY',
    kapan: 'Beli Emas: pembeli menandatangani serah terima logam mulia (juga tombol kirim ulang di konsol)',
    body:
      'Halo {{1}}, terima kasih telah membeli logam mulia di {{2}}. Transaksi {{3}} sebesar {{4}} untuk {{5}} sudah selesai.\n\nNota beserta nomor seri setiap keping: {{6}}\n\nSimpan pesan ini sebagai bukti pembelian. Terima kasih.',
    contoh: ['Budi Santoso', 'RAJA EMAS - PUSAT', 'RE/2026/00051', 'Rp 21.540.000', '2 keping logam mulia', 'https://monitor-cs.rajaemas.cloud/nota/def456'],
  },
  hasil_cek: {
    name: 're_hasil_cek',
    kategori: 'UTILITY',
    kapan: 'Cek Emas: CS menyelesaikan pemeriksaan (juga tombol kirim ulang di konsol)',
    body:
      'Halo {{1}}, pemeriksaan emas Anda {{2}} di {{3}} sudah selesai. Hasil: {{4}}.\n\nHasil lengkap dan laporan uji kadar emas: {{5}}\n\nSimpan pesan ini sebagai bukti pemeriksaan. Terima kasih.',
    contoh: ['Siti Rahayu', 'RE/2026/00063', 'RAJA EMAS - PUSAT', '1 item, berat bersih 5,120 g, kadar emas 75,40% (18K)', 'https://monitor-cs.rajaemas.cloud/hasil/abc123'],
  },
  // same approved template as hasil_cek (same body and variables): Jual gets the gold content too
  hasil_periksa: {
    name: 're_hasil_cek',
    kategori: 'UTILITY',
    kapan: 'Jual: CS menyelesaikan pemeriksaan emas, atau membatalkan karena emas tidak memenuhi syarat (kandungan anomali)',
    body:
      'Halo {{1}}, pemeriksaan emas Anda {{2}} di {{3}} sudah selesai. Hasil: {{4}}.\n\nHasil lengkap dan laporan uji kadar emas: {{5}}\n\nSimpan pesan ini sebagai bukti pemeriksaan. Terima kasih.',
    contoh: ['Siti Rahayu', 'RE/2026/00063', 'RAJA EMAS - PUSAT', 'item 1 kadar 75,40% (18K), Au 75,40% · Ag 4,60% · Cu 20,00%', 'Laporan uji XRF item 1 (PDF): https://monitor-cs.rajaemas.cloud/api/public/laporan/abc/pdf'],
  },
  po_dibuat: {
    name: 're_po_dibuat',
    kategori: 'UTILITY',
    kapan: 'PO beli LM: pembayaran pesanan lunas (tunai divalidasi Head Store, transfer diverifikasi Finance)',
    body:
      'Halo {{1}}, pesanan logam mulia Anda {{2}} di {{3}} sudah lunas sebesar {{4}} untuk {{5}}. Perkiraan barang tiba: {{6}}.\n\nBukti pemesanan: {{7}}\n\nKami akan mengabari Anda melalui WhatsApp saat barang siap diambil. Terima kasih.',
    contoh: ['Budi Santoso', 'RE/2026/00071', 'RAJA EMAS - PUSAT', 'Rp 23.520.000', '2 keping logam mulia', '5 Januari 2027', 'https://monitor-cs.rajaemas.cloud/nota/def456'],
  },
  po_tiba: {
    name: 're_po_tiba',
    kategori: 'UTILITY',
    kapan: 'PO beli LM: Head Store menandai barang pesanan sudah tiba di store',
    body:
      'Halo {{1}}, logam mulia pesanan Anda {{2}} ({{3}}) sudah tiba di {{4}} dan siap diambil.\n\nSilakan datang dengan membawa identitas yang sama saat memesan. Bukti pemesanan: {{5}}\n\nTerima kasih.',
    contoh: ['Budi Santoso', 'RE/2026/00071', '2 keping logam mulia', 'RAJA EMAS - PUSAT', 'https://monitor-cs.rajaemas.cloud/nota/def456'],
  },
  minta_ulasan: {
    name: 're_minta_ulasan',
    kategori: 'MARKETING',
    kapan: 'Tombol "Minta ulasan (WA)" di konsol setelah transaksi',
    body:
      'Halo {{1}}, terima kasih sudah bertransaksi di {{2}}. Kami akan sangat terbantu bila Anda berkenan memberi ulasan di Google Maps: {{3}}\n\nTerima kasih atas waktu Anda.',
    contoh: ['Siti Rahayu', 'Raja Emas Indonesia - PUSAT', 'https://g.page/r/xxxx/review'],
  },
};

/** One WhatsApp message: which template, its variables, and the same message as plain text. */
export interface WaPesan {
  kind: WaKind;
  params: string[];
  text: string;
}
const isiTemplate = (body: string, params: string[]) => body.replace(/\{\{(\d+)\}\}/g, (_, i) => params[Number(i) - 1] ?? '');

/** The message for one moment of a transaction (see WA_TEMPLATES). `origin` = public web URL. */
/** Longest value of the links variable: the whole message stays well inside WhatsApp's 1024-character template body. */
const WA_TAUTAN_MAKS = 640;

/**
 * Every document of the transaction as "label: link", for the template variable that holds the links (a variable
 * may not hold line breaks, so they are joined with " · "). The first link (nota / hasil page) lists everything,
 * so when there are too many to fit, the rest are left to that page.
 */
export function waTautan(tx: Transaction, origin: string): string {
  const abs = (u: string) => (u.startsWith('/') ? origin + u : u);
  const utama = tx.jenis === 'cek' ? `Hasil lengkap: ${origin}${tx.hasilUrl ?? ''}` : `Nota: ${tx.notaUrl ? origin + tx.notaUrl : origin}`;
  const lain = [
    ...tx.items.filter((it) => it.reportUrl).map((it) => `Laporan uji XRF item ${it.no} (PDF): ${abs(laporanPdfUrl(it.reportUrl!))}`),
    ...(tx.documents ?? []).map((d) => `${DOC_SHORT[d.kind]} ${d.no}: ${abs(d.url)}`),
  ];
  const ada = [utama];
  for (let i = 0; i < lain.length; i++) {
    const sisa = lain.length - i - 1;
    const ekor = sisa ? ` · ${sisa} dokumen lain ada di link ${tx.jenis === 'cek' ? 'hasil' : 'nota'}` : '';
    if ([...ada, lain[i]].join(' · ').length + ekor.length > WA_TAUTAN_MAKS) {
      ada.push(`${lain.length - i} dokumen lain ada di link ${tx.jenis === 'cek' ? 'hasil' : 'nota'}`);
      break;
    }
    ada.push(lain[i]);
  }
  return ada.join(' · ');
}

/** Gold content of every item with a result, on one line (a template variable holds no line breaks): kadar, karat, elements. */
export function ringkasKandungan(tx: Transaction): string {
  const bagian = tx.items.flatMap((it) => {
    const t = titikTampil(it);
    const k = kadarAcuan(finalPhase(it));
    if (!t || k == null) return [];
    const unsur = komposisi(t.elements).map(([el, v]) => `${el} ${persen(v)}`).join(' · ');
    return [`item ${it.no} ${it.nama || it.jenis} kadar ${persen(k)} (${karatAcuan(finalPhase(it)) ?? karat(k)}K)${unsur ? `, ${unsur}` : ''}`];
  });
  const teks = bagian.join('; ');
  return teks.length > 700 ? `${teks.slice(0, 680)}… (lengkap di laporan)` : teks || 'belum ada hasil uji';
}
/** The XRF report (PDF) of every item with a result, for the links variable. */
export function laporanTautan(tx: Transaction, origin: string): string {
  const abs = (u: string) => (u.startsWith('/') ? origin + u : u);
  const ada = tx.items.filter((it) => it.reportUrl && titikTampil(it)).map((it) => `Laporan uji XRF item ${it.no} (PDF): ${abs(laporanPdfUrl(it.reportUrl!))}`);
  let teks = '';
  for (const a of ada) {
    if ((teks + ' · ' + a).length > WA_TAUTAN_MAKS) break;
    teks = teks ? `${teks} · ${a}` : a;
  }
  return teks || origin;
}

export function waPesan(kind: WaKind, tx: Transaction, origin: string): WaPesan {
  const total = rupiah(totalTx(tx, 'final'));
  const nota = waTautan(tx, origin);
  const rekening = tx.bank ? `${tx.bank.bank} ${maskNorek(tx.bank.norek)} a.n. ${tx.bank.atasNama}` : '';
  let params: string[];
  if (kind === 'dana_diproses') params = [tx.customer.nama, tx.no, tx.branch.nama, total, rekening || 'Anda'];
  else if (kind === 'dana_terkirim')
    params = [tx.customer.nama, tx.no, total, tx.bank ? `ditransfer ke rekening ${rekening}` : `dibayarkan tunai di ${tx.branch.nama}`, nota];
  else if (kind === 'beli_selesai')
    params = [tx.customer.nama, tx.branch.nama, tx.no, total, `${tx.beli.length} keping logam mulia`, nota];
  else if (kind === 'hasil_cek') {
    // a template variable may not hold line breaks, and many items would make it too long: the link has the rest
    const one = tx.items.length === 1 ? kadarAcuan(finalPhase(tx.items[0])) : null;
    const ringkas = `${tx.items.length} item, berat bersih ${gram(totalBersih(tx, 'final'))}${one != null ? `, kadar emas ${persen(one)} (${karat(one)}K)` : ''}`;
    params = [tx.customer.nama, tx.no, tx.branch.nama, ringkas, nota];
  }
  else if (kind === 'hasil_periksa') params = [tx.customer.nama, tx.no, tx.branch.nama, ringkasKandungan(tx), laporanTautan(tx, origin)];
  else if (kind === 'po_dibuat')
    params = [tx.customer.nama, tx.no, tx.branch.nama, total, `${tx.beli.length} keping logam mulia`, tanggalPanjang(tx.po?.estimasi), tx.notaUrl ? origin + tx.notaUrl : origin];
  else if (kind === 'po_tiba') params = [tx.customer.nama, tx.no, `${tx.beli.length} keping logam mulia`, tx.branch.nama, tx.notaUrl ? origin + tx.notaUrl : origin];
  else params = [tx.customer.nama, `Raja Emas Indonesia - ${tx.branch.nama.replace(/^RAJA EMAS\s*-\s*/i, '')}`, tx.branch.googleReviewUrl ?? ''];
  const final = kind === 'dana_terkirim' || kind === 'beli_selesai' || kind === 'hasil_cek';
  return {
    kind,
    params,
    // final messages keep the full text (every XRF report, every serial number) when sent as plain text
    text: final ? waMessage(tx, origin) : isiTemplate(WA_TEMPLATES[kind].body, params),
  };
}

export const maskNorek = (n: string) => (n.length > 4 ? '•'.repeat(n.length - 4) + n.slice(-4) : n);

/** Where one gold item is (items.posisi; tracking per item, surat mutasi). */
export type PosisiEmas = 'diperiksa' | 'stok' | 'dikirim' | 'bermasalah' | 'dilebur' | 'dijual' | 'dikembalikan';
export const POSISI_LABEL: Record<PosisiEmas, string> = {
  diperiksa: 'Dalam proses transaksi',
  stok: 'Di cabang',
  dikirim: 'Dalam pengiriman (mutasi)',
  bermasalah: 'Bermasalah (tidak diterima)',
  dilebur: 'Dilebur',
  dijual: 'Dijual',
  dikembalikan: 'Dikembalikan ke pelanggan',
};
export const MUTASI_STATUS_LABEL: Record<string, string> = {
  dikirim: 'Dikirim',
  diterima: 'Diterima',
  diterima_sebagian: 'Diterima sebagian',
  batal: 'Dibatalkan',
};

/**
 * Survei layanan CS di tablet pelanggan, mengikuti Google Form "Survey Layanan Customer Service Raja Emas Indonesia"
 * (tanpa "Dilayani oleh": CS-nya sudah diketahui dari transaksi; nama diambil dari data pelanggan).
 */
export interface SurveiLayanan {
  disambut: 'ya' | 'tidak';
  pelayanan: 1 | 2 | 3 | 4 | 5;
  fasilitas: 1 | 2 | 3 | 4 | 5;
  hasilDiTablet: 'ya' | 'tidak';
  ditawariMinum: 'ya' | 'tidak';
  kritik: string;
}

export type PertanyaanSurvei =
  | { key: 'disambut' | 'hasilDiTablet' | 'ditawariMinum'; tanya: string; jenis: 'yatidak' }
  | { key: 'pelayanan' | 'fasilitas'; tanya: string; jenis: 'skala'; pilihan: [string, string, string, string, string] };

/** Urutan dan teks pertanyaan seperti di form; pilihan skala dari terbaik (nilai 5) ke terburuk (nilai 1). */
export const SURVEI_PERTANYAAN: PertanyaanSurvei[] = [
  { key: 'disambut', tanya: 'Apakah Anda disambut ketika datang?', jenis: 'yatidak' },
  { key: 'pelayanan', tanya: 'Bagaimana pelayanan yang diberikan oleh staf kami?', jenis: 'skala', pilihan: ['Sangat baik', 'Baik', 'Cukup', 'Kurang baik', 'Sangat kurang baik'] },
  { key: 'fasilitas', tanya: 'Apakah Anda puas dengan fasilitas yang kami berikan?', jenis: 'skala', pilihan: ['Sangat puas', 'Puas', 'Cukup', 'Kurang puas', 'Sangat kurang puas'] },
  { key: 'hasilDiTablet', tanya: 'Apakah staf menunjukkan hasil pengecekan di tablet?', jenis: 'yatidak' },
  { key: 'ditawariMinum', tanya: 'Apakah staf menawarkan makanan dan minuman?', jenis: 'yatidak' },
];
export const SURVEI_KRITIK = 'Kritik dan saran';

/** Label jawaban skala (5 = pilihan pertama). */
export const labelSkalaSurvei = (key: 'pelayanan' | 'fasilitas', nilai: number) => {
  const p = SURVEI_PERTANYAAN.find((x) => x.key === key);
  return p && p.jenis === 'skala' ? p.pilihan[5 - nilai] ?? '' : '';
};

/** Memeriksa survei dari tablet; mengembalikan survei yang rapi atau pesan galat. Semua pertanyaan wajib, seperti di form. */
export function cekSurvei(x: unknown): { survei: SurveiLayanan } | { galat: string } {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const yt = (v: unknown) => v === 'ya' || v === 'tidak';
  const sk = (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 5;
  for (const p of SURVEI_PERTANYAAN) {
    const v = o[p.key];
    if (p.jenis === 'yatidak' ? !yt(v) : !sk(v)) return { galat: `Jawab pertanyaan: ${p.tanya}` };
  }
  const kritik = typeof o.kritik === 'string' ? o.kritik.trim().slice(0, 1000) : '';
  if (!kritik) return { galat: `Isi ${SURVEI_KRITIK.toLowerCase()}` };
  return {
    survei: {
      disambut: o.disambut as 'ya' | 'tidak',
      pelayanan: o.pelayanan as SurveiLayanan['pelayanan'],
      fasilitas: o.fasilitas as SurveiLayanan['fasilitas'],
      hasilDiTablet: o.hasilDiTablet as 'ya' | 'tidak',
      ditawariMinum: o.ditawariMinum as 'ya' | 'tidak',
      kritik,
    },
  };
}
