// Head Store & Vice Head accounts from the REI employee data, against a fake employee API. Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import http from 'node:http';
import test, { after } from 'node:test';
import { randomInt } from 'node:crypto';
import type { AddressInfo } from 'node:net';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

after(async () => {
  if (TEST_DATABASE_URL) await (await import('./db.ts')).pool.end();
});

test('nama cabang data karyawan dicocokkan dengan nama cabang', async () => {
  const { cocokCabang } = await import('./karyawansource.ts');
  const b = [
    { id: 'malang', nama: 'RAJA EMAS - MALANG' },
    { id: 'batu', nama: 'RAJA EMAS - MALANG - BATU' },
    { id: 'aeon', nama: 'RAJA EMAS - KABUPATEN BEKASI - AEON MALL DELTAMAS CIKARANG' },
    { id: 'bali2', nama: 'RAJA EMAS - BALI OUTLET 2' },
    { id: 'bali3', nama: 'RAJA EMAS - BALI OUTLET 3' },
    { id: 'sleman', nama: 'RAJA EMAS - YOGYAKARTA - SLEMAN' },
    { id: 'malioboro', nama: 'RAJA EMAS - YOGYAKARTA - PLAZA MALIOBORO' },
    { id: 'itcbsd', nama: 'RAJA EMAS - TANGERANG SELATAN - MALL ITC BSD' },
  ];
  assert.equal(cocokCabang('Malang', b), 'malang', 'cabang tanpa kata lain menang');
  assert.equal(cocokCabang('AEON Delta Mas', b), 'aeon', 'DELTA MAS = DELTAMAS');
  assert.equal(cocokCabang('Bali 2', b), 'bali2');
  assert.equal(cocokCabang('BSD (ITC)', b), 'itcbsd');
  assert.equal(cocokCabang('Yogyakarta', b), null, 'dua cabang Yogyakarta: dipilih admin');
  assert.equal(cocokCabang('Pejaten Park', b), null);
});

test('jabatan, username, pasangan awal', async () => {
  const { isHeadStore, usernameNip, CABANG_AWAL } = await import('./karyawansource.ts');
  assert.ok(isHeadStore({ nip: 'x', nama: 'x', cabang: 'x', kategori_jabatan: 'Head Store' }));
  assert.ok(isHeadStore({ nip: 'x', nama: 'x', cabang: 'x', kategori_jabatan: 'vice head ' }));
  assert.ok(!isHeadStore({ nip: 'x', nama: 'x', cabang: 'x', kategori_jabatan: 'Head' }), 'Head divisi bukan Head Store');
  assert.ok(!isHeadStore({ nip: 'x', nama: 'x', cabang: 'x', kategori_jabatan: 'Staff' }));
  assert.equal(usernameNip('EMA.0223004'), 'ema.0223004');
  const kode = Object.values(CABANG_AWAL);
  assert.equal(new Set(kode).size, kode.length);
});

