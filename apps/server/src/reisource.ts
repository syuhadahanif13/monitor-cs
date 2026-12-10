// Branch details from the REI API (REI-CMS, the store list on the website): GET branches.php, Bearer token,
// pages of limit/offset until pagination.total. REI is the accurate source for a branch's name, address,
// phone, opening hours and map link. The CRM still decides which branches exist, their CRM ID, city and CS
// (crmsource.ts), and stops writing name, address and phone once a branch is linked here.
//
// Not taken from REI: city, province, district, latitude, longitude. On 2026-12-05 they were shifted to the
// wrong shop for about 80 of 135 records (Makassar in "Kota Ambon", Balikpapan in "Kota Tarakan"). They are
// not used for matching either. Take them once REI has fixed them.
//
// Linking: a branch gets rei_branch_id automatically when the name matcher (crmmatch.ts) and the phone number
// agree, or when only one of them finds a pair and nothing contradicts it. The matcher compares REI with the branch's
// CRM outlet (name, phone, address as the CRM has them), never with the branch's own name: once linked, that name is
// REI's and would only confirm itself. Admin pusat corrects a pairing in Pengaturan (rei_manual: the sync keeps that
// choice, "not in REI" included).
//
// REI ids are not stable: in December 2026 they moved by one for about half the shops, and every old link showed
// another shop's name and address (kode GRESIK as "Sidoarjo"). So a link also keeps the REI title it was made with
// (rei_title): when the title at that id changes, the link follows the title to its new id, or is dropped when the
// title is gone. Links made before titles were kept are checked once against the CRM outlet. A dropped link puts the
// CRM name, address and phone back.
// An incomplete answer (fewer records than pagination.total) changes nothing.
import type { PoolClient } from 'pg';
import { audit, pool, q } from './db.ts';
import { matchOutlets, namaCabangCrm, words } from './crmmatch.ts';

// REI_BRANCH_API_URL / REI_BRANCH_API_KEY are the names the deployment uses; REI_API_URL / REI_API_KEY still work.
const reiUrl = () => (process.env.REI_BRANCH_API_URL || process.env.REI_API_URL || '').trim() || 'https://rei-api.rajaemas.dev/api/branches.php';
const reiKey = () => (process.env.REI_BRANCH_API_KEY || process.env.REI_API_KEY || '').trim();
export const reiEnabled = () => !!reiKey();

const SYNC_EVERY_MS = 6 * 3600_000;
const PAGE = 100;

export interface ReiBranch {
  id: number;
  branch_number?: number | string | null;
  title: string;
  address?: string | null;
  phone?: string | null;
  hours?: string | null;
  notes?: string | null;
  map_link?: string | null;
}

interface ReiChanges {
  linked: string[];
  /** Links dropped: the REI record no longer is this shop (ids moved at REI) or was taken by another branch. */
  unlinked: string[];
  updated: string[];
}
export type ReiResult = { ok: true; branches: number; changes: ReiChanges } | { ok: false; error: string };

let status: { at: string | null; ok: boolean; error: string | null; branches: number; changes: ReiChanges | null } = {
  at: null,
  ok: false,
  error: null,
  branches: 0,
  changes: null,
};
let running: Promise<ReiResult> | null = null;

async function page(offset: number): Promise<{ data: ReiBranch[]; total: number }> {
  const res = await fetch(`${reiUrl()}?limit=${PAGE}&offset=${offset}`, {
    headers: { authorization: `Bearer ${reiKey()}`, accept: 'application/json', 'user-agent': 'RajaEmas-CSMonitor/1.0' },
    signal: AbortSignal.timeout(20_000),
  });
  const body: any = await res.json().catch(() => null);
  if (res.status === 401) throw new Error('kunci API REI ditolak (401)');
  if (!res.ok || !body?.success || !Array.isArray(body.data) || typeof body.pagination?.total !== 'number')
    throw new Error(`HTTP ${res.status}: ${body?.message ?? 'format respons tidak dikenal'}`);
  return { data: body.data, total: body.pagination.total };
}

/** Every record, or an error: a short list would otherwise look like closed branches. */
export async function fetchRei(): Promise<ReiBranch[]> {
  const out: ReiBranch[] = [];
  let total = 0;
  for (let i = 0; i < 100; i++) {
    const p = await page(out.length);
    total = p.total;
    out.push(...p.data);
    if (!p.data.length || out.length >= total) break;
  }
  const ids = new Set(out.map((b) => b.id));
  if (!total || out.length !== total || ids.size !== out.length)
    throw new Error(`data REI tidak lengkap (${ids.size} cabang unik dari ${total}) — sinkron dibatalkan, data cabang tidak diubah`);
  return out;
}

