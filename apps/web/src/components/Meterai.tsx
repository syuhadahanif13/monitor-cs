import { useState } from 'react';
import { nilaiEmasTx, perluMeterai, type Transaction } from '@rajaemas/shared';
import { api } from '../api';

const LABEL = { antre: 'E-meterai: antre', proses: 'E-meterai: diproses', selesai: 'Surat bermeterai', gagal: 'E-meterai gagal' } as const;

/** Staff: e-meterai state of the ownership letter (the letter itself shows the stamped version), or the reason + "Coba lagi". */
export default function MeteraiInfo({ tx, run, pilih = false }: { tx: Transaction; run: (fn: () => Promise<unknown>, ok?: string) => unknown; /** CS console: may switch between e-meterai and paper */ pilih?: boolean }) {
  const [busy, setBusy] = useState(false);
  const m = tx.documents.find((d) => d.kind === 'kepemilikan')?.meterai;
  const perlu = tx.jenis === 'jual' && !tx.demo && perluMeterai(nilaiEmasTx(tx, 'final'));
  // e-meterai (default) or the letter signed on paper with a physical meterai: CS picks until the nota is signed.
  // Shown for every running jual (also demo, and before the value is known); below Rp5 juta neither is needed.
  const bisaPilih = pilih && !tx.emeteraiMati && tx.jenis === 'jual' && tx.status === 'aktif' && !tx.ttdCs && m?.status !== 'proses' && m?.status !== 'selesai';
  const ubah = (kertas: boolean) => async () => {
    setBusy(true);
    await run(() => api(`/api/tx/${tx.id}/meterai-kertas`, { body: { kertas } }), kertas ? 'Surat ditandatangani di kertas (meterai tempel)' : 'Surat memakai e-meterai');
    setBusy(false);
  };
  const pilihan = bisaPilih && (
    <span className="meterai-pilih" role="group" aria-label="Meterai surat kepemilikan">
      <button type="button" className={`btn sm ${tx.meteraiKertas ? 'ghost' : 'gold'}`} disabled={busy} aria-pressed={!tx.meteraiKertas} onClick={ubah(false)}>
        E-meterai
      </button>
      <button type="button" className={`btn sm ${tx.meteraiKertas ? 'gold' : 'ghost'}`} disabled={busy} aria-pressed={!!tx.meteraiKertas} onClick={ubah(true)}>
        TTD kertas
      </button>
    </span>
  );
  if (tx.meteraiKertas)
    return (
      <>
        {pilihan}
        {perlu && <span className="pill wait">Meterai tempel di kertas</span>}
      </>
    );
  // below Rp5 juta the letter needs no meterai: nothing about it shows (a letter already stamped stays as it is)
  if (!perlu && m?.status !== 'selesai' && m?.status !== 'proses') return pilihan || null;
  if (!m) return pilihan || null;
  if (m.status === 'selesai') return <span className="pill ok">✓ {LABEL.selesai}</span>;
  // the stamped letter carries the CS signature from the nota: stamping starts once the nota is signed
  if (m.status === 'antre' && !tx.ttdCs && !m.error)
    return (
      <>
        {pilihan}
        <span className="pill wait">E-meterai: menunggu tanda tangan CS di nota</span>
      </>
    );
  const masalah = m.status === 'gagal' || !!m.error;
  return (
    <>
      <span className={`pill ${m.status === 'gagal' ? 'bad' : 'wait'}`}>{LABEL[m.status]}</span>
      {masalah && (
        <>
          <button
            className="btn ghost sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await run(() => api(`/api/tx/${tx.id}/meterai`, { body: {} }), 'E-meterai dicoba lagi');
              setBusy(false);
            }}
          >
            Coba lagi
          </button>
          {m.error && (
            <span className="muted" style={{ flexBasis: '100%', fontSize: 13 }}>
              {m.error}. Transaksi tetap bisa dilanjutkan.
            </span>
          )}
        </>
      )}
    </>
  );
}
