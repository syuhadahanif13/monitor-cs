// Transaksi di konsol CS: mulai, data pelanggan, tahap, harga, persetujuan, pembayaran, batal.
import type { FastifyInstance } from 'fastify';
import {
  stepsFor,
  kadarAcuan,
  labelAcuan,
  type MetodeBayar,
  type PembayaranBeli,
  isMetodeBayar,
  GOOGLE_REVIEW_LABEL,
  JENIS_TX_PILIHAN,
  barangDitolak,
  type GoogleReview,
  waNumber,
  type StepKey,
  ID_JENIS_LABEL,
  idKey,
  simBerNik,
  type IdJenis,
  teksPembatalan,
  finalPhase,
  hargaItem,
  karat,
  nilaiPhase,
  totalTx,
  BIAYA_METERAI,
  BIAYA_TRANSFER,
  buktiRekeningKurang,
  cekRencanaSplit,
  SPLIT_BILL_MAKS,
  SPLIT_BILL_MIN,
  STATUS_LABEL,
  STATUS_MANUAL,
  type TxJenis,
  type TxStatus,
  BERKAS_LABEL,
  MAKS_BERKAS,
  umur,
} from '@rajaemas/shared';
import { cleanAgama, cleanDob, readIdDoc, readKtp, tglLahirSah } from '../ktp.ts';
import { IdvError, idvEnabled, verifyIdentity } from '../idv.ts';
import { enqueueVerifiedCustomerByNik } from '../customerverified.ts';
import { audit, one, pool, q } from '../db.ts';
import { env } from '../env.ts';
import { reportSlug, type StaffSession } from '../auth.ts';
import { loadTx, loadTxMany, notaUrlOf, hasilUrlOf, berkasUrlOf } from '../txview.ts';
import { fileUrl, saveFile, readStored, kompres, kirimFilePribadi } from '../storage.ts';
import { frameTerbaru, publishTx, sendTx, sendScaleRoi, sendAirRoi, publishUnassigned, setPreview } from '../realtime.ts';
import { prepareFrame, stopWeighing } from '../scale.ts';
import { batalPanggil, catatLayanan, layaniPanggilan, panggil, rapikanTiket, tiketBelumDimulai } from '../antrian.ts';
import { labelDariJawaban, simpanLatih } from '../airlatih.ts';
import { keepAirRead, readAirFrame } from '../airvision.ts';
import { docUrl } from '../documents.ts';
import { putuskanKedaluwarsa } from './konfirmasiharga.ts';
import { hargaJualCabang } from '../hargajual.ts';
import { cariPelangganIonbit } from '../ionbitpelanggan.ts';
import {
  HttpError,
  TANPA_HARGA,
  autoWhatsApp,
  bad,
  batalkan,
  kirimHasilPeriksa,
  cakupanFinance,
  cleanAlasan,
  counterForStaff,
  decodeUpload,
  hargaCabang,
  idvRef,
  ktpRef,
  nextTxNo,
  parseIdvRef,
  parseKtpRef,
  payout,
  pusatOf,
  simpanMentahKtp,
  staffOf,
  stepGuard,
  txForStaff,
  txForStaffLintas,
} from './bersama.ts';

/**
 * Photos of the cash that changed hands, with the amount each one shows. Beli: tunai → paid_proof_path, tunai + transfer
 * → paid_proof2_path (the cash part), split → every cash part of bukti_bagian. Jual paid in cash: the hand-over photo.
 */
export function buktiTunaiOf(
  total: number | string | null,
  pembayaran: { metode?: string; tunai?: number | null } | null,
  paidProof: string | null,
  paidProof2: string | null,
  bagian: { cara?: string; jumlah?: number; path?: string | null }[] | null,
): { url: string; jumlah: number | null }[] {
  const m = pembayaran?.metode;
  const url = (p: string | null | undefined) => fileUrl(p) as string;
  if (m === 'tunai' && paidProof) return [{ url: url(paidProof), jumlah: total == null ? null : Number(total) }];
  if (m === 'campuran' && paidProof2) return [{ url: url(paidProof2), jumlah: pembayaran?.tunai ?? null }];
  if (m === 'bagi')
    return (Array.isArray(bagian) ? bagian : []).filter((b) => b.cara === 'tunai' && b.path).map((b) => ({ url: url(b.path), jumlah: b.jumlah ?? null }));
  return [];
}

