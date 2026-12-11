// Cabang & CS (customer service) dari RajaEmas CRM — API v1, read-only, header X-API-Key.
//   GET /outlets            → cabang: tiap outlet = satu cabang. Outlet baru ditautkan ke cabang yang
//                             sudah ada bila namanya jelas cocok (crmmatch.ts), selain itu dibuat cabang
//                             baru (+ Counter 1). Nama (tanpa awalan "Outlet" / "REI"), alamat, telepon, kota
//                             mengikuti CRM. Untuk cabang yang tertaut ke API-REI (reisource.ts), nama, alamat, dan
//                             telepon mengikuti REI; kota tetap dari CRM. Yang bukan toko (Shopee, event, …) dilewati (lewatiOutlet).
//                             Outlet yang hilang dari CRM: cabangnya dibiarkan (riwayat transaksi).
//   GET /customer-services  → CS beserta outlet-nya. Hanya bila CS_SUMBER=crm: selain itu akun CS mengikuti data
//                             karyawan REI (karyawansource.ts) dan dari CRM hanya diambil outlet/cabang.
// CS mendapat cabang dari outlet-nya, sebagai petugas (role cs).
// CS yang tidak ada lagi di CRM, atau pindah ke outlet yang tidak ditautkan, dinonaktifkan
// (tidak bisa login); riwayat transaksinya tetap utuh. PIN tetap diatur admin di aplikasi ini.
// Pengaman: sinkron yang akan menonaktifkan lebih dari BATAS_NONAKTIF CS aktif sekaligus dibatalkan seluruhnya
// (biasanya CRM_API_URL menunjuk ke CRM yang salah, mis. dev). Admin pusat bisa memaksanya dari Pengaturan.
// Bukan crm.ts: itu API keluar untuk tim CRM; modul ini menarik data DARI CRM.
import type { PoolClient } from 'pg';
import { one, pool, q, audit } from './db.ts';
import { randomToken } from './auth.ts';
import { lewatiOutlet, matchOutlets, namaCabangCrm, namaOutlet } from './crmmatch.ts';
import { csDariKaryawan } from './karyawancs.ts';

const base = (process.env.CRM_API_URL ?? '').trim().replace(/\/+$/, '');
export const CRM_API_URL = !base ? '' : /\/api\/v\d+$/.test(base) ? base : base + '/api/v1';
const CRM_API_KEY = (process.env.CRM_API_KEY ?? '').trim();
export const crmSourceEnabled = () => !!(CRM_API_URL && CRM_API_KEY);

const SYNC_EVERY_MS = 30 * 60_000;

/** At most this many active CRM CS may be deactivated by one sync: 10 or 10%, whichever is larger. */
export const batasNonaktif = (active: number) => Math.max(10, Math.ceil(active * 0.1));

export class SyncHeld extends Error {
  constructor(
    readonly deactivate: number,
    readonly active: number,
  ) {
    super(
      `sinkron dibatalkan: ${deactivate} dari ${active} CS aktif akan dinonaktifkan (batas ${batasNonaktif(active)}). ` +
        `Periksa CRM_API_URL / CRM_API_KEY; bila memang benar, admin pusat dapat memaksa sinkron`,
    );
  }
}

interface CrmOutlet {
  id: number;
  name: string;
  phone?: string | null;
  address?: string | null;
  city?: { id: number; name: string } | null;
  province?: string | null;
}
interface CrmCs {
  id: number;
  name: string;
  email: string | null;
  outlet: { id: number; name: string } | null;
}

let status: {
  at: string | null;
  ok: boolean;
  error: string | null;
  outlets: number;
  cs: number;
  changes: SyncChanges | null;
  /** Set when the last sync was held back by the mass-deactivation guard. */
  held: { deactivate: number; active: number } | null;
} = {
  at: null,
  ok: false,
  error: null,
  outlets: 0,
  cs: 0,
  changes: null,
  held: null,
};
let running: Promise<SyncResult> | null = null;

export async function get<T>(path: string): Promise<{ data: T; meta?: { current_page: number; last_page: number; total?: number } }> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(CRM_API_URL + path, {
      headers: { 'X-API-Key': CRM_API_KEY, accept: 'application/json', 'user-agent': 'RajaEmas-CSMonitor/1.0' },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 429 && attempt < 4) {
      const wait = Number(res.headers.get('retry-after')) || 5 * attempt;
      await new Promise((r) => setTimeout(r, Math.min(wait, 30) * 1000));
      continue;
    }
    const body: any = await res.json().catch(() => null);
    if (!res.ok || !body?.success) {
      const msg = body?.message ?? res.statusText;
      throw new Error(res.status === 401 ? `kunci API CRM ditolak (401: ${msg})` : `HTTP ${res.status}: ${msg}`);
    }
    return body;
  }
}

