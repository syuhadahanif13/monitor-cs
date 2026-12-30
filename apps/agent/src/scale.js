// Digital scale over RS232 (USB-serial adapter → /dev/ttyUSB0) → server.
// Built for the Fujitsu FSR-B series, whose data format is not published: the parser understands the
// usual balance output lines instead of one fixed format, e.g.
//   "ST,GS,+  123.45 g"   "US,GS,+  123.4 g"   "+ 0123.45 g"   "S S     123.45 g"   "N    +123.45g"   "123.45"
// A stability flag (ST/S = stable, US/D/? = moving) is used when the scale sends one; otherwise a
// weight that stays the same for ~1.5 s counts as stable. The last raw lines are kept for
// "Uji timbangan" so the format can be checked on the real scale.
//
// Fujitsu FSR-B1200 (print setting "PRT R120", 9600 8N1, checked on the real scale) sends a whole
// KEY:VALUE record ~2.5 times a second, one field per line:
//   TYPE:12002  ID:1  DATE:26-12-01  TIME:16-44-17  TEMP:24.5C  BAT:6.6V(EXT)  MODE:COUNT
//   REF:500.00g  STATUS:STEADY  STEP:NONE  TARE:NO  ZERO:NO  CT:50000pcs  UW:0.01000g  WT:500.00g
// Only WT is the weight; STATUS (STEADY = stable) comes before it in the same record. Every other
// KEY:VALUE line is skipped — their numbers (type 12002, id 1, 24.5 °C, 50000 pcs, unit weight
// 0.01 g, reference 500 g) must never be taken for the weight.
//
// No native module: the port is set up with `stty` and read as a stream.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { nitonPorts } from './nitonport.js';

const run = promisify(execFile);
export const BAUDS = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200];
export const DEFAULT_SCALE = { mode: 'off', port: 'auto', baud: 9600, parity: 'none', poll: '' };

/** Serial ports on this machine: USB-serial adapters first. Never the Niton XRF analyzer, which is a serial device too. */
export function listSerialPorts() {
  try {
    const niton = nitonPorts();
    const all = fs.readdirSync('/dev').filter((d) => (/^tty(USB|ACM)\d+$/.test(d) || /^ttyS\d$/.test(d) || /^ttyAMA\d$/.test(d)) && !niton.includes(`/dev/${d}`));
    const rank = (d) => (d.startsWith('ttyUSB') ? 0 : d.startsWith('ttyACM') ? 1 : 2);
    return all.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, 'en', { numeric: true })).map((d) => `/dev/${d}`);
  } catch {
    return [];
  }
}

const UNIT_TO_G = { g: 1, kg: 1000, mg: 0.001, ct: 0.2 };
/** Field names that carry the weight in KEY:VALUE output (Fujitsu "WT:500.00g"; NET/GROSS on others). */
const WEIGHT_KEYS = new Set(['WT', 'W', 'WEIGHT', 'NET', 'NT', 'N', 'GROSS', 'GS', 'G', 'BERAT']);
/** A weight line with no other one this long before it was sent by the PRINT key. */
const PRINT_GAP_MS = 2000;
/** Raw lines kept for "Uji timbangan" (a Fujitsu record is 15 lines). */
const RAW_LINES = 16;
/** …and no other line follows within this time (a continuous scale sends several per second). */
const PRINT_SETTLE_MS = 400;
/** How long a printed weight stays on the screens (re-sent every second) without a new print. */
const PRINT_HOLD_MS = 60_000;

/**
 * One output line → { value (gram), stable (true/false/null = unknown), unit, note }.
 * Returns null for lines without a weight (headers, blank lines, date/time).
 */
