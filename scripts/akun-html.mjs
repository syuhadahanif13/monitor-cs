// Build a password-protected HTML page from the akun-*.csv files.
// Page and encryption: akun-halaman.mjs.
// Usage (password typed, never stored in a file or shown):
//   read -s "AKUN_PASSWORD?Kata sandi: " && export AKUN_PASSWORD && node scripts/akun-html.mjs . akun-monitor.html; unset AKUN_PASSWORD
// The password must open the existing page, so a typo cannot lock everyone out. New password: add --ganti-sandi.
// Every akun-*.csv in <repo-root> becomes one tab (git ignores those files and the output).
import fs from 'node:fs';
import path from 'node:path';
import { bukaHalaman, tulisHalaman } from './akun-halaman.mjs';

const [root, out] = process.argv.slice(2);
const password = process.env.AKUN_PASSWORD;
if (!password) throw new Error('AKUN_PASSWORD kosong');

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') row.push(cell), (cell = '');
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell), rows.push(row), (row = []), (cell = '');
    } else cell += ch;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  return rows.filter((r) => r.some((c) => c.trim()));
}

const TITLES = {
  'akun-superadmin.csv': 'Superadmin',
  'akun-admin-cabang.csv': 'Admin cabang',
  'akun-headstore.csv': 'Head Store',
  'akun-cs.csv': 'CS',
  'akun-checker.csv': 'Checker emas',
  'akun-finance.csv': 'Finance pusat',
  'akun-demo.csv': 'Akun demo',
  'akun-cs-dummy-cengkareng.csv': 'CS dummy',
};
const files = fs.readdirSync(root).filter((f) => /^akun-.*\.csv$/.test(f)).sort((a, b) => Object.keys(TITLES).indexOf(a) - Object.keys(TITLES).indexOf(b));
const sheets = files.map((f) => {
  const [head, ...rows] = parseCsv(fs.readFileSync(path.join(root, f), 'utf8'));
  return { file: f, title: TITLES[f] ?? f, head: head.map((h) => h.trim()), rows: rows.map((r) => r.map((c) => c.replace(/\s*\n\s*/g, ' ').trim())) };
});

if (!process.argv.includes('--ganti-sandi') && (await bukaHalaman(out, password)) === false) {
  console.error(`Kata sandi tidak cocok dengan ${out}. Halaman tidak diubah. Untuk kata sandi baru, tambahkan --ganti-sandi.`);
  process.exit(1);
}
const size = await tulisHalaman(out, password, sheets);
console.log(`ok · ${sheets.map((s) => `${s.title} ${s.rows.length}`).join(' · ')} · ${Math.round(size / 1024)} KB`);
