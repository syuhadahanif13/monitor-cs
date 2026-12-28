// E-meterai queue against a fake ezMeterai server: never calls the real (paid) service.
// The database part needs TEST_DATABASE_URL (see cek.test.ts); the PDF test always runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { alasanTanpaNota, butirTeks, pernyataanKepemilikan, suratKepemilikan, type Ownership } from '@rajaemas/shared';

const DB = process.env.TEST_DATABASE_URL;
const storage = await fs.mkdtemp(path.join(os.tmpdir(), 'meterai-'));
const PDF = Buffer.from('%PDF-1.7 bermeterai');

// ---- Fake ezMeterai, as described at ezmeterai.id/docs
const stamped = new Map<string, { status: string; n: number; body: any }>();
const uploads: Buffer[] = [];
let mode: 'ok' | 'putus' | 'kuota' | 'ip' = 'ok';
const fake = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks);
  const json = (code: number, b: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(b));
  if (req.url === '/file.pdf') return res.writeHead(200, { 'content-type': 'application/pdf' }).end(PDF);
  if (req.headers['x-api-key'] !== 'kunci-uji' || req.headers['x-client-id'] !== 'klien-uji') return json(401, { msg: 'invalid' });
  if (req.url === '/v1/quotation') return json(200, [{ product_id: 1, product_name: 'emeterai', quotation: 7 }]);
  if (req.url === '/v2/doc/upload') {
    uploads.push(raw);
    return json(201, { file_key: `UNSIGN/${uploads.length}.pdf` });
  }
  if (req.url === '/v1/doc/stamp') {
    const b = JSON.parse(raw.toString());
    if (mode === 'ip') return json(403, { msg: 'IP address 10.0.0.9 not allowed' });
    if (mode === 'kuota') return json(402, { msg: 'kuota tidak cukup' });
    const old = stamped.get(b.external_id);
    if (old) return json(409, { msg: 'external_id sudah dipakai' });
    stamped.set(b.external_id, { status: 'pending', n: 1, body: b });
    if (mode === 'putus') return req.socket.destroy(); // accepted, but the answer never arrives
    return json(201, { msg: 'stamp created', data: { reference_id: 'S1', external_id: b.external_id } });
  }
  const m = /^\/v1\/doc\/([^/]+)\/(status|download)$/.exec(req.url ?? '');
  const d = m && stamped.get(m[1]);
  if (!d) return json(404, { msg: 'tidak ditemukan' });
  if (m![2] === 'status') return json(200, { data: { reference: 'S1', external_id: m![1], status: d.status } });
  return json(200, { url: `http://127.0.0.1:${(fake.address() as any).port}/file.pdf` });
});
await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok));
process.env.EZMETERAI_BASE_URL = `http://127.0.0.1:${(fake.address() as any).port}`;
process.env.EZMETERAI_AKTIF = '1';
process.env.EZMETERAI_API_KEY = 'kunci-uji';
process.env.EZMETERAI_CLIENT_ID = 'klien-uji';
process.env.EZMETERAI_WEBHOOK_TOKEN = 'token-uji';
process.env.STORAGE_DIR = storage;
// Never the database from apps/server/.env (that may be production).
process.env.DATABASE_URL = DB ?? 'postgres://tidak-dipakai@127.0.0.1:1/x';

const { suratKepemilikanPdf } = await import('./suratpdf.ts');
const { bboxOf, kuotaMeterai, webhookSah } = await import('./meterai.ts');
test.after(async () => {
  fake.close();
  await fs.rm(storage, { recursive: true, force: true });
});

const own: Ownership = { status: 'Milik sendiri', asal: 'Beli di toko emas' };
const content = (no: string, n = 1): any => ({
  kind: 'kepemilikan', title: 'Surat Keterangan Kepemilikan Emas', no, tx_no: 'RE/2026/00001',
  gerai: { nama: 'GERAI UJI', alamat: 'Jl. Uji 1' }, petugas: 'CS UJI',
  pihak: { nama: 'PELANGGAN UJI', nik: '3201010101010001', id_label: 'NIK', id_nomor: '3201010101010001', kewarganegaraan: null, tgl_lahir: null, umur: null, alamat: 'JL. UJI NO. 1, KOTA UJI', hp: '081200000000' },
  kepemilikan: own, pernyataan: pernyataanKepemilikan(own),
  items: Array.from({ length: n }, (_, i) => ({ no: i + 1, jenis: 'Perhiasan', nama: 'Cincin', kondisi: 'Baik', sub_item: [], berat_kotor: 2, non_emas: 0, berat_bersih: 2, kadar: 75, kadar_dari: 'XRF' })),
});
const sig = await sharp({ create: { width: 300, height: 100, channels: 4, background: '#000' } }).png().toBuffer();

