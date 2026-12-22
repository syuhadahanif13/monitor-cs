// API CRM: CRM ids, buying and selling kept apart, demo visits left out. Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

test('API CRM: ID CRM, nilai jual/beli terpisah, tanpa demo', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { crmRoutes, newApiKey } = await import('./crm.ts');
  const Fastify = (await import('fastify')).default;
  await applySchema();
  const x = randomUUID().slice(0, 8);
  const acak = () => Math.floor(Math.random() * 1e9) + 1;
  const [outlet, csId] = [acak(), acak()];
  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await app.register(crmRoutes, { prefix: '/api/crm/v1' });

  const b = await one(`INSERT INTO branches (kode, nama, harga_murni, crm_outlet_id, kota, telepon) VALUES ($1,'Cabang CRM',2000000,$2,'BANDUNG','022123') RETURNING id`, [`CR-${x}`, outlet]);
  const lain = await one(`INSERT INTO branches (kode, nama) VALUES ($1,'Belum tertaut') RETURNING id`, [`CL-${x}`]);
  const c = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1,'Counter 1',$2,$3) RETURNING id`, [b.id, randomUUID(), randomUUID()]);
  const s = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role, crm_cs_id) VALUES ($1,'CS CRM',$2,'x','cs',$3) RETURNING id`, [b.id, `cs-${x}`, csId]);
  const buatKunci = async (branch: string | null) => {
    const k = newApiKey();
    await q(`INSERT INTO api_keys (name, prefix, key_hash, branch_id, created_by) VALUES ('uji',$1,$2,$3,'uji')`, [k.prefix, k.hash, branch]);
    return k.key;
  };
  const [kunci, kunciCabang, kunciLain] = [await buatKunci(null), await buatKunci(b.id), await buatKunci(lain.id)];
  const get = async (url: string, key = kunci) => {
    const r = await app.inject({ url: `/api/crm/v1${url}`, headers: { authorization: `Bearer ${key}` } });
    return { status: r.statusCode, body: r.json() };
  };
  const nikBaru = () => Array.from({ length: 16 }, () => 1 + Math.floor(Math.random() * 9)).join('');
  const [nyata, hanyaDemo, tanpaTx] = [nikBaru(), nikBaru(), nikBaru()];
  for (const nik of [nyata, hanyaDemo, tanpaTx]) await q(`INSERT INTO customers (nik, nama) VALUES ($1,'PELANGGAN')`, [nik]);
  let n = 0;
  const tx = async (nik: string, jenis: string, status: string, total: number | null, demo = false) =>
    (
      await one(
        `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, status, total, demo, created_at)
         VALUES ($1,$2,$3,$4,$5,2000000,$6,$7,$8,$9, now() + make_interval(secs => $10)) RETURNING id`,
        [`CRM/${x}/${++n}`, b.id, c.id, s.id, JSON.stringify({ nama: 'PELANGGAN', nik, hp: '' }), jenis, status, total, demo, n],
      )
    ).id as string;
  const jual = await tx(nyata, 'jual', 'lunas', 10_000_000);
  await tx(nyata, 'jual', 'menunggu_validasi', 3_000_000);
  await tx(nyata, 'tukar', 'lunas', 500_000);
  const beli = await tx(nyata, 'beli', 'dibayar', 4_000_000);
  await q(`INSERT INTO beli_items (tx_id, no, jenis, nama, berat, harga, serial) VALUES ($1,1,'LM Uji','LM Uji 2 g',2,4000000,$2)`, [beli, x]);
  await tx(nyata, 'beli', 'menunggu_pembayaran', 1_000_000);
  await tx(nyata, 'jual', 'lunas', 99_000_000, true);
  await tx(hanyaDemo, 'jual', 'lunas', 99_000_000, true);

  const cabang = { id: b.id, crm_outlet_id: outlet, code: `CR-${x}`, name: 'Cabang CRM' };
  const daftar = (await get('/branches')).body.data;
  const satu = daftar.find((r: any) => r.id === b.id);
  assert.deepEqual([satu.crm_outlet_id, satu.city, satu.phone], [outlet, 'BANDUNG', '022123']);
  assert.equal(daftar.find((r: any) => r.id === lain.id).crm_outlet_id, null);
  assert.deepEqual((await get('/me', kunciCabang)).body.scope.branch, cabang);
  assert.equal((await get('/me')).body.api_version, '1.12.0');

  const p = (await get(`/customers/${nyata}?include=visits`)).body.data;
  assert.deepEqual(p.last_branch, cabang);
  assert.deepEqual(p.last_staff, { id: s.id, crm_cs_id: csId, nip: null, name: 'CS CRM' });
  const st = p.stats;
  assert.deepEqual([st.visit_count, st.sold_count, st.sold_value, st.paid_value], [5, 3, 13_500_000, 10_500_000]);
  assert.deepEqual([st.bought_count, st.bought_bar_count, st.bought_value, st.bought_paid_value], [2, 1, 5_000_000, 4_000_000]);
  assert.ok(st.last_sold_at < st.last_bought_at);
  assert.equal(p.visits.length, 5);
  assert.deepEqual((await get(`/customers?nik=${nyata}`, kunciCabang)).body.data[0].stats, st);

  // Demo-only: not a customer. Verified but never served: still one (but of no branch).
  const ada = async (nik: string, key = kunci) => [(await get(`/customers/${nik}`, key)).status, (await get(`/customers?nik=${nik}`, key)).body.data.length];
  assert.deepEqual(await ada(hanyaDemo), [404, 0]);
  assert.deepEqual(await ada(hanyaDemo, kunciCabang), [404, 0]);
  assert.deepEqual(await ada(tanpaTx), [200, 1]);
  assert.deepEqual(await ada(tanpaTx, kunciCabang), [404, 0]);
  assert.deepEqual(await ada(nyata, kunciLain), [404, 0]);

  // Where a water scale reading came from.
  const air = (sumber?: string) => ({ id: randomUUID(), kadar: 75, densitas: 15.6, beratUdara: 5, beratAir: 4.7, kadarDari: 'alat', sumber, alat: null, at: new Date().toISOString() });
  await q(`INSERT INTO items (tx_id, no, jenis, nama, report_code, awal_berat, awal_berat_src, awal_air) VALUES ($1,1,'Perhiasan','Cincin',$2,5,'rs232',$3)`, [
    jual, `R-${x}`, JSON.stringify([air('rs232'), air('kamera'), air('manual'), air()]),
  ]);
  const v = (await get(`/visits/${jual}`)).body.data;
  assert.deepEqual([v.branch, v.staff.crm_cs_id], [cabang, csId]);
  assert.equal(v.items[0].initial.weight_source, 'rs232');
  assert.deepEqual(v.items[0].initial.water_scale.map((a: any) => a.source), ['rs232', 'kamera', 'manual', 'manual']);
  const semua = (await get(`/visits?customer_nik=${nyata}`)).body.data;
  assert.equal(semua.length, 6);
  assert.deepEqual(semua.map((r: any) => r.branch.crm_outlet_id), Array(6).fill(outlet));
});
