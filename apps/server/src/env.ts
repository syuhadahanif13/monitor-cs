import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import { fileURLToPath } from 'node:url';

// .env fills only what the process does not already have: process.loadEnvFile overwrote variables set by the
// caller, so `npm run dev` could not switch integrations off and tests ran against the database in .env.
// Tests never reach the real CRM from .env either (a test that needs one sets its own stand-in before importing).
// Outside services a test must never reach with the values in .env (production): a test that needs one sets its own.
const HANYA_BUKAN_TES = new Set(['S3_BUCKET', 'S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'CRM_API_URL', 'CRM_API_KEY', 'ANTRIAN_WEBHOOK_URL', 'ANTRIAN_API_KEY', 'WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'WA_WEBHOOK_URL', 'RAPIG_WORKER_URL', 'RAPIG_WORKER_TOKEN', 'RAPIG_SYSTEM_URL', 'RAPIG_SYSTEM_TOKEN', 'RAPIG_API_URL', 'RAPIG_API_KEY', 'RAPIG_HMAC_SECRET', 'APP_ENV', 'IDV_MOCK']);
if (fs.existsSync('.env')) {
  for (const [k, v] of Object.entries(util.parseEnv(fs.readFileSync('.env', 'utf8'))))
    if (process.env[k] === undefined && !(process.env.TEST_DATABASE_URL && HANYA_BUKAN_TES.has(k))) process.env[k] = v;
}
// Tests: never any database other than TEST_DATABASE_URL (on 2026-12-09 test syncs reached production this way).
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

/** Object storage for the evidence files. All four or none: half a setting would quietly lose files again. */
function s3Env() {
  const v = {
    endpoint: (process.env.S3_ENDPOINT || '').trim().replace(/\/+$/, ''),
    bucket: (process.env.S3_BUCKET || '').trim(),
    keyId: (process.env.S3_ACCESS_KEY_ID || '').trim(),
    secret: (process.env.S3_SECRET_ACCESS_KEY || '').trim(),
  };
  // Without a bucket S3 is off
  if (!v.bucket) return null;
  if (!v.endpoint || !v.keyId || !v.secret) throw new Error('S3_BUCKET diisi, tetapi S3_ENDPOINT, S3_ACCESS_KEY_ID, atau S3_SECRET_ACCESS_KEY masih kosong');
  if (!/^https?:\/\//.test(v.endpoint)) v.endpoint = `https://${v.endpoint}`;
  return { ...v, region: (process.env.S3_REGION || '').trim() || 'us-east-1' };
}

// The SDK adds /v1 itself.
const aiBaseUrl = (process.env.AI_BASE_URL || '').trim().replace(/\/+$/, '').replace(/\/v1$/, '');

/** APP_ENV: hanya staging/dev/development yang dikenal selain production; nilai lain = production. */
export function parseAppEnv(v: string | undefined): 'production' | 'staging' | 'dev' {
  const s = (v || '').trim().toLowerCase();
  if (s === 'staging') return 'staging';
  if (s === 'dev' || s === 'development') return 'dev';
  return 'production';
}

/** IDV mock (verifikasi KTP dummy untuk uji staging) tidak pernah hidup di production. */
export function idvMockAllowed(appEnv: string | undefined, flag: string | undefined): boolean {
  return parseAppEnv(appEnv) !== 'production' && ['1', 'true'].includes((flag || '').trim().toLowerCase());
}

const daftar = (v: string | undefined) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);
/** Seconds from the environment; unlike angka, 0 is a value of its own. */
const detik = (v: string | undefined, bawaan: number, min: number, max: number) =>
  (v ?? '').trim() !== '' && Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Math.round(Number(v)))) : bawaan;
const angka = (v: string | undefined, bawaan: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number(v)) || bawaan));
function rentang(v: string | undefined): [number, number] | null {
  const m = /^(\d+)-(\d+)$/.exec((v || '').trim());
  return m && +m[1] >= 1024 && +m[2] <= 65535 && +m[1] < +m[2] ? [+m[1], +m[2]] : null;
}