/** All pages of a list endpoint (per_page = the endpoint's max). */
async function all<T>(path: string, perPage: number): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; page <= 500; page++) {
    const r = await get<T[]>(`${path}${path.includes('?') ? '&' : '?'}per_page=${perPage}&page=${page}`);
    if (!Array.isArray(r.data)) throw new Error(`format ${path} tidak dikenal`);
    out.push(...r.data);
    if (!r.meta || page >= r.meta.last_page || !r.data.length) return out;
  }
  return out;
}

/** CRM email → login username: local part, lowercase, [a-z0-9._-], 3–30 chars. */
function usernameFrom(cs: CrmCs) {
  const local = (cs.email ?? '').split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '');
  const fromName = cs.name.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '');
  const u = (local || fromName || 'cs').slice(0, 24);
  return u.length >= 3 ? u : `cs.${cs.id}`;
}

interface SyncChanges {
  branches: { linked: string[]; created: string[]; updated: string[] };
  added: string[];
  updated: string[];
  deactivated: string[];
}
type SyncResult = { ok: true; outlets: number; cs: number; changes: SyncChanges } | { ok: false; error: string; held?: { deactivate: number; active: number } };

async function doSync(actor: string, force: boolean): Promise<SyncResult> {
  try {
    // CS accounts follow the REI employee data now (karyawansource.ts): from the CRM only its shops.
    const denganCs = !csDariKaryawan();
    const [outlets, css] = await Promise.all([all<CrmOutlet>('/outlets', 200), denganCs ? all<CrmCs>('/customer-services', 200) : Promise.resolve([])]);
    const changes: SyncChanges = { branches: { linked: [], created: [], updated: [] }, added: [], updated: [], deactivated: [] };
    // An empty answer is far more likely a CRM fault than "every CS left": never deactivate everyone on it.
    if (denganCs && !css.length && (await one('SELECT 1 FROM staff WHERE crm_cs_id IS NOT NULL AND active LIMIT 1')))
      throw new Error('CRM mengembalikan 0 CS — sinkron dibatalkan, data petugas tidak diubah');
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      for (const o of outlets)
        await c.query(
          `INSERT INTO crm_outlets (id, name, city, province, phone, address, synced_at) VALUES ($1,$2,$3,$4,$5,$6, now())
           ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, city = EXCLUDED.city, province = EXCLUDED.province,
             phone = EXCLUDED.phone, address = EXCLUDED.address, synced_at = now()`,
          [o.id, o.name, o.city?.name ?? null, o.province ?? null, o.phone?.trim() || null, o.address?.trim() || null],
        );
      // Outlets gone from the CRM: drop from the list (a branch keeps its link until the admin changes it).
      await c.query('DELETE FROM crm_outlets WHERE NOT (id = ANY($1::int[]))', [outlets.map((o) => o.id)]);
      await syncBranches(c, outlets, changes.branches);

      if (!denganCs) {
        await c.query('COMMIT');
        status = { at: new Date().toISOString(), ok: true, error: null, outlets: outlets.length, cs: 0, changes, held: null };
        const br = changes.branches;
        if (br.linked.length || br.created.length || br.updated.length) await audit(null, actor, 'crm.sync', changes);
        return { ok: true, outlets: outlets.length, cs: 0, changes };
      }
      const branchOf = new Map<number, string>(
        (await c.query('SELECT id, crm_outlet_id FROM branches WHERE crm_outlet_id IS NOT NULL')).rows.map((b) => [b.crm_outlet_id, b.id]),
      );
      // Everyone at once: the CRM has well over a thousand CS, and a query for each would keep this transaction open for minutes.
      const staff = (await c.query('SELECT id, nama, username, email, branch_id, active, crm_cs_id FROM staff')).rows;
      const byCrm = new Map(staff.filter((x) => x.crm_cs_id != null).map((x) => [x.crm_cs_id, x]));
      const manualByEmail = new Map(staff.filter((x) => x.crm_cs_id == null && x.email).map((x) => [x.email.toLowerCase(), x]));
      const usernames = new Set(staff.map((x) => x.username));
      const kept: number[] = [];
      for (const cs of css) {
        const branchId = cs.outlet ? branchOf.get(cs.outlet.id) : undefined;
        if (!branchId || !cs.name?.trim()) continue;
        kept.push(cs.id);
        const nama = cs.name.trim().toUpperCase();
        const email = cs.email?.trim().toLowerCase() || null;
        const cur = byCrm.get(cs.id);
        if (cur) {
          if (cur.nama === nama && cur.email === email && cur.branch_id === branchId && cur.active) continue;
          changes.updated.push(nama);
          await c.query('UPDATE staff SET nama = $2, email = $3, branch_id = $4, active = true WHERE id = $1', [cur.id, nama, email, branchId]);
          continue;
        }
        // A staff member added by hand earlier with the same email becomes this CRM CS (keeps PIN & history).
        const manual = email ? manualByEmail.get(email) : null;
        if (manual) {
          manualByEmail.delete(email!);
          await c.query('UPDATE staff SET crm_cs_id = $2, nama = $3, branch_id = $4, active = true WHERE id = $1', [manual.id, cs.id, nama, branchId]);
          changes.updated.push(nama);
          continue;
        }
        let username = usernameFrom(cs);
        if (usernames.has(username)) username = `${username.slice(0, 22)}.${cs.id}`;
        usernames.add(username);
        // No PIN yet (empty hash): the admin sets one before this CS can log in.
        await c.query(
          `INSERT INTO staff (branch_id, nama, username, pin_hash, role, crm_cs_id, email, active)
           VALUES ($1,$2,$3,'','cs',$4,$5,true)`,
          [branchId, nama, username, cs.id, email],
        );
        changes.added.push(nama);
      }
      await c.query('UPDATE staff SET crm_synced_at = now() WHERE crm_cs_id = ANY($1::int[])', [kept]);
      // Counted before this sync's own reactivations, so a flip-flop between two CRMs is caught both ways.
      const active = staff.filter((x) => x.crm_cs_id != null && x.active).length;
      const keep = new Set(kept);
      const drop = staff.filter((x) => x.crm_cs_id != null && x.active && !keep.has(x.crm_cs_id)).length;
      if (drop > batasNonaktif(active) && !force) throw new SyncHeld(drop, active);
      const gone = await c.query(
        `UPDATE staff SET active = false WHERE crm_cs_id IS NOT NULL AND active AND NOT (crm_cs_id = ANY($1::int[])) RETURNING nama`,
        [kept],
      );
      changes.deactivated.push(...gone.rows.map((r) => r.nama));
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
    status = { at: new Date().toISOString(), ok: true, error: null, outlets: outlets.length, cs: css.length, changes, held: null };
    const br = changes.branches;
    if (br.linked.length || br.created.length || br.updated.length || changes.added.length || changes.updated.length || changes.deactivated.length) {
      await audit(null, actor, force ? 'crm.sync_paksa' : 'crm.sync', changes);
      console.log(
        `[crm] cabang: tertaut ${br.linked.length}, baru ${br.created.length}, diubah ${br.updated.length} · ` +
          `CS: +${changes.added.length} diubah ${changes.updated.length} nonaktif ${changes.deactivated.length}`,
      );
    }
    return { ok: true, outlets: outlets.length, cs: css.length, changes };
  } catch (e) {
    const error = (e as Error).message;
    const held = e instanceof SyncHeld ? { deactivate: e.deactivate, active: e.active } : null;
    if (error !== status.error) {
      console.warn(`[crm] sinkron dari ${CRM_API_URL} gagal: ${error}`);
      // Recorded once per new cause, so the audit log shows when the CRM started answering differently.
      if (held) await audit(null, actor, 'crm.sync_ditahan', { url: CRM_API_URL, ...held }).catch(() => {});
    }
    status = { ...status, at: new Date().toISOString(), ok: false, error, held };
    return held ? { ok: false, error, held } : { ok: false, error };
  }
}

