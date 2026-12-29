import fs from 'node:fs';
import path from 'node:path';
import Fastify, { LogController } from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { env } from './env.ts';
import { applySchema } from './db.ts';
import { bootstrap } from './bootstrap.ts';
import { fileRoutes, startStorage } from './storage.ts';
import { routes } from './routes.ts';
import { crmRoutes } from './crm.ts';
import { startHargaSync } from './harga.ts';
import { startHargaJualSync } from './hargajual.ts';
import { startCrmStaffSync } from './crmsource.ts';
import { startReiSync } from './reisource.ts';
import { startKaryawanSync } from './karyawansource.ts';
import { startMeterai } from './meterai.ts';
import { antrianRoutes, startAntrian } from './antrian.ts';
import { startIonbitKunjungan } from './ionbitkunjungan.ts';
import { startCustomerVerifiedPublisher } from './customerverified.ts';
import { startBackplane } from './backplane.ts';
import { startPengaturan } from './pengaturan.ts';
import { startKonfirmasiHarga } from './routes/konfirmasiharga.ts';
import { metricsRoutes } from './metrics.ts';
import { edgeOtaRoutes } from './edgeota.ts';
import { isLeader, onLeadership, startLeaderElection, withSchemaLock } from './leader.ts';

// Logging: Fastify's own request logging printed two info lines per request (incoming + completed), which in
// production was most of the log volume. Now one compact line per request from the onResponse hook below, and in
// production only from LOG_LEVEL (default warn): errors (5xx) and slow requests. LOG_LEVEL=info shows every request.
const app = Fastify({ logger: { level: env.logLevel }, logController: new LogController({ disableRequestLogging: true }), bodyLimit: 2 * 1024 * 1024 });
app.addHook('onResponse', async (req, reply) => {
  const ms = Math.round(reply.elapsedTime);
  const lvl = reply.statusCode >= 500 ? 'error' : ms >= 3000 ? 'warn' : 'info';
  // Path only: query strings can carry tokens (/ws?token=, signed file links).
  req.log[lvl](`${req.method} ${req.url.split('?')[0]} ${reply.statusCode} ${ms}ms`);
});

// The database may still be starting (docker compose) or briefly unreachable: retry for ~2 minutes
// with a clear message instead of crashing on the first attempt.
for (let attempt = 1; ; attempt++) {
  try {
    // Many processes boot at once (cluster workers × replicas): one at a time applies the
    // pending migrations (sql/migrations) and bootstraps, the rest wait on the lock and then find everything in place.
    await withSchemaLock(async () => {
      await applySchema((m) => console.log(m));
      await bootstrap((m) => console.log(m));
    });
    break;
  } catch (e: any) {
    const why = e.code === 'ECONNREFUSED' || e.code === 'ETIMEDOUT' || e.code === 'ENOTFOUND' ? `${e.code} ${e.address ?? e.hostname ?? ''}` : e.message;
    if (attempt >= 24) throw e;
    console.warn(`[db] database belum bisa dihubungi (${why}) — coba lagi 5 detik (${attempt}/24). Cek DATABASE_URL & firewall/allowlist IP.`);
    await new Promise((r) => setTimeout(r, 5000));
  }
}
// Redis backplane between processes + one leader for the background loops (Fase 2 ketahanan).
startBackplane();
// Settings a superadmin switches in the app (e-meterai on/off): every process keeps them in memory.
await startPengaturan();
startLeaderElection();
// Official gold prices (api-harga): every process loads the database copy; only the leader
// fetches the API and writes the copy, followers re-read it (see harga.ts).
await startHargaSync(isLeader);
await startHargaJualSync(isLeader);
fs.mkdirSync(env.storageDir, { recursive: true });
// Loops with side effects run on the leader only, however many processes serve traffic.
onLeadership(() => {
  // Branches from the RajaEmas CRM (CRM_API_URL / CRM_API_KEY), and its CS only with CS_SUMBER=crm: every 30 minutes.
  const crmPertama = startCrmStaffSync();
  // Name, address, phone, hours of each branch from the REI API (REI_API_KEY): after the CRM, then every 6 hours.
  const reiPertama = startReiSync(crmPertama);
  // Head Store, Vice Head and CS accounts from the REI employee data (KARYAWAN_API_KEY): after REI, then every 6 hours.
  startKaryawanSync(reiPertama);
  // E-meterai queue for signed ownership letters (EZMETERAI_API_KEY).
  startMeterai();
  // Price-change requests Finance did not answer within 30 minutes: the latest price applies.
  startKonfirmasiHarga();
  // Service status for the queue machine (ANTRIAN_API_KEY).
  startAntrian();
  // Customer visits from the old CRM IONBIT (its transactions), for CRM NEW at /api/crm/v1/ionbit-visits: every 30 minutes.
  startIonbitKunjungan();
  // Customer verified outbox -> rapig-system /customer-verified (+ backfill startup idempoten).
  startCustomerVerifiedPublisher();
  // Evidence files: S3 (S3_*) or STORAGE_DIR; the retry uploader runs once, on the leader.
  startStorage();
});

