// Dijalankan lewat uji-ezmeterai.mjs: satu surat kepemilikan uji → e-meterai sandbox, hasilnya ditunggu di sini.
import crypto from 'node:crypto';
import path from 'node:path';
import sharp from 'sharp';
import { pernyataanKepemilikan, type Ownership } from '@rajaemas/shared';
import { env } from './env.ts';

if (!env.databaseUrl.endsWith('@localhost:5433/rajaemas_uji') || !env.ezMeteraiUrl.includes('api-sandbox.')) {
  throw new Error('Hanya untuk database uji dan sandbox: jalankan "npm run uji:surat"');
}
const { applySchema, one, pool } = await import('./db.ts');
const { antreMeterai, kerjakan } = await import('./meterai.ts');
const { docSlug, hashDoc } = await import('./documents.ts');
const { saveFile } = await import('./storage.ts');

await applySchema();
const c = await one(`SELECT c.id, c.branch_id, s.id AS staff_id FROM counters c JOIN staff s ON s.username = 'cs1' LIMIT 1`);
if (!c) throw new Error('Database uji masih kosong: jalankan "npm run uji:seed" dulu');

const suf = crypto.randomBytes(3).toString('hex').toUpperCase();
const own: Ownership = { status: 'Milik sendiri', asal: 'Beli di toko emas' };
const no = `UJI/SKK/${suf}`;
const content: any = {
  kind: 'kepemilikan', title: 'Surat Keterangan Kepemilikan Emas', no, tx_no: `UJI/${suf}`,
  gerai: { nama: 'GERAI UJI', alamat: 'Jl. Uji 1' }, petugas: 'CS UJI',
  pihak: { nama: 'PELANGGAN UJI', nik: '3201010101010001', id_label: 'NIK', id_nomor: '3201010101010001', kewarganegaraan: null, tgl_lahir: null, umur: null, agama: null, alamat: 'JL. UJI NO. 1, KOTA UJI', hp: '081200000000' },
  kepemilikan: own, pernyataan: pernyataanKepemilikan(own),
  items: [{ no: 1, jenis: 'Perhiasan', nama: 'Cincin', kondisi: 'Baik', sub_item: [], berat_kotor: 2, non_emas: 0, berat_bersih: 2, kadar: 75, kadar_dari: 'XRF' }],
};
const sig = await sharp(
  Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><path d="M20 70 C60 0 80 120 120 50 S190 20 280 60" fill="none" stroke="#000" stroke-width="4"/></svg>'),
).png().toBuffer();
const sigPath = await saveFile('ttd', sig, 'png');
const tx = await one<{ id: string }>(
  `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, demo, cs_ttd_path, cs_ttd_nama, cs_ttd_at)
   VALUES ($1,$2,$3,$4,$5,2000000,'jual',false,$6,'CS UJI',now()) RETURNING id`,
  [content.tx_no, c.branch_id, c.id, c.staff_id, JSON.stringify({ nama: 'PELANGGAN UJI', nik: '3201010101010001' }), sigPath],
);
const d = await one<{ id: string }>(
  `INSERT INTO documents (tx_id, kind, no, content, signature_path, content_hash) VALUES ($1,'kepemilikan',$2,$3,$4,$5) RETURNING id`,
  [tx!.id, no, JSON.stringify(content), sigPath, hashDoc(content, sig)],
);
console.log(`Surat ${no} dibuat, dikirim ke ${env.ezMeteraiUrl} …`);
await antreMeterai({ demo: false }, { id: d!.id, no });

let akhir = '';
let m: any;
for (let i = 0; i < 90; i++) {
  await new Promise((r) => setTimeout(r, 2000));
  await kerjakan();
  m = await one('SELECT status, error, pdf_path FROM meterai WHERE doc_id = $1', [d!.id]);
  const s = `${m.status}${m.error ? `: ${m.error}` : ''}`;
  if (s !== akhir) console.log(' ', (akhir = s));
  if (m.status === 'selesai' || m.status === 'gagal' || m.error) break;
}
if (m.status === 'selesai') {
  console.log(`BERHASIL. PDF bermeterai: ${path.join(env.storageDir, m.pdf_path)}`);
  console.log(`Halaman surat (server & web uji harus jalan): ${env.publicWebUrl}/dokumen/${docSlug(d!.id)}`);
} else {
  console.log('BELUM BERHASIL. Surat tetap di antrean database uji; server uji akan mencobanya lagi.');
  process.exitCode = 1;
}
await pool.end();
