// Remote update (OTA) of the Linux edge (Orange Pi) at the branches.
//
// The server decides the target version (EDGE_OTA_VERSION, else the newest edge-v* release on GitHub, or a staging
// manifest) and, when an edge reports an older version while its counter is idle, sends it {type: "edge_update",
// targetVersion, packageUrl, sha256} over the edge's own authenticated socket. The edge (edge Linux 1.7.8+, apps/agent) checks
// again that the counter is idle, hands the job to a root updater (debian/ota-update.sh) that downloads the package
// only from the allowed release address, checks the SHA-256 from here, installs it, and rolls back by itself when
// the new version does not start and reconnect. The edge reports every step (edge_update_result); the reports are
// kept in edge_updates for the /edge page and the DevOps watcher (/api/ops/edge-versions).
//
// EDGE_OTA=off (default) | pilot (EDGE_OTA_PILOT: counter ids or branch codes) | on | perintah (the server never starts an
// update by itself; it waits for POST /api/ops/edge-update, see docs/n8n).
import type { FastifyInstance } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { env } from './env.ts';
import { one, q } from './db.ts';
import { edgeRooms, onEdgeMessage, onEdgeStatus, room, sendToAgent } from './realtime.ts';
import { onBackplane, publish } from './backplane.ts';

export type Arch = 'arm64' | 'amd64';
export interface EdgeTarget {
  version: string;
  assets: Partial<Record<Arch, { url: string; sha256: string }>>;
}

/** "1.7.10" > "1.7.9" */
export function versiLebihBaru(a: string, b: string): boolean {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  }
  return false;
}
const VERSI = /^\d+\.\d+\.\d+$/;
const SHA = /^[0-9a-f]{64}$/;

// ---------- Target version ----------
let cache: { at: number; target: EdgeTarget | null; error: string | null } | null = null;
let override: EdgeTarget | null | undefined;
/** Tests: a fixed target instead of GitHub (undefined = back to normal). */
export function setTargetUntukTes(t: EdgeTarget | null | undefined) {
  override = t;
  cache = null;
}

/**
 * Target from GitHub releases (asset digest = SHA-256) or a manifest, cached 30 minutes: every server process asks for
 * itself, and GitHub answers at most 60 anonymous requests an hour per address.
 */
export async function targetEdge(): Promise<EdgeTarget | null> {
  if (override !== undefined) return override;
  if (cache && Date.now() - cache.at < 30 * 60_000) return cache.target;
  let target: EdgeTarget | null = null;
  let error: string | null = null;
  try {
    target = env.edgeOtaManifest ? await dariManifest(env.edgeOtaManifest) : await dariGithub();
  } catch (e: any) {
    error = String(e?.message ?? e);
    console.warn(`[edge-ota] versi target tidak terbaca: ${error}`);
    if (cache?.target) target = cache.target; // keep the last good one
  }
  cache = { at: Date.now(), target, error };
  return target;
}
export const targetError = () => cache?.error ?? null;

async function dariManifest(url: string): Promise<EdgeTarget | null> {
  const r = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`manifest HTTP ${r.status}`);
  const m = (await r.json()) as any;
  const version = String(m?.version ?? '').replace(/^v/, '');
  if (!VERSI.test(version)) throw new Error('manifest: versi tidak sah');
  const assets: EdgeTarget['assets'] = {};
  for (const arch of ['arm64', 'amd64'] as Arch[]) {
    const a = m?.assets?.[arch];
    if (a && typeof a.url === 'string' && SHA.test(String(a.sha256 ?? '').toLowerCase())) assets[arch] = { url: a.url, sha256: String(a.sha256).toLowerCase() };
  }
  return { version, assets };
}

