// Finance groups (only their branches' payouts) and tablet promos. Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const PIN = '123456';
process.env.DATABASE_URL = TEST_DATABASE_URL ?? '';
process.env.APP_SECRET = 'test-secret';
process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
for (const k of ['WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'IDV_API_KEY', 'BANK_API_CO_ID_KEY', 'EZMETERAI_API_KEY', 'ANTRIAN_WEBHOOK_URL']) process.env[k] = '';

// 1×1 PNG
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('grup finance & promo tablet', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, pool, q } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { routes } = await import('./routes.ts');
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
  await app.ready();

  const x = randomUUID().slice(0, 8);
  const cabang = async (n: string) => {
    const b = await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1, $2, 2000000) RETURNING id`, [`FG${n}-${x}`, `Cabang ${n} ${x}`]);
    const c = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id, display_token`, [b.id, randomUUID(), randomUUID()]);
    const s = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1, 'CS', $2, 'x', 'cs') RETURNING id`, [b.id, `cs${n}-${x}`]);
    const tx = await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, total, pembayaran, hs_validated_at)
       VALUES ($1,$2,$3,$4,'{"nama":"UJI"}',2000000,'jual','pembayaran','menunggu_pembayaran',1000000,'{"metode":"transfer"}', now()) RETURNING id`,
      [`FG/${n}/${x}`, b.id, c.id, s.id],
    );
    return { id: b.id as string, token: c.display_token as string, tx: tx.id as string };
  };
  const a = await cabang('A');
  const b = await cabang('B');
  const akun = async (u: string, role: string) => {
    await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [a.id, u.toUpperCase(), u, hashPin(PIN), role]);
    const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } });
    return r.json().token as string;
  };
  const pusat = await akun(`pusat-${x}`, 'superadmin');
  const finA = await akun(`fina-${x}`, 'finance');
  const finPusat = await akun(`finp-${x}`, 'finance');
  const call = async (tok: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => {
    const r = await app.inject({ method, url, headers: { authorization: `Bearer ${tok}` }, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() };
  };
  const lihat = async (tok: string) => ((await call(tok, 'GET', '/api/finance/tx?status=menunggu_pembayaran')).body.rows as { id: string }[]).map((r) => r.id);

  // Only admin pusat manages groups.
  assert.equal((await call(finA, 'POST', '/api/admin/finance-grup', { nama: 'X', cabang: [] })).status, 403);
  const g = await call(pusat, 'POST', '/api/admin/finance-grup', { nama: `Grup A ${x}`, cabang: [a.id] });
  assert.equal(g.status, 200, JSON.stringify(g.body));
  assert.equal((await call(pusat, 'POST', '/api/admin/finance-grup', { nama: `grup a ${x}`, cabang: [] })).status, 400, 'nama kembar');
  const daftar = await call(pusat, 'GET', '/api/admin/finance-grup');
  const fa = daftar.body.finance.find((f: any) => f.username === `fina-${x}`);
  assert.equal((await call(pusat, 'POST', `/api/admin/staff/${fa.id}/finance-grup`, { grup: g.body.id })).status, 200);

  // Group finance: only branch A; finance pusat (no group): both.
  const tA = await lihat(finA);
  assert.ok(tA.includes(a.tx) && !tA.includes(b.tx));
  // Branch A is held by a group with a finance account: finance pusat no longer sees it, only the rest.
  const tP = await lihat(finPusat);
  assert.ok(!tP.includes(a.tx) && tP.includes(b.tx));

  // Cash payout: CS's at the counter, so not on Finance's to-do list while the counter still serves it. CS closed
  // the service without recording it: Finance's to settle, marked as left behind.
  const tunai = await one(
    `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, total, pembayaran, hs_validated_at)
     SELECT $1, t.branch_id, t.counter_id, t.staff_id, '{"nama":"UJI TUNAI"}', 2000000, 'jual', 'pembayaran', 'menunggu_pembayaran', 500000, '{"metode":"tunai"}', now()
       FROM transactions t WHERE t.id = $2 RETURNING id, counter_id`,
    [`FG/TUNAI/${x}`, b.tx],
  );
  await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tunai.id, tunai.counter_id]);
  assert.ok(!(await lihat(finPusat)).includes(tunai.id), 'tunai masih dilayani CS di counter');
  await q('UPDATE counters SET active_tx_id = NULL WHERE id = $1', [tunai.counter_id]);
  const perlu = (await call(finPusat, 'GET', '/api/finance/tx?status=menunggu_pembayaran')).body;
  assert.equal(perlu.rows.find((r: any) => r.id === tunai.id)?.tunai_ditinggal, true, 'CS menutup layanan: tampil untuk finance');
  // cash needs proof of the hand-over now
  assert.equal((await call(finPusat, 'POST', `/api/finance/tx/${tunai.id}/paid`, {})).status, 400, 'tunai tanpa bukti ditolak');
  assert.equal((await call(finPusat, 'POST', `/api/finance/tx/${tunai.id}/paid`, { bukti: PNG })).status, 200);
  assert.ok(!(await lihat(finPusat)).includes(tunai.id));

  // Demo transaction waiting for a payout: hidden from the list, but counted so the page can say so.
  const demoTx = await one(
    `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, total, pembayaran, hs_validated_at, demo)
     SELECT $1, t.branch_id, t.counter_id, t.staff_id, '{"nama":"UJI DEMO"}', 2000000, 'jual', 'pembayaran', 'menunggu_pembayaran', 700000, '{"metode":"transfer"}', now(), true
       FROM transactions t WHERE t.id = $2 RETURNING id`,
    [`FG/DEMO/${x}`, b.tx],
  );
  const tanpaDemo = (await call(finPusat, 'GET', '/api/finance/tx?status=menunggu_pembayaran')).body;
  assert.ok(!tanpaDemo.rows.some((r: any) => r.id === demoTx.id) && tanpaDemo.demoPerlu >= 1);
  const denganDemo = (await call(finPusat, 'GET', '/api/finance/tx?status=menunggu_pembayaran&demo=1')).body;
  assert.ok(denganDemo.rows.some((r: any) => r.id === demoTx.id) && denganDemo.demoPerlu === 0);
  assert.equal((await call(finPusat, 'POST', `/api/finance/tx/${a.tx}/paid`, {})).status, 404);
  assert.ok(!((await call(finPusat, 'GET', '/api/finance/branches')).body as any[]).some((r) => r.id === a.id));
  assert.ok((await call(finPusat, 'GET', '/api/finance/tx')).body.dipegangGrup >= 1);
  assert.deepEqual(((await call(finA, 'GET', '/api/finance/branches')).body as any[]).map((r) => r.id), [a.id]);
  assert.equal((await call(finA, 'GET', '/api/finance/tx')).body.grup.nama, `Grup A ${x}`);
  // History: group finance sees only its branches (also when asking for another one); finance pusat all.
  const riwayat = async (tok: string, qs = '') => ((await call(tok, 'GET', `/api/transactions?${qs}`)).body as { id: string }[]).map((r) => r.id);
  assert.ok((await riwayat(finA)).includes(a.tx) && !(await riwayat(finA)).includes(b.tx));
  assert.deepEqual(await riwayat(finA, `branch=${b.id}`), []);
  assert.deepEqual(await riwayat(finPusat, `branch=${b.id}&q=FG/B/${x}`), [b.tx]);
  assert.deepEqual(await riwayat(finPusat, `branch=${a.id}`), []);
  // Branch roles: their branch; they read the Google review status but do not record it.
  const hs = await akun(`hs-${x}`, 'headstore');
  const ck = await akun(`ck-${x}`, 'checker');
  for (const tok of [hs, ck]) {
    const ids = await riwayat(tok);
    assert.ok(ids.includes(a.tx) && !ids.includes(b.tx));
    assert.equal((await call(tok, 'POST', `/api/tx/${a.tx}/google-review`, { status: 'sudah' })).status, 403);
  }
  assert.deepEqual(await riwayat(hs, 'status=tidak_berlaku'), []);
  // …nor pay or undo a payout of another branch.
  assert.equal((await call(finA, 'POST', `/api/finance/tx/${b.tx}/paid`, {})).status, 404);
  assert.equal((await call(finA, 'POST', `/api/finance/tx/${b.tx}/batal-bayar`, { alasan: 'salah bukti' })).status, 404);

  // New payable transfers since the last look are returned for the notification.
  const now = (await call(finA, 'GET', '/api/finance/tx')).body.now;
  assert.deepEqual((await call(finA, 'GET', `/api/finance/tx?sejak=${encodeURIComponent(now)}`)).body.baru, []);
  const c = await cabang('C');
  await call(pusat, 'PUT', `/api/admin/finance-grup/${g.body.id}`, { nama: `Grup A ${x}`, cabang: [a.id, c.id] });
  const baru = (await call(finA, 'GET', `/api/finance/tx?sejak=${encodeURIComponent(now)}`)).body.baru;
  assert.deepEqual(baru.map((r: any) => r.id), [c.tx]);

  // A branch moves to the group that picks it last.
  const g2 = await call(pusat, 'POST', '/api/admin/finance-grup', { nama: `Grup C ${x}`, cabang: [c.id] });
  assert.equal(g2.body.pindah[0].grup, `Grup A ${x}`);
  assert.ok(!(await lihat(finA)).includes(c.tx));
  assert.ok((await lihat(finPusat)).includes(c.tx), 'grup tanpa akun finance tidak memisahkan cabangnya');
  // Deleting the group makes its finance accounts finance pusat again.
  assert.equal((await call(pusat, 'DELETE', `/api/admin/finance-grup/${g.body.id}`)).status, 200);
  assert.ok((await lihat(finA)).includes(b.tx));
  assert.ok((await lihat(finPusat)).includes(a.tx), 'cabang grup yang dihapus kembali ke finance pusat');

  // ---- raw device-camera photo: original kept privately, listed with the transaction ----
  const aktif = await one(
    `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, status)
     SELECT $1, branch_id, counter_id, staff_id, '{}', 2000000, 'jual', 'aktif' FROM transactions WHERE id = $2 RETURNING id`,
    [`FG/M/${x}`, a.tx],
  );
  const item = await one(`INSERT INTO items (tx_id, no, report_code) VALUES ($1, 1, $2) RETURNING id`, [aktif.id, `FG-${x}`]);
  assert.equal((await call(pusat, 'POST', `/api/items/${item.id}/photo`, { phase: 'awal', image: PNG, mentah: true })).status, 200);
  assert.equal((await call(pusat, 'POST', `/api/items/${item.id}/photo`, { phase: 'awal', image: PNG })).status, 200);
  const mentah = (await call(pusat, 'GET', `/api/tx/${aktif.id}/foto-mentah`)).body;
  assert.deepEqual(mentah.map((f: any) => [f.jenis, f.item_no, f.bytes]), [['emas', 1, Buffer.from(PNG.split(',')[1], 'base64').length]]);
  const asli = await app.inject({ url: mentah[0].url, headers: { authorization: `Bearer ${pusat}` } });
  assert.equal(asli.statusCode, 200);
  assert.deepEqual(asli.rawPayload, Buffer.from(PNG.split(',')[1], 'base64'), 'tiny image: compressing would not save space, kept as it came');
  assert.equal((await app.inject({ url: mentah[0].url })).statusCode, 401);
  assert.equal((await app.inject({ url: `/files/${(await one('SELECT path FROM foto_mentah WHERE id = $1', [mentah[0].id])).path}` })).statusCode, 404, 'not public');
  assert.equal((await call(hs, 'GET', `/api/tx/${aktif.id}/foto-mentah`)).status, 200, 'staff of the branch');
  const lain = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,'HS B',$2,$3,'headstore') RETURNING id`, [b.id, `hsb-${x}`, hashPin(PIN)]);
  const hsB = (await app.inject({ method: 'POST', url: '/api/login', payload: { username: `hsb-${x}`, pin: PIN } })).json().token;
  assert.ok(lain.id);
  assert.equal((await call(hsB, 'GET', `/api/tx/${aktif.id}/foto-mentah`)).status, 404, 'other branch');

  // ---- promos ----
  assert.equal((await call(pusat, 'POST', '/api/admin/promo', { judul: 'Tanpa gambar' })).status, 400);
  const p1 = await call(pusat, 'POST', '/api/admin/promo', { judul: `Promo semua ${x}`, gambar: PNG, tautan: 'https://rajaemas.id/promo', durasi: 5 });
  assert.equal(p1.status, 200, JSON.stringify(p1.body));
  await call(pusat, 'POST', '/api/admin/promo', { judul: `Promo B ${x}`, gambar: PNG, cabang: [b.id] });
  await call(pusat, 'POST', '/api/admin/promo', { judul: `Promo lewat ${x}`, gambar: PNG, mulai: '2020-01-01', selesai: '2020-01-31' });
  assert.equal((await call(pusat, 'POST', '/api/admin/promo', { judul: 'Tanggal', gambar: PNG, mulai: '2026-02-01', selesai: '2026-01-01' })).status, 400);
  const judul = async (token: string) =>
    ((await app.inject({ url: `/api/display/${token}/promo` })).json() as { judul: string }[]).map((p) => p.judul).filter((j) => j.includes(x));
  assert.deepEqual(await judul(a.token), [`Promo semua ${x}`]);
  assert.deepEqual((await judul(b.token)).sort(), [`Promo B ${x}`, `Promo semua ${x}`]);
  await call(pusat, 'PUT', `/api/admin/promo/${p1.body.id}`, { ...p1.body, aktif: false });
  assert.deepEqual(await judul(a.token), []);
  assert.equal((await app.inject({ url: `/api/display/${randomUUID()}/promo` })).statusCode, 404);
  // ---- graphics on the Head Store wait screen: their own list, never among the after-transaction promos ----
  const mt = await call(pusat, 'POST', '/api/admin/promo', { judul: `Materi tunggu ${x}`, gambar: PNG, tempat: 'tunggu', durasi: 10 });
  assert.equal(mt.status, 200, JSON.stringify(mt.body));
  assert.equal(mt.body.tempat, 'tunggu');
  assert.equal((await call(pusat, 'POST', '/api/admin/promo', { judul: `Salah ${x}`, gambar: PNG, tempat: 'kasir' })).status, 400);
  const judulTunggu = async (token: string) =>
    ((await app.inject({ url: `/api/display/${token}/promo?tempat=tunggu` })).json() as { judul: string }[]).map((p) => p.judul).filter((j) => j.includes(x));
  assert.deepEqual(await judulTunggu(a.token), [`Materi tunggu ${x}`]);
  assert.ok(!(await judul(b.token)).includes(`Materi tunggu ${x}`), 'bukan promo setelah transaksi');
  const daftarTunggu = (await call(pusat, 'GET', '/api/admin/promo?tempat=tunggu')).body.promo.map((p: any) => p.judul);
  assert.ok(daftarTunggu.includes(`Materi tunggu ${x}`) && !daftarTunggu.includes(`Promo B ${x}`));
  // cleanup the promos so other runs on the same database start empty
  for (const tempat of ['selesai', 'tunggu'])
    for (const p of (await call(pusat, 'GET', `/api/admin/promo?tempat=${tempat}`)).body.promo.filter((p: any) => p.judul.includes(x)))
      await call(pusat, 'DELETE', `/api/admin/promo/${p.id}`);
});
