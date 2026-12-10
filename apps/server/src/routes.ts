import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import crypto from 'node:crypto';
import { onBackplane, publish } from './backplane.ts';
import {
  XRF_POINTS,
  type AcuanPilihan,
  BANK_CODES,
  type BankValidasi,
  normSerial,
  stepsFor,
  densitasDariBerat,
  kadarDariDensitas,
  kadarAcuan,
  wajibAir,
  labelAcuan,
  type AirReading,
  type ItemPart,
  subNo,
  type MetodeBayar,
  GOOGLE_REVIEW_LABEL,
  JENIS_TX_PILIHAN,
  type GoogleReview,
  finalPhase,
  phaseStarted,
  hargaItem,
  totalTx,
  hasNota,
  waPesan,
  type WaKind,
  waNumber,
  type Phase,
  type PriceTable,
  type StepKey,
  type Transaction,
  type TxStatus,
  ID_JENIS_LABEL,
  idKey,
  type IdJenis,
  ALASAN_HEAD_STORE,
  ALASAN_LAINNYA,
  alasanBatalFor,
  rupiah,
  teksPembatalan,
  type Pembatalan,
  type TxJenis,
  type ProdukLm,
  LM_RAJA_EMAS,
  gramasi,
  kurangSerial,
} from '@rajaemas/shared';
import { cleanAgama, cleanDob, readIdDoc, readKtp } from './ktp.ts';
import { cariTempat, cocokCabang, placesEnabled, reviewUrl } from './places.ts';
import { IdvError, idvEnabled, verifyIdentity } from './idv.ts';
import { dialStatus, dialStatusSah, sendWhatsApp, waEnabled } from './wa.ts';
import { audit, one, pool, q, urutCounter } from './db.ts';
import {
  checkPin,
  loginFailed,
  loginLockedMin,
  loginOk,
  hashPin,
  randomToken,
  issueStaffToken,
  notaSlug,
  parseNotaSlug,
  parseReportSlug,
  readStaffToken,
  reportSlug,
  sign,
  verify,
  type StaffSession,
} from './auth.ts';
import { loadTx, loadTxMany, notaUrlOf, hasilUrlOf } from './txview.ts';
import { LOKASI_SQL, POSISI_SQL, mutasiRoutes } from './mutasi.ts';
import { saveFile, readStored, fileUrl, kompres } from './storage.ts';
import { checkReading, saveReading, type TruexReading } from './xrfdevice.ts';
import { deviceAirReading, deviceAirFoto, broadcast, latestFrame, publishTx, sendScaleRoi, sendAirRoi, publishUnassigned, unassignedXrf, room, joinAgent, joinClient, joinDeviceCam, sendToAgent, setPreview, setXrfRun, touchXrfRun, publishXrfRun, setAirRun, endAirRun, XRF_SESI_SQL } from './realtime.ts';
import { BankValError, bankValEnabled, checkAccount, listBanks, type BankCheck } from './bankval.ts';
import { readXrfPdf } from './xrfpdf.ts';
import { frameForReading, prepareFrame, startWeighing, stopWeighing } from './scale.ts';
import { env } from './env.ts';
import { newApiKey } from './crm.ts';
import { batalPanggil, catatLayanan, layaniPanggilan, panggil, rapikanTiket, tiketBelumDimulai } from './antrian.ts';
import { branchTable, hargaApiEnabled, hargaStatus } from './harga.ts';
import { crmSourceEnabled, crmStaffStatus, syncCrmStaff } from './crmsource.ts';
import { reiEnabled, reiStatus, syncRei } from './reisource.ts';
import { karyawanEnabled, karyawanStatus, menungguAkun, syncKaryawan, usernameNip } from './karyawansource.ts';
import { csDariKaryawan } from './karyawancs.ts';
import { STATUS_LATIH, cleanLabel, cocokkanLatih, daftarLatih, labelDariJawaban, simpanLatih, unduhLatih } from './airlatih.ts';
import { airReadById, keepAirRead, readAirFrame } from './airvision.ts';
import { antreMeterai, kuotaMeterai, meteraiEnabled, ulangiMeterai, webhookMeterai, webhookSah } from './meterai.ts';
import { cleanOwnership, createDocument, docUrl, kepemilikanContent, loadDocument, parseDocSlug, pembelianContent, persetujuanContent } from './documents.ts';
import { hargaJual, hargaJualStatus, hargaWajar } from './hargajual.ts';

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const bad = (msg: string) => new HttpError(400, msg);
/** Who signed: kept with the document as audit trail (not shown publicly). */
const signer = (req: FastifyRequest) => ({ ip: req.ip, agent: String(req.headers['user-agent'] ?? '') });

/** admin = admin cabang; superadmin = admin pusat, bisa pindah ke cabang mana pun. */
const isAdmin = (role: string) => role === 'admin' || role === 'superadmin';

// ---------- Edge authentication ----------
// Two kinds of edge token in the x-agent-token header:
//  - the counter's own agent token (link / QR setup, one edge per counter), and
//  - an edge login token "edl_…" (edge signed in with a staff account): it follows the counter of the
//    customer tablet paired to that account, so CS app, tablet and edge of one account work together.
const isEdgeLogin = (t: string) => t.startsWith('edl_');
/** Counter (and account) an edge token currently points to. Null counter = account has no tablet yet. */
async function edgeTarget(token: string): Promise<{ counterId: string | null; staff: { id: string; nama: string } | null } | null> {
  if (!token) return null;
  if (!isEdgeLogin(token)) {
    const c = await one('SELECT id FROM counters WHERE agent_token = $1', [token]);
    return c ? { counterId: c.id, staff: null } : null;
  }
  const r = await one(
    `SELECT s.id, s.nama, s.active, t.counter_id FROM edge_logins e JOIN staff s ON s.id = e.staff_id
       LEFT JOIN tablets t ON t.staff_id = s.id WHERE e.token = $1`,
    [token],
  );
  if (!r || !r.active) return null;
  return { counterId: r.counter_id ?? null, staff: { id: r.id, nama: r.nama } };
}
/** Edge sockets signed in per staff account — closed (they reconnect) when the account's tablet moves. */
const edgeSockets = new Map<string, Set<any>>();
function reconnectEdges(staffId: string | null | undefined, why: string) {
  if (!staffId) return;
  for (const ws of edgeSockets.get(staffId) ?? []) ws.close(4005, why);
  publish({ t: 'edge_close', counterId: '-', staffId, why });
}
onBackplane((ev) => {
  if (ev.t !== 'edge_close') return;
  for (const ws of edgeSockets.get(String(ev.staffId)) ?? []) ws.close(4005, String(ev.why ?? 'reconnect'));
});

// Login brute-force guard: shared with the Antrian API's /staff/verify (auth.ts).
function loginCheck(login: string) {
  const min = loginLockedMin(login);
  if (min) throw new HttpError(429, `Terlalu banyak PIN salah — coba lagi dalam ${min} menit`);
}

function staffOf(req: FastifyRequest): StaffSession {
  const h = req.headers.authorization;
  const s = readStaffToken(h?.startsWith('Bearer ') ? h.slice(7) : undefined);
  if (!s) throw new HttpError(401, 'Sesi berakhir, silakan login ulang');
  return s;
}

async function counterForStaff(s: StaffSession, counterId: string) {
  const c = await one('SELECT * FROM counters WHERE id = $1 AND branch_id = $2', [counterId, s.branchId]);
  if (!c) throw new HttpError(404, 'Counter tidak ditemukan');
  return c;
}

async function txForStaff(s: StaffSession, txId: string) {
  const t = await one('SELECT * FROM transactions WHERE id = $1 AND branch_id = $2', [txId, s.branchId]);
  if (!t) throw new HttpError(404, 'Transaksi tidak ditemukan');
  return t;
}

async function itemForStaff(s: StaffSession, itemId: string) {
  const it = await one(
    `SELECT i.*, t.counter_id, t.status, t.step FROM items i JOIN transactions t ON t.id = i.tx_id
      WHERE i.id = $1 AND t.branch_id = $2`,
    [itemId, s.branchId],
  );
  if (!it) throw new HttpError(404, 'Item tidak ditemukan');
  if (it.status !== 'aktif') throw bad('Transaksi sudah tidak aktif');
  return it;
}

/** Counter untuk token tablet: token tablet milik akun CS (tablets.token) atau token tampilan counter (lama). */
async function counterForDisplay(token: string) {
  if (!token) return null;
  return (
    (await one('SELECT c.* FROM tablets t JOIN counters c ON c.id = t.counter_id JOIN staff st ON st.id = t.staff_id WHERE t.token = $1 AND st.active', [token])) ??
    (await one('SELECT * FROM counters WHERE display_token = $1', [token]))
  );
}

async function txForDisplay(token: string, allowed: TxStatus[] = ['aktif']) {
  const c = await counterForDisplay(token);
  if (!c) throw new HttpError(404, 'Tablet tidak dikenal');
  if (!c.active_tx_id) throw bad('Belum ada transaksi aktif');
  const tx = await loadTx(c.active_tx_id);
  if (!tx || !allowed.includes(tx.status)) throw bad('Langkah ini tidak tersedia untuk transaksi ini');
  return { counter: c, tx };
}

