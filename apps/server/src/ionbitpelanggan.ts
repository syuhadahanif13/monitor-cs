// Pelanggan lama dari CRM IONBIT (sumber yang sama dengan crmsource.ts): saat CS mengisi data pelanggan, orang yang
// pernah bertransaksi sebelum Monitoring CS dikenali, lalu nomor HP dan status ulasan Google-nya ikut terisi.
//   GET /customers?search=…  → cari berdasarkan nama atau nomor HP (substring); daftar ini tanpa NIK.
//   GET /customers/{id}      → detail dengan NIK dan transactions_summary.
// Cocok bila NIK detail = NIK KTP (dicari lewat nama), atau nomor HP persis sama (dicari lewat HP).
// IONBIT tidak menyimpan tanggal lahir. Hasil disimpan sebentar di memori: tarikan berikutnya untuk orang yang sama
// (saat transaksi dibuat) tidak bertanya lagi.
import { crmSourceEnabled, get } from './crmsource.ts';

export interface PelangganIonbit {
  id: number;
  nama: string;
  hp: string | null;
  sudahUlasan: boolean;
  transaksi: number;
  terakhir: string | null;
  /** nik = NIK di IONBIT sama dengan NIK KTP; hp = nomor HP sama persis */
  cocok: 'nik' | 'hp';
}
interface Ringkas {
  id: number;
  name: string;
  phone: string | null;
  is_google_maps_reviewed: boolean | null;
}
interface Detail extends Ringkas {
  nik: string | null;
  transactions_summary?: { count?: number; last_date?: string | null } | null;
}

/** 0812…, 62812…, +62 812… → 812… (nomor nasional tanpa awalan) */
export const hpNasional = (v: string | null | undefined) => {
  const d = String(v ?? '').replace(/\D/g, '');
  return d.startsWith('62') ? d.slice(2) : d.startsWith('0') ? d.slice(1) : d;
};
const namaSama = (a: string, b: string) => a.replace(/[^A-Z]/gi, '').toUpperCase() === b.replace(/[^A-Z]/gi, '').toUpperCase();
/** Calon dengan nama sama persis yang diperiksa NIK-nya (satu permintaan detail per calon). */
const MAKS_CALON = 12;
const SIMPAN_MS = 30 * 60_000;
const simpan = new Map<string, { at: number; hasil: PelangganIonbit | null }>();

const hasil = (d: Detail, cocok: PelangganIonbit['cocok']): PelangganIonbit => ({
  id: d.id,
  nama: String(d.name ?? '').trim().toUpperCase(),
  hp: d.phone ? String(d.phone).replace(/\D/g, '') : null,
  sudahUlasan: !!d.is_google_maps_reviewed,
  transaksi: Number(d.transactions_summary?.count ?? 0) || 0,
  terakhir: d.transactions_summary?.last_date ?? null,
  cocok,
});
const detail = (id: number) => get<Detail>(`/customers/${id}`).then((r) => r.data);
const cari = (kata: string) => get<Ringkas[]>(`/customers?per_page=50&search=${encodeURIComponent(kata)}`).then((r) => (Array.isArray(r.data) ? r.data : []));

/**
 * Pelanggan IONBIT untuk orang ini: lewat NIK (nama KTP dicari, NIK dicocokkan), lalu lewat nomor HP. null = tidak
 * ada, atau CRM belum diatur. Galat jaringan dilempar: pemanggil memutuskan apakah menunggu.
 */
export async function cariPelangganIonbit(p: { nik?: string | null; nama?: string | null; hp?: string | null }): Promise<PelangganIonbit | null> {
  if (!crmSourceEnabled()) return null;
  const nik = String(p.nik ?? '').replace(/\D/g, '');
  const nama = String(p.nama ?? '').replace(/\s+/g, ' ').trim();
  const hp = hpNasional(p.hp);
  const kunci = `${nik}|${nama.toUpperCase()}|${hp}`;
  const lama = simpan.get(kunci);
  if (lama && Date.now() - lama.at < SIMPAN_MS) return lama.hasil;
  let ketemu: PelangganIonbit | null = null;
  if (nik.length === 16 && nama.length >= 3) {
    const calon = (await cari(nama)).filter((c) => namaSama(c.name ?? '', nama)).slice(0, MAKS_CALON);
    const rinci = await Promise.all(calon.map((c) => detail(c.id).catch(() => null)));
    const d = rinci.find((x) => x && String(x.nik ?? '').replace(/\D/g, '') === nik);
    if (d) ketemu = hasil(d, 'nik');
  }
  if (!ketemu && hp.length >= 9) {
    const c = (await cari(hp)).find((x) => hpNasional(x.phone) === hp);
    if (c) {
      const d = await detail(c.id).catch(() => null);
      // a different NIK on the same number (family phone): not this person
      const nikLain = d?.nik && nik.length === 16 && String(d.nik).replace(/\D/g, '').length === 16 && String(d.nik).replace(/\D/g, '') !== nik;
      if (!nikLain) ketemu = hasil(d ?? { ...c, nik: null }, 'hp');
    }
  }
  if (simpan.size > 2000) simpan.clear();
  simpan.set(kunci, { at: Date.now(), hasil: ketemu });
  return ketemu;
}
