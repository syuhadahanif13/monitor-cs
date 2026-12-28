// Integration test for the Cek Emas flow (jenis 'cek'): a finished check is 'dicek', gets a public
// result link, carries no price anywhere, stays out of Finance / Head Store, and shows up in the CRM
// API as a 'checked' visit.
//
// Needs a disposable Postgres. CI (or a local run) provides it via TEST_DATABASE_URL, e.g.:
//   docker run --rm -d --name re-test-db -e POSTGRES_USER=rajaemas -e POSTGRES_PASSWORD=rajaemas \
//     -e POSTGRES_DB=rajaemas_test -p 55432:5432 postgres:17-alpine
//   TEST_DATABASE_URL=postgres://rajaemas:rajaemas@localhost:55432/rajaemas_test npm test -w apps/server
// Without TEST_DATABASE_URL the database tests are skipped; the unit tests still run.
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { hargaItem, totalTx } from '@rajaemas/shared';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const PIN = '123456';

if (TEST_DATABASE_URL) {
  // Must be set before ./env.ts is imported: env reads process.env at import time.
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.PUBLIC_WEB_URL = 'http://test.local';
  process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
  // No outbound WhatsApp / AI calls from tests, whatever the developer's .env says.
  process.env.WA_DIAL_URL = '';
  process.env.WA_DIAL_PASSWORD = '';
  process.env.WA_WEBHOOK_URL = '';
  process.env.AI_API_KEY = '';
  process.env.API_CO_ID_KEY = '';
  process.env.IDV_API_KEY = '';
  process.env.BANK_API_CO_ID_KEY = '';
}

