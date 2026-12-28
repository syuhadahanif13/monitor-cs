// TrueX XRF analyzer (LANScientific, an Android device) → server.
// Same job as the Android edge tablet: over ADB (USB cable or Wi-Fi) pull the results DB
// basedata/sample.dat (SQLCipher v3), read readings newer than the last one sent, pull the photo
// pic/#N.png, and POST each reading to /api/agent/xrf-readings with the counter's agent token.
//
// Needs the `adb` program (Debian/Ubuntu/Armbian: apt install adb).
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import Database from 'better-sqlite3-multiple-ciphers';

const run = promisify(execFile);
const KEY = 'lanscientific_info_truex'; // from the TrueX app (libtruex-jni.so)
export const DEFAULT_XRF_PATH = '/mnt/media_rw/extsd/TrueX';

/**
 * Why a request to the server failed, in plain words: Node's fetch only says "fetch failed" and keeps the real
 * reason (DNS, refused, reset, TLS, timeout) in error.cause.
 */
export function alasanFetch(e) {
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return 'server tidak menjawab dalam batas waktu';
  const c = e?.cause;
  const code = c?.code || c?.errno || '';
  const arti = {
    ENOTFOUND: 'nama server tidak ditemukan (DNS / internet mati)',
    EAI_AGAIN: 'DNS tidak menjawab (internet tidak stabil)',
    ECONNREFUSED: 'server menolak sambungan',
    ECONNRESET: 'sambungan terputus di tengah jalan',
    ETIMEDOUT: 'sambungan ke server habis waktu',
    ENETUNREACH: 'jaringan tidak terjangkau (internet mati)',
    EHOSTUNREACH: 'server tidak terjangkau dari jaringan ini',
    UND_ERR_SOCKET: 'sambungan ditutup sebelum selesai',
    UND_ERR_CONNECT_TIMEOUT: 'membuka sambungan ke server habis waktu',
  }[code];
  const detail = [code, c?.message && c.message !== code ? c.message : ''].filter(Boolean).join(': ');
  return arti ? `${arti} (${detail})` : detail || String(e?.message || e);
}
// Other places the TrueX folder can be, depending on the analyzer's Android version and SD card mount
// (checked after the configured path; every folder under /storage, /mnt/media_rw and /mnt is checked too,
// which covers SD cards mounted under their UUID on Android 6+ and USB sticks).
const XRF_PATH_GUESSES = [
  '/mnt/media_rw/extsd/TrueX',
  '/storage/extsd/TrueX',
  '/mnt/extsd/TrueX',
  '/storage/sdcard1/TrueX',
  '/mnt/external_sd/TrueX',
  '/storage/external_sd/TrueX',
  '/storage/udisk/TrueX',
  '/mnt/media_rw/udisk/TrueX',
  '/sdcard/TrueX',
  '/storage/sdcard0/TrueX',
  '/storage/emulated/0/TrueX',
  '/mnt/sdcard/TrueX',
];
const XRF_MOUNT_GLOBS = ['/storage/*', '/mnt/media_rw/*', '/mnt/*'];
// Deep search when none of the above holds it: any folder (whatever its name) up to 4 levels under these roots
// that has basedata/sample.dat. Shell globbing only: old analyzers have no find, head or wc.
const XRF_CRAWL_ROOTS = ['/storage', '/mnt', '/sdcard', '/data/media'];
const XRF_CRAWL_DEPTH = 4;
const XRF_CRAWL_EVERY_MS = 5 * 60_000;

/** One adb shell line: "@@ <folder>" + its sample.dat "ls -l" line for every pattern that exists, then "@@end". */
export function cariScript(patterns) {
  return (
    `for f in ${patterns.join(' ')}; do [ -f "$f" ] && echo "@@ \${f%/basedata/sample.dat}" && ls -l "$f"; done 2>/dev/null; echo "@@end"`
  );
}
/** basedata/sample.dat patterns for the deep search: one to four wildcard folders under each root. */
export function crawlPatterns(roots = XRF_CRAWL_ROOTS, depth = XRF_CRAWL_DEPTH) {
  const out = [];
  for (const r of roots) for (let d = 1; d <= depth; d++) out.push(`${r}${'/*'.repeat(d)}/basedata/sample.dat`);
  return out;
}
/** Folders found by cariScript, with the time of their sample.dat (for picking the newest). */
export function parseFound(out) {
  const found = [];
  for (const block of String(out).split('@@ ').slice(1)) {
    const [head, ...rest] = block.split('\n');
    const base = head.trim().replace(/\/+$/, '');
    if (!base || base === 'end' || found.some((f) => f.base === base)) continue;
    const m = /\s(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}(?::\d{2})?)/.exec(rest.join(' '));
    found.push({ base, when: m ? `${m[1]} ${m[2]}` : '' });
  }
  return found;
}

