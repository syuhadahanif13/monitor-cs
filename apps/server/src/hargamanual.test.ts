// Harga manual store: CS / Head Store change a buy price (Jual) or an LM sell price (Beli) for their own store only.
// The manual price holds until the center changes that product's price, new transactions freeze it, every change
// is audited. Prices come from a fake api-harga and a fake price sheet. Database part needs TEST_DATABASE_URL.
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import type { HargaJual, PriceTable } from '@rajaemas/shared';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const PIN = '123456';

// ---- Fake api-harga (JSON) and price sheet (CSV); prices can be changed by the test
const pusat = { k24: 2_400_000, k23: 2_200_000, antam: 2_300_000, lmb1: 2_600_000, lmb5: 12_500_000 };
const fake = http.createServer((req, res) => {
  if (req.url === '/harga')
    return res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        diperbarui: new Date().toISOString(),
        sumber: 'uji',
        tabel: {
          karat: { wilayah: [{ id: 'W1', nama: 'Wilayah Uji', harga: [{ produk: 'K24*', harga: pusat.k24 }, { produk: 'K23', harga: pusat.k23 }] }] },
          'kami-beli': { wilayah: [{ id: 'B1', nama: 'Wilayah Uji', harga: [{ produk: 'LM ANTAM BARU', harga: pusat.antam, karat: 'K24' }] }] },
        },
      }),
    );
  if (req.url === '/sheet.csv')
    return res.writeHead(200, { 'content-type': 'text/csv' }).end(`SKU,Product,Weight,Sell price\nLMB-1,LM Raja Emas,1,${pusat.lmb1}\nLMB-5,LM Raja Emas,5,${pusat.lmb5}\n`);
  res.writeHead(404).end();
});
await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${(fake.address() as any).port}`;
process.env.HARGA_API_URL = base;
process.env.HARGA_JUAL_CSV_URL = `${base}/sheet.csv`;
process.env.DATABASE_URL = TEST_DATABASE_URL ?? 'postgres://tidak-dipakai@127.0.0.1:1/x';
process.env.APP_SECRET = 'test-secret';
process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
for (const k of ['WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'IDV_API_KEY', 'BANK_API_CO_ID_KEY', 'EZMETERAI_API_KEY', 'ANTRIAN_WEBHOOK_URL', 'S3_BUCKET', 'S3_ENDPOINT']) process.env[k] = '';

test.after(async () => {
  fake.close();
  if (TEST_DATABASE_URL) await (await import('./db.ts')).pool.end();
});

test('harga manual diterapkan selama harga pusat produk itu belum berubah (tanpa database)', async () => {
  const { terapkanTabel, terapkanJual } = await import('./hargamanual.ts');
  const t: PriceTable = {
    sumber: 'uji', diperbarui: '', diambil: '', wilayahKarat: { id: 'W1', nama: 'W' }, wilayahBeli: { id: 'B1', nama: 'B' },
    karat: { 'K24*': 100, K23: 90 }, lm: { 'LM ANTAM BARU': 95 },
  };
  const at = new Date('2026-12-28T03:00:00Z');
  const rows = [
    { tabel: 'karat' as const, produk: 'K24*', harga: 110, harga_pusat: 100, oleh: 'ANI', at },
    { tabel: 'karat' as const, produk: 'K23', harga: 99, harga_pusat: 80, oleh: 'ANI', at }, // center changed since: ignored
    { tabel: 'lm' as const, produk: 'LM ANTAM BARU', harga: 97, harga_pusat: 95, oleh: 'HS', at },
  ];
  const r = terapkanTabel(t, rows)!;
  assert.deepEqual(r.karat, { 'K24*': 110, K23: 90 });
  assert.equal(r.lm['LM ANTAM BARU'], 97);
  assert.deepEqual(r.manual?.karat, { 'K24*': { pusat: 100, oleh: 'ANI', at: at.toISOString() } });
  assert.equal(t.karat['K24*'], 100, 'tabel pusat tidak diubah');
  assert.equal(terapkanTabel(t, []), t);

  const hj: HargaJual = { sumber: 'uji', diambil: '', produk: [{ sku: 'LMB-1', nama: 'LM 1 gr', berat: 1, harga: 200 }, { sku: 'LMB-5', nama: 'LM 5 gr', berat: 5, harga: 900 }] };
  const j = terapkanJual(hj, [
    { tabel: 'jual', produk: 'LMB-1', harga: 210, harga_pusat: 200, oleh: 'ANI', at },
    { tabel: 'jual', produk: 'LMB-5', harga: 950, harga_pusat: 850, oleh: 'ANI', at },
  ])!;
  assert.equal(j.produk[0].harga, 210);
  assert.equal(j.produk[0].manual?.pusat, 200);
  assert.equal(j.produk[1].harga, 900, 'pusat sudah berubah: harga pusat');
  assert.equal(j.produk[1].manual, undefined);
});

test('CS dan Head Store mengubah harga Jual dan Beli LM untuk store-nya saja', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { refreshHarga } = await import('./harga.ts');
  const { refreshHargaJual } = await import('./hargajual.ts');
  const { routes } = await import('./routes.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  await applySchema();
  assert.equal(await refreshHarga(), true);
  assert.equal(await refreshHargaJual(), true);
  const app = Fastify({ logger: false });
  t.after(() => app.close());
  await app.register(websocket);
  await app.register(routes);
  await app.ready();

  const x = randomUUID().slice(0, 8);
  const cabang = async (n: string) =>
    (await one(`INSERT INTO branches (kode, nama, harga_murni, harga_wilayah_karat, harga_wilayah_beli) VALUES ($1,$2,$3,'W1','B1') RETURNING id`, [`HM${n}${x}`, `Cabang ${n} ${x}`, pusat.k24])).id as string;
  const A = await cabang('A');
  const B = await cabang('B');
  t.after(() => q('DELETE FROM harga_manual WHERE branch_id = ANY($1::uuid[])', [[A, B]]));
  const counterA = (await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1,'Counter 1',$2,$3) RETURNING id`, [A, randomUUID(), randomUUID()])).id as string;
  const akun = async (branch: string, u: string, role: string, demo = false) => {
    await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role, demo) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [branch, u.toUpperCase(), u, hashPin(PIN), role, demo]);
    return (await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } })).json().token as string;
  };
  const cs = await akun(A, `hma-${x}`, 'cs', true);
  const hs = await akun(A, `hmh-${x}`, 'headstore');
  const fin = await akun(A, `hmf-${x}`, 'finance');
  const chk = await akun(A, `hmc-${x}`, 'checker');
  const csB = await akun(B, `hmb-${x}`, 'cs');
  const call = (tok: string, method: 'GET' | 'PUT' | 'POST', url: string, payload?: unknown) =>
    app.inject({ method, url, payload: payload as object, headers: { authorization: `Bearer ${tok}` } });
  const ubah = (tok: string, tabel: string, produk: string, harga: number | null) => call(tok, 'PUT', '/api/branch/harga-manual', { tabel, produk, harga });
  const tabelMe = async (tok: string) => (await call(tok, 'GET', '/api/me')).json().branch.hargaTabel as PriceTable;
  const lm = async (tok: string) => ((await call(tok, 'GET', '/api/branch/harga-lm')).json().hargaJual as HargaJual).produk;
  const auditTerakhir = (action: string, produk: string) =>
    one(`SELECT actor, data FROM audit_log WHERE action = $1 AND data->>'branchId' = $2 AND data->>'produk' = $3 ORDER BY id DESC LIMIT 1`, [action, A, produk]);

  // only store roles; Finance / checker cannot
  assert.equal((await ubah(fin, 'karat', 'K24*', 2_500_000)).statusCode, 403);
  assert.equal((await ubah(chk, 'karat', 'K24*', 2_500_000)).statusCode, 403);
  // a product the center does not list, a digit too many
  assert.equal((await ubah(cs, 'karat', 'K99', 2_500_000)).statusCode, 400);
  assert.match((await ubah(cs, 'karat', 'K24*', 25_000_000)).json().error, /terlalu jauh/);

  // CS changes K24* (Jual) for store A
  const r = await ubah(cs, 'karat', 'K24*', 2_450_000);
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json(), { ok: true, harga: 2_450_000, pusat: pusat.k24, manual: true });
  const a = await tabelMe(cs);
  assert.equal(a.karat['K24*'], 2_450_000);
  assert.equal(a.manual?.karat?.['K24*']?.pusat, pusat.k24);
  assert.equal(a.karat.K23, pusat.k23, 'produk lain tetap harga pusat');
  assert.equal((await tabelMe(csB)).karat['K24*'], pusat.k24, 'store lain tetap harga pusat');
  assert.equal(Number((await one('SELECT harga_murni FROM branches WHERE id = $1', [A])).harga_murni), 2_450_000, 'harga murni cabang (CRM, bar konsol) ikut');
  assert.equal(Number((await one('SELECT harga_murni FROM branches WHERE id = $1', [B])).harga_murni), pusat.k24);
  const au = await auditTerakhir('harga.manual', 'K24*');
  assert.equal(au.actor, `HMA-${x}`.toUpperCase());
  assert.deepEqual([au.data.role, au.data.tabel, au.data.dari, au.data.ke, au.data.pusat], ['cs', 'karat', pusat.k24, 2_450_000, pusat.k24]);

  // Head Store changes it again (old value = the manual one) and an LM Kami Beli price
  assert.equal((await ubah(hs, 'karat', 'K24*', 2_420_000)).statusCode, 200);
  const au2 = await auditTerakhir('harga.manual', 'K24*');
  assert.deepEqual([au2.data.role, au2.data.dari, au2.data.ke], ['headstore', 2_450_000, 2_420_000]);
  assert.equal((await ubah(hs, 'lm', 'LM ANTAM BARU', 2_310_000)).statusCode, 200);

  // Head Store changes an LM sell price (Beli) for store A
  assert.equal((await ubah(hs, 'jual', 'LMB-1', 2_650_000)).statusCode, 200);
  const p1 = (await lm(cs)).find((p) => p.sku === 'LMB-1')!;
  assert.equal(p1.harga, 2_650_000);
  assert.equal(p1.manual?.oleh, `HMH-${x}`.toUpperCase());
  assert.equal((await lm(csB)).find((p) => p.sku === 'LMB-1')!.harga, pusat.lmb1, 'store lain tetap harga pusat');
  // a CS of store B cannot reach store A: its change only lands on B
  assert.equal((await ubah(csB, 'jual', 'LMB-5', 12_000_000)).statusCode, 200);
  assert.equal((await lm(cs)).find((p) => p.sku === 'LMB-5')!.harga, pusat.lmb5);

  // new transactions freeze the store's prices
  const mulai = async (jenis: string) => {
    const res = await call(cs, 'POST', `/api/counters/${counterA}/transactions`, { customer: { nama: 'Pelanggan Harga', nik: '3201010101010009', hp: '081234567890' }, ktpRef: '', jenis });
    assert.equal(res.statusCode, 200, res.body);
    const id = res.json().id as string;
    const tx = await one('SELECT harga_murni, harga_tabel, harga_jual FROM transactions WHERE id = $1', [id]);
    await q(`UPDATE transactions SET status = 'batal' WHERE id = $1`, [id]);
    await q('UPDATE counters SET active_tx_id = NULL WHERE id = $1', [counterA]);
    return tx;
  };
  const jual = await mulai('jual');
  assert.equal(Number(jual.harga_murni), 2_420_000);
  assert.equal(jual.harga_tabel.karat['K24*'], 2_420_000);
  assert.equal(jual.harga_tabel.lm['LM ANTAM BARU'], 2_310_000);
  const beli = await mulai('beli');
  assert.equal(beli.harga_jual.produk.find((p: any) => p.sku === 'LMB-1').harga, 2_650_000);

  // back to the central price by hand: audited, row gone
  assert.deepEqual((await ubah(hs, 'lm', 'LM ANTAM BARU', null)).json(), { ok: true, harga: pusat.antam, pusat: pusat.antam, manual: false });
  assert.equal((await tabelMe(cs)).lm['LM ANTAM BARU'], pusat.antam);
  const rs = await auditTerakhir('harga.manual.reset', 'LM ANTAM BARU');
  assert.deepEqual([rs.data.dari, rs.data.ke], [2_310_000, pusat.antam]);

  // the center changes K24* and LMB-1: the store's manual prices end, the new central prices are used
  pusat.k24 = 2_430_000;
  pusat.lmb1 = 2_620_000;
  assert.equal(await refreshHarga(), true);
  assert.equal(await refreshHargaJual(), true);
  const baru = await tabelMe(cs);
  assert.equal(baru.karat['K24*'], 2_430_000);
  assert.equal(baru.manual?.karat?.['K24*'], undefined);
  assert.equal(Number((await one('SELECT harga_murni FROM branches WHERE id = $1', [A])).harga_murni), 2_430_000);
  assert.equal((await lm(cs)).find((p) => p.sku === 'LMB-1')!.harga, 2_620_000);
  const habis = await auditTerakhir('harga.manual.berakhir', 'K24*');
  assert.deepEqual([habis.actor, habis.data.manual, habis.data.pusatBaru], ['sistem', 2_420_000, 2_430_000]);
  assert.ok(await auditTerakhir('harga.manual.berakhir', 'LMB-1'));
  assert.equal((await one(`SELECT count(*)::int AS n FROM harga_manual WHERE branch_id = $1`, [A])).n, 0);
  // the unchanged LMB-5 at store B keeps its manual price
  assert.equal((await lm(csB)).find((p) => p.sku === 'LMB-5')!.harga, 12_000_000);
});