async function dariGithub(): Promise<EdgeTarget | null> {
  const r = await fetch(`https://api.github.com/repos/${env.edgeOtaRepo}/releases?per_page=50`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'rajaemas-monitor-cs' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`GitHub HTTP ${r.status}`);
  const list = ((await r.json()) as any[]).filter((x) => !x.draft && !x.prerelease && /^edge-v\d+\.\d+\.\d+$/.test(x.tag_name));
  const want = env.edgeOtaVersion;
  const rel = want
    ? list.find((x) => x.tag_name === `edge-v${want}`)
    : list.reduce<any>((best, x) => (!best || versiLebihBaru(x.tag_name.slice(6), best.tag_name.slice(6)) ? x : best), null);
  if (!rel) return null;
  const version = rel.tag_name.slice(6);
  const assets: EdgeTarget['assets'] = {};
  for (const arch of ['arm64', 'amd64'] as Arch[]) {
    const a = (rel.assets as any[]).find((x) => x.name === `rajaemas-edge_${version}_${arch}.deb`);
    // GitHub gives the SHA-256 of every uploaded asset ("sha256:…"); without it there is nothing to check against
    const sha = /^sha256:([0-9a-f]{64})$/.exec(String(a?.digest ?? ''))?.[1];
    if (a && sha) assets[arch] = { url: a.browser_download_url, sha256: sha };
  }
  return { version, assets };
}

// ---------- Which edges ----------
/** "linux arm64" / "linux x64" from the edge status → package architecture. */
export function archDari(platform: unknown): Arch | null {
  const p = String(platform ?? '');
  if (!/^linux /.test(p)) return null;
  return /arm64|aarch64/.test(p) ? 'arm64' : /x64|x86_64|amd64/.test(p) ? 'amd64' : null;
}

async function bolehOta(counterIds: string[], diminta: boolean): Promise<boolean> {
  if (env.edgeOta === 'on' || (env.edgeOta === 'perintah' && diminta)) return true;
  if (env.edgeOta !== 'pilot' || !env.edgeOtaPilot.length) return false;
  const rows = await q<{ id: string; kode: string }>('SELECT c.id, lower(b.kode) AS kode FROM counters c JOIN branches b ON b.id = c.branch_id WHERE c.id = ANY($1)', [counterIds]);
  return rows.some((r) => env.edgeOtaPilot.includes(r.id.toLowerCase()) || env.edgeOtaPilot.includes(r.kode));
}

/**
 * Idle = no counter the edge serves has an active transaction, a camera preview, or an XRF / water-scale test
 * running. (The edge checks its own side again before it starts.)
 */
export async function loketIdle(counterIds: string[]): Promise<string | null> {
  for (const id of counterIds) {
    const r = room(id);
    if (r.previewUntil > Date.now()) return 'pratinjau kamera menyala';
    if (r.xrfRun) return 'uji XRF berjalan';
    if (r.airRun) return 'uji timbangan air berjalan';
  }
  const aktif = await one<{ nama: string }>('SELECT nama FROM counters WHERE id = ANY($1) AND active_tx_id IS NOT NULL LIMIT 1', [counterIds]);
  return aktif ? `${aktif.nama} sedang melayani transaksi` : null;
}

// ---------- Decision ----------
/** Last command per edge (one per socket, also for a Head Store edge that serves several counters). */
const terakhir = new Map<string, number>();
const CEK_SETIAP_MS = 60_000;
/** After a refused, failed or rolled back update of a version, that version is not tried again on the counter for this long. */
const JEDA_GAGAL_JAM = 6;

/**
 * Called on every status report of an edge (every ±5 s, on the process holding it). At most once a minute per
 * edge it checks whether an update is due and sends it.
 */
