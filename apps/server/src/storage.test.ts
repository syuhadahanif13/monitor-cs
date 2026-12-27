// Evidence files in S3: a small fake bucket on localhost, never the real one.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';
import sharp from 'sharp';

const isi = new Map<string, { buf: Buffer; type: string }>();
let mati = false;
const fake = http.createServer(async (req, res) => {
  const parts: Buffer[] = [];
  for await (const c of req) parts.push(c as Buffer);
  if (mati) return void res.writeHead(403).end('<Error><Code>AccessDenied</Code></Error>');
  // Signed in the header (the server's own requests) or in the query (presigned GET handed to the browser).
  const u = new URL(req.url!, 'http://s3');
  const kredensial = /^AWS4-HMAC-SHA256 Credential=([^,]+)/.exec(req.headers.authorization ?? '')?.[1] ?? (u.searchParams.get('X-Amz-Signature') ? u.searchParams.get('X-Amz-Credential') : null);
  if (!/^kunci-uji\/\d{8}\/us-east-1\/s3\//.test(kredensial ?? '')) return void res.writeHead(403).end();
  const k = u.pathname;
  if (req.method === 'PUT') {
    isi.set(k, { buf: Buffer.concat(parts), type: String(req.headers['content-type']) });
    return void res.writeHead(200).end();
  }
  const o = isi.get(k);
  if (!o) return void res.writeHead(404).end(req.method === 'HEAD' ? undefined : '<Error><Code>NoSuchKey</Code></Error>');
  res.writeHead(200, { 'content-type': o.type, 'content-length': o.buf.length }).end(req.method === 'HEAD' ? undefined : o.buf);
});
await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok));
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rajaemas-s3-'));
Object.assign(process.env, {
  S3_ENDPOINT: `http://127.0.0.1:${(fake.address() as any).port}/`,
  S3_BUCKET: 'ember',
  S3_ACCESS_KEY_ID: 'kunci-uji',
  S3_SECRET_ACCESS_KEY: 'rahasia-uji',
  S3_REGION: '',
  STORAGE_DIR: dir,
  DATABASE_URL: 'postgres://tidak-dipakai@127.0.0.1:1/x',
});
const { saveFile, readStored, unggahTertunda, fileRoutes } = await import('./storage.ts');
const app = Fastify();
await app.register(fileRoutes);
test.after(async () => {
  fake.close();
  await app.close();
  await fs.rm(dir, { recursive: true, force: true });
});
const foto = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#777', noise: { type: 'gaussian', mean: 128, sigma: 30 } } }).jpeg({ quality: 95 }).toBuffer();

test('foto masuk bucket, lebih kecil, dan terbaca lewat /files', async () => {
  const asli = await foto(3000, 2000);
  const rel = await saveFile('baki', asli);
  const o = isi.get(`/ember/${rel}`)!;
  assert.equal(o.type, 'image/jpeg');
  assert.ok(o.buf.length < asli.length / 2);
  const m = await sharp(o.buf).metadata();
  assert.deepEqual([m.width, m.height], [1280, 853]);
  await assert.rejects(fs.access(path.join(dir, rel)));
  // Not read through the server: a redirect to a short presigned URL, the browser fetches it from the bucket.
  const r = await app.inject(`/files/${rel}`);
  assert.equal(r.statusCode, 302);
  const lokasi = new URL(String(r.headers.location));
  assert.equal(lokasi.pathname, `/ember/${rel}`);
  assert.equal(lokasi.searchParams.get('X-Amz-Expires'), '600');
  assert.ok(lokasi.searchParams.get('X-Amz-Signature'));
  assert.equal((await app.inject(`/files/${rel}`)).headers.location, r.headers.location, 'same URL within the window: the browser can cache it');
  const dariBucket = await fetch(lokasi);
  assert.equal(dariBucket.status, 200);
  assert.equal(dariBucket.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await dariBucket.arrayBuffer()), o.buf);
});