test('surat PDF: satu halaman untuk surat biasa, kotak e-meterai di dalam halaman', async () => {
  for (const n of [1, 2, 30]) {
    const { pdf, box } = await suratKepemilikanPdf(content('SKK/2026/00001', n), sig, new Date(), 'a'.repeat(64));
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    if (n <= 2) assert.equal(box.page, 1);
    else assert.ok(box.page > 1);
    const b = bboxOf(box);
    assert.ok(b.llx > 0 && b.lly > 40 && b.urx < box.pageWidth && b.ury < box.pageHeight && b.urx - b.llx === b.ury - b.lly, JSON.stringify(b));
  }
});

test('surat kepemilikan versi Legal: 5 butir, alasan tanpa nota otomatis, PDF dengan kotak e-meterai di dalam halaman', async () => {
  const surat = suratKepemilikan({ status: 'Milik sendiri', asal: 'Warisan' }, { cabang: 'RAJA EMAS - CENGKARENG', txNo: 'RE/2026/00123' });
  assert.equal(surat.butir.length, 5);
  assert.match(surat.pembuka, /PT Raja Emas Indonesia \(Cabang CENGKARENG\).*Nota Nomor RE\/2026\/00123/);
  assert.match(surat.butir[2].isi, /semata-mata karena barang tersebut diperoleh sebagai warisan/);
  assert.equal(surat.butir[4].sub?.length, 2);
  assert.match(alasanTanpaNota('Beli di toko emas'), /hilang atau rusak/);
  for (const n of [1, 30]) {
    const c = { ...content('SKK/2026/00002', n), ...surat, pernyataan: surat.butir.map(butirTeks) };
    const { pdf, box } = await suratKepemilikanPdf(c, sig, new Date(), 'b'.repeat(64));
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.ok(box.y + box.size <= box.pageHeight && box.x + box.size <= box.pageWidth);
  }
});

test('webhook token & kuota', async () => {
  assert.equal(webhookSah('token-uji'), true);
  for (const t of ['salah', '', undefined, ['token-uji']]) assert.equal(webhookSah(t), false);
  assert.equal(await kuotaMeterai(), 7);
});