export async function cekUpdateEdge(counterId: string, status: Record<string, any>, paksa = false): Promise<string> {
  const ids = edgeRooms(counterId);
  if (!ids.length) return 'bukan edge utama';
  // asked for another counter of a Head Store edge: the same device, handled through its main counter
  if (ids[0] !== counterId) return paksa ? cekUpdateEdge(ids[0], room(ids[0]).edgeStatus ?? status, true) : 'bukan edge utama';
  const key = ids.join(',');
  if (!paksa && Date.now() - (terakhir.get(key) ?? 0) < CEK_SETIAP_MS) return 'baru dicek';
  terakhir.set(key, Date.now());
  if (!status.ota) return 'edge belum mendukung update jarak jauh (pasang 1.7.8 manual sekali)';
  if (!(await bolehOta(ids, paksa))) return `EDGE_OTA=${env.edgeOta}`;
  const target = await targetEdge();
  if (!target) return 'versi target belum ada';
  const versi = String(status.version ?? '');
  if (!VERSI.test(versi) || !versiLebihBaru(target.version, versi)) return 'sudah versi target';
  const arch = archDari(status.platform);
  const aset = arch && target.assets[arch];
  if (!aset) return `paket ${target.version} untuk ${arch ?? status.platform} tidak ada`;
  const sibuk = await loketIdle(ids);
  if (sibuk) return `ditunda: ${sibuk}`;
  // not again while one is under way, nor right after this version failed here
  const akhir = await one<{ status: string; at: Date }>(
    `SELECT status, at FROM edge_updates WHERE counter_id = $1 AND ke = $2 ORDER BY at DESC, id DESC LIMIT 1`,
    [counterId, target.version],
  );
  if (akhir) {
    const umur = Date.now() - new Date(akhir.at).getTime();
    if (['dikirim', 'mulai'].includes(akhir.status) && umur < 15 * 60_000) return 'update sedang berjalan';
    if (['ditolak', 'gagal', 'rollback'].includes(akhir.status) && umur < JEDA_GAGAL_JAM * 3600_000) return `${akhir.status} ${Math.round(umur / 60_000)} menit lalu, dicoba lagi setelah ${JEDA_GAGAL_JAM} jam`;
  }
  if (!room(counterId).agent) return 'edge tidak tersambung ke proses ini';
  // recorded first: the edge's own reports (mulai, …) come after it
  await catat(counterId, { host: status.host, dari: versi, ke: target.version, status: 'dikirim', alasan: null });
  if (!sendToAgent(counterId, perintahUpdate(target.version, aset, arch))) {
    await catat(counterId, { host: status.host, dari: versi, ke: target.version, status: 'ditunda', alasan: 'edge terputus saat perintah dikirim' });
    return 'edge terputus';
  }
  console.log(`[edge-ota] ${status.host ?? counterId}: update ${versi} → ${target.version} dikirim`);
  return 'dikirim';
}

/** targetVersion/packageUrl are the protocol's names; version/url the ones edge 1.7.8 and 1.7.9 read. */
export const perintahUpdate = (versi: string, aset: { url: string; sha256: string }, arch: Arch) => ({
  type: 'edge_update',
  targetVersion: versi,
  packageUrl: aset.url,
  sha256: aset.sha256,
  arch,
  version: versi,
  url: aset.url,
});

async function catat(counterId: string, r: { host?: unknown; dari?: unknown; ke: string; status: string; alasan?: unknown }) {
  const s = (v: unknown, n: number) => (v == null || v === '' ? null : String(v).slice(0, n));
  await q('INSERT INTO edge_updates (counter_id, host, dari, ke, status, alasan) VALUES ($1, $2, $3, $4, $5, $6)', [
    counterId,
    s(r.host, 100),
    s(r.dari, 20),
    s(r.ke, 20) ?? '?',
    r.status,
    s(r.alasan, 500),
  ]).catch((e) => console.warn('[edge-ota] catat gagal:', e.message));
}

// ---------- Edge switched on → n8n ----------
/** An edge whose service started less than this long ago is "just switched on" (the board boots, the service starts). */
export const BARU_MENYALA_DETIK = 300;
/** Sockets already announced: once per connection, not on every status report. */
const sudahDiumumkan = new WeakSet<object>();

/**
 * First status of an edge socket whose service just started (board switched on, power back, restart): the n8n
 * workflow is told at once (EDGE_OTA_N8N_WEBHOOK), and asks /api/ops/edge-update for that counter, so a board that was
 * off during a release updates when it comes on instead of waiting for the next round. The server and edge still
 * check that the counter is idle; when it is not, the scheduled round picks it up later.
 */
