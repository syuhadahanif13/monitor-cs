// Jual: biaya admin bank Rp6.500 dipotong bila dana ditransfer ke rekening selain BCA (blu dan BCA Syariah Rp2.500) dan
// nilai emas di bawah Rp20.000.000; tunai, BCA, dan Rp20 juta ke atas tanpa potongan. Needs TEST_DATABASE_URL (see cek.test.ts).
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

test('biaya admin transfer selain BCA di bawah Rp20 juta', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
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
  const branch = await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1, $2, 2000000) RETURNING id`, [`BT-${x}`, `Cabang Biaya ${x}`]);
  const cs = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,'cs') RETURNING id`, [branch.id, `CS ${x}`, `bt-${x}`, hashPin(PIN)]);
  const ttd = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  // A sale at the approval letter, legacy pricing (berat × kadar × harga murni): 4 g at 99% → Rp7.920.000.
  let n = 0;
  const jual = async (gram: number) => {
    const token = randomUUID();
    const c = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, $2, $3, $4) RETURNING id`, [branch.id, `Counter ${++n}`, token, randomUUID()]);
    const tx = await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, approved_at, biaya_meterai, biaya_transfer)
       VALUES ($1,$2,$3,$4,$5,2000000,'jual','tinjau','aktif', now(), 12000, 6500) RETURNING id`,
      [`BT/${n}/${x}`, branch.id, c.id, cs.id, JSON.stringify({ nama: 'SITI UJI', nik: '3201010101010009', hp: '081234567890' })],
    );
    await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx.id, c.id]);
    const item = await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code, awal_berat) VALUES ($1, 1, 'Lainnya', 'Batangan', $2, $3) RETURNING id`, [tx.id, `BT${x}${n}`, gram]);
    for (let i = 0; i < 3; i++)
      await q(`INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, measured_at, row_hash) VALUES ($1, $2, 'awal', 99, '[]', now(), $3)`, [c.id, item.id, `bt${x}${n}${i}`]);
    return { id: tx.id as string, token };
  };
  const tandatangan = async (token: string, body: object) => {
    const r = await app.inject({ method: 'POST', url: `/api/display/${token}/finalize`, payload: { signature: ttd, setuju: true, ...body } });
    assert.equal(r.statusCode, 200, r.body);
  };
  const hasil = async (id: string) => {
    const t = await one('SELECT total FROM transactions WHERE id = $1', [id]);
    const d = await one(`SELECT content FROM documents WHERE tx_id = $1 AND kind = 'persetujuan'`, [id]);
    return { total: Number(t.total), surat: d.content };
  };

  // Under Rp10 juta (4 g → Rp7.920.000) a sale is paid in cash only: transfer is refused.
  const z = await jual(4);
  const tolak = await app.inject({ method: 'POST', url: `/api/display/${z.token}/finalize`, payload: { signature: ttd, setuju: true, metode: 'transfer', bank: 'BRI', norek: '1234567088' } });
  assert.equal(tolak.statusCode, 400, tolak.body);
  assert.match(tolak.json().error, /dibayar tunai/);

  // Non-BCA under Rp20 juta (6 g → Rp11.880.000): e-meterai fee and the Rp6.500 bank admin fee come off what Finance pays.
  const a = await jual(6);
  await tandatangan(a.token, { metode: 'transfer', bank: 'BRI', norek: '1234567088' });
  const ha = await hasil(a.id);
  assert.equal(ha.total, 11_880_000 - 12_000 - 6_500);
  assert.equal(ha.surat.nilai_emas, 11_880_000);
  assert.equal(ha.surat.biaya_meterai, 12_000);
  assert.equal(ha.surat.biaya_transfer, 6_500);
  assert.equal(ha.surat.total, ha.total);

  // BCA: no admin fee.
  const b = await jual(6);
  await tandatangan(b.token, { metode: 'transfer', bank: 'BCA', norek: '1234567089' });
  const hb = await hasil(b.id);
  assert.equal(hb.total, 11_880_000 - 12_000);
  assert.equal(hb.surat.biaya_transfer, undefined);

  // blu / BCA Syariah: Rp2.500.
  const e = await jual(6);
  await tandatangan(e.token, { metode: 'transfer', bank: 'BCA Syariah', norek: '7123456789' });
  const he = await hasil(e.id);
  assert.equal(he.total, 11_880_000 - 12_000 - 2_500);
  assert.equal(he.surat.biaya_transfer, 2_500);

  // Cash: no admin fee.
  const c = await jual(4);
  await tandatangan(c.token, { metode: 'tunai' });
  assert.equal((await hasil(c.id)).total, 7_920_000 - 12_000);

  // Rp20 juta and up (12 g → Rp23.760.000): no admin fee, even to another bank.
  const d = await jual(12);
  await tandatangan(d.token, { metode: 'transfer', bank: 'Mandiri', norek: '1370012345678' });
  assert.equal((await hasil(d.id)).total, 23_760_000 - 12_000);
});
