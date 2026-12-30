// Thermo Niton XL2 XRF analyzer over its USB cable → server.
//
// The analyzer is a USB serial device that speaks Thermo's NDT protocol (worked out from Thermo's NDT 8.5.1 programs;
// the reading format was checked on an XL2 100G against the analyzer's own screen). One message:
//   command (1) | total length (u32) | sequence (1) | body | checksum (u16) | 0x92        little-endian
// The checksum is the 16-bit sum of every byte except the checksum itself. Replies and pushed messages start their
// body with a status byte, 0x90 = OK.
//
// LISTEN ONLY. The XL2 manual forbids measuring while readings are being downloaded ("may corrupt your stored
// readings"), so this never asks for the reading list or for a reading. It does what Thermo's "Live Download" does:
// say "PC connected" (0xA8), repeat that as a keep-alive, and take the readings the analyzer sends by itself when a
// test ends. Readings made while the cable was unplugged are therefore not sent.
//
// SAFETY: other commands of this protocol start the X-ray tube (0xB4), or write memory and firmware. pesan() refuses
// everything except 0xA8. Do not add commands to it without checking what they do on the analyzer.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { nitonPorts } from './nitonport.js';
import { XrfPuller } from './xrf.js';

const AKHIR = 0x92;
const OK = 0x90;
const GAGAL = 0x8f;
const MAKS = 0x32000 + 9; // largest message Thermo's own program accepts
export const CMD = { SAMBUNG: 0xa8, HASIL: 0x94, INFO: 0xb7 };
// every command Thermo's live program accepts from the analyzer (0x81 = its live screen)
const LAYAR = 0x81;
const MASUK = new Set([LAYAR, 0x94, 0xa6, 0xa8, 0xb2, 0xb3, 0xb4, 0xb7, 0xc5, 0xc6]);
const SAMBUNG = 0x25;
const PUTUS = 0x30;
const BATAS_MS = 20200; // sent along with 0xA8 by Thermo's program
const KEEPALIVE_MS = 8000;
const TANPA_JAWABAN_MS = 30_000;

const jumlah = (b) => {
  let s = 0;
  for (let i = 0; i < b.length; i++) s += b[i];
  return (s - b[b.length - 3] - b[b.length - 2]) & 0xffff;
};

/** One outgoing message. Only "PC connected" / "PC disconnected" can be made. */
export function pesan(cmd, seq, mode) {
  if (cmd !== CMD.SAMBUNG || (mode !== SAMBUNG && mode !== PUTUS)) throw new Error('perintah ke alat Niton tidak diizinkan');
  const b = Buffer.alloc(14);
  b[0] = cmd;
  b.writeUInt32LE(b.length, 1);
  b[5] = seq & 0xff;
  b[6] = mode;
  b.writeUInt32LE(BATAS_MS, 7);
  b[13] = AKHIR;
  b.writeUInt16LE(jumlah(b), 11);
  return b;
}

/** Cuts the byte stream into messages; bytes that belong to no valid message (e.g. the "SHELL:\>" prompt) are skipped. */
export class Pemotong {
  constructor() {
    this.buf = Buffer.alloc(0);
    this.at = 0;
  }

  push(chunk, now = Date.now()) {
    // a message that stopped halfway (cable glitch) must not swallow the next one
    if (this.buf.length && now - this.at > 2000) this.buf = Buffer.alloc(0);
    this.at = now;
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out = [];
    let o = 0;
    while (this.buf.length - o >= 5) {
      const n = this.buf.readUInt32LE(o + 1);
      const st = this.buf[o + 6]; // 0x90 / 0x8F, except on the screen messages
      if (!MASUK.has(this.buf[o]) || n < 10 || n > MAKS || (st !== undefined && this.buf[o] !== LAYAR && st !== OK && st !== GAGAL)) {
        o++;
        continue;
      }
      if (this.buf.length - o < n) break;
      const f = this.buf.subarray(o, o + n);
      // the live screen comes without checksum or end byte (seen on the XL2): its length is all there is
      if (f[0] === LAYAR) {
        o += n;
        continue;
      }
      if (f[n - 1] !== AKHIR || f.readUInt16LE(n - 3) !== jumlah(f)) {
        o += f[n - 1] === AKHIR ? n : 1; // whole but damaged: drop it; otherwise this was not the start of a message
        continue;
      }
      out.push({ cmd: f[0], status: f[6], isi: Buffer.from(f.subarray(7, n - 3)) });
      o += n;
    }
    this.buf = Buffer.from(this.buf.subarray(o));
    return out;
  }
}

