// Customer visits from the old CRM IONBIT (its transactions, per customer + outlet + day) and the API CRM
// /ionbit-visits that serves them to CRM NEW, against a stand-in IONBIT server. Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

test('API CRM /ionbit-visits: tarikan bertahap, perubahan, dan hapus', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  // stand-in IONBIT: transactions per date, paged
  let data: any[] = [];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url!, 'http://x');
    res.setHeader('content-type', 'application/json');
    if (req.headers['x-api-key'] !== 'kunci' || u.pathname !== '/api/v1/transactions') return res.end(JSON.stringify({ success: false, message: 'no' }));
    const dari = u.searchParams.get('start_date');
    const sampai = u.searchParams.get('end_date')!;
    const per = Number(u.searchParams.get('per_page'));
    const page = Number(u.searchParams.get('page'));
    const semua = data.filter((x) => (!dari || x.date >= dari) && x.date <= sampai).sort((a, b) => a.id - b.id);
    const last = Math.max(1, Math.ceil(semua.length / per));
    res.end(JSON.stringify({ success: true, data: semua.slice((page - 1) * per, page * per), meta: { current_page: page, last_page: last, total: semua.length } }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  process.env.CRM_API_URL = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  process.env.CRM_API_KEY = 'kunci';
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.PUBLIC_WEB_URL = 'https://uji.local';
  process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { crmRoutes, newApiKey } = await import('./crm.ts');
  const { segarkan } = await import('./ionbitkunjungan.ts');
  const Fastify = (await import('fastify')).default;
  await applySchema();
  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await app.register(crmRoutes, { prefix: '/api/crm/v1' });

  const x = randomUUID().slice(0, 8);
  const outlet = Math.floor(Math.random() * 1e8) + 1000;
  const cust = Math.floor(Math.random() * 1e8) + 1000;
  const b1 = (await one(`INSERT INTO branches (kode, nama, harga_murni, crm_outlet_id) VALUES ($1,'CABANG IONBIT',2000000,$2) RETURNING id`, [`IV-${x}`, outlet])).id;
  const nik = Array.from({ length: 16 }, () => 1 + Math.floor(Math.random() * 9)).join('');
  await q(`INSERT INTO customers (nik, nama, hp, ionbit_id) VALUES ($1,'NASABAH LAMA','081211112222',$2)`, [nik, cust]);
  const kunci = async (branch: string | null) => {
    const k = newApiKey();
    await q(`INSERT INTO api_keys (name, prefix, key_hash, branch_id, created_by) VALUES ('uji',$1,$2,$3,'uji')`, [k.prefix, k.hash, branch]);
    return k.key;
  };
  const semuaKey = await kunci(null);
  const get = async (url: string) => {
    const r = await app.inject({ url: `/api/crm/v1${url}`, headers: { authorization: `Bearer ${semuaKey}` } });
    return { status: r.statusCode, body: r.json() };
  };

  const trx = (id: number, c: number | null, o: number, date: string, total: number) => ({
    id,
    transaction_code: `TRX-${id}`,
    date,
    created_at: `${date}T09:00:00+07:00`,
    total_transaction: total,
    grand_total_transaction: total,
    qty: 1,
    outlet: { id: o, name: 'REI - Uji' },
    customer: c ? { id: c, name: 'Nasabah Lama', phone: c === cust ? '0812-1111-2222' : `0813${c}` } : null,
    product: { id: 7, name: 'Emas 5gr', sku: 'E5' },
    transaction_type: { id: 1, name: 'Jual' },
    customer_service: { id: 345, name: 'SITI' },
  });
  // 150 transactions on one day for paging, two of them the same customer at the branch
  const D = '2025-03-04';
  data = [trx(1, cust, outlet, D, 1_000_000), trx(2, cust, outlet, D, 500_000), ...Array.from({ length: 148 }, (_, i) => trx(100 + i, cust + 1 + i, outlet + 1, D, 10_000))];
  const r1 = await segarkan(D, D);
  assert.deepEqual([r1.kunjungan, r1.berubah, r1.dihapus], [149, 149, 0]);

  const v = await get(`/ionbit-visits?ionbit_customer_id=${cust}`);
  assert.equal(v.status, 200, JSON.stringify(v.body));
  assert.equal(v.body.data.length, 1);
  const k = v.body.data[0];
  assert.equal(k.id, `${cust}:${outlet}:${D}`);
  assert.equal(k.date, D);
  assert.equal(k.source, 'ionbit');
  assert.equal(k.date_suspect, false);
  assert.equal(k.transaction_count, 2);
  assert.equal(k.total, 1_500_000);
  assert.deepEqual(k.customer, { ionbit_customer_id: cust, name: 'Nasabah Lama', phone: '0812-1111-2222', phone_e164: '+6281211112222', nik });
  assert.deepEqual(k.branch, { id: b1, crm_outlet_id: outlet, code: `IV-${x}`, name: 'CABANG IONBIT' });
  assert.deepEqual(k.staff, [{ crm_cs_id: 345, name: 'SITI' }]);
  assert.deepEqual(k.transactions.map((t: any) => t.id), [1, 2]);
  // filters: branch code, phone in another form, date range
  assert.equal((await get(`/ionbit-visits?branch=IV-${x}`)).body.data.length, 1);
  assert.equal((await get(`/ionbit-visits?phone=%2B6281211112222`)).body.data.length, 1);
  assert.equal((await get(`/ionbit-visits?ionbit_customer_id=${cust}&date_from=2025-03-05`)).body.data.length, 0);
  assert.equal((await get(`/ionbit-visits?date_from=03-04-2025`)).status, 400);

  // incremental: page through everything with the cursor, then nothing new since
  let lihat = 0;
  let url = `/ionbit-visits?date_from=${D}&date_to=${D}&limit=50`;
  let since = '';
  for (;;) {
    const p = await get(url);
    lihat += p.body.data.length;
    if (!p.body.has_more) {
      since = p.body.next_updated_since;
      break;
    }
    url = `/ionbit-visits?date_from=${D}&date_to=${D}&limit=50&cursor=${p.body.next_cursor}`;
  }
  assert.equal(lihat, 149);
  // nextSince is 60 s before the request: look from just after the last change instead
  const awal = (await one(`SELECT max(updated_at) AS t FROM ionbit_kunjungan WHERE tanggal = $1`, [D])).t as Date;
  assert.ok(since);
  // re-pull unchanged: nothing moves
  const r2 = await segarkan(D, D);
  assert.deepEqual([r2.berubah, r2.dihapus], [0, 0]);
  const sejak = new Date(awal.getTime() + 1).toISOString();
  assert.equal((await get(`/ionbit-visits?updated_since=${encodeURIComponent(sejak)}`)).body.data.length, 0);

  // IONBIT changes: one transaction of the customer removed, another customer's visit gone entirely
  data = data.filter((t) => t.id !== 2 && t.id !== 100);
  const r3 = await segarkan(D, D);
  assert.deepEqual([r3.berubah, r3.dihapus], [1, 1]);
  const ubah = (await get(`/ionbit-visits?updated_since=${encodeURIComponent(sejak)}`)).body.data;
  assert.equal(ubah.length, 2);
  assert.equal(ubah.find((u: any) => u.id === k.id).transaction_count, 1);
  assert.equal(ubah.find((u: any) => u.id === `${cust + 1}:${outlet + 1}:${D}`).deleted, true);

  // IONBIT answering empty for a day we hold: an outage, not a mass delete
  data = [];
  await assert.rejects(segarkan(D, D), /tidak ditandai hapus/);
  assert.equal((await one(`SELECT count(*)::int AS n FROM ionbit_kunjungan WHERE tanggal = $1 AND NOT dihapus`, [D])).n, 148);

  // a mistyped date (1957) is kept, flagged
  data = [trx(9, cust, outlet, '1957-06-12', 1)];
  await segarkan(null, '2024-06-30');
  const lama = (await get(`/ionbit-visits?ionbit_customer_id=${cust}&date_to=1999-12-31`)).body.data;
  assert.equal(lama[0].date, '1957-06-12');
  assert.equal(lama[0].date_suspect, true);
});

