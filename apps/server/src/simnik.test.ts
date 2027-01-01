// Newer SIM cards carry the NIK as the SIM number: such a SIM is checked against Dukcapil like a KTP (customer keyed
// by the NIK). An older SIM number (not a NIK) goes without Dukcapil. Database tests need TEST_DATABASE_URL.
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const PIN = '123456';

if (TEST_DATABASE_URL) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.PUBLIC_WEB_URL = 'http://test.local';
  process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
  for (const k of ['WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'BANK_API_CO_ID_KEY', 'EZMETERAI_API_KEY', 'ANTRIAN_WEBHOOK_URL']) process.env[k] = '';
  process.env.IDV_API_KEY = 'uji'; // verification on: a NIK must be verified (never called here)
} else process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';

test('SIM bernomor NIK dikenali (tanpa database)', async () => {
  const { simBerNik } = await import('@rajaemas/shared');
  assert.equal(simBerNik('3273015506900001', '15-06-1990'), true, 'perempuan: tanggal + 40');
  assert.equal(simBerNik('3273011506900001', '15-06-1990'), true);
  assert.equal(simBerNik('3273011506900001', '16-06-1990'), false, 'tanggal lahir tidak cocok');
  assert.equal(simBerNik('3273011506900001', null), false, 'tanggal lahir wajib');
  assert.equal(simBerNik('900115060001', '15-06-1990'), false, 'SIM lama 12 angka');
  assert.equal(simBerNik('90011506000123', '15-06-1990'), false, 'SIM lama 14 angka');
});

test('SIM bernomor NIK diverifikasi Dukcapil; SIM lama tidak', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin, sign } = await import('./auth.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  await applySchema();

  const sfx = randomUUID().slice(0, 8);
  const b = await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, $1, 'Jl. Uji', 2000000, now()) RETURNING id`, [`SN-${sfx}`]);
  const counter = async () => (await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'C', $2, $3) RETURNING id`, [b.id, randomUUID(), randomUUID()])).id as string;
  await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,'CS UJI',$2,$3,'cs') RETURNING id`, [b.id, `sn-${sfx}`, hashPin(PIN)]);

  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await app.register(websocket);
  await app.register(routes);
  await app.ready();
  const token = (await app.inject({ method: 'POST', url: '/api/login', payload: { username: `sn-${sfx}`, pin: PIN } })).json().token as string;
  const buka = async (idNomor: string, lain: Record<string, string> = {}) => {
    const r = await app.inject({
      method: 'POST',
      url: `/api/counters/${await counter()}/transactions`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        jenis: 'cek',
        ktpRef: `ktp/uji.jpg|${sign('ktp:ktp/uji.jpg')}`,
        customer: { nama: 'PEMEGANG SIM', nik: '', hp: '081234567891', tglLahir: '15-06-1990', alamat: 'JL. UJI NO. 1 BANDUNG', agama: 'Islam', kota: 'BANDUNG', idJenis: 'sim', idNomor, ...lain },
      },
    });
    const id = r.json().id as string | undefined;
    return { status: r.statusCode, body: r.json(), tx: id ? await one('SELECT customer, idv FROM transactions WHERE id = $1', [id]) : null };
  };

  // religion and city are required like the address
  const tanpaAgama = await buka('900100000001', { agama: '' });
  assert.equal(tanpaAgama.status, 400);
  assert.match(tanpaAgama.body.error, /Agama pelanggan wajib diisi/);
  const tanpaKota = await buka('900100000001', { kota: '  ' });
  assert.equal(tanpaKota.status, 400);
  assert.match(tanpaKota.body.error, /Kota\/Kabupaten pelanggan wajib diisi/);

  // the SIM number is a NIK: not verified yet → refused
  const nik = `3273${String(Date.now()).slice(-2)}150690${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;
  const belum = await buka(nik);
  assert.equal(belum.status, 400);
  assert.match(belum.body.error, /belum diverifikasi/);

  // verified earlier (same NIK, name, birth date): goes through as verified, keyed by the NIK
  await q(`INSERT INTO customers (nik, nama, tgl_lahir, verified_at, idv_reference) VALUES ($1, 'PEMEGANG SIM', '15-06-1990', now(), 'REF-UJI')`, [nik]);
  const sudah = await buka(nik);
  assert.equal(sudah.status, 200, JSON.stringify(sudah.body));
  assert.equal(sudah.tx.customer.nik, nik);
  assert.equal(sudah.tx.customer.idJenis, 'sim');
  assert.equal(sudah.tx.customer.idNomor, nik);
  assert.equal(sudah.tx.idv.result, 'verified');

  // an older SIM number: no Dukcapil
  const lama = await buka(`9001${sfx.replace(/\D/g, '0').slice(0, 8).padEnd(8, '0')}`);
  assert.equal(lama.status, 200, JSON.stringify(lama.body));
  assert.match(lama.tx.customer.nik, /^SIM-\d{12}$/);
  assert.equal(lama.tx.idv.result, 'override');
  assert.match(lama.tx.idv.alasan, /nomor belum NIK/);

  // E-meterai fee: jual only (the amount is set when a jual starts; the subtraction is checked in cek.test.ts)
  const { BIAYA_METERAI, BATAS_METERAI, biayaMeteraiUntuk, perluMeterai } = await import('@rajaemas/shared');
  assert.equal(BIAYA_METERAI, 12_000);
  assert.equal(BATAS_METERAI, 5_000_000);
  const cekTx = (await app.inject({ url: `/api/tx/${sudah.body.id}`, headers: { authorization: `Bearer ${token}` } })).json();
  assert.equal(cekTx.biayaMeterai, 0, 'cek emas: tanpa biaya materai');
  assert.equal(biayaMeteraiUntuk('jual', 12_000, 5_000_000), 12_000, 'jual Rp5 juta: dipotong');
  assert.equal(biayaMeteraiUntuk('jual', 12_000, 4_999_999), 0, 'jual di bawah Rp5 juta: tanpa potongan');
  assert.equal(biayaMeteraiUntuk('beli', 12_000, 20_000_000), 0, 'beli: tanpa potongan');
  assert.ok(perluMeterai(5_000_000) && !perluMeterai(4_999_999), 'e-meterai mulai Rp5 juta');
});