export async function transaksiRoutes(app: FastifyInstance) {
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
      const frame = await frameTerbaru(cid, 'baki');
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
    const frame = await frameTerbaru(cid, 'timbangan');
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
    const frame = await frameTerbaru(cid, 'air');
    if (!frame) throw bad('Kamera timbangan air belum mengirim gambar — nyalakan pratinjau kamera dulu');
    return reply.type('image/jpeg').header('cache-control', 'no-store').send(await prepareFrame(frame, c.air_roi));
  });

  // AI reads the water-scale display (weight, or the gold content after the test) from its camera. The console asks whenever the display changed.
  const airBusy = new Set<string>();
  app.post('/api/counters/:cid/air-baca', async (req) => {
    const s = staffOf(req);
    const { cid } = req.params as { cid: string };
    const c = await counterForStaff(s, cid);
    const frame = await frameTerbaru(cid, 'air', 5000);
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
      googleReviewSudah: !!c.google_review_sudah,
    };
  });

  // Returning customer from the old CRM (IONBIT): matched by NIK (searched by the KTP name) or by the exact phone
  // number. Fills the phone number and whether they already reviewed the shop on Google Maps.
  app.post('/api/customers/ionbit', async (req) => {
    staffOf(req);
    const b = (req.body ?? {}) as { nik?: string; nama?: string; hp?: string };
    try {
      const p = await cariPelangganIonbit({ nik: b.nik, nama: b.nama, hp: b.hp });
      return p ? { found: true, ...p } : { found: false };
    } catch (e: any) {
      req.log.warn({ err: e?.message }, 'cari pelanggan IONBIT');
      return { found: false, error: 'CRM IONBIT tidak dapat dihubungi' };
    }
  });

  // The ID photo of a transaction: staff of its branch (console, Head Store, history), finance within its scope,
  // superadmin — the same people who may open the raw photos. Every opening is audited.
  app.get('/api/tx/:id/ktp', async (req, reply) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    // ?ke=2: KTP pemilik rekening 2 (split atas nama orang lain)
    const ke2 = (req.query as { ke?: string }).ke === '2';
    const t = /^[0-9a-f-]{36}$/.test(id)
      ? await one(`SELECT id, branch_id, ${ke2 ? "split_pihak2->>'ktp_path'" : 'ktp_path'} AS ktp_path FROM transactions WHERE id = $1`, [id])
      : null;
    if (!t || !(await fotoMentahBoleh(s, t.branch_id))) throw new HttpError(404, 'Transaksi tidak ditemukan');
    if (!t.ktp_path) throw new HttpError(404, 'Foto identitas tidak ada');
    await audit(t.id, s.nama, 'ktp.buka', { role: s.role, ...(ke2 ? { ke: 2 } : {}) });
    // A short-lived link (presigned S3 / signed /api/berkas) instead of the bytes through this pod.
    return kirimFilePribadi(req, reply, t.ktp_path);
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
      buybackLm?: boolean | null;
    };
    const jenis = body.jenis && (JENIS_TX_PILIHAN as readonly string[]).includes(body.jenis) ? body.jenis : 'jual';
    const buybackLm = jenis === 'jual' && typeof body.buybackLm === 'boolean' ? body.buybackLm : null;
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
    // Religion and city are required too (not for demo accounts; a passport carries no religion).
    if (!demo && idJenis !== 'paspor' && !agama) throw bad('Agama pelanggan wajib diisi');
    if (!demo && !kota) throw bad('Kota/Kabupaten pelanggan wajib diisi');
    const tglLahir = cleanDob(body.customer?.tglLahir);
    // A newer SIM whose number is the NIK: keyed by the NIK and checked against Dukcapil like a KTP.
    const simNik = idJenis === 'sim' && simBerNik(idNomor, tglLahir);
    const cust: { nama: string; nik: string; hp: string; tglLahir?: string; alamat?: string; agama?: string; kota?: string; idJenis?: IdJenis; idNomor?: string; kewarganegaraan?: string } = {
      nama: String(body.customer?.nama ?? '').trim().toUpperCase(),
      ...(alamat ? { alamat } : {}),
      ...(agama ? { agama } : {}),
      ...(kota ? { kota } : {}),
      nik: idJenis === 'ktp' ? String(body.customer?.nik ?? '').replace(/\D/g, '') : simNik ? idNomor : idKey(idJenis, idNomor),
      hp: String(body.customer?.hp ?? '').replace(/[^\d+]/g, ''),
      ...(idJenis === 'ktp' ? {} : { idJenis, idNomor, kewarganegaraan }),
    };
    if (!cust.nama) throw bad('Nama pelanggan wajib diisi');
    if (idJenis === 'ktp' && cust.nik.length !== 16) throw bad('NIK harus 16 digit');
    // every jual needs it too: under 21 a parent's consent is required
    if (!tglLahir && (idJenis !== 'ktp' || (jenis === 'jual' && !demo))) throw bad('Tanggal lahir wajib diisi');
    if (jenis === 'jual' && !demo && !tglLahirSah(tglLahir)) throw bad('Tanggal lahir tidak valid');
    let idv: Record<string, unknown> | null = null;
    if (idJenis !== 'ktp' && !simNik) {
      idv = { result: 'override', alasan: `Identitas ${docLabel}${idJenis === 'sim' ? ' (nomor belum NIK)' : ''} — tanpa verifikasi Dukcapil`, by: s.nama, dokumen: idJenis };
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
    const hj = jenis === 'beli' ? await hargaJualCabang(s.branchId) : null;
    if (jenis === 'beli' && !hj) throw bad('Daftar harga jual belum tersedia — cek koneksi server ke Google Sheet harga');
    // Already reviewed the shop on Google Maps: in an earlier transaction here, or in the old CRM (IONBIT, asked again
    // here so the browser cannot claim it; usually still in memory from the form's lookup, and never waited on long).
    const [lokal, ionbit] = await Promise.all([
      one('SELECT google_review_sudah FROM customers WHERE nik = $1', [cust.nik]),
      demo
        ? null
        : Promise.race([
            cariPelangganIonbit({ nik: idJenis === 'ktp' ? cust.nik : null, nama: cust.nama, hp: cust.hp }).catch(() => null),
            new Promise<null>((r) => setTimeout(() => r(null), 3000)),
          ]),
    ]);
    const sudahUlasan = !!lokal?.google_review_sudah || !!ionbit?.sudahUlasan;
    // The check at the top ran before the identity checks above (seconds, IONBIT up to 3 s): a second click on
    // "Mulai transaksi" in that time passed it too and made a second transaction for the same queue ticket. The counter
    // row is locked now and checked again, so only one request creates the transaction; the same customer's repeat
    // within 2 minutes gets that transaction back instead of an error.
    const client = await pool.connect();
    let t: { id: string; no: string };
    let lama: { id: string | null } = { id: null };
    let sudahAda: string | null = null;
    try {
      await client.query('BEGIN');
      const kunci = (await client.query('SELECT active_tx_id FROM counters WHERE id = $1 FOR UPDATE', [cid])).rows[0];
      const cur = kunci?.active_tx_id
        ? (
            await client.query(
              `SELECT id, staff_id, customer->>'nik' AS nik, created_at > now() - interval '2 minutes' AS baru FROM transactions WHERE id = $1 AND status = 'aktif'`,
              [kunci.active_tx_id],
            )
          ).rows[0]
        : null;
      if (cur) {
        if (cur.baru && cur.staff_id === s.sid && cur.nik === cust.nik) sudahAda = cur.id;
        else throw bad('Masih ada transaksi aktif di counter ini');
        await client.query('ROLLBACK');
      } else {
        const no = await nextTxNo(client);
        t = (
          await client.query(
            `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, ktp_path, idv, jenis, harga_tabel, harga_jual, demo,
                                       google_review, google_reviewed_at, biaya_meterai, biaya_transfer, buyback_lm)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, CASE WHEN $13 THEN 'sudah' ELSE 'belum' END, CASE WHEN $13 THEN now() END, $14, $15, $16) RETURNING id, no`,
            [no, s.branchId, cid, s.sid, JSON.stringify({ ...cust, tglLahir: tglLahir ?? undefined }), harga.hargaMurni, ktpPath, idv && JSON.stringify(idv), jenis, hargaTabel && JSON.stringify(hargaTabel), hj && JSON.stringify(hj), demo, sudahUlasan,
             // Jual: the e-meterai fee is taken off the seller's total, only while e-meterai is switched on (Pengaturan)
             jenis === 'jual' && env.ezMeteraiAktif ? BIAYA_METERAI : 0,
             // Jual: the bank admin fee for a non-BCA payout (applies only when such an account is chosen, see potonganTransfer)
             jenis === 'jual' ? BIAYA_TRANSFER : 0,
             buybackLm],
          )
        ).rows[0];
        await client.query('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [t.id, cid]);
        await client.query('COMMIT');
        lama = { id: kunci?.active_tx_id ?? null };
      }
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    if (sudahAda) {
      await audit(sudahAda, s.nama, 'tx.create.ganda', { jenis });
      return { id: sudahAda };
    }
    const no = t!.no;
    if (ktpPath) await q('UPDATE foto_mentah SET tx_id = $1 WHERE ktp_path = $2 AND tx_id IS NULL', [t!.id, ktpPath]);
    await q(
      `INSERT INTO customers (nik, nama, tgl_lahir, hp, tx_count, last_tx_at, id_jenis, kewarganegaraan, alamat, agama, kota, ionbit_id, google_review_sudah)
       VALUES ($1,$2,$3,$4,1,now(),$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (nik) DO UPDATE SET hp = COALESCE(NULLIF(EXCLUDED.hp, ''), customers.hp),
         ionbit_id = COALESCE(EXCLUDED.ionbit_id, customers.ionbit_id), google_review_sudah = customers.google_review_sudah OR EXCLUDED.google_review_sudah,
         alamat = COALESCE(NULLIF(EXCLUDED.alamat, ''), customers.alamat),
         agama = COALESCE(EXCLUDED.agama, customers.agama), kota = COALESCE(EXCLUDED.kota, customers.kota),
         id_jenis = EXCLUDED.id_jenis, kewarganegaraan = COALESCE(EXCLUDED.kewarganegaraan, customers.kewarganegaraan),
         tx_count = customers.tx_count + 1, last_tx_at = now(), updated_at = now(),
         nama = CASE WHEN customers.verified_at IS NULL THEN EXCLUDED.nama ELSE customers.nama END,
         tgl_lahir = CASE WHEN customers.verified_at IS NULL THEN COALESCE(EXCLUDED.tgl_lahir, customers.tgl_lahir) ELSE customers.tgl_lahir END`,
      [cust.nik, cust.nama, tglLahir, cust.hp, idJenis, idJenis === 'ktp' ? null : kewarganegaraan || null, alamat || null, agama, kota || null, ionbit?.id ?? null, sudahUlasan],
    );
    if (ionbit) await audit(t!.id, s.nama, 'pelanggan.ionbit', { id: ionbit!.id, cocok: ionbit.cocok, sudahUlasan: ionbit.sudahUlasan, transaksi: ionbit.transaksi });
    await audit(t!.id, s.nama, 'tx.create', { no, hargaMurni: harga.hargaMurni, jenis, buybackLm, hargaJual: hj && { produk: hj.produk.length, diambil: hj.diambil }, hargaTabel: hargaTabel && { wilayah: hargaTabel.wilayahKarat.nama, diperbarui: hargaTabel.diperbarui },
      // which prices were the store's manual ones when this transaction froze its list
      hargaManual: [...Object.keys(hargaTabel?.manual?.karat ?? {}), ...Object.keys(hargaTabel?.manual?.lm ?? {}), ...(hj?.produk.filter((p) => p.manual).map((p) => p.sku) ?? [])] });
    if (idv) await audit(t!.id, s.nama, idv.result === 'verified' ? 'idv.verified' : 'idv.override', idv);
    // Customer verified lewat transaksi diterbitkan ke Rapig/antrian lewat
    // outbox; override (SIM/paspor/demo/tanpa Dukcapil) tidak. Gagal enqueue
    // tidak menggagalkan transaksi — backfill publisher menyusulinya.
    if (idv?.result === 'verified' && !demo) {
      try {
        await enqueueVerifiedCustomerByNik(cust.nik, { verifiedBy: s.nama });
      } catch (e) {
        req.log.warn({ err: e }, 'enqueue customer verified gagal — backfill menyusul');
      }
    }
    await publishTx(cid);
    await publishUnassigned(cid); // a new customer: the previous one's XRF readings leave the list
    // The previous customer's transaction was done but never closed: the queue machine still has that ticket open.
    if (lama?.id) await catatLayanan('service.finished', lama.id, { diganti: true });
    if (!demo) await layaniPanggilan(cid, t!.id);
    await catatLayanan('service.started', t!.id);
    return { id: t!.id };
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
  // Required letters of a jual (parent's consent, Surat Kuasa, the owner's KTP): private, every opening audited. A new
  // upload replaces the old one, which is kept. Possible until the Head Store has validated the transaction.
  app.post('/api/tx/:id/berkas/:jenis', { bodyLimit: 15 * 1024 * 1024 }, async (req) => {
    const s = staffOf(req);
    const { id, jenis } = req.params as { id: string; jenis: string };
    if (!Object.hasOwn(BERKAS_LABEL, jenis)) throw bad('Jenis berkas tidak dikenal');
    const t = await txForStaff(s, id);
    if (t.jenis !== 'jual') throw bad('Berkas ini hanya untuk transaksi jual');
    if (t.status !== 'aktif' && t.status !== 'menunggu_validasi') throw bad('Transaksi sudah divalidasi atau selesai');
    const f = decodeUpload(String((req.body as { file?: string } | null)?.file ?? ''), true);
    if (f.buf.length > MAKS_BERKAS) throw bad('Ukuran berkas maksimal 10 MB');
    const path = await saveFile(jenis === 'ktp_pemilik' && f.ext !== 'pdf' ? 'ktp' : 'berkas-wajib', f.buf, f.ext);
    const client = await pool.connect();
    let ganti = 0;
    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM transactions WHERE id = $1 FOR UPDATE', [id]); // two uploads at once: one after the other
      ganti = (await client.query('UPDATE berkas_wajib SET diganti_at = now() WHERE tx_id = $1 AND jenis = $2 AND diganti_at IS NULL', [id, jenis])).rowCount ?? 0;
      await client.query('INSERT INTO berkas_wajib (tx_id, jenis, path, oleh) VALUES ($1, $2, $3, $4)', [id, jenis, path, s.nama]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    await audit(id, s.nama, 'berkas.unggah', { jenis, path, ganti: ganti > 0 });
    await publishTx(t.counter_id);
    return { ok: true };
  });
  app.get('/api/tx/:id/berkas/:jenis', async (req, reply) => {
    const s = staffOf(req);
    const { id, jenis } = req.params as { id: string; jenis: string };
    const t = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT branch_id FROM transactions WHERE id = $1', [id]) : null;
    if (!t || !(await fotoMentahBoleh(s, t.branch_id))) throw new HttpError(404, 'Transaksi tidak ditemukan');
    const f = await one('SELECT path FROM berkas_wajib WHERE tx_id = $1 AND jenis = $2 AND diganti_at IS NULL', [id, jenis]);
    if (!f) throw new HttpError(404, 'Berkas tidak ada');
    await audit(id, s.nama, 'berkas.buka', { role: s.role, jenis });
    return kirimFilePribadi(req, reply, f.path);
  });
  // The birth date of a running jual that has none (started as Cek Emas, or before it was required). Never changes one
  // that is there: that one may be verified.
  app.post('/api/tx/:id/tgl-lahir', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const t = await txForStaff(s, id);
    if (t.status !== 'aktif') throw bad('Transaksi tidak aktif');
    if (umur(t.customer?.tglLahir) != null) throw bad('Tanggal lahir sudah terisi');
    const tgl = cleanDob((req.body as { tglLahir?: string } | null)?.tglLahir);
    if (!tglLahirSah(tgl)) throw bad('Tanggal lahir tidak valid');
    await q(`UPDATE transactions SET customer = customer || jsonb_build_object('tglLahir', $2::text) WHERE id = $1`, [id, tgl]);
    await audit(id, s.nama, 'tx.tgl_lahir', { tglLahir: tgl });
    await publishTx(t.counter_id);
    return { ok: true };
  });
  // Staff-only attachments of the combined page /berkas: whether an ID photo is kept (opened through /api/tx/:id/ktp,
  // audited) and the photos of the cash that changed hands. The public /api/public/berkas never carries them.
  app.get('/api/tx/:id/lampiran', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const t = /^[0-9a-f-]{36}$/.test(id)
      ? await one(
          `SELECT branch_id, total, pembayaran, paid_proof_path, paid_proof2_path, bukti_bagian, ktp_path IS NOT NULL AS ktp,
                  (split_pihak2->>'ktp_path') IS NOT NULL AS ktp2,
                  ARRAY(SELECT jenis FROM berkas_wajib w WHERE w.tx_id = transactions.id AND w.diganti_at IS NULL ORDER BY jenis) AS berkas, customer->>'idJenis' AS id_jenis
             FROM transactions WHERE id = $1`,
          [id],
        )
      : null;
    if (!t || !(await fotoMentahBoleh(s, t.branch_id))) throw new HttpError(404, 'Transaksi tidak ditemukan');
    return {
      ktp: t.ktp,
      ktp2: t.ktp2,
      idJenis: t.id_jenis ?? null,
      berkas: t.berkas,
      tunai: buktiTunaiOf(t.total, t.pembayaran, t.paid_proof_path, t.paid_proof2_path, t.bukti_bagian),
    };
  });
  app.get('/api/foto-mentah/:id', async (req, reply) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const f = /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT branch_id, path, tx_id FROM foto_mentah WHERE id = $1', [id]) : null;
    if (!f || !(await fotoMentahBoleh(s, f.branch_id))) throw new HttpError(404, 'Foto tidak ditemukan');
    await audit(f.tx_id, s.nama, 'foto_mentah.buka', { id });
    return kirimFilePribadi(req, reply, f.path);
  });

  // Who may pick which branches in the history: admin pusat (superadmin) every branch, Finance the branches of its
  // group (or every branch for finance pusat), everyone else only their own. null = every branch.
  const cakupanRiwayat = async (s: StaffSession): Promise<string[] | null> =>
    s.role === 'superadmin' ? null : s.role === 'finance' ? (await cakupanFinance(s)).cabang : [s.branchId];

  // Filter choices for the history page: the branches in reach and the staff who served there.
  app.get('/api/transactions/pilihan', async (req) => {
    const s = staffOf(req);
    const cabang = await cakupanRiwayat(s);
    const branches = await q(`SELECT id, kode, nama FROM branches WHERE NOT gudang AND ($1::uuid[] IS NULL OR id = ANY($1)) ORDER BY nama`, [cabang]);
    // everyone who ever opened a transaction in reach, active or not (old CS still appear in old history)
    const staff = await q(
      `SELECT s.id, s.nama, s.role, s.active, s.branch_id FROM staff s
        WHERE EXISTS (SELECT 1 FROM transactions t WHERE t.staff_id = s.id AND ($1::uuid[] IS NULL OR t.branch_id = ANY($1)))
        ORDER BY s.nama`,
      [cabang],
    );
    return { branches, staff: staff.map((x) => ({ id: x.id, nama: x.nama, role: x.role, active: x.active, branchId: x.branch_id })) };
  });

  // History. Branch staff (CS, admin, Head Store, Checker): their branch. Admin pusat (superadmin): every branch.
  // Finance: the branches of its group, or every branch (finance pusat). Filters: ?branch= (in reach), ?staff=,
  // ?jenis=, ?dari= / ?sampai= (dates, WIB, inclusive), ?status=, ?q= number/name/phone; ?sebelum= (ISO) pages back.
  app.get('/api/transactions', async (req) => {
    const s = staffOf(req);
    const f = req.query as { q?: string; branch?: string; sebelum?: string; status?: string; staff?: string; jenis?: string; dari?: string; sampai?: string };
    let cabang = await cakupanRiwayat(s);
    if (f.branch && /^[0-9a-f-]{36}$/.test(f.branch)) cabang = !cabang || cabang.includes(f.branch) ? [f.branch] : [];
    const sebelum = f.sebelum && !Number.isNaN(Date.parse(f.sebelum)) ? new Date(f.sebelum) : null;
    const status = f.status === 'tidak_berlaku' ? null : f.status && /^[a-z_]{2,30}$/.test(f.status) ? f.status : null;
    const tgl = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
    const petugas = f.staff && /^[0-9a-f-]{36}$/.test(f.staff) ? f.staff : null;
    // jual_perhiasan / jual_lm: the two kinds of jual (jual = all of them, also from before the split)
    const lm = f.jenis === 'jual_lm' ? true : f.jenis === 'jual_perhiasan' ? false : null;
    const jenis = lm != null ? 'jual' : f.jenis && /^[a-z]{2,10}$/.test(f.jenis) ? f.jenis : null;
    const cari = f.q?.trim().slice(0, 60) || null;
    const cariHp = cari && /^\+?[\d\s-]{6,}$/.test(cari) ? cari.replace(/\D/g, '').replace(/^(62|0)/, '') : null;
    const rows = await q(
      `SELECT t.id, t.no, t.status, t.step, t.customer->>'nama' AS nama, t.customer->>'hp' AS hp, t.total, t.created_at, t.rating,
              t.jenis, t.buyback_lm, t.demo, t.google_review, t.google_review_bukti_path, s.nama AS staff, t.batal_kode, t.batal_alasan, t.batal_catatan, t.batal_oleh,
              t.invalid_at, t.invalid_alasan, b.nama AS branch, t.hs_validated_nama, t.paid_by_nama, t.paid_at, t.wa_sent_at,
              t.pembayaran, t.paid_proof_path, t.paid_proof2_path, t.bukti_bagian,
              (SELECT count(*)::int FROM foto_mentah f WHERE f.tx_id = t.id) AS foto_mentah,
              (SELECT count(*)::int FROM tablet_foto f WHERE f.tx_id = t.id) AS foto_tablet,
              (t.ktp_path IS NOT NULL) AS ada_ktp,
              COALESCE((SELECT json_agg(json_build_object('id', d.id, 'kind', d.kind, 'no', d.no) ORDER BY d.signed_at)
                          FROM documents d WHERE d.tx_id = t.id), '[]') AS docs,
              COALESCE((SELECT json_agg(json_build_object('id', i.id, 'no', i.no, 'nama', i.nama) ORDER BY i.no)
                          FROM items i WHERE i.tx_id = t.id AND EXISTS (SELECT 1 FROM xrf_measurements x WHERE x.item_id = i.id AND NOT x.excluded)), '[]') AS xrf
         FROM transactions t JOIN staff s ON s.id = t.staff_id JOIN branches b ON b.id = t.branch_id
        WHERE ($1::uuid[] IS NULL OR t.branch_id = ANY($1))
          AND ($2::text IS NULL OR t.no ILIKE '%' || $2 || '%' OR t.customer->>'nama' ILIKE '%' || $2 || '%'
               OR ($10::text IS NOT NULL AND regexp_replace(COALESCE(t.customer->>'hp', ''), '\D', '', 'g') LIKE '%' || $10 || '%'))
          AND ($3::timestamptz IS NULL OR t.created_at < $3)
          AND ($4::text IS NULL OR t.status = $4) AND (NOT $5 OR t.invalid_at IS NOT NULL)
          AND ($6::uuid IS NULL OR t.staff_id = $6)
          AND ($7::text IS NULL OR t.jenis = $7) AND ($12::boolean IS NULL OR t.buyback_lm = $12)
          AND ($8::date IS NULL OR t.created_at >= ($8::date)::timestamp AT TIME ZONE 'Asia/Jakarta')
          AND ($9::date IS NULL OR t.created_at < ($9::date + 1)::timestamp AT TIME ZONE 'Asia/Jakarta')
          -- a CS does not see another CS's transaction while it is still running (see bukanMilikCs)
          AND ($11::uuid IS NULL OR t.status <> 'aktif' OR t.staff_id = $11)
        ORDER BY t.created_at DESC LIMIT 100`,
      [cabang, cari, sebelum, status, f.status === 'tidak_berlaku', petugas, jenis, tgl(f.dari), tgl(f.sampai), cariHp, s.role === 'cs' ? s.sid : null, lm],
    );
    // Ringkasan: per item its name, fineness, price (as on the nota) and tray photo; LM bars for beli emas.
    const ringkasan = new Map(
      (await loadTxMany(rows.map((r) => r.id))).map((tx) => [
        tx.id,
        tx.jenis === 'beli'
          ? (tx.beli ?? []).map((b) => ({ no: b.no, nama: b.nama, sub: b.serial ?? b.jenis, kadar: null, kelas: null, harga: b.harga, foto: null }))
          : tx.items.map((it) => {
              const p = finalPhase(it);
              const k = kadarAcuan(p);
              return {
                no: it.no,
                nama: it.nama,
                sub: it.produkLm ?? it.jenis,
                kadar: k,
                kelas: k == null ? null : (hargaItem(tx, it, p).kelas ?? `${karat(k)}K`),
                harga: tx.jenis === 'cek' ? null : nilaiPhase(tx, it, p),
                foto: p.foto ?? it.awal.foto ?? null,
              };
            }),
      ]),
    );
    return rows.map(({ docs, xrf, google_review_bukti_path, pembayaran, paid_proof_path, paid_proof2_path, bukti_bagian, ...r }) => ({
      ...r,
      buktiTunai: buktiTunaiOf(r.total, pembayaran, paid_proof_path, paid_proof2_path, bukti_bagian),
      ringkasan: ringkasan.get(r.id) ?? [],
      googleReviewBuktiUrl: fileUrl(google_review_bukti_path),
      total: r.total == null ? null : Number(r.total),
      notaUrl: notaUrlOf(r.id, r.status),
      hasilUrl: hasilUrlOf(r.id, r.status),
      berkasUrl: berkasUrlOf(r.id, r.status),
      documents: docs.map((d: any) => ({ kind: d.kind, no: d.no, url: docUrl(d.id) })),
      xrf: xrf.map((i: any) => ({ no: i.no, nama: i.nama, url: `/api/public/laporan/${reportSlug(i.id)}/pdf` })), // items with an XRF result: the report PDF
    }));
  });

  // Ubah status manual dari Riwayat (khusus admin pusat): koreksi transaksi yang macet atau salah status. Tahap,
  // waktu selesai/bayar, dan data pembatalan ikut disesuaikan agar daftar Head Store, Finance, dan laporan konsisten;
  // nilai lamanya disimpan di audit log ('tx.status_manual') sehingga bisa dikembalikan.
  app.post('/api/admin/tx/:id/status', async (req) => {
    const s = await pusatOf(req);
    const { id } = req.params as { id: string };
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, 'Transaksi tidak ditemukan');
    const b = (req.body ?? {}) as { status?: string; alasan?: string };
    const alasan = String(b.alasan ?? '').trim().replace(/\s+/g, ' ').slice(0, 300);
    if (alasan.length < 5) throw bad('Tulis alasan perubahan status (minimal 5 huruf)');
    const t = await one(
      `SELECT id, no, jenis, status, step, counter_id, completed_at, paid_at, paid_by, paid_by_nama, paid_proof_path, paid_proof2_path,
              hs_validated_at, hs_validated_by, hs_validated_nama, batal_kode, batal_alasan, batal_catatan, batal_oleh, batal_nama, invalid_at
         FROM transactions WHERE id = $1`,
      [id],
    );
    if (!t) throw new HttpError(404, 'Transaksi tidak ditemukan');
    if (t.invalid_at) throw bad('Transaksi yang sudah diinvalidasi tidak bisa diubah statusnya');
    const pilihan = STATUS_MANUAL[t.jenis as TxJenis] ?? STATUS_MANUAL.jual;
    const ke = String(b.status ?? '') as TxStatus;
    if (!pilihan.includes(ke)) throw bad(`Status tidak tersedia untuk ${t.jenis}`);
    if (ke === t.status) throw bad(`Status sudah ${STATUS_LABEL[ke]}`);

    // The step that belongs to the new status; 'aktif' goes back to the last step before the status-bound ones.
    const beli = t.jenis === 'beli', cek = t.jenis === 'cek';
    const terikat = cek ? ['selesai'] : beli ? ['pembayaran', 'tanda_terima', 'selesai'] : ['headstore', 'pembayaran', 'selesai'];
    const step =
      ke === 'aktif' ? (terikat.includes(t.step) ? (cek ? 'cek' : beli ? 'persetujuan' : 'tinjau') : t.step)
      : ke === 'menunggu_validasi' ? 'headstore'
      : ke === 'menunggu_pembayaran' ? 'pembayaran'
      : ke === 'dibayar' ? 'tanda_terima'
      : ke === 'lunas' || ke === 'dicek' ? 'selesai'
      : t.step; // batal: stays where it stopped
    const selesai = ke === 'lunas' || ke === 'dicek' || ke === 'batal';
    const sudahBayar = ke === 'lunas' || ke === 'dibayar';
    const sebelumBayar = ke === 'aktif' || ke === 'menunggu_validasi' || ke === 'menunggu_pembayaran';
    const sebelumHs = ke === 'aktif' || ke === 'menunggu_validasi';
    const oleh = `${s.nama} (admin pusat)`;

    const r = await q(
      `UPDATE transactions SET status = $2, step = $3,
              completed_at = CASE WHEN $4 THEN COALESCE(completed_at, now()) ELSE NULL END,
              paid_at = CASE WHEN $5 THEN COALESCE(paid_at, now()) WHEN $6 THEN NULL ELSE paid_at END,
              paid_by_nama = CASE WHEN $5 THEN COALESCE(paid_by_nama, $7) WHEN $6 THEN NULL ELSE paid_by_nama END,
              paid_by = CASE WHEN $6 THEN NULL ELSE paid_by END,
              paid_proof_path = CASE WHEN $6 THEN NULL ELSE paid_proof_path END,
              paid_proof2_path = CASE WHEN $6 THEN NULL ELSE paid_proof2_path END,
              bukti_rekening = CASE WHEN $6 THEN '[]' ELSE bukti_rekening END,
              bukti_bagian = CASE WHEN $6 THEN '[]' ELSE bukti_bagian END,
              hs_validated_at = CASE WHEN $8 THEN NULL ELSE hs_validated_at END,
              hs_validated_by = CASE WHEN $8 THEN NULL ELSE hs_validated_by END,
              hs_validated_nama = CASE WHEN $8 THEN NULL ELSE hs_validated_nama END,
              batal_kode = NULL,
              batal_alasan = CASE WHEN $2 = 'batal' THEN 'Dibatalkan admin pusat' ELSE NULL END,
              batal_catatan = CASE WHEN $2 = 'batal' THEN $9 ELSE NULL END,
              batal_oleh = CASE WHEN $2 = 'batal' THEN 'admin_pusat' ELSE NULL END,
              batal_nama = CASE WHEN $2 = 'batal' THEN $10 ELSE NULL END
        WHERE id = $1 AND status = $11 AND invalid_at IS NULL RETURNING id`,
      [t.id, ke, step, selesai, sudahBayar, sebelumBayar, oleh, sebelumHs, alasan, s.nama, t.status],
    );
    if (!r.length) throw new HttpError(409, 'Status transaksi baru saja berubah. Muat ulang lalu coba lagi.');
    const { id: _i, no, jenis, counter_id, invalid_at: _v, ...lama } = t;
    await audit(t.id, oleh, 'tx.status_manual', { no, jenis, dari: { status: t.status, step: t.step }, ke: { status: ke, step }, alasan, sebelumnya: lama });
    if (counter_id) await publishTx(counter_id).catch(() => {});
    return { ok: true, status: ke, step };
  });

  app.post('/api/tx/:id/step', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    // a price-change request past its 30 minutes is settled first (latest price)
    await putuskanKedaluwarsa(id);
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
      `WITH u AS (UPDATE transactions SET step = $1, pembayaran = CASE WHEN jenis = 'beli' THEN NULL ELSE pembayaran END WHERE id = $2)
       INSERT INTO audit_log (tx_id, actor, action, data) VALUES ($2, $3, 'tx.step', $4)`,
      [step, id, s.nama, JSON.stringify({ from: tx.step, to: step })],
    );
    // the screens move to the new step right away; the full state (timeline) follows one round trip later
    sendTx(t.counter_id, { ...tx, step, ...(tx.jenis === 'beli' ? { pembayaran: null } : {}) });
    await publishTx(t.counter_id);
    // Jual: the check is finished (moving past "cek" the first time): the gold content goes to the customer
    if (tx.jenis === 'jual' && keys.indexOf(step) > keys.indexOf('cek') && keys.indexOf(tx.step) <= keys.indexOf('cek'))
      void kirimHasilPeriksa(id).catch((e) => req.log.error(e, 'WhatsApp hasil pemeriksaan'));
    return { ok: true };
  });

  app.post('/api/tx/:id/cancel', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const t = await txForStaff(s, id);
    // Beli: the buyer signed but did not pay after all — nothing was handed over yet, so it can still be cancelled.
    const belumBayar = t.jenis === 'beli' && t.status === 'menunggu_pembayaran';
    if (t.status !== 'aktif' && !belumBayar) throw bad('Transaksi tidak aktif');
    // The payment was recorded and Finance is checking it: money may already be on the account, so Finance decides first.
    if (belumBayar && t.masuk_diajukan_at) throw bad('Pembayaran sedang diverifikasi Head Store / Finance — minta pembayaran dikembalikan ke CS dulu bila pembeli tidak jadi');
    const alasanBatal = cleanAlasan(t.jenis, req.body, true);
    const b = await batalkan(t, alasanBatal, 'petugas', s.nama);
    await audit(id, s.nama, 'tx.cancel', { ...b, alasan: teksPembatalan(b), status: t.status });
    stopWeighing(t.counter_id);
    await publishTx(t.counter_id);
    // the outlet does not accept the gold (anomalous content): the customer still gets the check result
    if (t.jenis === 'jual' && alasanBatal.kode === 'emas_tidak_memenuhi') void kirimHasilPeriksa(id).catch((e) => req.log.error(e, 'WhatsApp hasil pemeriksaan'));
    return { ok: true };
  });

  // Transaction type label (jual / beli; tukar tambah no longer offered) — can be corrected by staff at any time, audited.
  app.post('/api/tx/:id/jenis', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const t = await txForStaff(s, id);
    const jenis = String((req.body as any)?.jenis ?? '');
    if (!(JENIS_TX_PILIHAN as readonly string[]).includes(jenis)) throw bad('Jenis transaksi tidak dikenal');
    // Jual Perhiasan or Buyback LM; not said = as it was. The items must fit the new type.
    const pilihLm = (req.body as any)?.buybackLm;
    const buybackLm: boolean | null = jenis !== 'jual' ? null : typeof pilihLm === 'boolean' ? pilihLm : (t.buyback_lm ?? null);
    for (const it of await q('SELECT no, jenis FROM items WHERE tx_id = $1 ORDER BY no', [id])) {
      const tolak = barangDitolak(buybackLm, it.jenis);
      if (tolak) throw bad(`Item ${it.no} (${it.jenis}): ${tolak}`);
    }
    // Beli has its own flow and items: switching to or from it only before anything was recorded.
    if ((jenis === 'beli') !== (t.jenis === 'beli')) {
      const n = await one(
        'SELECT (SELECT count(*) FROM items WHERE tx_id = $1)::int + (SELECT count(*) FROM beli_items WHERE tx_id = $1)::int AS n',
        [id],
      );
      if (t.status !== 'aktif' || t.step !== 'welcome' || n.n > 0) throw bad('Jenis beli hanya bisa diubah di tahap sambutan, sebelum ada item');
      if (jenis === 'beli') {
        const hj = await hargaJualCabang(t.branch_id);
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
    // a PO is a purchase: leaving beli drops it
    await q(`UPDATE transactions SET jenis = $1, buyback_lm = $3, po = po AND $1 = 'beli', po_estimasi = CASE WHEN $1 = 'beli' THEN po_estimasi END WHERE id = $2`, [jenis, id, buybackLm]);
    await audit(id, s.nama, 'tx.jenis', { from: t.jenis, to: jenis, buybackLm, hargaMurni: baru?.hargaMurni });
    await publishTx(t.counter_id);
    return { ok: true };
  });

  // Google Maps review: CS marks "diminta" when the link was sent/shown and "sudah" once the customer reviewed.
  app.post('/api/tx/:id/google-review', async (req) => {
    const s = staffOf(req);
    // Recorded by the counter (CS asked the customer); other roles only read it in the history.
    if (!['cs', 'admin', 'superadmin'].includes(s.role)) throw new HttpError(403, 'Status ulasan dicatat oleh CS');
    const { id } = req.params as { id: string };
    const t = await txForStaffLintas(s, id);
    const b = (req.body ?? {}) as { status?: string; bukti?: string };
    const status = String(b.status ?? '') as GoogleReview;
    if (!(status in GOOGLE_REVIEW_LABEL)) throw bad('Status ulasan tidak dikenal');
    // "Sudah mengulas" needs a photo of the posted review (CS photographs the customer's screen); the photo alone
    // is enough, and a new one replaces the old one.
    const f = b.bukti ? decodeUpload(b.bukti, false) : null;
    if (status === 'sudah' && !f && !t.google_review_bukti_path) throw bad('Foto ulasan Google pelanggan dulu sebagai bukti');
    const bukti = f ? await saveFile('ulasan', f.buf, f.ext) : null;
    await q(
      `UPDATE transactions SET google_review = $1,
              google_review_requested_at = CASE WHEN $1 = 'belum' THEN NULL ELSE COALESCE(google_review_requested_at, now()) END,
              google_reviewed_at = CASE WHEN $1 = 'sudah' THEN COALESCE(google_reviewed_at, now()) ELSE NULL END,
              google_review_bukti_path = CASE WHEN $1 = 'belum' THEN NULL ELSE COALESCE($3, google_review_bukti_path) END
        WHERE id = $2`,
      [status, id, bukti],
    );
    // the person has reviewed the shop: their next transactions start as "sudah"
    if (status === 'sudah') await q(`UPDATE customers SET google_review_sudah = true WHERE nik = $1`, [t.customer?.nik ?? '']);
    await audit(id, s.nama, 'review.google', { from: t.google_review, to: status, ...(bukti ? { bukti } : {}) });
    await publishTx(t.counter_id);
    return { ok: true };
  });

  // Beli, Persetujuan: CS chooses how the buyer pays (Transfer, Tunai or Split) before the buyer signs on the tablet,
  // which shows it read-only. Split = the plan per company account (see cekRencanaSplit); the proofs follow at
  // Pembayaran. metode null = back to choosing (the tablet waits again).
  app.post('/api/tx/:id/metode-beli', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    await txForStaff(s, id);
    const tx = await loadTx(id);
    if (!tx) throw new HttpError(404, 'Transaksi tidak ditemukan');
    if (tx.jenis !== 'beli' || tx.status !== 'aktif' || tx.step !== 'persetujuan') throw bad('Metode pembayaran dipilih di tahap Persetujuan');
    const body = (req.body ?? {}) as { metode?: string | null; bagian?: { cara?: string; jumlah?: number; untuk?: string }[] };
    let pembayaran: PembayaranBeli | null = null;
    if (body.metode != null) {
      const metode = body.metode;
      if (metode !== 'transfer' && metode !== 'tunai' && metode !== 'bagi') throw bad('Pilih Transfer, Tunai atau Split');
      if (metode === 'bagi') {
        const bagian = (Array.isArray(body.bagian) ? body.bagian : []).map((b) => ({
          cara: (b.cara === 'tunai' ? 'tunai' : b.cara === 'transfer' ? 'transfer' : '') as 'tunai' | 'transfer',
          jumlah: Math.round(Number(b.jumlah)),
          untuk: (b.untuk === 'lm_rei' ? 'lm_rei' : b.untuk === 'lain' ? 'lain' : undefined) as 'lm_rei' | 'lain' | undefined,
        }));
        const salah = cekRencanaSplit(bagian, tx.rekeningBeli ?? []);
        if (salah) throw bad(salah);
        const total = totalTx(tx, 'final');
        const tunai = bagian.filter((b) => b.cara === 'tunai').reduce((n, b) => n + b.jumlah, 0);
        pembayaran = { metode, tunai, transfer: total - tunai, bagian };
      } else pembayaran = { metode };
    }
    await q(`UPDATE transactions SET pembayaran = $1 WHERE id = $2 AND status = 'aktif' AND step = 'persetujuan'`, [pembayaran && JSON.stringify(pembayaran), id]);
    await audit(id, s.nama, 'tx.metode_beli', pembayaran ?? { metode: null });
    await publishTx(tx.counter.id);
    return { ok: true };
  });

  app.post('/api/tx/:id/paid', { bodyLimit: 24 * 1024 * 1024 }, async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const t = await txForStaff(s, id);
    if (t.status !== 'menunggu_pembayaran') throw bad('Transaksi belum siap dibayar');
    const { bukti, bukti2, metode, diterima, tunai, buktiRekening, bagian } = (req.body ?? {}) as {
      bukti?: string;
      bukti2?: string;
      metode?: MetodeBayar;
      diterima?: number;
      tunai?: number;
      /** bars of different brands → more than one company account: the transfer proof per account (lm_rei / lain) */
      buktiRekening?: Partial<Record<'lm_rei' | 'lain', string>>;
      /** split bill: every payment with its proof (transfer proof, or the cash photo) */
      bagian?: { cara?: string; jumlah?: number; bukti?: string }[];
    };
    if (t.jenis === 'beli') {
      // The customer pays Raja Emas: cash at the counter (photo of the cash received), a transfer (proof), or split:
      // part cash, the rest by transfer (both). Required, so the Head Store and Finance see what came in.
      if (!isMetodeBayar(metode)) throw bad('Pilih metode pembayaran');
      const total = Number(t.total);
      if (metode === 'bagi') {
        // Split: 2..SPLIT_BILL_MAKS payments, each a transfer or cash with its own proof, adding up to the total. When CS
        // planned it at Persetujuan (signed by the buyer), every payment follows that plan: only the proofs come here.
        const rencana = (t.pembayaran as PembayaranBeli | null)?.metode === 'bagi' ? ((t.pembayaran as PembayaranBeli).bagian ?? null) : null;
        const list = Array.isArray(bagian) ? bagian : [];
        if (rencana && list.length !== rencana.length) throw bad(`Unggah bukti untuk ${rencana.length} pembayaran`);
        if (list.length < 2) throw bad('Split minimal 2 pembayaran');
        if (list.length > SPLIT_BILL_MAKS) throw bad(`Split paling banyak ${SPLIT_BILL_MAKS} pembayaran`);
        const rapi = list.map((b, i) => {
          const p = rencana?.[i];
          const cara: 'tunai' | 'transfer' | null = p ? p.cara : b.cara === 'tunai' ? 'tunai' : b.cara === 'transfer' ? 'transfer' : null;
          if (!cara) throw bad(`Pembayaran ${i + 1}: pilih tunai atau transfer`);
          const jumlah = p ? p.jumlah : Math.round(Number(b.jumlah));
          if (!Number.isFinite(jumlah) || jumlah < SPLIT_BILL_MIN) throw bad(`Pembayaran ${i + 1}: jumlah minimal Rp${SPLIT_BILL_MIN.toLocaleString('id-ID')}`);
          if (!b.bukti && !(cara === 'tunai' && t.demo)) throw bad(`Pembayaran ${i + 1}: unggah ${cara === 'tunai' ? 'foto uang tunai' : 'bukti transfer'}`);
          return { cara, jumlah, bukti: b.bukti, ...(p?.untuk ? { untuk: p.untuk } : {}) };
        });
        const jumlahSemua = rapi.reduce((s, b) => s + b.jumlah, 0);
        if (jumlahSemua !== total) throw bad(`Jumlah semua pembayaran ${jumlahSemua.toLocaleString('id-ID')} harus sama dengan total ${total.toLocaleString('id-ID')}`);
        const perBagian = [];
        for (const b of rapi) {
          const f = b.bukti ? decodeUpload(b.bukti, b.cara === 'transfer') : null;
          perBagian.push({ cara: b.cara, jumlah: b.jumlah, ...(b.untuk ? { untuk: b.untuk } : {}), path: f ? await saveFile('bukti', f.buf, f.ext) : null });
        }
        const sumTunai = rapi.filter((b) => b.cara === 'tunai').reduce((s, b) => s + b.jumlah, 0);
        const pembayaran: PembayaranBeli = { metode, tunai: sumTunai, transfer: total - sumTunai, bagian: rapi.map(({ cara, jumlah, untuk }) => ({ cara, jumlah, ...(untuk ? { untuk } : {}) })) };
        const r = await q(
          `UPDATE transactions SET paid_proof_path = $1, paid_proof2_path = NULL, pembayaran = $2, masuk_diajukan_at = now(), masuk_diajukan_by = $4, masuk_diajukan_nama = $5,
                  bukti_rekening = '[]', bukti_bagian = $6
            WHERE id = $3 AND status = 'menunggu_pembayaran' RETURNING id`,
          [perBagian.find((b) => b.path)?.path ?? null, JSON.stringify(pembayaran), id, s.sid, s.nama, JSON.stringify(perBagian)],
        );
        if (!r.length) throw bad('Status transaksi sudah berubah — muat ulang halaman');
        await audit(id, s.nama, 'tx.paid', { metode, total, bagian: perBagian, menungguFinance: true });
        await publishTx(t.counter_id);
        return { ok: true, menungguFinance: true };
      }
      const campuran = metode === 'campuran';
      // split: the cash part, the transfer is the rest (both more than zero)
      let bagianTunai: number | null = null;
      if (campuran) {
        bagianTunai = Math.round(Number(tunai));
        if (!Number.isFinite(bagianTunai) || bagianTunai <= 0) throw bad('Isi jumlah yang dibayar tunai');
        if (bagianTunai >= total) throw bad('Jumlah tunai harus kurang dari total — sisanya dibayar transfer');
      }
      const harusTunai = metode === 'tunai' ? total : (bagianTunai ?? 0);
      // the cash photo: bukti for tunai, bukti2 for split (bukti = the transfer proof)
      const fotoTunai = metode === 'tunai' ? bukti : campuran ? bukti2 : undefined;
      // LM Raja Emas and other brands in one nota go to different accounts (see rekeningBeli): one proof per account
      const rekening = (await loadTx(id))?.rekeningBeli ?? [];
      const perRekening = rekening.length > 1 && metode !== 'tunai';
      const kurang = perRekening ? buktiRekeningKurang(rekening, metode, buktiRekening ?? {}) : [];
      if (kurang.length)
        throw bad(
          metode === 'campuran'
            ? 'Unggah bukti transfer ke rekening yang menerima transfer'
            : `Unggah bukti transfer ke ${kurang.map((r) => `${r.bank} ${r.norek} (${r.untuk === 'lm_rei' ? 'LM Raja Emas' : 'LM brand lain'})`).join(' dan ')}`,
        );
      const buktiTransfer = metode === 'tunai' ? undefined : perRekening ? rekening.map((r) => buktiRekening?.[r.untuk]).find(Boolean) : bukti;
      if (metode !== 'tunai' && !buktiTransfer) throw bad('Unggah bukti transfer dari pembeli');
      if (metode !== 'transfer' && !fotoTunai && !t.demo) throw bad('Foto uang tunai yang diterima dari pembeli');
      let uang: number | null = null;
      if (metode !== 'transfer' && diterima != null && diterima !== ('' as any)) {
        uang = Math.round(Number(diterima));
        if (!Number.isFinite(uang) || uang < harusTunai) throw bad(`Uang tunai yang diterima kurang dari ${campuran ? 'bagian tunai' : 'total'}`);
      }
      const simpan = async (d?: string) => {
        const f = d ? decodeUpload(d, true) : null;
        return f ? await saveFile('bukti', f.buf, f.ext) : null;
      };
      const perAkun = perRekening
        ? await Promise.all(
            rekening
              .filter((r) => buktiRekening?.[r.untuk])
              .map(async (r) => ({ untuk: r.untuk, bank: r.bank, norek: r.norek, atasNama: r.atasNama, jumlah: r.jumlah, path: await simpan(buktiRekening![r.untuk]) })),
          )
        : [];
      // the first proof stays in paid_proof_path too, so every screen that knows only one proof still shows one
      const p = perAkun.length ? perAkun[0].path : await simpan(metode === 'tunai' ? fotoTunai : buktiTransfer);
      const p2 = campuran ? await simpan(fotoTunai) : null;
      const pembayaran: PembayaranBeli = campuran ? { metode, tunai: bagianTunai, transfer: total - bagianTunai!, diterima: uang } : { metode, diterima: uang };
      // Recorded, not yet paid: Finance verifies the money came in (transfer on the account, cash handed in) before the
      // bars are handed over. Recording again while Finance has not decided replaces the earlier record.
      const r = await q(
        `UPDATE transactions SET paid_proof_path = $1, paid_proof2_path = $6, pembayaran = $2, masuk_diajukan_at = now(), masuk_diajukan_by = $4, masuk_diajukan_nama = $5,
                bukti_rekening = $7, bukti_bagian = '[]'
          WHERE id = $3 AND status = 'menunggu_pembayaran' RETURNING id`,
        [p, JSON.stringify(pembayaran), id, s.sid, s.nama, p2, JSON.stringify(perAkun)],
      );
      if (!r.length) throw bad('Status transaksi sudah berubah — muat ulang halaman');
      await audit(id, s.nama, 'tx.paid', { bukti: p, ...(p2 ? { bukti2: p2 } : {}), ...(perAkun.length ? { buktiRekening: perAkun } : {}), metode, total, ...(campuran ? { tunai: bagianTunai, transfer: total - bagianTunai! } : {}), diterima: uang, menungguFinance: true });
      await publishTx(t.counter_id);
      return { ok: true, menungguFinance: true };
    }
    await payout(t, s, bukti, (req.body as { bukti2?: string } | null)?.bukti2);
    return { ok: true };
  });

  /**
   * Sell flow: Raja Emas paid the seller (transfer with proof, or cash with optional photo). Only after the
   * Head Store validated it. No receipt signature any more: paid = done, and the customer gets WhatsApp.
   */
}
