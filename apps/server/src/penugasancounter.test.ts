// Penugasan counter: the Head Store puts an active CS of its branch at one counter of that branch, and a CS can pick its
// own counter (console or tablet pairing), replacing the Head Store's assignment. One CS per counter, one counter per CS. Moving a CS releases
// the tablets in the way, refused while a counter is serving. Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const PIN = '123456';
process.env.DATABASE_URL = TEST_DATABASE_URL ?? '';
process.env.APP_SECRET = 'test-secret';
process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
for (const k of ['WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'IDV_API_KEY', 'BANK_API_CO_ID_KEY', 'EZMETERAI_API_KEY', 'ANTRIAN_WEBHOOK_URL', 'S3_BUCKET', 'S3_ENDPOINT']) process.env[k] = '';

test.after(async () => {
  if (TEST_DATABASE_URL) await (await import('./db.ts')).pool.end();
});

test('Head Store menugaskan CS ke counter cabangnya', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { routes } = await import('./routes.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  await applySchema();
  const app = Fastify({ logger: false });
  t.after(() => app.close());
  await app.register(websocket);
  await app.register(routes);
  await app.ready();

  const x = randomUUID().slice(0, 8);
  const cabang = async (n: string) => (await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1,$2,2000000) RETURNING id`, [`PG${n}${x}`, `Cabang ${n} ${x}`])).id as string;
  const A = await cabang('A');
  const B = await cabang('B');
  const counter = async (branch: string, nama: string) =>
    (await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1,$2,$3,$4) RETURNING id`, [branch, nama, randomUUID(), randomUUID()])).id as string;
  const c1 = await counter(A, 'Counter 1');
  const c2 = await counter(A, 'Counter 2');
  const c3 = await counter(A, 'Counter 3');
  const cB = await counter(B, 'Counter 1');
  const akun = async (branch: string, u: string, role: string) => {
    const id = (await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [branch, u.toUpperCase(), u, hashPin(PIN), role])).id as string;
    const token = (await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } })).json().token as string;
    return { id, token };
  };
  const hs = await akun(A, `pgh-${x}`, 'headstore');
  const hsB = await akun(B, `pgi-${x}`, 'headstore');
  const ani = await akun(A, `pga-${x}`, 'cs');
  const budi = await akun(A, `pgb-${x}`, 'cs');
  const csB = await akun(B, `pgc-${x}`, 'cs');
  const get = (tok: string, url: string) => app.inject({ url, headers: { authorization: `Bearer ${tok}` } });
  const post = (tok: string, url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object, headers: { authorization: `Bearer ${tok}` } });
  const tugaskan = (tok: string, staffId: string, counterId: string | null) =>
    app.inject({ method: 'PUT', url: '/api/headstore/penugasan', payload: { staffId, counterId }, headers: { authorization: `Bearer ${tok}` } });
  const put = (tok: string, url: string, payload: unknown) => app.inject({ method: 'PUT', url, payload: payload as object, headers: { authorization: `Bearer ${tok}` } });
  const tugasDi = async (staffId: string) => ((await one('SELECT counter_id FROM counter_tugas WHERE staff_id = $1', [staffId])) as any)?.counter_id ?? null;
  const tabletDi = async (staffId: string) => ((await one('SELECT counter_id FROM tablets WHERE staff_id = $1', [staffId])) as any)?.counter_id ?? null;

  // only the Head Store (or admin), only its own branch's CS and counters
  assert.equal((await get(ani.token, '/api/headstore/penugasan')).statusCode, 403);
  assert.equal((await tugaskan(ani.token, ani.id, c1)).statusCode, 403);
  assert.equal((await tugaskan(hs.token, csB.id, c1)).statusCode, 404, 'CS cabang lain');
  assert.equal((await tugaskan(hs.token, ani.id, cB)).statusCode, 404, 'counter cabang lain');
  assert.equal((await tugaskan(hs.token, hsB.id, c1)).statusCode, 404, 'bukan CS');
  const daftar = (await get(hs.token, '/api/headstore/penugasan')).json();
  assert.deepEqual(daftar.counters.map((c: any) => c.nama), ['Counter 1', 'Counter 2', 'Counter 3']);
  assert.deepEqual(daftar.cs.map((c: any) => c.id).sort(), [ani.id, budi.id].sort());

  // Budi's tablet sits at Counter 1, Ani's at Counter 2. Assigning Ani to Counter 1 releases both.
  assert.equal((await post(budi.token, '/api/tablet/pair', { counterId: c1 })).statusCode, 200);
  assert.equal((await post(ani.token, '/api/tablet/pair', { counterId: c2 })).statusCode, 200);
  const r = await tugaskan(hs.token, ani.id, c1);
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().tabletDilepas, 2);
  assert.equal(await tugasDi(ani.id), c1);
  assert.equal(await tabletDi(ani.id), null);
  assert.equal(await tabletDi(budi.id), null);
  const audit = await one(`SELECT actor, data FROM audit_log WHERE action = 'hs.tugas_counter' AND data->>'staffId' = $1 ORDER BY id DESC LIMIT 1`, [ani.id]);
  assert.equal(audit.data.counter, 'Counter 1');
  assert.match(audit.actor, /\(Head Store\)$/);

  // a CS picks its own counter, replacing the Head Store's assignment: by pairing a tablet there …
  assert.equal((await post(ani.token, '/api/staff/pair-code', { counterId: c2 })).statusCode, 200);
  assert.equal((await post(ani.token, '/api/tablet/pair', { counterId: c2 })).statusCode, 200);
  assert.equal(await tugasDi(ani.id), c2, 'penugasan Head Store ditimpa CS');
  const ambil = await one(`SELECT actor, data FROM audit_log WHERE action = 'cs.tugas_counter' AND data->>'staffId' = $1 ORDER BY id DESC LIMIT 1`, [ani.id]);
  assert.match(ambil.actor, /\(CS\)$/);
  assert.match(ambil.data.tugasSebelumnyaOleh, /\(Head Store\)$/);
  // … or in the console's counter picker (her tablet at Counter 2 goes back to its sign-in screen)
  const pilih = await put(ani.token, '/api/staff/counter', { counterId: c1 });
  assert.equal(pilih.statusCode, 200, pilih.body);
  assert.equal(pilih.json().tabletDilepas, 1);
  assert.equal(await tugasDi(ani.id), c1);
  assert.equal(await tabletDi(ani.id), null);
  assert.equal((await put(hs.token, '/api/staff/counter', { counterId: c2 })).statusCode, 403, 'hanya akun CS');
  assert.equal((await put(ani.token, '/api/staff/counter', { counterId: cB })).statusCode, 404, 'counter cabang lain');
  // another CS takes Ani's counter by pairing there; a Head Store account cannot
  assert.equal((await post(hs.token, '/api/tablet/pair', { counterId: c1 })).statusCode, 400);
  assert.equal((await post(budi.token, '/api/tablet/pair', { counterId: c1 })).statusCode, 200);
  assert.equal(await tugasDi(budi.id), c1);
  assert.equal(await tugasDi(ani.id), null);
  // released by the CS itself
  assert.equal((await put(budi.token, '/api/staff/counter', { counterId: null })).statusCode, 200);
  assert.equal(await tugasDi(budi.id), null);
  assert.equal(await tabletDi(budi.id), c1, 'tablet tetap');

  // back to the Head Store's assignment: Ani at Counter 1 (Budi's tablet there is released)
  assert.equal((await tugaskan(hs.token, ani.id, c1)).statusCode, 200);
  assert.equal(await tabletDi(budi.id), null);
  assert.equal((await post(ani.token, '/api/tablet/pair', { counterId: c1 })).statusCode, 200);
  assert.equal((await post(budi.token, '/api/tablet/pair', { counterId: c3 })).statusCode, 200, 'CS tanpa penugasan bebas memilih counter lain');
  const pilihan = (await get(ani.token, `/api/tablet/counters?branchId=${A}`)).json();
  assert.deepEqual(pilihan.counters.find((c: any) => c.id === c1).tugas, { cs: `PGA-${x}`.toUpperCase(), untukSaya: true });
  const st = (await get(ani.token, '/api/staff/tablet')).json();
  assert.equal(st.tugas.counterId, c1);

  // one CS per counter: Budi to Counter 1 takes it from Ani (and releases Ani's tablet), Budi's own tablet at Counter 3 too
  assert.equal((await tugaskan(hs.token, budi.id, c1)).statusCode, 200);
  assert.equal(await tugasDi(budi.id), c1);
  assert.equal(await tugasDi(ani.id), null);
  assert.equal(await tabletDi(ani.id), null);
  assert.equal(await tabletDi(budi.id), null);

  // refused while a counter in the way is serving
  assert.equal((await post(budi.token, '/api/tablet/pair', { counterId: c1 })).statusCode, 200);
  await q('UPDATE counters SET active_tx_id = $2 WHERE id = $1', [c1, randomUUID()]);
  assert.equal((await tugaskan(hs.token, ani.id, c1)).statusCode, 409);
  assert.equal((await tugaskan(hs.token, budi.id, c2)).statusCode, 409);
  assert.equal((await put(ani.token, '/api/staff/counter', { counterId: c1 })).statusCode, 409, 'CS juga tidak bisa mengambil counter yang sedang melayani');
  assert.equal(await tugasDi(budi.id), c1, 'tidak berubah');
  await q('UPDATE counters SET active_tx_id = NULL WHERE id = $1', [c1]);

  // release: the assignment goes, the tablet stays
  assert.equal((await tugaskan(hs.token, budi.id, null)).statusCode, 200);
  assert.equal(await tugasDi(budi.id), null);
  assert.equal(await tabletDi(budi.id), c1);
  assert.equal((await one(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'hs.tugas_lepas' AND data->>'staffId' = $1`, [budi.id])).n, 1);
});
