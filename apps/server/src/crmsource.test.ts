// Branches and CS from the CRM, against a fake CRM. Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { randomInt, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { lewatiOutlet, namaOutlet } from './crmmatch.ts';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

test('nama outlet CRM dirapikan', () => {
  for (const [dari, ke] of [
    ['Outlet -  Kendal', 'Kendal'],
    ['Outlet-cileungsi', 'cileungsi'],
    ['Outler-Cisarua', 'Cisarua'],
    ['REI -Lampung', 'Lampung'],
    ['Rei - Madura Bangkalan', 'Madura Bangkalan'],
    ['Outlet - Medan 7 ( Binjai )', 'Medan 7 (Binjai)'],
    ['Cikini 2', 'Cikini 2'],
    ['Reinha', 'Reinha'],
    ['Outlet', 'Outlet'],
  ])
    assert.equal(namaOutlet(dari), ke);
});

test('outlet yang bukan toko dilewati', () => {
  for (const name of ['Shopee ', 'TikTok Shop', 'event', 'App REI', 'Admin Sistem']) assert.ok(lewatiOutlet({ id: 1, name }), name);
  for (const name of ['Outlet - Sumedang', 'Cikini', 'Eventide Mall']) assert.ok(!lewatiOutlet({ id: 1, name }), name);
  assert.ok(lewatiOutlet({ id: 110, name: 'Outlet Bangka Belitung - Pangkal Pinang' }));
  assert.ok(lewatiOutlet({ id: 28, name: 'Mall Ambassador - Kuningan Jaksel' }), 'Ambassador ganda, CS-nya di outlet 33');
});