async function adb(args, timeout = 30_000) {
  // execFile wants a whole number of ms (a size-based timeout is fractional: ERR_OUT_OF_RANGE)
  const { stdout } = await run(process.env.ADB || 'adb', args, { timeout: Math.ceil(timeout), maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

/** adb exec-out as raw bytes (no \n → \r\n mangling as with `adb shell` on old Android). */
async function adbBytes(args, timeout = 60_000) {
  const { stdout } = await run(process.env.ADB || 'adb', args, { timeout: Math.ceil(timeout), encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 });
  return stdout;
}

/** Chunk size of the incremental DB copy: the analyzer hashes its sample.dat in pieces this big. */
const CHUNK = 1024 * 1024;
const md5 = (buf) => crypto.createHash('md5').update(buf).digest('hex');

let lastAdbRestart = 0; // at most one adb server restart per minute

/** Serial of the analyzer: USB = the LANSCIENTIFIC device (or the only device); Wi-Fi = host:port. */
export async function findDevice(xrf) {
  if (xrf.mode === 'wifi') {
    const target = xrf.host.includes(':') ? xrf.host : `${xrf.host}:5555`;
    const out = await adb(['connect', target], 15_000);
    if (/unable|failed|refused|cannot/i.test(out)) throw new Error(`alat XRF ${target} tidak terjangkau (adb tcpip 5555 aktif?)`);
    const line = (await adb(['devices'])).split('\n').find((l) => l.startsWith(target + '\t')) ?? '';
    if (/unauthorized/.test(line)) throw new Error('izinkan debugging di layar alat XRF (centang "Selalu izinkan")');
    if (!/\tdevice/.test(line)) throw new Error(`status alat XRF: ${line.split('\t')[1] || 'tidak tersambung'}`);
    return target;
  }
  let lines = await adbDevices();
  if (!lines.length) {
    // Nothing listed. Look at the USB bus ourselves to say WHICH step fails, and restart the adb
    // server once when the analyzer is on the bus with an ADB interface (a server started earlier —
    // by another user, or before the udev rule applied — keeps a stale view of the USB devices).
    const usb = scanUsb();
    if (usb.adb.length && Date.now() - lastAdbRestart > 60_000) {
      lastAdbRestart = Date.now();
      await adb(['kill-server'], 10_000).catch(() => {});
      await adb(['start-server'], 15_000).catch(() => {});
      lines = await adbDevices();
    }
    if (!lines.length) throw new Error(usbHint(usb));
  }
  const pick = lines.find((l) => /model:LANSCIENTIFIC/i.test(l)) ?? (lines.length === 1 ? lines[0] : null);
  if (!pick) throw new Error('beberapa perangkat Android tersambung — cabut selain alat XRF');
  const [serial, state] = pick.trim().split(/\s+/);
  if (state === 'unauthorized') throw new Error('izinkan debugging di layar alat XRF (centang "Selalu izinkan")');
  if (state === 'no') throw new Error('alat XRF terlihat tapi edge tidak punya izin USB — cabut-pasang kabel, atau jalankan: sudo udevadm trigger && sudo systemctl restart rajaemas-edge');
  if (state === 'offline') throw new Error('alat XRF offline — cabut-pasang kabel USB, lalu izinkan debugging di layar alat');
  if (state !== 'device') throw new Error(`status alat XRF: ${state}`);
  return serial;
}

async function adbDevices() {
  return (await adb(['devices', '-l']))
    .split('\n')
    .filter((l) => l.trim() && !/^List of devices/.test(l) && !l.startsWith('*') && !/^adb server/i.test(l));
}

const readSys = (f) => {
  try {
    return fs.readFileSync(f, 'utf8').trim();
  } catch {
    return '';
  }
};

/**
 * USB devices on the edge (Linux sysfs), without root: which ones look like an Android device and
 * which expose an ADB interface (class ff / subclass 42 / protocol 01 — only when USB debugging is on).
 */
export function scanUsb(root = '/sys/bus/usb/devices') {
  const out = { devices: [], adb: [] };
  let names = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    return out;
  }
  for (const n of names) {
    if (n.includes(':') || n.startsWith('usb')) continue; // interfaces and root hubs
    const d = path.join(root, n);
    if (readSys(path.join(d, 'bDeviceClass')) === '09') continue; // hubs
    const dev = {
      id: `${readSys(path.join(d, 'idVendor'))}:${readSys(path.join(d, 'idProduct'))}`,
      name: [readSys(path.join(d, 'manufacturer')), readSys(path.join(d, 'product'))].filter(Boolean).join(' ') || n,
    };
    out.devices.push(dev);
    const ifaces = names.filter((x) => x.startsWith(n + ':'));
    const isAdb = ifaces.some(
      (i) =>
        readSys(path.join(root, i, 'bInterfaceClass')) === 'ff' &&
        readSys(path.join(root, i, 'bInterfaceSubClass')) === '42' &&
        readSys(path.join(root, i, 'bInterfaceProtocol')) === '01',
    );
    if (isAdb) out.adb.push(dev);
  }
  return out;
}

function usbHint(usb) {
  if (usb.adb.length)
    return `alat ${usb.adb[0].name} terlihat di USB dengan ADB aktif, tapi adb tidak bisa membukanya — cabut-pasang kabel; bila tetap, jalankan: sudo udevadm trigger && sudo systemctl restart rajaemas-edge`;
  if (usb.devices.length)
    return `ada perangkat USB (${usb.devices.map((d) => d.name).join(', ')}) tapi tanpa ADB — di alat XRF aktifkan Opsi pengembang → USB debugging, dan pilih mode USB "Transfer file", bukan hanya mengisi daya`;
  return 'alat XRF tidak terdeteksi di USB edge — pakai kabel data (bukan kabel charge saja) di port USB-A Orange Pi (bukan port USB-C daya/OTG), dan pastikan alat menyala';
}

function readDb(file, afterNo) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    db.pragma("cipher='sqlcipher'");
    db.pragma('legacy=3');
    db.pragma(`key='${KEY}'`);
    const cols = new Set(db.prepare('PRAGMA table_info(sample)').all().map((c) => c.name));
    const meta = ['readingNo', 'name', 'mode', 'method', 'unit', 'time', 'timestamp', 'serialNumber', 'bestMatch',
      'bestMatchNumber', 'model', 'totalTestTime', 'sample', 'origin', 'type', 'batch'].filter((c) => cols.has(c));
    if (!cols.has('readingNo') || !cols.has('elemContent')) return [];
    const icon = cols.has('iconPath') ? ', iconPath' : '';
    return db
      .prepare(`SELECT ${meta.join(',')}, elemContent${icon} FROM sample WHERE readingNo > ? ORDER BY readingNo`)
      .all(afterNo)
      .map((row) => {
        const rec = Object.fromEntries(meta.map((c) => [c, row[c] ?? null]));
        rec.readingNo = Number(rec.readingNo);
        rec.timestamp = Number(rec.timestamp);
        if (rec.serialNumber != null) rec.serialNumber = String(rec.serialNumber);
        // where the analyzer saved this reading's picture, relative to the TrueX folder (not sent to the server)
        if (row.iconPath) Object.defineProperty(rec, 'iconPath', { value: String(row.iconPath), enumerable: false });
        try {
          rec.elements = JSON.parse(row.elemContent || '[]').map((e) => ({
            element: e.caption,
            value: e.content || e.displayVal,
            error: e.marginalError || e.displayErrorVal,
            lod: e.lodValue,
            units: e.units,
          }));
        } catch (err) {
          rec.elements = [];
          rec._parse_error = String(err.message);
        }
        return rec;
      });
  } finally {
    db.close();
  }
}

