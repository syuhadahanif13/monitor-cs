// Rules of a jual before money moves: cash limit, the customer's own materai, parent's consent under 21, Surat Kuasa for
// gold that is not the customer's own, and the Head Store's confirmation of a damaged LM's price.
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
for (const k of ['WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'IDV_API_KEY', 'BANK_API_CO_ID_KEY', 'EZMETERAI_API_KEY', 'ANTRIAN_WEBHOOK_URL', 'S3_BUCKET', 'S3_ENDPOINT']) process.env[k] = '';

const TTD = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PDF = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 surat uji').toString('base64');
const tahunLalu = (n: number, hari = 0) => {
  const d = new Date();
  d.setFullYear(d.getFullYear() - n);
  d.setDate(d.getDate() + hari);
  return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
};

test('syarat transaksi jual', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, pool, q } = await import('./db.ts');
  const { hashPin, notaSlug } = await import('./auth.ts');
  const { routes } = await import('./routes.ts');
  const { fileRoutes } = await import('./storage.ts');
  const { loadTx, forDisplay } = await import('./txview.ts');
  const { totalTx, potonganMeterai } = await import('@rajaemas/shared');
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
  await app.register(fileRoutes);
  await app.ready();

  const x = randomUUID().slice(0, 8);
  const cabang = async (n: string) => (await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1,$2,1000000) RETURNING id`, [`SJ${n}${x}`, `Cabang ${n} ${x}`])).id as string;
  const A = await cabang('A');
  const B = await cabang('B');
  const akun = async (branch: string, u: string, role: string) => {
    const id = (await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [branch, u.toUpperCase(), `${u}-${x}`, hashPin(PIN), role])).id as string;
    return { id, tok: (await app.inject({ method: 'POST', url: '/api/login', payload: { username: `${u}-${x}`, pin: PIN } })).json().token as string };
  };
  const cs = await akun(A, 'sjcs', 'cs');
  const hs = await akun(A, 'sjhs', 'headstore');
  const fin = await akun(A, 'sjfin', 'finance');
  const hsB = await akun(B, 'sjhsb', 'headstore');
  const call = async (who: { tok: string } | null, method: 'GET' | 'POST', url: string, payload?: object) => {
    const r = await app.inject({ method, url, headers: who ? { authorization: `Bearer ${who.tok}` } : {}, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() as any };
  };
  const hargaTabel = { sumber: 'uji', diperbarui: new Date().toISOString(), wilayahKarat: { id: 'w', nama: 'Uji' }, wilayahBeli: { id: 'b', nama: 'Uji' }, karat: { 'K24*': 1_400_000, 'K24 (99.5%)': 1_380_000, K23: 1_300_000, K22: 1_200_000 }, lm: {} };
  const xrf = (item: string, phase: string, au: number, dua = false) =>
    q(`INSERT INTO xrf_measurements (row_hash, counter_id, item_id, phase, au, elements, measured_at, setelah_bongkar) SELECT gen_random_uuid()::text, t.counter_id, i.id, $2, $3, '{}', now(), $4 FROM items i JOIN transactions t ON t.id = i.tx_id WHERE i.id = $1`, [item, phase, au, dua]);
  let n = 0;
  /** A running jual with one jewellery item: 100% gold at Rp1.000.000/g, so grams × 1 juta = its value. */
  const mulai = async (o: { step: string; gram?: number; lahir?: string | null; approved?: boolean; meterai?: number; lm?: [number, number]; jenis?: string }) => {
    const token = randomUUID();
    const c = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1,$2,$3,$4) RETURNING id`, [A, `Counter ${++n}`, token, randomUUID()]);
    const tx = await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, harga_tabel, jenis, step, status, approved_at, biaya_meterai)
       VALUES ($1,$2,$3,$4,$5,1000000,$6,$7,$8,'aktif',CASE WHEN $9 THEN now() END,$10) RETURNING id`,
      [`SJ/${n}/${x}`, A, c.id, cs.id, JSON.stringify({ nama: 'BUDI UJI', nik: '3201010101010009', hp: '', ...(o.lahir === null ? {} : { tglLahir: o.lahir ?? '01-01-1980' }) }), o.lm ? JSON.stringify(hargaTabel) : null, o.jenis ?? 'jual', o.step, !!o.approved, o.meterai ?? 0],
    );
    await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx.id, c.id]);
    const it = await one(
      `INSERT INTO items (tx_id, no, jenis, nama, report_code, awal_berat, lm_merek, lm_kondisi, awal_air, awal_acuan) VALUES ($1,1,$2,'Barang',$3,$4,$5,$6,$7,'{"sumber":"rata"}') RETURNING id`,
      [tx.id, o.lm ? 'Logam mulia' : 'Lainnya', `SJ${x}${n}`, o.gram ?? 5, o.lm ? 'antam' : null, o.lm ? 'rusak' : null, JSON.stringify([{ id: randomUUID(), kadar: o.lm?.[1] ?? 100, sumber: 'manual', at: new Date().toISOString() }])],
    );
    await q(`INSERT INTO xrf_measurements (row_hash, counter_id, item_id, phase, au, elements, measured_at) SELECT gen_random_uuid()::text, (SELECT t.counter_id FROM items i JOIN transactions t ON t.id = i.tx_id WHERE i.id = $1), $1, 'awal', $2, '{}', now() FROM generate_series(1,5)`, [it.id, o.lm?.[0] ?? 100]);
    if (o.lm) {
      // a damaged bar follows the jewellery flow: XRF 1 above, taken out of its packaging with a photo, XRF 2, water scale
      const at = new Date().toISOString();
      await q(`UPDATE items SET awal_bongkar = $2, awal_air = $3 WHERE id = $1`, [it.id, JSON.stringify({ status: 'setuju', at, foto: 'item/2026-12-01/uji.jpg' }), JSON.stringify([{ id: randomUUID(), kadar: o.lm[1], sumber: 'manual', setelahBongkar: true, at }])]);
      await xrf(it.id, 'awal', o.lm[0], true);
    }
    return { id: tx.id as string, item: it.id as string, token };
  };
  const step = (tx: string, to: string) => call(cs, 'POST', `/api/tx/${tx}/step`, { step: to });
  const unggah = (tx: string, jenis: string, file = PDF) => call(cs, 'POST', `/api/tx/${tx}/berkas/${jenis}`, { file });
  const setuju = (token: string, kepemilikan: object) => call(null, 'POST', `/api/display/${token}/approve`, { setuju: true, pernyataan: true, signature: TTD, kepemilikan });
  const SENDIRI = { status: 'Milik sendiri', asal: 'Warisan' };
  const ORANG = { status: 'Bukan milik pribadi', asal: 'Warisan', pemilik: 'SITI UJI', hubungan: 'Orang tua' };

  await t.test('tunai: tepat Rp10 juta boleh, di atasnya ditolak server', async () => {
    const final = (token: string, metode: string) => call(null, 'POST', `/api/display/${token}/finalize`, { setuju: true, signature: TTD, metode, bank: 'BCA', norek: '1234567890' });
    const lewat = await mulai({ step: 'tinjau', gram: 10.001, approved: true });
    const r = await final(lewat.token, 'tunai');
    assert.equal(r.status, 400);
    assert.match(r.body.error, /tunai maksimal/);
    assert.equal((await loadTx(lewat.id))!.status, 'aktif');
    assert.equal((await one('SELECT count(*)::int AS n FROM documents WHERE tx_id = $1', [lewat.id])).n, 0, 'tidak ada surat yang terlanjur dibuat');
    assert.equal((await final(lewat.token, 'transfer')).status, 200);
    const kurang = await mulai({ step: 'tinjau', gram: 9.999, approved: true });
    assert.match((await final(kurang.token, 'transfer')).body.error, /dibayar tunai/);
    const pas = await mulai({ step: 'tinjau', gram: 10, approved: true });
    assert.equal((await final(pas.token, 'tunai')).status, 200);
  });

  await t.test('materai bawa sendiri: tanpa biaya, terkunci setelah BAST', async () => {
    const a = await mulai({ step: 'tinjau', gram: 6, approved: true, meterai: 12_000 });
    const pilih = (b: object, id = a.id) => call(cs, 'POST', `/api/tx/${id}/meterai-kertas`, b);
    await pilih({ kertas: true });
    assert.equal(potonganMeterai((await loadTx(a.id))!), 12_000, 'TTD kertas dengan materai toko tetap dipotong');
    assert.equal((await pilih({ kertas: true, sendiri: true })).status, 200);
    let tx = (await loadTx(a.id))!;
    assert.equal(tx.meteraiKertas && tx.meteraiSendiri, true);
    assert.equal(totalTx(tx, 'final'), 6_000_000);
    const f = await call(null, 'POST', `/api/display/${a.token}/finalize`, { setuju: true, signature: TTD, metode: 'tunai' });
    assert.equal(f.status, 200, JSON.stringify(f.body));
    tx = (await loadTx(a.id))!;
    const surat = await one(`SELECT content FROM documents WHERE tx_id = $1 AND kind = 'persetujuan'`, [a.id]);
    assert.equal(surat.content.meterai_sendiri, true);
    assert.equal(surat.content.biaya_meterai, undefined);
    assert.equal(surat.content.total, 6_000_000);
    assert.equal((await pilih({ kertas: true, sendiri: false })).status, 400, 'terkunci');
    const kecil = await mulai({ step: 'tinjau', gram: 4, approved: true, meterai: 12_000 });
    assert.match((await pilih({ sendiri: true }, kecil.id)).body.error, /di bawah Rp5 juta/);
  });

  await t.test('usia di bawah 21: surat izin orang tua sebelum Persetujuan', async () => {
    const a = await mulai({ step: 'cek', lahir: tahunLalu(21, 1) }); // 21 tomorrow
    assert.match((await step(a.id, 'persetujuan')).body.error, /izin orang tua/);
    assert.match((await unggah(a.id, 'izin_ortu', 'data:text/plain;base64,aGFsbw==')).body.error, /JPG, PNG, atau PDF/);
    assert.equal((await unggah(a.id, 'lain')).status, 400);
    const besar = 'data:application/pdf;base64,' + Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(10 * 1024 * 1024)]).toString('base64');
    assert.match((await unggah(a.id, 'izin_ortu', besar)).body.error, /10 MB/);
    assert.equal((await unggah(a.id, 'izin_ortu')).status, 200);
    assert.equal((await step(a.id, 'persetujuan')).status, 200);
    const pas = await mulai({ step: 'cek', lahir: tahunLalu(21) });
    assert.equal((await step(pas.id, 'persetujuan')).status, 200, 'tepat 21 tahun hari ini');

    // already at Persetujuan without the letter (release day): the signature waits, not lost
    const b = await mulai({ step: 'persetujuan', lahir: tahunLalu(19) });
    assert.match((await setuju(b.token, SENDIRI)).body.error, /Surat izin orang tua/);
    await unggah(b.id, 'izin_ortu');
    assert.equal((await setuju(b.token, SENDIRI)).status, 200);
    // already past it: never blocked
    const c = await mulai({ step: 'validasi', lahir: tahunLalu(19), approved: true });
    assert.equal((await step(c.id, 'tinjau')).status, 200);
    // Cek Emas has no age rule
    const d = await mulai({ step: 'cek', lahir: tahunLalu(19), jenis: 'cek' });
    assert.equal((await step(d.id, 'selesai')).status, 200);
  });

  await t.test('tanggal lahir wajib untuk jual, diisi sekali', async () => {
    const a = await mulai({ step: 'cek', lahir: null });
    assert.match((await step(a.id, 'persetujuan')).body.error, /Tanggal lahir/);
    for (const salah of ['99-99-1990', '31-02-1990', '01-01-2999']) assert.equal((await call(cs, 'POST', `/api/tx/${a.id}/tgl-lahir`, { tglLahir: salah })).status, 400, salah);
    assert.equal((await call(cs, 'POST', `/api/tx/${a.id}/tgl-lahir`, { tglLahir: '01-02-1990' })).status, 200);
    assert.match((await call(cs, 'POST', `/api/tx/${a.id}/tgl-lahir`, { tglLahir: '01-02-1970' })).body.error, /sudah terisi/);
    assert.equal((await step(a.id, 'persetujuan')).status, 200);
  });

  await t.test('bukan milik pribadi: Surat Kuasa dan KTP pemilik, berkas pribadi', async () => {
    const a = await mulai({ step: 'persetujuan' });
    assert.equal((await loadTx(a.id))!.milikPribadi, null, 'tidak ada pilihan bawaan');
    assert.equal((await call(null, 'POST', `/api/display/${a.token}/milik`, { pribadi: false })).status, 200);
    assert.equal((await loadTx(a.id))!.milikPribadi, false);
    assert.match((await setuju(a.token, ORANG)).body.error, /Surat Kuasa dan KTP pemilik/);
    await unggah(a.id, 'surat_kuasa');
    assert.match((await setuju(a.token, ORANG)).body.error, /KTP pemilik/);
    await unggah(a.id, 'ktp_pemilik', TTD);
    await unggah(a.id, 'surat_kuasa'); // replaced: the first one is kept
    assert.equal((await one(`SELECT count(*)::int AS n FROM berkas_wajib WHERE tx_id = $1 AND jenis = 'surat_kuasa'`, [a.id])).n, 2);
    // the old status text of a tablet still on the previous page is not a way around it
    const lama = await mulai({ step: 'persetujuan' });
    assert.match((await setuju(lama.token, { ...ORANG, status: 'Milik keluarga' })).body.error, /Surat Kuasa/);
    assert.equal((await setuju(a.token, ORANG)).status, 200);

    for (const who of [cs, hs, fin]) assert.equal((await call(who, 'GET', `/api/tx/${a.id}/berkas/surat_kuasa?url=1`)).status, 200);
    assert.equal((await call(hsB, 'GET', `/api/tx/${a.id}/berkas/surat_kuasa?url=1`)).status, 404, 'cabang lain');
    assert.equal((await call(null, 'GET', `/api/tx/${a.id}/berkas/surat_kuasa?url=1`)).status, 401);
    assert.equal((await one(`SELECT count(*)::int AS n FROM audit_log WHERE tx_id = $1 AND action = 'berkas.buka'`, [a.id])).n, 3);
    for (const r of await q(`SELECT path FROM berkas_wajib WHERE tx_id = $1`, [a.id])) assert.equal((await app.inject({ url: `/files/${r.path}` })).statusCode, 404, 'tidak terbuka publik');
    assert.ok(!JSON.stringify(forDisplay((await loadTx(a.id))!).berkasWajib).includes('SJCS'), 'tablet tanpa nama petugas');
    await q(`UPDATE transactions SET status = 'lunas' WHERE id = $1`, [a.id]);
    const nota = JSON.stringify((await call(null, 'GET', `/api/public/nota/${notaSlug(a.id)}`)).body);
    assert.ok(!/berkasWajib|lmKonfirmasi|berkas-wajib/.test(nota));
    assert.equal((await unggah(a.id, 'surat_kuasa')).status, 400, 'setelah selesai tidak bisa diganti');

    // the welcome survey already says so: both are needed before Persetujuan
    const survei = await mulai({ step: 'cek' });
    await q(`UPDATE transactions SET survey = '{"kepemilikan":"Bukan milik pribadi"}' WHERE id = $1`, [survei.id]);
    assert.match((await step(survei.id, 'persetujuan')).body.error, /unggah Surat Kuasa/);
    await unggah(survei.id, 'surat_kuasa');
    assert.match((await step(survei.id, 'persetujuan')).body.error, /unggah KTP pemilik/);
    await unggah(survei.id, 'ktp_pemilik');
    assert.equal((await step(survei.id, 'persetujuan')).status, 200);
    // files of the earlier upload (folder kuasa/) are private too
    const { saveFile } = await import('./storage.ts');
    const lamaPath = await saveFile('kuasa', Buffer.from('%PDF-1.4 lama'), 'pdf', true);
    assert.equal((await app.inject({ url: `/files/${lamaPath}` })).statusCode, 404);

    const batal = await mulai({ step: 'persetujuan' });
    assert.equal((await call(cs, 'POST', `/api/tx/${batal.id}/cancel`, { alasanKode: 'tanpa_surat_kuasa' })).status, 200);
  });

  await t.test('LM rusak: K24*, K24 (99.5%), dan K23 menunggu Head Store, ukur ulang membatalkan', async () => {
    const bebas = await mulai({ step: 'cek', lm: [92, 92] });
    const bebasKe = await step(bebas.id, 'persetujuan');
    assert.equal(bebasKe.status, 200, `K22 langsung: ${JSON.stringify(bebasKe.body)}`);

    const a = await mulai({ step: 'cek', lm: [99.95, 99.7] });
    assert.match((await step(a.id, 'persetujuan')).body.error, /ajukan konfirmasi/);
    assert.equal((await call(cs, 'POST', `/api/items/${a.item}/lm-konfirmasi`, {})).status, 200);
    assert.match((await step(a.id, 'persetujuan')).body.error, /menunggu Head Store/);
    const antre = async () => ((await call(hs, 'GET', '/api/headstore/lm')).body.rows as any[]).find((r) => r.itemId === a.item);
    let r = await antre();
    assert.equal(r.kelas, 'K24*');
    assert.equal(r.perGram, 1_400_000);
    const jawab = (who: { tok: string }, b: object) => call(who, 'POST', `/api/headstore/lm/${a.item}`, b);
    assert.equal((await jawab(cs, { setuju: true, sidik: r.sidik })).status, 403, 'CS tidak bisa menyetujui sendiri');
    assert.equal((await jawab(hsB, { setuju: true, sidik: r.sidik })).status, 404);
    assert.equal((await jawab(hs, { setuju: false, sidik: r.sidik })).status, 400, 'alasan wajib');
    assert.equal((await jawab(hs, { setuju: false, alasan: 'uji ulang sisi lain', sidik: r.sidik })).status, 200);
    assert.match((await step(a.id, 'persetujuan')).body.error, /ditolak Head Store \(uji ulang sisi lain\)/);

    await call(cs, 'POST', `/api/items/${a.item}/lm-konfirmasi`, {});
    r = await antre();
    // measured again while the Head Store was looking: an answer for the old numbers is refused
    await xrf(a.item, 'awal', 99.5, true);
    assert.equal((await jawab(hs, { setuju: true, sidik: r.sidik })).status, 409);
    assert.equal(await antre(), undefined, 'permintaan lama hilang dari antrian');
    await call(cs, 'POST', `/api/items/${a.item}/lm-konfirmasi`, {});
    r = await antre();
    assert.equal(r.kelas, 'K24 (99.5%)');
    assert.equal((await jawab(hs, { setuju: true, sidik: r.sidik })).status, 200);
    assert.equal((await step(a.id, 'persetujuan')).status, 200);

    // measured again in Validasi: confirmed again before the customer signs
    await q(`UPDATE transactions SET step = 'validasi', approved_at = now() WHERE id = $1`, [a.id]);
    assert.equal((await step(a.id, 'tinjau')).status, 200, 'tanpa ukur ulang');
    await step(a.id, 'validasi');
    await q(`UPDATE items SET val_berat = 5, val_acuan = '{"sumber":"rata"}', val_air = $2 WHERE id = $1`, [a.item, JSON.stringify([{ id: randomUUID(), kadar: 99.7, sumber: 'manual', at: new Date().toISOString() }])]);
    for (let i = 0; i < 2; i++) await xrf(a.item, 'validasi', 99.95);
    assert.match((await step(a.id, 'tinjau')).body.error, /ajukan konfirmasi/);
    assert.equal((await call(cs, 'POST', `/api/items/${a.item}/lm-konfirmasi`, {})).status, 200);
    r = await antre();
    assert.equal(r.ulang, true);
    assert.equal((await jawab(hs, { setuju: true, sidik: r.sidik })).status, 200);
    assert.equal((await step(a.id, 'tinjau')).status, 200);
    const k23 = await mulai({ step: 'cek', lm: [97, 97] });
    assert.match((await step(k23.id, 'persetujuan')).body.error, /ajukan konfirmasi/, 'K23 juga');
    // at Persetujuan or later when the rule was released: not blocked
    const lama = await mulai({ step: 'validasi', lm: [99.95, 99.7], approved: true });
    assert.equal((await step(lama.id, 'tinjau')).status, 200);
  });
});
