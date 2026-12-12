// API CRM /google-reviews: per customer, whether they already reviewed us on Google Maps (marked by CS with a proof
// photo, or known from CRM IONBIT), where and when. Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

test('API CRM: status ulasan Google Maps per pelanggan', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.PUBLIC_WEB_URL = 'https://uji.local';
  process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { crmRoutes, newApiKey } = await import('./crm.ts');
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
  const [b1, b2] = [await cabang(`GA-${x}`, outlet), await cabang(`GB-${x}`, null)];
  const counter = async (b: string) => (await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1,'C',$2,$3) RETURNING id`, [b, randomUUID(), randomUUID()])).id;
  const [c1, c2] = [await counter(b1), await counter(b2)];
  const s = (await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,'CS',$2,'x','cs') RETURNING id`, [b1, `ga-${x}`])).id;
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

  const nik = () => Array.from({ length: 16 }, () => 1 + Math.floor(Math.random() * 9)).join('');
  const [diCs, dariIonbit, diminta, belum, demo] = [nik(), nik(), nik(), nik(), nik()];
  await q(`INSERT INTO customers (nik, nama, hp, google_review_sudah) VALUES ($1,'SUDAH CS','081211110001',true)`, [diCs]);
  await q(`INSERT INTO customers (nik, nama, hp, ionbit_id, google_review_sudah) VALUES ($1,'SUDAH IONBIT','081211110002',777,true)`, [dariIonbit]);
  await q(`INSERT INTO customers (nik, nama, hp) VALUES ($1,'DIMINTA','081211110003')`, [diminta]);
  await q(`INSERT INTO customers (nik, nama, hp) VALUES ($1,'BELUM','081211110004')`, [belum]);
  await q(`INSERT INTO customers (nik, nama, hp, google_review_sudah) VALUES ($1,'DEMO','081211110005',true)`, [demo]);
  let n = 0;
  const tx = (k: string, b: string, c: string, ulasan: string, extra: { at?: boolean; bukti?: string; demo?: boolean } = {}) =>
    q(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, status, demo, google_review,
                                 google_review_requested_at, google_reviewed_at, google_review_bukti_path, created_at)
       VALUES ($1,$2,$3,$4,$5,2000000,'jual','lunas',$6,$7, CASE WHEN $7 <> 'belum' THEN now() END, CASE WHEN $8 THEN now() END, $9,
               now() + make_interval(secs => $10))`,
      [`GR/${x}/${++n}`, b, c, s, JSON.stringify({ nama: 'P', nik: k }), !!extra.demo, ulasan, !!extra.at, extra.bukti ?? null, n],
    );
  await tx(diCs, b2, c2, 'belum');
  await tx(diCs, b1, c1, 'sudah', { at: true, bukti: 'ulasan/2026-12-13/bukti.jpg' });
  await tx(dariIonbit, b2, c2, 'sudah'); // started as "sudah" from IONBIT: no proof, no time
  await tx(diminta, b1, c1, 'diminta');
  await tx(belum, b2, c2, 'belum');
  await tx(demo, b1, c1, 'sudah', { at: true, demo: true });

  const semuaRows = async (qs = '', key = semua) => {
    const out: any[] = [];
    let cursor = '';
    for (;;) {
      const r = await get(`/google-reviews?limit=2${qs}${cursor ? `&cursor=${cursor}` : ''}`, key);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      out.push(...r.body.data);
      if (!r.body.has_more) return out;
      cursor = r.body.next_cursor;
    }
  };
  const mine = (rows: any[]) => new Map(rows.filter((r) => [diCs, dariIonbit, diminta, belum, demo].includes(r.nik)).map((r) => [r.nik, r]));

  const all = mine(await semuaRows());
  assert.equal(all.has(demo), false, 'hanya transaksi demo: bukan pelanggan');
  const a = all.get(diCs);
  assert.equal(a.google_reviewed, true);
  assert.equal(a.status, 'sudah');
  assert.equal(a.known_from, 'monitoring_cs');
  assert.ok(a.reviewed_at);
  assert.deepEqual(a.reviewed_visit.branch, { crm_outlet_id: outlet, code: `GA-${x}`, name: `GA-${x}` });
  assert.equal(a.proof_url, 'https://uji.local/files/ulasan/2026-12-13/bukti.jpg');
  assert.equal(a.phone_e164, '+6281211110001');
  assert.equal(a.visit_count, 2);
  const i = all.get(dariIonbit);
  assert.equal(i.google_reviewed, true);
  assert.equal(i.known_from, 'history');
  assert.equal(i.ionbit_customer_id, 777);
  assert.equal(i.proof_url, null);
  assert.equal(all.get(diminta).status, 'diminta');
  assert.equal(all.get(diminta).google_reviewed, false);
  assert.ok(all.get(diminta).last_requested_at);
  assert.equal(all.get(belum).status, 'belum');
  assert.equal(all.get(belum).known_from, null);

  // filters
  assert.deepEqual([...mine(await semuaRows('&reviewed=true')).keys()].sort(), [diCs, dariIonbit].sort());
  assert.deepEqual([...mine(await semuaRows('&reviewed=false')).keys()].sort(), [diminta, belum].sort());
  assert.deepEqual([...mine(await semuaRows(`&phone=%2B6281211110004`)).keys()], [belum]);
  assert.deepEqual([...mine(await semuaRows(`&nik=${diminta}`)).keys()], [diminta]);
  assert.equal((await get('/google-reviews?reviewed=ya')).status, 400);
  // a key limited to one branch only sees its own visits: the review was marked at the other branch
  const b2Rows = mine(await semuaRows('', hanyaB2));
  assert.deepEqual([...b2Rows.keys()].sort(), [diCs, dariIonbit, belum].sort());
  assert.equal(b2Rows.get(diCs).reviewed_visit, null);
  assert.equal(b2Rows.get(diCs).google_reviewed, true, 'sudah mengulas tetap tercatat per pelanggan');

  // incremental: CS marks "sudah" later → the customer comes back after next_updated_since
  const r0 = await get(`/google-reviews?limit=200&nik=${belum}`);
  const since = r0.body.next_updated_since;
  await new Promise((r) => setTimeout(r, 5));
  await q(`UPDATE transactions SET google_review = 'sudah', google_reviewed_at = now() - interval '2 minutes' WHERE customer->>'nik' = $1`, [belum]);
  await q(`UPDATE customers SET google_review_sudah = true, updated_at = now() WHERE nik = $1`, [belum]);
  const r1 = await get(`/google-reviews?updated_since=${encodeURIComponent(since)}&nik=${belum}`);
  // the proof photo is in the visit too
  const v = (await get(`/visits?customer_nik=${diCs}&limit=100`)).body.data.find((x: any) => x.google_review.status === 'sudah');
  assert.equal(v.google_review.proof_url, 'https://uji.local/files/ulasan/2026-12-13/bukti.jpg');
  assert.equal(r1.body.data[0]?.google_reviewed, true);
});
