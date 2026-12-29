// Jual of gold that is not the customer's own needs the owner's power of attorney (surat kuasa) before the customer
// signs; the purchase-letter answer goes into the ownership letter. A branch price change mid-transaction waits for
// Finance (harga awal / terbaru), and after 30 minutes without an answer the latest price applies.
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

test('surat kuasa wajib bila bukan milik sendiri; konfirmasi harga oleh Finance, lewat 30 menit = harga terbaru', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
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
  const branch = await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1, $2, 2000000) RETURNING id`, [`KH-${x}`, `Cabang Kuasa ${x}`]);
  const csRow = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,'cs') RETURNING id`, [branch.id, `CS ${x}`, `kh-cs-${x}`, hashPin(PIN)]);
  await q(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,'finance')`, [branch.id, `FIN ${x}`, `kh-fin-${x}`, hashPin(PIN)]);
  const login = async (u: string) => (await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } })).json().token as string;
  const cs = await login(`kh-cs-${x}`);
  const fin = await login(`kh-fin-${x}`);
  const api = (tok: string, method: 'GET' | 'POST', url: string, payload?: object) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${tok}` }, ...(payload ? { payload } : {}) });

  let n = 0;
  const jual = async (step: string, survey: object | null) => {
    const token = randomUUID();
    const c = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, $2, $3, $4) RETURNING id`, [branch.id, `Counter ${++n}`, token, randomUUID()]);
    const tx = await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, survey)
       VALUES ($1,$2,$3,$4,$5,2000000,'jual',$6,'aktif',$7) RETURNING id`,
      [`KH/${n}/${x}`, branch.id, c.id, csRow.id, JSON.stringify({ nama: 'SITI UJI', nik: '3201010101010009', hp: '081234567890' }), step, survey ? JSON.stringify(survey) : null],
    );
    await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx.id, c.id]);
    const item = await one(`INSERT INTO items (tx_id, no, jenis, nama, report_code, awal_berat) VALUES ($1, 1, 'Lainnya', 'Batangan', $2, 6) RETURNING id`, [tx.id, `KH${x}${n}`]);
    for (let i = 0; i < 3; i++)
      await q(`INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, measured_at, row_hash) VALUES ($1, $2, 'awal', 99, '[]', now(), $3)`, [c.id, item.id, `kh${x}${n}${i}`]);
    return { id: tx.id as string, token };
  };

  // ---- Surat kuasa
  const a = await jual('persetujuan', { kepemilikan: 'Milik keluarga', suratPembelian: 'Ada', jumlah: 1 });
  const setuju = (token: string) =>
    app.inject({
      method: 'POST',
      url: `/api/display/${token}/approve`,
      payload: { kepemilikan: { status: 'Milik keluarga', pemilik: 'BUDI UJI', hubungan: 'Suami', asal: 'Pembelian' }, pernyataan: true, signature: PNG, setuju: true },
    });
  let r = await setuju(a.token);
  assert.equal(r.statusCode, 400, r.body);
  assert.match(r.json().error, /surat kuasa/);
  // the survey keeps only a known purchase-letter answer
  r = await app.inject({ method: 'POST', url: `/api/display/${a.token}/survey`, payload: { kepemilikan: 'Milik keluarga', suratPembelian: 'Mungkin' } });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal((await one('SELECT survey FROM transactions WHERE id = $1', [a.id])).survey.suratPembelian, undefined);
  r = await app.inject({ method: 'POST', url: `/api/display/${a.token}/survey`, payload: { kepemilikan: 'Milik keluarga', suratPembelian: 'Ada', jumlah: 1 } });
  assert.equal(r.statusCode, 200, r.body);

  // CS uploads it (not a picture → refused), then the customer can sign; the letter records both answers
  r = await api(cs, 'POST', `/api/tx/${a.id}/surat-kuasa`, { file: 'data:text/plain;base64,aGFsbw==' });
  assert.equal(r.statusCode, 400, r.body);
  r = await api(cs, 'POST', `/api/tx/${a.id}/surat-kuasa`, { file: PNG });
  assert.equal(r.statusCode, 200, r.body);
  const row = await one('SELECT surat_kuasa_path, surat_kuasa_oleh FROM transactions WHERE id = $1', [a.id]);
  assert.match(row.surat_kuasa_path, /^kuasa\//);
  assert.equal(row.surat_kuasa_oleh, `CS ${x}`);
  // private: not served from /files
  assert.equal((await app.inject({ method: 'GET', url: `/files/${row.surat_kuasa_path}` })).statusCode, 404);
  r = await setuju(a.token);
  assert.equal(r.statusCode, 200, r.body);
  const doc = await one(`SELECT content FROM documents WHERE tx_id = $1 AND kind = 'kepemilikan'`, [a.id]);
  assert.equal(doc.content.surat_pembelian, 'Ada');
  assert.match(doc.content.surat_kuasa, /Terlampir/);
  // after the signature it can no longer be replaced
  r = await api(cs, 'POST', `/api/tx/${a.id}/surat-kuasa`, { file: PNG });
  assert.equal(r.statusCode, 400, r.body);

  // Milik sendiri: no power of attorney needed
  const b = await jual('persetujuan', { kepemilikan: 'Milik sendiri', suratPembelian: 'Tidak ada' });
  r = await app.inject({
    method: 'POST',
    url: `/api/display/${b.token}/approve`,
    payload: { kepemilikan: { status: 'Milik sendiri', asal: 'Pembelian' }, pernyataan: true, signature: PNG, setuju: true },
  });
  assert.equal(r.statusCode, 200, r.body);

  // ---- Price change
  const c = await jual('tinjau', null);
  r = await api(cs, 'GET', `/api/tx/${c.id}/harga-terbaru`);
  assert.equal(r.json().berubah, false);
  r = await api(cs, 'POST', `/api/tx/${c.id}/konfirmasi-harga`, {});
  assert.equal(r.statusCode, 400, r.body);
  await q('UPDATE branches SET harga_murni = 2100000 WHERE id = $1', [branch.id]);
  r = await api(cs, 'GET', `/api/tx/${c.id}/harga-terbaru`);
  assert.deepEqual(r.json(), { berubah: true, lama: { hargaMurni: 2000000 }, baru: { hargaMurni: 2100000 } });
  r = await api(cs, 'POST', `/api/tx/${c.id}/konfirmasi-harga`, {});
  assert.equal(r.statusCode, 200, r.body);
  r = await api(cs, 'POST', `/api/tx/${c.id}/konfirmasi-harga`, {});
  assert.equal(r.statusCode, 400, r.body);
  // the customer cannot sign while Finance decides
  r = await app.inject({ method: 'POST', url: `/api/display/${c.token}/finalize`, payload: { signature: PNG, setuju: true, metode: 'tunai' } });
  assert.equal(r.statusCode, 400, r.body);
  assert.match(r.json().error, /Harga emas baru saja berubah/);
  // only Finance (or superadmin) decides
  assert.equal((await api(cs, 'POST', `/api/finance/konfirmasi-harga/${c.id}`, { pilih: 'awal' })).statusCode, 403);
  r = await api(fin, 'GET', '/api/finance/konfirmasi-harga');
  const baris = r.json().rows.find((x: any) => x.id === c.id);
  assert.equal(baris.konfirmasi.status, 'menunggu');
  assert.equal(baris.nilaiLama, Math.round(6 * 0.99 * 2_000_000));
  assert.equal(baris.nilaiBaru, Math.round(6 * 0.99 * 2_100_000));
  assert.equal(baris.konfirmasi.baru.hargaTabel, undefined);
  r = await api(fin, 'POST', `/api/finance/konfirmasi-harga/${c.id}`, { pilih: 'awal' });
  assert.equal(r.statusCode, 200, r.body);
  let k = await one('SELECT harga_murni, konfirmasi_harga FROM transactions WHERE id = $1', [c.id]);
  assert.equal(Number(k.harga_murni), 2000000);
  assert.equal(k.konfirmasi_harga.status, 'awal');
  assert.equal(k.konfirmasi_harga.diputusOleh, `FIN ${x}`);
  // a second answer is refused
  assert.equal((await api(fin, 'POST', `/api/finance/konfirmasi-harga/${c.id}`, { pilih: 'baru' })).statusCode, 400);
  r = await app.inject({ method: 'POST', url: `/api/display/${c.token}/finalize`, payload: { signature: PNG, setuju: true, metode: 'tunai' } });
  assert.equal(r.statusCode, 200, r.body);

  // No answer within 30 minutes: the latest price
  const d = await jual('tinjau', null);
  await q('UPDATE branches SET harga_murni = 2200000 WHERE id = $1', [branch.id]);
  await q('UPDATE transactions SET harga_murni = 2000000 WHERE id = $1', [d.id]);
  r = await api(cs, 'POST', `/api/tx/${d.id}/konfirmasi-harga`, {});
  assert.equal(r.statusCode, 200, r.body);
  await q(`UPDATE transactions SET konfirmasi_harga = jsonb_set(konfirmasi_harga, '{batasAt}', to_jsonb((now() - interval '1 minute')::text)) WHERE id = $1`, [d.id]);
  r = await app.inject({ method: 'POST', url: `/api/display/${d.token}/finalize`, payload: { signature: PNG, setuju: true, metode: 'tunai' } });
  assert.equal(r.statusCode, 200, r.body);
  k = await one('SELECT harga_murni, konfirmasi_harga, total FROM transactions WHERE id = $1', [d.id]);
  assert.equal(Number(k.harga_murni), 2200000);
  assert.equal(k.konfirmasi_harga.status, 'baru');
  assert.equal(k.konfirmasi_harga.otomatis, true);
  assert.equal((await api(fin, 'POST', `/api/finance/konfirmasi-harga/${d.id}`, { pilih: 'awal' })).statusCode, 400);
});