const teks = (b, o, n) => b.subarray(o, o + n).toString('latin1').split('\0')[0].trim();
const bulat = (x) => Math.round(x * 1000) / 1000;

/** Instrument info the analyzer sends after connecting: its serial number ("XL2-116641"). */
export function bacaInfo(isi) {
  const serial = teks(isi, 4, 32);
  return /^[A-Za-z0-9][A-Za-z0-9-]{3,31}$/.test(serial) ? { serial } : null;
}

/** Analyzer clock, BCD: sec min hour day month weekday year century → "2025-12-31 02:08:36". */
function bacaWaktu(isi, o) {
  const h = [...isi.subarray(o, o + 8)].map((x) => x.toString(16).padStart(2, '0'));
  return `${h[7]}${h[6]}-${h[4]}-${h[3]} ${h[2]}:${h[1]}:${h[0]}`;
}

/**
 * One reading → the shape the server takes (the same as TrueX). Throws when the record does not look exactly like the
 * format checked on the analyzer: a wrong gold percentage must never reach a customer.
 */
export function bacaHasil(isi) {
  const gagal = (why) => Object.assign(new Error(`format hasil Niton tidak dikenal (${why}) — hasil tidak dikirim`), { format: true });
  if (isi.length < 0x240 || isi.readUInt32LE(0) !== isi.length) throw gagal('panjang');
  const readingNo = isi.readUInt32LE(4);
  const jenis = isi.readUInt32LE(8);
  if (jenis !== 0x12) throw gagal(`#${readingNo}, jenis ${jenis}`); // the only type checked: alloy / metals, in %
  const [oWaktu, oCatatan, oAkhir, oHasil] = [12, 16, 20, 24].map((o) => isi.readUInt32LE(o));
  const awal = oHasil + 0x44;
  if (oWaktu + 12 > isi.length || oCatatan + 0xc0 > isi.length || oAkhir > isi.length || awal >= oAkhir || (oAkhir - awal) % 0x50) throw gagal(`#${readingNo}, susunan`);

  const elements = [];
  let karat = null;
  for (let o = awal; o < oAkhir; o += 0x50) {
    const nama = teks(isi, o, 8);
    const nilai = isi.readFloatLE(o + 8);
    const galat = isi.readFloatLE(o + 12);
    if (nama === 'Karat') karat = bulat(nilai);
    if (!/^[A-Z][a-z]?$/.test(nama)) continue;
    if (!Number.isFinite(nilai) || !Number.isFinite(galat) || nilai < 0 || nilai > 100.5) throw gagal(`#${readingNo}, nilai ${nama}`);
    // 0 = not detected: the second number is then the detection limit, as on TrueX ("<LOD")
    if (nilai > 0) elements.push({ element: nama, value: bulat(nilai), error: bulat(galat), lod: null, units: '%' });
    else elements.push({ element: nama, value: null, error: null, lod: bulat(galat), units: '%' });
  }
  const total = elements.reduce((s, e) => s + (e.value ?? 0), 0);
  if (!elements.length || total > 101) throw gagal(`#${readingNo}, jumlah ${bulat(total)}%`);
  const catatan = [0x60, 0x80, 0xa0].map((o) => teks(isi, oCatatan + o, 32)).filter((s) => s && s !== 'No Search' && /^[\x20-\x7e]+$/.test(s));
  return {
    readingNo,
    time: bacaWaktu(isi, oWaktu),
    mode: 'Niton XL2',
    unit: '%',
    bestMatch: [...new Set(catatan)].join(' · ') || null, // e.g. "Gold Plate Probable"
    totalTestTime: bulat(isi.readFloatLE(oWaktu + 8)),
    karat,
    elements,
  };
}

