// Branch details from the REI API, against a fake REI server. Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import http from 'node:http';
import test, { after } from 'node:test';
import { randomInt } from 'node:crypto';
import type { AddressInfo } from 'node:net';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

// One pool for the whole file.
after(async () => {
  if (TEST_DATABASE_URL) await (await import('./db.ts')).pool.end();
});

test('jam buka dan nama cabang REI dirapikan', async () => {
  const { jamBuka, namaCabang } = await import('./reisource.ts');
  assert.equal(jamBuka('Jam Operasional : 10.00 - 21.00 WIB'), '10.00 - 21.00 WIB');
  assert.equal(jamBuka('Jam Operasional : Pukul 10.00-20.00 WIB'), '10.00-20.00 WIB');
  assert.equal(jamBuka('  '), null);
  assert.equal(namaCabang('Palu- Sulteng'), 'RAJA EMAS - PALU - SULTENG');
  assert.equal(namaCabang('Jakarta Utara - Batavia PIK'), 'RAJA EMAS - JAKARTA UTARA - BATAVIA PIK');
});

test('pasangan awal menunjuk ke cabang REI yang berbeda', async () => {
  const { PASANGAN_AWAL } = await import('./reisource.ts');
  const titles = Object.values(PASANGAN_AWAL).map((t) => t.toLowerCase());
  assert.equal(new Set(titles).size, titles.length);
});

test('sinkron REI: tautan otomatis, data cabang, pilihan admin, data tidak lengkap', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const n = randomInt(1_000_000, 900_000_000);
  // Letters only: digits in a name count as a branch number for the name matcher.
  const x = Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join('');
  const tel = (i: number) => `0822-${String(n).slice(0, 4)}-${String(i).padStart(4, '0')}`;
  const rec = (i: number, title: string, phone: string) => ({
    id: n + i,
    branch_number: i,
    title,
    address: `Jl. ${title} No. ${i}`,
    phone,
    hours: 'Jam Operasional : 10.00 - 21.00 WIB',
    notes: 'BUKA SETIAP HARI',
    map_link: `https://maps.app.goo.gl/${n + i}`,
    latitude: -6.1,
    longitude: 106.8,
    city: 'Kota Salah', // wrong at REI today: never taken
    province: 'Maluku',
    district: null,
  });
  let rei = [
    rec(1, `Zulu${x} - Mall Satu`, tel(1)), // name and phone agree
    rec(2, `Yankee${x}`, tel(2)), // phone only (our name differs)
    rec(3, `Xray${x}`, tel(9)), // phone points at another branch than the name: left alone
  ];
  let total: number | null = null;
  const srv = http.createServer((req, res) => {
    if (req.headers.authorization !== 'Bearer kunci-rei') {
      res.statusCode = 401;
      return res.end('{"success":false}');
    }
    const u = new URL(req.url!, 'http://x');
    const off = Number(u.searchParams.get('offset'));
    const lim = Number(u.searchParams.get('limit'));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ success: true, data: rei.slice(off, off + lim), pagination: { total: total ?? rei.length, count: 0, offset: off } }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.REI_BRANCH_API_URL = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/branches.php`;
  process.env.REI_BRANCH_API_KEY = 'kunci-rei';
  const { applySchema, one, q } = await import('./db.ts');
  const { syncRei } = await import('./reisource.ts');
  t.after(() => srv.close());
  await applySchema();
  const cabang = (kode: string, nama: string, telepon: string) =>
    one(`INSERT INTO branches (kode, nama, alamat, telepon, kota) VALUES ($1,$2,'Alamat CRM',$3,'KOTA CRM') RETURNING id`, [kode, nama, telepon]);
  const zulu = await cabang(`Z-${x}`, `RAJA EMAS - ZULU${x}`, tel(1));
  const yank = await cabang(`Y-${x}`, `RAJA EMAS - LAMA ${x}`, tel(2));
  const xray = await cabang(`X-${x}`, `RAJA EMAS - XRAY${x}`, tel(3));
  await cabang(`W-${x}`, `RAJA EMAS - WHISKEY${x}`, tel(9));
  const row = (id: string) => one('SELECT * FROM branches WHERE id = $1', [id]);

  const r1 = await syncRei('uji');
  assert.ok(r1.ok, JSON.stringify(r1));
  const z = await row(zulu.id);
  assert.equal(z.rei_branch_id, n + 1);
  assert.equal(z.nama, `RAJA EMAS - ZULU${x} - MALL SATU`);
  assert.equal(z.alamat, `Jl. Zulu${x} - Mall Satu No. 1`);
  assert.equal(z.jam_buka, '10.00 - 21.00 WIB');
  assert.equal(z.catatan_buka, 'BUKA SETIAP HARI');
  assert.equal(z.maps_url, `https://maps.app.goo.gl/${n + 1}`);
  assert.equal(z.telepon, tel(1));
  assert.equal(z.kota, 'KOTA CRM', 'kota tidak diambil dari REI');
  assert.equal((await row(yank.id)).rei_branch_id, n + 2, 'nomor telepon saja cukup bila tidak ada yang bertentangan');
  assert.equal((await row(xray.id)).rei_branch_id, null, 'nama dan telepon bertentangan: tidak ditautkan');
  assert.equal((await one('SELECT count(*)::int AS n FROM rei_branches WHERE id BETWEEN $1 AND $2', [n, n + 9])).n, 3);

  // Nothing changed at REI: nothing changes here.
  const r2 = await syncRei('uji');
  assert.ok(r2.ok);
  assert.deepEqual([r2.changes.linked, r2.changes.updated.filter((u) => u.includes(x))], [[], []]);

  // Admin pusat: Xray is REI 3, Yankee is not in REI. The sync keeps both choices.
  await q('UPDATE branches SET rei_branch_id = $1, rei_manual = true WHERE id = $2', [n + 3, xray.id]);
  await q('UPDATE branches SET rei_branch_id = NULL, rei_manual = true WHERE id = $1', [yank.id]);
  assert.ok((await syncRei('uji')).ok);
  assert.equal((await row(xray.id)).nama, `RAJA EMAS - XRAY${x}`);
  assert.equal((await row(xray.id)).rei_branch_id, n + 3);
  assert.equal((await row(yank.id)).rei_branch_id, null, 'pilihan admin tidak ditautkan ulang');

  // A short answer changes nothing.
  rei = rei.map((r) => ({ ...r, address: 'Alamat baru' }));
  total = 10;
  const r4 = await syncRei('uji');
  assert.equal(r4.ok, false);
  assert.equal((await row(zulu.id)).alamat, `Jl. Zulu${x} - Mall Satu No. 1`);
  total = null;

  process.env.REI_BRANCH_API_KEY = 'salah';
  const r5 = await syncRei('uji');
  assert.equal(r5.ok, false);
  assert.match(r5.ok ? '' : r5.error, /401/);
});

