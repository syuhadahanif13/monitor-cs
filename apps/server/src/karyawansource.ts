// Head Store & Vice Head accounts from the REI employee API (Dashboard API Karyawan REI):
//   GET /api/v1/employees?limit=&offset=   header X-API-Key   → { total, limit, offset, data: [{ nip, nama, cabang, kategori_jabatan, … }] }
// Every employee whose kategori_jabatan is Head Store or Vice Head gets a personal headstore account at their branch
// (username = NIP in lowercase, e.g. ema.0223004; no PIN until admin pusat creates one). An account whose person is no
// longer Head Store / Vice Head, or whose cabang is not paired with a branch, is switched off. While a branch has an
// active personal account, its shared account headstore.<kode> is off too; it comes back when the branch has none.
//
// Branch names in the employee data are short ("Bekasi (MBH)", "Tangcity Mall2"). A name is paired with a branch when
// all its words appear in exactly one branch name (or one branch name has exactly those words), or by CABANG_AWAL
// (checked by hand). Admin pusat corrects a pairing in Pengaturan; the sync never changes that choice again.
//
// Guards: an incomplete answer (fewer records than total), zero Head Stores, or a sync that would switch off more than
// max(10, 10%) active personal accounts changes nothing (admin pusat can force the last one).
import type { PoolClient } from 'pg';
import { audit, pool, q } from './db.ts';
import { words } from './crmmatch.ts';
import { batasNonaktif } from './crmsource.ts';

const apiUrl = () => (process.env.KARYAWAN_API_URL ?? '').trim() || 'https://api-rei-a.vercel.app/api/v1/employees';
const apiKey = () => (process.env.KARYAWAN_API_KEY ?? '').trim();
export const karyawanEnabled = () => !!apiKey();

const SYNC_EVERY_MS = 6 * 3600_000;
const PAGE = 500;
/** kategori_jabatan that may validate transactions. */
export const JABATAN_HEADSTORE = ['Head Store', 'Vice Head'];

export interface Karyawan {
  nip: string;
  nama: string;
  cabang: string | null;
  perusahaan?: string | null;
  sub_divisi?: string | null;
  posisi_jabatan?: string | null;
  kategori_jabatan?: string | null;
}

/** Employee-data branch name → branch kode, for names the word rule cannot pair (checked by hand on 2026-12-09). */
export const CABANG_AWAL: Record<string, string> = {
  Ambassador: 'KUNINGAN-MALL-AMBASSADOR',
  'Bekasi (MBH)': 'BEKASI-MEGA', // Mega Bekasi Hypermall
  'Bekasi HI': 'BEKASI-HARAPAN-INDAH',
  Bintaro: 'TANGSEL-BINTARO',
  'Cengkareng (Sedayu)': 'CENGKARENG',
  'Cikini 1': 'CIKINI',
  Ciputra: 'CIPUTRA-GROGOL',
  'ITC Mangga2': 'ITC-MANGGA-DUA',
  'Medan Setiabudi': 'MEDAN-SETIABUDI',
  'PGC Cililitan': 'PGC',
  'Surabaya (PTC)': 'SBY-4-PTC',
  'Surabaya 5': 'SBY-5-SAN-ANTONIO',
  'Surabaya Royal': 'SBY-3-ROYAL-PLAZA',
  'Tangcity Mall2': 'TGR-TANGCITY-2',
};

export class SyncHeld extends Error {
  constructor(
    readonly deactivate: number,
    readonly active: number,
  ) {
    super(
      `sinkron dibatalkan: ${deactivate} dari ${active} akun Head Store pribadi akan dinonaktifkan (batas ${batasNonaktif(active)}). ` +
        `Periksa KARYAWAN_API_URL / KARYAWAN_API_KEY; bila memang benar, admin pusat dapat memaksa sinkron`,
    );
  }
}

interface Changes {
  added: string[];
  updated: string[];
  deactivated: string[];
  umumOff: string[];
  umumOn: string[];
  paired: string[];
}
export type KaryawanResult = { ok: true; karyawan: number; heads: number; changes: Changes } | { ok: false; error: string; held?: { deactivate: number; active: number } };

