// CS can go back to any earlier step of a running jual (MOM 29-12-2026), e.g. from Validasi straight to Pemeriksaan,
// and go on again; the customer's agreement stays. After the BAST is signed CS can no longer reopen it.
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
for (const k of ['WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'IDV_API_KEY', 'BANK_API_CO_ID_KEY', 'EZMETERAI_API_KEY', 'ANTRIAN_WEBHOOK_URL', 'HARGA_API_URL']) process.env[k] = '';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('CS kembali ke langkah mana pun selama transaksi berjalan', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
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
  const branch = await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1, $2, 2000000) RETURNING id`, [`KL-${x}`, `Cabang Kembali ${x}`]);
  const csRow = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,'cs') RETURNING id`, [branch.id, `CS ${x}`, `kl-cs-${x}`, hashPin(PIN)]);
  const cs = (await app.inject({ method: 'POST', url: '/api/login', payload: { username: `kl-cs-${x}`, pin: PIN } })).json().token as string;
  const step = (id: string, s: string) => app.inject({ method: 'POST', url: `/api/tx/${id}/step`, headers: { authorization: `Bearer ${cs}` }, payload: { step: s } });

  const token = randomUUID();
  const c = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [branch.id, token, randomUUID()]);
  const tx = await one(
    `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, survey)
     VALUES ($1,$2,$3,$4,$5,2000000,'jual','persetujuan','aktif',$6) RETURNING id`,
    [`KL/1/${x}`, branch.id, c.id, csRow.id, JSON.stringify({ nama: 'SITI UJI', nik: '3201010101010009', hp: '081234567890', tglLahir: '01-01-1980' }), JSON.stringify({ kepemilikan: 'Milik sendiri', suratPembelian: 'Ada', jumlah: 1 })],
  );
  await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx.id, c.id]);
  const item = await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code, awal_berat) VALUES ($1, 1, 'Lainnya', 'Batangan', $2, 6) RETURNING id`, [tx.id, `KL${x}`]);
  for (let i = 0; i < 5; i++)
    await q(`INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, measured_at, row_hash) VALUES ($1, $2, 'awal', 99, '[]', now(), $3)`, [c.id, item.id, `kl${x}${i}`]);

  const setuju = () =>
    app.inject({
      method: 'POST',
      url: `/api/display/${token}/approve`,
      payload: { kepemilikan: { status: 'Milik sendiri', asal: 'Pembelian' }, pernyataan: true, signature: PNG, setuju: true },
    });
  let r = await setuju();
  assert.equal(r.statusCode, 200, r.body);
  const disetujui = async () => (await one('SELECT approved_at FROM transactions WHERE id = $1', [tx.id])).approved_at;
  assert.ok(await disetujui());

  // Validasi, then straight back to Pemeriksaan (two steps back) and forward again with nothing changed: agreement kept
  r = await step(tx.id, 'validasi');
  assert.equal(r.statusCode, 200, r.body);
  r = await step(tx.id, 'cek');
  assert.equal(r.statusCode, 200, r.body);
  assert.equal((await one('SELECT step FROM transactions WHERE id = $1', [tx.id])).step, 'cek');
  r = await step(tx.id, 'persetujuan');
  assert.equal(r.statusCode, 200, r.body);
  assert.ok(await disetujui(), 'persetujuan pelanggan tetap');

  // forward to Validasi again after the jump back
  r = await step(tx.id, 'validasi');
  assert.equal(r.statusCode, 200, r.body);

  // once the customer signed the BAST the transaction is no longer the CS's to reopen
  await q(`UPDATE transactions SET status = 'menunggu_validasi', step = 'headstore' WHERE id = $1`, [tx.id]);
  r = await step(tx.id, 'cek');
  assert.equal(r.statusCode, 400, r.body);
});