export class XrfPuller {
  constructor(cfg, { log, statePath }) {
    this.cfg = cfg;
    this.xrf = { mode: 'off', host: '', path: DEFAULT_XRF_PATH, ...(cfg.xrf ?? {}) };
    this.log = log;
    this.statePath = statePath;
    this.status = { ok: false, state: this.xrf.mode === 'off' ? 'Tidak dipakai' : 'Menyambung…', lastReading: null, sent: 0 };
    this.lastStat = null;
    this.timer = null;
    this.tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rajaemas-xrf-'));
    // local copy of the analyzer's results DB, kept across restarts so only changed chunks are fetched again
    // (next to state.json: /var/lib/rajaemas-edge on the .deb, not /tmp which is often RAM)
    this.cacheDir = path.join(path.dirname(statePath), 'xrf');
    /**
     * Readings sent without their camera picture (the analyzer was still writing it): readingNo → { r, sejak }.
     * `sejak` is this edge's clock when the reading was sent, not the analyzer's timestamp: the analyzer's clock is often
     * off by hours, which would drop the retry at once and lose the picture.
     */
    this.tanpaFoto = new Map();
  }

  start() {
    if (this.xrf.mode === 'off') return;
    this.stopped = false;
    const loop = async () => {
      let wait = 4000;
      try {
        this.busy = this.cycle();
        await this.busy;
      } catch (e) {
        const msg = e.code === 'ENOENT' ? 'program adb belum terpasang (apt install adb)' : String(e.message || e).split('\n')[0];
        if (msg !== this.status.state) this.log.warn(`[xrf] ${msg}`);
        this.status = { ...this.status, ok: false, state: msg };
        wait = 8000;
      }
      if (!this.stopped) this.timer = setTimeout(loop, wait);
    };
    loop();
  }