await app.register(cors, { origin: true });
await app.register(websocket, { options: { maxPayload: 8 * 1024 * 1024 } });
// Security headers on every response: HTTPS only (HSTS), no MIME sniffing, no framing by other sites,
// referrer limited to the origin, camera only for this site (KTP / gold photos), no mic / location.
app.addHook('onSend', async (_req, reply, payload) => {
  reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-Frame-Options', 'SAMEORIGIN');
  reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  reply.header('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  return payload;
});
// KTP photos are private: only served through GET /api/tx/:id/ktp (staff login); raw photos through GET /api/foto-mentah/:id.
// Stamped letters carry the full ID number: only through GET /api/public/dokumen/:slug/pdf (signed link).
app.addHook('onRequest', async (req, reply) => {
  let p = req.url.split('?')[0];
  try {
    p = decodeURIComponent(p);
  } catch {
    return reply.code(400).send({ error: 'Bad request' });
  }
  p = path.posix.normalize(p.replace(/\\/g, '/').replace(/\/+/g, '/')).toLowerCase();
  if (p.startsWith('/files/ktp') || p.startsWith('/files/meterai') || p.startsWith('/files/mentah') || p.startsWith('/files/tablet') || p.startsWith('/files/kuasa')) return reply.code(404).send({ error: 'Not found' });
});
await app.register(fileRoutes);
await app.register(routes);
// API CRM (read-only, kunci API) — dokumentasi: docs/CRM-API.md
await app.register(crmRoutes, { prefix: '/api/crm/v1' });
// API mesin antrian (status layanan per counter) — dokumentasi: docs/ANTRIAN-API.md
await app.register(antrianRoutes, { prefix: '/api/antrian/v1' });

app.get('/api/health', async () => ({ ok: true }));
// Prometheus (DevOps): lalu lintas frame kamera per counter; mati bila METRICS_TOKEN kosong.
await app.register(metricsRoutes);
// Update jarak jauh edge Linux: daftar versi & pemicu untuk watcher DevOps (EDGE_OTA_TOKEN).
await app.register(edgeOtaRoutes);

// Web app manifest, so Chrome on Android can install the app full screen like a native app.
// The start page differs: staff open /admin; a customer tablet opens its own /tablet/<token>.
app.get('/api/manifest.webmanifest', async (req, reply) => {
  const start = String((req.query as { start?: string }).start ?? '');
  const tablet = /^\/tablet(\/[A-Za-z0-9_-]{8,64})?$/.test(start);
  const icons = [
    { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ];
  reply.type('application/manifest+json').header('cache-control', 'no-cache');
  return tablet
    ? {
        id: start,
        name: 'Raja Emas — Tablet Pelanggan',
        short_name: 'Tablet Pelanggan',
        start_url: start,
        scope: '/tablet/',
        display: 'fullscreen',
        orientation: 'any',
        background_color: '#2a1338',
        theme_color: '#3a1b47',
        icons,
      }
    : {
        id: '/admin',
        name: 'Raja Emas — Petugas',
        short_name: 'Raja Emas CS',
        start_url: '/admin',
        scope: '/',
        display: 'standalone',
        orientation: 'any',
        background_color: '#fff7fb',
        theme_color: '#3a1b47',
        icons,
      };
});

// Production: the same process serves the built web app (apps/web/dist), so one domain
// covers the pages, /api, /ws and /files. Page routes such as /admin or /tablet do not exist
// as files — they fall back to index.html and React Router picks the page.
const webDist = env.webDist;
const hasWeb = fs.existsSync(path.join(webDist, 'index.html'));
if (hasWeb) {
  await app.register(fastifyStatic, { root: webDist, prefix: '/', decorateReply: false, wildcard: false, index: false });
  app.get('/*', (req, reply) => {
    const p = req.url.split('?')[0];
    const file = path.join(webDist, path.posix.normalize(p));
    if (p !== '/' && !p.includes('/.') && file.startsWith(webDist + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      const long = p.startsWith('/assets/');
      reply.header('cache-control', long ? 'public, max-age=31536000, immutable' : 'no-cache');
      return reply.type(contentType(file)).send(fs.createReadStream(file));
    }
    if (p.startsWith('/api/crm/'))
      return reply.code(404).send({ error: { code: 'not_found', message: 'Endpoint tidak ada — lihat /api/crm/v1/openapi.yaml' } });
    // Public document links end in "<id>.<signature>": the dot is not a file extension, so these pages
    // always get the app (otherwise nota/laporan/dokumen links shared on WhatsApp would 404).
    const page = /^\/(nota|hasil|laporan|dokumen|berkas|tablet|tampilan)\//.test(p);
    // A missing file is never cached: during a rolling deploy a new page can ask an old instance for a new chunk,
    // and a cached 404 (Cloudflare gives responses without cache-control 4 hours) would keep the app blank afterwards.
    if (/^\/(api|ws|files)(\/|$)/.test(p) || (path.extname(p) && !page)) return reply.code(404).header('cache-control', 'no-store').send({ error: 'Not found' });
    reply.header('cache-control', 'no-cache');
    return reply.type('text/html; charset=utf-8').send(fs.createReadStream(path.join(webDist, 'index.html')));
  });
}

function contentType(file: string) {
  const types: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.json': 'application/json',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.txt': 'text/plain; charset=utf-8',
    '.webmanifest': 'application/manifest+json',
  };
  return types[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

await app.listen({ port: env.port, host: '0.0.0.0' });
console.log(hasWeb ? `Web: ${webDist}` : `Web belum dibuild (${webDist}) — jalankan "npm run build"`);
console.log(
  env.aiEnabled
    ? `AI: timbangan ${env.aiModelScale} (cek ${env.aiModelScaleVerify}), KTP ${env.aiModelKtp}, XRF ${env.aiModelXrf}`
    : 'AI nonaktif (input manual + foto)',
);
