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
// Branches follow the employee data, names included: one branch per branch name (different names = different shops).
// A name without a branch gets a new one (kode from the name, Counter 1); the CRM pairs it later by name. Branch names
// are the employee-data names (branches.nama_karyawan); the CRM and REI syncs keep their hands off the name.
//
// CS (karyawancs.ts; unless CS_SUMBER=crm): every Frontliner who is not Head Store / Vice Head gets a CS account at
// their branch, kept in step like the Head Store ones (branch, name; off when they leave Frontliner or the data). The
// CS accounts made from the CRM before keep their username, PIN and history: each is paired with an employee NIP by
// name (pasangkanCs). The CRM accounts left unpaired are switched off (nobody in the employee data is that CS), and every
// employee without an account gets a new one, username = NIP, no PIN yet.
//
// Roles follow the employee data too (karyawancs.ts peranKaryawan): Head Store / Vice Head, Frontliner = CS, Finance
// (sub-division Finance) and checkers (Admin Checker / Pengecekan Emas) get personal accounts, finance and checkers at the
// head office (PST). Someone who moves to another role keeps the account with the new role; someone with no role any more
// is switched off. Old CRM CS accounts no employee matches are switched off. Admin pusat and admin cabang stay app accounts.
// Finance accounts are only added from the data: once made, the data never corrects them (name, role, branch) nor
// switches them off — admin pusat keeps them (2026-12-17).
//
// Source since 2026-12-24: RAPIG (rapig-core gateway) when RAPIG_API_KEY + RAPIG_HMAC_SECRET are set — the old employee
// API (api-rei-a.vercel.app) is gone. RAPIG has other field names and coarser branch names ("REI Jogja 2" holds people
// of Yogyakarta, Sleman and Yogyakarta 2), so with RAPIG (admin pusat's choice, 2026-12-24):
//  - an existing account keeps its branch; branch names are not changed and no branch is created. A RAPIG branch name
//    is paired with the branch where more than half of its people's accounts are now, else by words (without "REI");
//    "Office …" / "Produksi …" (head office, factory) are never paired by the sync; a name with
//    neither waits for admin pusat in Pengaturan (its new people get no account until then).
//  - roles: CS = divisi Frontliner except Security Cabang (and Head Store / Vice Head); finance = jabatan Finance Staff /
//    Finance Asisten Manajer / Finance Manajer; checkers cannot be told apart from other Final QC staff, so checker
//    accounts are not this sync's business.
//
// Guards: an incomplete answer (fewer records than total), zero Head Stores, or a sync that would switch off more than
// max(10, 10%) active personal accounts changes nothing (admin pusat can force the last one).
import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { audit, pool, q } from './db.ts';
import { words } from './crmmatch.ts';
import { batasNonaktif } from './crmsource.ts';
import { csDariKaryawan, diToko, isCsKaryawan, kunciNip, pasangkanCs, PERAN_KARYAWAN, peranKaryawan, type PeranKaryawan } from './karyawancs.ts';
import { buatCounterAwal } from './counterawal.ts';

const rapigUrl = () => ((process.env.RAPIG_API_URL ?? '').trim() || 'https://api-rapig.rajaemas.cloud').replace(/\/+$/, '');
const rapigKey = () => (process.env.RAPIG_API_KEY ?? '').trim();
const rapigSecret = () => (process.env.RAPIG_HMAC_SECRET ?? '').trim();
/** Employee data from RAPIG (key + HMAC secret set) instead of the old employee API. */
export const sumberRapig = () => !!rapigKey() && !!rapigSecret();
const apiUrl = () =>
  sumberRapig() ? `${rapigUrl()}/api/karyawan/employees` : (process.env.KARYAWAN_API_URL ?? '').trim() || 'https://api-rei-a.vercel.app/api/v1/employees';
