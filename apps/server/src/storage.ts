import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AwsClient } from 'aws4fetch';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import sharp from 'sharp';
import { env } from './env.ts';

/**
 * Evidence files (photos, signatures, transfer proofs, ID cards, PDFs). The database keeps only the relative
 * path. With S3_* filled the files live in that (private) bucket; otherwise in STORAGE_DIR.
 * When the bucket cannot be reached the counter keeps working: the file waits in STORAGE_DIR and
 * unggahTertunda() uploads it later.
 */
const s3 = env.s3 ? new AwsClient({ accessKeyId: env.s3.keyId, secretAccessKey: env.s3.secret, region: env.s3.region, service: 's3', retries: 2, initRetryMs: 200 }) : null;

const TYPE: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf', svg: 'image/svg+xml' };
const typeOf = (rel: string) => TYPE[path.extname(rel).slice(1).toLowerCase()] ?? 'application/octet-stream';
/** Exactly what saveFile makes: <folder>/<date>/<name>.<ext>. Anything else (.., %, other case) is not ours. */
const REL = /^[a-z][a-z-]*\/\d{4}-\d{2}-\d{2}\/[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp|pdf)$/;
/**
 * Brand assets (the logo) in the bucket under brand/: put there once by hand, never by users. A copy ships in
 * assets/brand/ and is served when the bucket does not have it (S3 not set up, local development).
 */
const BRAND = /^brand\/([a-z0-9-]+\.(svg|png))$/;
const brandLokal = (nama: string) => new URL(`../assets/brand/${nama}`, import.meta.url);
const abs = (rel: string) => path.join(env.storageDir, rel);

async function s3Fetch(method: 'GET' | 'PUT' | 'HEAD', rel: string, body?: Buffer): Promise<Response> {
  const res = await s3!.fetch(`${env.s3!.endpoint}/${env.s3!.bucket}/${rel}`, {
    method,
    body: body && new Uint8Array(body),
    headers: body ? { 'content-type': typeOf(rel) } : undefined,
    signal: AbortSignal.timeout(method === 'PUT' ? 8_000 : 15_000),
  });
  if (res.ok || (res.status === 404 && method !== 'PUT')) return res;
  const kode = /<Code>(\w+)<\/Code>/.exec(await res.text().catch(() => ''))?.[1] ?? '';
  throw new Error(`S3 ${method} ${res.status} ${kode}`.trim());
}

// Longest side in px and JPEG quality. ID cards and transfer proofs stay sharper: people read the small text.
// Not listed = stored as it came (signatures and PDFs are hashed or signed, latih-air is training material).
// mozjpeg: the same quality in a smaller file.
const KOMPRES: Record<string, { sisi: number; mutu: number; /** target size vs. the original; the quality steps down to mutuMin until reached */ target?: number; mutuMin?: number }> = {
  timbangan: { sisi: 1280, mutu: 80 },
  air: { sisi: 1280, mutu: 80 },
  baki: { sisi: 1280, mutu: 80 },
  'xrf-device': { sisi: 1280, mutu: 80 },
  // KTP: at most half the original JPEG (the browser already sends a ~2000 px JPEG); quality not below 65 so the NIK stays readable.
  ktp: { sisi: 2000, mutu: 85, target: 0.5, mutuMin: 65 },
  bukti: { sisi: 2400, mutu: 88 },
  // required letters (parent's consent, Surat Kuasa): handwriting must stay readable
  'berkas-wajib': { sisi: 2400, mutu: 88 },
  promo: { sisi: 1920, mutu: 85 },
  // Device-camera originals: full resolution up to 4K (detail for later checks), compressed like a phone photo.
  mentah: { sisi: 3840, mutu: 85 },
  // Customer-tablet front camera, one photo per step: small (documentation, not detail).
  tablet: { sisi: 1280, mutu: 72 },
};

