// Gold tracked per item, surat mutasi, Checker dashboard, Pusat signature on the nota. Needs TEST_DATABASE_URL (see cek.test.ts).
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
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('mutasi & pelacakan per barang', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q, pool } = await import('./db.ts');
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
  const cabang = async (n: string) => (await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1,$2,2000000) RETURNING id`, [`MU${n}${x}`, `Cabang ${n} ${x}`])).id as string;
  const A = await cabang('A');
  const B = await cabang('B');
  const akun = async (branch: string, u: string, role: string) => {
    await q(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5)`, [branch, u.toUpperCase(), u, hashPin(PIN), role]);
    return (await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } })).json().token as string;
  };
  const ckA = await akun(A, `cka-${x}`, 'checker');
  const ckB = await akun(B, `ckb-${x}`, 'checker');
  const csA = await akun(A, `csa-${x}`, 'cs');
  const pusat = await akun(A, `pst-${x}`, 'superadmin');
  const call = async (tok: string, method: 'GET' | 'POST', url: string, payload?: object) => {
    const r = await app.inject({ method, url, headers: { authorization: `Bearer ${tok}` }, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() };
  };

  // A bought transaction (lunas) with three items, and one still being checked.
  const counter = (await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1,'Counter 1',$2,$3) RETURNING id`, [A, randomUUID(), randomUUID()])).id;
  const cs = (await one(`SELECT id FROM staff WHERE username = $1`, [`csa-${x}`])).id;
  const tx = async (status: string, no: string, hs = false) =>
    (
      await one(
        `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, total, hs_validated_at, hs_validated_nama, completed_at)
         VALUES ($1,$2,$3,$4,'{"nama":"UJI"}',2000000,'jual','selesai',$5,3000000,CASE WHEN $6 THEN now() END,'HS UJI', now()) RETURNING id`,
        // the database clock, like created_at: a test machine's clock may differ from the database's
        [no, A, counter, cs, status, hs],
      )
    ).id as string;
  const lunas = await tx('lunas', `MU/1/${x}`, true);
  const aktif = await tx('aktif', `MU/2/${x}`);
  const item = async (txId: string, no: number, berat: number) =>
    (await one(`INSERT INTO items (tx_id, no, report_code, awal_berat) VALUES ($1,$2,$3,$4) RETURNING id`, [txId, no, `MU-${x}-${txId.slice(0, 4)}-${no}`, berat])).id as string;
  const i1 = await item(lunas, 1, 5.5);
  const i2 = await item(lunas, 2, 3.25);
  const i3 = await item(lunas, 3, 1);
  await item(aktif, 1, 2);

  // ---- stock & dashboard ----
  assert.equal((await call(csA, 'GET', '/api/mutasi/stok')).status, 403, 'CS tidak mengelola stok');
  const stok = (await call(ckA, 'GET', '/api/mutasi/stok')).body as any[];
  assert.deepEqual(stok.map((r) => r.id).sort(), [i1, i2, i3].sort());
  assert.ok(stok.every((r) => r.kode), 'kode barang diberikan');
  assert.equal(stok.find((r) => r.id === i1).berat, 5.5);
  const dash = (await call(ckA, 'GET', '/api/checker/dashboard?hari=7')).body;
  assert.deepEqual(dash.antrean.map((r: any) => r.no), [`MU/2/${x}`]);
  assert.equal(dash.perHari[0].dibeli, 1);
  assert.equal(dash.perHari[0].item, 4);
  assert.equal(dash.perHari[0].berat, 9.75);
  assert.equal(dash.posisi.find((p: any) => p.posisi === 'stok').n, 3);
  assert.equal((await call(ckB, 'GET', '/api/checker/dashboard')).body.posisi.length, 0, 'cabang lain terpisah');
  assert.ok((await call(pusat, 'GET', '/api/checker/dashboard')).body.perCabang.some((c: any) => c.id === A), 'admin pusat: semua cabang');
  // Day list and transaction detail (no seller identity / bank for the Checker).
  const hariIni = dash.perHari[0].hari;
  const sehari = (await call(ckA, 'GET', `/api/checker/transaksi?hari=${hariIni}`)).body as any[];
  assert.deepEqual(sehari.map((r) => r.no).sort(), [`MU/1/${x}`, `MU/2/${x}`]);
  assert.equal(sehari.find((r) => r.id === lunas).item, 3);
  assert.equal((await call(ckB, 'GET', `/api/checker/transaksi?hari=${hariIni}`)).body.length, 0);
  assert.equal((await call(csA, 'GET', `/api/checker/transaksi?hari=${hariIni}`)).status, 403);
  const det = await call(ckA, 'GET', `/api/checker/tx/${lunas}`);
  assert.equal(det.status, 200, JSON.stringify(det.body));
  assert.equal(det.body.items.length, 3);
  assert.ok(det.body.items.every((it: any) => it.kodeBarang && it.posisi === 'stok'));
  assert.deepEqual(det.body.customer, { nama: 'UJI' });
  assert.equal(det.body.bank, null);
  assert.equal((await call(ckB, 'GET', `/api/checker/tx/${lunas}`)).status, 404, 'cabang lain');
  assert.equal((await call(pusat, 'GET', `/api/checker/tx/${lunas}`)).status, 200);

  // ---- send ----
  assert.equal((await call(ckA, 'POST', '/api/mutasi', { ke: A, itemIds: [i1] })).status, 400, 'tujuan cabang sendiri');
  assert.equal((await call(ckB, 'POST', '/api/mutasi', { ke: A, itemIds: [i1] })).status, 400, 'barang cabang lain');
  const m = await call(ckA, 'POST', '/api/mutasi', { ke: B, itemIds: [i1, i2], catatan: 'Kirim ke B' });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  assert.match(m.body.no, new RegExp(`^MT-MUA${x.toUpperCase()}-\\d{6}-001$`));
  assert.equal(m.body.status, 'dikirim');
  assert.equal((await call(ckA, 'POST', '/api/mutasi', { ke: B, itemIds: [i1] })).status, 400, 'sudah dikirim');
  assert.deepEqual(((await call(ckA, 'GET', '/api/mutasi/stok')).body as any[]).map((r) => r.id), [i3]);
  assert.equal((await call(ckB, 'GET', '/api/checker/dashboard')).body.mutasiMasuk, 1);
  // Public letter (QR): no customer data, items listed.
  const pub = (await app.inject({ url: `/api/public/mutasi/${m.body.url.split('/').pop()}` })).json();
  assert.equal(pub.items.length, 2);
  assert.ok(!JSON.stringify(pub).includes('UJI"') && !('dibuat_id' in pub));
  assert.equal((await app.inject({ url: `/api/public/mutasi/${m.body.id}.palsu` })).statusCode, 404);

  // ---- receive: only the receiving branch, every item checked ----
  assert.equal((await call(ckA, 'POST', `/api/mutasi/${m.body.id}/terima`, { items: [] })).status, 403);
  assert.equal((await call(ckB, 'POST', `/api/mutasi/${m.body.id}/terima`, { items: [{ id: i1, diterima: true }] })).status, 400);
  assert.equal((await call(ckB, 'POST', `/api/mutasi/${m.body.id}/terima`, { items: [{ id: i1, diterima: true }, { id: i2, diterima: false }] })).status, 400, 'alasan wajib');
  const terima = await call(ckB, 'POST', `/api/mutasi/${m.body.id}/terima`, {
    items: [{ id: i1, diterima: true, berat: 5.49 }, { id: i2, diterima: false, catatan: 'Tidak ada di paket' }],
  });
  assert.equal(terima.status, 200, JSON.stringify(terima.body));
  assert.equal(terima.body.status, 'diterima_sebagian');
  // Receiving branch's dashboard: the letter with its re-weighed difference and the missing item.
  const pen = (await call(ckB, 'GET', '/api/checker/dashboard')).body;
  assert.equal(pen.mutasiMasuk, 0);
  assert.equal(pen.penerimaan.length, 1);
  assert.equal(pen.penerimaan[0].n_diterima, 1);
  assert.equal(pen.penerimaan[0].n_tidak, 1);
  assert.equal(pen.penerimaan[0].berat, 8.75);
  assert.equal(pen.penerimaan[0].berat_terima, 5.49);
  assert.ok(Math.abs(pen.penerimaan[0].selisih + 0.01) < 1e-9);
  assert.equal((await call(ckA, 'GET', '/api/checker/dashboard')).body.penerimaan.length, 0, 'pengirim tidak melihatnya sebagai penerimaan');
  assert.deepEqual(((await call(ckB, 'GET', '/api/mutasi/stok')).body as any[]).map((r) => r.id), [i1]);
  assert.equal((await call(ckB, 'POST', `/api/mutasi/${m.body.id}/batal`, { alasan: 'terlambat' })).status, 403);
  assert.equal((await call(ckA, 'POST', `/api/mutasi/${m.body.id}/batal`, { alasan: 'terlambat' })).status, 400, 'sudah diterima');

  // ---- tracking ----
  const lacak = (await call(ckB, 'GET', `/api/items/${i1}/lacak`)).body;
  assert.equal(lacak.posisi, 'stok');
  assert.equal(lacak.lokasi, `Cabang B ${x}`);
  assert.deepEqual(
    lacak.riwayat.map((e: any) => e.judul),
    ['Diterima dan diperiksa di counter', 'Divalidasi Head Store', 'dikirim', 'stok'],
  );
  assert.equal((await call(ckA, 'GET', `/api/items/${i1}/lacak`)).status, 200, 'cabang asal tetap bisa melacak');
  const ckC = await akun(await cabang('C'), `ckc-${x}`, 'checker');
  assert.equal((await call(ckC, 'GET', `/api/items/${i1}/lacak`)).status, 404);

  // ---- final destination; a problem item found again ----
  assert.equal((await call(ckB, 'POST', `/api/items/${i1}/posisi`, { posisi: 'dilebur', catatan: 'Lebur batch 1' })).status, 200);
  assert.equal((await call(ckB, 'POST', `/api/items/${i1}/posisi`, { posisi: 'dijual', catatan: 'x' })).status, 400);
  assert.equal((await call(ckB, 'POST', `/api/items/${i2}/posisi`, { posisi: 'stok', catatan: 'Ditemukan di brankas' })).status, 200);

  // ---- cancel before receipt: back in the sender's stock ----
  const m2 = await call(ckA, 'POST', '/api/mutasi', { ke: B, itemIds: [i3] });
  assert.equal((await call(ckA, 'POST', `/api/mutasi/${m2.body.id}/batal`, { alasan: 'Salah tujuan' })).body.status, 'batal');
  assert.deepEqual(((await call(ckA, 'GET', '/api/mutasi/stok')).body as any[]).map((r) => r.id), [i3]);
  const daftar = (await call(ckA, 'GET', '/api/mutasi?arah=keluar')).body as any[];
  assert.deepEqual(daftar.map((r) => r.status), ['batal', 'diterima_sebagian']);
  assert.equal(daftar[1].n, 2);
  assert.equal(daftar[1].n_diterima, 1);

  // ---- Gudang: a destination, not a shop; a roving checker goes there to receive ----
  const gudang = (await one(`SELECT id FROM branches WHERE gudang`)).id as string;
  const tujuan = (await call(ckA, 'GET', '/api/mutasi/cabang')).body as any[];
  assert.equal(tujuan[0].id, gudang, 'Gudang paling atas di tujuan mutasi');
  assert.equal(tujuan[0].gudang, true);
  const mg = await call(ckA, 'POST', '/api/mutasi', { ke: gudang, itemIds: [i3] });
  assert.equal(mg.status, 200);
  const ckG0 = await akun(B, `ckg-${x}`, 'checker');
  const pilihan = (await call(ckG0, 'GET', '/api/admin/branches')).body.branches as any[];
  assert.equal(pilihan[0].id, gudang, 'checker bisa bertugas di Gudang');
  const ckG = (await call(ckG0, 'POST', '/api/admin/branch', { branchId: gudang })).body.token as string;
  assert.ok(((await call(ckG, 'GET', '/api/mutasi?arah=masuk')).body as any[]).some((r) => r.id === mg.body.id));
  assert.equal((await call(ckG, 'POST', `/api/mutasi/${mg.body.id}/terima`, { items: [{ id: i3, diterima: true }] })).body.status, 'diterima');
  // Gudang is one place for every run on this database: only this run's item counts
  assert.ok(((await call(ckG, 'GET', '/api/mutasi/stok')).body as any[]).some((r) => r.id === i3), 'stok di Gudang');
  assert.ok(!((await call(pusat, 'GET', '/api/admin/promo')).body.cabang as any[]).some((c) => c.id === gudang), 'Gudang bukan cabang toko');

  // ---- Pusat signs the nota after the Head Store ----
  const fin = await akun(A, `fin-${x}`, 'finance');
  assert.equal((await call(fin, 'POST', `/api/finance/tx/${aktif}/ttd-pusat`, { ttd: PNG })).status, 400, 'belum divalidasi');
  assert.equal((await call(ckA, 'POST', `/api/finance/tx/${lunas}/ttd-pusat`, { ttd: PNG })).status, 403);
  assert.equal((await call(fin, 'POST', `/api/finance/tx/${lunas}/ttd-pusat`, { ttd: PNG })).status, 200);
  assert.equal((await call(pusat, 'POST', `/api/finance/tx/${lunas}/ttd-pusat`, { ttd: PNG })).status, 400, 'sekali saja');
  const nota = (await call(csA, 'GET', `/api/tx/${lunas}`)).body;
  assert.equal(nota.ttdPusat.nama, `FIN-${x}`.toUpperCase());
});
