// Pengukuran: timbangan air, timbangan (kamera), uji XRF (alat TrueX dan PDF PEDX).
import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import {
  perluBongkar,
  airDilewati,
  airDiwajibkan,
  airTahap,
  type AirLewat,
  type AcuanPilihan,
  densitasDariBerat,
  kadarDariDensitas,
  kadarAcuan,
  labelAcuan,
  lmPakaiKode,
  lmJual,
  kodeLmItem,
  LM_MEREK_LABEL,
  LM_KONDISI_LABEL,
  type LmMerek,
  type LmKondisi,
  serialLm,
  TAHAP_CEK,
  type AirReading,
  type Phase,
  type LmKonfirmasi,
  hargaItem,
  itemBeres,
  lmKonfirmasiKini,
  lmPerluKonfirmasi,
  sidikLm,
  jenisAlur,
  LM_XRF_BAGUS,
  perluFotoBongkar,
  tindakanLmRusak,
} from '@rajaemas/shared';
import { audit, one, q } from '../db.ts';
import { loadTx } from '../txview.ts';
import { saveFile, fileUrl } from '../storage.ts';
import {
  deviceAirReading,
  deviceAirFotoAsync,
  broadcast,
  frameTerbaru,
  publishTx,
  publishUnassigned,
  unassignedXrf,
  room,
  timbanganBasi,
  timbanganDipakai,
  setXrfRun,
  xrfInUse,
  publishXrfRun,
  setAirRun,
  endAirRun,
  XRF_SESI_SQL,
} from '../realtime.ts';
import { readXrfPdf } from '../xrfpdf.ts';
import { frameForReading, startWeighing, stopWeighing } from '../scale.ts';
import { cocokkanLatih } from '../airlatih.ts';
import { airReadById } from '../airvision.ts';
import {
  HttpError,
  bad,
  counterForStaff,
  decodeUpload,
  itemForStaff,
  parsePhase,
  phaseCols,
  phaseOpen,
  simpanMentah,
  staffOf,
} from './bersama.ts';