let status: { at: string | null; ok: boolean; error: string | null; karyawan: number; heads: number; changes: Changes | null; held: { deactivate: number; active: number } | null } = {
  at: null,
  ok: false,
  error: null,
  karyawan: 0,
  heads: 0,
  changes: null,
  held: null,
};
let running: Promise<KaryawanResult> | null = null;

async function page(offset: number): Promise<{ data: Karyawan[]; total: number }> {
  const res = await fetch(`${apiUrl()}?limit=${PAGE}&offset=${offset}`, {
    headers: { 'X-API-Key': apiKey(), accept: 'application/json', 'user-agent': 'RajaEmas-CSMonitor/1.0' },
    signal: AbortSignal.timeout(30_000),
  });
  const body: any = await res.json().catch(() => null);
  if (res.status === 401 || res.status === 403) throw new Error(`kunci API karyawan ditolak (${res.status})`);
  if (!res.ok || !Array.isArray(body?.data) || typeof body?.total !== 'number')
    throw new Error(`HTTP ${res.status}: ${body?.detail ?? body?.message ?? 'format respons tidak dikenal'}`);
  return { data: body.data, total: body.total };
}

/** Every employee, or an error: a short list would otherwise switch accounts off. */
export async function fetchKaryawan(): Promise<Karyawan[]> {
  const out: Karyawan[] = [];
  let total = 0;
  for (let i = 0; i < 100; i++) {
    const p = await page(out.length);
    total = p.total;
    out.push(...p.data);
    if (!p.data.length || out.length >= total) break;
  }
  const nips = new Set(out.map((k) => k.nip));
  if (!total || out.length !== total || nips.size !== out.length)
    throw new Error(`data karyawan tidak lengkap (${nips.size} NIP unik dari ${total}) — sinkron dibatalkan, akun tidak diubah`);
  return out;
}

const teks = (s: unknown) => (typeof s === 'string' && s.trim() ? s.trim().replace(/\s+/g, ' ') : null);
export const isHeadStore = (k: Karyawan) => JABATAN_HEADSTORE.some((j) => j.toLowerCase() === String(k.kategori_jabatan ?? '').trim().toLowerCase());
/** NIP → login username: "EMA.0223004" → "ema.0223004". */
export const usernameNip = (nip: string) => nip.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 30);

/** Branch for an employee-data branch name by words: all its words in exactly one branch name, or an exact word set. */
export function cocokCabang(nama: string, branches: { id: string; nama: string }[]): string | null {
  const a = words(nama);
  if (!a.list.length) return null;
  // "DELTA MAS" vs "DELTAMAS": two adjacent words count as one when the branch name has them joined.
  const mine = (has: Set<string>) => {
    const out: string[] = [];
    for (let i = 0; i < a.list.length; i++) {
      if (i + 1 < a.list.length && !has.has(a.list[i]) && has.has(a.list[i] + a.list[i + 1])) out.push(a.list[i] + a.list[i++ + 1]);
      else out.push(a.list[i]);
    }
    return out;
  };
  const cand = branches
    .map((b) => ({ b, w: words(b.nama) }))
    .filter((x) => x.w.nums === a.nums)
    .map((x) => ({ ...x, has: new Set(x.w.list) }))
    .map((x) => ({ ...x, mine: mine(x.has) }))
    .filter((x) => x.mine.every((t) => x.has.has(t)));
  if (cand.length === 1) return cand[0].b.id;
  // "Malang" is in MALANG and MALANG - BATU: the branch with no other words wins.
  const exact = cand.filter((x) => x.has.size === new Set(x.mine).size);
  return exact.length === 1 ? exact[0].b.id : null;
}

