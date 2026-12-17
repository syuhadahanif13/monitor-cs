// Impor cabang Raja Emas dari data/cabang-rajaemas.json (diambil dari rajaemasindonesia.co.id).
// Per cabang baru: data cabang + wilayah harga, N counter ("Counter 1".."Counter N"), dan 1 akun
// admin cabang (username admin.<kode>, PIN 6 digit acak). Cabang yang kodenya sudah ada dilewati,
// jadi aman dijalankan ulang. PIN akun baru ditulis ke file CSV (--out), tidak ke log.
//
//   npm -w apps/server run seed:cabang -- --out=../../akun-admin-cabang.csv [--counters=5] [--dry-run]
import crypto from 'node:crypto';
import fs from 'node:fs';
import { pool } from './db.ts';
import { hashPin } from './auth.ts';
import { COUNTER_DEFAULT, buatCounterAwal } from './counterawal.ts';

interface Cabang {
  no: number;
  kode: string;
  nama: string;
  alamat: string;
  hp: string;
  jam: string;
  wilayahKarat: string;
  wilayahBeli: string;
}

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const out = arg('out');
const counters = Math.max(1, Math.min(10, Number(arg('counters') ?? COUNTER_DEFAULT)));
const dryRun = process.argv.includes('--dry-run');
if (!out && !dryRun) {
  console.error('Wajib --out=<file.csv> untuk menyimpan PIN akun admin cabang (atau --dry-run).');
  process.exit(1);
}
if (out && !dryRun && fs.existsSync(out)) {
  console.error(`${out} sudah ada. Pakai nama file lain agar PIN yang tersimpan tidak tertimpa.`);
  process.exit(1);
}

const data: { cabang: Cabang[] } = JSON.parse(fs.readFileSync(new URL('../data/cabang-rajaemas.json', import.meta.url), 'utf8'));
const csvCell = (v: string) => `"${String(v).replace(/"/g, '""')}"`;
const rows: string[][] = [];
let created = 0;
let skipped = 0;

const c = await pool.connect();
try {
  await c.query('BEGIN');
  for (const b of data.cabang) {
    const kode = b.kode.toUpperCase();
    const exists = (await c.query('SELECT id FROM branches WHERE kode = $1', [kode])).rows[0];
    if (exists) {
      skipped++;
      continue;
    }
    const username = `admin.${kode.toLowerCase()}`;
    if ((await c.query('SELECT 1 FROM staff WHERE username = $1', [username])).rows[0]) {
      throw new Error(`Username ${username} sudah dipakai (cabang ${kode} belum ada) — periksa data sebelum lanjut`);
    }
    const branch = (
      await c.query(
        `INSERT INTO branches (kode, nama, alamat, harga_wilayah_karat, harga_wilayah_beli) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [kode, b.nama, b.alamat, b.wilayahKarat, b.wilayahBeli],
      )
    ).rows[0];
    await buatCounterAwal(c, branch.id, counters);
    const pin = String(crypto.randomInt(100000, 1000000));
    await c.query(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,'admin')`, [
      branch.id,
      `ADMIN ${kode}`,
      username,
      hashPin(pin),
    ]);
    rows.push([kode, b.nama, username, pin, b.alamat, b.hp]);
    created++;
  }
  await c.query('INSERT INTO audit_log (tx_id, actor, action, data) VALUES (NULL, $1, $2, $3)', [
    'impor cabang',
    'branch.import',
    JSON.stringify({ created, skipped, counters, sumber: 'data/cabang-rajaemas.json' }),
  ]);
  if (dryRun) {
    await c.query('ROLLBACK');
  } else {
    // Tulis CSV dulu (tidak pernah menimpa); bila gagal, database tidak berubah.
    if (rows.length) {
      const header = ['kode', 'cabang', 'username', 'pin', 'alamat', 'hp'];
      fs.writeFileSync(out!, [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n', { mode: 0o600, flag: 'wx' });
    }
    await c.query('COMMIT');
  }
} catch (e) {
  await c.query('ROLLBACK');
  throw e;
} finally {
  c.release();
  await pool.end();
}

console.log(
  `${dryRun ? '[uji, tidak disimpan] ' : ''}${created} cabang baru (${counters} counter + 1 admin per cabang), ${skipped} sudah ada dilewati.` +
    (dryRun || !rows.length ? '' : ` PIN tersimpan di ${out}`),
);