test('antrean e-meterai', { skip: !DB }, async (t) => {
  const { applySchema, one, pool, q } = await import('./db.ts');
  const { antreMeterai, kerjakan, ulangiMeterai, webhookMeterai } = await import('./meterai.ts');
  const { loadDocument } = await import('./documents.ts');
  const { loadTx, forDisplay } = await import('./txview.ts');
  await applySchema();
  t.after(() => pool.end());
  await fs.mkdir(path.join(storage, 'ttd'), { recursive: true });
  await fs.writeFile(path.join(storage, 'ttd/uji.png'), sig);
  const suf = crypto.randomBytes(3).toString('hex');
  const br = await one<{ id: string }>(`INSERT INTO branches (kode, nama, alamat) VALUES ($1, $2, 'Uji') RETURNING id`, ['MT-' + suf, 'Meterai ' + suf]);
  const co = await one<{ id: string }>(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'C', $2, $3) RETURNING id`, [br!.id, 'tok-' + suf, 'agen-' + suf]);
  const st = await one<{ id: string }>(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1, 'CS', $2, 'x', 'cs') RETURNING id`, [br!.id, 'met-' + suf]);
  let no = 0;
  /** ttdCs: the CS already signed the nota (the stamped letter carries that signature). */
  const surat = async (demo = false, ttdCs = true, nilai = 6_000_000) => {
    no++;
    const tx = await one<{ id: string }>(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, demo, cs_ttd_path, cs_ttd_nama, cs_ttd_at)
       VALUES ($1,$2,$3,$4,$5,2000000,'beli',$6,$7,$8,CASE WHEN $7::text IS NULL THEN NULL ELSE now() END) RETURNING id`,
      [`RE/${suf}/${no}`, br!.id, co!.id, st!.id, JSON.stringify({ nama: 'PELANGGAN UJI', nik: '3201010101010001' }), demo, ttdCs ? 'ttd/uji.png' : null, ttdCs ? 'CS SAKSI' : null],
    );
    // the letter's value decides whether it needs an e-meterai (from Rp5.000.000): one bar of [nilai]
    await q(`INSERT INTO beli_items (tx_id, no, sku, nama, berat, harga) VALUES ($1, 1, 'LM-UJI', 'LM UJI', 1, $2)`, [tx!.id, nilai]);
    const c = content(`SKK/${suf}/${no}`);
    const d = await one<{ id: string }>(
      `INSERT INTO documents (tx_id, kind, no, content, signature_path, content_hash) VALUES ($1,'kepemilikan',$2,$3,'ttd/uji.png','h') RETURNING id`,
      [tx!.id, c.no, JSON.stringify(c)],
    );
    return { txId: tx!.id, doc: { id: d!.id, no: c.no }, demo };
  };
  const row = (id: string) => one('SELECT * FROM meterai WHERE doc_id = $1', [id]);
  // kerjakan() returns at once while another run is busy → run until this letter leaves the state.
  const tunggu = async (id: string, ok: (m: any) => boolean) => {
    for (let i = 0; i < 100; i++) {
      await kerjakan();
      const m = await row(id);
      if (m && ok(m)) return m;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.fail('tidak sampai: ' + JSON.stringify(await row(id)));
  };
  const sekarang = (id: string) => q('UPDATE meterai SET next_at = now() WHERE doc_id = $1', [id]);

  await t.test('normal: antre → proses → webhook → selesai, PDF tersimpan', async () => {
    const s = await surat();
    await antreMeterai({ demo: false }, s.doc);
    let m = await tunggu(s.doc.id, (x) => x.status === 'proses');
    assert.match(m.external_id, /^[A-Za-z0-9_-]+$/);
    assert.equal(stamped.get(m.external_id)!.body.items[0].product_id, 1);
    assert.equal(uploads.at(-1)!.subarray(0, 5).toString(), '%PDF-');
    assert.equal((await loadDocument(s.doc.id))!.meterai!.pdfUrl, null);
    stamped.get(m.external_id)!.status = 'success';
    await webhookMeterai(m.external_id);
    m = await tunggu(s.doc.id, (x) => x.status === 'selesai');
    assert.deepEqual(await fs.readFile(path.join(storage, m.pdf_path)), PDF);
    assert.match((await loadDocument(s.doc.id))!.meterai!.pdfUrl!, /^\/api\/public\/dokumen\/.+\/pdf$/);
    const tx = (await loadTx(s.txId))!;
    assert.ok(tx.timeline.some((e) => /E-meterai dibubuhkan/.test(e.text)));
    await assert.rejects(ulangiMeterai(tx), /sudah bermeterai/);
  });

  await t.test('menunggu tanda tangan CS di nota, lalu PDF bermeterai memuatnya', async () => {
    const { notaDitandatangani } = await import('./meterai.ts');
    const s = await surat(false, false);
    await antreMeterai({ demo: false }, s.doc);
    for (let i = 0; i < 3; i++) await kerjakan();
    let m = await row(s.doc.id);
    assert.equal(m.status, 'antre', 'belum dikirim sebelum CS menandatangani nota');
    assert.equal(m.percobaan, 0);
    await assert.rejects(ulangiMeterai((await loadTx(s.txId))!), /CS belum menandatangani nota/);
    const n = uploads.length;
    await q(`UPDATE transactions SET cs_ttd_path = 'ttd/uji.png', cs_ttd_nama = 'CS SAKSI', cs_ttd_at = now() WHERE id = $1`, [s.txId]);
    await notaDitandatangani(s.txId);
    m = await tunggu(s.doc.id, (x) => x.status === 'proses');
    assert.equal(m.saksi_di_pdf, true);
    assert.equal(uploads.length, n + 1);
    // the officer slot names the CS who signed the nota, and holds an image beside the customer's signature
    const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const hal = await (await pdfjs.getDocument({ data: new Uint8Array(uploads.at(-1)!) }).promise).getPage(1);
    assert.ok((await hal.getTextContent()).items.some((i: any) => i.str === 'CS SAKSI'));
    const ops = await hal.getOperatorList();
    assert.equal(ops.fnArray.filter((f: number) => f === pdfjs.OPS.paintImageXObject).length, 3, 'logo + ttd pelanggan + ttd petugas');
    stamped.get(m.external_id)!.status = 'success';
    await webhookMeterai(m.external_id);
    await tunggu(s.doc.id, (x) => x.status === 'selesai');
    assert.equal((await loadDocument(s.doc.id))!.saksi!.diPdf, true);
  });

  await t.test('di bawah Rp5.000.000: tidak dibubuhi e-meterai', async () => {
    const { notaDitandatangani } = await import('./meterai.ts');
    const s = await surat(false, false, 4_999_999);
    await antreMeterai({ demo: false }, s.doc); // queued from the estimate, before the final value
    await q(`UPDATE meterai SET next_at = now() + interval '1 day' WHERE doc_id <> $1`, [s.doc.id]); // letters left by earlier tests (retrying) wait
    await q(`UPDATE transactions SET cs_ttd_path = 'ttd/uji.png', cs_ttd_nama = 'CS SAKSI', cs_ttd_at = now() WHERE id = $1`, [s.txId]);
    const n = uploads.length;
    await notaDitandatangani(s.txId);
    for (let i = 0; i < 3; i++) await kerjakan();
    assert.equal(await row(s.doc.id), null, 'antrean dihapus: nilai akhir di bawah Rp5 juta');
    assert.equal(uploads.length, n, 'tidak ada yang dikirim ke ezMeterai');
    await assert.rejects(ulangiMeterai((await loadTx(s.txId))!), /tidak memerlukan e-meterai/);
    // the value rose to the limit during validation: queued when the CS signs
    await q(`UPDATE beli_items SET harga = 5000000 WHERE tx_id = $1`, [s.txId]);
    await notaDitandatangani(s.txId);
    assert.equal((await row(s.doc.id))?.status, 'antre');
  });

  await t.test('TTD kertas (meterai tempel): tidak dikirim ke ezMeterai', async () => {
    const { notaDitandatangani, pilihMeteraiKertas } = await import('./meterai.ts');
    const s = await surat(false, false);
    await antreMeterai({ demo: false }, s.doc);
    assert.equal((await row(s.doc.id))?.status, 'antre');
    await q(`UPDATE meterai SET next_at = now() + interval '1 day' WHERE doc_id <> $1`, [s.doc.id]); // letters left by earlier tests (retrying) wait
    // CS chose paper: the letter leaves the queue and is never sent, also after the nota is signed
    await q(`UPDATE transactions SET meterai_kertas = true, cs_ttd_path = 'ttd/uji.png', cs_ttd_nama = 'CS SAKSI', cs_ttd_at = now() WHERE id = $1`, [s.txId]);
    const n = uploads.length;
    await notaDitandatangani(s.txId);
    for (let i = 0; i < 3; i++) await kerjakan();
    assert.equal(await row(s.doc.id), null, 'tidak ada antrean e-meterai');
    assert.equal(uploads.length, n, 'tidak ada yang dikirim ke ezMeterai');
    const tx = (await loadTx(s.txId))!;
    assert.equal(tx.meteraiKertas, true);
    await assert.rejects(ulangiMeterai(tx), /kertas/);
    // the choice: jual only, and locked once the CS signed the nota
    await assert.rejects(pilihMeteraiKertas(tx, false), /Hanya transaksi jual/);
    await assert.rejects(pilihMeteraiKertas({ ...tx, jenis: 'jual' }, false), /terkunci/);
    // before the nota: paper drops the queued letter
    const s2 = await surat(false, false);
    await antreMeterai({ demo: false }, s2.doc);
    await pilihMeteraiKertas({ ...(await loadTx(s2.txId))!, jenis: 'jual' }, true);
    assert.equal(await row(s2.doc.id), null);
    assert.equal((await loadTx(s2.txId))!.meteraiKertas, true);
  });

  await t.test('jawaban hilang: tidak pernah membayar dua kali', async () => {
    const s = await surat();
    mode = 'putus';
    await antreMeterai({ demo: false }, s.doc);
    let m = await tunggu(s.doc.id, (x) => !!x.error);
    assert.equal(m.status, 'antre');
    mode = 'ok';
    await sekarang(s.doc.id);
    m = await tunggu(s.doc.id, (x) => x.status === 'proses');
    assert.equal([...stamped.keys()].filter((k) => k.includes(s.doc.id.slice(0, 8))).length, 1);
  });

  await t.test('kuota habis: tetap antre, lanjut sendiri setelah diisi; alasan hanya untuk petugas', async () => {
    const s = await surat();
    mode = 'kuota';
    await antreMeterai({ demo: false }, s.doc);
    const m = await tunggu(s.doc.id, (x) => !!x.error);
    assert.equal(m.status, 'antre');
    assert.match(m.error, /Kuota/);
    const tx = (await loadTx(s.txId))!;
    assert.match(tx.documents[0].meterai!.error!, /Kuota/);
    assert.equal(forDisplay(tx).documents[0].meterai!.error, null);
    mode = 'ok';
    await sekarang(s.doc.id);
    await tunggu(s.doc.id, (x) => x.status === 'proses' && !x.error);
  });

  await t.test('gagal di ezMeterai: "Coba lagi" memakai ID baru', async () => {
    const s = await surat();
    await antreMeterai({ demo: false }, s.doc);
    const a = await tunggu(s.doc.id, (x) => x.status === 'proses');
    stamped.get(a.external_id)!.status = 'failed';
    await sekarang(s.doc.id);
    await tunggu(s.doc.id, (x) => x.status === 'gagal');
    await ulangiMeterai((await loadTx(s.txId))!);
    const b = await tunggu(s.doc.id, (x) => x.status === 'proses');
    assert.equal(b.external_id, a.external_id + '-2');
    stamped.get(b.external_id)!.status = 'failed';
    await sekarang(s.doc.id);
    await tunggu(s.doc.id, (x) => x.status === 'gagal');
    await ulangiMeterai((await loadTx(s.txId))!);
    assert.equal((await tunggu(s.doc.id, (x) => x.status === 'proses')).external_id, a.external_id + '-3');
  });

  await t.test('IP belum terdaftar: alasan jelas, tetap antre', async () => {
    const s = await surat();
    mode = 'ip';
    await antreMeterai({ demo: false }, s.doc);
    const m = await tunggu(s.doc.id, (x) => !!x.error);
    mode = 'ok';
    assert.equal(m.status, 'antre');
    assert.match(m.error, /IP server 10\.0\.0\.9 belum didaftarkan/);
  });

  await t.test('gambar tanda tangan hilang: gagal, tidak dicoba terus', async () => {
    const s = await surat();
    await q(`UPDATE documents SET signature_path = 'ttd/2026-01-01/hilang.png' WHERE id = $1`, [s.doc.id]);
    const n = uploads.length;
    await antreMeterai({ demo: false }, s.doc);
    const m = await tunggu(s.doc.id, (x) => x.status === 'gagal');
    assert.match(m.error, /tanda tangan/);
    assert.equal(uploads.length, n);
  });

  await t.test('e-meterai dimatikan: surat baru di kertas, yang sudah dikirim tetap selesai', async () => {
    const { env } = await import('./env.ts');
    const { meteraiEnabled, notaDitandatangani, pilihMeteraiKertas } = await import('./meterai.ts');
    const jual = (id: string) => q(`UPDATE transactions SET jenis = 'jual' WHERE id = $1`, [id]);
    const terkirim = await surat();
    await antreMeterai({ demo: false }, terkirim.doc);
    const m = await tunggu(terkirim.doc.id, (x) => x.status === 'proses');
    const antre = await surat(false, false); // queued before the switch, nota not signed yet
    await antreMeterai({ demo: false }, antre.doc);
    await jual(antre.txId);
    const n = uploads.length;
    env.ezMeteraiAktif = false;
    try {
      assert.equal(meteraiEnabled(), false);
      const baru = await surat(false, false);
      await antreMeterai({ demo: false }, baru.doc);
      assert.equal(await row(baru.doc.id), null, 'surat baru tidak masuk antrean');
      const tx = (await loadTx(antre.txId))!;
      assert.equal(tx.meteraiKertas, true);
      assert.equal(tx.emeteraiMati, true);
      assert.equal(tx.documents[0].meterai, null);
      await assert.rejects(pilihMeteraiKertas(tx, false), /dimatikan/);
      await assert.rejects(ulangiMeterai(tx), /dimatikan/);
      await q(`UPDATE transactions SET cs_ttd_path = 'ttd/uji.png', cs_ttd_nama = 'CS SAKSI', cs_ttd_at = now() WHERE id = $1`, [antre.txId]);
      await sekarang(antre.doc.id);
      for (let i = 0; i < 3; i++) await kerjakan();
      assert.equal((await row(antre.doc.id))?.status, 'antre', 'tidak dikirim');
      await notaDitandatangani(antre.txId);
      assert.equal(await row(antre.doc.id), null);
      assert.equal(uploads.length, n, 'tidak ada yang dikirim ke ezMeterai');
      // already sent (and paid): still finished
      stamped.get(m.external_id)!.status = 'success';
      await sekarang(terkirim.doc.id);
      await tunggu(terkirim.doc.id, (x) => x.status === 'selesai');
      assert.equal((await loadTx(terkirim.txId))!.meteraiKertas, false);
    } finally {
      env.ezMeteraiAktif = true;
    }
    assert.equal((await loadTx(antre.txId))!.meteraiKertas, true, 'tetap kertas setelah dinyalakan lagi');
  });

  await t.test('demo tidak pernah dibubuhi', async () => {
    const s = await surat(true);
    await antreMeterai({ demo: true }, s.doc);
    assert.equal(await row(s.doc.id), null);
    await assert.rejects(ulangiMeterai((await loadTx(s.txId))!), /demo/i);
  });
});