const teks = (s: unknown) => (typeof s === 'string' && s.trim() ? s.trim().replace(/\s+/g, ' ') : null);
const angka = (s: unknown) => (s == null || s === '' || !Number.isFinite(Number(s)) ? null : Number(s));
/** "Jam Operasional : Pukul 10.00-20.00 WIB" → "10.00-20.00 WIB" */
export const jamBuka = (s: unknown) => teks(s)?.replace(/^jam\s+operasional\s*:?\s*/i, '').replace(/^pukul\s*/i, '') || null;
export const namaCabang = (title: string) => `RAJA EMAS - ${title.trim().replace(/\s+/g, ' ').replace(/\s*-\s*/g, ' - ').toUpperCase()}`;
/** Digits only, 62… → 0…: for matching, never stored. */
const nomor = (s: unknown) => {
  const d = String(s ?? '').replace(/\D/g, '');
  return d.startsWith('62') ? '0' + d.slice(2) : d;
};

/** Pairs for branches without a link: REI id → branch id. */
export function pasangkan(rei: ReiBranch[], branches: { id: string; nama: string; alamat: string | null; telepon: string | null }[]) {
  const byName = matchOutlets(
    rei.map((r) => ({ id: r.id, name: r.title, address: r.address })),
    branches.map((b) => ({ id: b.id, nama: b.nama, alamat: b.alamat })),
  );
  // A number only counts when exactly one shop on each side has it.
  const unik = <T>(xs: T[], f: (x: T) => string) => {
    const m = new Map<string, T | null>();
    for (const x of xs) {
      const k = f(x);
      if (k.length >= 8) m.set(k, m.has(k) ? null : x);
    }
    return m;
  };
  const telB = unik(branches, (b) => nomor(b.telepon));
  const telR = unik(rei, (r) => nomor(r.phone));
  const want = new Map<number, string>();
  for (const r of rei) {
    const t = nomor(r.phone);
    const byTel = telR.get(t) ? telB.get(t)?.id : undefined;
    const name = byName.get(r.id)?.branchId;
    const id = name && byTel ? (name === byTel ? name : undefined) : (name ?? byTel);
    if (id) want.set(r.id, id);
  }
  // A branch wanted by two REI records is left for the admin.
  const n = new Map<string, number>();
  for (const id of want.values()) n.set(id, (n.get(id) ?? 0) + 1);
  return new Map([...want].filter(([, id]) => n.get(id) === 1));
}

/** Pairs the matcher cannot make (name or phone differs between CRM and REI), checked by hand on 2026-12-05:
 *  branch code → REI title. By title, not by REI id: the ids moved in December 2026. Always applied. */
export const PASANGAN_AWAL: Record<string, string> = {
  'KUNINGAN-MALL-AMBASSADOR': 'Jakarta Selatan - Mall Ambassador Kuningan',
  'BOGOR-CILEUNGSI': 'Bogor - Cileungsi',
  BINJAI: 'Medan - Binjai',
  RANGKAS: 'Rangkas',
  'YOGYA-MALIOBORO': 'Yogyakarta - Plaza Malioboro',
  'YOGYA-SLEMAN': 'Yogyakarta - Sleman',
};

/** Title as compared: case and spacing ignored. */
const judul = (s: unknown) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

interface Cabang {
  id: string;
  kode: string;
  nama: string;
  alamat: string | null;
  telepon: string | null;
  rei_branch_id: number | null;
  rei_manual: boolean;
  rei_title: string | null;
  crm_nama: string | null;
  crm_tel: string | null;
  crm_alamat: string | null;
}
/** What the branch is, independent of REI: its CRM outlet (name, phone, address) when it has one. The branch's own
 *  name, address and phone are REI's once linked, so they cannot tell whether the link is right. */
const jangkar = (b: Cabang) =>
  b.crm_nama
    ? { id: b.id, nama: namaCabangCrm(b.crm_nama), alamat: b.crm_alamat, telepon: b.crm_tel }
    : { id: b.id, nama: b.nama, alamat: b.alamat, telepon: b.telepon };

