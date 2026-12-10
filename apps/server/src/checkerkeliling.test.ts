// Roaming checker: a few checker accounts work at any branch. The checker picks the branch it works at and the
// session then belongs to that branch. Only admin pusat creates checker accounts or changes their PIN.
// Needs TEST_DATABASE_URL (see cek.test.ts).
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

test('checker keliling memilih cabang tempat bertugas', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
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
  const cabang = async (n: string) => (await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1,$2,2000000) RETURNING id`, [`CK${n}${x}`, `Cabang ${n} ${x}`])).id as string;
  const A = await cabang('A');
  const B = await cabang('B');
  const akun = async (branch: string, u: string, role: string) => {
    await q(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5)`, [branch, u.toUpperCase(), u, hashPin(PIN), role]);
    return (await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } })).json().token as string;
  };
  const checker = await akun(A, `ckc-${x}`, 'checker');
  const adminA = await akun(A, `cka-${x}`, 'admin');
  const csA = await akun(A, `ckd-${x}`, 'cs');
  const pusat = await akun(B, `ckp-${x}`, 'superadmin');
  const get = (tok: string, url: string) => app.inject({ url, headers: { authorization: `Bearer ${tok}` } });
  const post = (tok: string, url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object, headers: { authorization: `Bearer ${tok}` } });

  // the checker sees every branch and moves to B
  const daftar = (await get(checker, '/api/admin/branches')).json();
  assert.equal(daftar.current, A);
  assert.ok(daftar.branches.some((b: any) => b.id === B));
  const pindah = await post(checker, '/api/admin/branch', { branchId: B });
  assert.equal(pindah.statusCode, 200);
  const diB = pindah.json().token as string;
  const me = (await get(diB, '/api/me')).json();
  assert.equal(me.branch.id, B);
  assert.equal(me.staff.role, 'checker', 'tetap checker, bukan admin');
  // mutasi from B: B is "this branch", so it is not offered as destination
  const tujuan = (await get(diB, '/api/mutasi/cabang')).json() as any[];
  assert.ok(!tujuan.some((b) => b.id === B) && tujuan.some((b) => b.id === A));
  assert.equal((await get(diB, '/api/checker/dashboard')).statusCode, 200);
  assert.equal((await one(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'checker.branch' AND data->>'branchId' = $1`, [B])).n, 1);
  assert.equal((await post(checker, '/api/admin/branch', { branchId: 'bukan-uuid' })).statusCode, 404);

  // other roles cannot switch branch
  assert.equal((await post(csA, '/api/admin/branch', { branchId: B })).statusCode, 403);
  assert.equal((await post(adminA, '/api/admin/branch', { branchId: B })).statusCode, 403);

  // only admin pusat creates checker accounts; a branch admin asking for one gets a CS account
  assert.equal((await post(adminA, '/api/admin/staff', { nama: 'Cek', username: `cke-${x}`, pin: PIN, role: 'checker' })).statusCode, 200);
  assert.equal((await one(`SELECT role FROM staff WHERE username = $1`, [`cke-${x}`])).role, 'cs');
  assert.equal((await post(pusat, '/api/admin/staff', { nama: 'Cek', username: `ckf-${x}`, pin: PIN, role: 'checker' })).statusCode, 200);
  assert.equal((await one(`SELECT role FROM staff WHERE username = $1`, [`ckf-${x}`])).role, 'checker');

  // the branch admin of the checker's home branch cannot take the account over by changing its PIN
  const idChecker = (await one(`SELECT id FROM staff WHERE username = $1`, [`ckc-${x}`])).id;
  assert.equal((await post(adminA, `/api/admin/staff/${idChecker}/pin`, { pin: '654321' })).statusCode, 404);
  const pusatDiA = (await post(pusat, '/api/admin/branch', { branchId: A })).json().token as string;
  assert.equal((await post(pusatDiA, `/api/admin/staff/${idChecker}/pin`, { pin: '654321' })).statusCode, 200);
});

test('akun checker per cabang dinonaktifkan sekali saja', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async () => {
  const { applySchema, one, q } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  await applySchema();
  const x = randomUUID().slice(0, 8);
  const b = (await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1,$2,2000000) RETURNING id`, [`CM${x}`, `Cabang M ${x}`])).id;
  const buat = (u: string, role: string) => q(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5)`, [b, u, u, hashPin(PIN), role]);
  await buat(`checker.cm-${x}`, 'checker');   // old per-branch account
  await buat(`checker-${x}`, 'checker');      // new roaming account
  await buat(`checker.cs-${x}`, 'cs');        // not a checker
  await q(`DELETE FROM staff WHERE username IN ('checker3', 'checker4')`);
  await buat('checker3', 'cs');               // created by mistake as CS
  await buat('checker4', 'admin');            // any other role stays as it is
  const aktif = async (u: string) => (await one(`SELECT active FROM staff WHERE username = $1`, [u])).active as boolean;

  await q(`DELETE FROM migrasi_sekali WHERE kode = 'v42-checker-keliling'`); // as on the first start after the update
  await q(`DELETE FROM schema_migrations WHERE versi = '0001'`); // the baseline (which holds v42) runs again
  await applySchema();
  assert.equal(await aktif(`checker.cm-${x}`), false);
  assert.equal(await aktif(`checker-${x}`), true);
  assert.equal(await aktif(`checker.cs-${x}`), true);
  const peran = async (u: string) => (await one(`SELECT role FROM staff WHERE username = $1`, [u])).role as string;
  assert.equal(await peran('checker3'), 'checker');
  assert.equal(await peran('checker4'), 'admin');
  await q(`DELETE FROM staff WHERE username IN ('checker3', 'checker4')`);

  // switched on again by admin pusat: later starts leave it alone, even when the baseline runs again
  await q(`UPDATE staff SET active = true WHERE username = $1`, [`checker.cm-${x}`]);
  await q(`DELETE FROM schema_migrations WHERE versi = '0001'`);
  await applySchema();
  assert.equal(await aktif(`checker.cm-${x}`), true);
});
