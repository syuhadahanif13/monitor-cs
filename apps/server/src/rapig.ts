// Client Rapig staging. Dua layanan, keduanya feature-flag env (kosong = mati, 503):
// - worker Rapig-monitor (RAPIG_WORKER_URL): salinan karyawan/cabang/customer dari Rapig.
// - intake rapig-system (RAPIG_SYSTEM_URL): candidate customer dari antrian; CS memverifikasi di sini,
//   lalu candidate menyatu ke master Rapig dan event-nya mengalir ke worker.
// Tanpa env itu tidak ada panggilan keluar dan perilaku lama utuh.
import { env } from './env.ts';
import { HttpError } from './routes/bersama.ts';

const TIMEOUT_MS = 15_000;

export type RapigEntity = 'karyawan' | 'cabang' | 'customer';

async function rapigCall(base: string, token: string, path: string, init?: { method: string; body: unknown }): Promise<unknown> {
  if (!base || !token) throw new HttpError(503, 'Rapig belum dikonfigurasi');
  let r: Response;
  try {
    r = await fetch(`${base}${path}`, {
      method: init?.method ?? 'GET',
      headers: { 'x-worker-token': token, ...(init ? { 'content-type': 'application/json' } : {}) },
      body: init ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new HttpError(503, 'Rapig tidak terjangkau');
  }
  if (!r.ok) throw new HttpError(503, `Rapig menjawab ${r.status}`);
  const text = await r.text().catch(() => '');
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { raw: text };
  }
}

const worker = (path: string) => rapigCall(env.rapigWorkerUrl, env.rapigWorkerToken, path);
const system = (path: string, init?: { method: string; body: unknown }) => rapigCall(env.rapigSystemUrl, env.rapigSystemToken, path, init);

export const rapigStats = () => worker('/stats');

/** Daftar dari worker; limit dibatasi 1..500 (batas worker). */
export function rapigList(entity: RapigEntity, limit: number) {
  const n = Math.max(1, Math.min(500, Math.floor(limit) || 100));
  return worker(`/list?entity=${entity}&limit=${n}`);
}

/** Candidate customer dari antrian yang menunggu verifikasi CS. */
export const rapigCandidates = () => system('/candidates');

/** Verifikasi candidate: rapig-system menjawab 202, lalu customer menyatu ke master Rapig. */
export const rapigVerify = (id: string, verifiedBy: string) => system('/verify', { method: 'POST', body: { id, verified_by: verifiedBy } });
