// The ID photo of a transaction, opened from the history page: staff of its branch, superadmin; never public,
// never another branch; every opening audited. Needs TEST_DATABASE_URL (see cek.test.ts).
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

test('foto identitas dari riwayat', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { routes } = await import('./routes.ts');
  const { fileRoutes, saveFile } = await import('./storage.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  await applySchema();
  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await app.register(websocket);
  await app.register(routes);
  await app.register(fileRoutes);
  await app.ready();

  const x = randomUUID().slice(0, 8);
  const cabang = async (n: string) => (await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1,$2,2000000) RETURNING id`, [`KL${n}${x}`, `Cabang ${n} ${x}`])).id as string;
  const A = await cabang('A');
  const B = await cabang('B');
  const akun = async (branch: string, u: string, role: string) => {
    await q(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5)`, [branch, u.toUpperCase(), u, hashPin(PIN), role]);
    return (await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } })).json().token as string;
  };
  const adminA = await akun(A, `kla-${x}`, 'admin');
  const csA = await akun(A, `klc-${x}`, 'cs');
  const adminB = await akun(B, `klb-${x}`, 'admin');
  const pusat = await akun(B, `klp-${x}`, 'superadmin');
  const cs = (await one(`SELECT id FROM staff WHERE username = $1`, [`klc-${x}`])).id;
  const counter = (await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1,'Counter 1',$2,$3) RETURNING id`, [A, randomUUID(), randomUUID()])).id;
  const path = await saveFile('ktp', Buffer.from('foto-ktp'), 'jpg');
  const tx = (
    await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, ktp_path)
       VALUES ($1,$2,$3,$4,'{"nama":"UJI"}',2000000,'jual','selesai','lunas',$5) RETURNING id`,
      [`KL/1/${x}`, A, counter, cs, path],
    )
  ).id as string;

  const lihat = (tok: string, url: string) => app.inject({ url, headers: { authorization: `Bearer ${tok}` } });
  const riwayat = (await lihat(adminA, '/api/transactions')).json() as any[];
  assert.equal(riwayat.find((r) => r.id === tx).ada_ktp, true);

  // Access is checked (and audited) first; the photo itself comes from a short-lived signed link
  // (a presigned bucket URL with S3, /api/berkas here without S3), not through the route.
  for (const tok of [adminA, csA, pusat]) {
    const r = await lihat(tok, `/api/tx/${tx}/ktp`);
    assert.equal(r.statusCode, 302);
    const foto = await app.inject({ url: String(r.headers.location) });
    assert.equal(foto.statusCode, 200);
    assert.equal(foto.body, 'foto-ktp');
    assert.equal(foto.headers['cache-control'], 'private, no-store');
  }
  // ?url=1: JSON for the web (img src / new tab).
  const j = (await lihat(adminA, `/api/tx/${tx}/ktp?url=1`)).json();
  assert.equal(j.expiresIn, 120);
  assert.match(j.url, /^\/api\/berkas\/ktp\//);
  assert.equal((await app.inject({ url: j.url })).body, 'foto-ktp');
  const u = new URL(j.url, 'http://x');
  const tanda = u.searchParams.get('t')!;
  const palsu = `${u.pathname}?e=${u.searchParams.get('e')}&t=${tanda.slice(0, -1)}${tanda.endsWith('A') ? 'B' : 'A'}`;
  assert.equal((await app.inject({ url: palsu })).statusCode, 403, 'tanda tangan salah');
  const lewat = `${u.pathname}?e=${Number(u.searchParams.get('e')) + 60}&t=${tanda}`;
  assert.equal((await app.inject({ url: lewat })).statusCode, 403, 'masa berlaku diubah');
  assert.equal((await app.inject({ url: `/api/berkas/${path}` })).statusCode, 403, 'tanpa tanda tangan');
  assert.equal((await lihat(adminB, `/api/tx/${tx}/ktp`)).statusCode, 404, 'cabang lain');
  assert.equal((await app.inject({ url: `/api/tx/${tx}/ktp` })).statusCode, 401);
  assert.equal((await app.inject({ url: `/files/${path}` })).statusCode, 404, 'tidak terbuka publik');
  assert.equal((await one(`SELECT count(*)::int AS n FROM audit_log WHERE tx_id = $1 AND action = 'ktp.buka'`, [tx])).n, 4);

  // Combined page /berkas: the attachments (ID photo, cash photos) come only from this staff route, never public.
  const bukti = await saveFile('bukti', Buffer.from('foto-uang'), 'jpg');
  await q(`UPDATE transactions SET total = 7500000, pembayaran = '{"metode":"tunai"}', paid_proof_path = $2 WHERE id = $1`, [tx, bukti]);
  const lamp = await lihat(csA, `/api/tx/${tx}/lampiran`);
  assert.equal(lamp.statusCode, 200);
  assert.deepEqual(lamp.json(), { ktp: true, ktp2: false, idJenis: null, berkas: [], tunai: [{ url: `/files/${bukti}`, jumlah: 7_500_000 }] });
  assert.equal((await lihat(adminB, `/api/tx/${tx}/lampiran`)).statusCode, 404, 'lampiran: cabang lain');
  assert.equal((await app.inject({ url: `/api/tx/${tx}/lampiran` })).statusCode, 401, 'lampiran: tanpa login');
  const { notaSlug } = await import('./auth.ts');
  const publik = JSON.stringify((await app.inject({ url: `/api/public/berkas/${notaSlug(tx)}` })).json());
  assert.ok(!publik.includes(path) && !publik.includes(bukti) && !/ktp/i.test(publik), 'berkas publik tanpa lampiran');
});