const apiKey = () => (process.env.KARYAWAN_API_KEY ?? '').trim();
export const karyawanEnabled = () => sumberRapig() || !!apiKey();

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
  // Added 2026-12-10 for the CS names: by the CRM outlet names, and for the last six by where the CRM had the same
  // people (at least 5, all or nearly all at that shop).
  'Bandar Lampung': 'LAMPUNG',
  'Bandung Buah Batu': 'OUTLET-BUAH-BATU-BADUNG',
  'Bekasi Tambun': 'GRAND-WISATA',
  'Bogor (Ps. Kebon Kembang)': 'BOGOR',
  Kuningan: 'OUTLET-KUNINGAN', // Kuningan, Jawa Barat (Mall Ambassador Kuningan is "Ambassador")
  Madura: 'MADURA-BANGKALAN',
  Salatiga: 'SALATIGA',
  Sumedang: 'OUTLET-SUMEDANG',
  'Bandung Bojong Soang': 'BDG-BOJONGSOANG',
  'Bogor (Surken)': 'BOGOR-SURYA-KENCANA',
  'Cibubur Plaza': 'BEKASI-CIBUBUR', // CRM "Plasa Cibubur"
  Citereup: 'BOGOR-CITEUREUP',
  Lubuklinggau: 'LUBUK-LINGGAU',
  Makasar: 'MAKASSAR',
  Palangkaraya: 'PALANGKA-RAYA',
  'Malang 2 (Batu)': 'MALANG-BATU',
  'Medan Center Point': 'MEDAN-CENTRE-POINT',
  Rangkasbitung: 'RANGKAS',
  'Surabaya (Bubutan)': 'SBY-2-BUBUTAN',
  'Surabaya 7 Kedungdoro': 'SBY-7-KEDUNG-DORO',
  'Tangerang Kota': 'TGR-PASAR-LAMA', // CRM "Tanggerang Kota"
};