export async function pengukuranRoutes(app: FastifyInstance) {
  // ---------- Timbangan air (density meter) & pilihan pengukuran untuk harga ----------
  /** Measurements of a phase can change only while that phase is being measured. */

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
    // Jewellery: the water scale comes after the piece was taken apart (customer agreed on the tablet, XRF 2 done)
    const bongkar = perluBongkar(jenisAlur({ jenis: it.jenis, lmKondisi: it.lm_kondisi }), phase);
    if (bongkar && it.awal_bongkar?.status !== 'setuju') throw bad('Timbangan air perhiasan dilakukan setelah dibongkar: tunggu persetujuan bongkar dari pelanggan di tablet');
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
      fotoAlat = await deviceAirFotoAsync(it.counter_id);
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
    const airFrame = fotoAlat ?? baca?.frame ?? (await frameTerbaru(it.counter_id, 'air', 15_000));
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
      ...(bongkar ? { setelahBongkar: true } : {}),
    };
    // Jewellery: a kadar chosen right after XRF 2 was chosen without the water scale; its first reading puts it back to
    // the default, the XRF 2 average (CS may choose again)
    const pilihLagi = bongkar && !list.length;
    // Reading and audit entry in one statement (one round trip to the remote database)
    await q(
      `WITH u AS (UPDATE items SET ${col}_air = $1, ${col}_air_lewat = NULL${pilihLagi ? `, ${col}_acuan = NULL` : ''} WHERE id = $2)
       INSERT INTO audit_log (tx_id, actor, action, data) VALUES ($3, $4, 'item.air', $5)`,
      [JSON.stringify([...list, air]), id, it.tx_id, s.nama, JSON.stringify({ itemId: id, phase, no: list.length + 1, densitas: air.densitas, kadar: air.kadar, sumber: air.sumber, alat: air.alat })],
    );
    // a real reading replaces an earlier skip of this test
    if (it[`${col}_air_lewat`]) await audit(it.tx_id, s.nama, 'item.air_lewat_batal', { itemId: id, phase, karena: 'diukur' });
    endAirRun(it.counter_id, id);
    // screens and the training-picture labels in parallel
    await Promise.all([publishTx(it.counter_id), src.sumber === 'kamera' ? cocokkanLatih(it.counter_id, src) : null]);
    return { ok: true, air };
  });

  // Skipping the water-scale test was removed: it is required. `batal: true` still undoes a skip recorded before,
  // while the phase is being measured.
  app.post('/api/items/:id/air-lewat', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    const b = (req.body ?? {}) as { phase?: string; alasan?: unknown; batal?: boolean };
    const phase = parsePhase(b.phase);
    if (!phaseOpen(it.step, phase)) throw bad('Timbangan air fase ini sudah terkunci');
    const col = phaseCols(phase);
    if (b.batal) {
      if (!it[`${col}_air_lewat`]) throw bad('Timbangan air item ini tidak sedang dilewati');
      await q(`UPDATE items SET ${col}_air_lewat = NULL WHERE id = $1`, [id]);
      await audit(it.tx_id, s.nama, 'item.air_lewat_batal', { itemId: id, phase });
      await publishTx(it.counter_id);
      return { ok: true };
    }
    // The water scale is required and is never skipped any more (2026-12-29): only an older skip can be undone.
    throw bad('Timbangan air wajib dan tidak bisa dilewati');
  });

  // CS opens a check stage on the console: the customer tablet shows that stage, and stays on it when its measurement
  // is saved, until CS opens the next one.
  app.post('/api/items/:id/tahap', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    const b = (req.body ?? {}) as { phase?: string; tahap?: string };
    const phase = parsePhase(b.phase);
    if (!phaseOpen(it.step, phase)) throw bad('Pemeriksaan fase ini tidak sedang terbuka');
    const tahap = TAHAP_CEK.find((t) => t === b.tahap);
    if (!tahap) throw bad('Tahap pemeriksaan tidak dikenal');
    await q('UPDATE transactions SET tahap_tablet = $1 WHERE id = $2', [JSON.stringify({ itemId: id, phase, tahap }), it.tx_id]);
    await publishTx(it.counter_id);
    return { ok: true };
  });

  // CS chooses which single measurement sets the kadar for the price: one XRF point, one water-scale
  // reading, or the XRF average (sumber "rata"). Only while that phase is being measured.
  app.post('/api/items/:id/acuan', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    const b = (req.body ?? {}) as { phase?: string; sumber?: string; id?: string; kadar?: unknown; alasan?: unknown };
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
    } else if (b.sumber === 'ketik') {
      // kadar typed by CS (e.g. one karat lower when the silver content is high): only after a measurement exists
      if (!p.xrf.length && !p.airs?.length) throw bad('Uji kadar dulu sebelum mengetik hasil uji');
      const k = Math.round(Number(b.kadar) * 100) / 100;
      if (!Number.isFinite(k) || k <= 0 || k > 100) throw bad('Kadar harus antara 0 dan 100%');
      const alasan = typeof b.alasan === 'string' && b.alasan.trim() ? b.alasan.trim().slice(0, 120) : null;
      acuan = { sumber: 'ketik', kadar: k, alasan };
    } else throw bad('Pilihan tidak dikenal');
    await q(`UPDATE items SET ${phaseCols(phase)}_acuan = $1 WHERE id = $2`, [JSON.stringify(acuan), id]);
    const chosen = { ...p, acuan };
    await audit(it.tx_id, s.nama, 'item.acuan', { itemId: id, phase, ...acuan, label: labelAcuan(chosen), kadar: kadarAcuan(chosen) });
    await publishTx(it.counter_id);
    return { ok: true };
  });

  // Jual of a logam mulia: checked by its code instead of XRF, scale and water scale. CS types the serial number and
  // the weight printed on the bar and takes a photo of the code; the kadar counts as fine gold and the price is the
  // LM product's. First check only (the bar is not measured again in Validasi). {hapus: true} takes it back.
  // Logam mulia in a Jual: brand (rei / antam / lain), condition (bagus / rusak), and the serial of an LM REI. They
  // decide whether it is checked by its code or tested (see lmPakaiKode); a code recorded before no longer counts when
  // the bar now has to be tested, so it is removed.
  app.post('/api/items/:id/lm-info', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    if (!phaseOpen(it.step, 'awal')) throw bad('Merek dan kondisi LM hanya bisa diubah saat cek emas');
    const tx = (await loadTx(it.tx_id))!;
    const item = tx.items.find((x) => x.id === id)!;
    if (!lmJual(tx.jenis, item)) throw bad('Hanya untuk logam mulia di transaksi jual');
    const b = (req.body ?? {}) as { merek?: unknown; kondisi?: unknown; serial?: unknown };
    const merek = b.merek === undefined ? (item.lmMerek ?? null) : b.merek;
    const kondisi = b.kondisi === undefined ? (item.lmKondisi ?? null) : b.kondisi;
    if (merek !== null && !(typeof merek === 'string' && merek in LM_MEREK_LABEL)) throw bad('Merek LM: rei, antam, atau lain');
    if (kondisi !== null && !(typeof kondisi === 'string' && kondisi in LM_KONDISI_LABEL)) throw bad('Kondisi LM: bagus atau rusak');
    let serial = item.lmSerial ?? null;
    if (b.serial !== undefined) {
      serial = b.serial === null || b.serial === '' ? null : serialLm(b.serial);
      if (b.serial && !serial) throw bad('Nomor seri LM: 3–40 huruf/angka');
    }
    const baru = { ...item, lmMerek: merek as LmMerek | null, lmKondisi: kondisi as LmKondisi | null };
    // a code recorded before the bar had to be tested goes once its brand or condition changes
    const hapusKode = kodeLmItem(item) && !lmPakaiKode(tx.jenis, baru) && (baru.lmMerek !== item.lmMerek || baru.lmKondisi !== item.lmKondisi);
    await q(
      `UPDATE items SET lm_merek = $2, lm_kondisi = $3, lm_serial = $4
         ${hapusKode ? ", awal_acuan = NULL, awal_berat = NULL, awal_berat_src = NULL" : ''}
       WHERE id = $1`,
      [id, merek, kondisi, serial],
    );
    await audit(it.tx_id, s.nama, 'item.lm_info', { itemId: id, merek, kondisi, serial, ...(hapusKode ? { kodeDihapus: true } : {}) });
    await publishTx(it.counter_id);
    return { ok: true };
  });

  // Damaged LM of a high karat class (LM_RUSAK_KONFIRMASI): CS asks the branch's Head Store to confirm the price of these measurements.
  app.post('/api/items/:id/lm-konfirmasi', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    const phase = it.step === 'validasi' ? 'validasi' : 'awal';
    if (!phaseOpen(it.step, phase)) throw bad('Konfirmasi LM rusak diajukan saat cek emas atau validasi');
    const tx = (await loadTx(it.tx_id))!;
    const item = tx.items.find((x) => x.id === id)!;
    if (!itemBeres(item, phase)) throw bad('Selesaikan uji XRF, berat, dan timbangan air dulu');
    if (!lmPerluKonfirmasi(tx, item, item[phase])) throw bad('Item ini tidak memerlukan konfirmasi Head Store');
    if (['diajukan', 'disetujui'].includes(lmKonfirmasiKini(tx, item, item[phase])?.status ?? '')) return { ok: true };
    const k: LmKonfirmasi = { status: 'diajukan', sidik: sidikLm(tx, item, item[phase]), diajukanAt: new Date().toISOString(), diajukanOleh: s.nama };
    await q('UPDATE items SET lm_konfirmasi = $2 WHERE id = $1', [id, JSON.stringify(k)]);
    const h = hargaItem(tx, item, item[phase]);
    await audit(it.tx_id, s.nama, 'item.lm_konfirmasi', { itemId: id, no: item.no, phase, status: 'diajukan', kelas: h.kelas, perGram: h.perGram });
    await publishTx(it.counter_id);
    return { ok: true };
  });

  app.post('/api/items/:id/kode-lm', { bodyLimit: 20 * 1024 * 1024 }, async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    if (!phaseOpen(it.step, 'awal')) throw bad('Kode LM hanya bisa diubah saat cek emas');
    const tx = (await loadTx(it.tx_id))!;
    const item = tx.items.find((x) => x.id === id)!;
    if (!lmJual(tx.jenis, item)) throw bad('Kode LM hanya untuk logam mulia di transaksi jual');
    const b = (req.body ?? {}) as { serial?: unknown; berat?: unknown; image?: string; hapus?: boolean };
    // Since 29 Dec 2026 every bar is tested (good: XRF 3 titik; damaged: like jewellery). A code recorded before may
    // still be taken back.
    if (!lmPakaiKode(tx.jenis, item) && !(b.hapus && kodeLmItem(item)))
      throw bad(item.lmMerek ? `LM diuji dengan XRF (kondisi bagus ${LM_XRF_BAGUS} titik; rusak seperti perhiasan), bukan dengan kode LM` : 'Pilih merek dan kondisi logam mulia dulu');
    const lama = item.awal.acuan?.sumber === 'lm' ? (await one('SELECT awal_acuan FROM items WHERE id = $1', [id])).awal_acuan : null;
    if (b.hapus) {
      if (!lama) throw bad('Kode LM item ini belum dicatat');
      await q(`UPDATE items SET awal_acuan = NULL, awal_berat = NULL, awal_berat_src = NULL WHERE id = $1`, [id]);
      await audit(it.tx_id, s.nama, 'item.kode_lm_hapus', { itemId: id, serial: lama.serial });
      await publishTx(it.counter_id);
      return { ok: true };
    }
    const serial = serialLm(b.serial);
    if (!serial) throw bad('Nomor seri LM: 3–40 huruf/angka');
    const berat = Math.round(Number(b.berat) * 1000) / 1000;
    if (!Number.isFinite(berat) || berat <= 0 || berat > 5000) throw bad('Isi berat yang tertera di LM (gram)');
    // the photo of the code: required the first time (not for demo accounts), kept when only the serial / weight change
    let foto: string | null = lama?.foto ?? null;
    if (b.image) {
      const img = decodeUpload(b.image, false);
      foto = await saveFile('lm', img.buf, img.ext);
    }
    if (!foto && !tx.demo) throw bad('Foto kode LM dulu');
    const acuan: AcuanPilihan = { sumber: 'lm', serial, foto };
    // the photo also shows the item (nota, tablet) when there is no tray photo yet
    await q(
      `UPDATE items SET awal_acuan = $1, awal_berat = $2, awal_berat_src = 'manual', awal_foto = COALESCE(awal_foto, $3) WHERE id = $4`,
      [JSON.stringify(acuan), berat, foto, id],
    );
    await audit(it.tx_id, s.nama, 'item.kode_lm', { itemId: id, serial, berat, foto });
    await publishTx(it.counter_id);
    return { ok: true };
  });

  // Damaged logam mulia, after the customer agreed on the tablet: CS takes the bar out of its packaging (an unknown
  // brand is split open too) and photographs it before XRF 2. Stored in items.awal_bongkar.foto; {hapus: true} removes
  // it (only while no XRF 2 point exists).
  app.post('/api/items/:id/bongkar-foto', { bodyLimit: 20 * 1024 * 1024 }, async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    if (!phaseOpen(it.step, 'awal')) throw bad('Foto hanya bisa diubah saat cek emas');
    if (!perluFotoBongkar(jenisAlur({ jenis: it.jenis, lmKondisi: it.lm_kondisi }))) throw bad('Foto setelah dibuka hanya untuk logam mulia rusak');
    if (it.awal_bongkar?.status !== 'setuju') throw bad('Tunggu persetujuan pelanggan di tablet dulu');
    const b = (req.body ?? {}) as { image?: string; hapus?: boolean };
    if (b.hapus) {
      const xrf2 = await one(`SELECT 1 FROM xrf_measurements WHERE item_id = $1 AND phase = 'awal' AND setelah_bongkar AND NOT excluded LIMIT 1`, [id]);
      if (xrf2) throw bad('Sudah ada hasil XRF 2: foto tidak bisa dihapus');
      await q(`UPDATE items SET awal_bongkar = awal_bongkar - 'foto' - 'fotoAt' - 'fotoOleh' WHERE id = $1`, [id]);
      await audit(it.tx_id, s.nama, 'item.bongkar_foto_hapus', { itemId: id });
      await publishTx(it.counter_id);
      return { ok: true };
    }
    if (!b.image) throw bad('Foto logam mulia dulu');
    const img = decodeUpload(b.image, false);
    const foto = await saveFile('bongkar', img.buf, img.ext);
    const at = new Date().toISOString();
    await q(`UPDATE items SET awal_bongkar = awal_bongkar || $1::jsonb WHERE id = $2`, [JSON.stringify({ foto, fotoAt: at, fotoOleh: s.nama }), id]);
    await audit(it.tx_id, s.nama, 'item.bongkar_foto', { itemId: id, foto, tindakan: tindakanLmRusak(it.lm_merek) });
    await publishTx(it.counter_id);
    return { ok: true };
  });

  // ---------- Weighing (camera-read scale) ----------
  const timbanganBebas = async (cid: string) => {
    const lain = timbanganDipakai(cid);
    if (!lain) return;
    const c = await one<{ nama: string }>('SELECT nama FROM counters WHERE id = $1', [lain]);
    throw new HttpError(409, `Timbangan sedang dipakai ${c?.nama ?? 'counter lain'}: tunggu sampai beratnya ditetapkan atau dibatalkan`);
  };

  app.post('/api/counters/:cid/weighing', async (req) => {
    const s = staffOf(req);
    const { cid } = req.params as { cid: string };
    await counterForStaff(s, cid);
    const { on } = req.body as { on: boolean };
    if (on) {
      // One scale shared through one edge (a Head Store edge): another counter's weighing must finish first.
      await timbanganBebas(cid);
      // a weighing left open too long on the same scale is stopped, so its counter takes no weight meant for this one
      for (const lain of timbanganBasi(cid)) stopWeighing(lain);
      startWeighing(cid);
    } else stopWeighing(cid);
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
    // the shared scale is weighing for another counter: its weight is not this counter's (typing it stays possible)
    if (fromScale) await timbanganBebas(it.counter_id);
    const frame = (fromScale && frameForReading(it.counter_id, value)) || (await frameTerbaru(it.counter_id, 'timbangan'));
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
      const frame = await frameTerbaru(it.counter_id, 'baki');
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
    // damaged logam mulia: XRF 2 only after CS photographed the bar out of its packaging (unknown brand: split open)
    if (on && phase === 'awal' && it.awal_bongkar?.status === 'setuju' && !it.awal_bongkar.foto && perluFotoBongkar(jenisAlur({ jenis: it.jenis, lmKondisi: it.lm_kondisi })))
      throw bad(`Foto logam mulia setelah ${tindakanLmRusak(it.lm_merek)} dulu, baru uji XRF 2`);
    if (on) {
      // One analyzer per branch: another counter's test must finish first.
      const c = await one<{ branch_id: string; nama: string }>('SELECT branch_id, nama FROM counters WHERE id = $1', [it.counter_id]);
      const lain = xrfInUse(c!.branch_id, it.counter_id);
      if (lain)
        throw new HttpError(409, `Alat XRF sedang dipakai ${lain.counterNama ?? 'counter lain'}${lain.oleh ? ` (${lain.oleh})` : ''}: tunggu sampai ujinya selesai`);
      setXrfRun(it.counter_id, { itemId: id, phase, branchId: c!.branch_id, counterNama: c!.nama, oleh: s.nama, txId: it.tx_id });
    } else setXrfRun(it.counter_id, null);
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
    if (on && perluBongkar(jenisAlur({ jenis: it.jenis, lmKondisi: it.lm_kondisi }), phase) && it.awal_bongkar?.status !== 'setuju')
      throw bad('Timbangan air perhiasan dilakukan setelah dibongkar: tunggu persetujuan bongkar dari pelanggan di tablet');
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
    const pdfPath = await saveFile('xrf', pdf, 'pdf');
    for (const [i, p] of result.points.entries()) {
      await q(
        // jewellery: points shot after the customer agreed to take it apart are XRF 2
        `INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, method, measured_at, pdf_path, source_file, row_hash, setelah_bongkar)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, ($3 = 'awal' AND EXISTS (SELECT 1 FROM items WHERE id = $2 AND awal_bongkar->>'status' = 'setuju')))`,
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
    // more points than the minimum are allowed (XRF 1 and XRF 2 alike): no warning about the count
    return { points: result.points, source: result.source, warnings: [...result.warnings] };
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

    // One statement for every chosen reading (remote database: one round trip instead of three per reading plus
    // the audit entry). All or nothing: if one reading is gone or already attached, none is.
    // A reading must be visible from this item's counter (its own or not stamped yet), not attached yet, and taken
    // during the transaction now active (a previous customer's result cannot be attached).
    // No gold found (e.g. a shot at steel or plating): still attached, as Au 0 % — CS decides which XRF point counts
    // for the price (acuan), so the reading is kept with its elements as evidence.
    // row_hash "truex:<SN>:<no>" marks the device origin, apart from the PEDX PDF dedup ("<sha1>:<i>").
    const rows = await q<{ reading_no: number; au: number }>(
      `WITH r AS (
         SELECT *, 'truex:' || serial_number || ':' || reading_no AS hash
           FROM xrf_device_readings WHERE id = ANY($2::uuid[]) AND ${XRF_SESI_SQL}
       ), ok AS (SELECT (SELECT count(*) FROM r) = $5 AS semua),
       m AS (
         INSERT INTO xrf_measurements
           (counter_id, item_id, phase, au, elements, method, sample_name, measured_at, source_file, row_hash, setelah_bongkar)
         SELECT $1, $3, $4, COALESCE(r.au, 0), r.elements, COALESCE(r.method, r.mode), r.name, r.measured_at, r.source_file, r.hash,
                ($4 = 'awal' AND EXISTS (SELECT 1 FROM items WHERE id = $3 AND awal_bongkar->>'status' = 'setuju'))
           FROM r WHERE (SELECT semua FROM ok)
         ON CONFLICT (counter_id, row_hash) DO UPDATE SET
           item_id = EXCLUDED.item_id, phase = EXCLUDED.phase, au = EXCLUDED.au,
           elements = EXCLUDED.elements, method = EXCLUDED.method, sample_name = EXCLUDED.sample_name,
           measured_at = EXCLUDED.measured_at, excluded = false, setelah_bongkar = EXCLUDED.setelah_bongkar
         RETURNING id, row_hash
       ), u AS (
         UPDATE xrf_device_readings d SET item_id = $3, phase = $4, attached_at = now(), measurement_id = m.id,
                counter_id = COALESCE(d.counter_id, $1)
           FROM r JOIN m ON m.row_hash = r.hash
          WHERE d.id = r.id
         RETURNING d.id, d.reading_no, COALESCE(d.au, 0)::float8 AS au
       ), a AS (
         INSERT INTO audit_log (tx_id, actor, action, data)
         SELECT $6, $7, 'xrfdev.attach', jsonb_build_object('itemId', $3::uuid, 'phase', $4::text,
                'readings', jsonb_agg(jsonb_build_object('readingNo', u.reading_no, 'au', u.au) ORDER BY array_position($2::uuid[], u.id)))
           FROM u HAVING count(*) > 0
       )
       SELECT reading_no, au FROM u ORDER BY array_position($2::uuid[], id)`,
      [it.counter_id, ids, id, phase, ids.length, it.tx_id, s.nama],
    );
    if (rows.length !== ids.length) throw bad('Pembacaan alat tidak ditemukan atau sudah ditautkan');
    const attached = rows.map((r) => ({ readingNo: r.reading_no, au: r.au }));

    // screens and the device list in parallel
    await Promise.all([publishTx(it.counter_id), publishUnassigned(it.counter_id)]);
    return { attached, warnings: [] as string[] };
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
}
