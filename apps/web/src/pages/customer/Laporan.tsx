// Laporan uji kadar emas (XRF) for the customer, in the monitor-cs look (purple header band, white cards, karat pill):
// one A4 page, saved as PDF from the browser; the same report as a PDF file goes out over WhatsApp (server laporanpdf.ts).
// It shows the final result CS settled on, the reading of every shot with their average, and one test point (camera
// picture with the shot marked, metal composition).
import { useContext, useEffect, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { komposisi, subNo, gram, karatRange, persen, beratBersih, type Item, type Phase, type TahapXrf, type XrfPoint } from '@rajaemas/shared';
import { api, fmtDate, fmtTime } from '../../api';
import { Qr } from '../../components/ui';
import { DalamBerkas } from '../../components/berkas';
import { LOGO_URL, XRF_INSTRUMENT } from '../../config';
import { ELEMENT_COLORS, ELEMENT_NAMES, TitikTembak } from '../../components/customer';

interface Data {
  /** Item without its XRF readings: the result, every shot's reading (tahap) and the one point shown in full. */
  item: Item;
  fase: Phase;
  hasil: { kadar: number | null; karat: number | null; catatan: string | null };
  /** null until CS settled the kadar */
  titik: XrfPoint | null;
  /** every XRF shot per stage and their average (empty until CS settled the kadar) */
  tahap?: TahapXrf[];
  tx: { no: string; branch: { nama: string; alamat: string }; staff: { nama: string }; status: string; createdAt: string };
  alat?: { serial: string | null };
  /** every item checked in this transaction with all its elements */
  semua?: { id: string; no: number; jenis: string; nama: string | null; kadar: number | null; karat: number | null; unsur: [string, number][]; slug: string }[];
}

/** Karat classes on the scale, one segment each. */
const SKALA = Array.from({ length: 19 }, (_, i) => i + 6);

function Info({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="lx-info">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export default function Laporan({ slug: slugProp }: { slug?: string }) {
  const params = useParams();
  const slug = slugProp ?? params.slug ?? '';
  const dalamBerkas = useContext(DalamBerkas);
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    api<Data>(`/api/public/laporan/${slug}`, { auth: false }).then(setD, (e) => setErr(e.message));
  }, [slug]);
  useEffect(() => {
    if (d && !dalamBerkas && new URLSearchParams(location.search).get('print') === '1') setTimeout(() => print(), 700);
  }, [d]);
  if (err) return <div className="doc">{err}</div>;
  if (!d) return <div className="doc muted">Memuat…</div>;

  const p = d.item[d.fase];
  const { kadar: k, karat: kr, catatan } = d.hasil;
  const t = d.titik;
  const unsur = t ? komposisi(t.elements) : [];
  const code = `XRF-${d.item.reportCode}`;
  const diuji = t?.measuredAt ?? d.tx.createdAt;
  const url = `${location.origin}/laporan/${slug}`;
  const parts = d.item.parts ?? [];
  const pdf = `/api/public/laporan/${slug}/pdf`;

  return (
    <div className="lx-latar">
      {!dalamBerkas && (
      <div className="noprint lx-aksi">
        <a className="btn" href={pdf} target="_blank" rel="noreferrer">
          Unduh PDF
        </a>
        <button className="btn ghost" onClick={() => print()}>
          Cetak
        </button>
      </div>
      )}
      <article className="lx-kertas">
        <header className="lx-pita">
          <img src={LOGO_URL} alt="Raja Emas Indonesia" />
          <div>
            <h1>Laporan Uji Kadar Emas</h1>
            <span>
              X-Ray Fluorescence · No. <b>{code}</b>
            </span>
          </div>
        </header>

        <div className="lx-atas">
          <div className="lx-gerai">
            <b>{d.tx.branch.nama}</b>
            {d.tx.branch.alamat && <span>{d.tx.branch.alamat}</span>}
          </div>
          <div className="lx-cek">
            <Qr value={url} size={64} />
            <span>
              <b>Cek keaslian</b>
              Pindai kode ini untuk membuka laporan langsung dari sistem Raja Emas.
            </span>
          </div>
        </div>

        <section className="lx-kartu lx-hasil">
          {p.foto ? <img className="lx-foto" src={p.foto} alt="Foto barang" /> : <div className="lx-foto lx-kosong">Tanpa foto</div>}
          <div className="lx-hasil-isi">
            <small>Kadar emas hasil uji</small>
            <div className="lx-angka">
              <b>{persen(k)}</b>
              {kr != null && <span className="lx-karat">{kr}K</span>}
            </div>
            {kr != null && (
              <p>
                Karat {kr} · SNI 8880:2025 ({persen(karatRange(kr)[0])} – {persen(karatRange(kr)[1])})
              </p>
            )}
            {catatan && <p className="lx-catatan">Catatan penguji: {catatan}</p>}
            <div className="lx-skala" aria-label={kr != null ? `Posisi pada skala karat: ${kr}K` : 'Skala karat'}>
              {SKALA.map((x) => (
                <div key={x} className={kr != null && x === Math.min(24, kr) ? 'ini' : kr != null && x < kr ? 'lewat' : ''}>
                  <i />
                  <span>{x % 2 === 0 || kr === x ? `${x}K` : ''}</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="lx-kartu">
          <h2>Data uji</h2>
          <Info
            rows={[
              ['Tanggal uji', `${fmtDate(diuji)}${t ? `, ${fmtTime(t.measuredAt)} WIB` : ''}`],
              ['No. transaksi', d.tx.no],
              ['Barang', `${d.item.jenis} · ${d.item.nama}`],
              ['Kode item', d.item.reportCode],
              ['Berat kotor · bersih', `${gram(p.berat)} · ${gram(beratBersih(p))}`],
              ['Penguji', d.tx.staff.nama],
              ...(parts.length
                ? [['Sub item (termasuk berat barang)', parts.map((pt, i) => `${subNo(d.item.no, i)} ${pt.nama}${pt.berat != null ? ` (${gram(pt.berat)})` : ''}`).join(', ')] as [string, string]]
                : []),
            ]}
          />
        </section>

        {!!d.tahap?.length && (
          <section className="lx-kartu">
            <h2>Hasil tiap tembakan XRF</h2>
            {d.tahap.map((th) => (
              <div key={th.judul} className="xrf-titik lx-tembakan">
                {d.tahap!.length > 1 && <div className="xrf-titik-judul">{th.judul}</div>}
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
          </section>
        )}

        {t && (
          <section className="lx-kartu">
            <h2>
              Titik uji <small>{fmtTime(t.measuredAt)} WIB</small>
            </h2>
            <div className="lx-titik">
              {t.fotoUrl ? (
                <figure>
                  <TitikTembak src={t.fotoUrl} label="Titik tembak XRF" />
                  <figcaption>Gambar kamera alat XRF saat menembak. Lingkaran merah menandai area yang diukur.</figcaption>
                </figure>
              ) : (
                <div className="lx-kosong lx-titik-kosong">Gambar titik tembak tidak tersedia untuk uji ini.</div>
              )}
              <div>
                <div className="lx-komposisi" aria-hidden>
                  {unsur.map(([el, v]) => (
                    <span key={el} style={{ width: `${v}%`, background: ELEMENT_COLORS[el] ?? '#A3A3A3' }} />
                  ))}
                </div>
                <table className="lx-tabel">
                  <thead>
                    <tr>
                      <th>Komposisi logam</th>
                      <th>%</th>
                    </tr>
                  </thead>
                  <tbody>
                    {unsur.map(([el, v]) => (
                      <tr key={el} className={el === 'Au' ? 'au' : ''}>
                        <td>
                          <i style={{ background: ELEMENT_COLORS[el] ?? '#A3A3A3' }} />
                          {ELEMENT_NAMES[el] ?? el} <small>{el}</small>
                        </td>
                        <td>{persen(v)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {t.method && <p className="lx-metode">Mode alat: {t.method}</p>}
              </div>
            </div>
          </section>
        )}

        {!!d.semua?.length && (
          <section className="lx-kartu">
            <h2>
              Semua barang yang diperiksa <small>{d.semua.length} barang · seluruh kandungan logam</small>
            </h2>
            <table className="lx-tabel lx-semua">
              <thead>
                <tr>
                  <th>Barang</th>
                  <th>Kadar</th>
                  <th>Karat</th>
                  <th>Kandungan</th>
                </tr>
              </thead>
              <tbody>
                {d.semua.map((b) => (
                  <tr key={b.id} className={b.id === d.item.id ? 'au' : ''}>
                    <td>
                      {b.id === d.item.id ? (
                        <b>
                          {b.no}. {b.nama || b.jenis}
                        </b>
                      ) : (
                        <a href={`/laporan/${b.slug}`}>
                          {b.no}. {b.nama || b.jenis}
                        </a>
                      )}
                      <small> {b.jenis}</small>
                    </td>
                    <td>{b.kadar != null ? persen(b.kadar) : '–'}</td>
                    <td>{b.karat != null ? `${b.karat}K` : '–'}</td>
                    <td>
                      {b.unsur.length
                        ? b.unsur.map(([el, v], i) => (
                            <span key={el}>
                              {i > 0 && ' · '}
                              {ELEMENT_NAMES[el] ?? el} <small>{el}</small> {persen(v)}
                            </span>
                          ))
                        : 'belum ada hasil'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        <footer className="lx-kaki">
          <span>
            <b>Alat uji</b> {XRF_INSTRUMENT.alat} · software {XRF_INSTRUMENT.software}
            {d.alat?.serial ? ` · No. seri ${d.alat.serial}` : ''}
          </span>
          <span>
            Laporan ini diterbitkan oleh sistem Raja Emas Indonesia dan berlaku tanpa tanda tangan basah. {XRF_INSTRUMENT.catatan}
          </span>
        </footer>
      </article>
    </div>
  );
}
