// What the superadmin (admin pusat) may do, and what the other roles may not. Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const PIN = '123456';

test('superadmin: semua menu, semua cabang, kelola akun', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
  for (const k of ['WA_DIAL_URL', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'EZMETERAI_API_KEY', 'CRM_API_URL', 'CRM_API_KEY']) process.env[k] = '';
  process.env.CS_SUMBER = 'crm'; // CS from the CRM first; the employee-data mode is checked at the end
  const { applySchema, one, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { routes } = await import('./routes.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  await applySchema();
  const x = randomUUID().slice(0, 8);
  const cabang = async (k: string) => (await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1,$1,2000000) RETURNING id`, [`${k}-${x}`])).id as string;
  const [a, b] = [await cabang('SA'), await cabang('SB')];
  const akun = async (role: string, branch: string, crm: number | null = null) =>
    (await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role, crm_cs_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [branch, role, `${role}${crm ?? ''}-${x}`, hashPin(PIN), role, crm])).id as string;
  const superId = await akun('superadmin', a);
  const adminB = await akun('admin', b);
  await akun('cs', b);
  const csCrm = await akun('cs', b, Math.floor(Math.random() * 1e9) + 1);
  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await app.register(websocket);
  await app.register(routes);
  await app.ready();
  const login = (username: string, pin = PIN) => app.inject({ method: 'POST', url: '/api/login', payload: { username, pin } });
  const panggil = async (token: string, method: 'GET' | 'POST', url: string, payload?: object) =>
    (await app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) })).statusCode;

  let tok = (await login(`superadmin-${x}`)).json().token as string;
  const admin = (await login(`admin-${x}`)).json().token as string;
  const cs = (await login(`cs-${x}`)).json().token as string;
  // Menu Candidate hanya tampil bila intake rapig-system dikonfigurasi (di tes: tidak).
  const fitur = await app.inject({ method: 'GET', url: '/api/rapig/fitur', headers: { authorization: `Bearer ${cs}` } });
  assert.deepEqual([fitur.statusCode, fitur.json()], [200, { candidate: false }]);
  assert.equal((await app.inject({ method: 'GET', url: '/api/rapig/fitur' })).statusCode, 401, 'tanpa login');

  const halaman = ['/api/me', '/api/transactions', '/api/admin/overview', '/api/admin/branches', '/api/admin/crm-staff', '/api/admin/api-keys', '/api/admin/latih-air',
    '/api/admin/meterai', '/api/finance/tx', '/api/finance/branches', '/api/headstore/tx', '/api/checker/items', '/api/edge'];
  for (const url of halaman) assert.equal(await panggil(tok, 'GET', url), 200, url);

  // Another branch: the session moves, the rights stay.
  const pindah = await app.inject({ method: 'POST', url: '/api/admin/branch', headers: { authorization: `Bearer ${tok}` }, payload: { branchId: b } });
  assert.equal(pindah.statusCode, 200);
  tok = pindah.json().token;
  for (const url of halaman) assert.equal(await panggil(tok, 'GET', url), 200, `cabang lain: ${url}`);

  // Only the superadmin makes finance and superadmin accounts; from anyone else the role falls back to CS.
  const buat = async (token: string, username: string, role: string) => {
    assert.equal(await panggil(token, 'POST', '/api/admin/staff', { nama: username, username, pin: PIN, role }), 200);
    return (await one('SELECT role FROM staff WHERE username = $1', [username])).role;
  };
  for (const role of ['superadmin', 'finance', 'headstore', 'checker', 'admin', 'cs']) assert.equal(await buat(tok, `n-${role}-${x}`, role), role);
  assert.equal(await buat(admin, `x1-${x}`, 'superadmin'), 'cs');
  assert.equal(await buat(admin, `x2-${x}`, 'finance'), 'cs');

  // Switch an account off and on.
  const aktif = (token: string, id: string, active: unknown) => panggil(token, 'POST', `/api/admin/staff/${id}/active`, { active });
  assert.equal(await aktif(admin, adminB, false), 403);
  assert.equal(await aktif(cs, adminB, false), 403);
  assert.equal(await aktif(tok, superId, false), 400, 'bukan akun sendiri');
  assert.equal(await aktif(tok, csCrm, false), 400, 'CS CRM mengikuti CRM');
  assert.equal(await aktif(tok, adminB, 'tidak'), 400);
  assert.equal(await aktif(tok, adminB, false), 200);
  assert.equal((await login(`admin-${x}`)).statusCode, 401);
  assert.equal(await aktif(tok, adminB, true), 200);
  assert.equal((await login(`admin-${x}`)).statusCode, 200);

  // CRM keys read every branch's customers: admin pusat only.
  const kunci = await app.inject({ method: 'POST', url: '/api/admin/api-keys', headers: { authorization: `Bearer ${tok}` }, payload: { name: `Uji ${x}` } });
  assert.equal(kunci.statusCode, 200);
  assert.equal(await panggil(admin, 'POST', '/api/admin/api-keys', { name: 'Uji admin cabang', branchOnly: true }), 403);
  assert.equal(await panggil(admin, 'POST', `/api/admin/api-keys/${kunci.json().id}/revoke`), 403);
  assert.equal(await panggil(tok, 'POST', `/api/admin/api-keys/${kunci.json().id}/revoke`), 200);

  for (const url of ['/api/admin/branches', '/api/admin/latih-air', '/api/finance/tx', '/api/admin/api-keys']) assert.equal(await panggil(admin, 'GET', url), 403, `admin cabang: ${url}`);
  for (const url of ['/api/admin/overview', '/api/headstore/tx', '/api/checker/items', '/api/edge']) assert.equal(await panggil(cs, 'GET', url), 403, `CS: ${url}`);

  // Daftar akun (admin pusat): every account, no PIN in it; Reset PIN gives a new PIN once.
  const daftar = await app.inject({ method: 'GET', url: '/api/admin/akun', headers: { authorization: `Bearer ${tok}` } });
  assert.equal(daftar.statusCode, 200);
  const baris = daftar.json().akun.find((r: any) => r.username === `admin-${x}`);
  assert.deepEqual([baris.role, baris.ada_pin, baris.kode], ['admin', true, `SB-${x}`]);
  assert.ok(!/pin_hash/.test(daftar.body), 'tanpa hash PIN');
  assert.equal(await panggil(admin, 'GET', '/api/admin/akun'), 403);
  const reset = await app.inject({ method: 'POST', url: `/api/admin/akun/${adminB}/pin`, headers: { authorization: `Bearer ${tok}` } });
  assert.equal(reset.statusCode, 200);
  assert.match(reset.json().pin, /^\d{6}$/);
  assert.equal((await login(`admin-${x}`)).statusCode, 401, 'PIN lama tidak berlaku');
  assert.equal((await login(`admin-${x}`, reset.json().pin)).statusCode, 200);
  assert.equal(await panggil(admin, 'POST', `/api/admin/akun/${adminB}/pin`), 403);

  // CS from the employee data: a CRM CS account that no employee was paired with can be switched off here.
  process.env.KARYAWAN_API_KEY = 'kunci-uji';
  process.env.CS_SUMBER = '';
  assert.equal(await panggil(tok, 'POST', `/api/admin/akun/${csCrm}/active`, { active: false }), 200);
  assert.equal((await login(`cs-${x}`)).statusCode, 200, 'CS lain tetap');
});
