import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { subNo, finalPhase, gram, kadar, karat, karatRange, persen, beratBersih, type Item } from '@rajaemas/shared';
import { api, fmtDate, fmtTime } from '../../api';
import { Brand, PrintBar, Qr } from '../../components/ui';
import { XRF_INSTRUMENT } from '../../config';
import { ELEMENT_NAMES } from '../../components/customer';

interface Data {
  item: Item;
  tx: { no: string; branch: { nama: string; alamat: string }; staff: { nama: string }; status: string; createdAt: string };
}

const KARATS = [6, 8, 10, 12, 14, 16, 18, 20, 22, 24];

export default function Laporan() {
  const { slug = '' } = useParams();
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    api<Data>(`/api/public/laporan/${slug}`, { auth: false }).then(setD, (e) => setErr(e.message));
  }, [slug]);
  if (err) return <div className="doc">{err}</div>;
  if (!d) return <div className="doc muted">Memuat…</div>;

  const p = finalPhase(d.item);
  const k = kadar(p);
  const kr = karat(k);
  const elements = [...new Set(p.xrf.flatMap((x) => Object.keys(x.elements)))].sort((a, b) => (a === 'Au' ? -1 : b === 'Au' ? 1 : 0));
  const avgOf = (el: string) => {
    const v = p.xrf.map((x) => x.elements[el]).filter((n) => n != null);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  const pdfs = [...new Set(p.xrf.map((x) => x.pdfUrl).filter(Boolean))] as string[];
  const fotos = p.xrf.filter((x) => x.fotoUrl);
  const code = `XRF-${d.item.reportCode}`;

  return (
    <>
      <PrintBar />
      <div className="doc">
        <div className="head">
          <div style={{ background: 'var(--maroon)', color: '#fff', padding: '10px 14px', borderRadius: 10 }}>
            <Brand />
          </div>
          <div style={{ textAlign: 'right', fontSize: 12 }}>
            <div>{d.tx.branch.nama}</div>
            <div className="muted" style={{ maxWidth: 320 }}>
              {d.tx.branch.alamat}
            </div>
          </div>
        </div>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div>
            <h2 style={{ letterSpacing: '.08em', margin: 0 }}>LAPORAN UJI KADAR EMAS</h2>
            <div className="muted">Metode X-Ray Fluorescence (XRF)</div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div>
              No. <b>{code}</b>
            </div>
            <div className="muted">{fmtDate(p.xrf[0]?.measuredAt ?? d.tx.createdAt)}</div>
          </div>
        </div>

        <div className="card" style={{ margin: '20px 0' }}>
          <div className="body row" style={{ alignItems: 'center', gap: 24 }}>
            {p.foto && <img src={p.foto} style={{ width: 140, height: 140, objectFit: 'cover', borderRadius: 12 }} alt="Foto sampel" />}
            <div className="karat" style={{ fontSize: 34, padding: '24px 20px', borderRadius: '50%' }}>
              {kr != null ? `${kr}K` : '–'}
            </div>
            <div className="grow">
              <div className="eyebrow">Hasil uji</div>
              <h1>Kadar emas {persen(k)}</h1>
              {kr != null && (
                <div className="muted">
                  Golongan {kr} karat (kadar {persen(karatRange(kr)[0])} – {persen(karatRange(kr)[1])}). Rata-rata dari {p.xrf.length} titik uji.
                </div>
              )}
            </div>
          </div>
          <div className="body" style={{ paddingTop: 0 }}>
            <div className="scale-bar">
              {KARATS.map((x) => (
                <div key={x} className={kr != null && kr >= x && kr < x + 2 ? 'on' : ''}>
                  {x}K
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="eyebrow">Data uji</div>
        <dl className="kv" style={{ margin: '10px 0 20px' }}>
          <dt>No. laporan</dt>
          <dd>{code}</dd>
          <dt>No. transaksi</dt>
          <dd>{d.tx.no}</dd>
          <dt>Item</dt>
          <dd>
            {d.item.jenis} · {d.item.nama}
          </dd>
          {(d.item.parts ?? []).length > 0 && (
            <>
              <dt>Sub item</dt>
              <dd>
                {(d.item.parts ?? []).map((pt, i) => (
                  <div key={pt.id}>
                    {subNo(d.item.no, i)} {pt.nama}
                    {pt.berat != null ? ` · ${gram(pt.berat)}` : ''} <span className="muted">(termasuk berat item)</span>
                  </div>
                ))}
              </dd>
            </>
          )}
          <dt>Berat · bersih</dt>
          <dd>
            {gram(p.berat)} · {gram(beratBersih(p))}
          </dd>
          <dt>Cabang</dt>
          <dd>{d.tx.branch.nama}</dd>
          <dt>Penguji</dt>
          <dd>{d.tx.staff.nama}</dd>
          <dt>Jumlah titik uji</dt>
          <dd>{p.xrf.length} titik (kadar = rata-rata)</dd>
        </dl>

        <div className="eyebrow">Hasil per titik uji</div>
        <table style={{ margin: '10px 0 20px' }}>
          <thead>
            <tr>
              <th>Unsur</th>
              {p.xrf.map((x) => (
                <th key={x.id} style={{ textAlign: 'right' }}>
                  Titik {x.pointNo}
                  <div style={{ fontWeight: 400 }}>{fmtTime(x.measuredAt)}</div>
                </th>
              ))}
              <th style={{ textAlign: 'right' }}>Rata-rata</th>
            </tr>
          </thead>
          <tbody>
            {elements.map((el) => (
              <tr key={el}>
                <td>
                  <b>{el}</b> <span className="muted">{ELEMENT_NAMES[el] ?? ''}</span>
                </td>
                {p.xrf.map((x) => (
                  <td key={x.id} style={{ textAlign: 'right' }}>
                    {persen(x.elements[el] ?? null)}
                  </td>
                ))}
                <td style={{ textAlign: 'right' }}>
                  <b>{persen(avgOf(el))}</b>
                </td>
              </tr>
            ))}
            <tr>
              <td className="muted">Metode</td>
              {p.xrf.map((x) => (
                <td key={x.id} className="muted" style={{ textAlign: 'right' }}>
                  {x.method ?? '–'}
                </td>
              ))}
              <td />
            </tr>
          </tbody>
        </table>

        {fotos.length > 0 && (
          <>
            <div className="eyebrow">Gambar hasil uji</div>
            <div className="xrf-fotos">
              {fotos.map((x) => (
                <figure key={x.id}>
                  <img src={x.fotoUrl!} alt={`Foto kamera alat XRF titik ${x.pointNo}`} />
                  <figcaption>
                    Titik {x.pointNo} · {fmtTime(x.measuredAt)} · Au {persen(x.au)}
                  </figcaption>
                </figure>
              ))}
            </div>
          </>
        )}

        <div className="row">
          {p.beratFoto && (
            <figure style={{ margin: 0 }}>
              <img src={p.beratFoto} style={{ width: 220, borderRadius: 10 }} alt="Foto timbangan" />
              <figcaption className="muted" style={{ fontSize: 12 }}>
                Layar timbangan saat berat ditetapkan
              </figcaption>
            </figure>
          )}
          <div className="grow">
            <div className="eyebrow">Alat uji</div>
            <dl className="kv" style={{ marginTop: 10 }}>
              <dt>Alat</dt>
              <dd>{XRF_INSTRUMENT.alat}</dd>
              <dt>Software</dt>
              <dd>{XRF_INSTRUMENT.software}</dd>
            </dl>
            {pdfs.map((u, i) => (
              <div key={u} className="noprint">
                <a href={u} target="_blank">
                  Unduh laporan asli mesin XRF (PDF{pdfs.length > 1 ? ` ${i + 1}` : ''})
                </a>
              </div>
            ))}
          </div>
        </div>

        <div className="row" style={{ marginTop: 24, alignItems: 'center', borderTop: '1px solid var(--line)', paddingTop: 16 }}>
          <Qr value={location.href} size={90} />
          <p className="muted" style={{ fontSize: 12 }}>
            <b>Terverifikasi · Raja Emas · laporan asli.</b> Pindai QR untuk memeriksa keaslian laporan. Dokumen diterbitkan otomatis oleh sistem
            dan sah tanpa tanda tangan basah. {XRF_INSTRUMENT.catatan}
          </p>
        </div>
      </div>
      <div className="noprint" style={{ textAlign: 'center', marginBottom: 30 }}>
        <button className="btn" onClick={() => print()}>
          Simpan / cetak PDF
        </button>
      </div>
    </>
  );
}
