// CS accounts from the REI employee data (karyawansource.ts): who counts as CS, and pairing the CS accounts that came
// from the CRM before (username from the CRM email, PIN already handed out) with an employee NIP, so those people keep
// their login, PIN and history. Pure, no database — exported for tests.
//
// CS = every employee in sub_divisi Frontliner except Head Store / Vice Head (they get a headstore account).
//
// Pairing an old account with an employee, by name, in rounds; each round only takes pairs that are unique on both
// sides, so a doubtful pair is left for admin pusat to pick:
//   1. same branch, same name (letters only, spacing and case ignored)
//   2. any branch, same name (the person moved shop since the CRM)
//   3. same branch, one name's words all in the other's, at least two words ("SITI NUR" ↔ "SITI NURHALIZA" is not;
//      "SITI NURHALIZA" ↔ "SITI NURHALIZA PUTRI" is)

export interface KaryawanLike {
  nip: string;
  nama: string;
  cabang: string | null;
  sub_divisi?: string | null;
  kategori_jabatan?: string | null;
}

export const SUB_DIVISI_CS = 'Frontliner';
/** CS accounts follow the employee data (default once KARYAWAN_API_KEY is set); CS_SUMBER=crm puts them back on the CRM. */
export const csDariKaryawan = () => !!(process.env.KARYAWAN_API_KEY ?? '').trim() && (process.env.CS_SUMBER ?? '').trim().toLowerCase() !== 'crm';
const HEAD = ['head store', 'vice head'];
const norm = (s: unknown) => String(s ?? '').trim().toLowerCase();

export const isCsKaryawan = (k: KaryawanLike) => norm(k.sub_divisi) === norm(SUB_DIVISI_CS) && !HEAD.includes(norm(k.kategori_jabatan));

/** "Siti  Nur-Haliza" → ["SITI", "NUR", "HALIZA"]; titles and single letters dropped. */
export function namaKata(s: string | null | undefined): string[] {
  return String(s ?? '')
    .toUpperCase()
    .normalize('NFKD')
    .replace(/[^A-Z ]+/g, ' ')
    .split(' ')
    .filter((t) => t.length > 1);
}
const kunci = (s: string) => namaKata(s).join(' ');

export interface AkunLama {
  id: string;
  nama: string;
  branchId: string;
}
export interface Orang {
  nip: string;
  nama: string;
  branchId: string | null;
}

/** account id → NIP. Accounts and people not in the result are left for admin pusat. */
export function pasangkanCs(akun: AkunLama[], orang: Orang[]): Map<string, string> {
  const out = new Map<string, string>();
  const freeA = new Map(akun.map((a) => [a.id, a]));
  const freeO = new Map(orang.map((o) => [o.nip, o]));
  const round = (sameBranch: boolean, match: (a: AkunLama, o: Orang) => boolean) => {
    const candA = new Map<string, string[]>();
    const candO = new Map<string, string[]>();
    for (const a of freeA.values()) {
      for (const o of freeO.values()) {
        if (sameBranch && o.branchId !== a.branchId) continue;
        if (!match(a, o)) continue;
        (candA.get(a.id) ?? candA.set(a.id, []).get(a.id)!).push(o.nip);
        (candO.get(o.nip) ?? candO.set(o.nip, []).get(o.nip)!).push(a.id);
      }
    }
    for (const [id, nips] of candA) {
      if (nips.length !== 1 || candO.get(nips[0])!.length !== 1) continue;
      out.set(id, nips[0]);
      freeA.delete(id);
      freeO.delete(nips[0]);
    }
  };
  const sama = (a: AkunLama, o: Orang) => kunci(a.nama) !== '' && kunci(a.nama) === kunci(o.nama);
  const termuat = (a: AkunLama, o: Orang) => {
    const x = namaKata(a.nama), y = namaKata(o.nama);
    const [pendek, panjang] = x.length <= y.length ? [x, y] : [y, x];
    if (pendek.length < 2) return false;
    const set = new Set(panjang);
    return pendek.every((t) => set.has(t));
  };
  round(true, sama);
  round(false, sama);
  round(true, termuat);
  return out;
}
