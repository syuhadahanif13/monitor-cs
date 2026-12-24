import { useEffect, useState } from 'react';
import { ID_JENIS_LABEL, type Transaction } from '@rajaemas/shared';
import { api, fmtTime, getToken } from '../api';
import { SignaturePad } from './SignaturePad';

/**
 * CS signs the nota. Jual: "Dibayar oleh", after the customer and before the Head Store, who cannot validate until then.
 * Beli: "Diterbitkan oleh", once the payment is recorded.
 */
export function TtdCs({ tx, run }: { tx: Transaction; run: (fn: () => Promise<unknown>, ok?: string) => void }) {
  const [ttd, setTtd] = useState<string | null>(null);
  const [sesuai, setSesuai] = useState(false);
  const beli = tx.jenis === 'beli';
  if (tx.ttdCs)
    return (
      <div className="ttd-cs-done">
        <img src={tx.ttdCs.url} alt="Tanda tangan CS" />
        <span>
          ✓ Nota ditandatangani CS <b>{tx.ttdCs.nama}</b> · {fmtTime(tx.ttdCs.at)}.{beli ? '' : ' Menunggu tanda tangan Head Store.'}
        </span>
      </div>
    );
  return (
    <div className="ttd-cs">
      {!beli && (
        <div className="ttd-urutan">
          <span className="ok">✓ Pelanggan</span>
          <span className="now">CS — Anda</span>
          <span className="wait">Head Store</span>
        </div>
      )}
      <CocokTtd tx={tx} sesuai={sesuai} setSesuai={setSesuai} />
      <label className="f">Tanda tangan CS di nota ({beli ? 'Diterbitkan oleh' : 'Dibayar oleh'})</label>
      <SignaturePad onChange={setTtd} />
      <button
        className="btn gold"
        disabled={!ttd || !sesuai}
        style={{ marginTop: 8 }}
        onClick={() => run(() => api(`/api/tx/${tx.id}/ttd-cs`, { body: { ttd, ttdSesuaiKtp: sesuai } }), beli ? 'Nota ditandatangani CS' : 'Nota ditandatangani — diteruskan ke Head Store')}
      >
        Tanda tangani nota
      </button>
    </div>
  );
}

/** CS compares the customer's signature (tablet) with the one on the ID card, and confirms they match. */
function CocokTtd({ tx, sesuai, setSesuai }: { tx: Transaction; sesuai: boolean; setSesuai: (v: boolean) => void }) {
  const [ktp, setKtp] = useState<string | null>(null);
  const kartu = ID_JENIS_LABEL[tx.customer.idJenis ?? 'ktp'];
  useEffect(() => {
    if (!tx.hasKtp) return;
    let url: string | null = null;
    let hidup = true;
    fetch(`/api/tx/${tx.id}/ktp`, { headers: { authorization: `Bearer ${getToken()}` } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => {
        if (b && hidup) setKtp((url = URL.createObjectURL(b)));
      })
      .catch(() => {});
    return () => {
      hidup = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [tx.id, tx.hasKtp]);
  return (
    <div className="cocok-ttd">
      <div className="f">Cocokkan tanda tangan pelanggan dengan tanda tangan di {kartu}</div>
      <div className="cocok-ttd-foto">
        <figure>
          {tx.signatureUrl ? <img src={tx.signatureUrl} alt="Tanda tangan pelanggan" /> : <span className="muted">Belum ada</span>}
          <figcaption>Tanda tangan di tablet</figcaption>
        </figure>
        <figure>
          {ktp ? <img src={ktp} alt={`Foto ${kartu}`} /> : <span className="muted">{tx.hasKtp ? 'Memuat…' : `Foto ${kartu} tidak ada`}</span>}
          <figcaption>Foto {kartu} (lihat tanda tangannya)</figcaption>
        </figure>
      </div>
      <label className="cocok-ttd-cek">
        <input type="checkbox" checked={sesuai} onChange={(e) => setSesuai(e.target.checked)} />
        <span>Tanda tangan pelanggan sesuai dengan tanda tangan di {kartu} asli</span>
      </label>
      {!sesuai && <p className="muted small">Bila tidak sesuai, jangan lanjutkan: minta pelanggan menandatangani ulang atau batalkan transaksi.</p>}
    </div>
  );
}
