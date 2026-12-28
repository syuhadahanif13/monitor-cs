// Uji e-meterai ke SANDBOX ezMeterai dengan database uji di komputer ini (README 5.9a).
//   npm run uji:server   server uji di http://localhost:8788 (web: npm run uji:web → http://localhost:5174)
//   npm run uji:seed     cabang, counter, dan login uji
//   npm run uji:surat    membuat satu surat uji yang sudah ditandatangani lalu membubuhkannya di sandbox
//
// Dari apps/server/.env hanya EZMETERAI_* yang dipakai. Semua yang lain dikosongkan, supaya uji coba tidak pernah
// menyentuh database produksi, bucket S3, WhatsApp, CRM, atau mesin antrian.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const dir = path.dirname(fileURLToPath(import.meta.url));
const file = path.join(dir, '.env');
const asli = fs.existsSync(file) ? parseEnv(fs.readFileSync(file, 'utf8')) : {};
const meterai = Object.fromEntries(Object.entries(asli).filter(([k]) => k.startsWith('EZMETERAI_')));

if (!meterai.EZMETERAI_API_KEY || !/^https:\/\/api-sandbox\.ezmeterai\.id\/?$/.test(meterai.EZMETERAI_BASE_URL ?? '')) {
  console.error('Berhenti: apps/server/.env harus berisi kunci sandbox dan EZMETERAI_BASE_URL=https://api-sandbox.ezmeterai.id');
  process.exit(1);
}

const APP = /^(AI|API_CO_ID|BANK|IDV|WA|CRM|S3|ANTRIAN|ADMIN|BRANCH|HARGA|EZMETERAI)_/;
const dasar = Object.fromEntries(Object.entries(process.env).filter(([k]) => !APP.test(k)));
// Kosong (bukan dihapus): nilai yang sudah ada, walau kosong, tidak ditimpa lagi oleh .env.
const kosong = Object.fromEntries(Object.keys(asli).map((k) => [k, '']));
const env = {
  ...dasar,
  ...kosong,
  ...meterai,
  EZMETERAI_AKTIF: '1',
  NODE_ENV: 'development',
  PORT: '8788',
  DATABASE_URL: 'postgres://rajaemas:rajaemas@localhost:5433/rajaemas_uji',
  APP_SECRET: 'rahasia-khusus-uji-lokal',
  PUBLIC_WEB_URL: 'http://localhost:5174',
  STORAGE_DIR: path.join(dir, 'storage', 'uji-ezmeterai'),
};

const skrip = { server: 'src/index.ts', seed: 'src/seed.ts', surat: 'src/uji-surat.ts' }[process.argv[2] ?? 'server'];
if (!skrip) {
  console.error('Pilihan: server, seed, atau surat');
  process.exit(1);
}
const p = spawn(process.execPath, ['--import', 'tsx', skrip], { cwd: dir, env, stdio: 'inherit' });
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => p.kill(s));
p.on('exit', (code) => process.exit(code ?? 1));
