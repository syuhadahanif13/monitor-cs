import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { beratBersih, laporanPdfUrl, finalPhase, gram, kadarAcuan, karat, labelAcuan, persen, tahapXrf, type Item } from '@rajaemas/shared';
import { api, fmtDate } from '../../api';
import { Brand, PrintBar, Qr } from '../../components/ui';

interface Data {
  no: string;
  nama: string;
  branch: { nama: string; alamat: string };
  staff: string;
  completedAt: string;
  items: Item[];
}

/** Public result of a Cek Emas (link in the WhatsApp message): weight and kadar of every item, no price. */
export default function HasilCek({ slug: slugProp }: { slug?: string }) {
  const params = useParams();
  const slug = slugProp ?? params.slug ?? '';
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    api<Data>(`/api/public/hasil/${slug}`, { auth: false }).then(setD, (e) => setErr(e.message));
  }, [slug]);
  if (err) return <div className="doc">{err}</div>;
  if (!d) return <div className="doc muted">Memuat…</div>;
  return (
    <>
      <PrintBar />
      <div className="doc">
        <div className="head">
          <div style={{ background: 'var(--maroon)', color: '#fff', padding: '10px 14px', borderRadius: 10 }}>
            <Brand />
          </div>
          <div style={{ textAlign: 'right', fontSize: 12 }}>
            <div>{d.branch.nama}</div>
            <div className="muted" style={{ maxWidth: 320 }}>
              {d.branch.alamat}
            </div>
          </div>
        </div>
        <h2 style={{ letterSpacing: '.08em', margin: 0 }}>HASIL CEK EMAS</h2>
        <dl className="kv" style={{ margin: '14px 0 20px' }}>
          <dt>No. pemeriksaan</dt>
          <dd>{d.no}</dd>
          <dt>Tanggal</dt>
          <dd>{fmtDate(d.completedAt)}</dd>
          <dt>Pelanggan</dt>
          <dd>{d.nama}</dd>
          <dt>Pemeriksa</dt>
          <dd>{d.staff}</dd>
        </dl>
        {d.items.map((it) => {
          const p = finalPhase(it);
          const k = kadarAcuan(p);
          return (
            <div className="card" key={it.id} style={{ marginBottom: 16, breakInside: 'avoid' }}>
              <div className="body row" style={{ alignItems: 'center', gap: 20 }}>
                {p.foto && <img src={p.foto} style={{ width: 110, height: 110, objectFit: 'cover', borderRadius: 12 }} alt={`Foto ${it.nama}`} />}
                <div className="grow">
                  <div className="eyebrow">
                    Item {it.no} · {it.jenis}
                  </div>
                  <h3 style={{ margin: '2px 0 8px' }}>{it.nama}</h3>
                  <dl className="kv">
                    <dt>Kadar emas</dt>
                    <dd>
                      <b>{persen(k)}</b>
                      {k != null && ` (${karat(k)} karat)`}
                    </dd>
                    <dt>Berat bersih</dt>
                    <dd>
                      <b>{gram(beratBersih(p))}</b>
                      {p.nonEmas > 0 && ` (berat ${gram(p.berat)}, non-emas ${gram(p.nonEmas)})`}
                    </dd>
                    <dt>Pengukuran kadar</dt>
                    <dd>{labelAcuan(p)}</dd>
                  </dl>
                  {tahapXrf(p).map((th) => (
                    <div key={th.judul} className="xrf-titik">
                      <div className="xrf-titik-judul">{th.judul} · tiap tembakan</div>
                      <ol>
                        {th.titik.map((x) => (
                          <li key={x.id}>{persen(x.au)}</li>
                        ))}
                      </ol>
                      <div className="xrf-titik-rata">
                        Rata-rata {th.titik.length} tembakan <b>{persen(th.rata)}</b>
                      </div>
                    </div>
                  ))}
                  {p.xrf.length > 0 && it.reportUrl && (
                    <a className="noprint" href={laporanPdfUrl(it.reportUrl)} target="_blank" rel="noreferrer">
                      Lihat laporan uji XRF
                    </a>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        <div className="row" style={{ marginTop: 24, alignItems: 'center', borderTop: '1px solid var(--line)', paddingTop: 16 }}>
          <Qr value={`${location.origin}/hasil/${slug}`} size={90} />
          <p className="muted grow" style={{ fontSize: 12 }}>
            Pindai QR untuk memeriksa keaslian hasil ini. Dokumen ini berisi hasil pemeriksaan berat dan kadar, bukan nota atau penawaran harga.
          </p>
        </div>
      </div>
    </>
  );
}