test('sinkron CRM tidak menimpa cabang yang tertaut ke REI', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const n = randomInt(1_000_000, 900_000_000);
  const crm = http.createServer((req, res) => {
    const data = req.url!.includes('/outlets')
      ? [
          { id: n, name: 'Outlet - Nama CRM', address: 'Alamat CRM', phone: '0211', city: { id: 1, name: 'KOTA CRM' } },
          { id: n + 1, name: 'Outlet - Lain CRM', address: 'Alamat CRM 2', phone: '0212', city: { id: 1, name: 'KOTA CRM' } },
        ]
      : [{ id: n, name: 'Siti', email: null, outlet: { id: n, name: '' } }];
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ success: true, data, meta: { current_page: 1, last_page: 1 } }));
  });
  await new Promise<void>((r) => crm.listen(0, '127.0.0.1', r));
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.CRM_API_URL = `http://127.0.0.1:${(crm.address() as AddressInfo).port}`;
  process.env.CRM_API_KEY = 'kunci-uji';
  process.env.CS_SUMBER = 'crm'; // these tests are about CS from the CRM (.env may hold KARYAWAN_API_KEY)
  const { applySchema, one } = await import('./db.ts');
  const { syncCrmStaff } = await import('./crmsource.ts');
  t.after(() => crm.close());
  await applySchema();
  const a = await one(`INSERT INTO branches (kode, nama, alamat, crm_outlet_id, rei_branch_id) VALUES ($1,'RAJA EMAS - DARI REI','Alamat REI',$2,$3) RETURNING id`, [
    `RA-${n}`,
    n,
    n,
  ]);
  const b = await one(`INSERT INTO branches (kode, nama, alamat, crm_outlet_id) VALUES ($1,'LAMA','Lama',$2) RETURNING id`, [`RB-${n}`, n + 1]);
  const r = await syncCrmStaff('uji', { force: true }); // leftovers of other tests are deactivated
  assert.ok(r.ok, JSON.stringify(r));
  const ra = await one('SELECT * FROM branches WHERE id = $1', [a.id]);
  assert.deepEqual([ra.nama, ra.alamat, ra.telepon, ra.kota], ['RAJA EMAS - DARI REI', 'Alamat REI', null, 'KOTA CRM'], 'kota tetap dari CRM');
  assert.ok(ra.crm_synced_at);
  const rb = await one('SELECT * FROM branches WHERE id = $1', [b.id]);
  assert.deepEqual([rb.nama, rb.alamat, rb.kota], ['RAJA EMAS - LAIN CRM', 'Alamat CRM 2', 'KOTA CRM'], 'cabang tanpa REI tetap mengikuti CRM');
  assert.equal((await one('SELECT branch_id FROM staff WHERE crm_cs_id = $1', [n])).branch_id, a.id, 'CS tetap dari CRM');
});

