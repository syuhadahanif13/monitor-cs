// History page: admin pusat (superadmin) sees every branch and CS, with filters; CS only their branch. The WhatsApp
// button sends the closing message, to another number only for admin. Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

test('riwayat: admin pusat melihat semua cabang dengan filter; kirim WhatsApp ke nomor lain', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  // stand-in WhatsApp gateway on this machine: records what would be sent
  const terkirim: { to: string; message: string }[] = [];
  const gw = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      terkirim.push(JSON.parse(b));
      res.end('{}');
    });
  });
  await new Promise<void>((r) => gw.listen(0, '127.0.0.1', r));
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.PUBLIC_WEB_URL = 'https://uji.local';
  process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
  for (const k of ['WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'ANTRIAN_WEBHOOK_URL', 'ANTRIAN_API_KEY', 'CRM_API_URL', 'CRM_API_KEY']) process.env[k] = '';
  process.env.WA_WEBHOOK_URL = `http://127.0.0.1:${(gw.address() as any).port}/kirim`;
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { issueStaffToken } = await import('./auth.ts');
  const { routes } = await import('./routes.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  await applySchema();
  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
    gw.close();
  });
  await app.register(websocket);
  await app.register(routes);

  const x = randomUUID().slice(0, 8);
  const cabang = async (kode: string) => (await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1,$1,2000000) RETURNING id`, [kode])).id as string;
  const [b1, b2] = [await cabang(`RA-${x}`), await cabang(`RB-${x}`)];
  const counter = async (b: string) => (await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1,'C',$2,$3) RETURNING id`, [b, randomUUID(), randomUUID()])).id as string;
  const [c1, c2] = [await counter(b1), await counter(b2)];
  const staff = async (b: string, role: string, nama: string) =>
    (await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,'x',$4) RETURNING id`, [b, nama, `${nama.toLowerCase()}-${x}`, role])).id as string;
  const [cs1, cs2, adm2, sa] = [await staff(b1, 'cs', 'SATU'), await staff(b2, 'cs', 'DUA'), await staff(b2, 'admin', 'ADMDUA'), await staff(b1, 'superadmin', 'PUSAT')];
  const tok = (sid: string, branchId: string, role: string) => issueStaffToken({ sid, branchId, nama: role, role } as any);
  const [tCs1, tCs2, tAdm2, tSa] = [tok(cs1, b1, 'cs'), tok(cs2, b2, 'cs'), tok(adm2, b2, 'admin'), tok(sa, b1, 'superadmin')];
  const get = async (url: string, token: string) => {
    const r = await app.inject({ url, headers: { authorization: `Bearer ${token}` } });
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  };
  const post = (url: string, token: string, payload: object) => app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload });

  const tx = async (b: string, c: string, s: string, jenis: string, hp: string, at: string) =>
    (await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, status, created_at)
       VALUES ($1,$2,$3,$4,$5,2000000,$6,'lunas',$7) RETURNING id`,
      [`RW/${x}/${randomUUID().slice(0, 6)}`, b, c, s, JSON.stringify({ nama: `P ${x}`, nik: '3171010101010101', hp }), jenis, at],
    )).id as string;
  const t1 = await tx(b1, c1, cs1, 'jual', '081200000001', '2026-12-01T03:00:00Z'); // 1 Dec, 10:00 WIB
  const t2 = await tx(b2, c2, cs2, 'beli', '081200000002', '2026-12-10T16:30:00Z'); // 10 Dec 23:30 WIB
  const t3 = await tx(b2, c2, cs2, 'jual', '081200000003', '2026-12-10T17:30:00Z'); // 11 Dec 00:30 WIB
  const ids = async (qs: string, token = tSa) => ((await get(`/api/transactions?q=${x}${qs}`, token)) as any[]).map((r) => r.id).sort();

  // superadmin: every branch; CS: only their own
  assert.deepEqual(await ids(''), [t1, t2, t3].sort());
  assert.deepEqual(await ids('', tCs1), [t1]);
  assert.deepEqual(await ids(`&branch=${b1}`, tCs2), [], 'cabang lain tidak bisa dipilih CS');
  // filters
  assert.deepEqual(await ids(`&branch=${b2}`), [t2, t3].sort());
  assert.deepEqual(await ids(`&staff=${cs1}`), [t1]);
  assert.deepEqual(await ids('&jenis=beli'), [t2]);
  assert.deepEqual(await ids('&dari=2026-12-10&sampai=2026-12-10'), [t2], 'tanggal dalam WIB');
  assert.deepEqual(await ids('&dari=2026-12-11'), [t3]);
  assert.deepEqual(((await get('/api/transactions?q=0812-0000-0003', tSa)) as any[]).map((r) => r.id), [t3], 'cari no. HP');
  // filter choices
  const p = await get('/api/transactions/pilihan', tSa);
  assert.ok(p.branches.some((b: any) => b.id === b1) && p.branches.some((b: any) => b.id === b2));
  assert.ok([cs1, cs2].every((id) => p.staff.some((s: any) => s.id === id)));
  const p1 = await get('/api/transactions/pilihan', tCs1);
  assert.deepEqual(p1.branches.map((b: any) => b.id), [b1]);
  assert.equal(p1.staff.some((s: any) => s.id === cs2), false);

  // WhatsApp: CS to the customer's number; admin to another number (not marked as sent); CS may not choose a number
  let r = await post(`/api/tx/${t3}/whatsapp`, tCs2, {});
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(terkirim.at(-1)!.to, '6281200000003');
  assert.match(terkirim.at(-1)!.message, /https:\/\/uji\.local\/nota\//);
  r = await post(`/api/tx/${t2}/whatsapp`, tCs2, { to: '+62 815-1612-0000' });
  assert.equal(r.statusCode, 403);
  r = await post(`/api/tx/${t2}/whatsapp`, tAdm2, { to: '+62 815-1612-0000' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().to, '6281516120000');
  assert.equal(terkirim.at(-1)!.to, '6281516120000');
  assert.equal((await one('SELECT wa_sent_at FROM transactions WHERE id = $1', [t2])).wa_sent_at, null, 'nomor lain: pelanggan belum ditandai');
  assert.ok(await one(`SELECT 1 FROM audit_log WHERE tx_id = $1 AND action = 'tx.whatsapp' AND data->>'nomorLain' = 'true'`, [t2]));
  // admin pusat reaches another branch's transaction from the history page
  r = await post(`/api/tx/${t2}/whatsapp`, tSa, { to: '081516120001' });
  assert.equal(r.statusCode, 200, r.body);
  r = await post(`/api/tx/${t1}/whatsapp`, tCs2, {});
  assert.equal(r.statusCode, 404, 'CS tidak menjangkau cabang lain');
  assert.equal((await post(`/api/tx/${t2}/whatsapp`, tAdm2, { to: 'abc' })).statusCode, 400);
  await q('SELECT 1');
});