async function simpan(c: PoolClient, rei: ReiBranch[], ch: ReiChanges) {
  for (const r of rei)
    await c.query(
      `INSERT INTO rei_branches (id, branch_number, title, address, phone, synced_at) VALUES ($1,$2,$3,$4,$5, now())
       ON CONFLICT (id) DO UPDATE SET branch_number = EXCLUDED.branch_number, title = EXCLUDED.title, address = EXCLUDED.address,
         phone = EXCLUDED.phone, synced_at = now()`,
      [r.id, angka(r.branch_number), teks(r.title) ?? `#${r.id}`, teks(r.address), teks(r.phone)],
    );
  // Gone from REI: off the list. A branch linked to it is unlinked below and shows its CRM details again.
  await c.query('DELETE FROM rei_branches WHERE NOT (id = ANY($1::int[]))', [rei.map((r) => r.id)]);

  const rows: Cabang[] = (
    await c.query(
      `SELECT b.id, b.kode, b.nama, b.alamat, b.telepon, b.rei_branch_id, b.rei_manual, b.rei_title,
              o.name AS crm_nama, o.phone AS crm_tel, o.address AS crm_alamat
         FROM branches b LEFT JOIN crm_outlets o ON o.id = b.crm_outlet_id WHERE NOT b.gudang`,
    )
  ).rows;
  const byId = new Map(rei.map((r) => [r.id, r]));
  const titleCount = new Map<string, number>();
  for (const r of rei) titleCount.set(judul(r.title), (titleCount.get(judul(r.title)) ?? 0) + 1);
  const byTitle = new Map(rei.filter((r) => titleCount.get(judul(r.title)) === 1).map((r) => [judul(r.title), r]));
  // What the matcher pairs from scratch, every REI record against every branch's CRM identity.
  const segar = new Map([...pasangkan(rei, rows.map(jangkar))].map(([reiId, branchId]) => [branchId, reiId]));

  // Decide each branch's link: want = REI id (or null), manual = admin choice kept by the sync.
  const want = new Map<string, { id: number | null; manual: boolean }>();
  for (const b of rows) {
    const awal = PASANGAN_AWAL[b.kode] ? byTitle.get(judul(PASANGAN_AWAL[b.kode])) : undefined;
    if (awal) {
      want.set(b.id, { id: awal.id, manual: true });
      continue;
    }
    if (b.rei_branch_id == null) {
      want.set(b.id, { id: null, manual: b.rei_manual }); // manual + none = "not in REI"; else paired below
      continue;
    }
    const cur = byId.get(b.rei_branch_id);
    if (b.rei_title) {
      // Linked before with a known title: follow the title if REI moved it to another id.
      if (cur && judul(cur.title) === judul(b.rei_title)) want.set(b.id, { id: cur.id, manual: b.rei_manual });
      else {
        const moved = byTitle.get(judul(b.rei_title));
        want.set(b.id, moved ? { id: moved.id, manual: b.rei_manual } : { id: null, manual: false });
      }
      continue;
    }
    // Linked before titles were kept: keep only what the branch's CRM identity confirms.
    if (!b.crm_nama || !cur) want.set(b.id, { id: cur ? cur.id : null, manual: cur ? b.rei_manual : false });
    else if (segar.get(b.id) === cur.id) want.set(b.id, { id: cur.id, manual: b.rei_manual });
    else if (b.rei_manual && words(namaCabangCrm(b.crm_nama)).list.some((t) => words(cur.title).list.includes(t)))
      want.set(b.id, { id: cur.id, manual: true }); // an admin pick that still names the same place
    else want.set(b.id, { id: null, manual: false });
  }
  // A REI record goes to one branch only: the first claim wins (titles/admin before the matcher).
  const taken = new Set<number>();
  for (const [bid, w] of [...want].sort((a, b) => Number(b[1].manual) - Number(a[1].manual))) {
    if (w.id == null) continue;
    if (taken.has(w.id)) want.set(bid, { id: null, manual: false });
    else taken.add(w.id);
  }
  // Free branches (not an admin choice): what the matcher pairs from scratch, if that REI record is still free.
  for (const b of rows) {
    const w = want.get(b.id)!;
    if (w.id != null || w.manual) continue;
    const id = segar.get(b.id);
    if (id != null && !taken.has(id)) (want.set(b.id, { id, manual: false }), taken.add(id));
  }

  // Apply: clear every link that changes first (rei_branch_id is unique), then set the new ones.
  const ubah = rows.filter((b) => {
    const w = want.get(b.id)!;
    const title = w.id != null ? teks(byId.get(w.id)!.title) : null;
    return w.id !== b.rei_branch_id || w.manual !== b.rei_manual || title !== b.rei_title;
  });
  const pindah = ubah.filter((b) => want.get(b.id)!.id !== b.rei_branch_id);
  if (pindah.length) await c.query('UPDATE branches SET rei_branch_id = NULL WHERE id = ANY($1::uuid[])', [pindah.map((b) => b.id)]);
  for (const b of ubah) {
    const w = want.get(b.id)!;
    const r = w.id != null ? byId.get(w.id)! : null;
    await c.query('UPDATE branches SET rei_branch_id = $2, rei_manual = $3, rei_title = $4 WHERE id = $1', [b.id, w.id, w.manual, r ? teks(r.title) : null]);
    if (w.id === b.rei_branch_id) continue;
    if (r) ch.linked.push(`${b.kode} ← ${r.title}`);
    else if (b.rei_branch_id != null) {
      ch.unlinked.push(`${b.kode} (bukan ${byId.get(b.rei_branch_id)?.title ?? '#' + b.rei_branch_id})`);
      // Back to the CRM details at once (the CRM sync would do it within 30 minutes).
      if (b.crm_nama)
        await c.query('UPDATE branches SET nama = coalesce(nama_karyawan, $2), alamat = coalesce($3, alamat), telepon = $4 WHERE id = $1', [b.id, namaCabangCrm(b.crm_nama), b.crm_alamat, b.crm_tel]);
    }
  }

  for (const b of rows) {
    const id = want.get(b.id)!.id;
    const r = id != null ? byId.get(id) : undefined;
    if (!r) continue;
    const res = await c.query(
      `UPDATE branches SET nama = coalesce(nama_karyawan, $2), alamat = coalesce($3, alamat), telepon = coalesce($4, telepon),
              jam_buka = $5, catatan_buka = $6, maps_url = $7, rei_synced_at = now()
        WHERE id = $1
        RETURNING (nama, alamat, telepon) IS DISTINCT FROM ($8::text, $9::text, $10::text) AS beda`,
      [b.id, namaCabang(r.title), teks(r.address), teks(r.phone), jamBuka(r.hours), teks(r.notes), teks(r.map_link), b.nama, b.alamat, b.telepon],
    );
    if (res.rows[0]?.beda) ch.updated.push(`${b.kode}: ${namaCabang(r.title)}`);
  }
}