test('sinkron REI: ID REI bergeser — tautan mengikuti nama outlet CRM lalu judul', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const n = randomInt(1_000_000, 900_000_000);
  const x = Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join('');
  const rec = (id: number, title: string) => ({ id, branch_number: id - n, title, address: `Jl. ${title}`, phone: null, hours: null, notes: null, map_link: null });
  let rei = [rec(n + 1, `Golf${x}`), rec(n + 2, `Hotel${x}`), rec(n + 3, `India${x}`)];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url!, 'http://x');
    const off = Number(u.searchParams.get('offset'));
    const lim = Number(u.searchParams.get('limit'));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ success: true, data: rei.slice(off, off + lim), pagination: { total: rei.length, count: 0, offset: off } }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.REI_BRANCH_API_URL = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/branches.php`;
  process.env.REI_BRANCH_API_KEY = 'kunci-rei';
  const { applySchema, one, q } = await import('./db.ts');
  const { syncRei } = await import('./reisource.ts');
  await applySchema();
  // Production on 2026-12-10: links made earlier now point one id off, and the branches show the neighbour's name.
  const cabang = async (i: number, crm: string, reiId: number | null, nama: string, manual = false) => {
    await q('INSERT INTO crm_outlets (id, name, phone, address) VALUES ($1,$2,NULL,$3)', [n + i, `Outlet - ${crm}`, `Jl. ${crm}`]);
    return one(`INSERT INTO branches (kode, nama, alamat, crm_outlet_id, rei_branch_id, rei_manual) VALUES ($1,$2,'',$3,$4,$5) RETURNING id`, [
      `${crm.toUpperCase()}-${n}`,
      nama,
      n + i,
      reiId,
      manual,
    ]);
  };
  const golf = await cabang(1, `Golf${x}`, n + 2, `RAJA EMAS - HOTEL${x}`);
  const hotel = await cabang(2, `Hotel${x}`, n + 3, `RAJA EMAS - INDIA${x}`);
  const india = await cabang(3, `India${x}`, n + 1, `RAJA EMAS - GOLF${x}`, true); // an admin pick, shifted too
  const row = (b: { id: string }) => one('SELECT nama, rei_branch_id, rei_title, rei_manual FROM branches WHERE id = $1', [b.id]);

  const r1 = await syncRei('uji');
  assert.ok(r1.ok, JSON.stringify(r1));
  assert.deepEqual(await row(golf), { nama: `RAJA EMAS - GOLF${x}`, rei_branch_id: n + 1, rei_title: `Golf${x}`, rei_manual: false });
  assert.deepEqual(await row(hotel), { nama: `RAJA EMAS - HOTEL${x}`, rei_branch_id: n + 2, rei_title: `Hotel${x}`, rei_manual: false });
  assert.deepEqual(await row(india), { nama: `RAJA EMAS - INDIA${x}`, rei_branch_id: n + 3, rei_title: `India${x}`, rei_manual: false }, 'pilihan admin yang bergeser ikut dibetulkan');

  // REI moves the ids again: every link follows its title.
  rei = [rec(n + 2, `Golf${x}`), rec(n + 3, `Hotel${x}`), rec(n + 4, `India${x}`)];
  const r2 = await syncRei('uji');
  assert.ok(r2.ok, JSON.stringify(r2));
  assert.deepEqual(
    [(await row(golf)).rei_branch_id, (await row(hotel)).rei_branch_id, (await row(india)).rei_branch_id],
    [n + 2, n + 3, n + 4],
  );
  assert.equal((await row(golf)).nama, `RAJA EMAS - GOLF${x}`);

  // A title gone from REI: the link is dropped and the branch shows its CRM name again.
  rei = [rec(n + 2, `Golf${x}`), rec(n + 3, `Hotel${x}`)];
  assert.ok((await syncRei('uji')).ok);
  assert.deepEqual([(await row(india)).rei_branch_id, (await row(india)).nama], [null, `RAJA EMAS - INDIA${x}`]);
});
