// Helpers shared by the route modules (sessions, access checks, uploads, bank check, …). Moved from routes.ts.
import type { FastifyRequest } from 'fastify';
import { onBackplane, publish } from '../backplane.ts';
import {
  BANK_CODES,
  kadarAcuan,
  wajibAir,
  kodeLmItem,
  lmInfoKurang,
  lmPakaiKode,
  perluBongkar,
  bongkarSetuju,
  siapTanyaBongkar,
  xrfSetelahBongkar,
  airSetelahBongkar,
  airDilewati,
  XRF_SETELAH_BONGKAR,
  XRF_POINTS,
  labelAcuan,
  finalPhase,
  phaseStarted,
  hargaItem,
  waPesan,
  type WaKind,
  waNumber,
  type Phase,
  type PriceTable,
  type StepKey,
  type Transaction,
  type TxStatus,
  type PhaseData,
  BERKAS_LABEL,
  USIA_JUAL,
  berkasKurang,
  tglLahirKurang,
  lmKonfirmasiKini,
  lmPerluKonfirmasi,
  ALASAN_LAINNYA,
  alasanBatalFor,
  type Pembatalan,
  type TxJenis,
  kurangSerial,
  titikTampil,
  jenisAlur,
  JENIS_LM_BAGUS,
  LM_XRF_BAGUS,
  perluFotoBongkar,
  tindakanLmRusak,
} from '@rajaemas/shared';
import { sendWhatsApp, waEnabled } from '../wa.ts';
import { audit, one, pool, q } from '../db.ts';
import { loginLockedMin, readStaffToken, sign, verify, type StaffSession } from '../auth.ts';
import { loadTx } from '../txview.ts';
import { saveFile, kompres } from '../storage.ts';
import { publishTx } from '../realtime.ts';
import { BankValError, checkAccount, listBanks, type BankCheck } from '../bankval.ts';
import { env } from '../env.ts';
import { hargaApiEnabled, tabelCabang } from '../harga.ts';

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
export const bad = (msg: string) => new HttpError(400, msg);
/** Who signed: kept with the document as audit trail (not shown publicly). */
export const signer = (req: FastifyRequest) => ({ ip: req.ip, agent: String(req.headers['user-agent'] ?? '') });

/** admin = admin cabang; superadmin = admin pusat, bisa pindah ke cabang mana pun. */
export const isAdmin = (role: string) => role === 'admin' || role === 'superadmin';

// ---------- Edge authentication ----------
// Two kinds of edge token in the x-agent-token header:
//  - the counter's own agent token (link / QR setup, one edge per counter), and
//  - an edge login token "edl_…" (edge signed in with a staff account): it follows the counter of the
//    customer tablet paired to that account, so CS app, tablet and edge of one account work together.
export const isEdgeLogin = (t: string) => t.startsWith('edl_');
/** Counter (and account) an edge token currently points to. Null counter = account has no tablet yet. */
export async function edgeTarget(
  token: string,
): Promise<{ counterId: string | null; staff: { id: string; nama: string } | null; headStore?: boolean; branchId?: string } | null> {
  if (!token) return null;
  if (!isEdgeLogin(token)) {
    const c = await one('SELECT id FROM counters WHERE agent_token = $1', [token]);
    return c ? { counterId: c.id, staff: null } : null;
  }
  const r = await one(
    `SELECT s.id, s.nama, s.active, s.role, s.branch_id, t.counter_id, e.counter_id AS edge_counter FROM edge_logins e JOIN staff s ON s.id = e.staff_id
       LEFT JOIN tablets t ON t.staff_id = s.id WHERE e.token = $1`,
    [token],
  );
  if (!r || !r.active) return null;
  // Head Store: the edge serves every counter of its branch (its chosen counter first, see /ws/agent); others follow their tablet.
  const headStore = r.role === 'headstore';
  return { counterId: (headStore ? r.edge_counter : r.counter_id) ?? null, staff: { id: r.id, nama: r.nama }, headStore, branchId: r.branch_id };
}
/** Edge sockets signed in per staff account — closed (they reconnect) when the account's tablet moves. */
export const edgeSockets = new Map<string, Set<any>>();
export function reconnectEdges(staffId: string | null | undefined, why: string) {
  if (!staffId) return;
  for (const ws of edgeSockets.get(staffId) ?? []) ws.close(4005, why);
  publish({ t: 'edge_close', counterId: '-', staffId, why });
}
onBackplane((ev) => {
  if (ev.t !== 'edge_close') return;
  for (const ws of edgeSockets.get(String(ev.staffId)) ?? []) ws.close(4005, String(ev.why ?? 'reconnect'));
});

// Login brute-force guard: shared with the Antrian API's /staff/verify (auth.ts).
export function loginCheck(login: string) {
  const min = loginLockedMin(login);
  if (min) throw new HttpError(429, `Terlalu banyak PIN salah — coba lagi dalam ${min} menit`);
}