// after the API test: crmsource.ts reads CRM_API_URL when first loaded
test('kunjungan IONBIT: dikelompokkan per nasabah, cabang, tanggal (tanpa database)', async () => {
  process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';
  const { kelompokkan } = await import('./ionbitkunjungan.ts');
  const t = (id: number, cust: number | null, outlet: number, date: string, total: number, cs = 5) => ({
    id,
    transaction_code: `TRX-${id}`,
    date,
    created_at: `${date}T10:0${id % 10}:00+07:00`,
    total_transaction: total,
    grand_total_transaction: total,
    qty: 1,
    outlet: { id: outlet, name: `Outlet ${outlet}` },
    customer: cust ? { id: cust, name: `Nasabah ${cust}`, phone: '0812' } : null,
    product: { id: 1, name: 'Emas' },
    transaction_type: { id: 1, name: 'Jual' },
    customer_service: { id: cs, name: `CS ${cs}` },
  });
  const ks = kelompokkan([t(3, 10, 1, '2025-03-01', 100, 6), t(1, 10, 1, '2025-03-01', 200), t(2, 10, 2, '2025-03-01', 50), t(4, null, 1, '2025-03-01', 70), t(5, null, 1, '2025-03-01', 80)]);
  const k = ks.find((x) => x.kunci === '10:1:2025-03-01')!;
  assert.equal(k.jumlah_transaksi, 2);
  assert.equal(k.total, 300);
  assert.deepEqual(k.transaksi.map((x) => x.id), [1, 3], 'urut id');
  assert.deepEqual(k.cs.map((c) => c.id).sort(), [5, 6]);
  assert.ok(ks.find((x) => x.kunci === '10:2:2025-03-01'), 'cabang lain = kunjungan lain');
  assert.ok(ks.find((x) => x.kunci === 'trx:4') && ks.find((x) => x.kunci === 'trx:5'), 'tanpa nasabah: satu transaksi satu kunjungan');
  // same content, same hash: re-pulling an unchanged day does not move updated_at
  assert.equal(kelompokkan([t(1, 10, 1, '2025-03-01', 200), t(3, 10, 1, '2025-03-01', 100, 6)])[0].hash, k.hash);
});
