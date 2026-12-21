// akun-monitor-cs.html straight from the database (Layerbase): every active CS, Head Store, finance, checker and admin pusat
// account, with the branch, name, NIP and username as they are in the database right now. No CSV in between.
//
//   node scripts/akun-monitor-cs.mjs        (macOS asks the password in a dialog; or set AKUN_PASSWORD)
//
//   --buat-pin       accounts with no PIN yet (new CS from the employee data) get a random PIN, written to the database
//   --reset-diatur-admin  accounts whose PIN is not known (shown "diatur admin") get a new random PIN; the old one stops
//                    working. Only when the PIN has not changed since it was read.
//   --ganti-sandi    a new password for the page (otherwise it must open the existing page)
//   --out <file>     default akun-monitor-cs.html in the repo root (git-ignored, like every akun-*.html)
//
// PINs are stored hashed, so the database cannot give them back. The page shows a PIN only when it is known and still
// opens the account: from the previous akun-monitor-cs.html, else from the akun-*.csv files. Otherwise:
//   "belum ada PIN"  → run again with --buat-pin, or Akun → Buat PIN in the app
//   "diatur admin"   → set in the app by admin pusat; reset it in Akun when the person forgot it
// DATABASE_URL comes from the environment, else apps/server/.env. Read-only unless --buat-pin. Prints counts only.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseEnv } from 'node:util';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { bukaHalaman, tulisHalaman } from './akun-halaman.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const out = path.resolve(arg('--out') ?? path.join(root, 'akun-monitor-cs.html'));
const buatPin = process.argv.includes('--buat-pin');
const gantiSandi = process.argv.includes('--ganti-sandi');
const resetDiatur = process.argv.includes('--reset-diatur-admin');
// No AKUN_PASSWORD: ask in a macOS dialog with hidden input, so the command also works where nothing can be typed
// (the Claude message box). The password never appears on screen, in the shell history or in a file.
function tanyaSandi() {
  if (process.platform !== 'darwin') return '';
  const r = spawnSync('osascript', ['-e', 'text returned of (display dialog "Kata sandi akun-monitor-cs" default answer "" with hidden answer with title "Raja Emas" buttons {"Batal", "Buka"} default button "Buka")'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.replace(/\n$/, '') : '';
}
const password = process.env.AKUN_PASSWORD || tanyaSandi();
if (!password) { console.error('Kata sandi kosong atau dibatalkan. Tidak ada yang diubah.'); process.exit(1); }

let dbUrl = process.env.DATABASE_URL;
if (!dbUrl) {
  const f = path.join(root, 'apps/server/.env');
  if (fs.existsSync(f)) dbUrl = parseEnv(fs.readFileSync(f, 'utf8')).DATABASE_URL;
}
if (!dbUrl) { console.error('DATABASE_URL tidak ada (environment atau apps/server/.env).'); process.exit(1); }

// Old page first: a wrong password must not reach the database or overwrite anything.
const lama = gantiSandi ? null : await bukaHalaman(out, password);
if (lama === false) {
  console.error(`Kata sandi tidak cocok dengan ${path.basename(out)}. Tidak ada yang diubah. Untuk kata sandi baru, tambahkan --ganti-sandi.`);
  process.exit(1);
}

// ---- PINs known today: username → PIN ----
function parseCsv(t) {
  const rows = []; let r = [], c = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"' && t[i + 1] === '"') { c += '"'; i++; } else if (ch === '"') q = false; else c += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { r.push(c); c = ''; }
    else if (ch === '\n') { r.push(c); rows.push(r); r = []; c = ''; }
    else if (ch !== '\r') c += ch;
  }
  if (c || r.length) { r.push(c); rows.push(r); }
  return rows.filter((x) => x.length > 1);
}
const dikenal = new Map();
const catat = (head, rows) => {
  const ui = head.findIndex((h) => h.trim() === 'username'), pi = head.findIndex((h) => h.trim() === 'pin');
  if (ui < 0 || pi < 0) return;
  for (const r of rows) {
    const u = (r[ui] ?? '').trim(), p = (r[pi] ?? '').trim();
    if (u && /^\d{6}$/.test(p) && !dikenal.has(u)) dikenal.set(u, p);
  }
};
for (const s of lama?.sheets ?? []) catat(s.head, s.rows); // the previous page wins over older CSVs
for (const f of fs.readdirSync(root).filter((f) => /^akun-.*\.csv$/.test(f))) {
  const [head, ...rows] = parseCsv(fs.readFileSync(path.join(root, f), 'utf8'));
  if (head) catat(head, rows);
}

const checkPin = (pin, stored) => {
  const [s, h] = String(stored ?? '').split(':');
  if (!s || !h) return false;
  try { return crypto.timingSafeEqual(crypto.scryptSync(pin, Buffer.from(s, 'hex'), 32), Buffer.from(h, 'hex')); } catch { return false; }
};
const hashPin = (pin) => { const salt = crypto.randomBytes(16); return salt.toString('hex') + ':' + crypto.scryptSync(pin, salt, 32).toString('hex'); };
const mudah = (p) => /^(\d)\1{5}$/.test(p) || '01234567890'.includes(p) || '09876543210'.includes(p);
const pinAcak = () => { let p; do p = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0'); while (mudah(p)); return p; };

// ---- Database: read, close (checking ~1,600 PINs takes minutes; an idle remote connection gets cut) ----
const buka = async () => {
  const c = new pg.Client({ connectionString: dbUrl, keepAlive: true });
  c.on('error', () => {});
  await c.connect();
  return c;
};
let db = await buka();
const { rows: akun } = await db.query(
  `SELECT s.id, s.role, s.nama, s.jabatan, s.nip, s.username, s.pin_hash, s.crm_cs_id, b.kode, b.nama AS cabang,
          CASE WHEN s.role = 'finance' THEN coalesce(g.nama, 'pusat (belum ada grup)') END AS grup
     FROM staff s JOIN branches b ON b.id = s.branch_id LEFT JOIN finance_grup g ON g.id = s.finance_grup_id
    WHERE s.active AND NOT s.demo AND s.role IN ('cs', 'headstore', 'finance', 'checker', 'superadmin')
    ORDER BY b.kode, s.role DESC, s.nama, s.username`,
);
// The employee sync is audited only when it changed something: the last change, not the last run.
const { rows: [sk] } = await db.query(`SELECT max(at) AS at FROM audit_log WHERE action IN ('karyawan.sync', 'karyawan.sync_paksa')`);
await db.end();

const hitung = { pinDikenal: 0, belumAdaPin: 0, diaturAdmin: 0 };
const baru = [];
const reset = [];
for (const a of akun) {
  if (!a.pin_hash) {
    if (buatPin) { a.pin = pinAcak(); a.hash = hashPin(a.pin); baru.push(a); }
    else a.pin = 'belum ada PIN';
    hitung.belumAdaPin++;
    continue;
  }
  const p = dikenal.get(a.username);
  if (p && checkPin(p, a.pin_hash)) { a.pin = p; hitung.pinDikenal++; continue; }
  if (resetDiatur) { a.lama = a.pin_hash; a.pin = pinAcak(); a.hash = hashPin(a.pin); reset.push(a); continue; }
  a.pin = 'diatur admin';
  hitung.diaturAdmin++;
}

if (reset.length) {
  db = await buka();
  try {
    await db.query('BEGIN');
    // Only rows whose PIN is still the one read above: a PIN changed in the app meanwhile is never overwritten.
    const u = await db.query(
      `UPDATE staff s SET pin_hash = x.h FROM unnest($1::uuid[], $2::text[], $3::text[]) x(id, h, lama)
        WHERE s.id = x.id AND s.pin_hash = x.lama AND s.active`,
      [reset.map((a) => a.id), reset.map((a) => a.hash), reset.map((a) => a.lama)],
    );
    if (u.rowCount !== reset.length) throw new Error(`hanya ${u.rowCount} dari ${reset.length} PIN yang belum berubah; tidak ada yang diubah, jalankan ulang`);
    await db.query('INSERT INTO audit_log (tx_id, actor, action, data) VALUES (NULL, $1, $2, $3)', [
      'sistem', 'staff.pin', JSON.stringify({ alasan: 'Reset PIN "diatur admin" untuk akun-monitor-cs', jumlah: reset.length, usernames: reset.map((a) => a.username) }),
    ]);
    await db.query('COMMIT');
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    await db.end().catch(() => {});
    console.error(String(e.message ?? e));
    process.exit(1);
  }
  await db.end();
}

if (baru.length) {
  db = await buka();
  try {
    await db.query('BEGIN');
    // Only rows still without a PIN: a PIN set in the app meanwhile is never overwritten.
    const u = await db.query(
      `UPDATE staff s SET pin_hash = x.h FROM unnest($1::uuid[], $2::text[]) x(id, h) WHERE s.id = x.id AND s.pin_hash = '' AND s.active`,
      [baru.map((a) => a.id), baru.map((a) => a.hash)],
    );
    if (u.rowCount !== baru.length) throw new Error(`hanya ${u.rowCount} dari ${baru.length} akun yang masih tanpa PIN; tidak ada yang diubah, jalankan ulang`);
    await db.query('INSERT INTO audit_log (tx_id, actor, action, data) VALUES (NULL, $1, $2, $3)', [
      'sistem', 'staff.pin', JSON.stringify({ alasan: 'PIN awal untuk akun-monitor-cs', jumlah: baru.length, usernames: baru.map((a) => a.username) }),
    ]);
    await db.query('COMMIT');
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    await db.end().catch(() => {});
    console.error(String(e.message ?? e));
    process.exit(1);
  }
  await db.end();
}

const sumber = (a) => (a.nip ? 'data karyawan' : a.crm_cs_id ? 'CRM, belum tertaut NIP' : 'dibuat di aplikasi');
const sheet = (role, title, cols) => ({
  file: `${title} dari database`,
  title,
  head: cols.map(([h]) => h),
  rows: akun.filter((a) => a.role === role).map((a) => cols.map(([, f]) => String(f(a) ?? '').replace(/\s+/g, ' ').trim())),
});
const sheets = [
  sheet('cs', 'CS', [['kode', (a) => a.kode], ['cabang', (a) => a.cabang], ['nama', (a) => a.nama], ['nip', (a) => a.nip], ['username', (a) => a.username], ['pin', (a) => a.pin], ['sumber', sumber]]),
  sheet('headstore', 'Head Store', [['kode', (a) => a.kode], ['cabang', (a) => a.cabang], ['nama', (a) => a.nama], ['jabatan', (a) => a.jabatan], ['nip', (a) => a.nip], ['username', (a) => a.username], ['pin', (a) => a.pin]]),
  sheet('finance', 'Finance', [['nama', (a) => a.nama], ['jabatan', (a) => a.jabatan], ['nip', (a) => a.nip], ['grup', (a) => a.grup], ['username', (a) => a.username], ['pin', (a) => a.pin]]),
  sheet('checker', 'Checker', [['nama', (a) => a.nama], ['jabatan', (a) => a.jabatan], ['nip', (a) => a.nip], ['username', (a) => a.username], ['pin', (a) => a.pin]]),
  sheet('superadmin', 'Admin pusat', [['nama', (a) => a.nama], ['username', (a) => a.username], ['pin', (a) => a.pin]]),
];
const size = await tulisHalaman(out, password, sheets, { judul: 'Akun petugas Raja Emas' });

console.log({
  cs: sheets[0].rows.length,
  headStore: sheets[1].rows.length,
  finance: sheets[2].rows.length,
  checker: sheets[3].rows.length,
  adminPusat: sheets[4].rows.length,
  cabang: new Set(akun.map((a) => a.kode)).size,
  csTanpaNip: akun.filter((a) => a.role === 'cs' && !a.nip).length,
  ...hitung,
  ...(buatPin ? { pinBaruDibuat: baru.length } : {}),
  ...(resetDiatur ? { pinDireset: reset.length } : {}),
  diaturAdminPerPeran: Object.fromEntries(['cs', 'headstore', 'finance', 'checker', 'superadmin'].map((r) => [r, akun.filter((a) => a.role === r && (a.pin === 'diatur admin' || reset.includes(a))).length])),
  perubahanSinkronKaryawanTerakhir: sk?.at ? new Date(sk.at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) : 'belum ada',
});
console.log(`${path.basename(out)} ditulis (${Math.round(size / 1024)} KB).${!buatPin && hitung.belumAdaPin ? ` ${hitung.belumAdaPin} akun belum punya PIN: tambahkan --buat-pin.` : ''}`);