/** Smaller JPEG of a photo; the original when that is not smaller or the picture cannot be read. */
export async function kompres(folder: string, buf: Buffer, ext: string): Promise<{ buf: Buffer; ext: string }> {
  const k = KOMPRES[folder];
  if (!k || ext === 'pdf') return { buf, ext };
  try {
    const kecil = await sharp(buf)
      .autoOrient()
      .resize({ width: k.sisi, height: k.sisi, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#fff' })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const jpeg = (mutu: number) => sharp(kecil.data, { raw: kecil.info }).jpeg({ quality: mutu, mozjpeg: true }).toBuffer();
    let out = await jpeg(k.mutu);
    if (k.target) {
      // step the quality down until the target size is reached (or the floor)
      for (let mutu = k.mutu - 5; out.length > buf.length * k.target && mutu >= (k.mutuMin ?? k.mutu); mutu -= 5) out = await jpeg(mutu);
      return out.length < buf.length ? { buf: out, ext: 'jpg' } : { buf, ext };
    }
    // A second JPEG round costs detail: only when it really saves space.
    return out.length < buf.length * 0.8 ? { buf: out, ext: 'jpg' } : { buf, ext };
  } catch {
    return { buf, ext };
  }
}

async function simpanLokal(rel: string, buf: Buffer) {
  await fs.mkdir(path.dirname(abs(rel)), { recursive: true });
  await fs.writeFile(abs(rel), buf);
}

/** Saves a file and returns its relative path. */
export async function saveFile(folder: string, asli: Buffer, extAsli = 'jpg', terkompres = false): Promise<string> {
  const { buf, ext } = terkompres ? { buf: asli, ext: extAsli } : await kompres(folder, asli, extAsli);
  const day = new Date().toISOString().slice(0, 10);
  const rel = path.posix.join(folder, day, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`);
  if (!s3) {
    await simpanLokal(rel, buf);
    return rel;
  }
  try {
    await s3Fetch('PUT', rel, buf);
  } catch (err) {
    console.error(`[s3] ${rel} belum terunggah, disimpan dulu di server:`, err instanceof Error ? err.message : err);
    await simpanLokal(rel, buf);
  }
  return rel;
}

/** Content of a stored file. Throws when it is nowhere (code ENOENT) or S3 fails and there is no local copy. */
export async function readStored(rel: string): Promise<Buffer> {
  let gagal: unknown;
  if (s3) {
    try {
      const res = await s3Fetch('GET', rel);
      if (res.ok) return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      gagal = err;
    }
  }
  try {
    return await fs.readFile(abs(rel)); // before S3 was used, or still waiting for its upload
  } catch (err) {
    throw gagal ?? err;
  }
}

export const fileUrl = (rel: string | null | undefined) => (rel ? `/files/${rel}` : null);

/** Present in STORAGE_DIR on this pod (no S3, waiting for its upload, or from before S3)? */
const adaLokal = (rel: string) =>
  fs.access(abs(rel)).then(
    () => true,
    () => false,
  );

/**
 * Presigned S3 GET, valid ttlSec seconds. The signing time is rounded down to a window of ttlSec/2, so the same file
 * gets the same URL for a while and the browser can cache the image instead of fetching it again on every page;
 * the URL still stays valid at least ttlSec/2 after it was handed out.
 */
async function presignS3(rel: string, ttlSec: number): Promise<string> {
  const jendela = Math.max(1, Math.floor(ttlSec / 2)) * 1000;
  const datetime = new Date(Math.floor(Date.now() / jendela) * jendela).toISOString().replace(/[:-]|\.\d{3}/g, '');
  const url = new URL(`${env.s3!.endpoint}/${env.s3!.bucket}/${rel}`);
  url.searchParams.set('X-Amz-Expires', String(ttlSec));
  const signed = await s3!.sign(url.toString(), { method: 'GET', aws: { signQuery: true, datetime } });
  return signed.url;
}

const tandaLokal = (rel: string, exp: number) => crypto.createHmac('sha256', env.secret).update(`berkas\n${rel}\n${exp}`).digest('base64url');

/**
 * A short-lived link to a stored file that works without the login header (an <img src>, a new tab), handed out
 * only after the route has checked who may see the file. With S3 it is a presigned bucket URL, so the bytes go
 * from the bucket to the browser without passing through (and being buffered in) this pod. A file that only
 * exists in STORAGE_DIR gets a signed /api/berkas link to this server instead, streamed from disk.
 */
export async function signedFileUrl(rel: string, ttlSec: number): Promise<string> {
  if (s3 && !(await adaLokal(rel))) return presignS3(rel, ttlSec);
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  return `/api/berkas/${rel}?e=${exp}&t=${tandaLokal(rel, exp)}`;
}

/** Validity of links to private files (KTP, raw photos, tablet photos) after the access check, in seconds. */
export const PRIBADI_TTL = 120;

/**
 * Answers a guarded file route once access is checked (and audited): ?url=1 gets JSON { url, expiresIn } for an
 * <img src> or a new tab; otherwise a redirect to the same short-lived link. Either way the file is not read
 * through this pod.
 */
export async function kirimFilePribadi(req: FastifyRequest, reply: FastifyReply, rel: string) {
  const url = await signedFileUrl(rel, PRIBADI_TTL);
  reply.header('cache-control', 'private, no-store');
  if ((req.query as { url?: string }).url === '1') return { url, expiresIn: PRIBADI_TTL };
  return reply.code(302).header('location', url).send();
}

/** Streams a file in STORAGE_DIR (no full read into memory); null when it is not there. */
async function kirimLokal(reply: FastifyReply, rel: string, cache: string) {
  if (!(await adaLokal(rel))) return null;
  return reply.type(typeOf(rel)).header('cache-control', cache).send(createReadStream(abs(rel)));
}

/** Validity of the presigned URL behind GET /files/<rel> (evidence photos, proofs, signatures), in seconds. */
const FILE_TTL = 10 * 60;

/** GET /files/<rel>. ID cards and stamped letters have their own guarded routes. */
export async function fileRoutes(app: FastifyInstance) {
  // Signed links from signedFileUrl() for files kept on this server's disk (KTP and other private photos included):
  // the route that made the link already checked access, the signature and expiry are checked here.
  app.get('/api/berkas/*', async (req, reply) => {
    const rel = (req.params as { '*': string })['*'];
    const { e, t } = req.query as { e?: string; t?: string };
    const exp = Number(e);
    const ok =
      REL.test(rel) &&
      Number.isInteger(exp) &&
      exp >= Date.now() / 1000 &&
      typeof t === 'string' &&
      t.length === 43 &&
      crypto.timingSafeEqual(Buffer.from(t), Buffer.from(tandaLokal(rel, exp)));
    if (!ok) return reply.code(403).send({ error: 'Tautan file tidak sah atau sudah kedaluwarsa' });
    const lokal = await kirimLokal(reply, rel, 'private, no-store');
    if (lokal) return lokal;
    try {
      return reply.type(typeOf(rel)).header('cache-control', 'private, no-store').send(await readStored(rel));
    } catch {
      return reply.code(404).send({ error: 'Not found' });
    }
  });
  app.get('/files/*', async (req, reply) => {
    const rel = (req.params as { '*': string })['*'];
    const brand = BRAND.exec(rel);
    if (brand) {
      let buf: Buffer;
      try {
        buf = await readStored(rel);
      } catch {
        buf = await fs.readFile(brandLokal(brand[1])).catch(() => Buffer.alloc(0));
        if (!buf.length) return reply.code(404).send({ error: 'Not found' });
      }
      // An SVG opened on its own must not run anything (no script, no outside requests).
      if (brand[2] === 'svg') reply.header('content-security-policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox");
      // The logo may be replaced under the same name: cached one hour, then checked again.
      return reply.type(typeOf(rel)).header('cache-control', 'public, max-age=3600').send(buf);
    }
    if (!REL.test(rel) || /^(ktp|meterai|mentah|tablet|berkas-wajib|kuasa)\//.test(rel)) return reply.code(404).send({ error: 'Not found' });
    try {
      // Names are unique and files never change.
      const lokal = await kirimLokal(reply, rel, 'private, max-age=86400, immutable');
      if (lokal) return lokal;
      if (s3) {
        // From the bucket straight to the browser: a short presigned URL instead of reading the file through this pod.
        // The redirect itself is cached a little shorter than the URL's guaranteed remaining validity.
        const url = await presignS3(rel, FILE_TTL);
        return reply.code(302).header('location', url).header('cache-control', `private, max-age=${Math.floor(FILE_TTL / 2) - 30}`).send();
      }
      const err = Object.assign(new Error('not found'), { code: 'ENOENT' });
      throw err;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return reply.code(404).send({ error: 'Not found' });
      req.log.error({ err }, 'file tidak terbaca');
      return reply.code(502).send({ error: 'Penyimpanan file sedang tidak bisa dihubungi' });
    }
  });
}

const sudah = new Set<string>();
/**
 * Uploads every file in STORAGE_DIR that the bucket does not have yet: files that waited for S3, and old files
 * from before S3 (or restored from a backup). The local copies are kept.
 */
export async function unggahTertunda(): Promise<{ unggah: number; gagal: number }> {
  const n = { unggah: 0, gagal: 0 };
  if (!s3) return n;
  const semua = await fs.readdir(env.storageDir, { recursive: true }).catch(() => [] as string[]);
  for (const f of semua) {
    const rel = f.split(path.sep).join('/');
    if (sudah.has(rel) || !REL.test(rel)) continue;
    try {
      const buf = await fs.readFile(abs(rel));
      const ada = await s3Fetch('HEAD', rel);
      if (!ada.ok || Number(ada.headers.get('content-length')) !== buf.length) {
        await s3Fetch('PUT', rel, buf);
        n.unggah++;
      }
      sudah.add(rel);
    } catch (err) {
      n.gagal++;
      console.error(`[s3] ${rel} gagal diunggah:`, err instanceof Error ? err.message : err);
      if (n.gagal >= 3) break; // S3 is down: try again next round
    }
  }
  if (n.unggah) console.log(`[s3] ${n.unggah} file dari ${env.storageDir} sudah diunggah ke bucket ${env.s3!.bucket}`);
  return n;
}

export function startStorage() {
  if (!s3) {
    console.log(`[file] disimpan di ${env.storageDir} (S3 belum diatur)`);
    return;
  }
  console.log(`[file] disimpan di S3, bucket ${env.s3!.bucket}`);
  let jalan = false;
  const putaran = async () => {
    if (jalan) return;
    jalan = true;
    await unggahTertunda().catch((err) => console.error('[s3]', err));
    jalan = false;
  };
  void putaran();
  setInterval(putaran, 5 * 60_000).unref();
}