test('KTP PNG menjadi JPG 2000 px; tanda tangan, PDF, bahan latih dan gambar rusak tidak diubah', async () => {
  const ktp = await saveFile('ktp', await sharp(await foto(2600, 1600)).png().toBuffer(), 'png');
  assert.match(ktp, /\.jpg$/);
  assert.equal((await sharp(await readStored(ktp)).metadata()).width, 2000);
  // a KTP JPEG already sent at 2000 px (as the console does) is stored at most half its size
  const kirim = await sharp(await foto(2000, 1260)).jpeg({ quality: 88 }).toBuffer();
  const ktp2 = await saveFile('ktp', kirim, 'jpg');
  assert.ok((await readStored(ktp2)).length <= kirim.length * 0.5, 'KTP ≤ 50% dari JPEG asli');
  const png = await sharp(await foto(2600, 900)).png().toBuffer();
  for (const [folder, buf, ext] of [['ttd', png, 'png'], ['bukti', Buffer.from('%PDF-1.4 uji'), 'pdf'], ['latih-air', await foto(1920, 1080), 'jpg'], ['timbangan', Buffer.from('bukan gambar'), 'jpg']] as const) {
    const rel = await saveFile(folder, buf, ext);
    assert.ok(rel.endsWith('.' + ext));
    assert.deepEqual(await readStored(rel), buf);
  }
});

test('KTP, surat bermeterai dan path aneh tidak terbuka lewat /files', async () => {
  const ktp = await saveFile('ktp', Buffer.from('x'));
  const pdf = await saveFile('meterai', Buffer.from('x'), 'pdf');
  const ok = await saveFile('air', Buffer.from('x'));
  for (const u of [ktp, pdf, '/' + ktp, ktp.replace('ktp', '%6btp'), ktp.replace('ktp', '%256btp'), ktp.replace('ktp', 'KTP'), ok.replace('air/', 'air/../ktp/'), 'air/%2e%2e/' + ktp, '..%2f..%2fetc%2fpasswd'])
    assert.equal((await app.inject(`/files/${u}`)).statusCode, 404, u);
  // A file the bucket does not have: the presigned URL answers 404 itself.
  const tidakAda = await app.inject('/files/air/2026-01-01/tidak-ada.jpg');
  assert.equal(tidakAda.statusCode, 302);
  assert.equal((await fetch(String(tidakAda.headers.location))).status, 404);
  // Private files only through a link signed after the access check.
  assert.equal((await app.inject(`/api/berkas/${ktp}`)).statusCode, 403);
  assert.equal((await app.inject(`/api/berkas/${ktp}?e=9999999999&t=${'A'.repeat(43)}`)).statusCode, 403);
});

test('S3 putus: foto tetap tersimpan di server, lalu diunggah; file lama ikut pindah', async () => {
  const lama = 'ttd/2026-11-25/1764000000000-abcd1234.png';
  await fs.mkdir(path.dirname(path.join(dir, lama)), { recursive: true });
  await fs.writeFile(path.join(dir, lama), 'lama');
  await fs.writeFile(path.join(dir, 'catatan.txt'), 'bukan file kami');
  const jauh = await saveFile('air', Buffer.from('hanya di S3'));
  mati = true;
  const rel = await saveFile('air', Buffer.from('saat putus'));
  assert.equal(isi.has(`/ember/${rel}`), false);
  assert.equal((await readStored(rel)).toString(), 'saat putus');
  // The local copy is served from this server's disk; a file only in the (unreachable) bucket is the bucket's error.
  assert.equal((await app.inject(`/files/${rel}`)).body, 'saat putus');
  assert.equal((await fetch(String((await app.inject(`/files/${jauh}`)).headers.location))).status, 403);
  assert.equal((await unggahTertunda()).unggah, 0);
  mati = false;
  assert.deepEqual(await unggahTertunda(), { unggah: 2, gagal: 0 });
  assert.equal(isi.get(`/ember/${rel}`)!.buf.toString(), 'saat putus');
  assert.equal(isi.get(`/ember/${lama}`)!.type, 'image/png');
  assert.deepEqual(await unggahTertunda(), { unggah: 0, gagal: 0 });
  assert.equal((await fs.readFile(path.join(dir, lama))).toString(), 'lama');
});
