// Superadmin switches e-meterai on/off in Pengaturan (table pengaturan, no restart). Off: no Rp12.000 materai fee on
// running jual transactions before the BAST signature. Database tests need TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const PIN = '123456';

if (TEST_DATABASE_URL) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.PUBLIC_WEB_URL = 'http://test.local';
  process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
  process.env.EZMETERAI_AKTIF = '1';
  for (const k of ['WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'IDV_API_KEY', 'BANK_API_CO_ID_KEY', 'EZMETERAI_API_KEY']) process.env[k] = '';
} else process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';

test('superadmin menyalakan dan mematikan e-meterai', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { env } = await import('./env.ts');
  const { muatPengaturan } = await import('./pengaturan.ts');
  const { loadTx } = await import('./txview.ts');
  const { potonganMeterai } = await import('@rajaemas/shared');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const { routes } = await import('./routes.ts');
  await applySchema();
  await q(`DELETE FROM pengaturan WHERE kunci = 'emeterai_aktif'`);
  await muatPengaturan();
  assert.equal(env.ezMeteraiAktif, true, 'tanpa pilihan superadmin: EZMETERAI_AKTIF');

  const suffix = randomUUID().slice(0, 8);
  const branch = await one(`INSERT INTO branches (kode, nama, alamat, harga_murni, harga_updated_at) VALUES ($1, 'Cabang Uji', 'Jl. Uji', 2000000, now()) RETURNING id`, [`PM-${suffix}`]);
  const staf = async (role: string) =>
    one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [branch.id, `${role.toUpperCase()} UJI`, `${role}-${suffix}`, hashPin(PIN), role]);
  const csRow = await staf('cs');
  await staf('superadmin');

  const app = Fastify({ logger: false });
  t.after(async () => {
    await q(`DELETE FROM pengaturan WHERE kunci = 'emeterai_aktif'`);
    await app.close();
    await pool.end();
  });
  await app.register(websocket);
  await app.register(routes);
  await app.ready();
  const login = async (u: string) => (await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } })).json().token as string;
  const cs = await login(`cs-${suffix}`);
  const sa = await login(`superadmin-${suffix}`);
  const ubah = async (tok: string, aktif: unknown) => {
    const r = await app.inject({ method: 'PUT', url: '/api/admin/meterai/aktif', headers: { authorization: `Bearer ${tok}` }, payload: { aktif } });
    return { status: r.statusCode, body: r.json() };
  };

  let n = 0;
  const counter = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'C1', $2, $3) RETURNING id`, [branch.id, randomUUID(), randomUUID()]);
  const jual = async (extra = '') => {
    const r = await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, biaya_meterai)
       VALUES ($1,$2,$3,$4,'{"nama":"PENJUAL UJI"}',2000000,'jual','cek','aktif',12000) RETURNING id`,
      [`PM/${suffix}/${++n}`, branch.id, counter.id, csRow.id],
    );
    if (extra) await q(`UPDATE transactions SET ${extra} WHERE id = $1`, [r.id]);
    await q(`INSERT INTO items (tx_id, no, jenis, nama, report_code, awal_berat) VALUES ($1, 1, 'Logam mulia', 'LM', $2, 5)`, [r.id, `PM${suffix}${n}`]);
    return r.id as string;
  };
  const biaya = async (id: string) => Number((await one('SELECT biaya_meterai FROM transactions WHERE id = $1', [id])).biaya_meterai);

  const berjalan = await jual();
  const sudahBast = await jual(`signature_path = 'ttd/uji.png', total = 9988000`);
  const kertas = await jual('meterai_kertas = true');
  const selesai = await jual(`status = 'selesai'`);

  assert.equal((await ubah(cs, false)).status, 403, 'hanya admin pusat');
  assert.equal((await ubah(sa, 'mati')).status, 400);

  // ---- matikan ----
  const mati = await ubah(sa, false);
  assert.equal(mati.status, 200, JSON.stringify(mati.body));
  assert.equal(env.ezMeteraiAktif, false);
  assert.equal(await biaya(berjalan), 0, 'transaksi berjalan sebelum TTD BAST tidak dipotong');
  assert.equal(await biaya(kertas), 0);
  assert.equal(await biaya(sudahBast), 12000, 'total sudah disimpan saat TTD BAST: tetap');
  assert.equal(await biaya(selesai), 12000, 'transaksi selesai tidak diubah');
  {
    const tx = (await loadTx(berjalan))!;
    assert.equal(potonganMeterai(tx, 'awal'), 0);
    assert.equal(tx.emeteraiMati, true);
  }
  const info = (await app.inject({ method: 'GET', url: '/api/admin/meterai', headers: { authorization: `Bearer ${sa}` } })).json();
  assert.equal(info.dimatikan, true);
  assert.equal(info.bisaUbah, true);
  assert.equal(info.diubah.oleh, 'SUPERADMIN UJI');
  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/meterai', headers: { authorization: `Bearer ${cs}` } })).statusCode, 403);
  const log = await one(`SELECT data FROM audit_log WHERE action = 'pengaturan.emeterai' ORDER BY id DESC LIMIT 1`);
  assert.equal(log.data.aktif, false);

  // another process reads the stored choice (also over EZMETERAI_AKTIF=1)
  env.ezMeteraiAktif = true;
  await muatPengaturan();
  assert.equal(env.ezMeteraiAktif, false);

  // ---- nyalakan lagi ----
  const nyala = await ubah(sa, true);
  assert.equal(nyala.status, 200, JSON.stringify(nyala.body));
  assert.equal(env.ezMeteraiAktif, true);
  assert.equal(await biaya(berjalan), 12000, 'biaya materai kembali');
  assert.equal(await biaya(kertas), 0, 'CS memilih kertas: tidak diubah');
  assert.equal(await biaya(sudahBast), 12000);
});