/** Accepts a base64 image/PDF from the browser; returns buffer + extension. */
function decodeUpload(b64: string, allowPdf: boolean): { buf: Buffer; ext: string; mime: string } {
  const m = /^data:([\w/+.-]+);base64,(.+)$/.exec(b64 ?? '');
  const buf = Buffer.from(m ? m[2] : String(b64 ?? ''), 'base64');
  if (buf.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return { buf, ext: 'jpg', mime: 'image/jpeg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { buf, ext: 'png', mime: 'image/png' };
  if (allowPdf && buf.subarray(0, 5).toString() === '%PDF-') return { buf, ext: 'pdf', mime: 'application/pdf' };
  throw bad(allowPdf ? 'File harus JPG, PNG, atau PDF' : 'File harus JPG atau PNG');
}

/** Keeps the full-resolution device-camera photo (folder mentah/, up to 4K, compressed JPEG, private). */
async function simpanMentah(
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
async function simpanMentahKtp(s: StaffSession, img: { buf: Buffer; ext: string }, counterId: string, ktpPath: string) {
  const id = await simpanMentah(s, img, { counterId, jenis: 'identitas', ktpPath });
  await q(
    `UPDATE foto_mentah f SET tx_id = t.id FROM transactions t
      WHERE f.id = $1 AND f.tx_id IS NULL AND t.ktp_path = $2`,
    [id, ktpPath],
  );
  return id;
}

const idvRef =(id: string) => id + '|' + sign('idv:' + id);
function parseIdvRef(ref: string): string | null {
  const i = ref.lastIndexOf('|');
  if (i < 0) return null;
  const id = ref.slice(0, i);
  return verify('idv:' + id, ref.slice(i + 1)) ? id : null;
}

const ktpRef = (path: string) => path + '|' + sign('ktp:' + path);
function parseKtpRef(ref: string): string | null {
  const i = (ref ?? '').lastIndexOf('|');
  if (i < 0) return null;
  const path = ref.slice(0, i);
  return verify('ktp:' + path, ref.slice(i + 1)) && path.startsWith('ktp/') ? path : null;
}

/** After the final signature: send nota & laporan links over WhatsApp (if a gateway is set). */
/** Money paid out (jual), bars handed over (beli) or check finished (cek): the final WhatsApp may go out. */
const isFinal = (tx: Transaction) => tx.status === 'lunas' || tx.status === 'dicek' || (tx.jenis === 'beli' && tx.status === 'dibayar');

/** Final message of a transaction: dana terkirim (jual), beli selesai (beli LM) or the result (Cek Emas). */
const finalKind = (tx: Transaction): WaKind => (tx.jenis === 'beli' ? 'beli_selesai' : tx.jenis === 'cek' ? 'hasil_cek' : 'dana_terkirim');

/** Automatic WhatsApp (gateway configured, valid number). Final messages mark the nota as sent. */
async function autoWhatsApp(txId: string, kind?: WaKind) {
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

const phaseCols = (p: Phase) => (p === 'awal' ? 'awal' : 'val');
const parsePhase = (v: unknown): Phase => {
  if (v !== 'awal' && v !== 'validasi') throw bad('phase harus awal/validasi');
  return v;
};

async function nextTxNo(): Promise<string> {
  const year = new Date().getFullYear();
  const r = await one<{ last: number }>(
    `INSERT INTO doc_sequences (year, last) VALUES ($1, 1)
     ON CONFLICT (year) DO UPDATE SET last = doc_sequences.last + 1 RETURNING last`,
    [year],
  );
  return `RE/${year}/${String(r!.last).padStart(5, '0')}`;
}

/** Cek Emas carries no price at all, so none can reach the tablet, the result page or WhatsApp. */
const TANPA_HARGA: { hargaMurni: number; hargaTabel: PriceTable | null } = { hargaMurni: 0, hargaTabel: null };

/**
 * Official price list of a branch, to freeze into a transaction. With api-harga configured there is no
 * silent fallback to the old kadar x harga murni formula. `opsional`: beli LM does not need it.
 */
async function hargaCabang(branchId: string, opsional = false): Promise<typeof TANPA_HARGA> {
  const branch = await one('SELECT harga_murni, harga_wilayah_karat, harga_wilayah_beli FROM branches WHERE id = $1', [branchId]);
  const hargaTabel = hargaApiEnabled() ? branchTable(branch) : null;
  if (!opsional) {
    if (hargaApiEnabled() && !hargaTabel) throw bad('Harga emas dari api-harga belum tersedia untuk wilayah cabang ini — cek koneksi server / pengaturan wilayah');
    if (!hargaTabel && !branch.harga_murni) throw bad('Harga emas hari ini belum diatur admin');
  }
  return { hargaTabel, hargaMurni: hargaTabel ? hargaTabel.karat['K24*'] : (branch.harga_murni ?? 0) };
}

/** Why the transaction did not go through: a code from ALASAN_BATAL, and a note (required for "Lainnya"). */
function cleanAlasan(jenis: TxJenis, body: unknown, petugas: boolean) {
  const b = (body ?? {}) as { alasanKode?: string; catatan?: string };
  const a = alasanBatalFor(jenis, petugas).find((x) => x.kode === b.alasanKode);
  if (!a) throw bad('Pilih alasan tidak jadi');
  const catatan = String(b.catatan ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || null;
  if (a.kode === ALASAN_LAINNYA && (catatan?.length ?? 0) < 3) throw bad('Tulis alasannya');
  return { kode: a.kode, alasan: a.label, catatan };
}

/** Ends a transaction without a deal. Refused when its status changed in the meantime (e.g. just paid). */
async function batalkan(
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

function stepGuard(tx: Transaction, to: StepKey) {
  const need = (cond: boolean, msg: string) => {
    if (!cond) throw bad(msg);
  };
  if (tx.jenis === 'beli') {
    if (to === 'persetujuan') {
      need(tx.beli.length > 0, 'Tambahkan minimal 1 keping logam mulia');
      for (const b of tx.beli) need(!kurangSerial(b), `Keping ${b.no} (${b.nama}): nomor seri belum diisi`);
    }
    if (to === 'pembayaran' || to === 'tanda_terima' || to === 'selesai')
      throw bad('Tahap ini berjalan otomatis: pembeli menandatangani persetujuan → pembayaran dicatat → pembeli menandatangani serah terima');
    return;
  }
  const cek = tx.jenis === 'cek';
  if (to === 'persetujuan' || (cek && to === 'selesai')) {
    need(tx.items.length > 0, 'Tambahkan minimal 1 item');
    for (const it of tx.items) {
      need(it.awal.berat != null, `Item ${it.no}: berat belum ditetapkan`);
      need(it.awal.xrf.length > 0 || !!it.awal.airs?.length, `Item ${it.no}: belum ada hasil XRF / timbangan air`);
      if (!tx.demo) need(!wajibAir(it.jenis) || !!it.awal.airs?.length, `Item ${it.no}: ${it.jenis} (barang solid) wajib diuji timbangan air`);
      need(kadarAcuan(it.awal) != null, `Item ${it.no}: pilih pengukuran yang dipakai untuk ${cek ? 'hasil' : 'harga'} (${labelAcuan(it.awal)})`);
      if (cek) continue; // no price in Cek Emas
      const h = hargaItem(tx, it, it.awal);
      need(h.perGram != null, `Item ${it.no}: belum ada harga (${h.kelas ?? 'kadar di bawah kelas K5 di daftar harga'})`);
    }
  }
  if (cek) return;
  if (to === 'validasi') need(!!tx.approvedAt, 'Pelanggan belum menyetujui estimasi');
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
      need(kadarAcuan(p) != null, `Item ${it.no}: pilih pengukuran yang dipakai untuk harga (${labelAcuan(p)})`);
      const h = hargaItem(tx, it, p);
      need(h.perGram != null, `Item ${it.no}: belum ada harga (${h.kelas ?? 'kadar di bawah kelas K5 di daftar harga'})`);
    }
  }
  if (to === 'headstore' || to === 'pembayaran' || to === 'tanda_terima' || to === 'selesai')
    throw bad('Tahap ini berjalan otomatis: BAST ditandatangani → Head Store memvalidasi → Finance membayar');
}

// ---------- Payout account check (api.co.id Bank Validation) ----------
// Last check per transaction, so finalize does not pay for the same account twice.
type BankCheckEntry = { key: string; result: BankCheck | null; err: BankValError | null; at: number; tries: number; timeouts: number };
const bankChecks = new Map<string, BankCheckEntry>();
const BANK_CHECK_MAX = 6; // per transaction — stops guessing account numbers on a public tablet

async function resolveBankCode(bank: string, bankCode?: string): Promise<string> {
  const known = BANK_CODES[bank];
  if (known) return known;
  const code = String(bankCode ?? '').trim();
  if (!code) throw bad('Pilih bank dari daftar');
  const list = await listBanks().catch(() => []);
  if (list.length && !list.some((b) => b.code === code)) throw bad('Bank tidak dikenal');
  return code;
}

/** Checks the account against the KTP name; result null + err = no verdict from the service. */
async function bankCheckFor(txId: string, bankCode: string, norek: string, name: string): Promise<BankCheckEntry> {
  const key = `${bankCode}|${norek}`;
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
const needsRecheck = (c: BankCheckEntry) => !c.result && c.err?.status === 504 && c.timeouts < 2;
const NO_ANSWER = 'Bank tidak menjawab untuk rekening ini — periksa kembali nomor rekening dan banknya, lalu tekan Cek rekening lagi.';

const MISMATCH = (nama: string) =>
  `Nama pemilik rekening tidak cocok dengan nama di KTP (${nama}). Dana hanya bisa ditransfer ke rekening atas nama Anda sendiri — periksa nomor rekening dan banknya, atau pilih tunai.`;

export async function routes(app: FastifyInstance) {
  app.setErrorHandler((err: any, _req, reply: FastifyReply) => {
    const status = err instanceof HttpError ? err.status : (err.statusCode ?? 500);
    if (status >= 500) app.log.error(err);
    reply.status(status).send({ error: status >= 500 ? 'Terjadi kesalahan server' : err.message });
  });

  // ---------- Auth ----------
  app.post('/api/login', async (req) => {
    const { username, pin } = req.body as { username: string; pin: string };
    // CS from the CRM can also log in with their CRM email.
    const login = String(username ?? '').trim().toLowerCase();
    loginCheck(login);
    const s = await one('SELECT * FROM staff WHERE username = $1 OR (email IS NOT NULL AND lower(email) = $1) ORDER BY username = $1 DESC LIMIT 1', [login]);
    if (s && s.active && !s.pin_hash) throw new HttpError(401, 'PIN belum diatur — minta admin cabang mengatur PIN Anda di Pengaturan');
    if (!s || !s.pin_hash || !checkPin(String(pin ?? ''), s.pin_hash)) {
      loginFailed(login);
      throw new HttpError(401, 'Username atau PIN/password salah');
    }
    loginOk(login);
    if (!s.active)
      throw new HttpError(
        401,
        s.nip
          ? s.role === 'cs'
            ? 'Akun nonaktif (tidak tercatat lagi sebagai Frontliner di data karyawan REI) — hubungi admin'
            : 'Akun nonaktif (tidak tercatat lagi sebagai Head Store / Vice Head di data karyawan REI) — hubungi admin'
          : s.nonaktif_sinkron
            ? 'Akun Head Store cabang ini tidak dipakai lagi — Head Store login dengan akun pribadi (username = NIP)'
            : 'Akun nonaktif (tidak terdaftar lagi di CRM untuk outlet ini) — hubungi admin',
      );
    return { token: issueStaffToken({ sid: s.id, branchId: s.branch_id, nama: s.nama, role: s.role }), role: s.role };
  });

  // Own profile photo: shown on the customer tablet next to "Dilayani oleh".
  app.post('/api/me/foto', async (req) => {
    const s = staffOf(req);
    const { image } = (req.body ?? {}) as { image?: string };
    if (!image) {
      await q('UPDATE staff SET foto_path = NULL WHERE id = $1', [s.sid]);
      await audit(null, s.nama, 'staff.foto', { hapus: true });
      return { foto: null };
    }
    const img = decodeUpload(image, false);
    if (img.buf.length > 8 * 1024 * 1024) throw bad('Foto terlalu besar (maks. 8 MB)');
    const path = await saveFile('staff', img.buf, img.ext);
    await q('UPDATE staff SET foto_path = $1 WHERE id = $2', [path, s.sid]);
    await audit(null, s.nama, 'staff.foto', { path });
    return { foto: fileUrl(path) };
  });

  // Own profile (Profil page, every role). The name follows the employee data (NIP) or the CRM when synced from
  // there, the e-mail follows the CRM: those fields are read-only, a sync would overwrite them.
  const profil = async (sid: string) => {
    const r = await one(
      `SELECT s.nama, s.username, s.email, s.nip, s.jabatan, s.role, s.foto_path, s.crm_cs_id, b.nama AS cabang
         FROM staff s JOIN branches b ON b.id = s.branch_id WHERE s.id = $1`,
      [sid],
    );
    if (!r) throw new HttpError(401, 'Akun tidak ditemukan, silakan login ulang');
    return {
      nama: r.nama as string,
      username: r.username as string,
      email: (r.email as string | null) ?? null,
      nip: (r.nip as string | null) ?? null,
      jabatan: (r.jabatan as string | null) ?? null,
      role: r.role as string,
      cabang: r.cabang as string,
      foto: fileUrl(r.foto_path),
      namaDari: (r.nip ? 'karyawan' : r.crm_cs_id != null ? 'crm' : null) as 'karyawan' | 'crm' | null,
      emailDari: (r.crm_cs_id != null ? 'crm' : null) as 'crm' | null,
    };
  };
  app.get('/api/me/profil', async (req) => profil(staffOf(req).sid));
  app.put('/api/me/profil', async (req) => {
    const s = staffOf(req);
    const b = (req.body ?? {}) as { nama?: string; email?: string | null };
    const p = await profil(s.sid);
    const set: string[] = [];
    const val: unknown[] = [s.sid];
    if (b.nama !== undefined) {
      const nama = String(b.nama).trim().replace(/\s+/g, ' ').toUpperCase();
      if (nama !== p.nama) {
        if (p.namaDari) throw bad(p.namaDari === 'karyawan' ? 'Nama mengikuti data karyawan REI — ubah lewat HR' : 'Nama mengikuti data CRM — ubah di CRM');
        if (nama.length < 2 || nama.length > 80) throw bad('Nama 2–80 huruf');
        val.push(nama);
        set.push(`nama = $${val.length}`);
      }
    }
    if (b.email !== undefined) {
      const email = String(b.email ?? '').trim().toLowerCase() || null;
      if (email !== p.email) {
        if (p.emailDari) throw bad('Email mengikuti data CRM — ubah di CRM');
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('Format email tidak valid');
        // the e-mail also works as a login name: never one another account uses
        if (email && (await one('SELECT 1 FROM staff WHERE id <> $1 AND (lower(email) = $2 OR username = $2)', [s.sid, email]))) throw bad('Email sudah dipakai akun lain');
        val.push(email);
        set.push(`email = $${val.length}`);
      }
    }
    if (set.length) {
      await q(`UPDATE staff SET ${set.join(', ')} WHERE id = $1`, val);
      await audit(null, s.nama, 'staff.profil', { nama: b.nama, email: b.email });
    }
    const baru = await profil(s.sid);
    // the name rides in the session token: a fresh one with the same expiry
    const sisaJam = Math.max(0.1, (s.exp - Date.now()) / 3600_000);
    const token = baru.nama !== s.nama ? issueStaffToken({ sid: s.sid, branchId: s.branchId, nama: baru.nama, role: s.role }, sisaJam) : undefined;
    return { ...baru, token };
  });
  app.put('/api/me/pin', async (req) => {
    const s = staffOf(req);
    const { lama, baru } = (req.body ?? {}) as { lama?: string; baru?: string };
    const r = await one('SELECT pin_hash, demo FROM staff WHERE id = $1', [s.sid]);
    if (!r) throw new HttpError(401, 'Akun tidak ditemukan, silakan login ulang');
    if (r.demo) throw bad('PIN akun demo tidak bisa diubah');
    if (!r.pin_hash || !checkPin(String(lama ?? ''), r.pin_hash)) throw bad('PIN lama salah');
    if (!/^\d{6}$/.test(String(baru ?? ''))) throw bad('PIN baru harus 6 angka');
    if (baru === lama) throw bad('PIN baru sama dengan PIN lama');
    await q('UPDATE staff SET pin_hash = $2 WHERE id = $1', [s.sid, hashPin(String(baru))]);
    await audit(null, s.nama, 'staff.pin', {});
    return { ok: true };
  });

  // CS signs the nota ("Dibayar oleh") after the customer signed, before the Head Store validates.
  app.post('/api/tx/:id/ttd-cs', async (req) => {
    const s = staffOf(req);
    const t = await txForStaff(s, (req.params as { id: string }).id);
    if (t.jenis === 'cek') throw bad('Cek emas tidak memakai tanda tangan CS');
    // Jual: after the customer signed, before the Head Store ("Dibayar oleh"). Beli: once the payment is recorded,
    // when the gold is handed over ("Diterbitkan oleh"), also after the buyer signed the handover.
    const boleh = t.jenis === 'beli' ? ['dibayar', 'lunas'] : ['menunggu_validasi'];
    if (!boleh.includes(t.status))
      throw bad(t.jenis === 'beli' ? 'Nota ditandatangani CS setelah pembayaran dicatat' : 'Nota ditandatangani CS setelah pelanggan menandatangani dan sebelum validasi Head Store');
    if (t.cs_ttd_path) throw bad('Nota sudah ditandatangani CS');
    const img = decodeUpload(String((req.body as any)?.ttd ?? ''), false);
    const path = await saveFile('ttd', img.buf, 'png');
    const r = await q(
      `UPDATE transactions SET cs_ttd_path = $2, cs_ttd_at = now(), cs_ttd_nama = $3 WHERE id = $1 AND status = ANY($4::text[]) AND cs_ttd_path IS NULL RETURNING id`,
      [t.id, path, s.nama, boleh],
    );
    if (!r.length) throw bad('Nota sudah ditandatangani atau tahapnya berubah');
    await audit(t.id, s.nama, 'cs.ttd', { path });
    await publishTx(t.counter_id);
    return { ok: true };
  });

  app.get('/api/me', async (req) => {
    const s = staffOf(req);
    const branch = await one('SELECT id, kode, nama, alamat, harga_murni, harga_updated_at, google_review_url, harga_wilayah_karat, harga_wilayah_beli FROM branches WHERE id = $1', [
      s.branchId,
    ]);
    const counters = await q(`SELECT id, nama, display_token, active_tx_id, scale_roi, air_roi FROM counters WHERE branch_id = $1 ORDER BY ${urutCounter()}`, [
      s.branchId,
    ]);
    return {
      staff: await one('SELECT demo, foto_path FROM staff WHERE id = $1', [s.sid]).then((x) => ({ id: s.sid, nama: s.nama, role: s.role, demo: !!x?.demo, foto: fileUrl(x?.foto_path) })),
      branch: {
        ...branch,
        hargaMurni: branch.harga_murni,
        hargaUpdatedAt: branch.harga_updated_at,
        googleReviewUrl: branch.google_review_url,
        hargaWilayahKarat: branch.harga_wilayah_karat,
        hargaWilayahBeli: branch.harga_wilayah_beli,
        hargaTabel: branchTable(branch),
      },
      harga: hargaStatus(),
      hargaJual: hargaJualStatus(),
      counters: counters.map((c) => ({
        id: c.id,
        nama: c.nama,
        displayToken: c.display_token,
        activeTxId: c.active_tx_id,
        scaleRoi: c.scale_roi,
        airRoi: c.air_roi,
        agentOnline: !!room(c.id).agent || room(c.id).deviceCams.size > 0,
      })),
      scaleOcr: env.aiEnabled,
      waGateway: waEnabled(),
      idv: idvEnabled(),
    };
  });

  app.put('/api/branch/harga', async (req) => {
    const s = staffOf(req);
    if (!isAdmin(s.role)) throw new HttpError(403, 'Hanya admin yang bisa mengubah harga');
    if (hargaApiEnabled()) throw bad('Harga mengikuti api-harga Raja Emas — ubah di sheet harga pusat, atau pilih wilayah cabang');
    const { hargaMurni } = req.body as { hargaMurni: number };
    if (!Number.isInteger(hargaMurni) || hargaMurni < 100_000) throw bad('Harga tidak valid');
    await q('UPDATE branches SET harga_murni = $1, harga_updated_at = now() WHERE id = $2', [hargaMurni, s.branchId]);
    await audit(null, s.nama, 'harga.update', { branchId: s.branchId, hargaMurni });
    return { ok: true };
  });

  // Which price regions this branch uses (IDs are per table: the two tables split regions differently).
  app.put('/api/branch/harga-wilayah', async (req) => {
    const s = staffOf(req);
    if (!isAdmin(s.role)) throw new HttpError(403, 'Khusus admin');
    const b = (req.body ?? {}) as { karat?: string; beli?: string };
    const st = hargaStatus();
    if (!st.wilayah.karat.some((w) => w.id === b.karat)) throw bad('Wilayah tabel Harga per Karat tidak dikenal');
    if (!st.wilayah.beli.some((w) => w.id === b.beli)) throw bad('Wilayah tabel Harga Kami Beli tidak dikenal');
    await q('UPDATE branches SET harga_wilayah_karat = $1, harga_wilayah_beli = $2 WHERE id = $3', [b.karat, b.beli, s.branchId]);
    const t = branchTable({ harga_wilayah_karat: b.karat!, harga_wilayah_beli: b.beli! });
    if (t) await q('UPDATE branches SET harga_murni = $1, harga_updated_at = now() WHERE id = $2', [t.karat['K24*'], s.branchId]);
    await audit(null, s.nama, 'branch.harga_wilayah', { karat: b.karat, beli: b.beli });
    return { ok: true };
  });

  app.put('/api/branch/google-review-url', async (req) => {
    const s = staffOf(req);
    if (!isAdmin(s.role)) throw new HttpError(403, 'Khusus admin');
    const url = String((req.body as any)?.url ?? '').trim();
    if (url && !/^https:\/\/\S+$/.test(url)) throw bad('Link harus diawali https://');
    await q('UPDATE branches SET google_review_url = $1, google_place_id = NULL, google_place_nama = NULL, google_place_alamat = NULL WHERE id = $2', [url || null, s.branchId]);
    await audit(null, s.nama, 'branch.google_review_url', { url });
    return { ok: true };
  });

  // ---------- Admin pusat: link ulasan Google tiap cabang, dicari lewat Google Places (pusatOf: below) ----------
  app.get('/api/admin/ulasan-google', async (req) => {
    await pusatOf(req);
    const cabang = await q<any>(
      `SELECT id, kode, nama, alamat, google_review_url AS url, google_place_id AS "placeId", google_place_nama AS "placeNama", google_place_alamat AS "placeAlamat"
         FROM branches WHERE NOT gudang ORDER BY nama`,
    );
    // a place saved earlier whose name/address does not name this branch's area: shown to admin pusat to fix
    return { aktif: placesEnabled(), cabang: cabang.map((c) => ({ ...c, cocok: c.placeNama ? cocokCabang(c.nama, { nama: c.placeNama, alamat: c.placeAlamat }) : null })) };
  });
  // One branch per call (the page goes through the list), so no request runs for minutes.
  app.post('/api/admin/ulasan-google/:id/cari', async (req) => {
    const s = await pusatOf(req);
    if (!placesEnabled()) throw bad('GOOGLE_PLACES_API_KEY belum diisi di server');
    const { id } = req.params as { id: string };
    const timpa = (req.body as any)?.timpa === true;
    const b = /^[0-9a-f-]{36}$/.test(id)
      ? await one('SELECT id, nama, alamat, google_review_url, google_place_nama, google_place_alamat FROM branches WHERE id = $1', [id])
      : null;
    if (!b) throw new HttpError(404, 'Cabang tidak ditemukan');
    const salahTempat = !!b.google_place_nama && !cocokCabang(b.nama, { nama: b.google_place_nama, alamat: b.google_place_alamat });
    if (b.google_review_url && !timpa && !salahTempat) return { ok: true, dilewati: true };
    const t = await cariTempat(b.nama, b.alamat);
    if ('error' in t) return { ok: false, error: t.error };
    // the same Google place already belongs to another branch: not saved, for admin pusat to check
    const kembar = await one('SELECT nama FROM branches WHERE google_place_id = $1 AND id <> $2', [t.placeId, b.id]);
    if (kembar) return { ok: false, error: `tempat yang sama sudah dipakai ${kembar.nama} (${t.nama})` };
    await q('UPDATE branches SET google_review_url = $2, google_place_id = $3, google_place_nama = $4, google_place_alamat = $5 WHERE id = $1', [
      b.id,
      reviewUrl(t.placeId),
      t.placeId,
      t.nama,
      t.alamat,
    ]);
    await audit(null, s.nama, 'branch.google_review_url', { branchId: b.id, placeId: t.placeId, place: t.nama, otomatis: true });
    return { ok: true, ...t, url: reviewUrl(t.placeId) };
  });

  // ---------- Admin: counters & staff of the admin's branch ----------
  const adminOf = (req: FastifyRequest) => {
    const s = staffOf(req);
    if (!isAdmin(s.role)) throw new HttpError(403, 'Khusus admin');
    return s;
  };

  app.get('/api/admin/overview', async (req) => {
    const s = adminOf(req);
    const counters = await q(`SELECT id, nama, display_token, agent_token, active_tx_id FROM counters WHERE branch_id = $1 ORDER BY ${urutCounter()}`, [s.branchId]);
    const staff = await q(
      `SELECT s.id, s.nama, s.username, s.role, s.email, s.active, s.crm_cs_id, s.crm_synced_at, (s.pin_hash <> '') AS has_pin,
              round(avg(t.rating)::numeric, 2)::float AS rating_avg, count(t.rating)::int AS rating_n
         FROM staff s LEFT JOIN transactions t ON t.staff_id = s.id
        WHERE s.branch_id = $1 GROUP BY s.id ORDER BY s.active DESC, s.nama`,
      [s.branchId],
    );
    const today = await one(
      `SELECT count(*)::int AS n,
              count(*) FILTER (WHERE status IN ('menunggu_validasi','menunggu_pembayaran','dibayar','lunas'))::int AS deal,
              round(avg(rating)::numeric, 2)::float AS rating_avg,
              count(rating)::int AS rating_n,
              count(*) FILTER (WHERE status = 'batal')::int AS batal,
              COALESCE(sum(total) FILTER (WHERE status IN ('menunggu_validasi','menunggu_pembayaran','dibayar','lunas')),0)::bigint AS nilai
         FROM transactions WHERE branch_id = $1 AND created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Jakarta') AT TIME ZONE 'Asia/Jakarta'`,
      [s.branchId],
    );
    return {
      today,
      counters: counters.map((c) => ({
        id: c.id,
        nama: c.nama,
        displayToken: c.display_token,
        agentToken: c.agent_token,
        busy: !!c.active_tx_id,
        agentOnline: !!room(c.id).agent || room(c.id).deviceCams.size > 0,
      })),
      staff,
    };
  });

  /** Body { nama } = satu counter bernama bebas; { jumlah } = beberapa sekaligus, melanjutkan nomor "Counter N". */
  app.post('/api/admin/counters', async (req) => {
    const s = adminOf(req);
    const b = (req.body ?? {}) as { nama?: string; jumlah?: number };
    const nama = String(b.nama ?? '').trim();
    const jumlah = b.jumlah === undefined ? null : Number(b.jumlah);
    if (jumlah === null && !nama) throw bad('Nama counter wajib');
    if (jumlah !== null && (!Number.isInteger(jumlah) || jumlah < 1 || jumlah > 10)) throw bad('Jumlah counter 1–10 sekali tambah');
    const client = await pool.connect();
    const dibuat: { id: string; nama: string }[] = [];
    try {
      await client.query('BEGIN');
      // Kunci cabang supaya dua admin yang menambah bersamaan tidak membuat nama kembar.
      await client.query('SELECT 1 FROM branches WHERE id = $1 FOR UPDATE', [s.branchId]);
      const ada: string[] = (await client.query('SELECT nama FROM counters WHERE branch_id = $1', [s.branchId])).rows.map((r) => r.nama);
      const akhir = Math.max(0, ...ada.map((n) => Number(/^counter\s*(\d{1,4})$/i.exec(n.trim())?.[1] ?? 0)));
      const baru = jumlah === null ? [nama] : Array.from({ length: jumlah }, (_, i) => `Counter ${akhir + i + 1}`);
      if (ada.some((n) => n.trim().toLowerCase() === baru[0].toLowerCase())) throw bad(`${baru[0]} sudah ada di cabang ini`);
      for (const n of baru) {
        const r = await client.query(
          'INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1,$2,$3,$4) RETURNING id, nama',
          [s.branchId, n, randomToken(), randomToken()],
        );
        dibuat.push(r.rows[0]);
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    for (const c of dibuat) await audit(null, s.nama, 'counter.create', c);
    return { id: dibuat[0].id, counters: dibuat };
  });

  app.post('/api/admin/staff', async (req) => {
    const s = adminOf(req);
    const b = req.body as { nama: string; username: string; pin: string; role: string; financeGrup?: string | null; financeCabang?: string[] };
    const username = String(b.username ?? '').trim().toLowerCase();
    if (!b.nama?.trim() || !/^[a-z0-9._-]{3,30}$/.test(username)) throw bad('Nama & username (3–30 huruf/angka) wajib');
    if (!/^\d{6}$/.test(String(b.pin ?? ''))) throw bad('PIN harus 6 digit');
    // finance = finance pusat & superadmin = admin pusat (semua cabang, hanya admin pusat yang membuat);
    // checker = pemeriksa emas keliling, memilih cabang tempat bertugas (semua cabang, jadi hanya admin pusat yang membuat);
    // headstore = kepala toko cabang, memvalidasi transaksi jual sebelum dibayar finance
    const role = ['admin', 'headstore', ...(s.role === 'superadmin' ? ['checker', 'finance', 'superadmin'] : [])].includes(b.role) ? b.role : 'cs';
    const exists = await one('SELECT 1 FROM staff WHERE username = $1', [username]);
    if (exists) throw bad('Username sudah dipakai');
    // Finance: which branches it holds — an existing group, or branches picked here (a group of its own, named after
    // the account). Neither = finance pusat (branches outside any group).
    let grup: string | null = null;
    if (role === 'finance') {
      const cabang = Array.isArray(b.financeCabang) ? b.financeCabang.map(String) : [];
      if (cabang.length) {
        grup = (await simpanGrup(null, { nama: `Finance ${b.nama.trim().toUpperCase()}`, cabang }, s.nama)).id;
      } else if (b.financeGrup) {
        if (!/^[0-9a-f-]{36}$/.test(String(b.financeGrup)) || !(await one('SELECT 1 FROM finance_grup WHERE id = $1', [b.financeGrup]))) throw bad('Grup tidak dikenal');
        grup = String(b.financeGrup);
      }
    }
    await q('INSERT INTO staff (branch_id, nama, username, pin_hash, role, finance_grup_id) VALUES ($1,$2,$3,$4,$5,$6)', [
      s.branchId,
      b.nama.trim().toUpperCase(),
      username,
      hashPin(b.pin),
      role,
      grup,
    ]);
    await audit(null, s.nama, 'staff.create', { username, role, ...(role === 'finance' ? { financeGrup: grup } : {}) });
    return { ok: true };
  });

  // Admin pusat: one Head Store account per branch that has none yet (headstore.<kode>, random 6-digit PIN).
  // The PINs are returned once — the page downloads them as CSV; only their hashes are stored.
  app.post('/api/admin/headstore-accounts', async (req) => {
    const s = adminOf(req);
    if (s.role !== 'superadmin') throw new HttpError(403, 'Khusus admin pusat');
    const branches = await q(
      `SELECT b.id, b.kode, b.nama FROM branches b
        WHERE NOT b.gudang AND NOT EXISTS (SELECT 1 FROM staff x WHERE x.branch_id = b.id AND x.role = 'headstore')
        ORDER BY b.kode`,
    );
    const dibuat: { kode: string; cabang: string; nama: string; username: string; pin: string }[] = [];
    // Personal accounts from the REI employee data (karyawansource.ts) arrive without a PIN: give them one too.
    const tanpaPin = await q(
      `SELECT s.id, s.nama, s.username, b.kode, b.nama AS cabang FROM staff s JOIN branches b ON b.id = s.branch_id
        WHERE s.role = 'headstore' AND s.nip IS NOT NULL AND s.active AND s.pin_hash = '' ORDER BY b.kode, s.nama`,
    );
    for (const p of tanpaPin) {
      const pin = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
      await q("UPDATE staff SET pin_hash = $2 WHERE id = $1 AND pin_hash = ''", [p.id, hashPin(pin)]);
      dibuat.push({ kode: p.kode, cabang: p.cabang, nama: p.nama, username: p.username, pin });
    }
    for (const b of branches) {
      const base = `headstore.${String(b.kode).toLowerCase().replace(/[^a-z0-9._-]/g, '-')}`.slice(0, 30);
      let username = base;
      for (let i = 2; await one('SELECT 1 FROM staff WHERE username = $1', [username]); i++) username = `${base.slice(0, 27)}-${i}`;
      const pin = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
      const nama = `HEAD STORE ${String(b.nama).replace(/^RAJA EMAS\s*-\s*/i, '')}`.toUpperCase().slice(0, 80);
      await q('INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5)', [b.id, nama, username, hashPin(pin), 'headstore']);
      dibuat.push({ kode: b.kode, cabang: b.nama, nama, username, pin });
    }
    await audit(null, s.nama, 'staff.headstore_bulk', { jumlah: dibuat.length, usernames: dibuat.map((d) => d.username) });
    return { dibuat };
  });

  // PIN for a staff member of this branch — needed first for CS synced from the CRM (they arrive without one).
  app.post('/api/admin/staff/:id/pin', async (req) => {
    const s = adminOf(req);
    const { id } = req.params as { id: string };
    const pin = String((req.body as any)?.pin ?? '');
    if (!/^\d{6}$/.test(pin)) throw bad('PIN harus 6 digit');
    // Akun admin pusat dan checker (bisa bekerja di semua cabang) hanya bisa diubah oleh admin pusat.
    const r = await one(
      "UPDATE staff SET pin_hash = $1 WHERE id = $2 AND branch_id = $3 AND (role NOT IN ('superadmin', 'checker') OR $4) RETURNING nama, username",
      [hashPin(pin), id, s.branchId, s.role === 'superadmin'],
    );
    if (!r) throw new HttpError(404, 'Petugas tidak ditemukan di cabang ini');
    await audit(null, s.nama, 'staff.pin', { id, username: r.username });
    return { ok: true };
  });

  // Admin pusat: switch an account off (no new login) or on again. CS from the CRM follow the CRM: the next
  // sync would undo it.
  app.post('/api/admin/staff/:id/active', async (req) => {
    const s = adminOf(req);
    const me = await one('SELECT role, active FROM staff WHERE id = $1', [s.sid]);
    if (!me?.active || me.role !== 'superadmin') throw new HttpError(403, 'Khusus admin pusat');
    const { id } = req.params as { id: string };
    const active = (req.body as any)?.active;
    if (typeof active !== 'boolean') throw bad('active harus true atau false');
    if (id === s.sid) throw bad('Akun sendiri tidak bisa dinonaktifkan');
    const p = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT username, crm_cs_id, nip FROM staff WHERE id = $1 AND branch_id = $2', [id, s.branchId]) : null;
    if (!p) throw new HttpError(404, 'Petugas tidak ditemukan di cabang ini');
    if (p.nip) throw bad('Akun ini mengikuti data karyawan REI — ubah datanya di data karyawan');
    if (p.crm_cs_id != null && !csDariKaryawan()) throw bad('CS ini mengikuti CRM — nonaktifkan atau aktifkan di CRM');
    // An admin choice: the employee sync no longer switches this shared account back on or off by itself.
    await q('UPDATE staff SET active = $2, nonaktif_sinkron = false WHERE id = $1', [id, active]);
    await audit(null, s.nama, active ? 'staff.aktif' : 'staff.nonaktif', { id, username: p.username });
    return { ok: true };
  });

  // ---------- Admin pusat: Finance groups (finance_grup) ----------
  // A group is a free set of branches; its finance accounts see and pay only those branches' transactions.
  app.get('/api/admin/finance-grup', async (req) => {
    await pusatOf(req);
    const [grup, cabang, finance] = await Promise.all([
      q(`SELECT g.id, g.nama, COALESCE(array_agg(c.branch_id ORDER BY c.branch_id) FILTER (WHERE c.branch_id IS NOT NULL), '{}') AS cabang
           FROM finance_grup g LEFT JOIN finance_grup_cabang c ON c.grup_id = g.id GROUP BY g.id ORDER BY g.nama`),
      q(`SELECT id, kode, nama, kota FROM branches WHERE NOT gudang ORDER BY nama`),
      q(`SELECT id, nama, username, active, finance_grup_id AS grup FROM staff WHERE role = 'finance' ORDER BY nama`),
    ]);
    return { grup, cabang, finance };
  });
  const simpanGrup = async (id: string | null, body: any, oleh: string) => {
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
  app.post('/api/admin/finance-grup', async (req) => simpanGrup(null, req.body, (await pusatOf(req)).nama));
  app.put('/api/admin/finance-grup/:id', async (req) => {
    const s = await pusatOf(req);
    const { id } = req.params as { id: string };
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, 'Grup tidak ditemukan');
    return simpanGrup(id, req.body, s.nama);
  });
  app.delete('/api/admin/finance-grup/:id', async (req) => {
    const s = await pusatOf(req);
    const { id } = req.params as { id: string };
    const g = /^[0-9a-f-]{36}$/.test(id) ? await one('DELETE FROM finance_grup WHERE id = $1 RETURNING nama', [id]) : null;
    if (!g) throw new HttpError(404, 'Grup tidak ditemukan');
    await audit(null, s.nama, 'finance_grup.hapus', { id, nama: g.nama });
    return { ok: true };
  });
  // Which group a finance account works for; null = finance pusat (all branches).
  app.post('/api/admin/staff/:id/finance-grup', async (req) => {
    const s = await pusatOf(req);
    const { id } = req.params as { id: string };
    const grup = (req.body as any)?.grup ?? null;
    if (grup !== null && (typeof grup !== 'string' || !/^[0-9a-f-]{36}$/.test(grup) || !(await one('SELECT 1 FROM finance_grup WHERE id = $1', [grup]))))
      throw bad('Grup tidak dikenal');
    const r = /^[0-9a-f-]{36}$/.test(id)
      ? await one(`UPDATE staff SET finance_grup_id = $2 WHERE id = $1 AND role = 'finance' RETURNING username`, [id, grup])
      : null;
    if (!r) throw new HttpError(404, 'Akun finance tidak ditemukan');
    await audit(null, s.nama, 'staff.finance_grup', { id, username: r.username, grup });
    return { ok: true };
  });

  // ---------- Admin pusat: promos shown on the customer tablet after a finished transaction ----------
  const promoRow = (r: any) => ({
    id: r.id,
    judul: r.judul,
    teks: r.teks,
    gambarUrl: fileUrl(r.gambar_path),
    tautan: r.tautan,
    mulai: r.mulai ? String(r.mulai instanceof Date ? r.mulai.toISOString() : r.mulai).slice(0, 10) : null,
    selesai: r.selesai ? String(r.selesai instanceof Date ? r.selesai.toISOString() : r.selesai).slice(0, 10) : null,
    durasi: r.durasi,
    aktif: r.aktif,
    cabang: r.cabang_ids as string[],
    tempat: r.tempat,
  });
  // tempat: 'selesai' = after a finished transaction; 'tunggu' = full screen while the Head Store validates.
  const TEMPAT_PROMO = ['selesai', 'tunggu'];
  app.get('/api/admin/promo', async (req) => {
    await pusatOf(req);
    const tempat = TEMPAT_PROMO.includes(String((req.query as any)?.tempat)) ? String((req.query as any).tempat) : 'selesai';
    const [promo, cabang] = await Promise.all([q('SELECT * FROM promo WHERE tempat = $1 ORDER BY aktif DESC, created_at DESC', [tempat]), q('SELECT id, kode, nama, kota FROM branches WHERE NOT gudang ORDER BY nama')]);
    return { promo: promo.map(promoRow), cabang };
  });
  const simpanPromo = async (id: string | null, b: any, oleh: string) => {
    const judul = String(b?.judul ?? '').trim().slice(0, 80);
    if (judul.length < 3) throw bad('Judul promo wajib');
    const tempat = TEMPAT_PROMO.includes(String(b?.tempat ?? 'selesai')) ? String(b?.tempat ?? 'selesai') : null;
    if (!tempat) throw bad('Tempat tampil tidak dikenal');
    const teks = String(b?.teks ?? '').trim().slice(0, 300) || null;
    const tautan = String(b?.tautan ?? '').trim() || null;
    if (tautan && !/^https?:\/\/[^\s]{3,500}$/.test(tautan)) throw bad('Tautan harus diawali http:// atau https://');
    const tgl = (v: unknown) => {
      const x = String(v ?? '').trim();
      if (!x) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(x)) throw bad('Tanggal tidak valid');
      return x;
    };
    const mulai = tgl(b?.mulai);
    const selesai = tgl(b?.selesai);
    if (mulai && selesai && selesai < mulai) throw bad('Tanggal selesai sebelum tanggal mulai');
    const durasi = Math.round(Number(b?.durasi ?? 8));
    if (!(durasi >= 3 && durasi <= 60)) throw bad('Durasi 3–60 detik');
    const cabang: string[] = Array.isArray(b?.cabang) ? [...new Set<string>(b.cabang.map(String))] : [];
    if (cabang.some((x) => !/^[0-9a-f-]{36}$/.test(x))) throw bad('Cabang tidak dikenal');
    let gambar: string | null | undefined; // undefined = unchanged
    if (b?.gambar === null || b?.gambar === '') gambar = null;
    else if (typeof b?.gambar === 'string') {
      const img = decodeUpload(b.gambar, false);
      if (img.buf.length > 8 * 1024 * 1024) throw bad('Gambar terlalu besar (maks. 8 MB)');
      gambar = await saveFile('promo', img.buf, img.ext);
    }
    if (!gambar && gambar !== null && !id) throw bad('Gambar promo wajib');
    const vals = [judul, teks, tautan, mulai, selesai, durasi, b?.aktif !== false, cabang, tempat];
    const r = id
      ? await one(
          `UPDATE promo SET judul=$2, teks=$3, tautan=$4, mulai=$5, selesai=$6, durasi=$7, aktif=$8, cabang_ids=$9, tempat=$10,
                  gambar_path = CASE WHEN $11 THEN $12 ELSE gambar_path END WHERE id = $1 RETURNING *`,
          [id, ...vals, gambar !== undefined, gambar ?? null],
        )
      : await one(
          `INSERT INTO promo (judul, teks, tautan, mulai, selesai, durasi, aktif, cabang_ids, tempat, gambar_path) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
          [...vals, gambar],
        );
    if (!r) throw new HttpError(404, 'Promo tidak ditemukan');
    if (!r.gambar_path) throw bad('Gambar promo wajib');
    await audit(null, oleh, id ? 'promo.ubah' : 'promo.buat', { id: r.id, judul, aktif: r.aktif, tempat });
    return promoRow(r);
  };
  const promoBody = { bodyLimit: 12 * 1024 * 1024 };
  app.post('/api/admin/promo', promoBody, async (req) => simpanPromo(null, req.body, (await pusatOf(req)).nama));
  app.put('/api/admin/promo/:id', promoBody, async (req) => {
    const s = await pusatOf(req);
    const { id } = req.params as { id: string };
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, 'Promo tidak ditemukan');
    return simpanPromo(id, req.body, s.nama);
  });
  app.delete('/api/admin/promo/:id', async (req) => {
    const s = await pusatOf(req);
    const { id } = req.params as { id: string };
    const r = /^[0-9a-f-]{36}$/.test(id) ? await one('DELETE FROM promo WHERE id = $1 RETURNING judul', [id]) : null;
    if (!r) throw new HttpError(404, 'Promo tidak ditemukan');
    await audit(null, s.nama, 'promo.hapus', { id, judul: r.judul });
    return { ok: true };
  });

  // ---------- Admin: CS data from the RajaEmas CRM (crmsource.ts) ----------
  app.get('/api/admin/crm-staff', async (req) => crmStaffStatus(adminOf(req).branchId));

  // Links are made automatically by the sync; this corrects a wrong pairing (admin pusat only).
  app.put('/api/admin/crm-staff/outlet', async (req) => {
    const s = adminOf(req);
    if (s.role !== 'superadmin') throw new HttpError(403, 'Khusus admin pusat');
    if (!crmSourceEnabled()) throw bad('Integrasi CRM belum diatur (CRM_API_URL / CRM_API_KEY)');
    const outletId = Number((req.body as any)?.outletId);
    if (!Number.isInteger(outletId) || !(await one('SELECT 1 FROM crm_outlets WHERE id = $1', [outletId]))) throw bad('Outlet CRM tidak dikenal');
    const taken = await one('SELECT kode FROM branches WHERE crm_outlet_id = $1 AND id <> $2', [outletId, s.branchId]);
    if (taken) throw bad(`Outlet ini sudah ditautkan ke cabang ${taken.kode}`);
    await q('UPDATE branches SET crm_outlet_id = $1 WHERE id = $2', [outletId, s.branchId]);
    await audit(null, s.nama, 'branch.crm_outlet', { outletId });
    return syncCrmStaff(s.nama);
  });

  // force: past the mass-deactivation guard (crmsource.ts), admin pusat only.
  app.post('/api/admin/crm-staff/sync', async (req) => {
    const s = adminOf(req);
    const force = (req.body as any)?.force === true;
    if (force && s.role !== 'superadmin') throw new HttpError(403, 'Khusus admin pusat');
    return syncCrmStaff(s.nama, { force });
  });

  // ---------- Admin: API keys for the CRM team (docs/CRM-API.md) ----------
  // Admin pusat only: a key can read NIK and phone numbers of every branch.
  const pusatOf = async (req: FastifyRequest) => {
    const s = adminOf(req);
    const me = await one('SELECT role, active FROM staff WHERE id = $1', [s.sid]);
    if (!me?.active || me.role !== 'superadmin') throw new HttpError(403, 'Khusus admin pusat');
    return s;
  };

  // ---------- Admin pusat: Daftar akun — every account, live from the database (replaces the akun-monitor.html file) ----------
  // PINs are stored only as hashes, so the list shows whether an account has one; "Reset PIN" makes a new one and
  // returns it once. CS and Head Store follow the REI employee data (karyawansource.ts): pairing a CRM CS account with
  // a NIP, or creating the account of an employee who waits, is done here.
  const pinAcak = () => {
    let p: string;
    do p = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    while (/^(\d)\1{5}$/.test(p) || '01234567890'.includes(p) || '09876543210'.includes(p));
    return p;
  };
  app.get('/api/admin/akun', async (req) => {
    await pusatOf(req);
    const [akun, karyawan] = await Promise.all([
      q(
        `SELECT s.id, s.nama, s.username, s.role, s.jabatan, s.nip, s.active, s.demo, s.crm_cs_id IS NOT NULL AS dari_crm,
                (s.pin_hash <> '') AS ada_pin, s.nonaktif_sinkron, b.id AS branch_id, b.kode, b.nama AS cabang
           FROM staff s JOIN branches b ON b.id = s.branch_id
          ORDER BY s.role, b.kode, s.nama`,
      ),
      karyawanStatus(),
    ]);
    return {
      csDariKaryawan: csDariKaryawan(),
      sinkron: { ...karyawan.lastSync, menunggu: undefined },
      menunggu: menungguAkun(),
      akun,
    };
  });
  const akunPusat = async (req: FastifyRequest) => {
    const s = await pusatOf(req);
    const { id } = req.params as { id: string };
    const a = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT id, username, role, nip, crm_cs_id, active FROM staff WHERE id = $1', [id]) : null;
    if (!a) throw new HttpError(404, 'Akun tidak ditemukan');
    return { s, a };
  };
  app.post('/api/admin/akun/:id/pin', async (req) => {
    const { s, a } = await akunPusat(req);
    const pin = pinAcak();
    await q('UPDATE staff SET pin_hash = $2 WHERE id = $1', [a.id, hashPin(pin)]);
    await audit(null, s.nama, 'staff.pin', { id: a.id, username: a.username, reset: true });
    return { username: a.username, pin };
  });
  // A CRM CS account is this employee: the account keeps its username, PIN and history and follows the employee data.
  app.post('/api/admin/akun/:id/nip', async (req) => {
    const { s, a } = await akunPusat(req);
    const nip = String((req.body as any)?.nip ?? '').trim();
    if (a.role !== 'cs' || a.nip) throw bad('Hanya akun CS yang belum tertaut ke data karyawan');
    if (!menungguAkun().some((m) => m.nip === nip)) throw bad('NIP tidak ada di daftar karyawan yang menunggu akun');
    if (await one('SELECT 1 FROM staff WHERE nip = $1', [nip])) throw bad('NIP ini sudah punya akun');
    await q('UPDATE staff SET nip = $2 WHERE id = $1', [a.id, nip]);
    await audit(null, s.nama, 'staff.nip', { id: a.id, username: a.username, nip });
    return syncKaryawan(s.nama);
  });
  // An employee who waits (their branch still had unpaired CRM accounts) gets a new account: username = NIP, PIN shown once.
  app.post('/api/admin/akun-karyawan/:nip', async (req) => {
    const s = await pusatOf(req);
    const { nip } = req.params as { nip: string };
    const m = menungguAkun().find((x) => x.nip === nip);
    if (!m) throw bad('NIP tidak ada di daftar karyawan yang menunggu akun');
    if (await one('SELECT 1 FROM staff WHERE nip = $1', [nip])) throw bad('NIP ini sudah punya akun');
    const base = usernameNip(nip) || 'cs';
    let username = base;
    for (let i = 2; await one('SELECT 1 FROM staff WHERE username = $1', [username]); i++) username = `${base.slice(0, 27)}-${i}`;
    const pin = pinAcak();
    await q(`INSERT INTO staff (branch_id, nama, username, pin_hash, role, nip, active) VALUES ($1,$2,$3,$4,'cs',$5,true)`, [m.branchId, m.nama, username, hashPin(pin), nip]);
    await audit(null, s.nama, 'staff.create', { username, role: 'cs', nip });
    await syncKaryawan(s.nama);
    return { username, pin };
  });
  // CRM CS accounts that no employee was paired with: switch off (no login) or on again.
  app.post('/api/admin/akun/:id/active', async (req) => {
    const { s, a } = await akunPusat(req);
    const active = (req.body as any)?.active;
    if (typeof active !== 'boolean') throw bad('active harus true atau false');
    if (a.id === s.sid) throw bad('Akun sendiri tidak bisa dinonaktifkan');
    if (a.nip) throw bad('Akun ini mengikuti data karyawan REI — ubah datanya di data karyawan');
    if (a.crm_cs_id != null && !csDariKaryawan()) throw bad('CS ini mengikuti CRM — nonaktifkan atau aktifkan di CRM');
    await q('UPDATE staff SET active = $2, nonaktif_sinkron = false WHERE id = $1', [a.id, active]);
    await audit(null, s.nama, active ? 'staff.aktif' : 'staff.nonaktif', { id: a.id, username: a.username });
    return { ok: true };
  });

  app.get('/api/admin/api-keys', async (req) => {
    await pusatOf(req);
    return q(
      `SELECT k.id, k.name, k.prefix, k.created_by, k.created_at, k.last_used_at, k.request_count, k.revoked_at,
              b.kode AS branch_kode, b.nama AS branch_nama
         FROM api_keys k LEFT JOIN branches b ON b.id = k.branch_id ORDER BY k.revoked_at NULLS FIRST, k.created_at DESC`,
    );
  });

  app.post('/api/admin/api-keys', async (req) => {
    const s = await pusatOf(req);
    const b = (req.body ?? {}) as { name?: string; branchOnly?: boolean };
    const name = String(b.name ?? '').trim().slice(0, 80);
    if (name.length < 3) throw bad('Nama kunci wajib (mis. "CRM — Tim Marketing")');
    const k = newApiKey();
    const row = await one('INSERT INTO api_keys (name, prefix, key_hash, branch_id, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id', [
      name,
      k.prefix,
      k.hash,
      b.branchOnly ? s.branchId : null,
      s.nama,
    ]);
    await audit(null, s.nama, 'apikey.create', { id: row.id, name, prefix: k.prefix, branchOnly: !!b.branchOnly });
    // The full key is shown once; only its hash is stored.
    return { id: row.id, key: k.key };
  });

  app.post('/api/admin/api-keys/:id/revoke', async (req) => {
    const s = await pusatOf(req);
    const { id } = req.params as { id: string };
    const r = await one('UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING name, prefix', [id]);
    if (!r) throw new HttpError(404, 'Kunci tidak ditemukan atau sudah dicabut');
    await audit(null, s.nama, 'apikey.revoke', { id, ...r });
    return { ok: true };
  });

  // ---------- Admin pusat: branch details from the REI API (reisource.ts) ----------
  app.get('/api/admin/rei-branches', async (req) => {
    await pusatOf(req);
    return reiStatus();
  });

  // reiId null = this branch is not in REI. Either way the sync leaves the choice alone from now on.
  app.put('/api/admin/rei-branches/:branchId', async (req) => {
    const s = await pusatOf(req);
    if (!reiEnabled()) throw bad('Integrasi REI belum diatur (REI_API_KEY)');
    const { branchId } = req.params as { branchId: string };
    const raw = (req.body as any)?.reiId;
    const reiId = raw == null || raw === '' ? null : Number(raw);
    const b = /^[0-9a-f-]{36}$/.test(branchId) ? await one('SELECT kode FROM branches WHERE id = $1', [branchId]) : null;
    if (!b) throw new HttpError(404, 'Cabang tidak ditemukan');
    if (reiId != null) {
      if (!Number.isInteger(reiId) || !(await one('SELECT 1 FROM rei_branches WHERE id = $1', [reiId]))) throw bad('Cabang REI tidak dikenal');
      const taken = await one('SELECT kode FROM branches WHERE rei_branch_id = $1 AND id <> $2', [reiId, branchId]);
      if (taken) throw bad(`Cabang REI ini sudah ditautkan ke ${taken.kode} — lepas dulu di sana`);
    }
    // rei_title: the link follows this shop if REI gives it another id later (reisource.ts).
    await q('UPDATE branches SET rei_branch_id = $1, rei_manual = true, rei_title = (SELECT title FROM rei_branches WHERE id = $1) WHERE id = $2', [reiId, branchId]);
    await audit(null, s.nama, 'branch.rei', { kode: b.kode, reiId });
    return syncRei(s.nama);
  });

  app.post('/api/admin/rei-branches/sync', async (req) => syncRei((await pusatOf(req)).nama));

  // ---------- Admin pusat: Head Store & Vice Head accounts from the REI employee data (karyawansource.ts) ----------
  app.get('/api/admin/karyawan-headstore', async (req) => {
    await pusatOf(req);
    return karyawanStatus();
  });

  // Which branch an employee-data branch name means; branchId null = not a shop. The sync keeps this choice.
  app.put('/api/admin/karyawan-headstore/cabang', async (req) => {
    const s = await pusatOf(req);
    if (!karyawanEnabled()) throw bad('Integrasi data karyawan belum diatur (KARYAWAN_API_KEY)');
    const b = (req.body ?? {}) as { nama?: string; branchId?: string | null };
    const nama = String(b.nama ?? '').trim();
    if (!(await one('SELECT 1 FROM karyawan_cabang WHERE nama = $1', [nama]))) throw new HttpError(404, 'Nama cabang tidak dikenal');
    const branchId = b.branchId ? String(b.branchId) : null;
    const br = branchId && /^[0-9a-f-]{36}$/.test(branchId) ? await one('SELECT kode FROM branches WHERE id = $1 AND NOT gudang', [branchId]) : null;
    if (branchId && !br) throw bad('Cabang tidak dikenal');
    await q('UPDATE karyawan_cabang SET branch_id = $2, manual = true WHERE nama = $1', [nama, branchId]);
    await audit(null, s.nama, 'karyawan.cabang', { nama, kode: br?.kode ?? null });
    return syncKaryawan(s.nama);
  });

  app.post('/api/admin/karyawan-headstore/sync', async (req) => {
    const s = await pusatOf(req);
    return syncKaryawan(s.nama, (req.body as any)?.paksa === true);
  });

  // ---------- Transactions ----------
  // KTP photo: from the tray camera (fromCamera) or an uploaded image. NIK & name are
  // read by AI when available; the file stays private (never under the public /files URL).
  app.post('/api/counters/:cid/ktp', { bodyLimit: 20 * 1024 * 1024 }, async (req) => {
    const s = staffOf(req);
    const { cid } = req.params as { cid: string };
    await counterForStaff(s, cid);
    await tungguMulai(cid);
    const b = (req.body ?? {}) as { image?: string; fromCamera?: boolean; jenis?: string; mentah?: boolean; pratinjau?: boolean };
    // jenis: identity document — 'ktp' (default), 'sim' or 'paspor' (the latter two without Dukcapil)
    const jenis = b.jenis === 'sim' || b.jenis === 'paspor' ? b.jenis : 'ktp';
    const mulai = performance.now();
    let img: { buf: Buffer; ext: string; mime: string };
    if (b.fromCamera) {
      const frame = latestFrame(cid, 'baki');
      if (!frame) throw bad(`Kamera baki tidak mengirim gambar. Unggah foto ${jenis === 'ktp' ? 'KTP' : jenis === 'sim' ? 'SIM' : 'paspor'} sebagai gantinya.`);
      img = { buf: frame, ext: 'jpg', mime: 'image/jpeg' };
    } else {
      img = decodeUpload(b.image ?? '', false);
    }
    const bytesMasuk = img.buf.length;
    let asli: { buf: Buffer; ext: string } | null = null;
    if (b.mentah && !b.fromCamera) {
      // Full-resolution device photo in the same request (older clients; the web console now sends it
      // afterwards to /ktp-mentah): kept as foto mentah; reading and the transaction use the compressed copy.
      asli = img;
      const k = await kompres('ktp', img.buf, img.ext);
      img = { buf: k.buf, ext: k.ext, mime: k.ext === 'png' ? 'image/png' : 'image/jpeg' };
    }
    // Storing and reading run side by side: the reading does not wait for the upload to storage.
    const t0 = performance.now();
    let msSimpan = 0;
    const simpan = saveFile('ktp', img.buf, img.ext).then((p) => ((msSimpan = performance.now() - t0), p));
    const baca = jenis === 'ktp' ? readKtp(img.buf, img.mime as 'image/jpeg' | 'image/png') : readIdDoc(jenis, img.buf, img.mime);
    const [path, read] = await Promise.all([simpan, baca]);
    if (asli) {
      const a = asli;
      void simpanMentahKtp(s, a, cid, path).catch((e) => req.log.warn({ err: e }, 'foto mentah KTP gagal disimpan'));
    }
    req.log.info(
      { ktpMs: { total: Math.round(performance.now() - mulai), simpan: Math.round(msSimpan) }, bytesMasuk, jenis, sumber: read.source },
      'baca identitas',
    );
    // The client that uploaded the photo already shows it: no need to send it back (pratinjau: false).
    const preview = b.pratinjau === false && !b.fromCamera ? undefined : `data:${img.mime};base64,${img.buf.toString('base64')}`;
    return { ref: ktpRef(path), preview, jenis, ...read };
  });

  // Full-resolution device photo of the KTP (foto mentah), sent after the reading copy so CS does not wait for it.
  app.post('/api/counters/:cid/ktp-mentah', { bodyLimit: 20 * 1024 * 1024 }, async (req) => {
    const s = staffOf(req);
    const { cid } = req.params as { cid: string };
    await counterForStaff(s, cid);
    const b = (req.body ?? {}) as { ktpRef?: string; image?: string };
    const ktpPath = parseKtpRef(b.ktpRef ?? '');
    if (!ktpPath) throw bad('Foto KTP tidak dikenal');
    const id = await simpanMentahKtp(s, decodeUpload(b.image ?? '', false), cid, ktpPath);
    return { ok: true, id };
  });

  // Verify NIK + name + date of birth (+ KTP photo) against official population data.
  // A verified identity is reused for 90 days so returning customers are not charged again.
  app.post('/api/counters/:cid/ktp-verify', async (req, reply) => {
    const s = staffOf(req);
    const { cid } = req.params as { cid: string };
    await counterForStaff(s, cid);
    if (!idvEnabled()) throw bad('Verifikasi KTP belum diaktifkan');
    const b = req.body as { ktpRef: string; nik: string; nama: string; tglLahir: string };
    const ktpPath = parseKtpRef(b.ktpRef);
    if (!ktpPath) throw bad('Ambil foto KTP dulu');
    const nik = String(b.nik ?? '').replace(/\D/g, '');
    const nama = String(b.nama ?? '').trim().toUpperCase();
    const dob = cleanDob(b.tglLahir);
    if (nik.length !== 16) throw bad('NIK harus 16 digit');
    if (!nama) throw bad('Nama wajib diisi');
    if (!dob) throw bad('Tanggal lahir wajib diisi');

    // Already verified customer with the same data: no new (paid) verification.
    const known = await one('SELECT * FROM customers WHERE nik = $1 AND verified_at IS NOT NULL', [nik]);
    if (known && known.nama === nama && known.tgl_lahir === dob && known.idv_check_id) {
      return { result: 'verified', referenceNumber: known.idv_reference, cached: true, ref: idvRef(known.idv_check_id), checkedAt: known.verified_at };
    }
    const t0 = performance.now();
    const buf = await readStored(ktpPath);
    const msAmbil = performance.now() - t0;
    try {
      const r = await verifyIdentity({ nik, name: nama, dob, image: buf, mime: ktpPath.endsWith('.png') ? 'image/png' : 'image/jpeg' });
      req.log.info({ idvMs: { total: Math.round(performance.now() - t0), ambilFoto: Math.round(msAmbil) }, result: r.result }, 'verifikasi Dukcapil');
      const row = await one(
        `INSERT INTO idv_checks (nik, name, dob, result, reference_number, message, reject_code, reject_reason, raw, staff_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, created_at`,
        [nik, nama, dob, r.result, r.referenceNumber, r.message, r.rejectCode, r.rejectReason, JSON.stringify(r.raw), s.sid],
      );
      await audit(null, s.nama, 'idv.check', { nik: nik.slice(0, 4) + '…' + nik.slice(-4), result: r.result, ref: r.referenceNumber });
      if (r.result === 'verified') {
        await q(
          `INSERT INTO customers (nik, nama, tgl_lahir, verified_at, idv_reference, idv_check_id)
           VALUES ($1,$2,$3,now(),$4,$5)
           ON CONFLICT (nik) DO UPDATE SET nama = EXCLUDED.nama, tgl_lahir = EXCLUDED.tgl_lahir, verified_at = now(),
             idv_reference = EXCLUDED.idv_reference, idv_check_id = EXCLUDED.idv_check_id, updated_at = now()`,
          [nik, nama, dob, r.referenceNumber, row.id],
        );
      }
      return {
        result: r.result,
        referenceNumber: r.referenceNumber,
        rejectReason: r.rejectReason,
        rejectCode: r.rejectCode,
        cached: false,
        ref: r.result === 'verified' ? idvRef(row.id) : null,
        checkedAt: row.created_at,
      };
    } catch (e) {
      req.log.warn({ idvMs: { total: Math.round(performance.now() - t0) }, err: (e as Error).message }, 'verifikasi Dukcapil gagal');
      if (e instanceof IdvError) return reply.status(e.providerDown ? 503 : e.status >= 400 && e.status < 500 ? 400 : 502).send({ error: e.message, providerDown: e.providerDown });
      throw e;
    }
  });

  // Turn the cameras on for a short while without a transaction (KTP photo).
  // Where the scale's LCD sits in the scale-camera frame (fractions 0..1). Set by CS/admin on the console.
  app.post('/api/counters/:cid/scale-roi', async (req) => {
    const s = staffOf(req);
    const { cid } = req.params as { cid: string };
    await counterForStaff(s, cid);
    const r = (req.body as any)?.roi;
    let roi: { x: number; y: number; w: number; h: number } | null = null;
    if (r) {
      const n = (v: unknown) => Math.round(Math.min(1, Math.max(0, Number(v))) * 10000) / 10000;
      roi = { x: n(r.x), y: n(r.y), w: n(r.w), h: n(r.h) };
      if (![r.x, r.y, r.w, r.h].every((v) => Number.isFinite(Number(v))) || roi.w < 0.03 || roi.h < 0.02 || roi.x + roi.w > 1.001 || roi.y + roi.h > 1.001)
        throw bad('Area layar tidak valid');
    }
    await q('UPDATE counters SET scale_roi = $1 WHERE id = $2', [roi && JSON.stringify(roi), cid]);
    await audit(null, s.nama, 'counter.scale_roi', { counterId: cid, roi });
    void sendScaleRoi(cid).catch(() => {}); // the edge reads the LCD itself: new area applies at once
    return { ok: true, roi };
  });

  // Enlarged LCD area as the reader sees it, to check the area on the console.
  app.get('/api/counters/:cid/scale-roi/preview', async (req, reply) => {
    const s = staffOf(req);
    const { cid } = req.params as { cid: string };
    const c = await counterForStaff(s, cid);
    const frame = latestFrame(cid, 'timbangan');
    if (!frame) throw bad('Kamera timbangan belum mengirim gambar — nyalakan pratinjau kamera dulu');
    return reply.type('image/jpeg').header('cache-control', 'no-store').send(await prepareFrame(frame, c.scale_roi));
  });

  // Same for the water-scale display, read from the water-scale camera ("air") on the edge.
  app.post('/api/counters/:cid/air-roi', async (req) => {
    const s = staffOf(req);
    const { cid } = req.params as { cid: string };
    await counterForStaff(s, cid);
    const r = (req.body as any)?.roi;
    let roi: { x: number; y: number; w: number; h: number } | null = null;
    if (r) {
      const n = (v: unknown) => Math.round(Math.min(1, Math.max(0, Number(v))) * 10000) / 10000;
      roi = { x: n(r.x), y: n(r.y), w: n(r.w), h: n(r.h) };
      if (![r.x, r.y, r.w, r.h].every((v) => Number.isFinite(Number(v))) || roi.w < 0.03 || roi.h < 0.02 || roi.x + roi.w > 1.001 || roi.y + roi.h > 1.001)
        throw bad('Area layar tidak valid');
    }
    await q('UPDATE counters SET air_roi = $1 WHERE id = $2', [roi && JSON.stringify(roi), cid]);
    await audit(null, s.nama, 'counter.air_roi', { counterId: cid, roi });
    void sendAirRoi(cid).catch(() => {});
    return { ok: true, roi };
  });

  app.get('/api/counters/:cid/air-roi/preview', async (req, reply) => {
    const s = staffOf(req);
    const { cid } = req.params as { cid: string };
    const c = await counterForStaff(s, cid);
    const frame = latestFrame(cid, 'air');
    if (!frame) throw bad('Kamera timbangan air belum mengirim gambar — nyalakan pratinjau kamera dulu');
    return reply.type('image/jpeg').header('cache-control', 'no-store').send(await prepareFrame(frame, c.air_roi));
  });

  // AI reads the water-scale display (weight, or the gold content after the test) from its camera. The console asks whenever the display changed.
  const airBusy = new Set<string>();
  app.post('/api/counters/:cid/air-baca', async (req) => {
    const s = staffOf(req);
    const { cid } = req.params as { cid: string };
    const c = await counterForStaff(s, cid);
    const frame = latestFrame(cid, 'air', 5000);
    if (!frame) throw bad('Kamera timbangan air belum mengirim gambar');
    if (airBusy.has(cid)) throw bad('AI masih membaca layar — tunggu sebentar');
    airBusy.add(cid);
    try {
      const { read, jawaban } = await readAirFrame(frame, c.air_roi);
      if (jawaban != null) await simpanLatih(cid, frame, c.air_roi, labelDariJawaban(jawaban));
      return { id: read.note ? null : keepAirRead(cid, frame, read), ...read, foto: `data:image/jpeg;base64,${frame.toString('base64')}` };
    } finally {
      airBusy.delete(cid);
    }
  });

  app.post('/api/counters/:cid/preview', async (req) => {
    const s = staffOf(req);
    const { cid } = req.params as { cid: string };
    await counterForStaff(s, cid);
    const { on } = (req.body ?? {}) as { on?: boolean };
    setPreview(cid, on ? 90 : 0);
    return { ok: true };
  });

  /** A called ticket not yet started at the queue machine: nothing of the customer is taken in before "Mulai layanan". */
  async function tungguMulai(cid: string) {
    const tiket = await tiketBelumDimulai(cid);
    if (tiket) throw bad(`Antrian ${tiket} belum dimulai. Tekan Mulai layanan di aplikasi Antrian dulu, baru isi data pelanggan.`);
  }

  // Queue number typed by CS (queue machine not connected): same as a call from the queue machine.
  app.post('/api/counters/:cid/antrian', async (req) => {
    const s = staffOf(req);
    const { cid } = req.params as { cid: string };
    await counterForStaff(s, cid);
    const ticket = rapikanTiket((req.body as { ticket?: unknown } | null)?.ticket);
    if (!ticket) throw bad('Nomor antrian tidak valid — huruf dan angka saja, contoh A012');
    const call = await panggil(cid, ticket, { source: 'manual' });
    await audit(null, s.nama, 'antrian.manual', { counter: cid, ticket });
    return { call };
  });

  app.post('/api/counters/:cid/antrian/:id/abaikan', async (req) => {
    const s = staffOf(req);
    const { cid, id } = req.params as { cid: string; id: string };
    await counterForStaff(s, cid);
    if (!/^[0-9a-f-]{36}$/i.test(id) || !(await batalPanggil(id, cid))) throw bad('Panggilan sudah tidak menunggu');
    return { ok: true };
  });

  // Customer lookup by NIK (filled by KTP OCR or typed) — verified customers skip verification.
  app.get('/api/customers/:nik', async (req) => {
    staffOf(req);
    // NIK, or the key of a SIM / passport customer (SIM-<no>, PASPOR-<no>)
    const raw = String((req.params as { nik: string }).nik ?? '').toUpperCase();
    const nik = /^(SIM|PASPOR)-[A-Z0-9]{6,16}$/.test(raw) ? raw : raw.replace(/\D/g, '');
    if (!/^(SIM|PASPOR)-/.test(nik) && nik.length !== 16) throw bad('NIK harus 16 digit');
    const c = await one('SELECT * FROM customers WHERE nik = $1', [nik]);
    if (!c) return { found: false };
    return {
      found: true,
      nama: c.nama,
      tglLahir: c.tgl_lahir,
      hp: c.hp,
      alamat: c.alamat ?? null,
      agama: c.agama ?? null,
      kota: c.kota ?? null,
      verified: !!c.verified_at,
      verifiedAt: c.verified_at,
      referenceNumber: c.idv_reference,
      txCount: c.tx_count,
      lastTxAt: c.last_tx_at,
    };
  });

  // The ID photo of a transaction: staff of its branch (console, Head Store, history), finance within its scope,
  // superadmin — the same people who may open the raw photos. Every opening is audited.
  app.get('/api/tx/:id/ktp', async (req, reply) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const t = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT id, branch_id, ktp_path FROM transactions WHERE id = $1', [id]) : null;
    if (!t || !(await fotoMentahBoleh(s, t.branch_id))) throw new HttpError(404, 'Transaksi tidak ditemukan');
    if (!t.ktp_path) throw new HttpError(404, 'Foto identitas tidak ada');
    const buf = await readStored(t.ktp_path);
    await audit(t.id, s.nama, 'ktp.buka', { role: s.role });
    return reply.type(t.ktp_path.endsWith('.png') ? 'image/png' : 'image/jpeg').header('cache-control', 'private, no-store').send(buf);
  });

  app.post('/api/counters/:cid/transactions', async (req) => {
    const s = staffOf(req);
    const { cid } = req.params as { cid: string };
    const c = await counterForStaff(s, cid);
    if (c.active_tx_id) {
      const cur = await one('SELECT status FROM transactions WHERE id = $1', [c.active_tx_id]);
      if (cur?.status === 'aktif') throw bad('Masih ada transaksi aktif di counter ini');
    }
    await tungguMulai(cid);
    const body = req.body as {
      customer: { nama: string; nik: string; hp: string; tglLahir?: string; alamat?: string; agama?: string; kota?: string; idJenis?: string; idNomor?: string; kewarganegaraan?: string };
      ktpRef: string;
      idvRef?: string;
      idvOverride?: string;
      jenis?: string;
    };
    const jenis = body.jenis && (JENIS_TX_PILIHAN as readonly string[]).includes(body.jenis) ? body.jenis : 'jual';
    const demo = !!(await one('SELECT demo FROM staff WHERE id = $1', [s.sid]))?.demo;
    const ktpPath = parseKtpRef(body.ktpRef);
    // Identity document: KTP (NIK + Dukcapil), or SIM / passport — no NIK on those, so no Dukcapil
    // check; the document number becomes the customer key (SIM-<no> / PASPOR-<no>) and the reason
    // is written into the transaction's identity record.
    const idJenis: IdJenis = body.customer?.idJenis === 'sim' || body.customer?.idJenis === 'paspor' ? body.customer.idJenis : 'ktp';
    const docLabel = ID_JENIS_LABEL[idJenis];
    if (!ktpPath && !demo) throw bad(`Foto ${docLabel} wajib diambil dulu`);
    const idNomor = idJenis === 'ktp' ? '' : String(body.customer?.idNomor ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (idJenis === 'sim' && !/^\d{10,16}$/.test(idNomor)) throw bad('Nomor SIM harus 10–16 angka');
    if (idJenis === 'paspor' && !/^[A-Z0-9]{6,12}$/.test(idNomor)) throw bad('Nomor paspor harus 6–12 huruf/angka');
    const kewarganegaraan = idJenis === 'ktp' || idJenis === 'sim' ? 'INDONESIA' : String(body.customer?.kewarganegaraan ?? '').trim().toUpperCase().slice(0, 60);
    if (idJenis === 'paspor' && !kewarganegaraan) throw bad('Kewarganegaraan pemegang paspor wajib diisi');
    // Address as on the card (OCR) or as typed by CS — required, except for demo accounts.
    const alamat = String(body.customer?.alamat ?? '').replace(/\s+/g, ' ').trim().toUpperCase().slice(0, 300);
    if (!demo && alamat.length < 10) throw bad(`Alamat pelanggan wajib diisi (sesuai ${idJenis === 'paspor' ? 'tempat tinggal' : docLabel})`);
    const agama = cleanAgama(body.customer?.agama);
    const kota = String(body.customer?.kota ?? '').replace(/\s+/g, ' ').trim().toUpperCase().slice(0, 80);
    const cust: { nama: string; nik: string; hp: string; tglLahir?: string; alamat?: string; agama?: string; kota?: string; idJenis?: IdJenis; idNomor?: string; kewarganegaraan?: string } = {
      nama: String(body.customer?.nama ?? '').trim().toUpperCase(),
      ...(alamat ? { alamat } : {}),
      ...(agama ? { agama } : {}),
      ...(kota ? { kota } : {}),
      nik: idJenis === 'ktp' ? String(body.customer?.nik ?? '').replace(/\D/g, '') : idKey(idJenis, idNomor),
      hp: String(body.customer?.hp ?? '').replace(/[^\d+]/g, ''),
      ...(idJenis === 'ktp' ? {} : { idJenis, idNomor, kewarganegaraan }),
    };
    if (!cust.nama) throw bad('Nama pelanggan wajib diisi');
    if (idJenis === 'ktp' && cust.nik.length !== 16) throw bad('NIK harus 16 digit');
    const tglLahir = cleanDob(body.customer?.tglLahir);
    if (idJenis !== 'ktp' && !tglLahir) throw bad('Tanggal lahir wajib diisi');
    let idv: Record<string, unknown> | null = null;
    if (idJenis !== 'ktp') {
      idv = { result: 'override', alasan: `Identitas ${docLabel} — tanpa verifikasi Dukcapil`, by: s.nama, dokumen: idJenis };
    } else if (demo) {
      idv = { result: 'override', alasan: 'Akun demo — tanpa verifikasi', by: s.nama };
    } else if (idvEnabled()) {
      const checkId = parseIdvRef(body.idvRef ?? '');
      const check = checkId ? await one('SELECT * FROM idv_checks WHERE id = $1', [checkId]) : null;
      const known = check ? null : await one('SELECT * FROM customers WHERE nik = $1 AND verified_at IS NOT NULL', [cust.nik]);
      if (check) {
        if (check.result !== 'verified' || check.nik !== cust.nik || check.name !== cust.nama || check.dob !== tglLahir)
          throw bad('Data pelanggan berbeda dengan data yang diverifikasi. Verifikasi ulang.');
        idv = { result: 'verified', referenceNumber: check.reference_number, checkedAt: check.created_at };
      } else if (known && known.nama === cust.nama && known.tgl_lahir === tglLahir) {
        // Returning customer: verified earlier, no new verification needed.
        idv = { result: 'verified', referenceNumber: known.idv_reference, checkedAt: known.verified_at, source: 'pelanggan_terdaftar' };
      } else if (body.idvOverride && String(body.idvOverride).trim().length >= 5) {
        // Only when the verification service is down; reason is required and audited.
        idv = { result: 'override', alasan: String(body.idvOverride).trim().slice(0, 300), by: s.nama };
      } else {
        throw bad('Identitas pelanggan belum diverifikasi ke data kependudukan');
      }
    }
    // Cek Emas: the result is sent over WhatsApp, so a usable number is required.
    if (jenis === 'cek' && !demo && !waNumber(cust.hp)) throw bad('No. WhatsApp pelanggan wajib diisi — hasil Cek Emas dikirim ke sana');
    const harga = jenis === 'cek' ? TANPA_HARGA : await hargaCabang(s.branchId, jenis === 'beli');
    const { hargaTabel } = harga;
    // Buying LM: the sell-price sheet, frozen the same way. The buy-price table is not needed.
    const hj = jenis === 'beli' ? hargaJual() : null;
    if (jenis === 'beli' && !hj) throw bad('Daftar harga jual belum tersedia — cek koneksi server ke Google Sheet harga');
    const no = await nextTxNo();
    const t = await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, ktp_path, idv, jenis, harga_tabel, harga_jual, demo)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [no, s.branchId, cid, s.sid, JSON.stringify({ ...cust, tglLahir: tglLahir ?? undefined }), harga.hargaMurni, ktpPath, idv && JSON.stringify(idv), jenis, hargaTabel && JSON.stringify(hargaTabel), hj && JSON.stringify(hj), demo],
    );
    if (ktpPath) await q('UPDATE foto_mentah SET tx_id = $1 WHERE ktp_path = $2 AND tx_id IS NULL', [t.id, ktpPath]);
    const lama = await one(
      `WITH lama AS (SELECT active_tx_id FROM counters WHERE id = $2 FOR UPDATE)
       UPDATE counters SET active_tx_id = $1 FROM lama WHERE id = $2 RETURNING lama.active_tx_id AS id`,
      [t.id, cid],
    );
    await q(
      `INSERT INTO customers (nik, nama, tgl_lahir, hp, tx_count, last_tx_at, id_jenis, kewarganegaraan, alamat, agama, kota) VALUES ($1,$2,$3,$4,1,now(),$5,$6,$7,$8,$9)
       ON CONFLICT (nik) DO UPDATE SET hp = COALESCE(NULLIF(EXCLUDED.hp, ''), customers.hp),
         alamat = COALESCE(NULLIF(EXCLUDED.alamat, ''), customers.alamat),
         agama = COALESCE(EXCLUDED.agama, customers.agama), kota = COALESCE(EXCLUDED.kota, customers.kota),
         id_jenis = EXCLUDED.id_jenis, kewarganegaraan = COALESCE(EXCLUDED.kewarganegaraan, customers.kewarganegaraan),
         tx_count = customers.tx_count + 1, last_tx_at = now(), updated_at = now(),
         nama = CASE WHEN customers.verified_at IS NULL THEN EXCLUDED.nama ELSE customers.nama END,
         tgl_lahir = CASE WHEN customers.verified_at IS NULL THEN COALESCE(EXCLUDED.tgl_lahir, customers.tgl_lahir) ELSE customers.tgl_lahir END`,
      [cust.nik, cust.nama, tglLahir, cust.hp, idJenis, idJenis === 'ktp' ? null : kewarganegaraan || null, alamat || null, agama, kota || null],
    );
    await audit(t.id, s.nama, 'tx.create', { no, hargaMurni: harga.hargaMurni, jenis, hargaJual: hj && { produk: hj.produk.length, diambil: hj.diambil }, hargaTabel: hargaTabel && { wilayah: hargaTabel.wilayahKarat.nama, diperbarui: hargaTabel.diperbarui } });
    if (idv) await audit(t.id, s.nama, idv.result === 'verified' ? 'idv.verified' : 'idv.override', idv);
    await publishTx(cid);
    await publishUnassigned(cid); // a new customer: the previous one's XRF readings leave the list
    // The previous customer's transaction was done but never closed: the queue machine still has that ticket open.
    if (lama?.id) await catatLayanan('service.finished', lama.id, { diganti: true });
    if (!demo) await layaniPanggilan(cid, t.id);
    await catatLayanan('service.started', t.id);
    return { id: t.id };
  });

  app.post('/api/counters/:cid/close', async (req) => {
    const s = staffOf(req);
    const { cid } = req.params as { cid: string };
    const c = await counterForStaff(s, cid);
    if (c.active_tx_id) {
      const t = await one('SELECT status FROM transactions WHERE id = $1', [c.active_tx_id]);
      if (t?.status === 'aktif') throw bad('Selesaikan atau batalkan transaksi dulu');
    }
    stopWeighing(cid);
    // Only the click that really frees the counter counts: a double click must not call two customers.
    const ditutup = c.active_tx_id && (await one('UPDATE counters SET active_tx_id = NULL WHERE id = $1 AND active_tx_id = $2 RETURNING id', [cid, c.active_tx_id]));
    await publishTx(cid);
    await publishUnassigned(cid);
    if (ditutup) await catatLayanan('service.finished', c.active_tx_id);
    return { ok: true };
  });

  app.get('/api/tx/:id', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    await txForStaff(s, id);
    return loadTx(id);
  });

  // Raw device-camera photos (foto_mentah): branch staff of that branch; finance within its scope; admin pusat all.
  const fotoMentahBoleh = async (s: StaffSession, branchId: string) => {
    if (s.role === 'superadmin') return true;
    if (s.role === 'finance') {
      const { cabang } = await cakupanFinance(s);
      return !cabang || cabang.includes(branchId);
    }
    return s.branchId === branchId;
  };
  app.get('/api/tx/:id/foto-mentah', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const t = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT branch_id FROM transactions WHERE id = $1', [id]) : null;
    if (!t || !(await fotoMentahBoleh(s, t.branch_id))) throw new HttpError(404, 'Transaksi tidak ditemukan');
    const rows = await q(
      `SELECT f.id, f.jenis, f.phase, f.bytes, f.created_at, i.no AS item_no, st.nama AS oleh
         FROM foto_mentah f LEFT JOIN items i ON i.id = f.item_id LEFT JOIN staff st ON st.id = f.staff_id
        WHERE f.tx_id = $1 ORDER BY f.created_at`,
      [id],
    );
    return rows.map((r) => ({ ...r, url: `/api/foto-mentah/${r.id}` }));
  });
  app.get('/api/foto-mentah/:id', async (req, reply) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const f = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT branch_id, path, tx_id FROM foto_mentah WHERE id = $1', [id]) : null;
    if (!f || !(await fotoMentahBoleh(s, f.branch_id))) throw new HttpError(404, 'Foto tidak ditemukan');
    const buf = await readStored(f.path);
    await audit(f.tx_id, s.nama, 'foto_mentah.buka', { id });
    return reply
      .type(f.path.endsWith('.png') ? 'image/png' : 'image/jpeg')
      .header('cache-control', 'private, no-store')
      .header('content-disposition', `inline; filename="foto-asli-${id.slice(0, 8)}.${f.path.endsWith('.png') ? 'png' : 'jpg'}"`)
      .send(buf);
  });

  // History. Branch staff (CS, admin, Head Store, Checker): their branch. Finance: the branches of its group, or
  // every branch (finance pusat), optionally one (?branch=). ?q= searches number/name, ?sebelum= (ISO) pages back.
  app.get('/api/transactions', async (req) => {
    const s = staffOf(req);
    const f = req.query as { q?: string; branch?: string; sebelum?: string; status?: string };
    let cabang: string[] | null = [s.branchId];
    if (s.role === 'finance') {
      cabang = (await cakupanFinance(s)).cabang;
      if (f.branch && /^[0-9a-f-]{36}$/.test(f.branch)) cabang = !cabang || cabang.includes(f.branch) ? [f.branch] : [];
    }
    const sebelum = f.sebelum && !Number.isNaN(Date.parse(f.sebelum)) ? new Date(f.sebelum) : null;
    const status = f.status === 'tidak_berlaku' ? null : f.status && /^[a-z_]{2,30}$/.test(f.status) ? f.status : null;
    const rows = await q(
      `SELECT t.id, t.no, t.status, t.step, t.customer->>'nama' AS nama, t.customer->>'hp' AS hp, t.total, t.created_at, t.rating,
              t.jenis, t.demo, t.google_review, s.nama AS staff, t.batal_kode, t.batal_alasan, t.batal_catatan, t.batal_oleh,
              t.invalid_at, t.invalid_alasan, b.nama AS branch, t.hs_validated_nama, t.paid_by_nama, t.paid_at,
              (SELECT count(*)::int FROM foto_mentah f WHERE f.tx_id = t.id) AS foto_mentah,
              (SELECT count(*)::int FROM tablet_foto f WHERE f.tx_id = t.id) AS foto_tablet,
              (t.ktp_path IS NOT NULL) AS ada_ktp,
              COALESCE((SELECT json_agg(json_build_object('id', d.id, 'kind', d.kind, 'no', d.no) ORDER BY d.signed_at)
                          FROM documents d WHERE d.tx_id = t.id), '[]') AS docs,
              COALESCE((SELECT json_agg(json_build_object('id', i.id, 'no', i.no, 'nama', i.nama) ORDER BY i.no)
                          FROM items i WHERE i.tx_id = t.id AND EXISTS (SELECT 1 FROM xrf_measurements x WHERE x.item_id = i.id AND NOT x.excluded)), '[]') AS xrf
         FROM transactions t JOIN staff s ON s.id = t.staff_id JOIN branches b ON b.id = t.branch_id
        WHERE ($1::uuid[] IS NULL OR t.branch_id = ANY($1))
          AND ($2::text IS NULL OR t.no ILIKE '%' || $2 || '%' OR t.customer->>'nama' ILIKE '%' || $2 || '%')
          AND ($3::timestamptz IS NULL OR t.created_at < $3)
          AND ($4::text IS NULL OR t.status = $4) AND (NOT $5 OR t.invalid_at IS NOT NULL)
        ORDER BY t.created_at DESC LIMIT 100`,
      [cabang, f.q?.trim().slice(0, 60) || null, sebelum, status, f.status === 'tidak_berlaku'],
    );
    return rows.map(({ docs, xrf, ...r }) => ({
      ...r,
      total: r.total == null ? null : Number(r.total),
      notaUrl: notaUrlOf(r.id, r.status),
      hasilUrl: hasilUrlOf(r.id, r.status),
      documents: docs.map((d: any) => ({ kind: d.kind, no: d.no, url: docUrl(d.id) })),
      xrf: xrf.map((i: any) => ({ no: i.no, nama: i.nama, url: `/laporan/${reportSlug(i.id)}` })), // items with an XRF result
    }));
  });

  app.post('/api/tx/:id/step', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    // One read instead of two (remote database): the branch check uses the loaded transaction.
    const tx = await loadTx(id);
    if (!tx || tx.branch.id !== s.branchId) throw new HttpError(404, 'Transaksi tidak ditemukan');
    if (tx.status !== 'aktif') throw bad('Transaksi tidak aktif');
    const t = { counter_id: tx.counter.id };
    const { step } = req.body as { step: StepKey };
    const keys = stepsFor(tx.jenis).map((x) => x.key) as string[];
    if (!keys.includes(step)) throw bad('Langkah tidak dikenal');
    if (keys.indexOf(step) > keys.indexOf(tx.step)) stepGuard(tx, step);
    stopWeighing(t.counter_id);
    if (tx.jenis === 'cek' && step === 'selesai') {
      // Last step of Cek Emas: results are final, the gold goes back, the result goes out over WhatsApp.
      const r = await q(`UPDATE transactions SET step = 'selesai', status = 'dicek', completed_at = now() WHERE id = $1 AND status = 'aktif' RETURNING id`, [id]);
      if (!r.length) throw bad('Transaksi tidak aktif');
      await audit(id, s.nama, 'tx.dicek', { item: tx.items.map((it) => ({ no: it.no, berat: it.awal.berat, kadar: kadarAcuan(it.awal), acuan: labelAcuan(it.awal) })) });
      await publishTx(t.counter_id);
      void autoWhatsApp(id);
      return { ok: true };
    }
    // Step and audit entry in one statement (one round trip to the remote database).
    await q(
      `WITH u AS (UPDATE transactions SET step = $1 WHERE id = $2)
       INSERT INTO audit_log (tx_id, actor, action, data) VALUES ($2, $3, 'tx.step', $4)`,
      [step, id, s.nama, JSON.stringify({ from: tx.step, to: step })],
    );
    await publishTx(t.counter_id);
    return { ok: true };
  });

  app.post('/api/tx/:id/cancel', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const t = await txForStaff(s, id);
    // Beli: the buyer signed but did not pay after all — nothing was handed over yet, so it can still be cancelled.
    const belumBayar = t.jenis === 'beli' && t.status === 'menunggu_pembayaran';
    if (t.status !== 'aktif' && !belumBayar) throw bad('Transaksi tidak aktif');
    const b = await batalkan(t, cleanAlasan(t.jenis, req.body, true), 'petugas', s.nama);
    await audit(id, s.nama, 'tx.cancel', { ...b, alasan: teksPembatalan(b), status: t.status });
    stopWeighing(t.counter_id);
    await publishTx(t.counter_id);
    return { ok: true };
  });

  // Transaction type label (jual / beli; tukar tambah no longer offered) — can be corrected by staff at any time, audited.
  app.post('/api/tx/:id/jenis', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const t = await txForStaff(s, id);
    const jenis = String((req.body as any)?.jenis ?? '');
    if (!(JENIS_TX_PILIHAN as readonly string[]).includes(jenis)) throw bad('Jenis transaksi tidak dikenal');
    // Beli has its own flow and items: switching to or from it only before anything was recorded.
    if ((jenis === 'beli') !== (t.jenis === 'beli')) {
      const n = await one(
        'SELECT (SELECT count(*) FROM items WHERE tx_id = $1)::int + (SELECT count(*) FROM beli_items WHERE tx_id = $1)::int AS n',
        [id],
      );
      if (t.status !== 'aktif' || t.step !== 'welcome' || n.n > 0) throw bad('Jenis beli hanya bisa diubah di tahap sambutan, sebelum ada item');
      if (jenis === 'beli') {
        const hj = hargaJual();
        if (!hj) throw bad('Daftar harga jual belum tersedia');
        await q('UPDATE transactions SET harga_jual = $1 WHERE id = $2', [JSON.stringify(hj), id]);
      }
    }
    // Cek ⇄ jual share the check itself, so the customer may decide to sell after seeing the result:
    // today's price is frozen at that moment. Once the sale went on (or the check is finished) it is fixed.
    let baru: typeof TANPA_HARGA | null = null;
    if ((jenis === 'cek') !== (t.jenis === 'cek')) {
      if (t.status !== 'aktif' || (t.step !== 'welcome' && t.step !== 'cek')) throw bad('Jenis Cek Emas hanya bisa diubah sebelum pemeriksaan selesai');
      if (jenis === 'cek' && !t.demo && !waNumber(t.customer.hp)) throw bad('Nomor WhatsApp pelanggan tidak valid — hasil Cek Emas dikirim ke sana');
      baru = jenis === 'cek' ? TANPA_HARGA : await hargaCabang(t.branch_id, jenis === 'beli');
      await q('UPDATE transactions SET harga_murni = $1, harga_tabel = $2 WHERE id = $3', [baru.hargaMurni, baru.hargaTabel && JSON.stringify(baru.hargaTabel), id]);
    }
    await q('UPDATE transactions SET jenis = $1 WHERE id = $2', [jenis, id]);
    await audit(id, s.nama, 'tx.jenis', { from: t.jenis, to: jenis, hargaMurni: baru?.hargaMurni });
    await publishTx(t.counter_id);
    return { ok: true };
  });

  // Google Maps review: CS marks "diminta" when the link was sent/shown and "sudah" once the customer reviewed.
  app.post('/api/tx/:id/google-review', async (req) => {
    const s = staffOf(req);
    // Recorded by the counter (CS asked the customer); other roles only read it in the history.
    if (!['cs', 'admin', 'superadmin'].includes(s.role)) throw new HttpError(403, 'Status ulasan dicatat oleh CS');
    const { id } = req.params as { id: string };
    const t = await txForStaff(s, id);
    const status = String((req.body as any)?.status ?? '') as GoogleReview;
    if (!(status in GOOGLE_REVIEW_LABEL)) throw bad('Status ulasan tidak dikenal');
    await q(
      `UPDATE transactions SET google_review = $1,
              google_review_requested_at = CASE WHEN $1 = 'belum' THEN NULL ELSE COALESCE(google_review_requested_at, now()) END,
              google_reviewed_at = CASE WHEN $1 = 'sudah' THEN COALESCE(google_reviewed_at, now()) ELSE NULL END
        WHERE id = $2`,
      [status, id],
    );
    await audit(id, s.nama, 'review.google', { from: t.google_review, to: status });
    await publishTx(t.counter_id);
    return { ok: true };
  });

  app.post('/api/tx/:id/paid', { bodyLimit: 12 * 1024 * 1024 }, async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const t = await txForStaff(s, id);
    if (t.status !== 'menunggu_pembayaran') throw bad('Transaksi belum siap dibayar');
    const { bukti, metode, diterima } = (req.body ?? {}) as { bukti?: string; metode?: MetodeBayar; diterima?: number };
    if (t.jenis === 'beli') {
      // The customer pays Raja Emas: cash at the counter, or a transfer (proof required).
      if (metode !== 'tunai' && metode !== 'transfer') throw bad('Pilih metode pembayaran');
      if (metode === 'transfer' && !bukti) throw bad('Unggah bukti transfer dari pembeli');
      const total = Number(t.total);
      let uang: number | null = null;
      if (metode === 'tunai' && diterima != null && diterima !== ('' as any)) {
        uang = Math.round(Number(diterima));
        if (!Number.isFinite(uang) || uang < total) throw bad('Uang tunai yang diterima kurang dari total');
      }
      const f = bukti ? decodeUpload(bukti, true) : null;
      const p = f ? await saveFile('bukti', f.buf, f.ext) : null;
      await q(
        `UPDATE transactions SET status = 'dibayar', step = 'tanda_terima', paid_at = now(), paid_proof_path = $1,
                pembayaran = $2, paid_by = $4, paid_by_nama = $5 WHERE id = $3 AND status = 'menunggu_pembayaran'`,
        [p, JSON.stringify({ metode, diterima: uang }), id, s.sid, s.nama],
      );
      await audit(id, s.nama, 'tx.paid', { bukti: p, metode, total, diterima: uang });
      await publishTx(t.counter_id);
      return { ok: true };
    }
    await payout(t, s, bukti);
    return { ok: true };
  });

  /**
   * Sell flow: Raja Emas paid the seller (transfer with proof, or cash with optional photo). Only after the
   * Head Store validated it. No receipt signature any more: paid = done, and the customer gets WhatsApp.
   */
  async function payout(t: any, s: StaffSession, bukti?: string) {
    const by = s.role === 'finance' ? `${s.nama} (finance)` : s.nama;
    const cash = t.pembayaran?.metode === 'tunai';
    if (!cash && !bukti) throw bad('Unggah bukti transfer');
    const file = bukti ? decodeUpload(bukti, true) : null;
    const buktiPath = file ? await saveFile('bukti', file.buf, file.ext) : null;
    const r = await q(
      `UPDATE transactions SET status = 'lunas', step = 'selesai', paid_at = now(), completed_at = now(), paid_proof_path = $1,
              paid_by = $3, paid_by_nama = $4
        WHERE id = $2 AND status = 'menunggu_pembayaran' RETURNING id`,
      [buktiPath, t.id, s.sid, s.nama],
    );
    if (!r.length) throw bad('Transaksi tidak sedang menunggu pembayaran');
    await audit(t.id, by, 'tx.paid', { bukti: buktiPath, metode: cash ? 'tunai' : 'transfer', oleh: s.nama, role: s.role });
    await publishTx(t.counter_id);
    void autoWhatsApp(t.id);
  }

  // ---------- Finance pusat: payouts of every branch ----------
  const financeOf = (req: FastifyRequest) => {
    const s = staffOf(req);
    if (s.role !== 'finance' && s.role !== 'superadmin') throw new HttpError(403, 'Khusus finance');
    return s;
  };
  /**
   * Branches a finance account may see and pay. In a group (finance_grup): that group's branches. Without a group
   * (finance pusat): every branch except those held by a group that has an active finance account, so a branch
   * assigned to a group's finance is theirs alone. null = everything (admin pusat).
   */
  const cakupanFinance = async (s: StaffSession) => {
    if (s.role !== 'finance') return { grup: null, cabang: null as string[] | null, dipegangGrup: 0 };
    const g = await one(
      `SELECT g.id, g.nama, COALESCE(array_agg(c.branch_id) FILTER (WHERE c.branch_id IS NOT NULL), '{}') AS cabang
         FROM staff s JOIN finance_grup g ON g.id = s.finance_grup_id LEFT JOIN finance_grup_cabang c ON c.grup_id = g.id
        WHERE s.id = $1 GROUP BY g.id`,
      [s.sid],
    );
    if (g) return { grup: { id: g.id as string, nama: g.nama as string }, cabang: g.cabang as string[], dipegangGrup: 0 };
    const r = await one(
      `WITH dipegang AS (
         SELECT c.branch_id FROM finance_grup_cabang c
          WHERE EXISTS (SELECT 1 FROM staff f WHERE f.finance_grup_id = c.grup_id AND f.role = 'finance' AND f.active))
       SELECT COALESCE(array_agg(b.id) FILTER (WHERE b.id NOT IN (SELECT branch_id FROM dipegang)), '{}') AS cabang,
              (SELECT count(*)::int FROM dipegang) AS n
         FROM branches b`,
    );
    return { grup: null, cabang: r.n ? (r.cabang as string[]) : null, dipegangGrup: r.n as number };
  };
  const txFinance = async (s: StaffSession, id: string) => {
    const { cabang } = await cakupanFinance(s);
    const t = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT * FROM transactions WHERE id = $1', [id]) : null;
    if (!t || t.jenis === 'beli' || (cabang && !cabang.includes(t.branch_id))) throw new HttpError(404, 'Transaksi tidak ditemukan');
    return t;
  };

  app.get('/api/finance/tx', async (req) => {
    const fs = financeOf(req);
    const { grup, cabang, dipegangGrup } = await cakupanFinance(fs);
    const f = req.query as { status?: string; branch?: string; q?: string; demo?: string; oleh?: string; sejak?: string };
    const status = ['menunggu_pembayaran', 'dibayar', 'lunas'].includes(f.status ?? '') ? [f.status!] : ['menunggu_pembayaran', 'dibayar', 'lunas'];
    const rows = await q(
      `SELECT t.id, t.no, t.status, t.step, t.jenis, t.total, t.bank, t.pembayaran, t.paid_at, t.received_at, t.created_at, t.demo, t.paid_by, t.paid_by_nama,
              t.hs_validated_at, t.hs_validated_nama, t.paid_proof_path, t.pusat_ttd_at, t.pusat_ttd_nama, t.customer->>'nama' AS nama, t.customer->>'hp' AS hp, b.id AS branch_id, b.nama AS branch, c.nama AS counter,
              s.nama AS staff, (SELECT d.signed_at FROM documents d WHERE d.tx_id = t.id AND d.kind = 'persetujuan') AS signed_at,
              (t.pembayaran->>'metode' = 'tunai' AND c.active_tx_id IS DISTINCT FROM t.id) AS tunai_ditinggal
         FROM transactions t JOIN branches b ON b.id = t.branch_id JOIN counters c ON c.id = t.counter_id JOIN staff s ON s.id = t.staff_id
        WHERE t.jenis <> 'beli' AND t.status = ANY($1::text[])
          -- "Perlu dibayar" is Finance's to-do list: cash is handed over by CS at the counter, so it is left out
          -- there while the counter still serves it (still listed under "Semua" and, once paid, "Selesai").
          -- CS closed the service without recording the cash payout: Finance's to settle.
          AND NOT ($6 AND t.status = 'menunggu_pembayaran' AND t.pembayaran->>'metode' = 'tunai' AND c.active_tx_id IS NOT DISTINCT FROM t.id)
          AND ($2::uuid IS NULL OR t.branch_id = $2) AND ($4 OR NOT t.demo)
          AND ($3::text IS NULL OR t.no ILIKE '%' || $3 || '%' OR t.customer->>'nama' ILIKE '%' || $3 || '%')
          AND ($5::uuid IS NULL OR t.paid_by = $5) AND ($7::uuid[] IS NULL OR t.branch_id = ANY($7))
        ORDER BY (t.status = 'menunggu_pembayaran') DESC, COALESCE(t.paid_at, t.created_at) DESC LIMIT 300`,
      [status, f.branch || null, f.q?.trim() || null, f.demo === '1', /^[0-9a-f-]{36}$/.test(f.oleh ?? '') ? f.oleh : null, f.status === 'menunggu_pembayaran', cabang],
    );
    // Who paid out what: every finance account (also those with nothing yet) + anyone else who recorded a payout.
    const rekap = await q(
      `SELECT s.id, s.nama, s.username, s.role,
              count(t.id)::int AS n, COALESCE(sum(t.total), 0)::bigint AS total,
              count(t.id) FILTER (WHERE t.paid_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Jakarta') AT TIME ZONE 'Asia/Jakarta')::int AS n_hari_ini,
              max(t.paid_at) AS terakhir
         FROM staff s
         LEFT JOIN transactions t ON t.paid_by = s.id AND t.jenis <> 'beli' AND t.status IN ('dibayar','lunas') AND ($1 OR NOT t.demo)
              AND ($2::uuid IS NULL OR t.branch_id = $2) AND ($3::uuid[] IS NULL OR t.branch_id = ANY($3))
        WHERE (s.role = 'finance' AND ($5 OR s.finance_grup_id IS NOT DISTINCT FROM $4)) OR t.id IS NOT NULL
        GROUP BY s.id ORDER BY (s.role = 'finance') DESC, s.nama`,
      [f.demo === '1', f.branch || null, cabang, grup?.id ?? null, fs.role === 'superadmin'],
    );
    const sum = await q(
      `SELECT status, count(*)::int AS n, COALESCE(sum(total),0)::bigint AS total FROM transactions t
        WHERE jenis <> 'beli' AND status IN ('menunggu_pembayaran','dibayar','lunas') AND ($1 OR NOT demo)
          AND NOT (status = 'menunggu_pembayaran' AND pembayaran->>'metode' = 'tunai' AND EXISTS (SELECT 1 FROM counters c WHERE c.active_tx_id = t.id))
          AND ($2::uuid IS NULL OR branch_id = $2) AND ($3::uuid[] IS NULL OR branch_id = ANY($3)) GROUP BY status`,
      [f.demo === '1', f.branch || null, cabang],
    );
    // Demo transactions waiting for a payout while the page hides them: the page says so, so they are not taken for lost.
    const demoPerlu =
      f.demo === '1'
        ? 0
        : (
            await one(
              `SELECT count(*)::int AS n FROM transactions t
                WHERE t.demo AND t.jenis <> 'beli' AND t.status = 'menunggu_pembayaran' AND ($1::uuid[] IS NULL OR t.branch_id = ANY($1))
                  AND NOT (t.pembayaran->>'metode' = 'tunai' AND EXISTS (SELECT 1 FROM counters c WHERE c.active_tx_id = t.id))`,
              [cabang],
            )
          ).n;
    // Transfers that became payable since the page last looked (?sejak=ISO): the page notifies Finance of them.
    const sejak = f.sejak && !Number.isNaN(Date.parse(f.sejak)) ? new Date(f.sejak) : null;
    const baru = sejak
      ? await q(
          `SELECT t.id, t.no, t.total, b.nama AS branch FROM transactions t JOIN branches b ON b.id = t.branch_id
            WHERE t.jenis <> 'beli' AND t.status = 'menunggu_pembayaran' AND t.pembayaran->>'metode' IS DISTINCT FROM 'tunai'
              AND ($1 OR NOT t.demo) AND ($2::uuid[] IS NULL OR t.branch_id = ANY($2))
              AND COALESCE(t.hs_validated_at, t.created_at) > $3
            ORDER BY COALESCE(t.hs_validated_at, t.created_at) LIMIT 20`,
          [f.demo === '1', cabang, sejak],
        )
      : [];
    return {
      grup,
      dipegangGrup,
      now: new Date().toISOString(),
      baru: baru.map((r) => ({ ...r, total: Number(r.total) })),
      demoPerlu,
      ringkasan: Object.fromEntries(sum.map((r) => [r.status, { n: r.n, total: Number(r.total) }])),
      rekap: rekap.map((r) => ({ ...r, total: Number(r.total) })),
      rows: rows.map(({ paid_proof_path, ...r }) => ({ ...r, total: Number(r.total), paidProofUrl: fileUrl(paid_proof_path), notaUrl: notaUrlOf(r.id, r.status) })),
    };
  });

  app.get('/api/finance/branches', async (req) => {
    const { cabang } = await cakupanFinance(financeOf(req));
    return q(`SELECT id, nama FROM branches WHERE $1::uuid[] IS NULL OR id = ANY($1) ORDER BY nama`, [cabang]);
  });

  app.post('/api/finance/tx/:id/paid', { bodyLimit: 12 * 1024 * 1024 }, async (req) => {
    const s = financeOf(req);
    const t = await txFinance(s, (req.params as { id: string }).id);
    if (t.status !== 'menunggu_pembayaran') throw bad('Transaksi tidak sedang menunggu pembayaran');
    await payout(t, s, (req.body as any)?.bukti);
    return { ok: true };
  });

  // "Diketahui Pusat" on the nota: admin pusat or a finance account holding the branch signs once, after the Head
  // Store validated (also after payment). Does not hold the payout.
  app.post('/api/finance/tx/:id/ttd-pusat', { bodyLimit: 2 * 1024 * 1024 }, async (req) => {
    const s = financeOf(req);
    const t = await txFinance(s, (req.params as { id: string }).id);
    if (!t.hs_validated_at || !['menunggu_pembayaran', 'dibayar', 'lunas'].includes(t.status)) throw bad('Nota ditandatangani Pusat setelah Head Store memvalidasi');
    if (t.pusat_ttd_path) throw bad('Nota ini sudah ditandatangani Pusat');
    const ttd = String((req.body as any)?.ttd ?? '');
    if (!ttd) throw bad('Tanda tangan wajib diisi');
    const img = decodeUpload(ttd, false);
    if (img.buf.length > 1024 * 1024) throw bad('Gambar tanda tangan terlalu besar');
    const path = await saveFile('ttd', img.buf, img.ext);
    const r = await q(
      `UPDATE transactions SET pusat_ttd_path = $2, pusat_ttd_nama = $3, pusat_ttd_at = now() WHERE id = $1 AND pusat_ttd_path IS NULL RETURNING id`,
      [t.id, path, s.nama],
    );
    if (!r.length) throw bad('Nota ini sudah ditandatangani Pusat');
    await audit(t.id, `${s.nama} (pusat)`, 'pusat.ttd', { path, role: s.role });
    await publishTx(t.counter_id);
    return { ok: true };
  });

  // Undo a payout recorded by mistake (wrong proof / transfer failed). Sell flow has no receipt signature any
  // more, so a paid (lunas) payout can be undone; the old flow's signed receipts (received_at) cannot.
  app.post('/api/finance/tx/:id/batal-bayar', async (req) => {
    const s = financeOf(req);
    const t = await txFinance(s, (req.params as { id: string }).id);
    if (!['dibayar', 'lunas'].includes(t.status) || !t.paid_at || t.received_at) throw bad('Hanya pembayaran yang belum ditandatangani penjual yang bisa dibatalkan');
    const alasan = String((req.body as any)?.alasan ?? '').trim().slice(0, 200);
    if (alasan.length < 5) throw bad('Tulis alasan pembatalan pembayaran');
    await q(
      `UPDATE transactions SET status = 'menunggu_pembayaran', step = 'pembayaran', paid_at = NULL, completed_at = NULL, paid_proof_path = NULL, paid_by = NULL, paid_by_nama = NULL
        WHERE id = $1 AND status IN ('dibayar', 'lunas') AND received_at IS NULL`,
      [t.id],
    );
    await audit(t.id, `${s.nama} (finance)`, 'tx.unpaid', { alasan, bukti: t.paid_proof_path, sebelumnya: t.paid_by_nama });
    await publishTx(t.counter_id);
    return { ok: true };
  });

  // ---------- Head Store: validates each sell transaction of its branch before Finance pays ----------
  // After the customer signs the BAST the transaction waits here (menunggu_validasi). Validasi → Finance
  // (transfer) or CS (cash) pays; the customer's tablet says the money is on its way. Tolak → batal.
  const headStoreOf = (req: FastifyRequest) => {
    const s = staffOf(req);
    if (s.role !== 'headstore' && !isAdmin(s.role)) throw new HttpError(403, 'Khusus Head Store');
    return s;
  };
  const hsTx = async (s: StaffSession, id: string) => {
    const t = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT * FROM transactions WHERE id = $1 AND branch_id = $2', [id, s.branchId]) : null;
    if (!t || t.jenis === 'beli') throw new HttpError(404, 'Transaksi tidak ditemukan');
    return t;
  };

  app.get('/api/headstore/tx', async (req) => {
    const s = headStoreOf(req);
    const f = req.query as { tab?: string; q?: string; demo?: string };
    const tab = ['perlu', 'divalidasi', 'ditolak'].includes(f.tab ?? '') ? f.tab! : 'perlu';
    // Waiting requests always show, demo ones too (labelled DEMO): a demo account at this branch is waiting for them.
    const demo = tab === 'perlu' || f.demo === '1';
    const where =
      tab === 'perlu'
        ? "t.status = 'menunggu_validasi'"
        : tab === 'divalidasi'
          ? 't.hs_validated_at IS NOT NULL'
          : "t.status = 'batal' AND EXISTS (SELECT 1 FROM audit_log a WHERE a.tx_id = t.id AND a.action = 'hs.tolak')";
    const rows = await q(
      `SELECT t.id, t.no, t.status, t.total, t.bank, t.pembayaran, t.demo, t.created_at, t.hs_validated_at, t.hs_validated_nama, t.paid_at,
              t.customer->>'nama' AS nama, c.nama AS counter, st.nama AS staff,
              (SELECT d.signed_at FROM documents d WHERE d.tx_id = t.id AND d.kind = 'persetujuan') AS signed_at,
              (SELECT count(*) FROM items i WHERE i.tx_id = t.id)::int AS n_item
         FROM transactions t JOIN counters c ON c.id = t.counter_id JOIN staff st ON st.id = t.staff_id
        WHERE t.branch_id = $1 AND t.jenis <> 'beli' AND ${where} AND ($3 OR NOT t.demo)
          AND ($2::text IS NULL OR t.no ILIKE '%' || $2 || '%' OR t.customer->>'nama' ILIKE '%' || $2 || '%')
        ORDER BY ${tab === 'perlu' ? 't.created_at ASC' : 'COALESCE(t.hs_validated_at, t.completed_at, t.created_at) DESC'} LIMIT 200`,
      [s.branchId, f.q?.trim() || null, demo],
    );
    const perlu = await one(
      `SELECT count(*)::int AS n, COALESCE(sum(total), 0)::bigint AS total FROM transactions
        WHERE branch_id = $1 AND jenis <> 'beli' AND status = 'menunggu_validasi'`,
      [s.branchId],
    );
    return { tab, perlu: { n: perlu.n, total: Number(perlu.total) }, rows: rows.map((r) => ({ ...r, total: Number(r.total) })) };
  });

  app.get('/api/headstore/tx/:id', async (req) => {
    const s = headStoreOf(req);
    const t = await hsTx(s, (req.params as { id: string }).id);
    const tx = await loadTx(t.id);
    // Rejected by the Head Store: who, when and why (from the audit log)
    const tolak = await one(`SELECT actor, data, at FROM audit_log WHERE tx_id = $1 AND action = 'hs.tolak' ORDER BY at DESC LIMIT 1`, [t.id]);
    return { ...tx, penolakan: tolak ? { alasan: tolak.data?.alasan ?? null, oleh: String(tolak.actor).replace(/ \(Head Store\)$/, ''), at: tolak.at.toISOString() } : null };
  });

  app.post('/api/headstore/tx/:id/validasi', async (req) => {
    const s = headStoreOf(req);
    const t = await hsTx(s, (req.params as { id: string }).id);
    if (t.status !== 'menunggu_validasi') throw bad('Transaksi tidak sedang menunggu validasi Head Store');
    // Nota signatures in order: customer → CS → Head Store.
    if (!t.cs_ttd_path && !t.demo) throw bad('CS belum menandatangani nota — minta CS menandatangani di konsol dulu');
    const ttd = (req.body as any)?.ttd;
    if (!ttd && !t.demo) throw bad('Tanda tangan Head Store wajib diisi');
    const ttdPath = ttd ? await saveFile('ttd', decodeUpload(ttd, false).buf, 'png') : null;
    const catatan = String((req.body as any)?.catatan ?? '').trim().slice(0, 300) || null;
    const r = await q(
      `UPDATE transactions SET status = 'menunggu_pembayaran', step = 'pembayaran', hs_validated_at = now(), hs_validated_by = $2,
              hs_validated_nama = $3, hs_catatan = $4, hs_ttd_path = $5
        WHERE id = $1 AND status = 'menunggu_validasi' RETURNING id`,
      [t.id, s.sid, s.nama, catatan, ttdPath],
    );
    if (!r.length) throw bad('Transaksi tidak sedang menunggu validasi Head Store');
    await audit(t.id, `${s.nama} (Head Store)`, 'hs.validasi', { catatan, total: Number(t.total), metode: t.pembayaran?.metode ?? null });
    await publishTx(t.counter_id);
    // transfer: the customer may leave — tell them the money is on its way (the tablet promises it)
    if (t.pembayaran?.metode !== 'tunai') void autoWhatsApp(t.id, 'dana_diproses');
    return { ok: true };
  });

  // Void a transaction that was already paid out (or paid in, for beli). Money already moved, so the status stays;
  // nota, letters and the CRM API say it is no longer valid. Head Store of the branch or admin, with a reason.
  app.post('/api/headstore/tx/:id/invalidasi', async (req) => {
    const s = headStoreOf(req);
    const t = /^[0-9a-f-]{36}$/.test((req.params as { id: string }).id)
      ? await one('SELECT * FROM transactions WHERE id = $1 AND branch_id = $2', [(req.params as { id: string }).id, s.branchId])
      : null;
    if (!t) throw new HttpError(404, 'Transaksi tidak ditemukan');
    if (t.invalid_at) throw bad('Transaksi sudah diinvalidasi');
    if (!['dibayar', 'lunas'].includes(t.status))
      throw bad(t.status === 'batal' ? 'Transaksi sudah batal' : 'Transaksi belum selesai — batalkan lewat Tidak jadi / Tolak, bukan invalidasi');
    const alasan = String((req.body as any)?.alasan ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (alasan.length < 10) throw bad('Tulis alasan invalidasi (minimal 10 huruf)');
    const r = await q(
      `UPDATE transactions SET invalid_at = now(), invalid_alasan = $2, invalid_nama = $3 WHERE id = $1 AND invalid_at IS NULL RETURNING id`,
      [t.id, alasan, s.nama],
    );
    if (!r.length) throw bad('Transaksi sudah diinvalidasi');
    await audit(t.id, `${s.nama} (${s.role === 'headstore' ? 'Head Store' : 'admin'})`, 'tx.invalidasi', { alasan, status: t.status, total: Number(t.total ?? 0) });
    await publishTx(t.counter_id);
    return { ok: true };
  });

  app.post('/api/headstore/tx/:id/tolak', async (req) => {
    const s = headStoreOf(req);
    const t = await hsTx(s, (req.params as { id: string }).id);
    if (t.status !== 'menunggu_validasi') throw bad('Transaksi tidak sedang menunggu validasi Head Store');
    const alasan = String((req.body as any)?.alasan ?? '').trim().slice(0, 300);
    if (alasan.length < 5) throw bad('Tulis alasan penolakan');
    await batalkan(t, { ...ALASAN_HEAD_STORE, alasan: ALASAN_HEAD_STORE.label, catatan: alasan }, 'head_store', s.nama);
    await audit(t.id, `${s.nama} (Head Store)`, 'hs.tolak', { alasan });
    await publishTx(t.counter_id);
    return { ok: true };
  });

  // ---------- Checker emas: label termal (jenis, gramasi, kadar) untuk emas yang sudah dibeli cabang ----------
  const checkerOf = (req: FastifyRequest) => {
    const s = staffOf(req);
    if (s.role !== 'checker' && s.role !== 'headstore' && !isAdmin(s.role)) throw new HttpError(403, 'Khusus checker emas');
    return s;
  };

  /**
   * Kode barang for every item of these transactions that has none yet: <cabang>-<YYMMDD>-<NNNN>, the date
   * being the transaction's (WIB) and NNNN the branch's running number for that day. Items in
   * transaction order, then item order, so the numbers follow the counter's work. Unique in the DB.
   */
  async function assignKodeBarang(branchId: string, txIds: string[]) {
    if (!txIds.length) return;
    const todo = await q<{ id: string; hari: string; kode: string }>(
      `SELECT i.id, to_char(COALESCE(t.completed_at, t.created_at) AT TIME ZONE 'Asia/Jakarta', 'YYMMDD') AS hari, b.kode
         FROM items i JOIN transactions t ON t.id = i.tx_id JOIN branches b ON b.id = t.branch_id
        WHERE t.id = ANY($1::uuid[]) AND t.branch_id = $2 AND i.kode_barang IS NULL
        ORDER BY COALESCE(t.completed_at, t.created_at), t.no, i.no`,
      [txIds, branchId],
    );
    for (const it of todo) {
      const seq = await one<{ n: number }>(
        `INSERT INTO kode_barang_seq (branch_id, hari, n) VALUES ($1, $2, 1)
         ON CONFLICT (branch_id, hari) DO UPDATE SET n = kode_barang_seq.n + 1 RETURNING n`,
        [branchId, it.hari],
      );
      const kode = `${String(it.kode).toUpperCase()}-${it.hari}-${String(seq!.n).padStart(4, '0')}`;
      // guarded: a parallel request may have given this item its code already
      await q('UPDATE items SET kode_barang = $1 WHERE id = $2 AND kode_barang IS NULL', [kode, it.id]);
    }
  }

  await mutasiRoutes(app, { assignKodeBarang });

  // Checker dashboard: the check queue, work per day and per branch, where the gold items are.
  // Branch staff: their branch. Admin pusat: every branch (?branch= for one).
  // Checker dashboard scope: own branch; admin pusat (superadmin) all branches, or one it picks.
  const PERAN_CHECKER = ['checker', 'headstore', 'admin', 'superadmin'];
  const cakupanChecker = (req: FastifyRequest) => {
    const s = staffOf(req);
    if (!PERAN_CHECKER.includes(s.role)) throw new HttpError(403, 'Khusus checker');
    const branch = (req.query as { branch?: string }).branch;
    const cabang: string[] | null = s.role !== 'superadmin' ? [s.branchId] : branch && /^[0-9a-f-]{36}$/.test(branch) ? [branch] : null;
    return { s, cabang };
  };
  // Net weight (approximation of finalPhase: the re-weighed value when there is one).
  const BERAT = `GREATEST(0, COALESCE(i.val_berat, i.awal_berat, 0) - CASE WHEN i.val_berat IS NOT NULL THEN i.val_non_emas ELSE i.awal_non_emas END)`;

  app.get('/api/checker/dashboard', async (req) => {
    const { cabang } = cakupanChecker(req);
    const f = req.query as { hari?: string };
    const hari = Math.min(90, Math.max(1, Number(f.hari) || 14));
    const [antrean, perHari, perCabang, posisi, penerimaan] = await Promise.all([
      q(
        `SELECT t.id, t.no, t.status, t.step, t.jenis, t.created_at, t.customer->>'nama' AS nama, c.nama AS counter, s.nama AS cs, b.nama AS branch,
                count(i.id)::int AS item, count(i.id) FILTER (WHERE i.awal_berat IS NOT NULL)::int AS ditimbang
           FROM transactions t JOIN counters c ON c.id = t.counter_id JOIN staff s ON s.id = t.staff_id JOIN branches b ON b.id = t.branch_id
           LEFT JOIN items i ON i.tx_id = t.id
          WHERE t.status IN ('aktif','menunggu_validasi','menunggu_pembayaran') AND t.jenis <> 'beli' AND NOT t.demo
            AND ($1::uuid[] IS NULL OR t.branch_id = ANY($1)) AND t.created_at > now() - interval '2 days'
          GROUP BY t.id, c.nama, s.nama, b.nama ORDER BY t.created_at LIMIT 100`,
        [cabang],
      ),
      q(
        `WITH tx AS (
           SELECT t.id, t.created_at, t.status IN ('dibayar','lunas') AS dibeli, t.total, count(i.id) AS item, COALESCE(sum(${BERAT}), 0) AS berat
             FROM transactions t LEFT JOIN items i ON i.tx_id = t.id
            WHERE t.jenis <> 'beli' AND NOT t.demo AND ($1::uuid[] IS NULL OR t.branch_id = ANY($1))
              AND t.created_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Jakarta') - ($2::int - 1) * interval '1 day') AT TIME ZONE 'Asia/Jakarta'
            GROUP BY t.id)
         SELECT to_char(created_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD') AS hari, count(*)::int AS transaksi,
                count(*) FILTER (WHERE dibeli)::int AS dibeli, sum(item)::int AS item,
                COALESCE(sum(berat) FILTER (WHERE dibeli), 0)::float AS berat, COALESCE(sum(total) FILTER (WHERE dibeli), 0)::bigint AS nilai
           FROM tx GROUP BY 1 ORDER BY 1 DESC`,
        [cabang, hari],
      ),
      q(
        `SELECT b.id, b.nama, count(DISTINCT t.id)::int AS transaksi,
                count(DISTINCT t.id) FILTER (WHERE t.status IN ('dibayar','lunas'))::int AS dibeli, count(i.id)::int AS item,
                COALESCE(sum(${BERAT}) FILTER (WHERE t.status IN ('dibayar','lunas')), 0)::float AS berat
           FROM transactions t JOIN branches b ON b.id = t.branch_id LEFT JOIN items i ON i.tx_id = t.id
          WHERE t.jenis <> 'beli' AND NOT t.demo AND ($1::uuid[] IS NULL OR t.branch_id = ANY($1))
            AND t.created_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Jakarta') - ($2::int - 1) * interval '1 day') AT TIME ZONE 'Asia/Jakarta'
          GROUP BY b.id ORDER BY berat DESC, b.nama LIMIT 200`,
        [cabang, hari],
      ),
      q(
        `SELECT ${POSISI_SQL} AS posisi, count(*)::int AS n, COALESCE(sum(${BERAT}), 0)::float AS berat
           FROM items i JOIN transactions t ON t.id = i.tx_id
          WHERE t.jenis <> 'beli' AND NOT t.demo AND ($1::uuid[] IS NULL OR ${LOKASI_SQL} = ANY($1))
            AND ${POSISI_SQL} IN ('stok','dikirim','bermasalah')
          GROUP BY 1`,
        [cabang],
      ),
      // Receipts at this branch: letters still waiting, then those received within the period, with the
      // re-weighed difference and the items that did not arrive.
      q(
        `SELECT m.id, m.no, m.status, bd.nama AS dari, bk.nama AS ke, m.created_at, m.dibuat_nama, m.diterima_at, m.diterima_nama,
                count(mi.item_id)::int AS n, count(mi.item_id) FILTER (WHERE mi.diterima)::int AS n_diterima,
                count(mi.item_id) FILTER (WHERE mi.diterima = false)::int AS n_tidak,
                COALESCE(sum(mi.berat), 0)::float AS berat,
                COALESCE(sum(COALESCE(mi.berat_terima, mi.berat)) FILTER (WHERE mi.diterima), 0)::float AS berat_terima,
                COALESCE(sum(mi.berat_terima - mi.berat) FILTER (WHERE mi.diterima AND mi.berat_terima IS NOT NULL), 0)::float AS selisih
           FROM mutasi m JOIN branches bd ON bd.id = m.dari_branch_id JOIN branches bk ON bk.id = m.ke_branch_id
           LEFT JOIN mutasi_item mi ON mi.mutasi_id = m.id
          WHERE ($1::uuid[] IS NULL OR m.ke_branch_id = ANY($1))
            AND (m.status = 'dikirim'
                 OR (m.status <> 'batal' AND m.diterima_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Jakarta') - ($2::int - 1) * interval '1 day') AT TIME ZONE 'Asia/Jakarta'))
          GROUP BY m.id, bd.nama, bk.nama
          ORDER BY (m.status = 'dikirim') DESC, COALESCE(m.diterima_at, m.created_at) DESC LIMIT 100`,
        [cabang, hari],
      ),
    ]);
    const mutasiMasuk = await one(
      `SELECT count(*)::int AS n FROM mutasi WHERE status = 'dikirim' AND ($1::uuid[] IS NULL OR ke_branch_id = ANY($1))`,
      [cabang],
    );
    return { hari, semuaCabang: !cabang, antrean, perHari: perHari.map((r) => ({ ...r, nilai: Number(r.nilai) })), perCabang, posisi, penerimaan, mutasiMasuk: mutasiMasuk.n };
  });

  // One day's transactions (from "Pekerjaan per hari"), to open each one.
  app.get('/api/checker/transaksi', async (req) => {
    const { cabang } = cakupanChecker(req);
    const hari = (req.query as { hari?: string }).hari ?? '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(hari)) throw bad('Tanggal tidak valid');
    const rows = await q(
      `SELECT t.id, t.no, t.status, t.jenis, t.created_at, t.customer->>'nama' AS nama, c.nama AS counter, s.nama AS cs, b.nama AS branch,
              t.total, t.invalid_at, count(i.id)::int AS item, COALESCE(sum(${BERAT}), 0)::float AS berat
         FROM transactions t JOIN counters c ON c.id = t.counter_id JOIN staff s ON s.id = t.staff_id JOIN branches b ON b.id = t.branch_id
         LEFT JOIN items i ON i.tx_id = t.id
        WHERE t.jenis <> 'beli' AND NOT t.demo AND ($1::uuid[] IS NULL OR t.branch_id = ANY($1))
          AND (t.created_at AT TIME ZONE 'Asia/Jakarta')::date = $2::date
        GROUP BY t.id, c.nama, s.nama, b.nama ORDER BY t.created_at LIMIT 500`,
      [cabang, hari],
    );
    return rows.map((r) => ({ ...r, total: r.total == null ? null : Number(r.total) }));
  });

  // Transaction detail for the Checker: every item with its measurements and where it is now. The seller's
  // identity, phone and bank account stay out (the Checker only needs the gold).
  app.get('/api/checker/tx/:id', async (req) => {
    const { s } = cakupanChecker(req);
    const { id } = req.params as { id: string };
    const t = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT branch_id, jenis FROM transactions WHERE id = $1', [id]) : null;
    if (!t || t.jenis === 'beli' || (s.role !== 'superadmin' && t.branch_id !== s.branchId)) throw new HttpError(404, 'Transaksi tidak ditemukan');
    const tx = await loadTx(id);
    if (!tx) throw new HttpError(404, 'Transaksi tidak ditemukan');
    await assignKodeBarang(t.branch_id, [id]);
    const pos = await q(
      `SELECT i.id, i.kode_barang, ${POSISI_SQL} AS posisi, bl.nama AS lokasi
         FROM items i JOIN transactions t ON t.id = i.tx_id JOIN branches bl ON bl.id = ${LOKASI_SQL} WHERE i.tx_id = $1`,
      [id],
    );
    const pm = new Map(pos.map((r) => [r.id, r]));
    return {
      ...tx,
      customer: { nama: tx.customer.nama },
      bank: null,
      idv: null,
      items: tx.items.map((it) => ({ ...it, kodeBarang: pm.get(it.id)?.kode_barang ?? it.kodeBarang ?? null, posisi: pm.get(it.id)?.posisi, lokasi: pm.get(it.id)?.lokasi })),
    };
  });

  app.get('/api/checker/items', async (req) => {
    const s = checkerOf(req);
    const f = req.query as { q?: string; status?: string };
    const ids = await q(
      `SELECT t.id FROM transactions t
        WHERE t.branch_id = $1 AND t.jenis <> 'beli' AND t.status IN ('menunggu_pembayaran','dibayar','lunas')
          AND ($2::text IS NULL OR t.no ILIKE '%' || $2 || '%' OR t.customer->>'nama' ILIKE '%' || $2 || '%'
               OR EXISTS (SELECT 1 FROM items i WHERE i.tx_id = t.id AND i.kode_barang ILIKE '%' || $2 || '%'))
        ORDER BY COALESCE(t.completed_at, t.created_at) DESC LIMIT 60`,
      [s.branchId, f.q?.trim() || null],
    );
    await assignKodeBarang(s.branchId, ids.map((r) => r.id));
    const txs = await loadTxMany(ids.map((r) => r.id));
    const printed = await q(
      `SELECT i.id, i.label_printed_at, ${POSISI_SQL} AS posisi, bl.nama AS lokasi
         FROM items i JOIN transactions t ON t.id = i.tx_id JOIN branches bl ON bl.id = ${LOKASI_SQL} WHERE i.tx_id = ANY($1::uuid[])`,
      [ids.map((r) => r.id)],
    );
    const pmap = new Map(printed.map((r) => [r.id, r.label_printed_at?.toISOString() ?? null]));
    const posisi = new Map(printed.map((r) => [r.id, { posisi: r.posisi, lokasi: r.lokasi }]));
    return txs.map((tx) => ({
      id: tx.id,
      no: tx.no,
      status: tx.status,
      tanggal: tx.completedAt ?? tx.createdAt,
      staff: tx.staff.nama,
      branch: tx.branch.nama,
      demo: tx.demo,
      hargaMurni: tx.hargaMurni,
      hargaTabel: tx.hargaTabel,
      jenis: tx.jenis,
      items: tx.items.map((it) => ({ ...it, labelPrintedAt: pmap.get(it.id) ?? null, ...posisi.get(it.id) })),
    }));
  });

  app.post('/api/checker/printed', async (req) => {
    const s = checkerOf(req);
    const itemIds = ((req.body as any)?.itemIds ?? []) as string[];
    if (!Array.isArray(itemIds) || !itemIds.length) throw bad('Tidak ada item');
    const rows = await q(
      `UPDATE items i SET label_printed_at = now() FROM transactions t
        WHERE i.tx_id = t.id AND t.branch_id = $1 AND i.id = ANY($2::uuid[]) RETURNING i.id, i.no, i.tx_id`,
      [s.branchId, itemIds],
    );
    for (const r of rows) await audit(r.tx_id, `${s.nama} (checker)`, 'item.label', { itemId: r.id, no: r.no });
    return { ok: true, n: rows.length };
  });

  app.post('/api/tx/:id/whatsapp', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    await txForStaff(s, id);
    const tx = (await loadTx(id))!;
    const ulasan = (req.body as any)?.jenis === 'ulasan';
    if (!tx.notaUrl && !tx.hasilUrl) throw bad(tx.jenis === 'cek' ? 'Pemeriksaan belum selesai' : 'Nota belum terbit');
    if (ulasan && !tx.branch.googleReviewUrl) throw bad('Link ulasan Google cabang belum diatur di Pengaturan');
    if (!ulasan && !isFinal(tx)) throw bad('Nota dikirim setelah dana dibayarkan');
    const to = waNumber(tx.customer.hp);
    if (!to) throw bad('Nomor HP pelanggan tidak valid');
    const kind: WaKind = ulasan ? 'minta_ulasan' : finalKind(tx);
    const r = await sendWhatsApp(to, waPesan(kind, tx, env.publicWebUrl));
    if (!r.ok) throw bad(r.error ?? 'Gagal mengirim WhatsApp');
    if (ulasan) {
      await q(
        `UPDATE transactions SET google_review = 'diminta', google_review_requested_at = COALESCE(google_review_requested_at, now())
          WHERE id = $1 AND google_review = 'belum'`,
        [id],
      );
    } else await q('UPDATE transactions SET wa_sent_at = now() WHERE id = $1', [id]);
    await audit(id, s.nama, 'tx.whatsapp', { to, kind, refId: r.refId });
    await publishTx(tx.counter.id);
    return { ok: true };
  });

  // ---------- Items ----------
  app.post('/api/tx/:id/items', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const t = await txForStaff(s, id);
    if (t.status !== 'aktif') throw bad('Transaksi tidak aktif');
    if (t.jenis === 'beli') throw bad('Transaksi beli memakai daftar logam mulia, bukan item emas');
    const { jenis, nama } = (req.body ?? {}) as { jenis?: string; nama?: string };
    const n = await one('SELECT COALESCE(MAX(no),0)+1 AS no FROM items WHERE tx_id = $1', [id]);
    const code = crypto.randomBytes(3).toString('hex').toUpperCase();
    const it = await one(
      `INSERT INTO items (tx_id, no, jenis, nama, report_code) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [id, n.no, jenis || 'Perhiasan', nama || 'Perhiasan', code],
    );
    await audit(id, s.nama, 'item.add', { itemId: it.id, no: n.no });
    await publishTx(t.counter_id);
    return { id: it.id };
  });

  app.patch('/api/items/:id', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    const b = req.body as Record<string, unknown>;
    const allowed: Record<string, string> = {
      jenis: 'jenis',
      nama: 'nama',
      kondisi: 'kondisi',
      awalNonEmas: 'awal_non_emas',
      validasiNonEmas: 'val_non_emas',
      produkLm: 'produk_lm',
    };
    const sets: string[] = [];
    const vals: unknown[] = [];
    for (const [k, col] of Object.entries(allowed)) {
      if (k in b) {
        let v = b[k];
        if (col.endsWith('non_emas')) {
          v = Number(v);
          if (!Number.isFinite(v as number) || (v as number) < 0) throw bad('Berat non-emas tidak valid');
          v = Math.round((v as number) * 1000) / 1000;
        }
        if (col === 'produk_lm') {
          const t = await one('SELECT harga_tabel FROM transactions WHERE id = $1', [it.tx_id]);
          if (v != null && v !== '' && !(t?.harga_tabel?.lm && String(v) in t.harga_tabel.lm)) throw bad('Produk logam mulia tidak ada di daftar harga');
          v = v || null;
        }
        vals.push(v);
        sets.push(`${col} = $${vals.length}`);
      }
    }
    if (!sets.length) return { ok: true };
    vals.push(id);
    await q(`UPDATE items SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
    await audit(it.tx_id, s.nama, 'item.update', { itemId: id, ...b });
    await publishTx(it.counter_id);
    return { ok: true };
  });

  app.delete('/api/items/:id', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    if (it.step !== 'welcome' && it.step !== 'cek') throw bad('Item hanya bisa dihapus sebelum persetujuan');
    await q('DELETE FROM items WHERE id = $1', [id]);
    await audit(it.tx_id, s.nama, 'item.delete', { itemId: id, no: it.no });
    await publishTx(it.counter_id);
    return { ok: true };
  });

  // ---------- Sub items: named parts of an item, weight included in the item (detail only) ----------
  async function partsFor(s: StaffSession, id: string) {
    const it = await itemForStaff(s, id);
    if (it.step !== 'welcome' && it.step !== 'cek') throw bad('Sub item hanya bisa diubah sebelum pelanggan menyetujui estimasi');
    return { it, parts: (Array.isArray(it.parts) ? it.parts : []) as ItemPart[] };
  }
  function cleanPart(b: any, parentBerat: number | null, others: ItemPart[]) {
    const nama = String(b?.nama ?? '').trim().slice(0, 60);
    if (!nama) throw bad('Nama sub item wajib');
    let berat: number | null = null;
    if (b?.berat != null && b.berat !== '') {
      berat = Number(b.berat);
      if (!Number.isFinite(berat) || berat <= 0 || berat > 5000) throw bad('Berat sub item tidak valid');
      berat = Math.round(berat * 1000) / 1000;
      const sum = others.reduce((a, p) => a + (p.berat ?? 0), 0) + berat;
      if (parentBerat != null && sum > parentBerat + 1e-9) throw bad(`Total berat sub item (${sum.toLocaleString('id-ID')} g) melebihi berat item (${parentBerat.toLocaleString('id-ID')} g)`);
    }
    return { nama, berat };
  }
  const partLabel = (no: number, parts: ItemPart[], id: string) => subNo(no, Math.max(0, parts.findIndex((p) => p.id === id)));

  app.post('/api/items/:id/parts', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const { it, parts } = await partsFor(s, id);
    if (parts.length >= 26) throw bad('Maksimal 26 sub item per item');
    const p: ItemPart = { id: crypto.randomUUID(), ...cleanPart(req.body, it.awal_berat != null ? Number(it.awal_berat) : null, parts) };
    const next = [...parts, p];
    await q('UPDATE items SET parts = $1 WHERE id = $2', [JSON.stringify(next), id]);
    await audit(it.tx_id, s.nama, 'item.part', { itemId: id, label: partLabel(it.no, next, p.id), nama: p.nama, berat: p.berat });
    await publishTx(it.counter_id);
    return { ok: true, id: p.id };
  });

  app.patch('/api/items/:id/parts/:pid', async (req) => {
    const s = staffOf(req);
    const { id, pid } = req.params as { id: string; pid: string };
    const { it, parts } = await partsFor(s, id);
    const cur = parts.find((p) => p.id === pid);
    if (!cur) throw new HttpError(404, 'Sub item tidak ditemukan');
    const upd = cleanPart({ nama: cur.nama, berat: cur.berat, ...(req.body as object) }, it.awal_berat != null ? Number(it.awal_berat) : null, parts.filter((p) => p.id !== pid));
    const next = parts.map((p) => (p.id === pid ? { ...p, ...upd } : p));
    await q('UPDATE items SET parts = $1 WHERE id = $2', [JSON.stringify(next), id]);
    await audit(it.tx_id, s.nama, 'item.part', { itemId: id, label: partLabel(it.no, next, pid), nama: upd.nama, berat: upd.berat });
    await publishTx(it.counter_id);
    return { ok: true };
  });

  app.delete('/api/items/:id/parts/:pid', async (req) => {
    const s = staffOf(req);
    const { id, pid } = req.params as { id: string; pid: string };
    const { it, parts } = await partsFor(s, id);
    if (!parts.some((p) => p.id === pid)) throw new HttpError(404, 'Sub item tidak ditemukan');
    const label = partLabel(it.no, parts, pid);
    await q('UPDATE items SET parts = $1 WHERE id = $2', [JSON.stringify(parts.filter((p) => p.id !== pid)), id]);
    await audit(it.tx_id, s.nama, 'item.part', { itemId: id, label, hapus: true });
    await publishTx(it.counter_id);
    return { ok: true };
  });

  // ---------- Demo: fill weight + XRF without real gold (demo accounts, demo transactions only) ----------
  app.post('/api/items/:id/demo-fill', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    const st = await one('SELECT demo FROM staff WHERE id = $1', [s.sid]);
    const t = await one('SELECT demo, harga_tabel FROM transactions WHERE id = $1', [it.tx_id]);
    if (!st?.demo || !t?.demo) throw new HttpError(403, 'Hanya untuk akun demo');
    const phase = parsePhase((req.body as any)?.phase);
    const col = phaseCols(phase);
    const lm = it.jenis === 'Logam mulia';
    const rnd = (a: number, b: number) => a + Math.random() * (b - a);
    // validasi stays close to the first check, as with real gold
    const base = it[`awal_berat`] != null && phase === 'validasi' ? Number(it.awal_berat) : Math.round(rnd(2, 12) * 1000) / 1000;
    const berat = phase === 'validasi' ? Math.round((base - rnd(0, 0.004)) * 1000) / 1000 : base;
    if (it[`${col}_berat`] == null) {
      await q(`UPDATE items SET ${col}_berat = $1, ${col}_berat_src = 'manual' WHERE id = $2`, [berat, id]);
      await audit(it.tx_id, s.nama, 'item.weight', { itemId: id, phase, value: berat, source: 'manual', demo: true });
    }
    if (lm && !it.produk_lm && t.harga_tabel?.lm) {
      const first = Object.keys(t.harga_tabel.lm)[0];
      if (first) await q('UPDATE items SET produk_lm = $1 WHERE id = $2', [first, id]);
    }
    const have = await one('SELECT count(*)::int AS n FROM xrf_measurements WHERE item_id = $1 AND phase = $2 AND NOT excluded', [id, phase]);
    const need = Math.max(0, XRF_POINTS[phase] - have.n);
    const center = lm ? 99.95 : 75.4;
    const points: number[] = [];
    for (let i = 0; i < need; i++) {
      const au = Math.min(99.99, Math.round(rnd(center - 0.35, center + 0.35) * 100) / 100);
      const ag = lm ? 0.02 : Math.round(rnd(3, 6) * 100) / 100;
      const elements = { Au: au, Ag: ag, Cu: Math.round((100 - au - ag) * 100) / 100 };
      await q(
        `INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, method, measured_at, row_hash)
         VALUES ($1,$2,$3,$4,$5,'DEMO',now(),$6)`,
        [it.counter_id, id, phase, au, JSON.stringify(elements), 'demo:' + crypto.randomUUID()],
      );
      points.push(au);
    }
    if (points.length) await audit(it.tx_id, s.nama, 'xrf.upload', { itemId: id, phase, source: 'demo', points });
    await publishTx(it.counter_id);
    return { ok: true, berat, points };
  });

  // ---------- Timbangan air (density meter) & pilihan pengukuran untuk harga ----------
  /** Measurements of a phase can change only while that phase is being measured. */
  const phaseOpen = (step: string, phase: Phase) => (phase === 'awal' ? step === 'welcome' || step === 'cek' : step === 'validasi');

  // Add a water-scale reading for an item (the test can be repeated): the last reading from the device
  // (RS232), or typed by CS (weight in air + in water, or the density / Au % shown on the device).
  app.post('/api/items/:id/air', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    const b = (req.body ?? {}) as { phase?: string; from?: 'device' | 'kamera' | 'manual'; beratUdara?: number; beratAir?: number; densitas?: number; kadar?: number; hapus?: string; bacaId?: string; karat?: number };
    const phase = parsePhase(b.phase);
    if (!phaseOpen(it.step, phase)) throw bad(phase === 'awal' ? 'Hasil cek awal terkunci setelah tahap persetujuan' : 'Timbangan air validasi hanya di tahap validasi');
    const col = phaseCols(phase);
    const list: AirReading[] = ((v) => (Array.isArray(v) ? v : v ? [{ id: 'lama', ...v }] : []))(it[`${col}_air`]);
    if (b.hapus) {
      const next = list.filter((x) => x.id !== b.hapus);
      if (next.length === list.length) throw bad('Hasil timbangan air tidak ditemukan');
      const acuan = it[`${col}_acuan`];
      const clear = acuan?.sumber === 'air' && acuan.id === b.hapus;
      await q(`UPDATE items SET ${col}_air = $1${clear ? `, ${col}_acuan = NULL` : ''} WHERE id = $2`, [JSON.stringify(next), id]);
      await audit(it.tx_id, s.nama, 'item.air_hapus', { itemId: id, phase, airId: b.hapus });
      await publishTx(it.counter_id);
      return { ok: true };
    }
    if (list.length >= 10) throw bad('Maksimal 10 hasil timbangan air per item');
    const num = (v: unknown, a: number, z: number) => {
      if (v == null || v === '') return null;
      const n = Number(v);
      if (!Number.isFinite(n) || n < a || n > z) throw bad('Angka timbangan air di luar rentang wajar');
      return n;
    };
    let src: any;
    let fotoAlat: Buffer | null = null;
    const baca = b.from === 'kamera' && b.bacaId ? airReadById(it.counter_id, b.bacaId) : null;
    // The picture these numbers were read from is gone: whatever the camera shows now is no proof of them.
    if (b.from === 'kamera' && b.bacaId && !baca) throw new HttpError(410, 'Gambar bukti bacaan ini sudah tidak tersimpan (lebih dari 10 menit). Angkanya dikosongkan: baca ulang layar atau ukur ulang');
    if (b.from === 'device') {
      const d = deviceAirReading(it.counter_id);
      if (!d) throw bad('Belum ada hasil dari timbangan air — ukur dulu di alat');
      if (Date.now() - new Date(d.at).getTime() > 10 * 60_000) throw bad('Hasil timbangan air sudah lebih dari 10 menit — ukur ulang');
      if (list.some((x) => x.sumber === 'rs232' && x.deviceAt === d.at)) throw bad('Hasil alat ini sudah dicatat — ukur ulang untuk pengukuran berikutnya');
      src = { ...d, sumber: 'rs232', deviceAt: d.at };
      fotoAlat = deviceAirFoto(it.counter_id);
    } else {
      // manual: typed by CS; kamera: numbers CS took from the water-scale display read by the camera
      src = {
        beratUdara: num(b.beratUdara, 0.001, 5000),
        beratAir: num(b.beratAir, 0, 5000),
        densitas: num(b.densitas, 1, 22),
        kadar: num(b.kadar, 0, 100),
        // typed by CS from the device display; else the karat the camera read, unless CS corrected the kadar afterwards
        karat: num(b.karat, 0.01, 24) ?? (baca?.read.karat != null && Number(b.kadar) === baca.read.kadar ? baca.read.karat : null),
        alat: null,
        sumber: b.from === 'kamera' ? 'kamera' : 'manual',
      };
    }
    const densitas = src.densitas ?? densitasDariBerat(src.beratUdara, src.beratAir);
    const kadarAlat = src.kadar ?? null;
    const kadarVal = kadarAlat ?? kadarDariDensitas(densitas);
    if (kadarVal == null) throw bad('Isi berat di udara & di air, densitas, atau kadar Au %');
    // Proof photo from the edge's water-scale camera: the picture taken when the scale sent this result, the picture
    // the AI read, else the camera at this moment
    const airFrame = fotoAlat ?? baca?.frame ?? latestFrame(it.counter_id, 'air', 15_000);
    const foto = airFrame ? await saveFile('air', airFrame) : null;
    const air: AirReading & { deviceAt?: string } = {
      id: crypto.randomUUID(),
      beratUdara: src.beratUdara ?? null,
      beratAir: src.beratAir ?? null,
      densitas,
      kadar: Math.round(kadarVal * 100) / 100,
      karat: src.karat ?? null,
      kadarDari: kadarAlat != null ? 'alat' : 'densitas',
      sumber: src.sumber,
      alat: src.alat ?? null,
      at: new Date().toISOString(),
      ...(src.deviceAt ? { deviceAt: src.deviceAt } : {}),
      ...(foto ? { foto } : {}),
    };
    await q(`UPDATE items SET ${col}_air = $1 WHERE id = $2`, [JSON.stringify([...list, air]), id]);
    if (src.sumber === 'kamera') await cocokkanLatih(it.counter_id, src);
    endAirRun(it.counter_id, id);
    await audit(it.tx_id, s.nama, 'item.air', { itemId: id, phase, no: list.length + 1, densitas: air.densitas, kadar: air.kadar, sumber: air.sumber, alat: air.alat });
    await publishTx(it.counter_id);
    return { ok: true, air };
  });

  // CS chooses which single measurement sets the kadar for the price: one XRF point, one water-scale
  // reading, or the XRF average (sumber "rata"). Only while that phase is being measured.
  app.post('/api/items/:id/acuan', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    const b = (req.body ?? {}) as { phase?: string; sumber?: string; id?: string };
    const phase = parsePhase(b.phase);
    if (!phaseOpen(it.step, phase)) throw bad('Pilihan pengukuran terkunci setelah pelanggan menyetujui hasil fase ini');
    const tx = (await loadTx(it.tx_id))!;
    const p = tx.items.find((x) => x.id === id)![phase];
    let acuan: NonNullable<AcuanPilihan>;
    if (b.sumber === 'xrf') {
      if (!p.xrf.some((x) => x.id === b.id)) throw bad('Titik XRF tidak ditemukan');
      acuan = { sumber: 'xrf', id: String(b.id) };
    } else if (b.sumber === 'air') {
      if (!p.airs?.some((x) => x.id === b.id)) throw bad('Hasil timbangan air tidak ditemukan');
      acuan = { sumber: 'air', id: String(b.id) };
    } else if (b.sumber === 'rata') {
      if (!p.xrf.length) throw bad('Belum ada titik XRF');
      acuan = { sumber: 'rata' };
    } else throw bad('Pilihan tidak dikenal');
    await q(`UPDATE items SET ${phaseCols(phase)}_acuan = $1 WHERE id = $2`, [JSON.stringify(acuan), id]);
    const chosen = { ...p, acuan };
    await audit(it.tx_id, s.nama, 'item.acuan', { itemId: id, phase, ...acuan, label: labelAcuan(chosen), kadar: kadarAcuan(chosen) });
    await publishTx(it.counter_id);
    return { ok: true };
  });

  // ---------- Beli Emas: bars the customer buys ----------
  // From the price list: {sku} — brand, gramasi and price come from the list frozen in the transaction.
  // Another brand: {jenis, berat, harga, tanpaSerial?} typed by CS. One row per bar, each with its serial number.
  app.post('/api/tx/:id/beli', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const t = await txForStaff(s, id);
    if (t.status !== 'aktif' || t.jenis !== 'beli') throw bad('Bukan transaksi beli yang aktif');
    if (t.step !== 'welcome' && t.step !== 'produk') throw bad('Produk hanya bisa ditambah sebelum persetujuan');
    const b = (req.body ?? {}) as { sku?: string; jumlah?: number; jenis?: string; berat?: number; harga?: number; tanpaSerial?: boolean };
    const { jumlah } = b;
    const daftar = (t.harga_jual?.produk ?? []) as ProdukLm[];
    let p: { sku: string | null; jenis: string; nama: string; berat: number; harga: number };
    if (b.sku) {
      const x = daftar.find((y) => y.sku === b.sku);
      if (!x) throw bad('Produk tidak ada di daftar harga transaksi ini');
      p = { ...x, jenis: x.jenis ?? LM_RAJA_EMAS };
    } else {
      const jenis = String(b.jenis ?? '').replace(/\s+/g, ' ').trim();
      if (jenis.length < 2 || jenis.length > 40) throw bad('Isi jenis emas / brand (2–40 huruf)');
      if (daftar.some((y) => (y.jenis ?? LM_RAJA_EMAS).toLowerCase() === jenis.toLowerCase())) throw bad(`${jenis} ada di daftar harga — pilih gramasinya dari daftar`);
      const berat = Math.round(Number(b.berat) * 1000) / 1000;
      if (!(berat >= 0.01 && berat <= 1000)) throw bad('Gramasi 0,01–1.000 gram');
      const harga = Math.round(Number(b.harga));
      if (!(harga > 0)) throw bad('Isi harga per keping');
      if (!hargaWajar(harga, berat)) throw bad(`Harga ${rupiah(harga)} untuk ${gramasi(berat)} tidak wajar (${rupiah(Math.round(harga / berat))}/g) — periksa lagi`);
      p = { sku: null, jenis, nama: `${jenis} ${gramasi(berat)}`, berat, harga };
    }
    const tanpaSerial = !p.sku && b.tanpaSerial === true;
    const n = Math.floor(Number(jumlah ?? 1));
    if (!(n >= 1 && n <= 50)) throw bad('Jumlah keping 1–50');
    const cur = await one('SELECT count(*)::int AS c, COALESCE(MAX(no),0) AS last FROM beli_items WHERE tx_id = $1', [id]);
    if (cur.c + n > 100) throw bad('Maksimal 100 keping per transaksi');
    const ids: string[] = [];
    for (let i = 1; i <= n; i++) {
      const r = await one('INSERT INTO beli_items (tx_id, no, sku, nama, berat, harga, jenis, tanpa_serial) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [
        id,
        cur.last + i,
        p.sku,
        p.nama,
        p.berat,
        p.harga,
        p.jenis,
        tanpaSerial,
      ]);
      ids.push(r.id);
    }
    if (t.step === 'welcome') await q(`UPDATE transactions SET step = 'produk' WHERE id = $1`, [id]);
    await audit(id, s.nama, 'beli.add', { sku: p.sku, jenis: p.jenis, nama: p.nama, berat: p.berat, jumlah: n, harga: p.harga, tanpaSerial });
    await publishTx(t.counter_id);
    return { ids };
  });

  async function beliForStaff(s: StaffSession, bid: string) {
    const b = await one(
      `SELECT b.*, t.counter_id, t.status, t.step FROM beli_items b JOIN transactions t ON t.id = b.tx_id WHERE b.id = $1 AND t.branch_id = $2`,
      [bid, s.branchId],
    );
    if (!b) throw new HttpError(404, 'Keping tidak ditemukan');
    if (b.status !== 'aktif') throw bad('Transaksi sudah tidak aktif');
    if (b.step !== 'welcome' && b.step !== 'produk') throw bad('Nomor seri dan produk terkunci setelah tahap persetujuan');
    return b;
  }

  app.patch('/api/beli/:id', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const b = await beliForStaff(s, id);
    if (b.tanpa_serial) throw bad('Keping ini dicatat tanpa nomor seri');
    const raw = String((req.body as any)?.serial ?? '');
    const serial = normSerial(raw) || null;
    if (serial && !/^[A-Z0-9][A-Z0-9 ./-]{2,39}$/.test(serial)) throw bad('Nomor seri 3–40 karakter: huruf, angka, spasi, titik, - atau /');
    if (serial) {
      const dup = await one(
        `SELECT t.no FROM beli_items b JOIN transactions t ON t.id = b.tx_id WHERE b.serial = $1 AND b.aktif AND b.id <> $2 AND lower(b.jenis) = lower($3)`,
        [serial, id, b.jenis],
      );
      if (dup) throw bad(`Nomor seri ${serial} sudah tercatat terjual di transaksi ${dup.no}`);
    }
    try {
      await q('UPDATE beli_items SET serial = $1 WHERE id = $2', [serial, id]);
    } catch (e: any) {
      if (e.code === '23505') throw bad(`Nomor seri ${serial} sudah tercatat terjual`);
      throw e;
    }
    await audit(b.tx_id, s.nama, 'beli.serial', { id, no: b.no, serial });
    await publishTx(b.counter_id);
    return { ok: true, serial };
  });

  app.delete('/api/beli/:id', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const b = await beliForStaff(s, id);
    await q('DELETE FROM beli_items WHERE id = $1', [id]);
    // keep the numbering 1..n
    await q(
      `UPDATE beli_items x SET no = r.n FROM (SELECT id, row_number() OVER (ORDER BY no) AS n FROM beli_items WHERE tx_id = $1) r
        WHERE x.id = r.id AND x.no <> r.n`,
      [b.tx_id],
    );
    await audit(b.tx_id, s.nama, 'beli.delete', { no: b.no, nama: b.nama, serial: b.serial });
    await publishTx(b.counter_id);
    return { ok: true };
  });

  // ---------- Weighing (camera-read scale) ----------
  app.post('/api/counters/:cid/weighing', async (req) => {
    const s = staffOf(req);
    const { cid } = req.params as { cid: string };
    await counterForStaff(s, cid);
    const { on } = req.body as { on: boolean };
    if (on) startWeighing(cid);
    else stopWeighing(cid);
    return { ok: true };
  });

  app.post('/api/items/:id/weight', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    const body = req.body as { phase: Phase; value: number; source: 'kamera' | 'rs232' | 'manual' };
    const phase = parsePhase(body.phase);
    const value = Math.round(Number(body.value) * 1000) / 1000;
    if (!Number.isFinite(value) || value <= 0 || value > 5000) throw bad('Berat tidak valid');
    // Proof photo: the very frame the camera reading came from (so photo and number always match);
    // a manual entry gets the latest frame.
    const fromScale = body.source === 'kamera' || body.source === 'rs232';
    const frame = (fromScale && frameForReading(it.counter_id, value)) || latestFrame(it.counter_id, 'timbangan');
    if (!frame) throw bad('Kamera timbangan tidak mengirim gambar. Cek agent di laptop counter.');
    // The reading CS confirmed: from the RS232 cable (checked against what the cable sent) or the camera.
    const rm = room(it.counter_id);
    const cable = (rm.scale?.source === 'rs232' && rm.scale.value === value) || (!!rm.deviceScale && Date.now() - rm.deviceScale.at < 5000 && rm.deviceScale.value === value);
    const src = !fromScale ? 'manual' : cable ? 'rs232' : body.source === 'rs232' ? 'manual' : 'kamera';
    const foto = await saveFile('timbangan', frame);
    const p = phaseCols(phase);
    await q(`UPDATE items SET ${p}_berat = $1, ${p}_berat_src = $2, ${p}_berat_foto = $3 WHERE id = $4`, [
      value,
      src,
      foto,
      id,
    ]);
    stopWeighing(it.counter_id);
    await audit(it.tx_id, s.nama, 'item.weight', { itemId: id, phase, value, source: src, foto });
    await publishTx(it.counter_id);
    return { ok: true, foto: fileUrl(foto) };
  });

  // Gold photo: from the tray camera (edge / device-camera page), or an image taken with
  // this device's camera or uploaded from the console.
  app.post('/api/items/:id/photo', { bodyLimit: 20 * 1024 * 1024 }, async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    const b = (req.body ?? {}) as { phase: Phase; image?: string; mentah?: boolean };
    const phase = parsePhase(b.phase);
    let foto: string;
    let mentah: string | null = null;
    if (b.image) {
      const img = decodeUpload(b.image, false);
      foto = await saveFile('baki', img.buf, img.ext);
      // From the device camera: the full-resolution original is kept too (the display copy is compressed).
      if (b.mentah) mentah = await simpanMentah(s, img, { counterId: it.counter_id, txId: it.tx_id, itemId: id, jenis: 'emas', phase });
    } else {
      const frame = latestFrame(it.counter_id, 'baki');
      if (!frame) throw bad('Kamera baki tidak mengirim gambar — pakai kamera perangkat atau unggah foto');
      foto = await saveFile('baki', frame);
    }
    await q(`UPDATE items SET ${phaseCols(phase)}_foto = $1 WHERE id = $2`, [foto, id]);
    await audit(it.tx_id, s.nama, 'item.photo', { itemId: id, phase, foto, ...(mentah ? { mentah } : {}) });
    await publishTx(it.counter_id);
    return { ok: true };
  });

  // ---------- XRF test start/stop (CS "Mulai uji XRF"): the customer tablet shows the analysis ----------
  app.post('/api/items/:id/xrf-run', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    const body = (req.body ?? {}) as { phase?: Phase; on?: boolean };
    const phase = parsePhase(body.phase);
    const on = body.on !== false;
    setXrfRun(it.counter_id, on ? { itemId: id, phase } : null);
    await audit(it.tx_id, s.nama, on ? 'xrf.start' : 'xrf.stop', { itemId: id, phase });
    return { ok: true, on };
  });

  // CS starts / stops the water-scale test of an item: the customer tablet shows "Sedang diuji" meanwhile.
  app.post('/api/items/:id/air-run', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    const body = (req.body ?? {}) as { phase?: Phase; on?: boolean };
    const phase = parsePhase(body.phase);
    const on = body.on !== false;
    if (on && !phaseOpen(it.step, phase)) throw bad(phase === 'awal' ? 'Hasil cek awal terkunci setelah tahap persetujuan' : 'Timbangan air validasi hanya di tahap validasi');
    setAirRun(it.counter_id, on ? { itemId: id, phase } : null);
    await audit(it.tx_id, s.nama, on ? 'air.start' : 'air.stop', { itemId: id, phase });
    return { ok: true, on };
  });

  // ---------- XRF (PDF export from PEDX, uploaded by CS) ----------
  app.post('/api/items/:id/xrf-pdf', { bodyLimit: 20 * 1024 * 1024 }, async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    const body = req.body as { phase: Phase; fileName?: string; pdf: string };
    const phase = parsePhase(body.phase);
    const pdf = Buffer.from(String(body.pdf ?? ''), 'base64');
    if (pdf.subarray(0, 5).toString() !== '%PDF-') throw bad('File bukan PDF');
    const pdfHash = crypto.createHash('sha1').update(pdf).digest('hex');
    const dup = await one('SELECT 1 FROM xrf_measurements WHERE counter_id = $1 AND row_hash LIKE $2 LIMIT 1', [
      it.counter_id,
      pdfHash + ':%',
    ]);
    if (dup) throw bad('PDF ini sudah pernah diupload');

    // Customer tablet shows "XRF sedang menganalisis…" while the PDF is read.
    broadcast(it.counter_id, { type: 'xrf_processing', itemId: id, phase, on: true });
    let result;
    try {
      result = await readXrfPdf(pdf);
    } finally {
      publishXrfRun(it.counter_id);
    }
    if (!result.points.length) {
      throw bad(['Kadar emas tidak ditemukan di PDF.', ...result.warnings].join(' '));
    }
    const existing = await one(
      'SELECT count(*)::int AS n FROM xrf_measurements WHERE item_id = $1 AND phase = $2 AND NOT excluded',
      [id, phase],
    );
    const pdfPath = await saveFile('xrf', pdf, 'pdf');
    for (const [i, p] of result.points.entries()) {
      await q(
        `INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, method, measured_at, pdf_path, source_file, row_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [it.counter_id, id, phase, p.au, JSON.stringify(p.elements), p.method ?? null, p.measuredAt ?? new Date().toISOString(), pdfPath, body.fileName ?? null, `${pdfHash}:${i}`],
      );
    }
    await audit(it.tx_id, s.nama, 'xrf.upload', {
      itemId: id,
      phase,
      source: result.source,
      pdf: pdfPath,
      points: result.points.map((p) => p.au),
    });
    await publishTx(it.counter_id);
    const total = existing.n + result.points.length;
    const warnings = [...result.warnings];
    if (total > XRF_POINTS[phase]) warnings.push(`Item ini sekarang punya ${total} titik uji (standar ${XRF_POINTS[phase]}). Hapus titik yang tidak dipakai.`);
    return { points: result.points, source: result.source, warnings };
  });

  // Remove a wrong point. Kept in the database (excluded) and in the audit log.
  app.post('/api/xrf/:mid/exclude', async (req) => {
    const s = staffOf(req);
    const { mid } = req.params as { mid: string };
    const m = await one(
      `SELECT x.*, i.tx_id FROM xrf_measurements x JOIN counters c ON c.id = x.counter_id
         LEFT JOIN items i ON i.id = x.item_id
        WHERE x.id = $1 AND c.branch_id = $2`,
      [mid, s.branchId],
    );
    if (!m) throw new HttpError(404, 'Data XRF tidak ditemukan');
    if (m.item_id) await itemForStaff(s, m.item_id); // transaction must still be active
    const { alasan } = (req.body ?? {}) as { alasan?: string };
    await q('UPDATE xrf_measurements SET excluded = true WHERE id = $1', [mid]);
    // Titik yang berasal dari alat TrueX: lepaskan tautannya agar pembacaan kembali ke daftar
    // "hasil alat" dan bisa dipilih ulang (measurement tetap tersimpan sebagai excluded).
    const dev = await one<{ id: string; counter_id: string | null }>(
      'UPDATE xrf_device_readings SET item_id = NULL, phase = NULL, attached_at = NULL, measurement_id = NULL WHERE measurement_id = $1 RETURNING id, counter_id',
      [mid],
    );
    await audit(m.tx_id, s.nama, 'xrf.exclude', { mid, au: m.au, alasan });
    await publishTx(m.counter_id);
    if (dev && m.counter_id) await publishUnassigned(m.counter_id);
    return { ok: true };
  });

  // ---------- XRF langsung dari alat TrueX (feed xrf_device_readings) ----------
  // Pembacaan alat yang belum ditautkan ke item, untuk counter ini (atau belum di-stamp).
  app.get('/api/counters/:cid/xrf-device', async (req) => {
    const s = staffOf(req);
    const { cid } = req.params as { cid: string };
    await counterForStaff(s, cid); // counter harus milik cabang petugas
    return { readings: await unassignedXrf(cid) };
  });

  // Tautkan satu/lebih pembacaan alat ke sebuah item+phase: membuat titik xrf_measurements
  // (ikut perhitungan kadar/harga) lalu menandai pembacaan sudah tertaut. Idempoten per pembacaan.
  app.post('/api/items/:id/xrf-device/attach', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    const body = (req.body ?? {}) as { phase: Phase; readingIds?: string[] };
    const phase = parsePhase(body.phase);
    const ids = Array.isArray(body.readingIds) ? body.readingIds.filter((x) => typeof x === 'string') : [];
    if (!ids.length) throw bad('Pilih minimal satu pembacaan alat');

    const attached: { readingNo: number; au: number }[] = [];
    for (const rid of ids) {
      // Pembacaan harus terlihat dari counter item ini (milik counter itu atau belum di-stamp), belum tertaut,
      // dan masuk selama transaksi yang sedang aktif (hasil pelanggan sebelumnya tidak bisa ditautkan).
      const r = await one<any>(
        `SELECT * FROM xrf_device_readings WHERE id = $2 AND ${XRF_SESI_SQL}`,
        [it.counter_id, rid],
      );
      if (!r) throw bad('Pembacaan alat tidak ditemukan atau sudah ditautkan');
      // No gold found (e.g. a shot at steel or plating): still attached, as Au 0 % — CS decides which XRF
      // point counts for the price (acuan), so the reading is kept with its elements as evidence.
      const au = r.au ?? 0;

      // Buat / pakai ulang titik xrf_measurements. row_hash menandai asal device agar tak bentrok
      // dengan dedup PDF PEDX (yang berpola "<sha1>:<i>").
      const rowHash = `truex:${r.serial_number}:${r.reading_no}`;
      const m = await one<{ id: string }>(
        `INSERT INTO xrf_measurements
           (counter_id, item_id, phase, au, elements, method, sample_name, measured_at, source_file, row_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (counter_id, row_hash) DO UPDATE SET
           item_id = EXCLUDED.item_id, phase = EXCLUDED.phase, au = EXCLUDED.au,
           elements = EXCLUDED.elements, method = EXCLUDED.method, sample_name = EXCLUDED.sample_name,
           measured_at = EXCLUDED.measured_at, excluded = false
         RETURNING id`,
        [
          it.counter_id,
          id,
          phase,
          au,
          JSON.stringify(r.elements),
          r.method ?? r.mode ?? null,
          r.name ?? null,
          r.measured_at,
          r.source_file ?? null,
          rowHash,
        ],
      );
      await q(
        `UPDATE xrf_device_readings SET item_id = $1, phase = $2, attached_at = now(), measurement_id = $3,
                counter_id = COALESCE(counter_id, $4)
          WHERE id = $5`,
        [id, phase, m!.id, it.counter_id, rid],
      );
      attached.push({ readingNo: r.reading_no, au });
    }

    await audit(it.tx_id, s.nama, 'xrfdev.attach', { itemId: id, phase, readings: attached });
    const existing = await one<{ n: number }>(
      'SELECT count(*)::int AS n FROM xrf_measurements WHERE item_id = $1 AND phase = $2 AND NOT excluded',
      [id, phase],
    );
    await publishTx(it.counter_id);
    await publishUnassigned(it.counter_id);
    const warnings: string[] = [];
    if (existing!.n > XRF_POINTS[phase])
      warnings.push(`Item ini sekarang punya ${existing!.n} titik uji (standar ${XRF_POINTS[phase]}). Hapus titik yang tidak dipakai.`);
    return { attached, warnings };
  });

  // Lepas tautan: titik xrf_measurements ditandai excluded, pembacaan alat kembali ke daftar.
  app.post('/api/xrf-device/:rid/detach', async (req) => {
    const s = staffOf(req);
    const { rid } = req.params as { rid: string };
    const r = await one<any>(
      `SELECT r.*, i.tx_id FROM xrf_device_readings r
         LEFT JOIN items i ON i.id = r.item_id
        WHERE r.id = $1 AND (r.counter_id IS NULL OR r.counter_id IN (SELECT id FROM counters WHERE branch_id = $2))`,
      [rid, s.branchId],
    );
    if (!r) throw new HttpError(404, 'Pembacaan alat tidak ditemukan');
    if (r.item_id == null) return { ok: true }; // sudah tidak tertaut
    await itemForStaff(s, r.item_id); // transaksi harus masih aktif
    if (r.measurement_id) await q('UPDATE xrf_measurements SET excluded = true WHERE id = $1', [r.measurement_id]);
    await q(
      'UPDATE xrf_device_readings SET item_id = NULL, phase = NULL, attached_at = NULL, measurement_id = NULL WHERE id = $1',
      [rid],
    );
    await audit(r.tx_id, s.nama, 'xrfdev.detach', { readingNo: r.reading_no, au: r.au });
    if (r.counter_id) {
      await publishTx(r.counter_id);
      await publishUnassigned(r.counter_id);
    }
    return { ok: true };
  });

  // ---------- Admin pusat & checker: pilih cabang ----------
  // Checker emas are few and move between branches: each picks the branch it works at today, and the session
  // then belongs to that branch (labels, stock, surat mutasi, history), like admin pusat.
  const PILIH_CABANG = ['superadmin', 'checker'];
  app.get('/api/admin/branches', async (req) => {
    const s = staffOf(req);
    if (!PILIH_CABANG.includes(s.role)) throw new HttpError(403, 'Khusus admin pusat atau checker');
    // Gudang first: checkers go there to receive surat mutasi.
    return { current: s.branchId, branches: await q('SELECT id, kode, nama, gudang FROM branches ORDER BY gudang DESC, nama') };
  });

  app.post('/api/admin/branch', async (req) => {
    const s = staffOf(req);
    const me = await one('SELECT id, nama, role, active FROM staff WHERE id = $1', [s.sid]);
    if (!me?.active || !PILIH_CABANG.includes(me.role)) throw new HttpError(403, 'Khusus admin pusat atau checker');
    const id = String((req.body as any)?.branchId ?? '');
    const b = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT id, nama FROM branches WHERE id = $1', [id]) : null;
    if (!b) throw new HttpError(404, 'Cabang tidak ditemukan');
    await audit(null, me.nama, me.role === 'checker' ? 'checker.branch' : 'admin.branch', { branchId: b.id, branch: b.nama });
    return { token: issueStaffToken({ sid: me.id, branchId: b.id, nama: me.nama, role: me.role }), branch: b.nama };
  });

  // ---------- Bahan latih pembaca layar timbangan air (admin pusat) ----------
  const pusat = (req: FastifyRequest) => {
    const s = staffOf(req);
    if (s.role !== 'superadmin') throw new HttpError(403, 'Khusus admin pusat');
    return s;
  };
  app.get('/api/admin/latih-air', async (req) => {
    pusat(req);
    const { status = 'belum', before } = req.query as { status?: string; before?: string };
    if (!(STATUS_LATIH as readonly string[]).includes(status)) throw bad('Status tidak dikenal');
    return daftarLatih(status, before && /^\d{1,18}$/.test(before) ? before : null);
  });

  app.post('/api/admin/latih-air/:id', async (req) => {
    const s = pusat(req);
    const { id } = req.params as { id: string };
    if (!/^\d{1,18}$/.test(id)) throw bad('Foto tidak dikenal');
    const b = (req.body ?? {}) as { status?: string; label?: unknown };
    if (b.status !== 'benar' && b.status !== 'buang') throw bad('Status tidak dikenal');
    const label = b.status === 'benar' ? cleanLabel(b.label) : null;
    if (b.status === 'benar' && !label) throw bad('Angka tidak sesuai jenis layar. Berat perlu titik desimal (1.335), karat 1–24');
    const r = await one('UPDATE air_latih SET status = $2, label = coalesce($3, label), dicek_oleh = $4 WHERE id = $1 RETURNING id', [id, b.status, label && JSON.stringify(label), s.nama]);
    if (!r) throw new HttpError(404, 'Foto tidak ditemukan');
    return { ok: true };
  });

  app.get('/api/admin/latih-air.tar', async (req, reply) => {
    const s = pusat(req);
    await audit(null, s.nama, 'latih.unduh');
    return reply.type('application/x-tar').header('cache-control', 'no-store').header('content-disposition', 'attachment; filename="latih-timbangan-air.tar"').send(await unduhLatih());
  });

  // ---------- Panel edge (/edge): status & pengaturan edge Orange Pi dari website ----------
  // Admin cabang melihat cabangnya; admin pusat memilih cabang lewat /api/admin/branch.
  app.get('/api/edge', async (req) => {
    const s = adminOf(req);
    const branch = await one('SELECT id, kode, nama FROM branches WHERE id = $1', [s.branchId]);
    const counters = await q(`SELECT id, nama, agent_token, active_tx_id FROM counters WHERE branch_id = $1 ORDER BY ${urutCounter()}`, [s.branchId]);
    return {
      branch,
      role: s.role,
      counters: counters.map((c) => {
        const r = room(c.id);
        return {
          id: c.id,
          nama: c.nama,
          agentToken: c.agent_token,
          melayani: !!c.active_tx_id,
          online: !!r.agent,
          browserCams: r.deviceCams.size,
          // Linux edge ≥ 1.1 reports its status; the Android edge and older versions only show online/offline.
          edge: r.edgeStatus && Date.now() - r.edgeAt < 30_000 ? r.edgeStatus : null,
          edgeAt: r.edgeAt ? new Date(r.edgeAt).toISOString() : null,
        };
      }),
    };
  });

  const edgeCounter = async (req: FastifyRequest) => {
    const s = adminOf(req);
    const { cid } = req.params as { cid: string };
    const c = await one('SELECT id, nama FROM counters WHERE id = $1 AND branch_id = $2', [cid, s.branchId]);
    if (!c) throw new HttpError(404, 'Counter tidak ditemukan di cabang ini');
    return { s, c };
  };
  const toEdge = (cid: string, msg: unknown) => {
    if (!sendToAgent(cid, msg)) throw new HttpError(409, 'Edge counter ini sedang offline');
  };

  app.post('/api/edge/:cid/config', async (req) => {
    const { s, c } = await edgeCounter(req);
    if (!room(c.id).edgeStatus) throw new HttpError(409, 'Edge ini belum mendukung pengaturan dari website (perbarui aplikasi edge Linux)');
    const b = (req.body ?? {}) as any;
    const cam = (v: unknown) => {
      const t = String(v ?? '').trim();
      // "tablet" = kamera belakang tablet edge Android; v4l2: = webcam USB di edge Linux.
      if (t && t !== 'tablet' && !/^(rtsp:\/\/|v4l2:)/i.test(t)) throw bad('Sumber kamera: rtsp://…, v4l2:/dev/videoN, atau kamera tablet');
      return t.slice(0, 500);
    };
    const mode = ['usb', 'wifi', 'off'].includes(b.xrf?.mode) ? b.xrf.mode : 'off';
    const config = {
      cameras: { baki: cam(b.cameras?.baki), timbangan: cam(b.cameras?.timbangan), xrf: cam(b.cameras?.xrf), air: cam(b.cameras?.air) },
      // an edge Android tablet and an edge Linux before 1.6 limit this to 5 themselves
      fps: Math.min(20, Math.max(0.2, Number(b.fps) || 1)),
      width: Math.min(1920, Math.max(320, Math.round(Number(b.width) || 960))),
      xrf: { mode, host: String(b.xrf?.host ?? '').trim().slice(0, 100) },
    };
    if (mode === 'wifi' && !config.xrf.host) throw bad('Isi IP alat XRF untuk mode Wi-Fi');
    // Timbangan RS232 (edge Linux): port, kecepatan, paritas, perintah minta-berat.
    const serial = (sc: any) =>
      sc
        ? {
            mode: sc.mode === 'rs232' ? 'rs232' : 'off',
            port: /^(auto|\/dev\/tty[A-Za-z0-9]+)$/.test(String(sc.port ?? 'auto')) ? String(sc.port ?? 'auto') : 'auto',
            baud: [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200].includes(Number(sc.baud)) ? Number(sc.baud) : 9600,
            parity: ['none', 'even', 'odd'].includes(sc.parity) ? sc.parity : 'none',
            poll: String(sc.poll ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, 20),
          }
        : undefined;
    const scale = serial(b.scale);
    // Timbangan air (Alfa Mirage / Matsuhaku TWS-153) on its own RS232 adapter.
    const airScale = b.airScale ? { ...serial(b.airScale)!, alat: ['auto', 'alfa-mirage', 'tws-153'].includes(b.airScale.alat) ? b.airScale.alat : 'auto' } : undefined;
    if (scale?.mode === 'rs232' && airScale?.mode === 'rs232' && scale.port === airScale.port && scale.port !== 'auto')
      throw bad('Timbangan dan timbangan air tidak boleh memakai port yang sama');
    toEdge(c.id, { type: 'edge_config', config: { ...config, scale, airScale } });
    await audit(null, s.nama, 'edge.config', { counterId: c.id, counter: c.nama, cameras: Object.fromEntries(Object.entries(config.cameras).map(([k, v]) => [k, v ? v.split(':')[0] : ''])), xrf: mode });
    return { ok: true };
  });

  app.post('/api/edge/:cid/test', async (req) => {
    const { s, c } = await edgeCounter(req);
    const on = !!(req.body as any)?.on;
    if (on && (await one('SELECT active_tx_id FROM counters WHERE id = $1', [c.id]))?.active_tx_id)
      throw new HttpError(409, 'Counter sedang melayani pelanggan — kamera sudah menyala, uji tidak diperlukan');
    toEdge(c.id, { type: 'edge_test', on });
    await audit(null, s.nama, 'edge.test', { counterId: c.id, on });
    return { ok: true };
  });

  app.post('/api/edge/:cid/restart', async (req) => {
    const { s, c } = await edgeCounter(req);
    toEdge(c.id, { type: 'edge_restart' });
    await audit(null, s.nama, 'edge.restart', { counterId: c.id });
    return { ok: true };
  });

  // Pratinjau di panel: kamera edge menyala ±90 detik tanpa transaksi; gambar lewat /ws/staff.
  app.post('/api/edge/:cid/preview', async (req) => {
    const { c } = await edgeCounter(req);
    setPreview(c.id, (req.body as any)?.on ? 90 : 0);
    return { ok: true };
  });

  // ---------- Tablet pelanggan milik akun CS ----------
  // CS masuk di tablet, memilih cabang (semua cabang) lalu counter. Tablet terikat ke akun CS itu:
  // satu tablet per akun dan satu tablet per counter. Konsol CS mengikuti counter tablet-nya, dan bila
  // tablet berada di cabang lain, CS bertugas di cabang itu (hak CS saja). Sesi petugas tidak disimpan di tablet.
  async function staffRow(s: StaffSession) {
    const r = await one('SELECT id, nama, role, branch_id, active FROM staff WHERE id = $1', [s.sid]);
    if (!r || !r.active) throw new HttpError(401, 'Akun nonaktif — hubungi admin');
    return r;
  }

  app.get('/api/tablet/branches', async (req) => {
    const s = staffOf(req);
    const me = await staffRow(s);
    const branches = await q('SELECT id, kode, nama FROM branches WHERE NOT gudang ORDER BY nama');
    return { staff: { nama: me.nama }, home: me.branch_id, branches };
  });

  app.get('/api/tablet/counters', async (req) => {
    const s = staffOf(req);
    const me = await staffRow(s);
    const branchId = String((req.query as { branchId?: string }).branchId || me.branch_id);
    const branch = await one('SELECT id, nama FROM branches WHERE id = $1', [branchId]);
    if (!branch) throw new HttpError(404, 'Cabang tidak ditemukan');
    const counters = await q(
      `SELECT c.id, c.nama, c.active_tx_id, st.nama AS tablet_cs, st.id AS tablet_staff
         FROM counters c LEFT JOIN tablets t ON t.counter_id = c.id LEFT JOIN staff st ON st.id = t.staff_id
        WHERE c.branch_id = $1 ORDER BY ${urutCounter('c.nama')}`,
      [branchId],
    );
    return {
      staff: { nama: me.nama, role: me.role },
      branch: { id: branch.id, nama: branch.nama },
      counters: counters.map((c) => ({
        id: c.id,
        nama: c.nama,
        melayani: !!c.active_tx_id,
        tablet: c.tablet_staff ? { cs: c.tablet_cs, milikSaya: c.tablet_staff === me.id } : null,
      })),
    };
  });

  /** Ties a tablet to a CS account and a counter (the account's old tablet and the counter's tablet are released). */
  async function pairTablet(me: { id: string; nama: string }, counterId: string, via: 'login' | 'qr') {
    const c = await one('SELECT c.id, c.nama, b.id AS branch_id, b.nama AS branch_nama FROM counters c JOIN branches b ON b.id = c.branch_id WHERE c.id = $1', [
      String(counterId ?? ''),
    ]);
    if (!c) throw new HttpError(404, 'Counter tidak ditemukan');
    const token = randomToken();
    const client = await pool.connect();
    let replaced: string | null = null;
    try {
      await client.query('BEGIN');
      // Tablet lama akun ini dan tablet lain di counter ini dilepas (kembali ke layar masuk).
      const old = await client.query('DELETE FROM tablets WHERE staff_id = $1 OR counter_id = $2 RETURNING staff_id', [me.id, c.id]);
      replaced = old.rows.find((r) => r.staff_id !== me.id)?.staff_id ?? null;
      await client.query('INSERT INTO tablets (token, staff_id, counter_id) VALUES ($1,$2,$3)', [token, me.id, c.id]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    await audit(null, me.nama, 'tablet.pair', { counterId: c.id, counter: c.nama, branch: c.branch_nama, menggantikanTabletCs: replaced, via });
    // Edges signed in with these accounts follow (or lose) the tablet's counter.
    reconnectEdges(me.id, 'counter berubah');
    reconnectEdges(replaced, 'tablet dipindah');
    return { displayToken: token, counter: c.nama, branch: c.branch_nama, cs: me.nama };
  }

  app.post('/api/tablet/pair', async (req) => {
    const s = staffOf(req);
    const me = await staffRow(s);
    const { counterId } = (req.body ?? {}) as { counterId?: string };
    return pairTablet(me, String(counterId ?? ''), 'login');
  });

  // QR pairing. The CS app (console) asks for a one-time code for a counter of its branch and shows it
  // as a QR; the customer tablet scans it and is tied to that CS + counter without anyone typing a PIN.
  const PAIR_TTL_MS = 3 * 60_000;
  const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
  app.post('/api/staff/pair-code', async (req) => {
    const s = staffOf(req);
    const me = await staffRow(s);
    const { counterId } = (req.body ?? {}) as { counterId?: string };
    const c = await counterForStaff(s, String(counterId ?? ''));
    await q('DELETE FROM tablet_pair_codes WHERE staff_id = $1 OR expires_at < now() - interval \'1 day\'', [me.id]);
    const code = Array.from(crypto.randomBytes(10), (b) => PAIR_ALPHABET[b % PAIR_ALPHABET.length]).join('');
    const expires = new Date(Date.now() + PAIR_TTL_MS);
    await q('INSERT INTO tablet_pair_codes (code, staff_id, counter_id, expires_at) VALUES ($1,$2,$3,$4)', [code, me.id, c.id, expires]);
    return { code, counter: c.nama, expiresAt: expires.toISOString() };
  });

  // CS app: has my QR been scanned yet? (the dialog closes itself when the tablet is paired)
  app.get('/api/staff/pair-code/:code', async (req) => {
    const s = staffOf(req);
    const r = await one('SELECT used_at, expires_at FROM tablet_pair_codes WHERE code = $1 AND staff_id = $2', [(req.params as any).code, s.sid]);
    if (!r) throw new HttpError(404, 'Kode tidak ditemukan');
    return { used: !!r.used_at, expired: !r.used_at && r.expires_at < new Date() };
  });

  // Tablet (no login): exchange a scanned code for its display token. One use, 3 minutes.
  app.post('/api/tablet/pair-code', async (req) => {
    const raw = String((req.body as any)?.code ?? '').trim();
    // the QR holds a link …/tablet?pasang=CODE; a bare code works too
    const code = (/[?&]pasang=([A-Z0-9]+)/i.exec(raw)?.[1] ?? raw).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length < 6) throw bad('QR tidak dikenali — pindai QR "Pasang tablet" dari aplikasi CS');
    const row = await one(
      `UPDATE tablet_pair_codes SET used_at = now() WHERE code = $1 AND used_at IS NULL AND expires_at > now()
        RETURNING staff_id, counter_id`,
      [code],
    );
    if (!row) throw bad('QR sudah kedaluwarsa atau sudah dipakai — buat QR baru di aplikasi CS');
    const me = await one('SELECT id, nama, active FROM staff WHERE id = $1', [row.staff_id]);
    if (!me?.active) throw new HttpError(401, 'Akun CS nonaktif');
    return pairTablet(me, row.counter_id, 'qr');
  });

  // Konsol: tablet milik akun ini. Bila sesi belum sesuai cabang tablet, server memberi sesi baru:
  // di cabang tablet; hak admin hanya di cabang asal akun.
  app.get('/api/staff/tablet', async (req) => {
    const s = staffOf(req);
    const me = await staffRow(s);
    const t = await one(
      `SELECT c.id AS counter_id, c.nama AS counter, b.id AS branch_id, b.nama AS branch
         FROM tablets t JOIN counters c ON c.id = t.counter_id JOIN branches b ON b.id = c.branch_id WHERE t.staff_id = $1`,
      [me.id],
    );
    // Admin pusat tanpa tablet tetap di cabang yang sedang dipilihnya.
    const branchId = t?.branch_id ?? (me.role === 'superadmin' ? s.branchId : me.branch_id);
    const role = me.role === 'superadmin' ? 'superadmin' : branchId === me.branch_id ? me.role : 'cs';
    const token = branchId !== s.branchId || role !== s.role ? issueStaffToken({ sid: me.id, branchId, nama: me.nama, role }) : undefined;
    return {
      tablet: t ? { counterId: t.counter_id, counter: t.counter, branchId: t.branch_id, branch: t.branch } : null,
      diLuarCabang: me.role !== 'superadmin' && branchId !== me.branch_id,
      token,
    };
  });

  // Tablet memeriksa apakah pasangannya masih berlaku (dipasang ulang, akun nonaktif, counter dihapus).
  app.get('/api/display/:token/info', async (req) => {
    const { token } = req.params as { token: string };
    const t = await one(
      `SELECT c.nama AS counter, b.nama AS branch, st.nama AS cs, st.foto_path AS cs_foto, st.active
         FROM tablets t JOIN counters c ON c.id = t.counter_id JOIN branches b ON b.id = c.branch_id JOIN staff st ON st.id = t.staff_id
        WHERE t.token = $1`,
      [token],
    );
    if (t) {
      if (!t.active) throw new HttpError(404, 'Akun CS tablet ini nonaktif');
      return { counter: t.counter, branch: t.branch, cs: t.cs, csFoto: fileUrl(t.cs_foto) };
    }
    const c = await one('SELECT c.nama, b.nama AS branch_nama FROM counters c JOIN branches b ON b.id = c.branch_id WHERE c.display_token = $1', [token]);
    if (!c) throw new HttpError(404, 'Tablet tidak dikenal');
    return { counter: c.nama, branch: c.branch_nama, cs: null, csFoto: null };
  });

  // Tablet: "Keluar / ganti akun CS" (ganti shift). Pasangan tablet dilepas; tablet kembali ke layar masuk.
  // Ditolak selama counter masih melayani transaksi, agar pelanggan tidak tertinggal di tengah proses.
  app.post('/api/display/:token/logout', async (req) => {
    const { token } = req.params as { token: string };
    const t = await one(
      `SELECT t.staff_id, st.nama AS cs, c.id AS counter_id, c.nama AS counter, c.active_tx_id, b.nama AS branch
         FROM tablets t JOIN counters c ON c.id = t.counter_id JOIN branches b ON b.id = c.branch_id JOIN staff st ON st.id = t.staff_id
        WHERE t.token = $1`,
      [token],
    );
    if (!t) throw new HttpError(404, 'Tablet tidak dikenal');
    if (t.active_tx_id) throw new HttpError(409, 'Counter ini masih melayani transaksi — selesaikan dulu sebelum keluar');
    await q('DELETE FROM tablets WHERE token = $1', [token]);
    await audit(null, t.cs, 'tablet.logout', { counterId: t.counter_id, counter: t.counter, branch: t.branch });
    reconnectEdges(t.staff_id, 'tablet keluar');
    return { ok: true };
  });

  // Promos for this tablet's branch, today (Jakarta date): ?tempat=selesai (default) after a finished transaction,
  // before the Maps page; ?tempat=tunggu full screen while the Head Store validates.
  app.get('/api/display/:token/promo', async (req) => {
    const { token } = req.params as { token: string };
    const tempat = (req.query as any)?.tempat === 'tunggu' ? 'tunggu' : 'selesai';
    const c = await one(
      `SELECT c.branch_id FROM counters c WHERE c.display_token = $1
        UNION ALL SELECT c.branch_id FROM tablets t JOIN counters c ON c.id = t.counter_id WHERE t.token = $1 LIMIT 1`,
      [token],
    );
    if (!c) throw new HttpError(404, 'Tablet tidak dikenal');
    const rows = await q(
      `SELECT * FROM promo
        WHERE aktif AND gambar_path IS NOT NULL AND tempat = $2 AND (cardinality(cabang_ids) = 0 OR $1 = ANY(cabang_ids))
          AND (mulai IS NULL OR mulai <= (now() AT TIME ZONE 'Asia/Jakarta')::date)
          AND (selesai IS NULL OR selesai >= (now() AT TIME ZONE 'Asia/Jakarta')::date)
        ORDER BY created_at DESC LIMIT ${tempat === 'tunggu' ? 20 : 5}`,
      [c.branch_id, tempat],
    );
    return rows.map(({ id, judul, teks, gambar_path, tautan, durasi }) => ({ id, judul, teks, gambarUrl: fileUrl(gambar_path), tautan, durasi }));
  });

  // ---------- Customer tablet ----------
  // Front-camera photo from the customer tablet: one per transaction now on its counter (QA: one photo, not one per
  // step). Nothing is shown to the customer; once a transaction has its photo, further ones are ignored. The tablet
  // keeps trying until this answers ok; the CS console warns while a transaction still has none (fotoTablet).
  app.post('/api/display/:token/foto', { bodyLimit: 4 * 1024 * 1024 }, async (req) => {
    const { token } = req.params as { token: string };
    const c = await counterForDisplay(token);
    if (!c) throw new HttpError(404, 'Tablet tidak dikenal');
    const b = (req.body ?? {}) as { txId?: string; tahap?: string; foto?: string };
    if (!c.active_tx_id || b.txId !== c.active_tx_id) return { ok: false };
    if (!b.tahap || !/^[a-z_:]{2,60}$/.test(b.tahap) || !b.foto) throw bad('Foto tidak lengkap');
    const ada = await one('SELECT 1 FROM tablet_foto WHERE tx_id = $1', [c.active_tx_id]);
    if (ada) return { ok: true };
    const img = decodeUpload(b.foto, false);
    const k = await kompres('tablet', img.buf, img.ext);
    const path = await saveFile('tablet', k.buf, k.ext, true);
    await q(
      `INSERT INTO tablet_foto (tx_id, branch_id, counter_id, tahap, path, bytes) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tx_id, tahap) DO NOTHING`,
      [c.active_tx_id, c.branch_id, c.id, b.tahap, path, k.buf.length],
    );
    // the CS console's "no photo yet" warning goes away; the photo is stored even if this update fails
    await publishTx(c.id).catch((e) => req.log.warn(e, 'publishTx setelah foto tablet'));
    return { ok: true };
  });

  // Tablet photos: the branch admin, or admin pusat (superadmin) for every branch.
  const fotoTabletOf = (req: FastifyRequest) => {
    const s = staffOf(req);
    if (s.role !== 'admin' && s.role !== 'superadmin') throw new HttpError(403, 'Khusus admin');
    return s;
  };
  app.get('/api/tx/:id/foto-tablet', async (req) => {
    const s = fotoTabletOf(req);
    const { id } = req.params as { id: string };
    const t = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT branch_id FROM transactions WHERE id = $1', [id]) : null;
    if (!t || (s.role !== 'superadmin' && t.branch_id !== s.branchId)) throw new HttpError(404, 'Transaksi tidak ditemukan');
    const rows = await q('SELECT id, tahap, bytes, created_at FROM tablet_foto WHERE tx_id = $1 ORDER BY created_at', [id]);
    return rows.map((r) => ({ ...r, url: `/api/foto-tablet/${r.id}` }));
  });
  app.get('/api/foto-tablet/:id', async (req, reply) => {
    const s = fotoTabletOf(req);
    const { id } = req.params as { id: string };
    const f = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT branch_id, path, tx_id FROM tablet_foto WHERE id = $1', [id]) : null;
    if (!f || (s.role !== 'superadmin' && f.branch_id !== s.branchId)) throw new HttpError(404, 'Foto tidak ditemukan');
    const buf = await readStored(f.path);
    await audit(f.tx_id, s.nama, 'foto_tablet.buka', { id });
    return reply.type(f.path.endsWith('.png') ? 'image/png' : 'image/jpeg').header('cache-control', 'private, no-store').send(buf);
  });

  app.post('/api/display/:token/survey', async (req) => {
    const { token } = req.params as { token: string };
    const { counter, tx } = await txForDisplay(token);
    const b = req.body as { sumber?: string; kepemilikan?: string; jumlah?: number };
    const survey = {
      sumber: b.sumber ? String(b.sumber).slice(0, 60) : undefined,
      kepemilikan: b.kepemilikan ? String(b.kepemilikan).slice(0, 60) : undefined,
      jumlah: b.jumlah ? Math.max(1, Math.min(50, Math.floor(Number(b.jumlah)))) : undefined,
    };
    await q('UPDATE transactions SET survey = $1 WHERE id = $2', [JSON.stringify(survey), tx.id]);
    await publishTx(counter.id);
    return { ok: true };
  });

  app.post('/api/display/:token/approve', async (req) => {
    const { token } = req.params as { token: string };
    const { counter, tx } = await txForDisplay(token);
    if (tx.step !== 'persetujuan') throw bad('Bukan tahap persetujuan');
    const { setuju, kepemilikan, signature, pernyataan, metode } = req.body as {
      setuju: boolean;
      kepemilikan?: unknown;
      signature?: string;
      pernyataan?: boolean;
      metode?: MetodeBayar;
    };
    if (tx.jenis === 'beli') {
      const total = totalTx(tx, 'final');
      if (setuju) {
        if (metode !== 'tunai' && metode !== 'transfer') throw bad('Pilih cara pembayaran');
        if (!pernyataan) throw bad('Centang pernyataan pembelian');
        if (!tx.beli.length || tx.beli.some(kurangSerial)) throw bad('Daftar logam mulia belum lengkap');
        const m = /^data:image\/png;base64,(.+)$/.exec(signature ?? '');
        if (!m) throw bad('Tanda tangan wajib');
        const doc = await createDocument(tx.id, pembelianContent(tx, metode), Buffer.from(m[1], 'base64'), signer(req)).catch((e) => {
          throw bad(e.message);
        });
        await q(
          `UPDATE transactions SET approved_at = now(), signature_path = $1, total = $2, pembayaran = $3,
                  step = 'pembayaran', status = 'menunggu_pembayaran' WHERE id = $4 AND status = 'aktif'`,
          [doc.signaturePath, total, JSON.stringify({ metode }), tx.id],
        );
        await audit(tx.id, 'pelanggan', 'tx.approve', { total, spb: doc.no, metode, keping: tx.beli.map((b) => ({ sku: b.sku, serial: b.serial, harga: b.harga })) });
      } else {
        const b = await batalkan(tx, cleanAlasan(tx.jenis, req.body, false), 'pelanggan', null);
        await audit(tx.id, 'pelanggan', 'tx.decline', { ...b, alasan: teksPembatalan(b), total });
      }
      await publishTx(counter.id);
      return { ok: true, notaUrl: setuju ? `/nota/${notaSlug(tx.id)}` : undefined };
    }
    if (setuju) {
      if (tx.approvedAt) throw bad('Estimasi sudah disetujui');
      // Agreeing to sell = signing the Surat Keterangan Kepemilikan Emas.
      let own;
      try {
        own = cleanOwnership(kepemilikan);
      } catch (e: any) {
        throw bad(e.message);
      }
      if (!pernyataan) throw bad('Centang pernyataan kepemilikan');
      const m = /^data:image\/png;base64,(.+)$/.exec(signature ?? '');
      if (!m) throw bad('Tanda tangan wajib');
      const doc = await createDocument(tx.id, kepemilikanContent(tx, own), Buffer.from(m[1], 'base64'), signer(req)).catch((e) => {
        throw bad(e.message);
      });
      await q('UPDATE transactions SET approved_at = now() WHERE id = $1', [tx.id]);
      await audit(tx.id, 'pelanggan', 'tx.approve', { estimasi: totalTx(tx, 'awal'), skk: doc.no, kepemilikan: own });
      // E-meterai in the background; a problem there never stops the sale.
      await antreMeterai(tx, doc).catch((e) => req.log.error(e, 'antrean e-meterai'));
    } else {
      const b = await batalkan(tx, cleanAlasan(tx.jenis, req.body, false), 'pelanggan', null);
      await audit(tx.id, 'pelanggan', 'tx.decline', { ...b, alasan: teksPembatalan(b), estimasi: totalTx(tx, 'awal') });
    }
    await publishTx(counter.id);
    return { ok: true };
  });

  // Banks the tablet can check (the "Lainnya" list) — provider list, cached.
  app.get('/api/display/:token/banks', async (req) => {
    const { token } = req.params as { token: string };
    await txForDisplay(token);
    if (!bankValEnabled()) return { enabled: false, banks: [] };
    const banks = await listBanks().catch(() => []);
    return { enabled: true, banks };
  });

  // Customer checks the payout account before signing: holder must match the KTP name.
  app.post('/api/display/:token/check-bank', async (req) => {
    const { token } = req.params as { token: string };
    const { tx } = await txForDisplay(token);
    if (tx.step !== 'tinjau') throw bad('Bukan tahap tinjau');
    const b = (req.body ?? {}) as { bank?: string; bankCode?: string; norek?: string };
    const norek = String(b.norek ?? '').replace(/\D/g, '');
    if (!b.bank) throw bad('Pilih bank');
    if (norek.length < 6 || norek.length > 20) throw bad('Nomor rekening tidak valid');
    if (!bankValEnabled()) return { status: 'tidak_dicek', alasan: 'Cek rekening belum diaktifkan' };
    const code = await resolveBankCode(b.bank, b.bankCode);
    const c = await bankCheckFor(tx.id, code, norek, tx.customer.nama);
    await audit(tx.id, 'pelanggan', 'bank.check', {
      bankCode: code,
      norek4: norek.slice(-4),
      valid: c.result?.valid ?? null,
      score: c.result?.score ?? null,
      error: c.err?.message ?? null,
    });
    if (c.result) return c.result.valid ? { status: 'cocok', score: c.result.score, namaBank: c.result.name } : { status: 'tidak_cocok', pesan: MISMATCH(tx.customer.nama) };
    if (needsRecheck(c)) return { status: 'tidak_cocok', pesan: NO_ANSWER };
    if (c.err && !c.err.providerDown) throw bad(c.err.message);
    return { status: 'tidak_dicek', alasan: c.err?.message ?? 'Layanan cek rekening tidak tersedia' };
  });

  app.post('/api/display/:token/finalize', { bodyLimit: 5 * 1024 * 1024 }, async (req) => {
    const { token } = req.params as { token: string };
    const { counter, tx } = await txForDisplay(token);
    if (tx.step !== 'tinjau') throw bad('Bukan tahap tinjau');
    const b = req.body as { bank: string; bankCode?: string; norek: string; signature: string; setuju: boolean; metode?: MetodeBayar };
    if (!b.setuju) throw bad('Centang persetujuan BAST');
    // Payout: transfer to the seller's own account (default) or cash at the counter.
    const metode: MetodeBayar = b.metode === 'tunai' ? 'tunai' : 'transfer';
    const norek = String(b.norek ?? '').replace(/\D/g, '');
    if (metode === 'transfer') {
      if (!b.bank) throw bad('Pilih bank');
      if (norek.length < 6 || norek.length > 20) throw bad('Nomor rekening tidak valid');
    }
    const m = /^data:image\/png;base64,(.+)$/.exec(b.signature ?? '');
    if (!m) throw bad('Tanda tangan wajib');
    const total = totalTx(tx, 'final');
    // Transfer only to the seller's own account: the bank must confirm the holder matches the KTP name.
    // Service down / quota out → accepted unchecked (validasi.status = tidak_dicek), finance checks it.
    let bankData: Transaction['bank'] = null;
    if (metode === 'transfer') {
      let bankCode: string | undefined;
      let validasi: BankValidasi | undefined;
      if (bankValEnabled()) {
        bankCode = await resolveBankCode(b.bank, b.bankCode);
        const c = await bankCheckFor(tx.id, bankCode, norek, tx.customer.nama);
        if (c.result && !c.result.valid) throw bad(MISMATCH(tx.customer.nama));
        if (needsRecheck(c)) throw bad(NO_ANSWER);
        if (c.err && !c.err.providerDown) throw bad(c.err.message);
        validasi = c.result
          ? { status: 'cocok', score: c.result.score, namaBank: c.result.name, at: new Date(c.at).toISOString() }
          : { status: 'tidak_dicek', alasan: c.err?.message ?? null, at: new Date().toISOString() };
      } else validasi = { status: 'tidak_dicek', alasan: 'Cek rekening belum diaktifkan', at: new Date().toISOString() };
      bankData = { bank: b.bank, norek, atasNama: tx.customer.nama, ...(bankCode ? { bankCode } : {}), validasi };
    }
    // The BAST signature signs the Surat Persetujuan Transaksi (frozen copy + hash).
    const skk = tx.documents.find((d) => d.kind === 'kepemilikan')?.no ?? null;
    const doc = await createDocument(tx.id, persetujuanContent(tx, bankData, skk), Buffer.from(m[1], 'base64'), signer(req)).catch((e) => {
      throw bad(e.message);
    });
    const sig = doc.signaturePath;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE transactions SET bank = $1, signature_path = $2, total = $3, step = 'headstore', pembayaran = $5,
                status = 'menunggu_validasi' WHERE id = $4 AND status = 'aktif'`,
        [bankData && JSON.stringify(bankData), sig, total, tx.id, JSON.stringify({ metode })],
      );
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    bankChecks.delete(tx.id);
    await audit(tx.id, 'pelanggan', 'tx.finalize', {
      total,
      metode,
      rekening: bankData?.validasi ? { status: bankData.validasi.status, score: bankData.validasi.score ?? null } : undefined,
      spt: doc.no,
      items: tx.items.map((it) => ({ no: it.no, ...finalPhase(it), xrf: undefined })),
    });
    await publishTx(counter.id);
    return { ok: true, notaUrl: `/nota/${notaSlug(tx.id)}` };
  });

  app.post('/api/display/:token/rating', async (req) => {
    const { token } = req.params as { token: string };
    const { counter, tx } = await txForDisplay(token, ['dicek', 'menunggu_validasi', 'menunggu_pembayaran', 'dibayar', 'lunas']);
    const b = req.body as { rating: number; comment?: string };
    const rating = Math.round(Number(b.rating));
    if (!(rating >= 1 && rating <= 5)) throw bad('Pilih 1–5 bintang');
    const comment = b.comment ? String(b.comment).trim().slice(0, 500) : null;
    await q('UPDATE transactions SET rating = $1, rating_comment = $2, rated_at = now() WHERE id = $3', [rating, comment, tx.id]);
    await audit(tx.id, 'pelanggan', 'tx.rating', { rating, comment });
    await publishTx(counter.id);
    return { ok: true };
  });

  // Beli LM, final step: the buyer confirms receiving the bars with a digital signature.
  app.post('/api/display/:token/receipt', { bodyLimit: 5 * 1024 * 1024 }, async (req) => {
    const { token } = req.params as { token: string };
    const { counter, tx } = await txForDisplay(token, ['dibayar']);
    if (tx.jenis !== 'beli') throw bad('Penjualan emas tidak memakai tanda terima — selesai setelah dana dibayarkan');
    const b = req.body as { signature: string; konfirmasi: boolean };
    if (!b.konfirmasi) throw bad(tx.jenis === 'beli' ? 'Centang konfirmasi bahwa logam mulia sudah diterima' : 'Centang konfirmasi bahwa dana sudah diterima');
    const m = /^data:image\/png;base64,(.+)$/.exec(b.signature ?? '');
    if (!m) throw bad('Tanda tangan wajib');
    const sig = await saveFile('ttd', Buffer.from(m[1], 'base64'), 'png');
    await q(
      `UPDATE transactions SET receipt_signature_path = $1, received_at = now(), completed_at = now(),
              status = 'lunas', step = 'selesai' WHERE id = $2 AND status = 'dibayar'`,
      [sig, tx.id],
    );
    await audit(tx.id, 'pelanggan', 'tx.receipt', {
      total: totalTx(tx, 'final'),
      ...(tx.jenis === 'beli' ? { keping: tx.beli.map((x) => ({ sku: x.sku, serial: x.serial })) } : {}),
    });
    await publishTx(counter.id);
    void autoWhatsApp(tx.id);
    return { ok: true };
  });

  // ---------- Public documents ----------
  app.get('/api/public/laporan/:slug', async (req) => {
    const { slug } = req.params as { slug: string };
    const itemId = parseReportSlug(slug);
    if (!itemId) throw new HttpError(404, 'Laporan tidak ditemukan');
    const it = await one('SELECT tx_id FROM items WHERE id = $1', [itemId]);
    if (!it) throw new HttpError(404, 'Laporan tidak ditemukan');
    const tx = (await loadTx(it.tx_id))!;
    const item = tx.items.find((x) => x.id === itemId)!;
    return {
      item,
      tx: { no: tx.no, branch: tx.branch, staff: tx.staff, status: tx.status, createdAt: tx.createdAt },
    };
  });

  app.get('/api/public/dokumen/:slug', async (req) => {
    const id = parseDocSlug((req.params as { slug: string }).slug);
    const d = id ? await loadDocument(id) : null;
    if (!d) throw new HttpError(404, 'Dokumen tidak ditemukan');
    return d;
  });

  // The letter with its e-meterai (PDF from ezMeterai, unchanged: the stamp is a digital signature over the file).
  app.get('/api/public/dokumen/:slug/pdf', async (req, reply) => {
    const id = parseDocSlug((req.params as { slug: string }).slug);
    const m = id ? await one('SELECT m.pdf_path, d.no FROM meterai m JOIN documents d ON d.id = m.doc_id WHERE m.doc_id = $1', [id]) : null;
    if (!m?.pdf_path) throw new HttpError(404, 'Surat bermeterai belum tersedia');
    const buf = await readStored(m.pdf_path);
    return reply
      .type('application/pdf')
      .header('cache-control', 'private, no-store')
      .header('content-disposition', `inline; filename="${m.no.replace(/[^A-Za-z0-9]+/g, '-')}.pdf"`)
      .send(buf);
  });

  // ezMeterai → us: a letter is finished (or failed). Token from ezMeterai's integration page.
  app.post('/api/webhooks/ezmeterai', async (req) => {
    if (!webhookSah(req.headers['webhook-token'])) throw new HttpError(401, 'Webhook token salah');
    await webhookMeterai((req.body as { external_id?: unknown } | null)?.external_id);
    return { ok: true };
  });

  // Dial by ACS → us: delivery status of a WhatsApp message.
  app.post('/api/webhooks/dial/:token', async (req) => {
    if (!dialStatusSah((req.params as { token: string }).token)) throw new HttpError(401, 'Token salah');
    const counterId = await dialStatus(req.body);
    if (counterId) await publishTx(counterId);
    return { ok: true };
  });

  app.post('/api/tx/:id/meterai', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    await txForStaff(s, id);
    const tx = await loadTx(id);
    if (!tx) throw new HttpError(404, 'Transaksi tidak ditemukan');
    await ulangiMeterai(tx).catch((e) => {
      throw bad(e.message);
    });
    await audit(id, s.nama, 'doc.meterai.ulang');
    return { ok: true };
  });

  app.get('/api/admin/meterai', async (req) => {
    const s = staffOf(req);
    if (!isAdmin(s.role)) throw new HttpError(403, 'Khusus admin');
    const n = await one<{ antre: number; gagal: number; selesai: number }>(
      `SELECT count(*) FILTER (WHERE status IN ('antre','proses'))::int AS antre, count(*) FILTER (WHERE status = 'gagal')::int AS gagal,
              count(*) FILTER (WHERE status = 'selesai')::int AS selesai FROM meterai`,
    );
    const base = { aktif: meteraiEnabled(), webhook: !!env.ezMeteraiWebhookToken, webhookUrl: env.publicWebUrl + '/api/webhooks/ezmeterai', ...n };
    if (!base.aktif) return { ...base, kuota: null, error: null };
    try {
      return { ...base, kuota: await kuotaMeterai(), error: null };
    } catch (e: any) {
      return { ...base, kuota: null, error: e.message as string };
    }
  });

  app.get('/api/public/nota/:slug', async (req) => {
    const { slug } = req.params as { slug: string };
    const id = parseNotaSlug(slug);
    const tx = id ? await loadTx(id) : null;
    if (!tx || !hasNota(tx.status)) throw new HttpError(404, 'Nota tidak ditemukan');
    // For the nota's notes 7 & 8 (ownership and origin of the gold) and its letterhead.
    const [own, br] = await Promise.all([
      one(`SELECT content->'kepemilikan' AS k FROM documents WHERE tx_id = $1 AND kind = 'kepemilikan'`, [tx.id]),
      one('SELECT telepon FROM branches WHERE id = $1', [tx.branch.id]),
    ]);
    return { ...tx, kepemilikan: own?.k ?? null, branchTelepon: br?.telepon ?? null };
  });

  // Cek Emas result: only what the page shows (no identity number, phone or address).
  app.get('/api/public/hasil/:slug', async (req) => {
    const id = parseNotaSlug((req.params as { slug: string }).slug);
    const tx = id ? await loadTx(id) : null;
    if (!tx?.hasilUrl) throw new HttpError(404, 'Hasil cek tidak ditemukan');
    return { no: tx.no, nama: tx.customer.nama, branch: { nama: tx.branch.nama, alamat: tx.branch.alamat }, staff: tx.staff.nama, completedAt: tx.completedAt ?? tx.createdAt, items: tx.items };
  });

  // ---------- WebSockets ----------
  app.get('/ws/staff', { websocket: true }, async (ws, req) => {
    const { token, counter } = req.query as { token: string; counter: string };
    const s = readStaffToken(token);
    const c = s && (await one('SELECT id FROM counters WHERE id = $1 AND branch_id = $2', [counter, s.branchId]));
    if (!c) return ws.close(4001, 'unauthorized');
    await joinClient(c.id, ws, 'staff');
  });

  app.get('/ws/display', { websocket: true }, async (ws, req) => {
    const { token } = req.query as { token: string };
    const c = await counterForDisplay(String(token ?? ''));
    if (!c) return ws.close(4001, 'unauthorized');
    await joinClient(c.id, ws, 'display');
  });

  // Browser device camera (laptop/tablet webcam) as frame source; staff login required.
  app.get('/ws/devicecam', { websocket: true }, async (ws, req) => {
    const { token, counter } = req.query as { token: string; counter: string };
    const s = readStaffToken(token);
    const c = s && (await one('SELECT id FROM counters WHERE id = $1 AND branch_id = $2', [counter, s.branchId]));
    if (!c) return ws.close(4001, 'unauthorized');
    if (ws.readyState !== ws.OPEN) return;
    joinDeviceCam(c.id, ws);
  });

  // Edge sign-in with a staff account → its own token (edl_…). Called by the edge app on the device.
  app.post('/api/edge/login', async (req) => {
    const b = (req.body ?? {}) as { username?: string; pin?: string; host?: string };
    const login = String(b.username ?? '').trim().toLowerCase();
    loginCheck(login); // same lockout as the staff login (shared counter per account)
    const s = await one('SELECT * FROM staff WHERE username = $1 OR (email IS NOT NULL AND lower(email) = $1) ORDER BY username = $1 DESC LIMIT 1', [login]);
    if (!s || !s.pin_hash || !checkPin(String(b.pin ?? ''), s.pin_hash)) {
      loginFailed(login);
      throw new HttpError(401, 'Username atau PIN/password salah');
    }
    loginOk(login);
    if (!s.active) throw new HttpError(401, 'Akun nonaktif — hubungi admin');
    const token = 'edl_' + randomToken(24);
    const host = String(b.host ?? '').slice(0, 80) || null;
    await q('INSERT INTO edge_logins (token, staff_id, host) VALUES ($1,$2,$3)', [token, s.id, host]);
    const t = await one(
      'SELECT c.nama, b.nama AS branch FROM tablets t JOIN counters c ON c.id = t.counter_id JOIN branches b ON b.id = c.branch_id WHERE t.staff_id = $1',
      [s.id],
    );
    await audit(null, s.nama, 'edge.login', { host });
    return { token, staff: { nama: s.nama, username: s.username }, counter: t ? { nama: t.nama, branch: t.branch } : null };
  });

  app.post('/api/edge/logout', async (req) => {
    const token = String(req.headers['x-agent-token'] ?? '');
    if (!isEdgeLogin(token)) return { ok: true };
    const r = await one('DELETE FROM edge_logins WHERE token = $1 RETURNING staff_id', [token]);
    if (r) {
      const st = await one('SELECT nama FROM staff WHERE id = $1', [r.staff_id]);
      await audit(null, st?.nama ?? 'edge', 'edge.logout', {});
    }
    return { ok: true };
  });

  // Tablet edge → hasil ukur alat XRF TrueX (satu pembacaan per kiriman, foto opsional).
  // Satu-satunya jalur data alat ke server; otentikasi = token agent counter (header).
  app.post('/api/agent/xrf-readings', { bodyLimit: 8 * 1024 * 1024 }, async (req) => {
    const tgt = await edgeTarget(String(req.headers['x-agent-token'] ?? ''));
    if (!tgt) throw new HttpError(401, 'Token agent tidak valid');
    if (!tgt.counterId) throw new HttpError(409, 'Akun edge ini belum memasang tablet pelanggan di counter mana pun');
    const c = { id: tgt.counterId };
    const b = (req.body ?? {}) as { reading?: unknown; photo?: string; photoType?: string };
    const why = checkReading(b.reading);
    if (why) throw bad(`Pembacaan XRF ditolak: ${why}`);
    let photo: { buf: Buffer; ext: string } | undefined;
    if (typeof b.photo === 'string' && b.photo.length) {
      const buf = Buffer.from(b.photo, 'base64');
      const png = buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      const jpg = buf[0] === 0xff && buf[1] === 0xd8;
      if (!png && !jpg) throw bad('Foto XRF harus PNG atau JPEG');
      photo = { buf, ext: png ? 'png' : 'jpg' };
    }
    const r = await saveReading(b.reading as TruexReading, c.id, photo);
    if (r.created) await audit(null, 'tablet-edge', 'xrf_device.received', { readingNo: (b.reading as TruexReading).readingNo });
    if (r.created) touchXrfRun(c.id);
    await publishUnassigned(c.id);
    return { ok: true, id: r.id, created: r.created };
  });

  app.get('/ws/agent', { websocket: true }, async (ws, req) => {
    const token = String(req.headers['x-agent-token'] ?? '');
    const tgt = await edgeTarget(token);
    if (!tgt) return ws.close(4001, 'unauthorized');
    // The token lookup is async: a socket that closed meanwhile must not replace a newer one.
    if (ws.readyState !== ws.OPEN) return;
    if (tgt.staff) {
      // Signed-in edge: remember it per account so it can follow the account's tablet.
      const set = edgeSockets.get(tgt.staff.id) ?? new Set();
      set.add(ws);
      edgeSockets.set(tgt.staff.id, set);
      ws.on('close', () => {
        set.delete(ws);
        if (!set.size) edgeSockets.delete(tgt.staff!.id);
      });
      void q('UPDATE edge_logins SET last_seen_at = now() WHERE token = $1', [token]);
    }
    const c = tgt.counterId
      ? await one('SELECT c.id, c.nama, b.nama AS branch FROM counters c JOIN branches b ON b.id = c.branch_id WHERE c.id = $1', [tgt.counterId])
      : null;
    ws.send(
      JSON.stringify({
        type: 'edge_assign',
        account: tgt.staff ? { nama: tgt.staff.nama } : null,
        counter: c ? { id: c.id, nama: c.nama, branch: c.branch } : null,
        reason: c ? null : 'Akun ini belum memasang tablet pelanggan. Pasang tablet (QR atau login) — edge langsung tersambung ke counter yang sama.',
      }),
    );
    if (!c) return; // waits; reconnected as soon as the account pairs a tablet
    app.log.info(`agent online: ${c.nama}${tgt.staff ? ` (akun ${tgt.staff.nama})` : ''}`);
    joinAgent(c.id, ws);
  });
}
