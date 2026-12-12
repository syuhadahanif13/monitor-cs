import { useState } from 'react';
import type { Transaction } from '@rajaemas/shared';
import { api } from '../api';

const LABEL = { antre: 'E-meterai: antre', proses: 'E-meterai: diproses', selesai: 'Surat bermeterai', gagal: 'E-meterai gagal' } as const;

/** Staff: e-meterai state of the ownership letter (the letter itself shows the stamped version), or the reason + "Coba lagi". */
export default function MeteraiInfo({ tx, run }: { tx: Transaction; run: (fn: () => Promise<unknown>, ok?: string) => unknown }) {
  const [busy, setBusy] = useState(false);
  const m = tx.documents.find((d) => d.kind === 'kepemilikan')?.meterai;
  if (!m) return null;
  if (m.status === 'selesai') return <span className="pill ok">✓ {LABEL.selesai}</span>;
  // the stamped letter carries the CS signature from the nota: stamping starts once the nota is signed
  if (m.status === 'antre' && !tx.ttdCs && !m.error) return <span className="pill wait">E-meterai: menunggu tanda tangan CS di nota</span>;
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