  /** Resolves once a pull already under way has finished (so a new puller does not send it twice). */
  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.busy?.catch(() => {});
    try {
      fs.rmSync(this.tmp, { recursive: true, force: true });
    } catch {}
  }

  loadState() {
    try {
      return JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
    } catch {
      return {};
    }
  }

  saveState(s) {
    fs.writeFileSync(this.statePath, JSON.stringify(s, null, 2));
  }

  /**
   * Where the TrueX folder is on this analyzer. One adb shell lists every candidate that holds
   * basedata/sample.dat: the configured path, the usual SD/storage mounts, and every folder under /storage,
   * /mnt/media_rw and /mnt (SD cards named by UUID, USB sticks). With several hits (the same card seen through a
   * symlink, or an old card next to the current one) the newest sample.dat wins; on a tie the earlier candidate.
   */
  async resolveBase(serial) {
    if (this.base) return this.base;
    const first = this.xrf.path.replace(/\/$/, '');
    // The folder found by a deep search last time comes first: it is where this analyzer keeps its data.
    const ingat = this.loadState().xrf_base;
    const fixed = [...new Set([...(ingat ? [ingat] : []), first, ...XRF_PATH_GUESSES])];
    // mksh (Android 5+) has [ and globbing built in; ls -l prints size + date for the newest pick
    const sh = (pola) => adb(['-s', serial, 'shell', cariScript(pola)]).catch((e) => String(e.stdout || ''));
    const q = (p) => `'${p.replace(/'/g, '')}'`;
    let found = parseFound(await sh([...fixed.map((b) => `${q(b)}/basedata/sample.dat`), ...XRF_MOUNT_GLOBS.map((d) => `${d}/TrueX/basedata/sample.dat`)]));
    // Not in the usual places: crawl the storage for any folder holding basedata/sample.dat (not every cycle).
    if (!found.length && Date.now() - (this.crawlAt ?? 0) > XRF_CRAWL_EVERY_MS) {
      this.crawlAt = Date.now();
      this.log.info('[xrf] folder TrueX tidak ada di tempat biasa — mencari di seluruh penyimpanan alat…');
      found = parseFound(await adb(['-s', serial, 'shell', cariScript(crawlPatterns())], 90_000).catch((e) => String(e.stdout || '')));
      if (found.length) this.log.info(`[xrf] folder hasil ukur ditemukan: ${found.map((f) => f.base).join(', ')}`);
      else this.log.warn('[xrf] pencarian selesai: tidak ada basedata/sample.dat di penyimpanan alat');
    }
    if (!found.length) {
      // listing blocked or nothing found: try the configured path, the pull below then says why
      const ls = await adb(['-s', serial, 'shell', `ls '${first}/basedata/sample.dat' 2>&1`]).catch((e) => String(e.stderr || e.message));
      this.lsError = ls.trim().split('\n')[0] || null;
      return first;
    }
    const pick = found.reduce((a, b) => (b.when > a.when ? b : a));
    if (pick.base !== first || found.length > 1)
      this.log.info(`[xrf] folder TrueX dipakai: ${pick.base}${found.length > 1 ? ` (juga ada: ${found.filter((f) => f !== pick).map((f) => f.base).join(', ')})` : ''}`);
    this.status = { ...this.status, path: pick.base };
    if (pick.base !== first && pick.base !== ingat) {
      const st = this.loadState();
      st.xrf_base = pick.base;
      this.saveState(st);
    }
    return (this.base = pick.base);
  }

  /** Size + time of the results DB on the analyzer, or null when this Android cannot tell (old toolbox). */
  async remoteSig(serial, dbPath) {
    for (const cmd of ['stat', 'busybox stat']) {
      const out = (await adb(['-s', serial, 'shell', `${cmd} -c '%s %Y' '${dbPath}' 2>/dev/null`]).catch(() => '')).trim();
      if (/^\d+ \d+$/.test(out)) return out;
    }
    const ls = (await adb(['-s', serial, 'shell', `ls -l '${dbPath}' 2>/dev/null`]).catch(() => '')).trim();
    // toolbox/toybox "ls -l": perms owner group size date time name — size + date + time is enough
    const m = /\s(\d+)\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}(?::\d{2})?)/.exec(ls);
    return m ? `${m[1]} ${m[2]} ${m[3]}` : null;
  }

  async cycle() {
    const serial = await findDevice(this.xrf);
    const base = await this.resolveBase(serial);
    const dbPath = `${base}/basedata/sample.dat`;
    const sig = await this.remoteSig(serial, dbPath);
    await this.ulangFoto(serial, base);
    if (sig && sig === this.lastStat) {
      this.status = { ...this.status, ok: true, state: 'Terhubung' };
      return;
    }
    fs.mkdirSync(this.cacheDir, { recursive: true });
    const local = path.join(this.cacheDir, 'sample.dat');
    try {
      await this.syncDb(serial, dbPath, local, sig);
    } catch (e) {
      this.base = null; // look again next time (SD card re-mounted, other analyzer)
      this.lokal = null;
      if (e.killed) {
        const mb = sig ? Math.round(Number(sig.split(' ')[0]) / 1e6) : null;
        throw new Error(`menyalin file hasil ukur dari alat XRF terlalu lama${mb ? ` (${mb} MB)` : ''} — dicoba lagi; pakai kabel USB data langsung (tanpa hub)`);
      }
      if (e.berubah) throw e;
      const why = String(e.stderr || e.stdout || e.message || e).split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '';
      if (/permission denied/i.test(why + (this.lsError ?? '')))
        throw new Error(`alat XRF menolak akses ke file hasil ukur (${dbPath}) — izin baca kartu SD alat`);
      throw new Error(`file hasil ukur tidak ditemukan di alat (${dbPath})${why ? ` — adb: ${why.slice(0, 120)}` : ''}`);
    }
    // this Android cannot report size/time: detect a new reading from the file content instead
    const stat = sig ?? crypto.createHash('sha1').update(fs.readFileSync(local)).digest('hex');
    if (stat === this.lastStat) {
      this.status = { ...this.status, ok: true, state: 'Terhubung' };
      return;
    }

    const all = readDb(local, 0);
    // a picture path the analyzer filled in after the reading was sent
    for (const [no, t] of this.tanpaFoto) {
      const baru = all.find((r) => r.readingNo === no);
      if (baru?.iconPath && baru.iconPath !== t.r.iconPath) t.r = baru;
    }
    const sn = all.at(-1)?.serialNumber ?? 'unknown';
    const state = this.loadState();
    const key = `xrf_last_${sn}`;
    let last = state[key] ?? -1;
    const maxNo = Math.max(0, ...all.map((r) => r.readingNo));
    if (last > maxNo) last = -1; // analyzer data was reset
    let fresh;
    if (last < 0) {
      // First time with this analyzer: only the last 24 h, not its whole history.
      const since = Date.now() - 24 * 3600_000;
      fresh = all.filter((r) => r.timestamp >= since);
      state[key] = (fresh[0]?.readingNo ?? maxNo + 1) - 1;
      this.saveState(state);
    } else fresh = all.filter((r) => r.readingNo > last);

    for (const r of fresh) {
      const photo = await this.pullFoto(serial, base, r);
      await this.upload(r, photo);
      if (!photo) this.tanpaFoto.set(r.readingNo, { r, sejak: Date.now() });
      state[key] = r.readingNo;
      this.saveState(state);
      this.status.sent++;
      this.log.info(`[xrf] hasil #${r.readingNo} terkirim (Au ${r.elements.find((e) => e.element === 'Au')?.value ?? '–'}%)`);
    }
    this.lastStat = stat;
    this.status = { ...this.status, ok: true, state: 'Terhubung', lastReading: state[key] ?? null, serial: sn };
  }

  /**
   * Brings the local copy of sample.dat up to date. The results DB grows with every reading (hundreds of MB), so a
   * full adb pull takes a minute or more on an Orange Pi. When the analyzer has busybox (dd + md5sum), it hashes its
   * copy in 1 MB chunks and only the chunks that differ from the local copy are fetched (SQLCipher encrypts page by
   * page, so a new reading changes a few chunks). Otherwise, the first time, or when most chunks changed: a full
   * pull with a timeout that grows with the file size. A copy torn by the analyzer writing during the transfer is
   * caught by comparing the hashes again and fetched again next cycle.
   */
  async syncDb(serial, dbPath, local, sig) {
    const size = sig ? Number(sig.split(' ')[0]) : NaN;
    if (this.busybox == null) {
      const out = await adb(['-s', serial, 'shell', 'echo x | busybox md5sum 2>&1; busybox dd if=/dev/null count=0 2>&1 && echo DD_OK'])
        .catch(() => '');
      this.busybox = /^[0-9a-f]{32}\b/m.test(out) && /DD_OK/.test(out);
      if (!this.busybox) this.log.info('[xrf] alat tanpa busybox md5sum/dd — file hasil ukur disalin utuh setiap ada hasil baru');
    }
    const full = async () => {
      const tmp = local + '.part';
      fs.rmSync(tmp, { force: true });
      const timeout = Math.max(120_000, Number.isFinite(size) ? Math.ceil(size / 1000) + 60_000 : 600_000); // ≥ 1 MB/s
      await adb(['-s', serial, 'pull', dbPath, tmp], timeout);
      fs.renameSync(tmp, local);
      this.lokal = null;
    };
    if (!this.busybox || !Number.isFinite(size) || !fs.existsSync(local)) return full();

    const n = Math.ceil(size / CHUNK);
    const q = `'${dbPath}'`;
    const remote = (await adb(['-s', serial, 'shell',
      `i=0; while [ $i -lt ${n} ]; do busybox dd if=${q} bs=${CHUNK} skip=$i count=1 2>/dev/null | busybox md5sum; i=$((i+1)); done`,
    ], Math.max(60_000, n * 500)))
      .split('\n').map((l) => l.trim().split(/\s+/)[0]).filter((h) => /^[0-9a-f]{32}$/.test(h));
    if (remote.length !== n) return full();

    let fd = fs.openSync(local, 'r+');
    try {
      // hashes of the local copy, kept between cycles
      const st = fs.fstatSync(fd).size;
      if (!this.lokal || this.lokal.size !== st) {
        const buf = Buffer.alloc(CHUNK);
        const h = [];
        for (let off = 0; off < st; off += CHUNK) h.push(md5(buf.subarray(0, fs.readSync(fd, buf, 0, CHUNK, off))));
        this.lokal = { size: st, hashes: h };
      }
      const beda = remote.map((h, i) => (h !== this.lokal.hashes[i] ? i : -1)).filter((i) => i >= 0);
      if (beda.length > n / 2) {
        fs.closeSync(fd);
        fd = null;
        return full();
      }
      // one dd per run of neighbouring chunks
      const runs = [];
      for (const i of beda) {
        const last = runs.at(-1);
        if (last && last.start + last.count === i) last.count++;
        else runs.push({ start: i, count: 1 });
      }
      for (const r of runs) {
        const bytes = await adbBytes(['-s', serial, 'exec-out',
          `busybox dd if=${q} bs=${CHUNK} skip=${r.start} count=${r.count} 2>/dev/null`], Math.max(60_000, r.count * 2000));
        fs.writeSync(fd, bytes, 0, bytes.length, r.start * CHUNK);
        for (let k = 0; k < r.count; k++) this.lokal.hashes[r.start + k] = md5(bytes.subarray(k * CHUNK, (k + 1) * CHUNK));
      }
      fs.ftruncateSync(fd, size);
      this.lokal.size = size;
      this.lokal.hashes.length = n;
      if (this.lokal.hashes.some((h, i) => h !== remote[i])) {
        this.lokal = null; // the analyzer wrote while we copied (or a short read): check again next cycle
        throw Object.assign(new Error('file hasil ukur sedang ditulis alat saat disalin — dicoba lagi'), { berubah: true });
      }
      if (beda.length) this.log.info(`[xrf] file hasil ukur diperbarui: ${beda.length} dari ${n} bagian 1 MB disalin`);
    } finally {
      if (fd != null) fs.closeSync(fd);
    }
  }

  /**
   * The camera picture of one reading as base64, or undefined when the analyzer has none (yet). The path comes
   * from the reading's iconPath (relative to the TrueX folder), else the usual sample_data/pic/#N.png.
   */
  async pullFoto(serial, base, r) {
    const pic = path.join(this.tmp, 'pic.png');
    const rel = r.iconPath || `sample_data/pic/#${r.readingNo}.png`;
    const remote = rel.startsWith('/') ? rel : `${base}/${rel.replace(/^\.?\//, '')}`;
    try {
      fs.rmSync(pic, { force: true });
      await adb(['-s', serial, 'pull', remote, pic]);
      const buf = fs.readFileSync(pic);
      return buf.length > 0 ? buf.toString('base64') : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The analyzer writes the picture a moment after the result: try again for readings sent without one, for up to
   * 15 minutes. The server keeps the reading it has and only adds the picture.
   */
  async ulangFoto(serial, base) {
    for (const [no, { r, sejak }] of this.tanpaFoto) {
      if (Date.now() - sejak > 15 * 60_000) {
        this.tanpaFoto.delete(no);
        this.log.warn(`[xrf] foto hasil #${no} tidak ada di alat setelah 15 menit — hasil tetap terkirim tanpa foto`);
        continue;
      }
      const photo = await this.pullFoto(serial, base, r);
      if (!photo) continue;
      await this.upload(r, photo);
      this.tanpaFoto.delete(no);
      this.log.info(`[xrf] foto hasil #${no} menyusul terkirim`);
    }
  }

  async upload(reading, photo) {
    // A network blip is tried again twice (the server keeps one copy of a reading); then the real reason is shown.
    let res;
    for (let i = 0; ; i++) {
      try {
        res = await fetch(this.cfg.serverUrl.replace(/\/$/, '') + '/api/agent/xrf-readings', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-agent-token': this.cfg.agentToken },
          body: JSON.stringify({ reading, ...(photo ? { photo } : {}) }),
          signal: AbortSignal.timeout(60_000),
        });
        break;
      } catch (e) {
        const why = alasanFetch(e);
        if (i >= 2) throw new Error(`hasil XRF #${reading.readingNo} belum terkirim ke server: ${why} — dicoba lagi`);
        this.log.warn(`[xrf] kirim hasil #${reading.readingNo} gagal (${why}), coba lagi`);
        await new Promise((r) => setTimeout(r, i ? 5000 : 2000));
      }
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(`server menolak hasil XRF: ${body.error ?? `HTTP ${res.status}`}`);
    }
  }
}
