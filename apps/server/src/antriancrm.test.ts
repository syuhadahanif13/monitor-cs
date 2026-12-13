// API CRM /queue-calls: tickets the queue machine called to a counter, and the visit that served each, pulled
// incrementally. Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

test('API CRM: panggilan antrian per counter dan kunjungan yang melayaninya', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.PUBLIC_WEB_URL = 'https://uji.local';
  process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
  for (const k of ['ANTRIAN_API_KEY', 'ANTRIAN_WEBHOOK_URL']) process.env[k] = '';
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { crmRoutes, newApiKey } = await import('./crm.ts');
  const { panggil, layaniPanggilan, batalPanggil, mulaiPanggilan } = await import('./antrian.ts');
  const Fastify = (await import('fastify')).default;
  await applySchema();
  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await app.register(crmRoutes, { prefix: '/api/crm/v1' });

  const x = randomUUID().slice(0, 8);
  const outlet = Math.floor(Math.random() * 1e9) + 1;
  const cabang = async (kode: string, o: number | null) =>
    (await one(`INSERT INTO branches (kode, nama, harga_murni, crm_outlet_id) VALUES ($1,$1,2000000,$2) RETURNING id`, [kode, o])).id as string;
  const [b1, b2] = [await cabang(`QA-${x}`, outlet), await cabang(`QB-${x}`, null)];
  const counter = async (b: string, nama: string) =>
    (await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1,$2,$3,$4) RETURNING id`, [b, nama, randomUUID(), randomUUID()])).id as string;
  const [c1, c1b, c2] = [await counter(b1, 'Counter 1'), await counter(b1, 'Counter 2'), await counter(b2, 'Counter 1')];
  const cs = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role, crm_cs_id, nip) VALUES ($1,'CS ANTRIAN',$2,'x','cs',4321,'NIP9') RETURNING id`, [b1, `qa-${x}`]);
  const demoCs = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role, demo) VALUES ($1,'DEMO',$2,'x','cs',true) RETURNING id`, [b1, `qd-${x}`]);
  const kunci = async (branch: string | null) => {
    const k = newApiKey();
    await q(`INSERT INTO api_keys (name, prefix, key_hash, branch_id, created_by) VALUES ('uji',$1,$2,$3,'uji')`, [k.prefix, k.hash, branch]);
    return k.key;
  };
  const [semua, hanyaB2] = [await kunci(null), await kunci(b2)];
  const get = async (url: string, key = semua) => {
    const r = await app.inject({ url: `/api/crm/v1${url}`, headers: { authorization: `Bearer ${key}` } });
    return { status: r.statusCode, body: r.json() };
  };
  const tx = async (counterId: string, branchId: string, staffId: string, demo = false) =>
    (await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, status, demo)
       VALUES ($1,$2,$3,$4,'{}',2000000,'jual','proses',$5) RETURNING id, no`,
      [`QC/${x}/${randomUUID().slice(0, 6)}`, branchId, counterId, staffId, demo],
    )) as { id: string; no: string };

  // A012 at counter 1: recalled, started at the queue machine, served by a visit
  const a = await panggil(c1, 'A012', { source: 'api', service: 'Jual Emas', jenis: 'jual' });
  await panggil(c1, 'A012', { source: 'api' });
  await mulaiPanggilan(a!.id);
  const v = await tx(c1, b1, cs.id);
  await layaniPanggilan(c1, v.id);
  // B003 at counter 2: superseded by B004, which is cancelled
  const b = await panggil(c1b, 'B003', { source: 'api', service: 'Beli Emas' });
  const b4 = await panggil(c1b, 'B004', { source: 'manual' });
  await batalPanggil(b4!.id);
  // C001 at the other branch: still waiting
  const c = await panggil(c2, 'C001', { source: 'api', jenis: 'cek' });
  // D001 served by a demo account: not in the CRM
  const d = await panggil(c1, 'D001', { source: 'api' });
  await layaniPanggilan(c1, (await tx(c1, b1, demoCs.id, true)).id);

  const semuaRows = async (qs = '', key = semua) => {
    const out: any[] = [];
    let cursor = '';
    for (;;) {
      const r = await get(`/queue-calls?limit=2${qs}${cursor ? `&cursor=${cursor}` : ''}`, key);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      out.push(...r.body.data);
      if (!r.body.has_more) return out;
      cursor = r.body.next_cursor;
    }
  };
  const mine = (rows: any[]) => new Map(rows.filter((r) => [a!.id, b!.id, b4!.id, c!.id, d!.id].includes(r.id)).map((r) => [r.ticket, r]));

  const all = mine(await semuaRows());
  assert.deepEqual([...all.keys()].sort(), ['A012', 'B003', 'B004', 'C001'], 'kunjungan akun demo tidak ikut');
  const r = all.get('A012');
  assert.equal(r.status, 'served');
  assert.equal(r.source, 'queue_machine');
  assert.equal(r.service, 'Jual Emas');
  assert.equal(r.service_type, 'jual');
  assert.equal(r.recalls, 1);
  assert.ok(r.started_at && r.served_at && r.call_to_service_seconds >= 0);
  assert.equal(r.expires_at, null);
  assert.deepEqual(r.branch, { id: b1, crm_outlet_id: outlet, code: `QA-${x}`, name: `QA-${x}` });
  assert.deepEqual(r.counter, { id: c1, name: 'Counter 1' });
  assert.deepEqual(r.staff, { id: cs.id, crm_cs_id: 4321, nip: 'NIP9', name: 'CS ANTRIAN' });
  assert.equal(r.visit.id, v.id);
  assert.equal(r.visit.number, v.no);
  assert.equal(r.visit.customer, null, 'identitas belum diisi');
  assert.equal(all.get('B003').status, 'superseded');
  assert.equal(all.get('B004').status, 'cancelled');
  assert.equal(all.get('B004').source, 'manual');
  assert.equal(all.get('C001').status, 'called');
  assert.ok(all.get('C001').expires_at);
  assert.equal(all.get('C001').visit, null);

  // filters
  assert.deepEqual([...mine(await semuaRows('&status=called,cancelled')).keys()].sort(), ['B004', 'C001']);
  assert.deepEqual([...mine(await semuaRows(`&branch=QB-${x}`)).keys()], ['C001']);
  assert.deepEqual([...mine(await semuaRows('', hanyaB2)).keys()], ['C001'], 'kunci per cabang hanya melihat cabangnya');
  assert.deepEqual([...mine(await semuaRows('&ticket=a012')).keys()], ['A012']);
  assert.equal((await get('/queue-calls?status=menunggu')).status, 400);
  assert.equal((await get(`/queue-calls?branch=QA-${x}`, hanyaB2)).status, 404);

  // incremental: CS fills the identity later → the call comes back with the customer
  const r0 = await get(`/queue-calls?limit=200&branch=QA-${x}`);
  assert.equal(r0.body.has_more, false);
  const since = r0.body.next_updated_since;
  const nik = Array.from({ length: 16 }, () => 1 + Math.floor(Math.random() * 9)).join('');
  await q(`UPDATE transactions SET customer = $2 WHERE id = $1`, [v.id, JSON.stringify({ nik, nama: 'PELANGGAN ANTRIAN' })]);
  const r1 = mine((await get(`/queue-calls?updated_since=${encodeURIComponent(since)}&limit=200`)).body.data);
  assert.deepEqual(r1.get('A012')?.visit.customer, { nik, name: 'PELANGGAN ANTRIAN' });
  assert.deepEqual([...mine(await semuaRows(`&customer_nik=${nik}`)).keys()], ['A012']);
});