test('Cek Emas: hasil tanpa harga, tidak masuk Finance/Head Store, tercatat "checked" di CRM', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const Fastify = (await import('fastify')).default;
  const cors = (await import('@fastify/cors')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  const { crmRoutes } = await import('./crm.ts');

  await applySchema();

  const suffix = randomUUID().slice(0, 8);
  const branch = await one<{ id: string }>(
    `INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at)
     VALUES ($1, 'Cabang Uji Cek', 'Jl. Uji No. 1', 2000000, now()) RETURNING id`,
    [`TST-${suffix}`],
  );
  const counter = await one<{ id: string }>(
    `INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter Uji', $2, $3) RETURNING id`,
    [branch!.id, randomUUID(), randomUUID()],
  );
  const makeStaff = async (username: string, role: string, demo = false) =>
    one<{ id: string }>(
      `INSERT INTO staff (branch_id, nama, username, pin_hash, role, demo) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [branch!.id, username.toUpperCase(), username, hashPin(PIN), role, demo],
    );
  await makeStaff(`cs-${suffix}`, 'cs', true);
  await makeStaff(`admin-${suffix}`, 'superadmin');
  await makeStaff(`finance-${suffix}`, 'finance');
  await makeStaff(`headstore-${suffix}`, 'headstore');

  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await app.register(cors, { origin: true });
  await app.register(websocket);
  await app.register(routes);
  await app.register(crmRoutes, { prefix: '/api/crm/v1' });
  await app.ready();

  const login = async (username: string) => {
    const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username, pin: PIN } });
    assert.equal(r.statusCode, 200, r.body);
    return r.json().token as string;
  };
  const call = (token: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: Record<string, unknown>) => {
    const opts = { method, url, headers: { authorization: `Bearer ${token}` } } as const;
    return app.inject(payload === undefined ? opts : { ...opts, payload });
  };

  const cs = await login(`cs-${suffix}`);
  const admin = await login(`admin-${suffix}`);
  const finance = await login(`finance-${suffix}`);
  const headstore = await login(`headstore-${suffix}`);

  // Demo account: no KTP photo / Dukcapil / address needed, weight and XRF are filled by the server.
  // "Mulai transaksi" clicked twice at once: one transaction, both requests get it (MOM: one queue ticket, two transactions).
  const buat = (nik = '3201010101010001') =>
    call(cs, 'POST', `/api/counters/${counter!.id}/transactions`, {
      customer: { nama: 'Pelanggan Uji Cek', nik, hp: '081234567890' },
      ktpRef: '',
      jenis: 'cek',
    });
  const [created, kedua] = await Promise.all([buat(), buat()]);
  assert.equal(created.statusCode, 200, created.body);
  assert.equal(kedua.statusCode, 200, kedua.body);
  const txId = created.json().id as string;
  assert.equal(kedua.json().id, txId, 'klik ganda: transaksi yang sama');
  assert.equal((await one('SELECT count(*)::int AS n FROM transactions WHERE counter_id = $1', [counter!.id])).n, 1, 'hanya satu transaksi');
  const lain = await buat('3201010101010002');
  assert.equal(lain.statusCode, 400, 'pelanggan lain selama transaksi aktif');
  assert.match(lain.json().error, /transaksi aktif/);

  // Another CS of the branch does not see this running transaction (CS serve side by side, only devices are shared);
  // Head Store still does.
  const csLainId = (await makeStaff(`cs2-${suffix}`, 'cs'))!.id;
  const csLain = await login(`cs2-${suffix}`);
  assert.equal((await call(csLain, 'GET', `/api/tx/${txId}`)).statusCode, 403, 'CS lain tidak bisa membuka');
  assert.equal((await call(csLain, 'POST', `/api/tx/${txId}/items`, { jenis: 'Perhiasan', nama: 'x' })).statusCode, 403, 'CS lain tidak bisa mengubah');
  assert.equal((await call(headstore, 'GET', `/api/tx/${txId}`)).statusCode, 200, 'Head Store tetap bisa');
  const riwayatLain = (await call(csLain, 'GET', '/api/transactions')).json();
  assert.equal(JSON.stringify(riwayatLain).includes(txId), false, 'riwayat CS lain tanpa transaksi yang berjalan');
  assert.equal(JSON.stringify((await call(cs, 'GET', '/api/transactions')).json()).includes(txId), true, 'riwayat CS sendiri memuatnya');
  {
    const { room, publishTx } = await import('./realtime.ts');
    const { EventEmitter } = await import('node:events');
    const layar = (csId: string | null) => {
      const ws: any = new EventEmitter();
      ws.OPEN = 1;
      ws.readyState = 1;
      ws.sent = [] as any[];
      ws.send = (m: string) => ws.sent.push(JSON.parse(m));
      const k = { ws, kind: 'staff', sending: new Map(), cams: null, biner: false, csId } as any;
      room(counter!.id).clients.add(k);
      return k;
    };
    const lainL = layar(csLainId);
    const hsL = layar(null);
    await publishTx(counter!.id);
    const akhir = (k: any) => k.ws.sent.filter((m: any) => m.type === 'tx').at(-1);
    assert.equal(akhir(lainL).tx, null, 'konsol CS lain: transaksi tidak dikirim');
    assert.equal(akhir(lainL).dipakai?.nama, `CS-${suffix}`.toUpperCase(), 'konsol CS lain: tahu counter dipakai siapa');
    assert.equal(akhir(hsL).tx?.id, txId, 'Head Store melihat transaksinya');
    room(counter!.id).clients.delete(lainL);
    room(counter!.id).clients.delete(hsL);
  }

  const item = await call(cs, 'POST', `/api/tx/${txId}/items`, { jenis: 'Perhiasan', nama: 'Cincin uji' });
  assert.equal(item.statusCode, 200, item.body);
  const itemId = item.json().id as string;

  const filled = await call(cs, 'POST', `/api/items/${itemId}/demo-fill`, { phase: 'awal' });
  assert.equal(filled.statusCode, 200, filled.body);

  assert.equal((await call(cs, 'POST', `/api/tx/${txId}/step`, { step: 'cek' })).statusCode, 200);
  const done = await call(cs, 'POST', `/api/tx/${txId}/step`, { step: 'selesai' });
  assert.equal(done.statusCode, 200, done.body);

  const tx = (await call(cs, 'GET', `/api/tx/${txId}`)).json();
  assert.equal(tx.status, 'dicek');
  assert.equal(tx.step, 'selesai');
  assert.ok(tx.completedAt, 'completedAt terisi');
  assert.match(tx.hasilUrl, /^\/hasil\//);
  assert.equal(tx.notaUrl, null, 'Cek Emas tidak punya nota');
  assert.equal(tx.hargaMurni, 0);
  assert.equal(tx.hargaTabel, null);
  assert.equal(totalTx(tx, 'final'), 0);
  assert.equal(hargaItem(tx, tx.items[0], tx.items[0].awal).perGram, null);

  // Public result page: items and readings, never a price / total.
  const slug = String(tx.hasilUrl).split('/').pop();
  const hasil = await app.inject({ method: 'GET', url: `/api/public/hasil/${slug}` });
  assert.equal(hasil.statusCode, 200, hasil.body);
  const body = hasil.json();
  assert.equal(body.no, tx.no);
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].awal.berat, tx.items[0].awal.berat);
  for (const key of ['total', 'hargaMurni', 'hargaTabel']) assert.equal(key in body, false, `hasil tidak memuat ${key}`);

  // All documents in one page: same slug, the parts the transaction has (a check: the result, no nota).
  const berkas = await app.inject({ method: 'GET', url: `/api/public/berkas/${slug}` });
  assert.equal(berkas.statusCode, 200, berkas.body);
  const isi = berkas.json();
  assert.equal(isi.no, tx.no);
  assert.equal(isi.nota, null);
  assert.equal(isi.hasil, slug);
  assert.equal(isi.laporan.length, tx.items.filter((it: any) => it.awal.xrf.length || it.validasi.xrf.length).length);
  assert.deepEqual(isi.dokumen.map((d: any) => d.no), tx.documents.map((d: any) => d.no));
  for (const key of ['customer', 'items', 'total']) assert.equal(key in isi, false, `berkas tidak memuat ${key}`);
  assert.equal((await app.inject({ method: 'GET', url: `/api/public/berkas/${txId}.palsu` })).statusCode, 404);

  // Finance only lists transactions waiting for / after a payout.
  const fin = await call(finance, 'GET', '/api/finance/tx');
  assert.equal(fin.statusCode, 200, fin.body);
  assert.ok(!fin.json().rows.some((r: any) => r.id === txId), 'Cek Emas tidak masuk Finance');

  // Head Store validates sell transactions before payout; a check never reaches it.
  for (const tab of ['perlu', 'divalidasi', 'ditolak']) {
    const hs = await call(headstore, 'GET', `/api/headstore/tx?tab=${tab}`);
    assert.equal(hs.statusCode, 200, hs.body);
    assert.ok(!hs.json().rows.some((r: any) => r.id === txId), `Cek Emas tidak masuk Head Store (${tab})`);
  }

  // CRM API: the visit is a finished check with the public result link.
  const keyRes = await call(admin, 'POST', '/api/admin/api-keys', { name: 'Tes CRM Cek', branchOnly: true });
  assert.equal(keyRes.statusCode, 200, keyRes.body);
  const key = keyRes.json().key as string;
  const visits = await app.inject({
    method: 'GET',
    url: '/api/crm/v1/visits?type=cek&limit=100',
    headers: { authorization: `Bearer ${key}` },
  });
  assert.equal(visits.statusCode, 200, visits.body);
  const visit = visits.json().data.find((v: any) => v.id === txId);
  assert.ok(visit, 'kunjungan Cek Emas ada di CRM');
  assert.equal(visit.outcome, 'checked');
  assert.equal(visit.transaction_type, 'cek');
  assert.equal(visit.nota_url, null);
  assert.ok(visit.check_result_url.endsWith(tx.hasilUrl));
  assert.equal(visit.gold_price_per_gram, null);
  assert.equal(visit.totals.final_value, 0);
  assert.equal(visit.totals.nota_total, null);
  assert.equal(visit.totals.stamp_duty, 0, 'cek emas: tanpa biaya materai');

  // Jual: Rp12.000 e-meterai fee taken off the total paid to the seller (MOM: materai dipotong dari total nota),
  // only from a gold value of Rp5.000.000 (below it the letter needs no e-meterai).
  assert.equal((await call(cs, 'POST', `/api/counters/${counter!.id}/close`, {})).statusCode, 200);
  const jual = await buat('3201010101010003');
  assert.equal(jual.statusCode, 200, jual.body);
  const jualId = jual.json().id as string;
  // demo account: made as cek above, turned into a jual here (creating a jual is checked in simnik.test.ts)
  await one(`UPDATE transactions SET jenis = 'jual', biaya_meterai = 12000, harga_murni = 2000000 WHERE id = $1`, [jualId]);
  const it2 = await call(cs, 'POST', `/api/tx/${jualId}/items`, { jenis: 'Perhiasan', nama: 'Gelang uji' });
  assert.equal(it2.statusCode, 200, it2.body);
  assert.equal((await call(cs, 'POST', `/api/items/${it2.json().id}/demo-fill`, { phase: 'awal' })).statusCode, 200);
  const tj = (await call(cs, 'GET', `/api/tx/${jualId}`)).json();
  const { nilaiEmasTx } = await import('@rajaemas/shared');
  assert.equal(tj.biayaMeterai, 12_000);
  assert.ok(nilaiEmasTx(tj, 'final') > 12_000, 'nilai emas terisi');
  // below Rp5.000.000: no e-meterai, so no fee (demo-fill weighs at random: the price sets the side of the limit)
  await one(`UPDATE transactions SET harga_murni = 500000 WHERE id = $1`, [jualId]);
  const tjKecil = (await call(cs, 'GET', `/api/tx/${jualId}`)).json();
  assert.ok(nilaiEmasTx(tjKecil, 'final') < 5_000_000, 'nilai emas di bawah Rp5 juta');
  assert.equal(totalTx(tjKecil, 'final'), nilaiEmasTx(tjKecil, 'final'), 'di bawah Rp5 juta: tanpa potongan materai');
  // from Rp5.000.000: the fee is taken off
  await one(`UPDATE transactions SET harga_murni = 5000000 WHERE id = $1`, [jualId]);
  const tj5 = (await call(cs, 'GET', `/api/tx/${jualId}`)).json();
  assert.ok(nilaiEmasTx(tj5, 'final') >= 5_000_000, 'nilai emas Rp5 juta atau lebih');
  assert.equal(totalTx(tj5, 'final'), nilaiEmasTx(tj5, 'final') - 12_000, 'total = nilai emas − materai');
  assert.equal(totalTx({ ...tj5, items: [] }, 'final'), 0, 'tanpa barang: tidak minus');

  // Bank admin fee Rp6.500: payout to a non-BCA account, gold value under Rp20.000.000. Value is linear in harga_murni
  // here, so set it for about Rp10 juta and Rp30 juta.
  const { potonganTransfer, bankBca, bankGrupBca } = await import('@rajaemas/shared');
  const n5 = nilaiEmasTx(tj5, 'final');
  const hargaUntuk = (nilai: number) => Math.round((5_000_000 * nilai) / n5);
  await one(`UPDATE transactions SET biaya_transfer = 6500, harga_murni = $2 WHERE id = $1`, [jualId, hargaUntuk(10_000_000)]);
  const t10 = (await call(cs, 'GET', `/api/tx/${jualId}`)).json();
  assert.equal(t10.biayaTransfer, 6_500);
  const n10 = nilaiEmasTx(t10, 'final');
  assert.ok(n10 >= 5_000_000 && n10 < 20_000_000, 'nilai emas antara Rp5 juta dan Rp20 juta');
  const rek = (bank: string) => ({ bank, norek: '1234567890', atasNama: 'UJI' });
  assert.equal(totalTx({ ...t10, bank: rek('BRI') }, 'final'), n10 - 12_000 - 6_500, 'selain BCA: dipotong biaya admin');
  assert.equal(totalTx({ ...t10, bank: rek('Mandiri') }, 'final'), n10 - 18_500);
  assert.equal(totalTx({ ...t10, bank: rek('BCA') }, 'final'), n10 - 12_000, 'BCA: tanpa biaya admin');
  assert.equal(totalTx({ ...t10, bank: null }, 'final'), n10 - 12_000, 'tunai: tanpa biaya admin');
  assert.equal(potonganTransfer({ ...t10, bank: rek('BRI'), biayaTransfer: 0 }), 0, 'transaksi sebelum aturan: tanpa biaya admin');
  assert.equal(potonganTransfer({ ...t10, bank: rek('BRI'), jenis: 'beli' }), 0, 'beli: tanpa biaya admin');
  assert.ok(bankBca('BCA') && bankBca('Bank BCA') && bankBca(' bca ') && !bankBca('BCA Syariah') && !bankBca('BRI'));
  // blu (Bank Digital BCA) and BCA Syariah: Rp2.500, by name or by bank code
  for (const nama of ['BCA Syariah', 'Bank BCA Syariah', 'Blu', 'blu by BCA Digital', 'Bank Digital BCA', 'BCA Digital'])
    assert.equal(potonganTransfer({ ...t10, bank: rek(nama) }), 2_500, nama);
  assert.equal(potonganTransfer({ ...t10, bank: { ...rek('PT Bank X'), bankCode: 'bank_bca_syariah' } }), 2_500, 'kode bank BCA Syariah');
  assert.equal(totalTx({ ...t10, bank: rek('BCA Syariah') }, 'final'), n10 - 12_000 - 2_500);
  assert.equal(potonganTransfer({ ...t10, bank: rek('Blu'), biayaTransfer: 0 }), 0, 'transaksi sebelum aturan');
  assert.ok(!bankGrupBca('BRI') && !bankGrupBca('BCA') && !bankGrupBca('Bank Bluebird'));
  await one(`UPDATE transactions SET harga_murni = $2 WHERE id = $1`, [jualId, hargaUntuk(30_000_000)]);
  const t30 = (await call(cs, 'GET', `/api/tx/${jualId}`)).json();
  assert.ok(nilaiEmasTx(t30, 'final') >= 20_000_000);
  assert.equal(totalTx({ ...t30, bank: rek('BRI') }, 'final'), nilaiEmasTx(t30, 'final') - 12_000, 'Rp20 juta ke atas: tanpa biaya admin');
});