export async function umumkanMenyala(counterId: string, status: Record<string, any>, kirim: typeof fetch = fetch): Promise<string> {
  if (!env.edgeOtaN8nWebhook) return 'webhook n8n tidak diatur';
  const ids = edgeRooms(counterId);
  if (!ids.length || ids[0] !== counterId) return 'bukan edge utama';
  const sock = room(counterId).agent;
  if (!sock || sudahDiumumkan.has(sock)) return 'sudah diumumkan';
  const uptime = Number(status.uptimeSec);
  if (!Number.isFinite(uptime)) return 'uptime tidak dilaporkan';
  sudahDiumumkan.add(sock); // a reconnect of a long-running edge is not a switch-on
  if (uptime > BARU_MENYALA_DETIK) return 'tersambung ulang, bukan baru menyala';
  const cab = await one<{ kode: string; nama: string }>('SELECT b.kode, b.nama FROM counters c JOIN branches b ON b.id = c.branch_id WHERE c.id = $1', [counterId]);
  const body = {
    event: 'edge_menyala',
    counterId,
    counterIds: ids,
    cabang: cab?.kode ?? null,
    namaCabang: cab?.nama ?? null,
    host: typeof status.host === 'string' ? status.host.slice(0, 100) : null,
    version: typeof status.version === 'string' ? status.version.slice(0, 20) : null,
    platform: typeof status.platform === 'string' ? status.platform.slice(0, 40) : null,
    ota: !!status.ota,
    uptimeSec: Math.round(uptime),
    at: new Date().toISOString(),
  };
  try {
    const r = await kirim(env.edgeOtaN8nWebhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(env.edgeOtaToken ? { authorization: `Bearer ${env.edgeOtaToken}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    console.log(`[edge-ota] ${body.host ?? counterId} menyala (${body.version ?? '?'}, ${body.uptimeSec} detik): n8n diberi tahu`);
    return 'dikirim';
  } catch (e: any) {
    console.warn(`[edge-ota] n8n tidak bisa diberi tahu edge ${body.host ?? counterId} menyala: ${e.message}`);
    return `gagal: ${e.message}`;
  }
}

// Every status report of an edge held by this process.
onEdgeStatus((counterId, status) => {
  void cekUpdateEdge(counterId, status).catch((e) => console.warn('[edge-ota]', e.message));
  void umumkanMenyala(counterId, status).catch((e) => console.warn('[edge-ota]', e.message));
});
onBackplane((ev) => {
  if (ev.t !== 'edge_ota_cek') return;
  const r = room(String(ev.counterId));
  if (r.agent && r.edgeStatus) void cekUpdateEdge(String(ev.counterId), r.edgeStatus, true).catch(() => {});
});

const STATUS_EDGE = ['ditunda', 'ditolak', 'mulai', 'sukses', 'gagal', 'rollback'];
/**
 * A report of the edge: {type: "edge_update_result", fromVersion, toVersion, status: "success" | …, error} (edge 1.8.0+), or
 * {status: "sukses" | …, from, to, reason} (1.7.8, 1.7.9). Kept with the older status words, which /edge and the watcher read.
 */
export function bacaHasilUpdate(msg: any): { status: string; dari: unknown; ke: string; alasan: unknown } | null {
  if (msg?.type !== 'edge_update_result') return null;
  const status = msg.status === 'success' ? 'sukses' : msg.status === 'failed' ? 'gagal' : msg.status;
  if (!STATUS_EDGE.includes(status)) return null;
  return { status, dari: msg.fromVersion ?? msg.from, ke: String(msg.toVersion ?? msg.to ?? '?'), alasan: msg.error ?? msg.reason };
}
onEdgeMessage((counterId, msg) => {
  const h = bacaHasilUpdate(msg);
  if (!h) return false;
  const ids = edgeRooms(counterId);
  if (ids.length && ids[0] !== counterId) return true; // a Head Store edge: once, for its main counter
  const host = room(counterId).edgeStatus?.host;
  void catat(counterId, { host, ...h });
  const log = h.status === 'gagal' || h.status === 'rollback' ? console.warn : console.log;
  log(`[edge-ota] ${host ?? counterId}: ${h.status} ${h.dari ?? '?'} → ${h.ke}${h.alasan ? ` (${h.alasan})` : ''}`);
  return true;
});

/** Last update record of each counter, for the /edge page. */
export async function updateTerakhir(counterIds: string[]): Promise<Map<string, { dari: string | null; ke: string; status: string; alasan: string | null; at: string }>> {
  if (!counterIds.length) return new Map();
  const rows = await q(
    `SELECT DISTINCT ON (counter_id) counter_id, dari, ke, status, alasan, at FROM edge_updates WHERE counter_id = ANY($1) ORDER BY counter_id, at DESC, id DESC`,
    [counterIds],
  );
  return new Map(rows.map((r: any) => [r.counter_id, { dari: r.dari, ke: r.ke, status: r.status, alasan: r.alasan, at: new Date(r.at).toISOString() }]));
}

// ---------- DevOps watcher ----------
function tokenOk(header: unknown): boolean {
  if (!env.edgeOtaToken) return false;
  const got = Buffer.from(String(header ?? '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(env.edgeOtaToken);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function edgeOtaRoutes(app: FastifyInstance) {
  // Each edge's last status is replicated to every process (state 'edge'), so any process can answer.
  app.get('/api/ops/edge-versions', async (req, reply) => {
    if (!tokenOk(req.headers.authorization)) return reply.code(env.edgeOtaToken ? 401 : 404).send({ error: env.edgeOtaToken ? 'Unauthorized' : 'Not found' });
    const target = await targetEdge();
    const counters = await q<{ id: string; nama: string; cabang: string; kode: string; melayani: boolean }>(
      `SELECT c.id, c.nama, b.nama AS cabang, b.kode, c.active_tx_id IS NOT NULL AS melayani FROM counters c JOIN branches b ON b.id = c.branch_id ORDER BY b.kode, c.nama`,
    );
    const akhir = await updateTerakhir(counters.map((c) => c.id));
    const edges = counters
      .map((c) => {
        const r = room(c.id);
        const st = r.edgeStatus && Date.now() - r.edgeAt < 30_000 ? r.edgeStatus : null;
        return st
          ? {
              counterId: c.id,
              counter: c.nama,
              cabang: c.cabang,
              kode: c.kode,
              host: st.host ?? null,
              version: st.version ?? null,
              ota: !!st.ota,
              platform: st.platform ?? null,
              melayani: c.melayani,
              perluUpdate: !!(target && typeof st.version === 'string' && versiLebihBaru(target.version, st.version)),
              updateTerakhir: akhir.get(c.id) ?? null,
            }
          : null;
      })
      .filter(Boolean);
    return { mode: env.edgeOta, target: target ? { version: target.version, arch: Object.keys(target.assets) } : null, targetError: targetError(), edges };
  });

  // The watcher asks for an update of one counter now (still only when idle; same checks as the automatic one).
  app.post('/api/ops/edge-update/:counterId', async (req, reply) => {
    if (!tokenOk(req.headers.authorization)) return reply.code(env.edgeOtaToken ? 401 : 404).send({ error: env.edgeOtaToken ? 'Unauthorized' : 'Not found' });
    const { counterId } = req.params as { counterId: string };
    const r = room(counterId);
    if (!r.edgeStatus) return reply.code(409).send({ error: 'Edge counter ini tidak tersambung atau belum melaporkan status' });
    if (r.agent) return { hasil: await cekUpdateEdge(counterId, r.edgeStatus, true) };
    // the edge is on another process: that one checks and sends (the result shows in /api/ops/edge-versions)
    publish({ t: 'edge_ota_cek', counterId });
    return { hasil: 'diteruskan ke proses yang memegang edge' };
  });
}
