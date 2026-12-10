// Pairs CRM outlets with branches that already exist here (e.g. imported from the website), so the
// first CRM sync links them instead of creating duplicates. Names differ in style
// ("Aeropolis Tangerang" vs "RAJA EMAS - TANGERANG - AEROPOLIS"), so we compare word sets weighted by
// rarity (a shared "AEROPOLIS" counts far more than a shared "JAKARTA"), with the address as a
// second signal. Only confident, mutual-best pairs are linked; everything else is left alone.
// Pure, no database — exported for tests.

const STOP = new Set(['RAJA', 'EMAS', 'INDONESIA', 'OUTLET', 'KOTA', 'KAB', 'KABUPATEN', 'KEC', 'KECAMATAN', 'KEL', 'DESA', 'KELURAHAN',
  'JL', 'JALAN', 'NO', 'NOMOR', 'LT', 'LANTAI', 'BLOK', 'RT', 'RW', 'DAN', 'THE', 'UNIT', 'RAYA', 'DKI', 'PROVINSI', 'DAERAH', 'KHUSUS', 'IBUKOTA']);
const ALIAS: Record<string, string> = { MAL: 'MALL', PLASA: 'PLAZA', JAKSEL: 'SELATAN', JAKTIM: 'TIMUR', JAKBAR: 'BARAT', JAKUT: 'UTARA', JAKPUS: 'PUSAT', TANGSEL: 'TANGERANG' };

export function words(s: string | null | undefined) {
  const toks = String(s ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((t) => ALIAS[t] ?? t);
  return {
    list: toks.filter((t) => !/^\d+$/.test(t) && t.length > 1 && !STOP.has(t)),
    // "Cikini" and "Cikini 2" are different shops; postcodes / house numbers are not names.
    nums: [...new Set(toks.filter((t) => /^\d{1,2}$/.test(t)))].sort().join(','),
  };
}

/** "SURYA KENCANA" vs "SURYAKENCANA": join two adjacent words when the other side has them as one. */
function join(a: string[], other: string[]) {
  const o = new Set(other);
  const out: string[] = [];
  for (let i = 0; i < a.length; i++) {
    if (i + 1 < a.length && !o.has(a[i]) && o.has(a[i] + a[i + 1])) out.push(a[i] + a[i++ + 1]);
    else out.push(a[i]);
  }
  return out;
}

function weighted(al: string[], bl: string[], w: (t: string) => number) {
  const a = new Set(join(al, bl));
  const b = new Set(join(bl, al));
  let inter = 0, wa = 0, wb = 0;
  for (const t of a) (wa += w(t)), b.has(t) && (inter += w(t));
  for (const t of b) wb += w(t);
  return wa + wb ? (2 * inter) / (wa + wb) : 0;
}

// CRM outlets that are not shops: online channels, the app, back-office accounts.
const BUKAN_TOKO = /^(admin sistem|app rei|event|shopee|tik ?tok( shop)?|tokopedia|lazada)$/i;
// Listed twice in the CRM, staff under the other one: 110 = 103 (Pangkal Pinang), 28 = 33 (Mall Ambassador Kuningan).
const GANDA = new Set([110, 28]);
/** Never linked or turned into a branch by the sync. An admin can still link one by hand. */
export const lewatiOutlet = (o: { id: number; name: string }) => GANDA.has(o.id) || BUKAN_TOKO.test(o.name.trim().replace(/\s+/g, ' '));

/** CRM outlet name as customers should read it: "Outlet -  Kendal" → "Kendal", "REI-Cilegon" → "Cilegon". */
export function namaOutlet(name: string) {
  const n = name.replace(/\s+/g, ' ').trim();
  const bersih = n
    .replace(/^(outlet|outler|rei)\b[\s\-–]*/i, '')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .trim();
  return bersih || n;
}

export interface OutletIn { id: number; name: string; city?: string | null; address?: string | null }
export interface BranchIn { id: string; nama: string; alamat?: string | null }

const MIN_SCORE = 0.45;
const MIN_MARGIN = 0.08;

/** outlet id → best existing branch, only for confident mutual-best pairs. */
export function matchOutlets(outlets: OutletIn[], branches: BranchIn[]): Map<number, { branchId: string; score: number }> {
  const bw = branches.map((b) => ({ b, n: words(b.nama), a: words(b.alamat).list }));
  const ow = outlets.map((o) => ({ o, n: words(`${o.name} ${o.city ?? ''}`), nameOnly: words(o.name), a: words(o.address).list }));
  // Rarity over all names on both sides: words that name many shops (JAKARTA, MALL) weigh little.
  const df = new Map<string, number>();
  for (const x of [...bw.map((x) => x.n.list), ...ow.map((x) => x.n.list)]) for (const t of new Set(x)) df.set(t, (df.get(t) ?? 0) + 1);
  const N = bw.length + ow.length;
  const w = (t: string) => Math.log((N + 1) / ((df.get(t) ?? 0) + 1)) + 0.1;
  const aw = () => 1;

  const score = (o: (typeof ow)[number], b: (typeof bw)[number]) => {
    if (o.nameOnly.nums !== b.n.nums) return 0;
    // The CRM city is sometimes a province ("Jawa Barat"): score with and without it.
    const name = Math.max(weighted(o.n.list, b.n.list, w), weighted(o.nameOnly.list, b.n.list, w));
    // The outlet address often holds the mall name that the branch name uses ("Plaza Malioboro").
    const addr = o.a.length ? Math.max(b.a.length ? weighted(o.a, b.a, aw) : 0, weighted(o.a, b.n.list, w)) : name;
    return 0.75 * name + 0.25 * addr;
  };
  const S = ow.map((o) => bw.map((b) => score(o, b)));

  const out = new Map<number, { branchId: string; score: number }>();
  ow.forEach((o, i) => {
    const row = S[i];
    let j = -1;
    row.forEach((s, k) => (j < 0 || s > row[j]) && (j = k));
    if (j < 0 || row[j] < MIN_SCORE) return;
    const second = Math.max(0, ...row.filter((_, k) => k !== j));
    if (row[j] - second < MIN_MARGIN) return;
    // Mutual: no other outlet wants this branch more.
    const col = S.map((r) => r[j]);
    if (col.some((s, k) => k !== i && s >= row[j])) return;
    out.set(o.o.id, { branchId: bw[j].b.id, score: row[j] });
  });
  return out;
}

/** Branch name from a CRM outlet name: "Outlet -  Kendal" → "RAJA EMAS - KENDAL". */
export function namaCabangCrm(name: string) {
  const n = namaOutlet(name).toUpperCase();
  return /^RAJA EMAS\b/.test(n) ? n : `RAJA EMAS - ${n}`;
}