export const env = {
  port: Number(process.env.PORT ?? 8787),
  // Multi-process resilience (Fase 2): Redis pub/sub backplane between processes, and how many
  // cluster workers this pod forks. Both default to the old single-process behaviour.
  redisUrl: (process.env.REDIS_URL || '').trim(),
  /**
   * Redis servers for the camera frames and snapshots only, comma-separated (production: 2 shards). Empty = frames go
   * through REDIS_URL as before. Every process must have the same list in the same order: it decides a counter's shard.
   */
  frameRedisUrls: (process.env.REDIS_URL || '').trim() ? (process.env.FRAME_REDIS_URLS || '').split(',').map((s) => s.trim()).filter(Boolean) : [],
  /** Camera pictures a second the server takes per camera (preview at the counter); more is dropped. */
  frameMaxFps: Math.min(20, Math.max(0.5, Number(process.env.FRAME_MAX_FPS || 5) || 5)),
  /**
   * H.264 video from the edge to the browsers (WebRTC, video.ts): off (default: JPEG as before) | pilot (counter ids or
   * branch codes in H264_PILOT) | on. Only edges that report H.264; the rest stay JPEG.
   */
  h264Stream: (['pilot', 'on'].includes((process.env.H264_STREAM || '').trim()) ? (process.env.H264_STREAM || '').trim() : 'off') as 'off' | 'pilot' | 'on',
  h264Pilot: daftar(process.env.H264_PILOT).map((s) => s.toLowerCase()),
  /** What the edge encodes; sent with every h264_start. */
  h264Width: angka(process.env.H264_WIDTH, 960, 320, 1920),
  h264Fps: angka(process.env.H264_FPS, 15, 1, 30),
  h264Bitrate: angka(process.env.H264_KBPS, 800, 100, 8000) * 1000,
  h264Gop: angka(process.env.H264_GOP, 25, 1, 300),
  /**
   * H.265 (HEVC) preferred over H.264 where the edge (Cedar VE omxh265videoenc) and the browser (Chrome 136+ /
   * Safari 18+ with hardware HEVC; Firefox has no HEVC WebRTC) both can. Follows the H264_STREAM gate above;
   * H265_STREAM=off is the kill switch back to H.264 only. H265_KBPS empty = 65% of H264_KBPS.
   */
  h265Stream: (process.env.H265_STREAM || '').trim() === 'off' ? ('off' as const) : ('on' as const),
  h265Bitrate: angka(process.env.H265_KBPS, 0, 0, 8000) * 1000 || Math.round(angka(process.env.H264_KBPS, 800, 100, 8000) * 1000 * 0.65),
  /**
   * Live pictures as WebP instead of JPEG, encoded on edges without H.264: off (default) | pilot (counter ids or branch
   * codes in FRAME_WEBP_PILOT) | on. Photo proof and readings stay JPEG (one a second). See video.ts.
   */
  // Snapshots of camera pictures in Redis for photo proof / AI on other processes: 'permintaan' (default) writes one only when
  // a process asks for it; 'berkala' writes the newest picture of every camera about once a second, as before 2026-12.
  frameSnapshot: ((process.env.FRAME_SNAPSHOT || '').trim() === 'berkala' ? 'berkala' : 'permintaan') as 'berkala' | 'permintaan',
  // After a process starts it also writes them once a second for this long, so servers of the previous version that are
  // still running during a rolling deploy (they only read the key) keep their photo proof.
  frameSnapshotPeralihanMs: detik(process.env.FRAME_SNAPSHOT_PERALIHAN_DETIK, 600, 0, 86_400) * 1000,
  frameWebp: (['pilot', 'on'].includes((process.env.FRAME_WEBP || '').trim()) ? (process.env.FRAME_WEBP || '').trim() : 'off') as 'off' | 'pilot' | 'on',
  frameWebpPilot: daftar(process.env.FRAME_WEBP_PILOT).map((s) => s.toLowerCase()),
  frameWebpQuality: angka(process.env.FRAME_WEBP_QUALITY, 60, 20, 95),
  /** UDP ports for WebRTC, "40000-40399"; must be open to the browsers. Empty = default 40000-40399 (video.ts: an ephemeral UDP bind crashes cluster workers). */
  webrtcPorts: rentang(process.env.WEBRTC_UDP_PORTS),
  /** Address(es) the browsers reach this pod at, when it is not the pod's own address (NAT, host port). */
  webrtcPublicIps: daftar(process.env.WEBRTC_PUBLIC_IP),
  webrtcStun: daftar(process.env.WEBRTC_STUN_URLS),
  webrtcTurn: daftar(process.env.WEBRTC_TURN_URLS),
  webrtcTurnSecret: (process.env.WEBRTC_TURN_SECRET || '').trim(),
  webrtcTurnUser: (process.env.WEBRTC_TURN_USER || '').trim(),
  webrtcTurnPassword: (process.env.WEBRTC_TURN_PASSWORD || '').trim(),
  webrtcMaxPenonton: angka(process.env.WEBRTC_MAX_VIEWERS, 10, 1, 100),
  /** Bearer token for GET /metrics (Prometheus); empty = /metrics off. */
  metricsToken: (process.env.METRICS_TOKEN || '').trim(),
  /**
   * Remote update (OTA) of the Linux edge: off (default) | pilot (only the counters / branch codes in EDGE_OTA_PILOT)
   * | on (every edge) | perintah (only when asked through /api/ops/edge-update, e.g. by the n8n workflow). Runs only when the counter is idle; see edgeota.ts.
   */
  edgeOta: (['off', 'pilot', 'on', 'perintah'].includes((process.env.EDGE_OTA || '').trim()) ? (process.env.EDGE_OTA || '').trim() : 'off') as 'off' | 'pilot' | 'on' | 'perintah',
  edgeOtaPilot: (process.env.EDGE_OTA_PILOT || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  /** Target version (e.g. 1.7.8); empty = the newest edge-v* release on GitHub. */
  edgeOtaVersion: (process.env.EDGE_OTA_VERSION || '').trim().replace(/^v/, ''),
  edgeOtaRepo: (process.env.EDGE_OTA_REPO || 'syuhadahanif13/monitor-cs').trim(),
  /** Instead of GitHub: a JSON {version, assets: {arm64: {url, sha256}, amd64: {…}}} (staging mirror, tests). */
  edgeOtaManifest: (process.env.EDGE_OTA_MANIFEST || '').trim(),
  /** Bearer token of the DevOps watcher for /api/ops/edge-* (list and trigger); empty = those endpoints off. */
  edgeOtaToken: (process.env.EDGE_OTA_TOKEN || '').trim(),
  /**
   * n8n Webhook node called when an edge comes up (its service just started: board switched on, or restarted), so the
   * n8n workflow checks right away whether it needs an update; empty = off. Sent with Authorization: Bearer EDGE_OTA_TOKEN.
   */
  edgeOtaN8nWebhook: (process.env.EDGE_OTA_N8N_WEBHOOK || '').trim(),
  clusterWorkers: Math.max(1, Math.min(16, Number(process.env.CLUSTER_WORKERS || 1) || 1)),
  // Fastify log level: production defaults to warn (errors and slow requests only), elsewhere info.
  logLevel: (process.env.LOG_LEVEL || '').trim() || (process.env.NODE_ENV === 'production' ? 'warn' : 'info'),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://rajaemas:rajaemas@localhost:5433/rajaemas',
  // Postgres pool per process (db.ts): at most DB_POOL_MAX (default 4) connections, DB_POOL_MIN (default 1) kept open.
  dbPoolMax: Math.max(2, Math.min(20, Number(process.env.DB_POOL_MAX || 4) || 4)),
  dbPoolMin: Math.max(0, Math.min(20, Number(process.env.DB_POOL_MIN || 1) || 0)),
  secret: process.env.APP_SECRET ?? 'dev-secret-change-me',
  publicWebUrl: (process.env.PUBLIC_WEB_URL ?? 'http://localhost:5173').replace(/\/$/, ''),
  webDist: path.resolve(process.env.WEB_DIST ?? fileURLToPath(new URL('../../web/dist', import.meta.url))),
  storageDir: path.resolve(process.env.STORAGE_DIR ?? './storage'),
  s3: s3Env(),
  // Own names (not ANTHROPIC_*) so a machine-wide Anthropic config never overrides them.
  aiApiKey: process.env.AI_API_KEY ?? '',
  aiBaseUrl: aiBaseUrl || undefined, // e.g. https://router.classai.id
  aiEnabled: !!process.env.AI_API_KEY,
  // Training pictures of the water scale's display kept on the server (about 100 KB each); 0 = do not collect
  airLatihMax: Math.max(0, Number(process.env.AIR_LATIH_MAX || 3000) || 0),
  // api.co.id: KTP OCR + ID Verification (same key)
  idvApiKey: process.env.API_CO_ID_KEY || process.env.IDV_API_KEY || '',
  idvBaseUrl: (process.env.API_CO_ID_BASE_URL || process.env.IDV_BASE_URL || 'https://use.api.co.id').replace(/\/$/, ''),
  // api.co.id Bank Validation (cek rekening): own subscription, same account key unless set apart
  bankApiCoIdKey: process.env.BANK_API_CO_ID_KEY || process.env.API_CO_ID_KEY || '',
  // WhatsApp via Dial by ACS (API v1.6): base URL + the credentials from ACS / Dial's phone number menu
  waDialUrl: (process.env.WA_DIAL_URL || '').trim().replace(/\/+$/, ''),
  waDialClientSid: process.env.WA_DIAL_CLIENT_SID || '',
  waDialKey: process.env.WA_DIAL_KEY || '',
  waDialPassword: process.env.WA_DIAL_PASSWORD || '',
  // How Authorization is made from refId+key+password (hex). Not in the document; sha256 was
  // accepted by devapi.dial.id on 2026-12-03, md5 and sha1 were refused
  waDialHash: (process.env.WA_DIAL_HASH || 'sha256').trim().toLowerCase().replace('-', ''),
  // Secret part of the delivery-status address given to ACS
  waDialStatusToken: process.env.WA_DIAL_STATUS_TOKEN || '',
  waTemplateLang: process.env.WA_TEMPLATE_LANG || 'id',
  waWebhookUrl: process.env.WA_WEBHOOK_URL || '',
  waWebhookToken: process.env.WA_WEBHOOK_TOKEN || '',
  // E-meterai for the Surat Kepemilikan (ezmeterai.id → Integrasi). Without EZMETERAI_API_KEY the letter has no e-meterai.
  // Switched off for now (2026-12-28): only EZMETERAI_AKTIF=1 stamps new letters; otherwise they get a physical meterai.
  ezMeteraiAktif: process.env.EZMETERAI_AKTIF === '1',
  ezMeteraiUrl: (process.env.EZMETERAI_BASE_URL || 'https://api.ezmeterai.id').replace(/\/$/, ''),
  ezMeteraiClientId: process.env.EZMETERAI_CLIENT_ID || '',
  ezMeteraiKey: process.env.EZMETERAI_API_KEY || '',
  ezMeteraiWebhookToken: process.env.EZMETERAI_WEBHOOK_TOKEN || '',
  // Google Places (Find Place): fills each branch's Google review link (Pengaturan, admin pusat).
  googlePlacesKey: (process.env.GOOGLE_PLACES_API_KEY || '').trim(),
  // Queue machine (another team): service status per counter. Without ANTRIAN_API_KEY nothing is recorded or sent.
  antrianKey: (process.env.ANTRIAN_API_KEY || '').trim(),
  antrianUrl: (process.env.ANTRIAN_WEBHOOK_URL || '').trim(),
  // Staging: kunci formulir sejak tiket dipanggil (layar "sedang dipanggil" dulu), tanpa menunggu
  // cabang punya riwayat "Mulai layanan" 30 hari. Mati = perilaku lama (rollout per cabang).
  antrianTungguMulai: ['1', 'true'].includes((process.env.ANTRIAN_TUNGGU_MULAI || '').trim().toLowerCase()),
  // Rapig staging: worker Rapig-monitor (karyawan/cabang/customer) + intake rapig-system (candidate dari antrian
  // untuk verifikasi CS). Kosong = mati: endpoint /api/rapig/* menjawab 503, perilaku lama utuh.
  rapigWorkerUrl: (process.env.RAPIG_WORKER_URL || '').trim().replace(/\/+$/, ''),
  rapigWorkerToken: (process.env.RAPIG_WORKER_TOKEN || '').trim(),
  rapigSystemUrl: (process.env.RAPIG_SYSTEM_URL || '').trim().replace(/\/+$/, ''),
  rapigSystemToken: (process.env.RAPIG_SYSTEM_TOKEN || '').trim(),
  // Lingkungan aplikasi: default production (paling aman). IDV_MOCK=1 hanya
  // berlaku di staging/dev — di production selalu mati walau env terisi,
  // supaya verifikasi KTP dummy tidak pernah lolos di production.
  appEnv: parseAppEnv(process.env.APP_ENV),
  idvMock: idvMockAllowed(process.env.APP_ENV, process.env.IDV_MOCK),
  aiModel: process.env.AI_MODEL || 'claude-opus-5-5',
  // Per task model; each falls back to AI_MODEL. Test before choosing a smaller model: on test
  // photos of a 7-segment scale display, Haiku 5.5 read 5/14 and Sonnet 5.5 6/14, Opus 5.5 13/14.
  // AI_MODEL_SCALE_VERIFY (when different) double-checks a value before it is marked stable and
  // steps in when the scale model cannot read the display.
  aiModelScale: process.env.AI_MODEL_SCALE || process.env.AI_MODEL || 'claude-opus-5-5',
  aiModelScaleVerify: process.env.AI_MODEL_SCALE_VERIFY || process.env.AI_MODEL_SCALE || process.env.AI_MODEL || 'claude-opus-5-5',
  // Water scale display. May be several models separated by commas: the next one steps in when one is used up, busy or unsure.
  // Tested 2026-12-04 on 18 pictures x 3: claude-sonnet-5.5 54 right; kai-baik (free in the package, at most 4 requests at
  // once) 44 right, none wrong, the rest refused. deepseek-v4-flash(-0731) cannot see pictures at all.
  aiModelAir: (
    process.env.AI_MODEL_AIR ||
    (/(^|\.|\/)classai\.id(\/|$)/.test(aiBaseUrl) ? 'claude-sonnet-5.5' : process.env.AI_MODEL_SCALE || process.env.AI_MODEL || 'claude-opus-5-5')
  )
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean),
  aiModelKtp: process.env.AI_MODEL_KTP || process.env.AI_MODEL || 'claude-opus-5-5',
  aiModelXrf: process.env.AI_MODEL_XRF || process.env.AI_MODEL || 'claude-opus-5-5',
};

if (env.secret === 'dev-secret-change-me') {
  console.warn('[env] APP_SECRET belum diatur — hanya untuk development.');
}
if (['1', 'true'].includes((process.env.IDV_MOCK || '').trim().toLowerCase()) && !env.idvMock) {
  console.warn(`[env] IDV_MOCK diabaikan: APP_ENV=${env.appEnv} (mock hanya staging/dev).`);
}
if (env.idvMock) {
  console.warn(`[env] IDV_MOCK AKTIF (APP_ENV=${env.appEnv}) — verifikasi KTP dummy lolos tanpa Dukcapil.`);
}
