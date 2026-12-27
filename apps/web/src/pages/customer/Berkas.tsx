import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { DOC_SHORT, type DocRef } from '@rajaemas/shared';
import { api } from '../../api';
import { DalamBerkas } from '../../components/berkas';
import Nota from './Nota';
import HasilCek from './HasilCek';
import Laporan from './Laporan';
import Dokumen from './Dokumen';

interface Isi {
  no: string;
  jenis: string;
  nota: string | null;
  hasil: string | null;
  laporan: { no: number; nama: string; slug: string }[];
  dokumen: { kind: DocRef['kind']; no: string; slug: string }[];
}

interface Bagian {
  key: string;
  judul: string;
  href: string;
  isi: ReactNode;
}

/** Width a document needs at full size (A4 at 96 dpi ≈ 794 px, the letters 820 px) plus its column padding. */
const LEBAR_DOKUMEN = 860;
const CELAH = 12;

/**
 * Every document of one transaction in one page (/berkas/<nota slug>): nota or Cek Emas result, the XRF report of each
 * item, and the signed letters, each on its own page when printed or saved as PDF. The separate links keep working.
 * ?tampil=berdampingan shows them side by side on one screen, scaled down to fit.
 */
export default function Berkas() {
  const { slug = '' } = useParams();
  const [sp, setSp] = useSearchParams();
  const berdampingan = sp.get('tampil') === 'berdampingan';
  const [d, setD] = useState<Isi | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    api<Isi>(`/api/public/berkas/${slug}`, { auth: false }).then(setD, (e) => setErr(e.message));
  }, [slug]);

  const bagian: Bagian[] = !d
    ? []
    : [
        ...(d.nota ? [{ key: 'nota', judul: 'Nota', href: `/nota/${d.nota}`, isi: <Nota slug={d.nota} /> }] : []),
        ...(d.hasil ? [{ key: 'hasil', judul: 'Hasil cek emas', href: `/hasil/${d.hasil}`, isi: <HasilCek slug={d.hasil} /> }] : []),
        ...d.laporan.map((l) => ({
          key: `xrf-${l.slug}`,
          judul: `Laporan uji XRF item ${l.no}${l.nama ? ` · ${l.nama}` : ''}`,
          href: `/laporan/${l.slug}`,
          isi: <Laporan slug={l.slug} />,
        })),
        ...d.dokumen.map((x) => ({ key: `dok-${x.slug}`, judul: `${DOC_SHORT[x.kind]} · ${x.no}`, href: `/dokumen/${x.slug}`, isi: <Dokumen slug={x.slug} /> })),
      ];

  // Side by side: every document gets an equal column; when the screen is too narrow, the documents are scaled down
  // (not below 35%), and below that the row scrolls sideways.
  const [skala, setSkala] = useState(1);
  const baris = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!berdampingan || !bagian.length) return;
    const hitung = () => {
      const lebar = (baris.current?.clientWidth ?? window.innerWidth) - CELAH * (bagian.length + 1);
      setSkala(Math.max(0.35, Math.min(1, lebar / bagian.length / LEBAR_DOKUMEN)));
    };
    hitung();
    window.addEventListener('resize', hitung);
    return () => window.removeEventListener('resize', hitung);
  }, [berdampingan, bagian.length]);

  if (err) return <div className="doc">{err}</div>;
  if (!d) return <div className="doc muted">Memuat…</div>;

  const tampil = (v: boolean) => {
    const n = new URLSearchParams(sp);
    if (v) n.set('tampil', 'berdampingan');
    else n.delete('tampil');
    setSp(n, { replace: true });
  };

  return (
    <DalamBerkas.Provider value={true}>
      <div className="noprint berkas-bar">
        <div className="grow">
          <b>Dokumen transaksi {d.no}</b>
          <span className="muted"> · {bagian.length} dokumen</span>
        </div>
        <div className="berkas-pilih" role="group" aria-label="Tampilan">
          <button className={`btn sm ${berdampingan ? 'ghost' : 'gold'}`} onClick={() => tampil(false)} aria-pressed={!berdampingan}>
            <span className="ms" aria-hidden>
              view_agenda
            </span>
            Per halaman
          </button>
          <button className={`btn sm ${berdampingan ? 'gold' : 'ghost'}`} onClick={() => tampil(true)} aria-pressed={berdampingan}>
            <span className="ms" aria-hidden>
              view_column
            </span>
            Berdampingan
          </button>
        </div>
        <button className="btn sm gold" onClick={() => window.print()}>
          <span className="ms" aria-hidden>
            print
          </span>
          Cetak / simpan PDF
        </button>
      </div>
      <nav className="noprint berkas-daftar" aria-label="Dokumen terpisah">
        {bagian.map((b) => (
          <a key={b.key} href={b.href} target="_blank" rel="noreferrer">
            {b.judul}
          </a>
        ))}
      </nav>
      <div ref={baris} className={`berkas ${berdampingan ? 'berdampingan' : ''}`} style={berdampingan ? { gap: CELAH, padding: CELAH } : undefined}>
        {bagian.map((b) => (
          <section key={b.key} className="berkas-bagian" style={berdampingan ? { flexBasis: LEBAR_DOKUMEN * skala } : undefined}>
            <div className="noprint berkas-judul">
              <span>{b.judul}</span>
              <a href={b.href} target="_blank" rel="noreferrer" title="Buka dokumen ini saja">
                <span className="ms" aria-hidden>
                  open_in_new
                </span>
              </a>
            </div>
            <div className="berkas-isi" style={berdampingan ? { zoom: skala } : undefined}>
              {b.isi}
            </div>
          </section>
        ))}
      </div>
    </DalamBerkas.Provider>
  );
}