/** The serial port as a byte stream. No native module: opened non-blocking and set to raw with `stty`. */
export async function bukaPort(port, { onData, onTutup }) {
  const { O_RDWR, O_NOCTTY, O_NONBLOCK } = fs.constants;
  const fd = fs.openSync(port, O_RDWR | O_NOCTTY | O_NONBLOCK);
  // stty gets its own handle: Node makes a child's stdin blocking, and on a shared handle the next read here would
  // then block the whole edge
  let fdStty = null;
  let tutup = false;
  let timer = null;
  const close = () => {
    if (tutup) return;
    tutup = true;
    clearTimeout(timer);
    try {
      fs.closeSync(fd);
    } catch {}
  };
  try {
    fdStty = fs.openSync(port, O_RDWR | O_NOCTTY | O_NONBLOCK);
    await new Promise((ok, gagal) => {
      // while the port is already open above, so it stays raw (no echo back to the analyzer) for as long as it is used
      const p = spawn('stty', ['115200', 'cs8', '-cstopb', '-parenb', 'raw', '-echo', '-ixon', '-ixoff', 'clocal'], { stdio: [fdStty, 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', (d) => (err += d));
      p.on('error', gagal);
      p.on('close', (kode) => (kode ? gagal(new Error(`gagal mengatur ${port}: ${err.trim().split('\n')[0]}`)) : ok()));
    });
  } catch (e) {
    close();
    throw e;
  } finally {
    if (fdStty != null) fs.closeSync(fdStty);
  }
  const buf = Buffer.alloc(65536);
  const putus = (why) => {
    if (tutup) return;
    close();
    onTutup(why);
  };
  const baca = () => {
    if (tutup) return;
    let n;
    try {
      n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) return putus('kabel USB Niton dicabut atau alat dimatikan');
    } catch (e) {
      if (e.code !== 'EAGAIN') return putus(`sambungan Niton terputus (${e.code ?? e.message})`);
      n = 0;
    }
    if (n) onData(Buffer.from(buf.subarray(0, n)));
    if (!tutup) timer = setTimeout(baca, n ? 0 : 20);
  };
  baca();
  return { write: (b) => fs.writeSync(fd, b), close };
}

/** Same life cycle, state file and upload as the TrueX puller; only where the readings come from differs. */
export class NitonPuller extends XrfPuller {
  constructor(cfg, opts) {
    super(cfg, opts);
    this.cariPort = opts.cariPort ?? (() => nitonPorts()[0]);
    this.buka = opts.buka ?? bukaPort;
    this.link = null;
    this.seq = 0;
    this.tunda = []; // readings that arrived before the serial number
  }

  start() {
    this.stopped = false;
    const loop = async () => {
      while (!this.stopped) {
        this.lagi = false;
        try {
          this.busy = this.cycle();
          await this.busy;
        } catch (e) {
          const msg = String(e.message || e).split('\n')[0];
          if (msg !== this.status.state) this.log.warn(`[xrf] ${msg}`);
          this.status = { ...this.status, ok: false, state: msg };
        }
        if (this.stopped || this.lagi) continue;
        await new Promise((r) => {
          this.bangun = r;
          this.timer = setTimeout(r, 4000);
        });
      }
    };
    loop();
  }

  /** A reading arrived: send it now instead of at the next turn. */
  segera() {
    this.lagi = true;
    clearTimeout(this.timer);
    this.bangun?.();
  }

  async stop() {
    this.stopped = true;
    this.segera();
    await super.stop();
    if (this.link) {
      try {
        this.link.write(pesan(CMD.SAMBUNG, this.seq++, PUTUS));
      } catch {}
      this.putuskan();
    }
  }

  putuskan() {
    this.link?.close();
    this.link = null;
  }

  sapa() {
    this.link.write(pesan(CMD.SAMBUNG, this.seq++, SAMBUNG));
    this.sapaAt = Date.now();
  }

  async cycle() {
    if (!this.link) await this.sambung();
    const now = Date.now();
    if (now - this.dengarAt > TANPA_JAWABAN_MS) {
      this.putuskan();
      throw new Error('alat Niton tidak menjawab — nyalakan alat dan masuk (login) dulu, lalu cek kabel USB');
    }
    if (now - this.sapaAt >= KEEPALIVE_MS) this.sapa();
    await this.kirimAntrean();
    if (this.link && this.tersambung) this.status = { ...this.status, ok: !!this.serial, state: this.serial ? 'Terhubung' : 'Menunggu nomor seri alat Niton…', serial: this.serial ?? null };
  }

  async sambung() {
    const port = this.cariPort();
    if (!port) throw new Error('alat Niton belum tercolok — sambungkan kabel USB dan nyalakan alat');
    this.serial = null;
    this.tersambung = false;
    this.tunda = [];
    const potong = new Pemotong();
    try {
      this.link = await this.buka(port, {
        onData: (b) => {
          for (const p of potong.push(b)) this.terima(p);
        },
        onTutup: (why) => {
          this.link = null;
          this.log.warn(`[xrf] ${why}`);
          this.status = { ...this.status, ok: false, state: why };
        },
      });
    } catch (e) {
      if (e.code === 'EACCES') throw new Error(`tidak ada izin membuka ${port} (grup dialout)`);
      throw e;
    }
    this.dengarAt = Date.now();
    this.sapa();
  }

  terima({ cmd, status, isi }) {
    this.dengarAt = Date.now();
    if (cmd === CMD.SAMBUNG && status === OK) {
      if (!this.tersambung) this.log.info('[xrf] Niton tersambung — menunggu hasil ukur');
      this.tersambung = true;
    } else if (cmd === CMD.INFO && status === OK) {
      const info = bacaInfo(isi);
      if (!info) return;
      if (info.serial !== this.serial) this.log.info(`[xrf] alat Niton ${info.serial}`);
      this.serial = info.serial;
      for (const r of this.tunda.splice(0)) this.antre(r);
    } else if (cmd === CMD.HASIL && status === OK) {
      let r;
      try {
        r = bacaHasil(isi);
      } catch (e) {
        this.log.warn(`[xrf] ${e.message}`);
        return;
      }
      // The analyzer sends a reading when the test ends, so this edge's clock is the time of the test; the analyzer's
      // own clock (kept in `time`) can be off.
      r.timestamp = Date.now();
      if (this.serial) this.antre(r);
      else this.tunda.push(r);
    }
    // anything else (the analyzer's live screen) is not used
  }

  /** The analyzer sends a reading only once: it is kept in the state file until the server has it. */
  antre(r) {
    const st = this.loadState();
    const key = `niton_${this.serial}`;
    const last = st[key] ?? { no: 0, time: '', putaran: 1 };
    if (r.readingNo === last.no && r.time === last.time) return; // sent again by the analyzer
    // Numbers start over after "Erase Readings". The server keeps one row per serial + number, so a new round gets its
    // own serial; otherwise the new reading would be taken for the old one and disappear.
    if (r.readingNo <= last.no) last.putaran++;
    st[key] = { no: r.readingNo, time: r.time, putaran: last.putaran };
    r.serialNumber = last.putaran > 1 ? `${this.serial} (${last.putaran})` : this.serial;
    st.niton_antre = [...(st.niton_antre ?? []), r];
    this.saveState(st);
    this.segera();
  }

  async kirimAntrean() {
    for (;;) {
      const r = this.loadState().niton_antre?.[0];
      if (!r) return;
      await this.upload(r);
      const st = this.loadState(); // a reading may have been added during the upload
      st.niton_antre = (st.niton_antre ?? []).slice(1);
      this.saveState(st);
      this.status.sent++;
      this.status.lastReading = r.readingNo;
      this.log.info(`[xrf] hasil Niton #${r.readingNo} terkirim (Au ${r.elements.find((e) => e.element === 'Au')?.value ?? '–'}%)`);
    }
  }
}