export function staffOf(req: FastifyRequest): StaffSession {
  const h = req.headers.authorization;
  const s = readStaffToken(h?.startsWith('Bearer ') ? h.slice(7) : undefined);
  if (!s) throw new HttpError(401, 'Sesi berakhir, silakan login ulang');
  return s;
}

export async function counterForStaff(s: StaffSession, counterId: string) {
  const c = await one('SELECT * FROM counters WHERE id = $1 AND branch_id = $2', [counterId, s.branchId]);
  if (!c) throw new HttpError(404, 'Counter tidak ditemukan');
  return c;
}

/**
 * CS serve their own customers side by side (only the measuring devices are shared): a CS account cannot open or
 * change another CS's transaction while it is still running. Supervisors (Head Store, admin, checker) can.
 */
export function bukanMilikCs(s: StaffSession, t: { status: string; staff_id: string }) {
  return s.role === 'cs' && t.status === 'aktif' && t.staff_id !== s.sid;
}

export async function txForStaff(s: StaffSession, txId: string) {
  const t = await one('SELECT * FROM transactions WHERE id = $1 AND branch_id = $2', [txId, s.branchId]);
  if (!t) throw new HttpError(404, 'Transaksi tidak ditemukan');
  if (bukanMilikCs(s, t)) throw new HttpError(403, 'Transaksi ini sedang dilayani CS lain');
  return t;
}

/** Like txForStaff, but admin pusat (superadmin) reaches every branch: for what it does from the history page. */
export async function txForStaffLintas(s: StaffSession, txId: string) {
  if (s.role !== 'superadmin') return txForStaff(s, txId);
  const t = /^[0-9a-f-]{36}$/.test(txId) ? await one('SELECT * FROM transactions WHERE id = $1', [txId]) : null;
  if (!t) throw new HttpError(404, 'Transaksi tidak ditemukan');
  return t;
}

export async function itemForStaff(s: StaffSession, itemId: string) {
  const it = await one(
    `SELECT i.*, t.counter_id, t.status, t.step, t.staff_id FROM items i JOIN transactions t ON t.id = i.tx_id
      WHERE i.id = $1 AND t.branch_id = $2`,
    [itemId, s.branchId],
  );
  if (!it) throw new HttpError(404, 'Item tidak ditemukan');
  if (bukanMilikCs(s, it)) throw new HttpError(403, 'Transaksi ini sedang dilayani CS lain');
  if (it.status !== 'aktif') throw bad('Transaksi sudah tidak aktif');
  return it;
}

/** Counter untuk token tablet: token tablet milik akun CS (tablets.token) atau token tampilan counter (lama). */
export async function counterForDisplay(token: string) {
  if (!token) return null;
  return (
    (await one('SELECT c.* FROM tablets t JOIN counters c ON c.id = t.counter_id JOIN staff st ON st.id = t.staff_id WHERE t.token = $1 AND st.active', [token])) ??
    (await one('SELECT * FROM counters WHERE display_token = $1', [token]))
  );
}

export async function txForDisplay(token: string, allowed: TxStatus[] = ['aktif']) {
  const c = await counterForDisplay(token);
  if (!c) throw new HttpError(404, 'Tablet tidak dikenal');
  if (!c.active_tx_id) throw bad('Belum ada transaksi aktif');
  const tx = await loadTx(c.active_tx_id);
  if (!tx || !allowed.includes(tx.status)) throw bad('Langkah ini tidak tersedia untuk transaksi ini');
  return { counter: c, tx };
}

