// Jual Perhiasan and Buyback LM: both jenis 'jual', told apart by buyback_lm; Buyback LM holds logam mulia only, Jual Perhiasan none.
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
for (const k of ['HARGA_API_URL', 'WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'IDV_API_KEY', 'BANK_API_CO_ID_KEY', 'EZMETERAI_API_KEY', 'ANTRIAN_WEBHOOK_URL']) process.env[k] = '';

test('Jual Perhiasan dan Buyback LM dibedakan', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, pool, q } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { routes } = await import('./routes.ts');
  const { crmRoutes, newApiKey } = await import('./crm.ts');
  const { loadTx } = await import('./txview.ts');
  const { labelJenisTx } = await import('@rajaemas/shared');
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
  await app.register(crmRoutes, { prefix: '/api/crm/v1' });
  await app.ready();

  const x = randomUUID().slice(0, 8);
  const branch = await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1, $2, 2000000) RETURNING id`, [`BL-${x}`, `Cabang BL ${x}`]);
  await q(`INSERT INTO staff (branch_id, nama, username, pin_hash, role, demo) VALUES ($1,$2,$3,$4,'cs',true)`, [branch.id, `CS ${x}`, `bl-${x}`, hashPin(PIN)]);
  const tok = (await app.inject({ method: 'POST', url: '/api/login', payload: { username: `bl-${x}`, pin: PIN } })).json().token as string;
  const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
    const r = await app.inject({ method, url, headers: { authorization: `Bearer ${tok}` }, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() };
  };
  let n = 0;
  const mulai = async (body: object) => {
    const c = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1,$2,$3,$4) RETURNING id`, [branch.id, `Counter ${++n}`, randomUUID(), randomUUID()]);
    const r = await call('POST', `/api/counters/${c.id}/transactions`, { customer: { nama: 'BUDI UJI', nik: '3201010101010009', hp: '081234567890' }, ...body });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.id as string;
  };
  const label = async (id: string) => {
    const tx = (await loadTx(id))!;
    assert.equal(tx.jenis, 'jual');
    return labelJenisTx(tx.jenis, tx.buybackLm);
  };

  const lm = await mulai({ jenis: 'jual', buybackLm: true });
  const ph = await mulai({ jenis: 'jual', buybackLm: false });
  const lama = await mulai({ jenis: 'jual' });
  assert.equal(await label(lm), 'Buyback LM');
  assert.equal(await label(ph), 'Jual Perhiasan');
  assert.equal(await label(lama), 'Jual (buyback)');

  // Buyback LM: logam mulia only
  assert.match((await call('POST', `/api/tx/${lm}/items`, { jenis: 'Perhiasan' })).body.error, /hanya untuk logam mulia/);
  assert.equal((await call('POST', `/api/tx/${lm}/items`, { jenis: 'Logam mulia' })).status, 200);

  // Jual Perhiasan: no logam mulia; a jual from before the split takes both
  assert.match((await call('POST', `/api/tx/${ph}/items`, { jenis: 'Logam mulia' })).body.error, /Gunakan transaksi Buyback LM/);
  for (const jenis of ['Perhiasan', 'Logam mulia']) assert.equal((await call('POST', `/api/tx/${lama}/items`, { jenis })).status, 200);

  // history filter
  const ids = async (jenis: string) => (await call('GET', `/api/transactions?jenis=${jenis}`)).body.map((r: any) => r.id).sort();
  assert.deepEqual(await ids('jual_lm'), [lm]);
  assert.deepEqual(await ids('jual_perhiasan'), [ph]);
  assert.deepEqual(await ids('jual'), [lm, ph, lama].sort());

  const kunci = newApiKey();
  await q(`INSERT INTO api_keys (name, prefix, key_hash, created_by) VALUES ('uji',$1,$2,'uji')`, [kunci.prefix, kunci.hash]);
  // CRM API: transaction_type stays jual, transaction_subtype and ?subtype= tell them apart
  const crm = async (qs: string) => {
    const r = await app.inject({ url: `/api/crm/v1/visits?branch=BL-${x}&${qs}`, headers: { authorization: `Bearer ${kunci.key}` } });
    return { status: r.statusCode, body: r.json() };
  };
  const visits = (await crm('type=jual')).body.data;
  const sub = (id: string) => visits.find((v: any) => v.id === id);
  assert.deepEqual([sub(lm).transaction_type, sub(lm).transaction_subtype, sub(lm).transaction_type_label], ['jual', 'buyback_lm', 'Buyback LM']);
  assert.deepEqual([sub(ph).transaction_subtype, sub(lama).transaction_subtype], ['jual_perhiasan', null]);
  assert.deepEqual((await crm('subtype=buyback_lm')).body.data.map((v: any) => v.id), [lm]);
  assert.deepEqual((await crm('subtype=jual_perhiasan')).body.data.map((v: any) => v.id), [ph]);
  assert.equal((await crm('subtype=emas')).status, 400);

  // switching: refused while jewellery is on the transaction; leaving jual clears it
  assert.equal((await call('POST', `/api/tx/${ph}/items`, { jenis: 'Perhiasan' })).status, 200);
  assert.match((await call('POST', `/api/tx/${ph}/jenis`, { jenis: 'jual', buybackLm: true })).body.error, /hanya untuk logam mulia/);
  const item = await one('SELECT id FROM items WHERE tx_id = $1', [ph]);
  const ubah = await app.inject({ method: 'PATCH', url: `/api/items/${item.id}`, headers: { authorization: `Bearer ${tok}` }, payload: { jenis: 'Logam mulia' } });
  assert.match(ubah.json().error, /Gunakan transaksi Buyback LM/);
  assert.match((await call('POST', `/api/tx/${lm}/jenis`, { jenis: 'jual', buybackLm: false })).body.error, /Gunakan transaksi Buyback LM/);
  await q('DELETE FROM items WHERE tx_id = $1', [lm]);
  assert.equal((await call('POST', `/api/tx/${lm}/jenis`, { jenis: 'jual', buybackLm: false })).status, 200);
  assert.equal(await label(lm), 'Jual Perhiasan');
  assert.equal((await call('POST', `/api/tx/${lm}/jenis`, { jenis: 'cek' })).status, 200);
  assert.equal((await loadTx(lm))!.buybackLm, null);
});