const branchName = (o: CrmOutlet) => namaCabangCrm(o.name);
const branchKode = (o: CrmOutlet) =>
  namaOutlet(o.name)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 30) || `OUTLET-${o.id}`;

/** Every CRM shop gets a branch: keep the link, else pair with an existing branch, else create one. */
async function syncBranches(c: PoolClient, outlets: CrmOutlet[], ch: SyncChanges['branches']) {
  const rows = (await c.query('SELECT id, kode, nama, alamat, telepon, kota, crm_outlet_id, rei_branch_id, gudang FROM branches')).rows;
  const linked = new Set(rows.filter((b) => b.crm_outlet_id != null).map((b) => b.crm_outlet_id));
  const fresh = outlets.filter((o) => !linked.has(o.id) && !lewatiOutlet(o));
  if (fresh.length) {
    const free = rows.filter((b) => b.crm_outlet_id == null && !b.gudang); // the warehouse is no CRM shop
    const pairs = matchOutlets(
      fresh.map((o) => ({ id: o.id, name: namaOutlet(o.name), city: o.city?.name, address: o.address })),
      free.map((b) => ({ id: b.id, nama: b.nama, alamat: b.alamat })),
    );
    for (const o of fresh) {
      const m = pairs.get(o.id);
      if (m) {
        const b = free.find((x) => x.id === m.branchId)!;
        b.crm_outlet_id = o.id;
        await c.query('UPDATE branches SET crm_outlet_id = $1 WHERE id = $2', [o.id, b.id]);
        ch.linked.push(`${b.kode} ← ${o.name}`);
        continue;
      }
      let kode = branchKode(o);
      if (rows.some((b) => b.kode === kode)) kode = `${kode.slice(0, 25)}-${o.id}`;
      const b = (
        await c.query('INSERT INTO branches (kode, nama, alamat, crm_outlet_id) VALUES ($1,$2,$3,$4) RETURNING id, kode, nama, alamat, telepon, kota, crm_outlet_id, rei_branch_id', [
          kode,
          branchName(o),
          o.address?.trim() || '',
          o.id,
        ])
      ).rows[0];
      await c.query(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3)`, [b.id, randomToken(), randomToken()]);
      rows.push(b);
      ch.created.push(`${kode} (${o.name})`);
    }
  }
  // Name, address, phone, city follow the CRM (the code stays: it is in nota numbers and links). For a branch
  // linked to REI, the accurate source for name, address and phone, only the city.
  for (const o of outlets) {
    const b = rows.find((x) => x.crm_outlet_id === o.id);
    if (!b) continue;
    if (b.rei_branch_id != null) {
      await c.query('UPDATE branches SET kota = $2, crm_synced_at = now() WHERE id = $1', [b.id, o.city?.name ?? null]);
      continue;
    }
    const next = { nama: branchName(o), alamat: o.address?.trim() || b.alamat, telepon: o.phone?.trim() || null, kota: o.city?.name ?? null };
    if (next.nama !== b.nama || next.alamat !== b.alamat || next.telepon !== b.telepon || next.kota !== b.kota) {
      if (!ch.created.some((x) => x.startsWith(b.kode + ' '))) ch.updated.push(`${b.kode}: ${b.nama} → ${next.nama}`);
      await c.query('UPDATE branches SET nama = coalesce(nama_karyawan, $2), alamat = $3, telepon = $4, kota = $5, crm_synced_at = now() WHERE id = $1 AND rei_branch_id IS NULL', [
        b.id,
        next.nama,
        next.alamat,
        next.telepon,
        next.kota,
      ]);
    } else await c.query('UPDATE branches SET crm_synced_at = now() WHERE id = $1', [b.id]);
  }
}

/** One sync at a time; a second caller waits for the running one. A forced sync (admin pusat, past the
 *  mass-deactivation guard) waits for the running one, then runs itself. */
export async function syncCrmStaff(actor = 'sistem', opts: { force?: boolean } = {}): Promise<SyncResult> {
  if (!crmSourceEnabled()) return { ok: false, error: 'CRM_API_URL / CRM_API_KEY belum diisi' };
  if (opts.force) {
    while (running) await running.catch(() => {});
  }
  running ??= doSync(actor, !!opts.force).finally(() => (running = null));
  return running;
}

/** Starts the sync; the promise is the first run (the REI sync waits for it: it compares with the CRM outlets). */
export function startCrmStaffSync(): Promise<unknown> {
  if (!crmSourceEnabled()) {
    console.log('[crm] CRM_API_URL / CRM_API_KEY kosong — cabang & petugas diatur manual');
    return Promise.resolve();
  }
  // Not awaited by the server: a slow CRM must not hold up the start.
  const pertama = syncCrmStaff().then((r) => console.log(`[crm] sumber ${CRM_API_URL} — ${r.ok ? `${r.outlets} outlet, ${r.cs} CS` : 'GAGAL: ' + r.error}`));
  setInterval(() => void syncCrmStaff(), SYNC_EVERY_MS).unref();
  return pertama;
}

export async function crmStaffStatus(branchId: string) {
  const b = await one<{ crm_outlet_id: number | null }>('SELECT crm_outlet_id FROM branches WHERE id = $1', [branchId]);
  const outlets = crmSourceEnabled()
    ? await q(
        `SELECT o.id, o.name, o.city, o.province, b.kode AS linked_branch
           FROM crm_outlets o LEFT JOIN branches b ON b.crm_outlet_id = o.id ORDER BY o.name`,
      )
    : [];
  return {
    enabled: crmSourceEnabled(),
    url: CRM_API_URL || null,
    outletId: b?.crm_outlet_id ?? null,
    outlets,
    lastSync: status,
    everyMinutes: SYNC_EVERY_MS / 60_000,
  };
}
