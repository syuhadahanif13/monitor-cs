// Settings a superadmin switches in the app (table pengaturan), kept in memory on every server process.
// E-meterai on/off: env.ezMeteraiAktif holds the current value; EZMETERAI_AKTIF is only the value until a superadmin chose.
import { BIAYA_METERAI } from '@rajaemas/shared';
import { env } from './env.ts';
import { one, q } from './db.ts';
import { onBackplane, publish } from './backplane.ts';

const KUNCI_EMETERAI = 'emeterai_aktif';
const bawaanEMeterai = env.ezMeteraiAktif;
let diubah: { at: string; oleh: string | null } | null = null;

/** Reads the stored choice (none stored: EZMETERAI_AKTIF). */
export async function muatPengaturan(): Promise<void> {
  const r = await one<{ nilai: unknown; diubah_at: Date; diubah_oleh: string | null }>('SELECT nilai, diubah_at, diubah_oleh FROM pengaturan WHERE kunci = $1', [KUNCI_EMETERAI]);
  env.ezMeteraiAktif = r ? r.nilai === true : bawaanEMeterai;
  diubah = r ? { at: new Date(r.diubah_at).toISOString(), oleh: r.diubah_oleh } : null;
}

export const eMeteraiDiubah = () => diubah;

let mulai = false;
/** Every process: load now, follow changes from other processes (backplane), and re-read every 30 s as a fallback. */
export async function startPengaturan(): Promise<void> {
  if (mulai) return;
  mulai = true;
  await muatPengaturan().catch((e) => console.warn('[pengaturan]', e.message));
  setInterval(() => void muatPengaturan().catch(() => {}), 30_000).unref();
  onBackplane((ev) => {
    if (ev?.t === 'pengaturan') void muatPengaturan().catch(() => {});
  });
}

/**
 * Superadmin switches e-meterai on or off. The Rp12.000 materai fee follows it for jual transactions still running whose
 * customer has not signed the BAST yet (the total is fixed at that signature): off → no fee (paper letter with a physical
 * meterai), on → the fee again, except where CS chose a paper letter. Returns the counters whose transaction changed.
 */
export async function setEMeteraiAktif(aktif: boolean, oleh: string): Promise<{ counters: string[] }> {
  await q(
    `INSERT INTO pengaturan (kunci, nilai, diubah_at, diubah_oleh) VALUES ($1, $2, now(), $3)
     ON CONFLICT (kunci) DO UPDATE SET nilai = EXCLUDED.nilai, diubah_at = now(), diubah_oleh = EXCLUDED.diubah_oleh`,
    [KUNCI_EMETERAI, JSON.stringify(aktif), oleh],
  );
  await muatPengaturan();
  publish({ t: 'pengaturan' });
  const rows = await q<{ counter_id: string | null }>(
    `UPDATE transactions SET biaya_meterai = $1
      WHERE jenis = 'jual' AND status = 'aktif' AND signature_path IS NULL AND biaya_meterai <> $1 AND (NOT $2 OR NOT meterai_kertas)
      RETURNING counter_id`,
    [aktif ? BIAYA_METERAI : 0, aktif],
  );
  return { counters: [...new Set(rows.map((r) => r.counter_id).filter((x): x is string => !!x))] };
}
