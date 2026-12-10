// Own profile (Profil page): name, e-mail and PIN; synced fields stay read-only. Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const PIN = '123456';

test('profil: ubah nama, email, PIN; nama/email hasil sinkron terkunci', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
  for (const k of ['WA_DIAL_URL', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'EZMETERAI_API_KEY', 'CRM_API_URL', 'CRM_API_KEY']) process.env[k] = '';
  const { applySchema, one, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { routes } = await import('./routes.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  await applySchema();
  const x = randomUUID().slice(0, 8);
  const cabang = (await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1,$2,2000000) RETURNING id`, [`PR-${x}`, `RAJA EMAS - PROFIL ${x}`])).id as string;
  const akun = async (u: string, extra: { crm?: number; nip?: string } = {}) =>
    (
      await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role, crm_cs_id, nip) VALUES ($1,'LAMA',$2,$3,'cs',$4,$5) RETURNING id`, [
        cabang,
        u,
        hashPin(PIN),
        extra.crm ?? null,
        extra.nip ?? null,
      ])
    ).id as string;
  await akun(`biasa-${x}`);
  await akun(`crm-${x}`, { crm: Math.floor(Math.random() * 1e9) + 1 });
  await akun(`nip-${x}`, { nip: `NIP${x}` });
  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await app.register(websocket);
  await app.register(routes);
  await app.ready();
  const login = async (username: string, pin = PIN) => (await app.inject({ method: 'POST', url: '/api/login', payload: { username, pin } })).json().token as string | undefined;
  const call = (token: string, method: 'GET' | 'PUT', url: string, payload?: object) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });

  // ordinary account: name and e-mail editable, the new name rides in a fresh token
  const tok = (await login(`biasa-${x}`))!;
  const p = (await call(tok, 'GET', '/api/me/profil')).json();
  assert.equal(p.nama, 'LAMA');
  assert.equal(p.cabang, `RAJA EMAS - PROFIL ${x}`);
  assert.equal(p.namaDari, null);
  const r = await call(tok, 'PUT', '/api/me/profil', { nama: '  siti   rahayu ', email: `Siti-${x}@Contoh.id` });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().nama, 'SITI RAHAYU');
  assert.equal(r.json().email, `siti-${x}@contoh.id`);
  const tok2 = r.json().token as string;
  assert.ok(tok2);
  assert.equal((await call(tok2, 'GET', '/api/me')).json().staff.nama, 'SITI RAHAYU');
  // the e-mail works as login name; another account may not take it
  assert.ok(await login(`siti-${x}@contoh.id`));
  assert.equal((await call((await login(`crm-${x}`))!, 'PUT', '/api/me/profil', { email: `siti-${x}@contoh.id` })).statusCode, 400);
  assert.equal((await call(tok2, 'PUT', '/api/me/profil', { email: 'bukan email' })).statusCode, 400);

  // synced accounts: name (NIP / CRM) and e-mail (CRM) locked
  const nip = (await login(`nip-${x}`))!;
  assert.equal((await call(nip, 'GET', '/api/me/profil')).json().namaDari, 'karyawan');
  assert.equal((await call(nip, 'PUT', '/api/me/profil', { nama: 'GANTI' })).statusCode, 400);
  assert.equal((await call(nip, 'PUT', '/api/me/profil', { email: `nip-${x}@contoh.id` })).statusCode, 200);
  const crm = (await login(`crm-${x}`))!;
  assert.equal((await call(crm, 'PUT', '/api/me/profil', { nama: 'GANTI' })).statusCode, 400);
  assert.equal((await call(crm, 'PUT', '/api/me/profil', { email: `crm-${x}@contoh.id` })).statusCode, 400);

  // PIN: the old one is checked, the new one must be 6 digits
  assert.equal((await call(tok2, 'PUT', '/api/me/pin', { lama: '000000', baru: '654321' })).statusCode, 400);
  assert.equal((await call(tok2, 'PUT', '/api/me/pin', { lama: PIN, baru: '12' })).statusCode, 400);
  assert.equal((await call(tok2, 'PUT', '/api/me/pin', { lama: PIN, baru: '654321' })).statusCode, 200);
  assert.equal(await login(`biasa-${x}`), undefined);
  assert.ok(await login(`biasa-${x}`, '654321'));
});