export function parseScaleLine(raw) {
  const line = String(raw).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ').trim();
  if (!line) return null;
  const up = line.toUpperCase();
  // KEY:VALUE records (Fujitsu FSR-B "PRT R120"): only the weight field carries the weight
  const kv = /^([A-Z][A-Z ]{0,11}?)\s*:\s*(.*)$/.exec(up);
  if (kv && !/\d[:/]\d/.test(kv[1])) {
    if (!WEIGHT_KEYS.has(kv[1].trim())) return null;
    return parseScaleLine(kv[2]);
  }
  if (/\b(OL|OVER|OVERLOAD)\b|-OL-|\bERR/.test(up)) return { value: null, stable: false, unit: null, note: 'Timbangan kelebihan beban / error' };
  // last number in the line, with an optional sign (spaces allowed between sign and digits)
  const nums = [...line.matchAll(/([+-])?\s*(\d+(?:[.,]\d+)?)/g)];
  if (!nums.length) return null;
  const m = nums[nums.length - 1];
  const after = line.slice(m.index + m[0].length).trim().toLowerCase();
  const unitMatch = after.match(/^(kg|mg|g|ct|oz|lb|dwt|tl|gn|pcs|%)/);
  const unit = unitMatch ? unitMatch[1] : null;
  // a bare number line ("123.45") is accepted as grams; date/time-looking lines are not
  if (!unit && /\d[:/]\d/.test(line)) return null;
  let value = Number(m[2].replace(',', '.')) * (m[1] === '-' ? -1 : 1);
  if (unit && !(unit in UNIT_TO_G)) return { value: null, stable: false, unit, note: `Satuan timbangan ${unit} — ubah ke gram (g)` };
  value = Math.round(value * (UNIT_TO_G[unit ?? 'g'] ?? 1) * 1000) / 1000;
  let stable = null;
  if (/(^|[\s,])(US|UNSTABLE|MOTION)([\s,]|$)|\?|(^|[\s,])D([\s,]|$)/.test(up)) stable = false;
  else if (/(^|[\s,])(ST|STABLE|S)([\s,]|$)/.test(up)) stable = true;
  if (value < 0) return { value: null, stable: false, unit: 'g', note: 'Berat negatif — tara/nol-kan timbangan' };
  return { value, stable, unit: unit ?? 'g', note: null };
}

/** Reads the scale and calls onReading({value, stable, unit, note, at}) for every weight line. */
export class ScaleReader {
  constructor(cfg, { log = console, onReading, autoIndex = 0 }) {
    this.cfg = { ...DEFAULT_SCALE, ...(cfg ?? {}) };
    // port "auto": the normal scale takes the first USB-serial adapter, the water scale the second
    Object.assign(this, { log, onReading, autoIndex });
    this.status = { mode: this.cfg.mode, ok: false, state: this.cfg.mode === 'off' ? 'Tidak dipakai' : 'Menyambung…', port: null, value: null, stable: false, unit: null, note: null, at: null, lines: [] };
    this.stream = null;
    this.timer = null;
    this.pollTimer = null;
    this.history = []; // [{value, at}] to decide stability when the scale sends no flag
    this.stopped = false;
    // PRINT mode (scale sends one line when PRINT is pressed, e.g. Fujitsu FSR-B "PRT" key mode):
    // the printed weight is kept and re-sent every second for PRINT_HOLD_MS, otherwise the server
    // would drop it after 3 s and show the camera reading again.
    this.printed = null; // { reading, at }
    this.holdTimer = setInterval(() => this.resendPrinted(), 1000);
    this.holdTimer.unref?.();
  }

  resendPrinted() {
    const p = this.printed;
    if (!p || this.stopped) return;
    if (Date.now() - p.at > PRINT_HOLD_MS) {
      this.printed = null;
      return;
    }
    this.onReading?.({ ...p.reading, held: true });
  }

  start() {
    if (this.cfg.mode !== 'rs232') return;
    this.stopped = false;
    this.open().catch(() => {});
  }

  stop() {
    this.stopped = true;
    this.printed = null;
    clearTimeout(this.blockTimer);
    clearTimeout(this.printTimer);
    clearInterval(this.holdTimer);
    clearTimeout(this.timer);
    clearInterval(this.pollTimer);
    this.stream?.destroy();
    this.stream = null;
  }

  set(patch) {
    this.status = { ...this.status, ...patch };
  }

  retry(msg) {
    if (msg !== this.status.state) this.log.warn(`[timbangan] ${msg}`);
    this.set({ ok: false, state: msg });
    clearInterval(this.pollTimer);
    this.stream?.destroy();
    this.stream = null;
    if (!this.stopped) this.timer = setTimeout(() => this.open().catch(() => {}), 5000);
  }