async function simpan(c: PoolClient, heads: Karyawan[], force: boolean, ch: Changes) {
  const branches = (await c.query('SELECT id, kode, nama FROM branches WHERE NOT gudang')).rows as { id: string; kode: string; nama: string }[];
  const byKode = new Map(branches.map((b) => [b.kode, b]));
  const byId = new Map(branches.map((b) => [b.id, b]));

  // 1. Pair every branch name the Head Stores use (admin choices stay).
  const pairs = new Map((await c.query('SELECT nama, branch_id, manual FROM karyawan_cabang')).rows.map((r) => [r.nama, r]));
  const cabangOf = new Map<string, string | null>();
  for (const nama of new Set(heads.map((k) => teks(k.cabang)).filter((x): x is string => !!x))) {
    const p = pairs.get(nama);
    let id: string | null;
    if (p?.manual) id = p.branch_id;
    else {
      id = byKode.get(CABANG_AWAL[nama] ?? '')?.id ?? cocokCabang(nama, branches);
      if (!p || p.branch_id !== id) {
        await c.query(
          `INSERT INTO karyawan_cabang (nama, branch_id) VALUES ($1, $2)
           ON CONFLICT (nama) DO UPDATE SET branch_id = EXCLUDED.branch_id`,
          [nama, id],
        );
        if (id) ch.paired.push(`${nama} → ${byId.get(id)!.kode}`);
      }
    }
    await c.query('UPDATE karyawan_cabang SET seen_at = now() WHERE nama = $1', [nama]);
    cabangOf.set(nama, id && byId.has(id) ? id : null);
  }

  // 2. Personal accounts.
  const staff = (await c.query('SELECT id, nama, username, branch_id, active, nip, jabatan FROM staff')).rows;
  const byNip = new Map(staff.filter((s) => s.nip).map((s) => [s.nip, s]));
  const taken = new Set(staff.map((s) => s.username));
  const keep = new Set<string>();
  const todo: { k: Karyawan; branchId: string }[] = [];
  for (const k of heads) {
    const branchId = cabangOf.get(teks(k.cabang) ?? '') ?? null;
    if (branchId) (keep.add(k.nip), todo.push({ k, branchId }));
  }
  const active = staff.filter((s) => s.nip && s.active).length;
  const drop = staff.filter((s) => s.nip && s.active && !keep.has(s.nip));
  if (!force && drop.length > batasNonaktif(active)) throw new SyncHeld(drop.length, active);

  for (const { k, branchId } of todo) {
    const nama = String(teks(k.nama) ?? k.nip).toUpperCase().slice(0, 80);
    const jabatan = teks(k.kategori_jabatan);
    const s = byNip.get(k.nip);
    if (s) {
      if (s.nama !== nama || s.branch_id !== branchId || !s.active || s.jabatan !== jabatan) {
        await c.query("UPDATE staff SET nama = $2, branch_id = $3, active = true, jabatan = $4, role = 'headstore' WHERE id = $1", [s.id, nama, branchId, jabatan]);
        ch.updated.push(`${s.username} (${byId.get(branchId)!.kode})`);
      }
      continue;
    }
    const base = usernameNip(k.nip) || 'headstore';
    let username = base;
    for (let i = 2; taken.has(username); i++) username = `${base.slice(0, 27)}-${i}`;
    taken.add(username);
    await c.query(
      `INSERT INTO staff (branch_id, nama, username, pin_hash, role, nip, jabatan, active) VALUES ($1,$2,$3,'','headstore',$4,$5,true)`,
      [branchId, nama, username, k.nip, jabatan],
    );
    ch.added.push(`${username} ${nama} (${byId.get(branchId)!.kode})`);
  }
  for (const s of drop) {
    await c.query('UPDATE staff SET active = false WHERE id = $1', [s.id]);
    ch.deactivated.push(`${s.username} ${s.nama}`);
  }

  // 3. Shared accounts headstore.<kode>: off while the branch has an active personal account, back on when not.
  const off = await c.query(
    `UPDATE staff s SET active = false, nonaktif_sinkron = true
      WHERE s.role = 'headstore' AND s.nip IS NULL AND s.active
        AND EXISTS (SELECT 1 FROM staff p WHERE p.branch_id = s.branch_id AND p.nip IS NOT NULL AND p.active AND p.role = 'headstore')
      RETURNING username`,
  );
  ch.umumOff.push(...off.rows.map((r) => r.username));
  const on = await c.query(
    `UPDATE staff s SET active = true, nonaktif_sinkron = false
      WHERE s.role = 'headstore' AND s.nip IS NULL AND NOT s.active AND s.nonaktif_sinkron
        AND NOT EXISTS (SELECT 1 FROM staff p WHERE p.branch_id = s.branch_id AND p.nip IS NOT NULL AND p.active AND p.role = 'headstore')
      RETURNING username`,
  );
  ch.umumOn.push(...on.rows.map((r) => r.username));
}