async function doSync(actor: string): Promise<ReiResult> {
  try {
    const rei = await fetchRei();
    const changes: ReiChanges = { linked: [], unlinked: [], updated: [] };
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await simpan(c, rei, changes);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
    status = { at: new Date().toISOString(), ok: true, error: null, branches: rei.length, changes };
    if (changes.linked.length || changes.unlinked.length || changes.updated.length) {
      await audit(null, actor, 'rei.sync', changes);
      console.log(`[rei] ${rei.length} cabang REI · tertaut baru ${changes.linked.length}, dilepas ${changes.unlinked.length}, data cabang berubah ${changes.updated.length}`);
    }
    return { ok: true, branches: rei.length, changes };
  } catch (e) {
    const error = (e as Error).message;
    if (error !== status.error) console.warn(`[rei] sinkron dari ${reiUrl()} gagal: ${error}`);
    status = { ...status, at: new Date().toISOString(), ok: false, error };
    return { ok: false, error };
  }
}

/** One sync at a time; a second caller waits for the running one. */
export function syncRei(actor = 'sistem'): Promise<ReiResult> {
  if (!reiEnabled()) return Promise.resolve({ ok: false, error: 'REI_API_KEY belum diisi' });
  running ??= doSync(actor).finally(() => (running = null));
  return running;
}

/** First run after `setelah` (the CRM sync: links are checked against the CRM outlets); the promise is that run. */
export function startReiSync(setelah: Promise<unknown> = Promise.resolve()): Promise<unknown> {
  if (!reiEnabled()) {
    console.log('[rei] REI_API_KEY kosong — nama, alamat, telepon cabang mengikuti CRM');
    return setelah;
  }
  // Not awaited by the server: a slow REI server must not hold up the start.
  const pertama = setelah
    .catch(() => {})
    .then(() => syncRei())
    .then((r) => console.log(`[rei] sumber ${reiUrl()} — ${r.ok ? `${r.branches} cabang` : 'GAGAL: ' + r.error}`));
  setInterval(() => void syncRei(), SYNC_EVERY_MS).unref();
  return pertama;
}

/** For the admin pusat page: every branch with its link, and the REI list to pick from. */
export async function reiStatus() {
  const [branches, rei] = await Promise.all([
    q(
      `SELECT b.id, b.kode, b.nama, b.rei_branch_id, b.rei_manual, b.rei_synced_at, r.title AS rei_title
         FROM branches b LEFT JOIN rei_branches r ON r.id = b.rei_branch_id ORDER BY b.kode`,
    ),
    q('SELECT id, branch_number, title FROM rei_branches ORDER BY branch_number NULLS LAST, title'),
  ]);
  return { enabled: reiEnabled(), url: reiUrl(), everyHours: SYNC_EVERY_MS / 3600_000, lastSync: status, branches, rei };
}
