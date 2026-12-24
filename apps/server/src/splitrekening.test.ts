// Jual: split pembayaran (dana dibagi ke dua rekening) sudah dihapus. Transaksi baru selalu satu rekening; transaksi
// lama yang sudah dibagi tetap dibayar Finance dengan bukti untuk tiap transfer. Needs TEST_DATABASE_URL (see cek.test.ts).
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

test('split pembayaran Jual dihapus, transaksi lama tetap bisa dibayar', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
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
  const branch = await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1, $2, 2000000) RETURNING id`, [`SP-${x}`, `Cabang Split ${x}`]);
  const token = randomUUID();
  const counter = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [branch.id, token, randomUUID()]);
  const akun = async (u: string, role: string) => {
    const s = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [branch.id, u.toUpperCase(), u, hashPin(PIN), role]);
    const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } });
    return { id: s.id as string, tok: r.json().token as string };
  };
  const cs = await akun(`cs-${x}`, 'cs');
  const fin = await akun(`fin-${x}`, 'finance');
  const call = async (tok: string | null, method: 'GET' | 'POST', url: string, payload?: object) => {
    const r = await app.inject({ method, url, headers: tok ? { authorization: `Bearer ${tok}` } : {}, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() };
  };

  // A sale at the approval letter: 20 g at 99% → Rp39.600.000 (legacy pricing: berat × kadar × harga murni).
  const tx = await one(
    `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, approved_at)
     VALUES ($1,$2,$3,$4,$5,2000000,'jual','tinjau','aktif', now()) RETURNING id`,
    [`SP/${x}`, branch.id, counter.id, cs.id, JSON.stringify({ nama: 'SITI UJI', nik: '3201010101010009', hp: '081234567890' })],
  );
  await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx.id, counter.id]);
  const item = await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code, awal_berat) VALUES ($1, 1, 'Lainnya', 'Batangan', $2, 20) RETURNING id`, [tx.id, `SP${x}`]);
  for (let i = 0; i < 3; i++)
    await q(`INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, measured_at, row_hash) VALUES ($1, $2, 'awal', 99, '[]', now(), $3)`, [counter.id, item.id, `sp${x}${i}`]);
  const TOTAL = 39_600_000;
  const lihat = async () => (await call(cs.tok, 'GET', `/api/tx/${tx.id}`)).body;

  // The CS endpoint is gone.
  assert.equal((await call(cs.tok, 'POST', `/api/tx/${tx.id}/split`, { jumlah1: 15_000_000 })).status, 404);

  // A split saved before the removal is ignored: the tablet asks for one account and clears it.
  await q('UPDATE transactions SET split_jumlah1 = 15000000 WHERE id = $1', [tx.id]);
  const ttd = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const ok = await call(null, 'POST', `/api/display/${token}/finalize`, {
    metode: 'transfer', bank: 'BCA', norek: '1234567088', bank2: 'MANDIRI', norek2: '1370012345678', signature: ttd, setuju: true,
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const v = await lihat();
  assert.equal(v.status, 'menunggu_validasi');
  assert.equal(v.bank.norek, '1234567088');
  assert.equal(v.bank2, null, 'rekening 2 tidak dipakai');
  assert.equal(v.split, null);
  const surat = await one(`SELECT content FROM documents WHERE tx_id = $1 AND kind = 'persetujuan'`, [tx.id]);
  assert.equal(surat.content.rekening.norek, '1234567088');
  assert.equal(surat.content.rekening.jumlah, undefined);
  assert.equal(surat.content.rekening_2, undefined);

  // An old split transaction (signed before the removal): Finance still uploads one proof per transfer.
  const rek2 = { bank: 'MANDIRI', norek: '1370012345678', atasNama: 'SITI UJI' };
  await q(
    `UPDATE transactions SET status = 'menunggu_pembayaran', step = 'pembayaran', hs_validated_at = now(), split_jumlah1 = 15000000, bank2 = $2 WHERE id = $1`,
    [tx.id, JSON.stringify(rek2)],
  );
  const baris = (await call(fin.tok, 'GET', '/api/finance/tx?status=menunggu_pembayaran')).body.rows.find((r: any) => r.id === tx.id);
  assert.equal(baris.bank2.norek, '1370012345678');
  assert.deepEqual(baris.split, { jumlah1: 15_000_000, pihak2: null });
  assert.equal((await call(fin.tok, 'POST', `/api/finance/tx/${tx.id}/paid`, { bukti: PNG })).status, 400, 'bukti transfer ke rekening 2 wajib');
  assert.equal((await call(fin.tok, 'POST', `/api/finance/tx/${tx.id}/paid`, { bukti: PNG, bukti2: PNG })).status, 200);
  const lunas = await lihat();
  assert.equal(lunas.status, 'lunas');
  assert.ok(lunas.paidProofUrl && lunas.paidProof2Url && lunas.paidProofUrl !== lunas.paidProof2Url);
  void TOTAL;
});
