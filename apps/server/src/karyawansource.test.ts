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

test('CS dari data karyawan: siapa CS, pasangan akun CRM lama', async () => {
  const { isCsKaryawan, pasangkanCs } = await import('./karyawancs.ts');
  const k = (sub_divisi: string, kategori_jabatan: string) => ({ nip: 'x', nama: 'x', cabang: 'x', sub_divisi, kategori_jabatan });
  assert.ok(isCsKaryawan(k('Frontliner', 'Staff')));
  assert.ok(isCsKaryawan(k(' frontliner', 'Koordinator')));
  assert.ok(!isCsKaryawan(k('Frontliner', 'Head Store')), 'Head Store mendapat akun headstore');
  assert.ok(!isCsKaryawan(k('Frontliner', 'Vice Head')));
  assert.ok(!isCsKaryawan(k('Security', 'Staff')));

  // Role from the employee data.
  const { peranKaryawan } = await import('./karyawancs.ts');
  const p = (cabang: string, sub_divisi: string, kategori_jabatan = 'Staff') => peranKaryawan({ nip: 'x', nama: 'x', cabang, sub_divisi, kategori_jabatan });
  assert.equal(p('Bekasi (MBH)', 'Frontliner', 'Vice Head'), 'headstore');
  assert.equal(p('Bekasi (MBH)', 'Frontliner'), 'cs');
  assert.equal(p('Finance', 'Admin Finence'), 'finance');
  assert.equal(p('Finance', 'Staf Finance'), 'finance');
  assert.equal(p('Finance', '', 'Manager (MG)'), 'finance');
  assert.equal(p('Finance', 'Akuntan'), null, 'akuntan tidak mendapat akun');
  assert.equal(p('Operational', 'Admin Checker'), 'checker');
  assert.equal(p('Operational', 'Pengecekkan Emas'), 'checker');
  assert.equal(p('Operational', 'Cek Jewelry'), null);
  assert.equal(p('Petojo', 'Security'), null, 'bukan Frontliner lagi: tanpa akun');

  const akun = [
    { id: 'a1', nama: 'SITI NURHALIZA', branchId: 'B1' }, // same branch, same name
    { id: 'a2', nama: 'BUDI  santoso', branchId: 'B1' }, // moved to B2 since the CRM
    { id: 'a3', nama: 'DEWI LESTARI', branchId: 'B1' }, // words of the shorter name all in the longer one
    { id: 'a4', nama: 'ANDI', branchId: 'B1' }, // one word: too weak
    { id: 'a5', nama: 'RINA PUTRI', branchId: 'B1' }, // two employees named alike: left for admin
    { id: 'a6', nama: 'JOKO WIDODO', branchId: 'B3' },
  ];
  const orang = [
    { nip: 'n1', nama: 'Siti Nurhaliza', branchId: 'B1' },
    { nip: 'n2', nama: 'Budi Santoso', branchId: 'B2' },
    { nip: 'n3', nama: 'Dewi Lestari Ayu', branchId: 'B1' },
    { nip: 'n4', nama: 'Andi Wijaya', branchId: 'B1' },
    { nip: 'n5', nama: 'Rina Putri', branchId: 'B2' },
    { nip: 'n6', nama: 'Rina Putri', branchId: 'B4' },
    { nip: 'n7', nama: 'Joko Susilo', branchId: 'B3' },
  ];
  assert.deepEqual(Object.fromEntries(pasangkanCs(akun, orang)), { a1: 'n1', a2: 'n2', a3: 'n3' });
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
    emp(4, `Bravo${x} Park`, 'Head Store'), // another name than Bravo: a branch of its own
    emp(5, `Alfa${x}`, 'Koordinator'), // CS too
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
  const a3 = await akun(3);
  assert.deepEqual([a3.role, a3.branch_id, a3.username, a3.pin_hash], ['cs', alfa.id, `t${n}.3`, ''], 'Frontliner: akun CS, PIN dibuat admin');
  // Branches follow the employee data, names included; a name with no branch gets one (different name = different shop).
  assert.equal((await one('SELECT nama FROM branches WHERE id = $1', [alfa.id])).nama, `Alfa${x}`, 'nama cabang dari data karyawan');
  const park = await one('SELECT id, kode, nama, nama_karyawan FROM branches WHERE nama_karyawan = $1', [`Bravo${x} Park`]);
  assert.ok(park, 'cabang baru dibuat');
  assert.notEqual(park.id, bravo.id);
  assert.equal(park.nama, `Bravo${x} Park`);
  assert.deepEqual(
    (await q(`SELECT nama FROM counters WHERE branch_id = $1 ORDER BY nama`, [park.id])).map((r) => r.nama),
    ['Counter 1', 'Counter 2', 'Counter 3', 'Counter 4', 'Counter 5'],
    'cabang baru punya 5 counter',
  );
  assert.equal((await akun(4)).branch_id, park.id);
  assert.equal(await aktif(umumA), false, 'akun umum cabang yang punya akun pribadi dinonaktifkan');
  assert.equal(await aktif(umumB), true);
  // The CRM sync keeps the employee-data name.
  await q(`UPDATE branches SET nama = coalesce(nama_karyawan, 'NAMA CRM') WHERE id = $1`, [alfa.id]);
  assert.equal((await one('SELECT nama FROM branches WHERE id = $1', [alfa.id])).nama, `Alfa${x}`);
  const ulang = await syncKaryawan('uji');
  assert.ok(ulang.ok && !ulang.changes.cabangBaru.length && !ulang.changes.cabangNama.length, 'sinkron kedua tidak mengubah cabang');

  // A double of Bravo… Park (an earlier version made such): folded into the first, its account moved over.
  const dobel = await one(`INSERT INTO branches (kode, nama, nama_karyawan) VALUES ($1, $2, $2) RETURNING id`, [`${park.kode}-2`, `Bravo${x} Park`]);
  await q(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3)`, [dobel.id, `d1-${x}`, `d2-${x}`]);
  await q('UPDATE staff SET branch_id = $2 WHERE nip = $1', [`T${n}.4`, dobel.id]);
  const lipat = await syncKaryawan('uji');
  assert.ok(lipat.ok && lipat.changes.cabangDobel.length === 1, JSON.stringify(lipat));
  assert.equal(await one('SELECT 1 FROM branches WHERE id = $1', [dobel.id]), null, 'cabang dobel tanpa riwayat dihapus');
  assert.equal((await akun(4)).branch_id, park.id);

  // Admin pusat: "Bravo… Park" is Bravo. The choice is kept.
  await q('UPDATE karyawan_cabang SET branch_id = $2, manual = true WHERE nama = $1', [`Bravo${x} Park`, bravo.id]);
  assert.ok((await syncKaryawan('uji')).ok);
  assert.equal((await akun(4)).branch_id, bravo.id);
  assert.equal(await aktif(umumB), false);
  assert.equal((await one('SELECT nama FROM branches WHERE id = $1', [bravo.id])).nama, `Bravo${x} Park`);

  // Person 4 is no longer Head Store (and no longer Frontliner): account off, Bravo's shared account back on.
  data = data.map((k) => (k.nip === `T${n}.4` ? { ...k, kategori_jabatan: 'Staff', sub_divisi: 'Security' } : k));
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

  // Person 3 becomes Vice Head: the same account turns into a Head Store account.
  data = data.map((k) => (k.nip === `T${n}.3` ? { ...k, kategori_jabatan: 'Vice Head' } : k));
  const r35 = await syncKaryawan('uji');
  assert.ok(r35.ok, JSON.stringify(r35));
  assert.deepEqual([(await akun(3)).role, (await akun(3)).id], ['headstore', a3.id]);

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

test('sinkron karyawan: akun CS dari CRM dipasangkan, sisanya nonaktif, finance dan checker dari data karyawan', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const n = randomInt(1_000_000, 900_000_000);
  const x = Array.from({ length: 8 }, () => String.fromCharCode(65 + randomInt(26))).join('');
  const emp = (i: number, nama: string, cabang: string, kategori = 'Staff') => ({
    nip: `C${n}.${i}`,
    nama,
    cabang,
    sub_divisi: 'Frontliner',
    posisi_jabatan: kategori,
    kategori_jabatan: kategori,
  });
  let data: Record<string, string>[] = [
    emp(1, `Head ${x}`, `Charlie${x}`, 'Head Store'),
    emp(2, `Siti ${x}`, `Charlie${x}`), // = CRM account at Charlie
    emp(3, `Baru ${x}`, `Charlie${x}`), // no account: a new one, even with an unpaired CRM account at Charlie
    emp(4, `Lain ${x}`, `Delta${x}`), // no account: new account
    { ...emp(5, `Uang ${x}`, 'Finance'), sub_divisi: 'Admin Finance' }, // finance, at the head office
    { ...emp(6, `Cek ${x}`, 'Operational'), sub_divisi: 'Admin Checker' }, // checker
    { ...emp(7, `Hitung ${x}`, 'Finance'), sub_divisi: 'Akuntan' }, // no account
  ];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url!, 'http://x');
    const off = Number(u.searchParams.get('offset'));
    const lim = Number(u.searchParams.get('limit'));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ total: data.length, limit: lim, offset: off, data: data.slice(off, off + lim) }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.KARYAWAN_API_URL = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/v1/employees`;
  process.env.KARYAWAN_API_KEY = 'kunci-karyawan';
  const { applySchema, one, q } = await import('./db.ts');
  const { syncKaryawan, menungguAkun } = await import('./karyawansource.ts');
  await applySchema();
  await q('UPDATE staff SET nip = NULL, active = false WHERE nip LIKE $1 OR nip LIKE $2', ['T%', 'C%']);
  const cabang = (kode: string, nama: string) => one(`INSERT INTO branches (kode, nama, alamat) VALUES ($1,$2,'') RETURNING id`, [kode, nama]);
  const pusat = (await one(`SELECT id FROM branches WHERE kode = 'PST'`)) ?? (await cabang('PST', 'RAJA EMAS - PUSAT'));
  const charlie = await cabang(`C-${x}`, `RAJA EMAS - CHARLIE${x}`);
  const delta = await cabang(`D-${x}`, `RAJA EMAS - DELTA${x}`);
  const crm = (nama: string, u: string, id: number) =>
    one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role, crm_cs_id) VALUES ($1,$2,$3,'hash-lama','cs',$4) RETURNING id`, [charlie.id, nama, u, id]);
  const siti = await crm(`SITI ${x}`, `siti.${x.toLowerCase()}`, n);
  const lama = await crm(`ORANG LAMA ${x}`, `lama.${x.toLowerCase()}`, n + 1);

  const r = await syncKaryawan('uji');
  assert.ok(r.ok, JSON.stringify(r));
  const s = await one('SELECT * FROM staff WHERE id = $1', [siti.id]);
  assert.deepEqual([s.nip, s.username, s.pin_hash, s.active], [`C${n}.2`, `siti.${x.toLowerCase()}`, 'hash-lama', true], 'username, PIN tetap');
  const b = await one('SELECT * FROM staff WHERE nip = $1', [`C${n}.3`]);
  assert.deepEqual([b.role, b.branch_id, b.pin_hash], ['cs', charlie.id, ''], 'akun NIP baru, PIN dibuat admin');
  assert.deepEqual(menungguAkun(), []);
  const d = await one('SELECT * FROM staff WHERE nip = $1', [`C${n}.4`]);
  assert.deepEqual([d.role, d.branch_id, d.username], ['cs', delta.id, `c${n}.4`]);
  assert.equal((await one('SELECT active FROM staff WHERE id = $1', [lama.id])).active, false, 'akun CRM yang tidak ada di data karyawan: bukan CS lagi');
  assert.ok(r.ok && r.changes.csLamaNonaktif.some((u) => u.startsWith(`lama.${x.toLowerCase()}`)));
  const f = await one('SELECT * FROM staff WHERE nip = $1', [`C${n}.5`]);
  assert.deepEqual([f.role, f.branch_id], ['finance', pusat.id], 'finance di pusat');
  assert.equal((await one('SELECT role FROM staff WHERE nip = $1', [`C${n}.6`])).role, 'checker');
  assert.equal(await one('SELECT 1 FROM staff WHERE nip = $1', [`C${n}.7`]), null, 'akuntan tanpa akun');
  assert.equal(await one(`SELECT 1 FROM branches WHERE nama_karyawan IN ('Finance', 'Operational')`), null, 'divisi bukan cabang');

  // Siti moves to Finance: the same account becomes a finance account at the head office. Lain leaves Frontliner: off.
  data = data.map((k) =>
    k.nip === `C${n}.2` ? { ...k, cabang: 'Finance', sub_divisi: 'Staff Finance' } : k.nip === `C${n}.4` ? { ...k, sub_divisi: 'Security' } : k,
  );
  assert.ok((await syncKaryawan('uji')).ok);
  const s2 = await one('SELECT * FROM staff WHERE id = $1', [siti.id]);
  assert.deepEqual([s2.role, s2.branch_id, s2.username, s2.pin_hash, s2.active], ['finance', pusat.id, `siti.${x.toLowerCase()}`, 'hash-lama', true]);
  assert.equal((await one('SELECT active FROM staff WHERE nip = $1', [`C${n}.4`])).active, false, 'bukan Frontliner lagi: nonaktif');

  // Finance accounts are not corrected from the employee data (name, role, branch) nor switched off; the same account
  // even when the data spells the NIP differently.
  await q('DELETE FROM staff WHERE upper(nip) = $1 OR username = $2', ['EMA.1124010', 'ema.1124010']);
  const ade = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role, nip) VALUES ($1,'ADE DWI APRIANTI','ema.1124010','','finance','EMA.1124010') RETURNING id`, [pusat.id]);
  data = [...data, { ...emp(9, 'Ade Dwi A.', `Charlie${x}`), nip: 'ema. 1124010' }]; // Frontliner at Charlie in the data
  assert.ok((await syncKaryawan('uji')).ok);
  const a1 = await q(`SELECT id, role, branch_id, active, nama FROM staff WHERE upper(replace(nip, ' ', '')) = $1`, ['EMA.1124010']);
  assert.deepEqual(a1.map((r) => [r.id, r.role, r.branch_id, r.active, r.nama]), [[ade.id, 'finance', pusat.id, true, 'ADE DWI APRIANTI']], 'satu akun, tidak diubah');
  data = data.filter((k) => !k.nip.startsWith('ema.') && k.nip !== `C${n}.2`); // Siti (finance now) leaves the data too
  assert.ok((await syncKaryawan('uji')).ok);
  assert.equal((await one('SELECT active FROM staff WHERE id = $1', [ade.id])).active, true, 'tidak ada di data: tetap aktif');
  assert.equal((await one('SELECT active FROM staff WHERE id = $1', [siti.id])).active, true, 'finance tidak dinonaktifkan');
});