/** Accepts a base64 image/PDF from the browser; returns buffer + extension. */
export function decodeUpload(b64: string, allowPdf: boolean): { buf: Buffer; ext: string; mime: string } {
  const m = /^data:([\w/+.-]+);base64,(.+)$/.exec(b64 ?? '');
  const buf = Buffer.from(m ? m[2] : String(b64 ?? ''), 'base64');
  if (buf.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return { buf, ext: 'jpg', mime: 'image/jpeg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { buf, ext: 'png', mime: 'image/png' };
  if (allowPdf && buf.subarray(0, 5).toString() === '%PDF-') return { buf, ext: 'pdf', mime: 'application/pdf' };
  throw bad(allowPdf ? 'File harus JPG, PNG, atau PDF' : 'File harus JPG atau PNG');
}

/** Keeps the full-resolution device-camera photo (folder mentah/, up to 4K, compressed JPEG, private). */
export async function simpanMentah(
  s: StaffSession,
  img: { buf: Buffer; ext: string },
  o: { counterId: string | null; txId?: string | null; itemId?: string | null; jenis: 'emas' | 'identitas'; phase?: string | null; ktpPath?: string | null },
) {
  const k = await kompres('mentah', img.buf, img.ext);
  const path = await saveFile('mentah', k.buf, k.ext, true);
  const r = await one(
    `INSERT INTO foto_mentah (branch_id, counter_id, tx_id, item_id, jenis, phase, path, ktp_path, bytes, staff_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [s.branchId, o.counterId, o.txId ?? null, o.itemId ?? null, o.jenis, o.phase ?? null, path, o.ktpPath ?? null, k.buf.length, s.sid],
  );
  return r.id as string;
}

/**
 * Full-resolution KTP photo, stored after the reading has started (or finished): when the transaction was
 * already started with that KTP meanwhile, the photo is linked to it here.
 */
export async function simpanMentahKtp(s: StaffSession, img: { buf: Buffer; ext: string }, counterId: string, ktpPath: string) {
  const id = await simpanMentah(s, img, { counterId, jenis: 'identitas', ktpPath });
  await q(
    `UPDATE foto_mentah f SET tx_id = t.id FROM transactions t
      WHERE f.id = $1 AND f.tx_id IS NULL AND t.ktp_path = $2`,
    [id, ktpPath],
  );
  return id;
}

export const idvRef =(id: string) => id + '|' + sign('idv:' + id);
export function parseIdvRef(ref: string): string | null {
  const i = ref.lastIndexOf('|');
  if (i < 0) return null;
  const id = ref.slice(0, i);
  return verify('idv:' + id, ref.slice(i + 1)) ? id : null;
}

export const ktpRef = (path: string) => path + '|' + sign('ktp:' + path);
export function parseKtpRef(ref: string): string | null {
  const i = (ref ?? '').lastIndexOf('|');
  if (i < 0) return null;
  const path = ref.slice(0, i);
  return verify('ktp:' + path, ref.slice(i + 1)) && path.startsWith('ktp/') ? path : null;
}

/** After the final signature: send nota & laporan links over WhatsApp (if a gateway is set). */
/** Money paid out (jual), bars handed over (beli) or check finished (cek): the final WhatsApp may go out. */
export const isFinal = (tx: Transaction) => tx.status === 'lunas' || tx.status === 'dicek' || (tx.jenis === 'beli' && tx.status === 'dibayar');

/** Final message of a transaction: dana terkirim (jual), beli selesai (beli LM) or the result (Cek Emas). */
export const finalKind = (tx: Transaction): WaKind =>
  tx.jenis === 'beli'
    ? // PO paid, bars not handed over yet: the order confirmation (or the "goods arrived" message) is the message to (re)send
      tx.po && tx.status === 'dibayar'
      ? tx.po.tibaAt
        ? 'po_tiba'
        : 'po_dibuat'
      : 'beli_selesai'
    : tx.jenis === 'cek'
      ? 'hasil_cek'
      : 'dana_terkirim';

/** Automatic WhatsApp (gateway configured, valid number). Final messages mark the nota as sent. */
export async function autoWhatsApp(txId: string, kind?: WaKind) {
  if (!waEnabled()) return;
  const tx = await loadTx(txId);
  const to = tx && waNumber(tx.customer.hp);
  if (!tx || !to) return;
  const k = kind ?? finalKind(tx);
  const r = await sendWhatsApp(to, waPesan(k, tx, env.publicWebUrl));
  if (r.ok) {
    if (k === finalKind(tx)) await q('UPDATE transactions SET wa_sent_at = now() WHERE id = $1', [txId]);
    await audit(txId, 'sistem', 'tx.whatsapp', { to, kind: k, refId: r.refId });
  } else {
    await audit(txId, 'sistem', 'tx.whatsapp_gagal', { to, kind: k, error: r.error });
  }
  await publishTx(tx.counter.id);
}

/**
 * Jual: the gold content of every item with a result goes to the customer over WhatsApp, once per transaction: when
 * CS finishes the check, or when CS cancels because the gold does not qualify (anomalous content).
 */
export async function kirimHasilPeriksa(txId: string) {
  if (!waEnabled()) return;
  if (await one(`SELECT 1 FROM audit_log WHERE tx_id = $1 AND action = 'tx.whatsapp' AND data->>'kind' = 'hasil_periksa'`, [txId])) return;
  const tx = await loadTx(txId);
  if (!tx || tx.jenis !== 'jual' || tx.demo || !tx.items.some((it) => titikTampil(it))) return;
  await autoWhatsApp(txId, 'hasil_periksa');
}

export const phaseCols = (p: Phase) => (p === 'awal' ? 'awal' : 'val');
export const parsePhase = (v: unknown): Phase => {
  if (v !== 'awal' && v !== 'validasi') throw bad('phase harus awal/validasi');
  return v;
};

/** Next transaction number; pass the client of an open database transaction to take it inside that transaction. */
export async function nextTxNo(client?: { query: (sql: string, params: unknown[]) => Promise<{ rows: any[] }> }): Promise<string> {
  const year = new Date().getFullYear();
  const sql = `INSERT INTO doc_sequences (year, last) VALUES ($1, 1)
     ON CONFLICT (year) DO UPDATE SET last = doc_sequences.last + 1 RETURNING last`;
  const r = client ? (await client.query(sql, [year])).rows[0] : await one<{ last: number }>(sql, [year]);
  return `RE/${year}/${String(r!.last).padStart(5, '0')}`;
}

/** Cek Emas carries no price at all, so none can reach the tablet, the result page or WhatsApp. */
export const TANPA_HARGA: { hargaMurni: number; hargaTabel: PriceTable | null } = { hargaMurni: 0, hargaTabel: null };

/**
 * Official price list of a branch, to freeze into a transaction. With api-harga configured there is no
 * silent fallback to the old kadar x harga murni formula. `opsional`: beli LM does not need it.
 */
export async function hargaCabang(branchId: string, opsional = false): Promise<typeof TANPA_HARGA> {
  const branch = await one('SELECT id, harga_murni, harga_wilayah_karat, harga_wilayah_beli FROM branches WHERE id = $1', [branchId]);
  // The store's manual prices (CS / Head Store) are part of the list that is frozen.
  const hargaTabel = hargaApiEnabled() ? await tabelCabang(branch) : null;
  if (!opsional) {
    if (hargaApiEnabled() && !hargaTabel) throw bad('Harga emas dari api-harga belum tersedia untuk wilayah cabang ini — cek koneksi server / pengaturan wilayah');
    if (!hargaTabel && !branch.harga_murni) throw bad('Harga emas hari ini belum diatur admin');
  }
  return { hargaTabel, hargaMurni: hargaTabel ? hargaTabel.karat['K24*'] : (branch.harga_murni ?? 0) };
}

/** Why the transaction did not go through: a code from ALASAN_BATAL, and a note (required for "Lainnya"). */
export function cleanAlasan(jenis: TxJenis, body: unknown, petugas: boolean) {
  const b = (body ?? {}) as { alasanKode?: string; catatan?: string };
  const a = alasanBatalFor(jenis, petugas).find((x) => x.kode === b.alasanKode);
  if (!a) throw bad('Pilih alasan tidak jadi');
  const catatan = String(b.catatan ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || null;
  if (a.kode === ALASAN_LAINNYA && (catatan?.length ?? 0) < 3) throw bad('Tulis alasannya');
  return { kode: a.kode, alasan: a.label, catatan };
}

/** Ends a transaction without a deal. Refused when its status changed in the meantime (e.g. just paid). */
export async function batalkan(
  t: { id: string; status: string },
  a: { kode: string; alasan: string; catatan: string | null },
  oleh: NonNullable<Pembatalan['oleh']>,
  nama: string | null,
) {
  const r = await q(
    `UPDATE transactions SET status = 'batal', completed_at = now(), batal_kode = $3, batal_alasan = $4, batal_catatan = $5, batal_oleh = $6, batal_nama = $7
      WHERE id = $1 AND status = $2 RETURNING id`,
    [t.id, t.status, a.kode, a.alasan, a.catatan, oleh, nama],
  );
  if (!r.length) throw bad('Status transaksi sudah berubah — muat ulang halaman');
  await q('UPDATE beli_items SET aktif = false WHERE tx_id = $1', [t.id]); // serial numbers can be sold again
  return { kode: a.kode, alasan: a.alasan, catatan: a.catatan };
}

/** Today in Jakarta as YYYY-MM-DD. */
export const hariIniWib = (at = Date.now()) => new Date(at + 7 * 3600_000).toISOString().slice(0, 10);

/** PO estimated arrival: YYYY-MM-DD from today (WIB) up to a year ahead; empty = not set yet. */
export function cekEstimasi(v: unknown): string | null {
  const d = String(v ?? '').trim();
  if (!d) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) throw bad('Tanggal perkiraan tiba tidak valid');
  const hari = hariIniWib();
  if (d < hari) throw bad('Perkiraan tiba tidak boleh sebelum hari ini');
  if (d > hariIniWib(Date.now() + 366 * 86400_000)) throw bad('Perkiraan tiba paling lama satu tahun dari hari ini');
  return d;
}

/** A damaged LM of a high karat class (LM_RUSAK_KONFIRMASI) waits for the Head Store's confirmation of these very measurements. Not for demo. */
function konfirmasiLm(tx: Transaction, it: Transaction['items'][number], p: PhaseData) {
  if (tx.demo || !lmPerluKonfirmasi(tx, it, p)) return;
  const k = lmKonfirmasiKini(tx, it, p);
  if (k?.status === 'disetujui') return;
  if (k?.status === 'ditolak') throw bad(`Item ${it.no}: harga LM rusak ditolak Head Store${k.alasan ? ` (${k.alasan})` : ''}`);
  throw bad(`Item ${it.no}: ${k ? 'menunggu Head Store mengonfirmasi harga LM rusak' : 'ajukan konfirmasi harga LM rusak ke Head Store dulu'}`);
}

export function stepGuard(tx: Transaction, to: StepKey) {
  const need = (cond: boolean, msg: string) => {
    if (!cond) throw bad(msg);
  };
  if (tx.jenis === 'beli') {
    if (to === 'persetujuan') {
      need(tx.beli.length > 0, 'Tambahkan minimal 1 keping logam mulia');
      // PO: the bars are not in the store yet — their serial numbers are entered at pickup
      if (tx.po) need(!!tx.po.estimasi, 'PO: isi perkiraan tanggal barang tiba');
      else for (const b of tx.beli) need(!kurangSerial(b), `Keping ${b.no} (${b.nama}): nomor seri belum diisi`);
    }
    if (to === 'pembayaran' || to === 'tanda_terima' || to === 'selesai')
      throw bad('Tahap ini berjalan otomatis: pembeli menandatangani persetujuan → pembayaran dicatat → pembeli menandatangani serah terima');
    return;
  }
  const cek = tx.jenis === 'cek';
  if (to === 'persetujuan' || (cek && to === 'selesai')) {
    need(tx.items.length > 0, 'Tambahkan minimal 1 item');
    need(tx.konfirmasiHarga?.status !== 'menunggu', 'Harga berubah: menunggu keputusan Finance (harga awal atau terbaru)');
    for (const it of tx.items) {
      // jual of a logam mulia: brand and condition first; ANTAM / other brand in good condition by its code (serial +
      // photo + weight on the bar), LM REI and damaged bars by XRF and water scale (items from before the rule: no brand)
      // a bar checked by its code before 29 Dec 2026 keeps it; since then every bar is tested (jenisAlur)
      const kode = kodeLmItem(it);
      const alur = jenisAlur(it);
      const kurangLm = it.lmMerek || !kodeLmItem(it) ? lmInfoKurang(tx.jenis, it) : null;
      if (kurangLm) need(false, `Item ${it.no}: ${kurangLm}`);
      if (lmPakaiKode(tx.jenis, it) && !kode && !it.awal.xrf.length && !it.awal.airs?.length) need(false, `Item ${it.no}: catat kode LM (nomor seri, berat, foto kode)`);
      need(it.awal.berat != null, `Item ${it.no}: berat belum ditetapkan`);
      need(kode || it.awal.xrf.length > 0 || !!it.awal.airs?.length, `Item ${it.no}: belum ada hasil XRF / timbangan air`);
      if (!tx.demo && !kode) need(!wajibAir(alur) || !!it.awal.airs?.length || airDilewati(it.awal), `Item ${it.no}: ${it.jenis} (barang solid) wajib diuji timbangan air`);
      if (!kode && alur === JENIS_LM_BAGUS) need(it.awal.xrf.length >= LM_XRF_BAGUS, `Item ${it.no}: uji XRF LM belum ${LM_XRF_BAGUS} titik`);
      if (!tx.demo && !kode && perluBongkar(alur, 'awal')) {
        // jewellery: XRF 1 → customer agrees to take it apart → XRF 2 → water scale
        need(bongkarSetuju(it.awal), `Item ${it.no}: ${siapTanyaBongkar(it.awal) ? 'menunggu persetujuan bongkar dari pelanggan di tablet' : `uji XRF pertama belum ${XRF_POINTS.awal} titik`}`);
        if (perluFotoBongkar(alur)) need(!!it.awal.bongkar?.foto, `Item ${it.no}: foto logam mulia setelah ${tindakanLmRusak(it.lmMerek)} belum ada`);
        need(xrfSetelahBongkar(it.awal).length >= XRF_SETELAH_BONGKAR, `Item ${it.no}: uji XRF kedua (setelah dibongkar) belum ada`);
        need(airSetelahBongkar(it.awal).length > 0 || airDilewati(it.awal), `Item ${it.no}: timbangan air setelah dibongkar belum ada`);
      }
      need(kadarAcuan(it.awal) != null, `Item ${it.no}: pilih pengukuran yang dipakai untuk ${cek ? 'hasil' : 'harga'} (${labelAcuan(it.awal)})`);
      if (cek) continue; // no price in Cek Emas
      const h = hargaItem(tx, it, it.awal);
      need(h.perGram != null, `Item ${it.no}: belum ada harga (${h.kelas ?? 'kadar di bawah 5K, tidak diterima'})`);
    }
  }
  if (cek) return;
  if (to === 'persetujuan') {
    // already signed (CS went back a step): the letters were settled then
    if (!tx.approvedAt) {
      need(!tglLahirKurang(tx), 'Tanggal lahir pelanggan wajib diisi untuk transaksi jual');
      for (const j of berkasKurang(tx, null))
        need(false, j === 'izin_ortu' ? `Pelanggan di bawah ${USIA_JUAL} tahun: unggah ${BERKAS_LABEL[j].toLowerCase()} dulu` : `Emas bukan milik pribadi: unggah ${BERKAS_LABEL[j]} dulu`);
    }
    for (const it of tx.items) konfirmasiLm(tx, it, it.awal);
  }
  if (to === 'validasi') need(!!tx.approvedAt, 'Pelanggan belum menyetujui estimasi');
  if (to === 'tinjau') need(tx.konfirmasiHarga?.status !== 'menunggu', 'Harga berubah: menunggu keputusan Finance (harga awal atau terbaru)');
  if (to === 'tinjau') {
    // Validasi = CS confirms the first check. Re-measuring is optional, but once started it must be complete,
    // or the final price would silently fall back to the first check.
    for (const it of tx.items) {
      const v = it.validasi;
      if (phaseStarted(v)) {
        need(v.berat != null, `Item ${it.no}: berat validasi belum ditetapkan — lengkapi pengukuran ulang`);
        need(v.xrf.length > 0 || !!v.airs?.length, `Item ${it.no}: XRF / timbangan air validasi belum ada — lengkapi pengukuran ulang`);
      }
      const p = finalPhase(it);
      // measured again in Validasi: an earlier confirmation no longer counts (not measured again = confirmed before signing)
      if (p === v) konfirmasiLm(tx, it, p);
      need(kadarAcuan(p) != null, `Item ${it.no}: pilih pengukuran yang dipakai untuk harga (${labelAcuan(p)})`);
      const h = hargaItem(tx, it, p);
      need(h.perGram != null, `Item ${it.no}: belum ada harga (${h.kelas ?? 'kadar di bawah 5K, tidak diterima'})`);
    }
  }
  if (to === 'headstore' || to === 'pembayaran' || to === 'tanda_terima' || to === 'selesai')
    throw bad('Tahap ini berjalan otomatis: BAST ditandatangani → Head Store memvalidasi → Finance membayar');
}

// ---------- Payout account check (api.co.id Bank Validation) ----------
// Last check per transaction, so finalize does not pay for the same account twice.
export type BankCheckEntry = { key: string; result: BankCheck | null; err: BankValError | null; at: number; tries: number; timeouts: number };
export const bankChecks = new Map<string, BankCheckEntry>();
export const BANK_CHECK_MAX = 6; // per transaction — stops guessing account numbers on a public tablet

export async function resolveBankCode(bank: string, bankCode?: string): Promise<string> {
  const known = BANK_CODES[bank];
  if (known) return known;
  const code = String(bankCode ?? '').trim();
  if (!code) throw bad('Pilih bank dari daftar');
  const list = await listBanks().catch(() => []);
  if (list.length && !list.some((b) => b.code === code)) throw bad('Bank tidak dikenal');
  return code;
}

/** Checks the account against the KTP name; result null + err = no verdict from the service. */
export async function bankCheckFor(txId: string, bankCode: string, norek: string, name: string): Promise<BankCheckEntry> {
  const key = `${bankCode}|${norek}|${name}`; // a new holder name (KTP kedua diganti) needs a new check
  const prev = bankChecks.get(txId);
  if (prev && prev.key === key && Date.now() - prev.at < 30 * 60_000 && prev.result) return prev;
  const tries = (prev?.tries ?? 0) + 1;
  if (tries > BANK_CHECK_MAX) throw bad('Terlalu banyak percobaan cek rekening — minta bantuan petugas');
  let entry: BankCheckEntry;
  try {
    entry = { key, result: await checkAccount({ bankCode, norek, name }), err: null, at: Date.now(), tries, timeouts: prev?.timeouts ?? 0 };
  } catch (e) {
    if (!(e instanceof BankValError)) throw e;
    entry = { key, result: null, err: e, at: Date.now(), tries, timeouts: (prev?.timeouts ?? 0) + (e.status === 504 ? 1 : 0) };
  }
  bankChecks.set(txId, entry);
  return entry;
}

/** The bank did not answer (often a wrong account number): ask to re-check, accept unchecked only after 2 tries. */
export const needsRecheck = (c: BankCheckEntry) => !c.result && c.err?.status === 504 && c.timeouts < 2;
export const NO_ANSWER = 'Bank tidak menjawab untuk rekening ini — periksa kembali nomor rekening dan banknya, lalu tekan Cek rekening lagi.';

export const MISMATCH2 = (nama: string) =>
  `Nama pemilik rekening 2 tidak cocok dengan nama di KTP kedua (${nama}) — periksa nomor rekening dan banknya, atau minta petugas memeriksa data KTP kedua.`;

export const MISMATCH = (nama: string) =>
  `Nama pemilik rekening tidak cocok dengan nama di KTP (${nama}). Dana hanya bisa ditransfer ke rekening atas nama Anda sendiri — periksa nomor rekening dan banknya, atau pilih tunai.`;


export const adminOf = (req: FastifyRequest) => {
  const s = staffOf(req);
  if (!isAdmin(s.role)) throw new HttpError(403, 'Khusus admin');
  return s;
};

// Admin pusat only: a key can read NIK and phone numbers of every branch.
export const pusatOf = async (req: FastifyRequest) => {
  const s = adminOf(req);
  const me = await one('SELECT role, active FROM staff WHERE id = $1', [s.sid]);
  if (!me?.active || me.role !== 'superadmin') throw new HttpError(403, 'Khusus admin pusat');
  return s;
};

export const simpanGrup = async (id: string | null, body: any, oleh: string) => {
  const nama = String(body?.nama ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
  if (nama.length < 2) throw bad('Nama grup wajib');
  const ids: string[] = Array.isArray(body?.cabang) ? [...new Set<string>(body.cabang.map(String))] : [];
  if (ids.some((x) => !/^[0-9a-f-]{36}$/.test(x))) throw bad('Cabang tidak dikenal');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if ((await client.query('SELECT 1 FROM finance_grup WHERE lower(nama) = lower($1) AND id IS DISTINCT FROM $2', [nama, id])).rowCount)
      throw bad('Nama grup sudah dipakai');
    const gid: string = id
      ? (await client.query('UPDATE finance_grup SET nama = $2 WHERE id = $1 RETURNING id', [id, nama])).rows[0]?.id
      : (await client.query('INSERT INTO finance_grup (nama) VALUES ($1) RETURNING id', [nama])).rows[0].id;
    if (!gid) throw new HttpError(404, 'Grup tidak ditemukan');
    if (ids.length && (await client.query('SELECT count(*)::int AS n FROM branches WHERE id = ANY($1)', [ids])).rows[0].n !== ids.length)
      throw bad('Cabang tidak dikenal');
    // A branch belongs to one group at most: picking it here moves it out of its old group.
    const pindah = (await client.query(
      `SELECT b.nama AS cabang, g.nama AS grup FROM finance_grup_cabang c JOIN branches b ON b.id = c.branch_id JOIN finance_grup g ON g.id = c.grup_id
        WHERE c.branch_id = ANY($1) AND c.grup_id <> $2`,
      [ids, gid],
    )).rows;
    await client.query('DELETE FROM finance_grup_cabang WHERE grup_id = $1 OR branch_id = ANY($2)', [gid, ids]);
    if (ids.length) await client.query('INSERT INTO finance_grup_cabang (branch_id, grup_id) SELECT unnest($1::uuid[]), $2', [ids, gid]);
    await client.query('COMMIT');
    await audit(null, oleh, id ? 'finance_grup.ubah' : 'finance_grup.buat', { id: gid, nama, cabang: ids.length, pindah });
    return { id: gid, pindah };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
};

export async function payout(t: any, s: StaffSession, bukti?: string, bukti2?: string) {
  const by = s.role === 'finance' ? `${s.nama} (finance)` : s.nama;
  const cash = t.pembayaran?.metode === 'tunai';
  const dua = !cash && !!t.bank2;
  // Cash handed over at the counter needs proof too (photo of the hand-over or the signed receipt): Finance sees it.
  if (!bukti) throw bad(cash ? 'Unggah foto bukti serah terima uang tunai' : dua ? 'Unggah bukti transfer ke rekening 1' : 'Unggah bukti transfer');
  // Dana dibagi ke dua rekening: one proof for each transfer.
  if (dua && !bukti2) throw bad('Unggah bukti transfer ke rekening 2');
  const file = decodeUpload(bukti, true);
  const buktiPath = await saveFile('bukti', file.buf, file.ext);
  const file2 = dua && bukti2 ? decodeUpload(bukti2, true) : null;
  const bukti2Path = file2 ? await saveFile('bukti', file2.buf, file2.ext) : null;
  const r = await q(
    `UPDATE transactions SET status = 'lunas', step = 'selesai', paid_at = now(), completed_at = now(), paid_proof_path = $1,
            paid_proof2_path = $5, paid_by = $3, paid_by_nama = $4
      WHERE id = $2 AND status = 'menunggu_pembayaran' RETURNING id`,
    [buktiPath, t.id, s.sid, s.nama, bukti2Path],
  );
  if (!r.length) throw bad('Transaksi tidak sedang menunggu pembayaran');
  await audit(t.id, by, 'tx.paid', { bukti: buktiPath, ...(bukti2Path ? { bukti2: bukti2Path } : {}), metode: cash ? 'tunai' : 'transfer', oleh: s.nama, role: s.role });
  await publishTx(t.counter_id);
  void autoWhatsApp(t.id);
}

/**
 * Every finance account sees and pays every branch (all access). Its group (finance_grup) is only a category: the
 * page's starting filter and a download filter. cabang stays in the shape callers use: null = every branch.
 */
export const cakupanFinance = async (s: StaffSession) => {
  if (s.role !== 'finance') return { grup: null, cabang: null as string[] | null, dipegangGrup: 0 };
  const g = await one(`SELECT g.id, g.nama FROM staff s JOIN finance_grup g ON g.id = s.finance_grup_id WHERE s.id = $1`, [s.sid]);
  return { grup: g ? { id: g.id as string, nama: g.nama as string } : null, cabang: null as string[] | null, dipegangGrup: 0 };
};

/** Branches of one finance group (the group filter of the finance list and export); null = no such group. */
export const cabangGrup = async (id: string | undefined | null) => {
  if (!id || !/^[0-9a-f-]{36}$/.test(id)) return null;
  const g = await one(`SELECT COALESCE(array_agg(c.branch_id) FILTER (WHERE c.branch_id IS NOT NULL), '{}') AS cabang FROM finance_grup g LEFT JOIN finance_grup_cabang c ON c.grup_id = g.id WHERE g.id = $1 GROUP BY g.id`, [id]);
  return g ? (g.cabang as string[]) : null;
};

/** A finance hold on a transaction expires after this long without activity. */
export const PEGANG_MENIT = 15;
/** Who else holds the transaction now (another staff, hold not yet expired), or null. */
export const dipegangLain = (t: any, sid: string) =>
  t.fin_pegang_by && t.fin_pegang_by !== sid && t.fin_pegang_at && Date.now() - new Date(t.fin_pegang_at).getTime() < PEGANG_MENIT * 60_000
    ? (t.fin_pegang_nama as string)
    : null;

export const phaseOpen = (step: string, phase: Phase) => (phase === 'awal' ? step === 'welcome' || step === 'cek' : step === 'validasi');

/**
 * Puts a CS at one counter of its branch (counter_tugas): by the Head Store, or by the CS itself, which then replaces
 * the Head Store's assignment. One CS per counter and one counter per CS, like the tablets. Moving the CS releases its
 * tablet at another counter, and another CS's tablet at this counter is released too (both back to the sign-in
 * screen); refused while either counter is serving a transaction, so no customer is left mid-way.
 */
export async function tugaskanCounter(o: {
  cs: { id: string; nama: string };
  counterId: string;
  branchId: string;
  oleh: string;
  aksi: 'hs.tugas_counter' | 'cs.tugas_counter';
}) {
  const { cs, oleh } = o;
  const client = await pool.connect();
  const lepasTablet: string[] = [];
  let c: any;
  let sebelumnya: { counterId: string; counter: string; oleh: string } | null = null;
  let menggantikan: { staffId: string; nama: string; oleh: string } | null = null;
  try {
    await client.query('BEGIN');
    c = (await client.query('SELECT id, nama, active_tx_id FROM counters WHERE id = $1 AND branch_id = $2 FOR UPDATE', [o.counterId, o.branchId])).rows[0];
    if (!c) throw new HttpError(404, 'Counter tidak ditemukan di cabang ini');
    const lama = (
      await client.query('SELECT tg.counter_id, tg.oleh, c.nama FROM counter_tugas tg JOIN counters c ON c.id = tg.counter_id WHERE tg.staff_id = $1', [cs.id])
    ).rows[0];
    if (lama?.counter_id === c.id) {
      await client.query('ROLLBACK');
      return { ok: true, tabletDilepas: 0 };
    }
    sebelumnya = lama ? { counterId: lama.counter_id, counter: lama.nama, oleh: lama.oleh } : null;
    const lain = (
      await client.query('SELECT tg.staff_id, tg.oleh, st.nama FROM counter_tugas tg JOIN staff st ON st.id = tg.staff_id WHERE tg.counter_id = $1', [c.id])
    ).rows[0];
    menggantikan = lain ? { staffId: lain.staff_id, nama: lain.nama, oleh: lain.oleh } : null;

    // Tablets in the way: this CS's tablet at another counter, another CS's tablet at this counter.
    const tabs = (
      await client.query(
        `SELECT t.staff_id, t.counter_id, c.nama AS counter, c.active_tx_id, st.nama AS cs
           FROM tablets t JOIN counters c ON c.id = t.counter_id JOIN staff st ON st.id = t.staff_id
          WHERE (t.staff_id = $1 AND t.counter_id <> $2) OR (t.counter_id = $2 AND t.staff_id <> $1)`,
        [cs.id, c.id],
      )
    ).rows;
    for (const t of tabs) {
      if (t.active_tx_id)
        throw new HttpError(
          409,
          t.staff_id === cs.id
            ? `${t.counter} (tablet ${t.cs}) masih melayani transaksi — selesaikan dulu sebelum memindahkan ${cs.nama}`
            : `${t.counter} masih melayani transaksi ${t.cs} — selesaikan dulu sebelum menugaskan ${cs.nama}`,
        );
      lepasTablet.push(t.staff_id);
    }
    if (lepasTablet.length) await client.query('DELETE FROM tablets WHERE staff_id = ANY($1::uuid[])', [lepasTablet]);
    await client.query('DELETE FROM counter_tugas WHERE staff_id = $1 OR counter_id = $2', [cs.id, c.id]);
    await client.query('INSERT INTO counter_tugas (staff_id, counter_id, oleh) VALUES ($1,$2,$3)', [cs.id, c.id, oleh]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  await audit(null, oleh, o.aksi, {
    staffId: cs.id,
    cs: cs.nama,
    counterId: c.id,
    counter: c.nama,
    dariCounter: sebelumnya?.counter ?? null,
    // whose assignment was replaced (e.g. the Head Store's, when the CS picks a counter itself)
    tugasSebelumnyaOleh: sebelumnya?.oleh ?? null,
    menggantikan: menggantikan?.nama ?? null,
    menggantikanTugasOleh: menggantikan?.oleh ?? null,
    tabletDilepas: lepasTablet,
  });
  // Edges signed in with these accounts follow their (now released) tablet.
  for (const id of lepasTablet) reconnectEdges(id, 'penugasan counter diubah');
  return { ok: true, tabletDilepas: lepasTablet.length };
}