async function doSync(actor: string, force: boolean): Promise<KaryawanResult> {
  try {
    const all = await fetchKaryawan();
    const heads = all.filter(isHeadStore);
    if (!heads.length) throw new Error('data karyawan tidak berisi Head Store / Vice Head — sinkron dibatalkan, akun tidak diubah');
    const changes: Changes = { added: [], updated: [], deactivated: [], umumOff: [], umumOn: [], paired: [] };
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await simpan(c, heads, force, changes);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
    status = { at: new Date().toISOString(), ok: true, error: null, karyawan: all.length, heads: heads.length, changes, held: null };
    if (Object.values(changes).some((x) => x.length)) {
      await audit(null, actor, force ? 'karyawan.sync_paksa' : 'karyawan.sync', changes);
      console.log(
        `[karyawan] ${heads.length} Head Store/Vice Head · akun baru ${changes.added.length}, berubah ${changes.updated.length}, ` +
          `nonaktif ${changes.deactivated.length}, akun umum nonaktif ${changes.umumOff.length} / aktif lagi ${changes.umumOn.length}`,
      );
    }
    return { ok: true, karyawan: all.length, heads: heads.length, changes };
  } catch (e) {
    const error = (e as Error).message;
    const held = e instanceof SyncHeld ? { deactivate: e.deactivate, active: e.active } : null;
    if (error !== status.error) console.warn(`[karyawan] sinkron dari ${apiUrl()} gagal: ${error}`);
    if (held && error !== status.error) await audit(null, actor, 'karyawan.sync_ditahan', held).catch(() => {});
    status = { ...status, at: new Date().toISOString(), ok: false, error, held };
    return held ? { ok: false, error, held } : { ok: false, error };
  }
}

/** One sync at a time; a second caller waits for the running one. */
export function syncKaryawan(actor = 'sistem', force = false): Promise<KaryawanResult> {
  if (!karyawanEnabled()) return Promise.resolve({ ok: false, error: 'KARYAWAN_API_KEY belum diisi' });
  running ??= doSync(actor, force).finally(() => (running = null));
  return running;
}

export function startKaryawanSync() {
  if (!karyawanEnabled()) {
    console.log('[karyawan] KARYAWAN_API_KEY kosong — akun Head Store tidak disinkron dari data karyawan REI');
    return;
  }
  void syncKaryawan().then((r) => console.log(`[karyawan] sumber ${apiUrl()} — ${r.ok ? `${r.heads} Head Store/Vice Head dari ${r.karyawan} karyawan` : 'GAGAL: ' + r.error}`));
  setInterval(() => void syncKaryawan(), SYNC_EVERY_MS).unref();
}

/** For the admin pusat page: branch-name pairs, personal accounts, and the branches to pick from. */
export async function karyawanStatus() {
  const [pairs, akun, branches] = await Promise.all([
    q(
      `SELECT k.nama, k.branch_id, k.manual, k.seen_at, b.kode
         FROM karyawan_cabang k LEFT JOIN branches b ON b.id = k.branch_id ORDER BY k.nama`,
    ),
    q(
      `SELECT s.id, s.username, s.nama, s.nip, s.jabatan, s.active, (s.pin_hash <> '') AS has_pin, b.kode
         FROM staff s JOIN branches b ON b.id = s.branch_id WHERE s.nip IS NOT NULL ORDER BY b.kode, s.jabatan, s.nama`,
    ),
    q('SELECT id, kode, nama FROM branches WHERE NOT gudang ORDER BY kode'),
  ]);
  return { enabled: karyawanEnabled(), url: apiUrl(), everyHours: SYNC_EVERY_MS / 3600_000, jabatan: JABATAN_HEADSTORE, lastSync: status, pairs, akun, branches };
}