  async open() {
    const port = this.cfg.port === 'auto' || !this.cfg.port ? listSerialPorts()[this.autoIndex] : this.cfg.port;
    // a port chosen by hand can become the analyzer's after re-plugging; scale commands must never go to it
    if (port && nitonPorts().includes(port)) return this.retry(`${port} adalah alat XRF Niton, bukan timbangan — pilih port lain`);
    if (!port || !fs.existsSync(port)) return this.retry(port ? `port ${port} tidak ada — cek kabel/adaptor USB-serial` : 'adaptor USB-serial belum tercolok');
    const baud = BAUDS.includes(Number(this.cfg.baud)) ? Number(this.cfg.baud) : 9600;
    const parity = this.cfg.parity === 'even' ? ['parenb', '-parodd'] : this.cfg.parity === 'odd' ? ['parenb', 'parodd'] : ['-parenb'];
    const flag = process.platform === 'darwin' ? '-f' : '-F';
    try {
      await run('stty', [flag, port, String(baud), 'cs8', '-cstopb', ...parity, 'raw', '-echo', '-ixon', '-ixoff', '-crtscts', 'clocal'], { timeout: 5000 });
    } catch (e) {
      const msg = /denied/i.test(String(e.stderr || e.message)) ? `tidak ada izin membuka ${port} (grup dialout)` : `gagal mengatur ${port}: ${String(e.stderr || e.message).trim().split('\n')[0]}`;
      return this.retry(msg);
    }
    if (this.stopped) return; // settings changed meanwhile: this reader was replaced
    let buf = '';
    const s = fs.createReadStream(port, { highWaterMark: 256 });
    this.stream = s;
    this.set({ port, state: `Menunggu data dari ${port} (${baud} bps)…` });
    s.on('data', (chunk) => {
      buf += chunk.toString('latin1');
      const parts = buf.split(/\r\n|\r|\n/);
      buf = parts.pop() ?? '';
      if (buf.length > 512) buf = buf.slice(-512);
      for (const p of parts) this.onLine(p);
    });
    s.on('error', (e) => this.retry(/EACCES/.test(e.code) ? `tidak ada izin membuka ${port} (grup dialout)` : `${port}: ${e.message}`));
    s.on('close', () => !this.stopped && this.stream === s && this.retry(`${port} tertutup — kabel dicabut?`));
    // Scales that only answer on request: send the configured command (e.g. "P" or "SI") twice a second.
    const poll = String(this.cfg.poll ?? '');
    if (poll) {
      const cmd = poll.replace(/\\r/g, '\r').replace(/\\n/g, '\n');
      const out = fs.createWriteStream(port, { flags: 'a' });
      out.on('error', () => {});
      this.pollTimer = setInterval(() => out.write(cmd.endsWith('\n') || cmd.endsWith('\r') ? cmd : cmd + '\r\n'), 500);
    }
  }

  onLine(raw) {
    const text = raw.replace(/[^\x20-\x7e]/g, '').trim();
    if (!text) return;
    this.status.lines = [...this.status.lines, text].slice(-RAW_LINES);
    // STATUS field of a KEY:VALUE record (Fujitsu): stability of the WT line that follows it
    const st = /^STATUS\s*:\s*(\S+)/i.exec(text);
    if (st) {
      const v = st[1].toUpperCase();
      this.recordStatus = { stable: /^(STEADY|STABLE|ST)$/.test(v), over: /OVER|OL|ERR/.test(v), at: Date.now() };
      return;
    }
    const r = parseScaleLine(text);
    if (!r) return;
    const now = Date.now();
    const rs = this.recordStatus && now - this.recordStatus.at < 1000 ? this.recordStatus : null;
    if (rs?.over) Object.assign(r, { value: null, stable: false, note: 'Timbangan kelebihan beban / error' });
    let stable = r.stable ?? (rs ? rs.stable : null);
    // A weight line with no other weight line in the 2 s before it = sent by PRINT, not a stream:
    // the scale prints a settled weight, so it counts as stable unless the scale marks it moving.
    const isolated = r.value != null && !this.history.some((h) => now - h.at < PRINT_GAP_MS);
    if (r.value != null) {
      this.history.push({ value: r.value, at: now });
      this.history = this.history.filter((h) => now - h.at < 3000);
      if (stable == null && !isolated) {
        // no flag from the scale: the same weight for at least 1.5 s
        const since = this.history.filter((h) => now - h.at <= 1500);
        stable = since.length >= 2 && now - since[0].at >= 1000 && since.every((h) => h.value === r.value);
      }
    }
    const reading = { value: r.value, stable: !!stable && r.value != null && r.value > 0, unit: r.unit, note: r.note, at: new Date(now).toISOString() };
    this.printed = null; // any new line replaces a held print
    clearTimeout(this.printTimer);
    this.set({ ok: true, state: 'Terhubung', mode: this.cfg.mode, ...reading });
    this.onReading?.(reading);
    // Isolated line: a PRINT if nothing follows within PRINT_SETTLE_MS (a continuous scale sends the
    // next line sooner). Then it counts as stable — the scale prints a settled weight — unless the
    // scale itself marked it moving, and it is held on the screens.
    if (isolated && r.stable !== false && reading.value > 0) {
      this.printTimer = setTimeout(() => {
        if (this.stopped || this.history.at(-1)?.at !== now) return;
        const held = { ...reading, stable: true };
        this.printed = { reading: held, at: now };
        this.set({ stable: true, printMode: true });
        this.onReading?.(held);
      }, PRINT_SETTLE_MS);
    }
  }
}
