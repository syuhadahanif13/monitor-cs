// Head Store: damaged logam mulia waiting for a price confirmation. The customer is at the counter, so it stands above
// the validation queue and is looked up more often than the queue itself.
import { useEffect, useState } from 'react';
import { gram, persen, rupiah } from '@rajaemas/shared';
import { api, fmtTime } from '../api';
import { pollSaatTerlihat } from '../poll';

interface Baris {
  txId: string;
  no: string;
  demo: boolean;
  pelanggan: string;
  counter: string;
  cs: string;
  itemId: string;
  itemNo: number;
  nama: string;
  merek: string | null;
  berat: number | null;
  xrf: number[];
  air: number | null;
  kelas: string | null;
  perGram: number | null;
  nilai: number | null;
  foto: string | null;
  ulang: boolean;
  diajukanAt: string;
  sidik: string;
}

export default function LmKonfirmasi({ onPesan }: { onPesan: (m: string) => void }) {
  const [rows, setRows] = useState<Baris[]>([]);
  const [tolak, setTolak] = useState<string | null>(null);
  const [alasan, setAlasan] = useState('');
  const [busy, setBusy] = useState(false);
  const muat = () => api<{ rows: Baris[] }>('/api/headstore/lm').then((d) => setRows(d.rows), () => {});
  useEffect(() => {
    void muat();
    return pollSaatTerlihat(muat, 20_000);
  }, []);
  const jawab = async (r: Baris, setuju: boolean) => {
    setBusy(true);
    try {
      await api(`/api/headstore/lm/${r.itemId}`, { body: { setuju, alasan: setuju ? undefined : alasan, sidik: r.sidik } });
      onPesan(setuju ? `Harga LM rusak ${r.no} disetujui` : `Harga LM rusak ${r.no} ditolak`);
      setTolak(null);
      setAlasan('');
    } catch (e: any) {
      onPesan(e.message);
    }
    await muat();
    setBusy(false);
  };
  if (!rows.length) return null;
  return (
    <section className="hsv-kartu lmk" aria-label="Konfirmasi harga LM rusak">
      <h2>Konfirmasi harga LM rusak ({rows.length})</h2>
      {rows.map((r) => {
        const rata = r.xrf.length ? r.xrf.reduce((a, b) => a + b, 0) / r.xrf.length : null;
        return (
          <article key={r.itemId} className="lmk-baris">
            {r.foto && (
              <a href={r.foto} target="_blank" rel="noreferrer">
                <img src={r.foto} alt={`Foto item ${r.itemNo}`} />
              </a>
            )}
            <div className="lmk-isi">
              <b>
                {r.merek} · {r.nama}, {gram(r.berat)}
              </b>
              <small>
                {r.no} item {r.itemNo} · {r.pelanggan} · {r.counter} · {r.cs} · diajukan {fmtTime(r.diajukanAt)}
                {r.ulang ? ' · hasil ukur ulang' : ''}
                {r.demo ? ' · Demo' : ''}
              </small>
              <dl>
                <div>
                  <dt>XRF rata-rata</dt>
                  <dd>{persen(rata)}</dd>
                  <small>{r.xrf.map((x) => persen(x)).join(' · ')}</small>
                </div>
                <div>
                  <dt>Timbangan air</dt>
                  <dd>{r.air == null ? 'Dilewati' : persen(r.air)}</dd>
                </div>
                <div>
                  <dt>{r.kelas}</dt>
                  <dd>{rupiah(r.perGram)}/g</dd>
                  <small>Nilai {rupiah(r.nilai)}</small>
                </div>
              </dl>
              {tolak === r.itemId && (
                <label className="lmk-alasan">
                  Alasan penolakan
                  <input className="in" autoFocus value={alasan} maxLength={300} onChange={(e) => setAlasan(e.target.value)} placeholder="Contoh: uji XRF ulang di sisi lain" />
                </label>
              )}
            </div>
            <div className="lmk-aksi">
              {tolak === r.itemId ? (
                <>
                  <button type="button" className="btn ghost sm" disabled={busy} onClick={() => (setTolak(null), setAlasan(''))}>
                    Kembali
                  </button>
                  <button type="button" className="btn sm" disabled={busy || alasan.trim().length < 5} onClick={() => void jawab(r, false)}>
                    Kirim penolakan
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className="btn ghost sm" disabled={busy} onClick={() => (setTolak(r.itemId), setAlasan(''))}>
                    Tolak
                  </button>
                  <button type="button" className="btn sm" disabled={busy} onClick={() => void jawab(r, true)}>
                    Setujui
                  </button>
                </>
              )}
            </div>
          </article>
        );
      })}
    </section>
  );
}