test('sinkron CRM: cabang, CS, dan yang keluar', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const n = randomInt(1_000_000, 900_000_000);
  const x = randomUUID().slice(0, 8);
  const outlets = [
    { id: n, name: `Outlet - Zeta${x}`, address: 'Jl. Satu No. 1', phone: '021', city: { id: 1, name: 'Bandung' } },
    { id: n + 1, name: 'Shopee', address: 'Marketplace', city: null },
  ];
  const orang = (i: number, name: string, email: string | null, outlet: number | null) => ({ id: n + i, name, email, outlet: outlet == null ? null : { id: outlet, name: '' } });
  let css = [
    orang(1, 'Ani', `ani${x}@a.id`, n),
    orang(2, 'Ani', `ani${x}@b.id`, n), // same username as the first
    orang(3, 'Budi', `Budi${x}@a.id`, n), // was added by hand here
    orang(4, 'Admin Toko Online', `online${x}@a.id`, n + 1),
    orang(5, 'Tanpa Outlet', null, null),
  ];
  const crm = http.createServer((req, res) => {
    const data = req.url!.includes('/outlets') ? outlets : css;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ success: true, data, meta: { current_page: 1, last_page: 1 } }));
  });
  await new Promise<void>((r) => crm.listen(0, '127.0.0.1', r));
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.CRM_API_URL = `http://127.0.0.1:${(crm.address() as AddressInfo).port}`;
  process.env.CRM_API_KEY = 'kunci-uji';
  process.env.CS_SUMBER = 'crm'; // these tests are about CS from the CRM (.env may hold KARYAWAN_API_KEY)
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { syncCrmStaff } = await import('./crmsource.ts');
  t.after(async () => {
    await pool.end();
    crm.close();
  });
  await applySchema();
  const lama = await one(`INSERT INTO branches (kode, nama) VALUES ($1, 'Cabang Lama') RETURNING id`, [`CR-${x}`]);
  const budi = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role, email) VALUES ($1,'BUDI',$2,'pin','cs',$3) RETURNING id`, [lama.id, `b-${x}`, `budi${x}@a.id`]);

  // Forced: CRM CS left in the test database by earlier runs are all deactivated here.
  const r1 = await syncCrmStaff('uji', { force: true });
  assert.ok(r1.ok, JSON.stringify(r1));
  const cabang = await one('SELECT * FROM branches WHERE crm_outlet_id = $1', [n]);
  assert.equal(cabang.nama, `RAJA EMAS - ZETA${x.toUpperCase()}`);
  assert.equal(cabang.kode, `ZETA${x.toUpperCase()}`);
  assert.equal(await one('SELECT 1 FROM branches WHERE crm_outlet_id = $1', [n + 1]), null, 'Shopee tidak menjadi cabang');
  const isi = () => q('SELECT * FROM staff WHERE crm_cs_id BETWEEN $1 AND $2 ORDER BY crm_cs_id', [n, n + 99]);
  let s = await isi();
  assert.deepEqual(s.map((p) => p.crm_cs_id - n), [1, 2, 3]);
  assert.ok(s.every((p) => p.active && p.branch_id === cabang.id && p.crm_synced_at));
  assert.notEqual(s[0].username, s[1].username);
  assert.equal(s[2].id, budi.id);
  assert.equal(s[2].pin_hash, 'pin', 'PIN petugas lama tetap');

  // Nothing changed in the CRM: nothing changes here.
  const r2 = await syncCrmStaff('uji');
  assert.ok(r2.ok);
  assert.deepEqual([r2.changes.added, r2.changes.updated, r2.changes.deactivated, r2.changes.branches.created, r2.changes.branches.updated], [[], [], [], [], []]);

  // One left, one renamed.
  css = [orang(1, 'Ani Baru', `ani${x}@a.id`, n), css[2]];
  const r3 = await syncCrmStaff('uji');
  assert.ok(r3.ok);
  s = await isi();
  assert.deepEqual(s.map((p) => [p.nama, p.active]), [['ANI BARU', true], ['ANI', false], ['BUDI', true]]);

  // An empty answer is a CRM fault, not everyone leaving.
  const dua = css;
  css = [];
  assert.equal((await syncCrmStaff('uji')).ok, false);
  assert.equal((await isi()).filter((p) => p.active).length, 2);

  // A CRM that suddenly lacks most CS (e.g. CRM_API_URL pointing at the dev CRM): held, nobody deactivated.
  css = [...dua, ...Array.from({ length: 25 }, (_, i) => orang(10 + i, `Cs ${i}`, `cs${i}${x}@a.id`, n))];
  assert.ok((await syncCrmStaff('uji')).ok);
  assert.equal((await isi()).filter((p) => p.active).length, 27);
  css = [dua[1]];
  const r4 = await syncCrmStaff('uji');
  assert.equal(r4.ok, false);
  assert.deepEqual(!r4.ok && r4.held, { deactivate: 26, active: 27 });
  assert.equal((await isi()).filter((p) => p.active).length, 27, 'tidak ada yang dinonaktifkan');
  const { crmStaffStatus } = await import('./crmsource.ts');
  assert.deepEqual((await crmStaffStatus(cabang.id)).lastSync.held, { deactivate: 26, active: 27 });
  assert.ok(await one(`SELECT 1 FROM audit_log WHERE action = 'crm.sync_ditahan' AND (data->>'deactivate')::int = 26 AND at > now() - interval '1 minute'`));

  // Admin pusat forces it.
  const r5 = await syncCrmStaff('uji', { force: true });
  assert.ok(r5.ok, JSON.stringify(r5));
  assert.equal(r5.changes.deactivated.length, 26);
  assert.deepEqual((await isi()).filter((p) => p.active).map((p) => p.nama), ['BUDI']);
  assert.equal((await crmStaffStatus(cabang.id)).lastSync.held, null);
});

test('batas penonaktifan: 10 CS atau 10%', async () => {
  const { batasNonaktif } = await import('./crmsource.ts');
  assert.deepEqual([batasNonaktif(4), batasNonaktif(100), batasNonaktif(1356)], [10, 10, 136]);
});