test('sinkron karyawan: akun pribadi, akun umum, pilihan admin, pengaman', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const n = randomInt(1_000_000, 900_000_000);
  // Letters only: digits in a name count as a branch number for the matcher.
  const x = Array.from({ length: 8 }, () => String.fromCharCode(65 + randomInt(26))).join('');
  const emp = (i: number, cabang: string, kategori: string) => ({
    nip: `T${n}.${i}`,
    nama: `Orang ${i} ${x}`,
    cabang,
    perusahaan: 'PT Uji',
    sub_divisi: 'Frontliner',
    posisi_jabatan: kategori,
    kategori_jabatan: kategori,
  });
  let data = [
    emp(1, `Alfa${x}`, 'Head Store'),
    emp(2, `Alfa${x}`, 'Vice Head'),
    emp(3, `Alfa${x}`, 'Staff'),
    emp(4, `Bravo${x} Park`, 'Head Store'), // no branch has "PARK": left for the admin
  ];
  let total: number | null = null;
  const srv = http.createServer((req, res) => {
    if (req.headers['x-api-key'] !== 'kunci-karyawan') {
      res.statusCode = 401;
      return res.end('{"detail":"Invalid API key"}');
    }
    const u = new URL(req.url!, 'http://x');
    const off = Number(u.searchParams.get('offset'));
    const lim = Number(u.searchParams.get('limit'));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ total: total ?? data.length, limit: lim, offset: off, data: data.slice(off, off + lim) }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.KARYAWAN_API_URL = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/v1/employees`;
  process.env.KARYAWAN_API_KEY = 'kunci-karyawan';
  const { applySchema, one, q } = await import('./db.ts');
  const { syncKaryawan } = await import('./karyawansource.ts');
  await applySchema();
  // Earlier runs' people are not in this answer: out of the way, so the guard counts only this run.
  await q('UPDATE staff SET nip = NULL, active = false WHERE nip LIKE $1', ['T%']);
  const cabang = (kode: string, nama: string) => one(`INSERT INTO branches (kode, nama, alamat) VALUES ($1,$2,'') RETURNING id`, [kode, nama]);
  const alfa = await cabang(`A-${x}`, `RAJA EMAS - KOTA - ALFA${x}`);
  const bravo = await cabang(`B-${x}`, `RAJA EMAS - BRAVO${x}`);
  const umum = (b: { id: string }, u: string) =>
    one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,'HEAD STORE',$2,'x','headstore') RETURNING id`, [b.id, u]);
  const umumA = await umum(alfa, `headstore.a-${x.toLowerCase()}`);
  const umumB = await umum(bravo, `headstore.b-${x.toLowerCase()}`);
  const akun = (i: number) => one('SELECT * FROM staff WHERE nip = $1', [`T${n}.${i}`]);
  const aktif = async (s: { id: string }) => (await one('SELECT active FROM staff WHERE id = $1', [s.id])).active;

  const r1 = await syncKaryawan('uji');
  assert.ok(r1.ok, JSON.stringify(r1));
  const a1 = await akun(1);
  assert.equal(a1.username, `t${n}.1`);
  assert.equal(a1.role, 'headstore');
  assert.equal(a1.branch_id, alfa.id);
  assert.equal(a1.pin_hash, '', 'PIN dibuat admin pusat');
  assert.equal(a1.nama, `ORANG 1 ${x}`);
  assert.equal(a1.jabatan, 'Head Store');
  assert.equal((await akun(2)).jabatan, 'Vice Head');
  assert.equal(await akun(3), null, 'staf biasa tidak mendapat akun');
  assert.equal(await akun(4), null, 'cabang belum dikenali: belum ada akun');
  assert.equal(await aktif(umumA), false, 'akun umum cabang yang punya akun pribadi dinonaktifkan');
  assert.equal(await aktif(umumB), true);

  // Admin pusat: "Bravo… Park" is Bravo. The choice is kept.
  await q('UPDATE karyawan_cabang SET branch_id = $2, manual = true WHERE nama = $1', [`Bravo${x} Park`, bravo.id]);
  assert.ok((await syncKaryawan('uji')).ok);
  assert.equal((await akun(4)).branch_id, bravo.id);
  assert.equal(await aktif(umumB), false);

  // Person 4 is no longer Head Store: account off, Bravo's shared account back on.
  data = data.map((k) => (k.nip === `T${n}.4` ? { ...k, kategori_jabatan: 'Staff' } : k));
  const r3 = await syncKaryawan('uji');
  assert.ok(r3.ok);
  assert.equal((await akun(4)).active, false);
  assert.equal(await aktif(umumB), true, 'akun umum aktif lagi');

  // A short answer changes nothing.
  total = 50;
  const r4 = await syncKaryawan('uji');
  assert.equal(r4.ok, false);
  assert.equal((await akun(1)).active, true);
  total = null;

  // No Head Store at all: held.
  const simpan = data;
  data = data.map((k) => ({ ...k, kategori_jabatan: 'Staff' }));
  assert.equal((await syncKaryawan('uji')).ok, false);
  assert.equal((await akun(1)).active, true);
  data = simpan;

  process.env.KARYAWAN_API_KEY = 'salah';
  const r5 = await syncKaryawan('uji');
  assert.equal(r5.ok, false);
  assert.match(r5.ok ? '' : r5.error, /401/);
});