export class SyncHeld extends Error {
  constructor(
    readonly deactivate: number,
    readonly active: number,
  ) {
    super(
      `sinkron dibatalkan: ${deactivate} dari ${active} akun pribadi (Head Store / CS) akan dinonaktifkan (batas ${batasNonaktif(active)}). ` +
        `Periksa sumber data karyawan (RAPIG_API_KEY / KARYAWAN_API_KEY); bila memang benar, admin pusat dapat memaksa sinkron`,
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
  /** Branches created because the employee data has people at a shop the app did not have. */
  cabangBaru: string[];
  /** Branches renamed to their employee-data name. */
  cabangNama: string[];
  /** CRM CS accounts paired with an employee NIP this sync. */
  csTerpasang: string[];
  /** Old CRM CS accounts no employee matches: switched off (the employee data decides who is CS). */
  csLamaNonaktif: string[];
  /** Doubled branches (same employee-data name) folded into one. */
  cabangDobel: string[];
}
/** A CS employee without an account, at a branch that still has unpaired CRM CS accounts: admin pusat pairs or creates. */
export interface Menunggu {
  nip: string;
  nama: string;
  branchId: string;
  kode: string;
}
export type KaryawanResult =
  | { ok: true; karyawan: number; heads: number; cs: number; changes: Changes }
  | { ok: false; error: string; held?: { deactivate: number; active: number } };

let status: {
  at: string | null;
  ok: boolean;
  error: string | null;
  karyawan: number;
  heads: number;
  cs: number;
  finance: number;
  checker: number;
  changes: Changes | null;
  held: { deactivate: number; active: number } | null;
  menunggu: Menunggu[];
} = {
  at: null,
  ok: false,
  error: null,
  karyawan: 0,
  heads: 0,
  cs: 0,
  finance: 0,
  checker: 0,
  changes: null,
  held: null,
  menunggu: [],
};
export const menungguAkun = () => status.menunggu;
let running: Promise<KaryawanResult> | null = null;

/** RAPIG request headers: X-API-Key + HMAC-SHA256 over METHOD, path+query, timestamp, nonce and the body hash. */
export function rapigHeaders(pathWithQuery: string, key: string, secret: string, now = Date.now()) {
  const ts = String(now);
  const nonce = crypto.randomBytes(16).toString('base64url');
  const canonical = `GET\n${pathWithQuery}\n${ts}\n${nonce}\n${crypto.createHash('sha256').update('').digest('hex')}`;
  return { 'X-API-Key': key, 'X-Timestamp': ts, 'X-Nonce': nonce, 'X-Signature': crypto.createHmac('sha256', secret).update(canonical).digest('hex') };
}

const FINANCE_RAPIG = ['finance staff', 'finance asisten manajer', 'finance manajer'];
/**
 * A RAPIG employee in the shape the sync knows (karyawancs.ts peranKaryawan): sub_divisi Frontliner for CS (not Security
 * Cabang), sub_divisi + cabang Finance for finance staff; any other divisi gives no role. Checkers are never derived.
 */
export function dariRapig(r: any): Karyawan {
  const divisi = teks(r?.divisi);
  const jabatan = teks(r?.jabatan);
  const j = (jabatan ?? '').toLowerCase();
  const finance = FINANCE_RAPIG.includes(j);
  const frontliner = divisi?.toLowerCase() === 'frontliner' && j !== 'security cabang';
  return {
    nip: String(r?.nip ?? '').trim(),
    nama: String(r?.nama_lengkap ?? r?.nama ?? '').trim(),
    cabang: finance ? 'Finance' : teks(r?.cabang_toko),
    perusahaan: teks(r?.perusahaan),
    sub_divisi: finance ? 'Finance' : frontliner ? 'Frontliner' : divisi && divisi.toLowerCase() !== 'frontliner' ? divisi : null,
    posisi_jabatan: jabatan,
    kategori_jabatan: teks(r?.kategori_jabatan),
  };
}

async function page(offset: number): Promise<{ data: Karyawan[]; total: number }> {
  const rapig = sumberRapig();
  const path = rapig ? `/api/karyawan/employees?limit=${PAGE}&offset=${offset}&status_aktif=1` : null;
  const res = await fetch(rapig ? `${rapigUrl()}${path}` : `${apiUrl()}?limit=${PAGE}&offset=${offset}`, {
    headers: {
      ...(rapig ? rapigHeaders(path!, rapigKey(), rapigSecret()) : { 'X-API-Key': apiKey() }),
      accept: 'application/json',
      'user-agent': 'RajaEmas-CSMonitor/1.0',
    },
    signal: AbortSignal.timeout(30_000),
  });
  const body: any = await res.json().catch(() => null);
  if (res.status === 401 || res.status === 403)
    throw new Error(`kunci API karyawan ditolak (${res.status}${body?.error?.code ? ` ${body.error.code}` : ''})`);
  if (!res.ok || !Array.isArray(body?.data) || typeof body?.total !== 'number')
    throw new Error(`HTTP ${res.status}: ${body?.error?.message ?? body?.detail ?? body?.message ?? 'format respons tidak dikenal'}`);
  return { data: rapig ? body.data.map(dariRapig) : body.data, total: body.total };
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

async function buatCabang(c: PoolClient, nama: string, branches: { kode: string }[]) {
  const dasar = nama.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
  let kode = dasar;
  for (let i = 2; branches.some((b) => b.kode === kode); i++) kode = `${dasar.slice(0, 27)}-${i}`;
  const b = (
    await c.query('INSERT INTO branches (kode, nama, nama_karyawan) VALUES ($1, $2, $2) RETURNING id, kode, nama', [kode, nama])
  ).rows[0] as { id: string; kode: string; nama: string };
  await buatCounterAwal(c, b.id);
  return b;
}

async function simpan(c: PoolClient, people: Karyawan[], withCs: boolean, force: boolean, ch: Changes, rapig = false): Promise<Menunggu[]> {
  const branches = (await c.query('SELECT id, kode, nama, nama_karyawan FROM branches WHERE NOT gudang')).rows as {
    id: string;
    kode: string;
    nama: string;
    nama_karyawan?: string | null;
  }[];
  const byKode = new Map(branches.map((b) => [b.kode, b]));
  const byId = new Map(branches.map((b) => [b.id, b]));

  // 1. Branches follow the employee data, names included: one branch per branch name ("Padang" and "Padangsidimpuan",
  //    "Makassar" and "Makasar" are different branches). A name keeps the branch it is paired with (kode, counters,
  //    history stay); a name with none gets a new branch. A branch claimed by more than one name goes to one of them:
  //    admin pusat's pick, else the name the branch already carries, else the name whose words are in the branch name, else the one sharing most words with the
  //    branch name and code, else the fewest extra words, else the most people. The others get branches of their own. Every paired branch then carries the employee-data name.
  // Two branches carrying the same employee-data name (an earlier version made such doubles): keep one (the CRM-linked
  // one, else the shortest code), move the other's accounts and name pairs over, and remove it when it has no history;
  // a double that has history only loses the name.
  const perNama = new Map<string, typeof branches>();
  if (!rapig) for (const b of branches) if (b.nama_karyawan) perNama.set(b.nama_karyawan, [...(perNama.get(b.nama_karyawan) ?? []), b]);
  for (const [nama, bs] of perNama) {
    if (bs.length < 2) continue;
    const crm = new Set((await c.query('SELECT id FROM branches WHERE id = ANY($1::uuid[]) AND crm_outlet_id IS NOT NULL', [bs.map((b) => b.id)])).rows.map((r) => r.id));
    const [tetap, ...dobel] = [...bs].sort((a, b) => Number(crm.has(b.id)) - Number(crm.has(a.id)) || a.kode.length - b.kode.length || a.kode.localeCompare(b.kode));
    for (const d of dobel) {
      await c.query('UPDATE staff SET branch_id = $2 WHERE branch_id = $1', [d.id, tetap.id]);
      await c.query('UPDATE karyawan_cabang SET branch_id = $2 WHERE branch_id = $1', [d.id, tetap.id]);
      await c.query('SAVEPOINT dobel');
      try {
        await c.query('DELETE FROM counters WHERE branch_id = $1', [d.id]);
        await c.query('DELETE FROM branches WHERE id = $1', [d.id]);
        await c.query('RELEASE SAVEPOINT dobel');
        branches.splice(branches.indexOf(d), 1);
        byKode.delete(d.kode);
        byId.delete(d.id);
        ch.cabangDobel.push(`${d.kode} → ${tetap.kode} (${nama}, dihapus)`);
      } catch {
        await c.query('ROLLBACK TO SAVEPOINT dobel');
        await c.query('UPDATE branches SET nama_karyawan = NULL WHERE id = $1', [d.id]);
        d.nama_karyawan = null;
        ch.cabangDobel.push(`${d.kode} → ${tetap.kode} (${nama}, ada riwayat: tetap ada)`);
      }
    }
  }

  const pairs = new Map((await c.query('SELECT nama, branch_id, manual FROM karyawan_cabang')).rows.map((r) => [r.nama, r]));
  const jumlah = new Map<string, number>();
  for (const k of people) { const n = teks(k.cabang); if (n && diToko(peranKaryawan(k))) jumlah.set(n, (jumlah.get(n) ?? 0) + 1); }
  const names = [...jumlah.keys()].sort();
  // RAPIG: the branch where most of a name's people have their (shop) account now.
  const mayoritas = new Map<string, string>();
  if (rapig) {
    const akun = new Map(
      (await c.query(`SELECT nip, branch_id FROM staff WHERE nip IS NOT NULL AND active AND role IN ('cs', 'headstore')`)).rows.map((r) => [kunciNip(r.nip), r.branch_id as string]),
    );
    const hitung = new Map<string, Map<string, number>>();
    for (const k of people) {
      const n = teks(k.cabang);
      const b = akun.get(kunciNip(k.nip));
      if (!n || !b || !diToko(peranKaryawan(k))) continue;
      const m = hitung.get(n) ?? new Map<string, number>();
      m.set(b, (m.get(b) ?? 0) + 1);
      hitung.set(n, m);
    }
    for (const [n, m] of hitung) {
      const [b, jml] = [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
      const semua = [...m.values()].reduce((x, y) => x + y, 0);
      if (jml * 2 > semua) mayoritas.set(n, b); // more than half, else admin pusat picks
    }
  }
  const want = new Map<string, string | null>();
  for (const nama of names) {
    const p = pairs.get(nama);
    if (rapig) {
      const kata = nama.replace(/^REI\s+/i, '');
      // Head office and factory ("Office Cengkareng", "Produksi Citra") are no shop: only admin pusat pairs them.
      if (/^(office|produksi)\b/i.test(nama)) {
        want.set(nama, p?.manual ? p.branch_id : null);
        continue;
      }
      want.set(
        nama,
        p?.manual
          ? p.branch_id
          : ((p?.branch_id && byId.has(p.branch_id) ? p.branch_id : null) ??
              mayoritas.get(nama) ??
              byKode.get(CABANG_AWAL[kata] ?? '')?.id ??
              cocokCabang(kata, branches)),
      );
      continue;
    }
    // The branch already carrying this name comes first: an older version of this sync (or a hand edit) may have pointed
    // the name elsewhere since.
    const sendiri = branches.find((b) => b.nama_karyawan === nama)?.id ?? null;
    want.set(
      nama,
      p?.manual
        ? p.branch_id
        : (sendiri ?? (p?.branch_id && byId.has(p.branch_id) ? p.branch_id : null) ?? byKode.get(CABANG_AWAL[nama] ?? '')?.id ?? cocokCabang(nama, branches)),
    );
  }
  // Words a name shares with the branch name and code (DELTA MAS = DELTAMAS): "AEON Delta Mas" beats "Cikarang" for AEON-DELTAMAS.
  const sama = (nama: string, id: string) => {
    const b = byId.get(id)!;
    const has = new Set([...words(b.nama).list, ...words(b.kode).list]);
    const w = words(nama).list;
    let n = 0;
    for (let i = 0; i < w.length; i++) {
      if (has.has(w[i])) n++;
      else if (i + 1 < w.length && has.has(w[i] + w[i + 1])) (n += 2), i++;
    }
    return n;
  };
  const klaim = new Map<string, string[]>();
  for (const [nama, id] of want) if (id) klaim.set(id, [...(klaim.get(id) ?? []), nama]);
  // RAPIG names are coarser: several may share one branch.
  for (const [id, ns] of rapig ? [] : klaim) {
    if (ns.length < 2) continue;
    const manual = ns.filter((n) => pairs.get(n)?.manual);
    const bernama = ns.filter((n) => byId.get(id)!.nama_karyawan === n);
    const menang = manual.length
      ? manual
      : bernama.length
        ? bernama
        : [
          [...ns].sort(
            (a, b) =>
              Number(cocokCabang(b, branches) === id) - Number(cocokCabang(a, branches) === id) ||
              sama(b, id) - sama(a, id) ||
              words(a).list.length - words(b).list.length ||
              (jumlah.get(b) ?? 0) - (jumlah.get(a) ?? 0) ||
              a.localeCompare(b),
          )[0],
        ];
    for (const n of ns) if (!menang.includes(n)) want.set(n, null);
  }
  const cabangOf = new Map<string, string | null>();
  for (const nama of names) {
    const p = pairs.get(nama);
    let id = want.get(nama) ?? null;
    // No branch for this name yet: create it. A manual pair without a branch = admin pusat said it is no shop.
    if (!id && !p?.manual && !rapig) {
      const b = await buatCabang(c, nama, branches);
      branches.push(b);
      byKode.set(b.kode, b);
      byId.set(b.id, b);
      id = b.id;
      ch.cabangBaru.push(`${b.kode} (${nama})`);
    }
    if (!p || p.branch_id !== id) {
      await c.query(
        `INSERT INTO karyawan_cabang (nama, branch_id) VALUES ($1, $2)
         ON CONFLICT (nama) DO UPDATE SET branch_id = EXCLUDED.branch_id`,
        [nama, id],
      );
      if (id) ch.paired.push(`${nama} → ${byId.get(id)!.kode}`);
    }
    await c.query('UPDATE karyawan_cabang SET seen_at = now() WHERE nama = $1', [nama]);
    cabangOf.set(nama, id && byId.has(id) ? id : null);
  }
  // The branch name is the employee-data name. nama_karyawan keeps it there: the CRM and REI syncs no longer rename it.
  const namaOf = new Map<string, string>();
  for (const [nama, id] of rapig ? [] : cabangOf) {
    if (!id) continue;
    const cur = namaOf.get(id);
    if (!cur || (jumlah.get(nama) ?? 0) > (jumlah.get(cur) ?? 0)) namaOf.set(id, nama);
  }
  for (const [id, nama] of namaOf) {
    const r = await c.query(
      `UPDATE branches SET nama = $2, nama_karyawan = $2 WHERE id = $1 AND (nama IS DISTINCT FROM $2 OR nama_karyawan IS DISTINCT FROM $2) RETURNING kode`,
      [id, nama],
    );
    if (r.rowCount) {
      ch.cabangNama.push(`${r.rows[0].kode}: ${byId.get(id)!.nama} → ${nama}`);
      byId.get(id)!.nama = nama;
    }
  }
  // Finance and checkers: the head office branch (PST), like the shared finance / checker accounts.
  const pusat = byKode.get('PST')?.id ?? null;
  const branchOf0 = (k: Karyawan) => (diToko(peranKaryawan(k)) ? (cabangOf.get(teks(k.cabang) ?? '') ?? null) : pusat);

  // 2. CRM CS accounts without a NIP: pair them with CS employees who have no account yet.
  const staff = (await c.query('SELECT id, nama, username, branch_id, active, nip, jabatan, role, crm_cs_id FROM staff')).rows;
  const byNip = new Map(staff.filter((s) => s.nip).map((s) => [kunciNip(s.nip), s]));
  // RAPIG: someone who already has a shop account stays at that branch while they keep a shop role — unless admin pusat
  // marked their branch name as no shop (a closed shop): then no shop account.
  const bukanToko = (k: Karyawan) => {
    const p = pairs.get(teks(k.cabang) ?? '');
    return !!p?.manual && !p.branch_id;
  };
  const branchOf = (k: Karyawan) => {
    if (rapig && diToko(peranKaryawan(k)) && bukanToko(k)) return null;
    const s = rapig ? byNip.get(kunciNip(k.nip)) : null;
    return s?.branch_id && diToko(s.role) && diToko(peranKaryawan(k)) ? (s.branch_id as string) : branchOf0(k);
  };
  const lamaCs = () => staff.filter((s) => s.role === 'cs' && !s.nip && s.active && s.crm_cs_id != null);
  if (withCs) {
    const orang = people.filter((k) => isCsKaryawan(k) && !byNip.has(kunciNip(k.nip))).map((k) => ({ nip: k.nip, nama: String(k.nama ?? ''), branchId: branchOf(k) }));
    for (const [id, nip] of pasangkanCs(
      lamaCs().map((s) => ({ id: s.id, nama: s.nama, branchId: s.branch_id })),
      orang,
    )) {
      const s = staff.find((x) => x.id === id)!;
      await c.query('UPDATE staff SET nip = $2 WHERE id = $1', [id, nip]);
      s.nip = nip;
      byNip.set(kunciNip(nip), s);
      ch.csTerpasang.push(`${s.username} ← ${nip}`);
    }
  }
  // The employee data decides who is CS: an old CRM account no employee matches is no Frontliner any more. Not counted by
  // the switch-off guard (that guards NIP accounts against a bad answer; these are paired by name, above).
  if (withCs) {
    for (const s of lamaCs()) {
      await c.query('UPDATE staff SET active = false WHERE id = $1', [s.id]);
      s.active = false;
      ch.csLamaNonaktif.push(`${s.username} ${s.nama}`);
    }
  }
  const lamaPerCabang = new Set(lamaCs().map((s) => s.branch_id));

  // 3. Personal accounts, role from the employee data: Head Store / Vice Head, CS, finance, checker.
  const taken = new Set(staff.map((s) => s.username));
  const keep = new Set<string>();
  const todo: { k: Karyawan; branchId: string; role: PeranKaryawan }[] = [];
  for (const k of people) {
    const role = peranKaryawan(k);
    if (!role) continue;
    // Still in the data with a role: never switched off, even while their branch name waits for admin pusat.
    keep.add(kunciNip(k.nip));
    const branchId = branchOf(k);
    if (branchId) todo.push({ k, branchId, role });
  }
  // Without the CS part, CS accounts linked to a NIP are not this sync's business. Admin pusat / admin cabang accounts
  // that carry a NIP are not either. Finance accounts neither (admin pusat, 2026-12-17): the employee data does not
  // correct them — name, role and branch stay as set, and they are never switched off. It only adds new ones.
  // RAPIG cannot tell checkers apart: checker accounts are left alone too.
  const mine = (s: { nip: string | null; role: string }) =>
    !!s.nip && PERAN_KARYAWAN.includes(s.role as PeranKaryawan) && s.role !== 'finance' && !(rapig && s.role === 'checker') && (withCs || s.role !== 'cs');
  const active = staff.filter((s) => mine(s) && s.active).length;
  const drop = staff.filter((s) => mine(s) && s.active && !keep.has(kunciNip(s.nip)));
  if (!force && drop.length > batasNonaktif(active)) throw new SyncHeld(drop.length, active);

  const menunggu: Menunggu[] = [];
  for (const { k, branchId, role } of todo) {
    const nama = String(teks(k.nama) ?? k.nip).toUpperCase().slice(0, 80);
    const jabatan = teks(k.kategori_jabatan);
    const s = byNip.get(kunciNip(k.nip));
    if (s) {
      if (s.role === 'finance') continue; // finance accounts: not corrected from the employee data (see mine)
      if (rapig && s.role === 'checker') continue; // checkers: see mine
      // The role follows the employee data (CS → Head Store, Frontliner → Finance, …); an admin account keeps its role.
      const nextRole = PERAN_KARYAWAN.includes(s.role) ? role : s.role;
      if (s.nama !== nama || s.branch_id !== branchId || !s.active || s.jabatan !== jabatan || s.role !== nextRole) {
        await c.query('UPDATE staff SET nama = $2, branch_id = $3, active = true, jabatan = $4, role = $5 WHERE id = $1', [s.id, nama, branchId, jabatan, nextRole]);
        ch.updated.push(`${s.username} (${byId.get(branchId)!.kode})`);
      }
      continue;
    }
    if (role === 'cs' && lamaPerCabang.has(branchId)) {
      menunggu.push({ nip: k.nip, nama, branchId, kode: byId.get(branchId)!.kode });
      continue;
    }
    const base = usernameNip(k.nip) || role;
    let username = base;
    for (let i = 2; taken.has(username); i++) username = `${base.slice(0, 27)}-${i}`;
    taken.add(username);
    await c.query(
      `INSERT INTO staff (branch_id, nama, username, pin_hash, role, nip, jabatan, active) VALUES ($1,$2,$3,'',$4,$5,$6,true)`,
      [branchId, nama, username, role, k.nip, jabatan],
    );
    ch.added.push(`${username} ${nama} (${byId.get(branchId)!.kode})`);
  }
  for (const s of drop) {
    await c.query('UPDATE staff SET active = false WHERE id = $1', [s.id]);
    ch.deactivated.push(`${s.username} ${s.nama}`);
  }

  // 4. Shared accounts headstore.<kode>: off while the branch has an active personal account, back on when not.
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
  return menunggu;
}

async function doSync(actor: string, force: boolean): Promise<KaryawanResult> {
  try {
    const all = await fetchKaryawan();
    const withCs = csDariKaryawan();
    const heads = all.filter(isHeadStore);
    const cs = withCs ? all.filter(isCsKaryawan) : [];
    if (!heads.length) throw new Error('data karyawan tidak berisi Head Store / Vice Head — sinkron dibatalkan, akun tidak diubah');
    if (withCs && !cs.length) throw new Error('data karyawan tidak berisi CS (Frontliner) — sinkron dibatalkan, akun tidak diubah');
    const changes: Changes = { added: [], updated: [], deactivated: [], umumOff: [], umumOn: [], paired: [], cabangBaru: [], cabangNama: [], csTerpasang: [], csLamaNonaktif: [], cabangDobel: [] };
    let menunggu: Menunggu[] = [];
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      menunggu = await simpan(c, all.filter((k) => { const r = peranKaryawan(k); return !!r && (withCs || r !== 'cs'); }), withCs, force, changes, sumberRapig());
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
    const jumlah = (r: string) => all.filter((k) => peranKaryawan(k) === r).length;
    status = { at: new Date().toISOString(), ok: true, error: null, karyawan: all.length, heads: heads.length, cs: cs.length,
      finance: jumlah('finance'), checker: jumlah('checker'), changes, held: null, menunggu };
    if (Object.values(changes).some((x) => x.length)) {
      await audit(null, actor, force ? 'karyawan.sync_paksa' : 'karyawan.sync', changes);
      console.log(
        `[karyawan] ${heads.length} Head Store/Vice Head, ${cs.length} CS · akun baru ${changes.added.length}, berubah ${changes.updated.length}, ` +
          `nonaktif ${changes.deactivated.length}, CS CRM terpasang ${changes.csTerpasang.length} / dinonaktifkan ${changes.csLamaNonaktif.length}, ` +
          `cabang baru ${changes.cabangBaru.length}, menunggu admin ${menunggu.length}, ` +
          `akun umum nonaktif ${changes.umumOff.length} / aktif lagi ${changes.umumOn.length}`,
      );
    }
    return { ok: true, karyawan: all.length, heads: heads.length, cs: cs.length, changes };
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
  if (!karyawanEnabled()) return Promise.resolve({ ok: false, error: 'RAPIG_API_KEY + RAPIG_HMAC_SECRET (atau KARYAWAN_API_KEY) belum diisi' });
  running ??= doSync(actor, force).finally(() => (running = null));
  return running;
}

/** First run after `setelah` (the branch syncs: employees are paired with branches by name). */
export function startKaryawanSync(setelah: Promise<unknown> = Promise.resolve()) {
  if (!karyawanEnabled()) {
    console.log('[karyawan] RAPIG_API_KEY / KARYAWAN_API_KEY kosong — akun Head Store tidak disinkron dari data karyawan REI');
    return;
  }
  void setelah.catch(() => {}).then(() => syncKaryawan()).then((r) =>
    console.log(`[karyawan] sumber ${apiUrl()} — ${r.ok ? `${r.heads} Head Store/Vice Head, ${r.cs} CS dari ${r.karyawan} karyawan` : 'GAGAL: ' + r.error}`),
  );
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
  return { enabled: karyawanEnabled(), csDariKaryawan: csDariKaryawan(), url: apiUrl(), everyHours: SYNC_EVERY_MS / 3600_000, jabatan: JABATAN_HEADSTORE, lastSync: status, pairs, akun, branches };
}
