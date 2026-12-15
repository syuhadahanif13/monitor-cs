// Finance export (Excel, PDF) and the period filter of the Finance page. Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const PIN = '123456';
process.env.DATABASE_URL = TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
process.env.APP_SECRET = 'test-secret';
process.env.PUBLIC_WEB_URL = 'http://test.local';
process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
for (const k of ['WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'IDV_API_KEY', 'BANK_API_CO_ID_KEY', 'EZMETERAI_API_KEY', 'ANTRIAN_WEBHOOK_URL']) process.env[k] = '';

/** A day in WIB as YYYY-MM-DD, `geser` days from today. */
const hari = (geser = 0) => new Date(Date.now() + geser * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });

test('ekspor finance (Excel, PDF) dan saring periode', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { routes } = await import('./routes.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  const ExcelJS = (await import('exceljs')).default;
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
  const b = await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1, $2, 2000000) RETURNING id`, [`FE-${x}`, `RAJA EMAS - EKSPOR ${x}`]);
  const c = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [b.id, randomUUID(), randomUUID()]);
  const cs = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1, 'CS EKSPOR', $2, 'x', 'cs') RETURNING id`, [b.id, `cs-fe-${x}`]);
  const akun = async (u: string, role: string) => {
    const s = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [b.id, u.toUpperCase(), u, hashPin(PIN), role]);
    const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } });
    return { id: s.id as string, token: r.json().token as string };
  };
  const fin = await akun(`fin-fe-${x}`, 'finance');
  const hs = await akun(`hs-fe-${x}`, 'headstore');

  // created / paid days ago (null = not paid)
  const tx = async (no: string, total: number, dibuat: number, dibayar: number | null) =>
    (
      await one(
        `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, total, bank, pembayaran, hs_validated_at, created_at, paid_at, paid_by, paid_by_nama)
         VALUES ($1,$2,$3,$4,'{"nama":"PENJUAL UJI","hp":"081234567890"}',2000000,'jual',$5,$6,$7,
                 '{"bank":"BCA","norek":"0012345678","atasNama":"PENJUAL UJI"}','{"metode":"transfer"}', now(),
                 now() - ($8 || ' days')::interval, CASE WHEN $9::int IS NULL THEN NULL ELSE now() - ($9::int || ' days')::interval END,
                 CASE WHEN $9::int IS NULL THEN NULL ELSE $10::uuid END, CASE WHEN $9::int IS NULL THEN NULL ELSE 'FIN EKSPOR' END) RETURNING id`,
        [`FE/${no}/${x}`, b.id, c.id, cs.id, dibayar == null ? 'pembayaran' : 'selesai', dibayar == null ? 'menunggu_pembayaran' : 'lunas', total, String(dibuat), dibayar, fin.id],
      )
    ).id as string;
  const lama = await tx('1', 1_000_000, 10, 2); // created 10 days ago, paid 2 days ago
  const baru = await tx('2', 2_000_000, 0, null); // today, still to pay
  const kini = await tx('3', 3_000_000, 0, 0); // today, paid today

  const get = (tok: string, url: string) => app.inject({ url, headers: { authorization: `Bearer ${tok}` } });
  const ids = async (qs: string) => ((await get(fin.token, `/api/finance/tx?branch=${b.id}&${qs}`)).json().rows as { id: string }[]).map((r) => r.id).sort();

  assert.deepEqual(await ids('status='), [lama, baru, kini].sort(), 'tanpa periode: semua');
  assert.deepEqual(await ids(`status=&dari=${hari()}&sampai=${hari()}`), [baru, kini].sort(), 'tanggal transaksi hari ini');
  assert.deepEqual(await ids(`status=&dari=${hari()}&sampai=${hari()}&tgl=bayar`), [kini], 'tanggal dibayar hari ini');
  assert.deepEqual(await ids(`status=&dari=${hari(-3)}&tgl=bayar`), [lama, kini].sort(), 'dibayar sejak 3 hari lalu');
  assert.deepEqual(await ids(`status=&sampai=${hari(-5)}`), [lama], 'transaksi sampai 5 hari lalu');
  assert.deepEqual(await ids('status=&dari=bukan-tanggal'), [lama, baru, kini].sort(), 'tanggal tidak sah diabaikan');
  const ring = (await get(fin.token, `/api/finance/tx?branch=${b.id}&status=&dari=${hari()}&sampai=${hari()}`)).json().ringkasan;
  assert.deepEqual(ring, { lunas: { n: 1, total: 3_000_000 }, menunggu_pembayaran: { n: 1, total: 2_000_000 } }, 'ringkasan mengikuti periode');

  // Excel: every row of the filter (no 300 cap), totals per branch
  const xl = await get(fin.token, `/api/finance/export?format=xlsx&branch=${b.id}&status=`);
  assert.equal(xl.statusCode, 200);
  assert.equal(xl.headers['content-type'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.match(String(xl.headers['content-disposition']), /attachment; filename="Pembayaran-penjual-\d{4}-\d{2}-\d{2}\.xlsx"/);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(xl.rawPayload as unknown as ArrayBuffer);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['Transaksi', 'Per cabang', 'Per petugas']);
  const nos: string[] = [];
  wb.getWorksheet('Transaksi')!.eachRow((r) => {
    const v = r.getCell(1).value;
    if (typeof v === 'string' && v.startsWith('FE/')) nos.push(v);
  });
  assert.deepEqual(nos.sort(), [`FE/1/${x}`, `FE/2/${x}`, `FE/3/${x}`]);
  const rekap: unknown[][] = [];
  wb.getWorksheet('Per cabang')!.eachRow((r) => rekap.push((r.values as unknown[]).slice(1)));
  assert.deepEqual(rekap.find((r) => r[0] === `EKSPOR ${x}`), [`EKSPOR ${x}`, 3, 6_000_000, 2, 4_000_000, 1, 2_000_000]);

  // PDF with the period filter
  const pdf = await get(fin.token, `/api/finance/export?format=pdf&branch=${b.id}&status=lunas&dari=${hari()}&tgl=bayar`);
  assert.equal(pdf.statusCode, 200);
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.equal(pdf.rawPayload.subarray(0, 5).toString(), '%PDF-');

  // only finance (and admin pusat) export; every export is on record
  assert.equal((await get(hs.token, '/api/finance/export?format=xlsx')).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/finance/export?format=pdf' })).statusCode, 401);
  const log = await one(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'finance.export' AND actor = $1`, [`FIN-FE-${x.toUpperCase()} (finance)`]);
  assert.equal(log.n, 2);
});
