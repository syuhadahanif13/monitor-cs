// Ubah status manual dari Riwayat: khusus admin pusat, status sesuai jenis, wajib alasan, kolom terkait ikut
// disesuaikan, dan nilai lama tersimpan di audit log. Needs TEST_DATABASE_URL (see cek.test.ts).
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

test('ubah status manual: khusus admin pusat, dengan alasan dan audit', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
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
  const b = await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1, $2, 2000000) RETURNING id`, [`SM-${x}`, `Cabang Status ${x}`]);
  const c = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [b.id, randomUUID(), randomUUID()]);
  const akun = async (u: string, role: string) => {
    const st = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [b.id, u.toUpperCase(), u, hashPin(PIN), role]);
    const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } });
    return { id: st.id as string, tok: r.json().token as string };
  };
  const pusat = await akun(`pusat-${x}`, 'superadmin');
  const admin = await akun(`admin-${x}`, 'admin');
  const fin = await akun(`fin-${x}`, 'finance');
  const cs = await akun(`cs-${x}`, 'cs');
  const ubah = async (tok: string, id: string, body: object) => {
    const r = await app.inject({ method: 'POST', url: `/api/admin/tx/${id}/status`, headers: { authorization: `Bearer ${tok}` }, payload: body });
    return { status: r.statusCode, body: r.json() };
  };
  const tx = async (jenis: string, step: string, status: string, extra = '') =>
    (
      await one(
        `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, total ${extra ? ', hs_validated_at, hs_validated_nama' : ''})
         VALUES ($1,$2,$3,$4,'{"nama":"SITI"}',2000000,$5,$6,$7,3000000 ${extra ? ", now(), 'HS'" : ''}) RETURNING id`,
        [`SM/${x}/${randomUUID().slice(0, 4)}`, b.id, c.id, cs.id, jenis, step, status],
      )
    ).id as string;
  const baris = (id: string) =>
    one('SELECT status, step, completed_at, paid_at, paid_by_nama, hs_validated_at, batal_alasan, batal_catatan, batal_oleh, batal_nama FROM transactions WHERE id = $1', [id]);

  const jual = await tx('jual', 'pembayaran', 'menunggu_pembayaran', 'hs');
  const alasan = 'Sudah ditransfer manual, bukti di grup Finance';

  // Only the admin pusat; other roles get 403.
  for (const who of [admin, fin, cs]) assert.equal((await ubah(who.tok, jual, { status: 'lunas', alasan })).status, 403);
  // Reason is required, the status must belong to the type, and must differ from the current one.
  assert.equal((await ubah(pusat.tok, jual, { status: 'lunas', alasan: 'ok' })).status, 400);
  assert.equal((await ubah(pusat.tok, jual, { status: 'dicek', alasan })).status, 400);
  assert.equal((await ubah(pusat.tok, jual, { status: 'dibayar', alasan })).status, 400);
  assert.equal((await ubah(pusat.tok, jual, { status: 'menunggu_pembayaran', alasan })).status, 400);
  assert.equal((await ubah(pusat.tok, randomUUID(), { status: 'lunas', alasan })).status, 404);

  // menunggu_pembayaran → lunas: finished now, paid now in the admin's name, the Head Store validation stays.
  const r1 = await ubah(pusat.tok, jual, { status: 'lunas', alasan });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  let row = await baris(jual);
  assert.equal(row.status, 'lunas');
  assert.equal(row.step, 'selesai');
  assert.ok(row.completed_at && row.paid_at);
  assert.equal(row.paid_by_nama, `PUSAT-${x.toUpperCase()} (admin pusat)`);
  assert.ok(row.hs_validated_at);
  const a1 = await one(`SELECT actor, data FROM audit_log WHERE tx_id = $1 AND action = 'tx.status_manual' ORDER BY at DESC LIMIT 1`, [jual]);
  assert.equal(a1.data.dari.status, 'menunggu_pembayaran');
  assert.equal(a1.data.ke.status, 'lunas');
  assert.equal(a1.data.alasan, alasan);
  assert.equal(a1.data.sebelumnya.paid_at, null);
  assert.ok(a1.data.sebelumnya.hs_validated_at);

  // Back to menunggu_validasi: payment and Head Store validation cleared, not finished, back at the Head Store step.
  assert.equal((await ubah(pusat.tok, jual, { status: 'menunggu_validasi', alasan: 'Salah klik, perlu divalidasi ulang' })).status, 200);
  row = await baris(jual);
  assert.equal(row.step, 'headstore');
  assert.equal(row.completed_at, null);
  assert.equal(row.paid_at, null);
  assert.equal(row.paid_by_nama, null);
  assert.equal(row.hs_validated_at, null);

  // batal: cancellation recorded as by the admin pusat with the reason; leaving batal clears it again.
  assert.equal((await ubah(pusat.tok, jual, { status: 'batal', alasan: 'Pelanggan membatalkan lewat telepon' })).status, 200);
  row = await baris(jual);
  assert.equal(row.status, 'batal');
  assert.ok(row.completed_at);
  assert.equal(row.batal_oleh, 'admin_pusat');
  assert.equal(row.batal_alasan, 'Dibatalkan admin pusat');
  assert.equal(row.batal_catatan, 'Pelanggan membatalkan lewat telepon');
  assert.equal(row.batal_nama, `PUSAT-${x.toUpperCase()}`);
  assert.equal((await ubah(pusat.tok, jual, { status: 'aktif', alasan: 'Dibuka lagi atas permintaan cabang' })).status, 200);
  row = await baris(jual);
  assert.equal(row.status, 'aktif');
  assert.equal(row.step, 'tinjau');
  assert.equal(row.batal_oleh, null);
  assert.equal(row.completed_at, null);

  // Beli: dibayar sits at serah terima; Cek: dicek finishes it.
  const beli = await tx('beli', 'pembayaran', 'menunggu_pembayaran');
  assert.equal((await ubah(pusat.tok, beli, { status: 'dibayar', alasan })).status, 200);
  row = await baris(beli);
  assert.equal(row.step, 'tanda_terima');
  assert.ok(row.paid_at);
  assert.equal(row.completed_at, null);
  const cek = await tx('cek', 'cek', 'aktif');
  assert.equal((await ubah(pusat.tok, cek, { status: 'lunas', alasan })).status, 400);
  assert.equal((await ubah(pusat.tok, cek, { status: 'dicek', alasan })).status, 200);
  assert.equal((await baris(cek)).step, 'selesai');

  // An invalidated transaction stays as it is.
  await q(`UPDATE transactions SET invalid_at = now(), invalid_alasan = 'uji' WHERE id = $1`, [beli]);
  assert.equal((await ubah(pusat.tok, beli, { status: 'lunas', alasan })).status, 400);

  // The history shows the new status.
  const riwayat = (await app.inject({ method: 'GET', url: `/api/transactions?branch=${b.id}`, headers: { authorization: `Bearer ${pusat.tok}` } })).json() as any[];
  assert.equal(riwayat.find((r) => r.id === cek)?.status, 'dicek');
});
