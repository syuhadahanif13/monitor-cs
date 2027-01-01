import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { BERKAS_LABEL, type JenisBerkas } from '@rajaemas/shared';
import { bukaBerkas } from '../../components/BerkasWajib';
import { useParams, useSearchParams } from 'react-router-dom';
import { DOC_SHORT, rupiah, type DocRef } from '@rajaemas/shared';
import { api, getToken, tautanFile } from '../../api';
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
  /** its own page; none for the staff-only attachments */
  href?: string;
  isi: ReactNode;
}

/** Staff-only attachments (GET /api/tx/:id/lampiran): never part of the public data behind the link. */
interface Lampiran {
  ktp: boolean;
  ktp2: boolean;
  idJenis: string | null;
  berkas?: JenisBerkas[];
  tunai: { url: string; jumlah: number | null }[];
}
const LABEL_ID: Record<string, string> = { ktp: 'KTP', sim: 'SIM', paspor: 'Paspor', kitas: 'KITAS' };

/**
 * Only for signed-in staff who may see this transaction (same check as the raw photos): the ID photo, opened through
 * the audited /api/tx/:id/ktp link, and the cash photos. Without a login, or another branch, nothing is asked or shown.
 */
function useLampiran(txId: string) {
  const [l, setL] = useState<Lampiran | null>(null);
  useEffect(() => {
    const tok = getToken();
    if (!tok || !/^[0-9a-f-]{36}$/.test(txId)) return;
    // plain fetch: an expired login must not send a customer-facing page to the login screen
    fetch(`/api/tx/${txId}/lampiran`, { headers: { authorization: `Bearer ${tok}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: Lampiran | null) => setL(d && (d.ktp || d.ktp2 || d.tunai.length || d.berkas?.length) ? d : null), () => setL(null));
  }, [txId]);
  return l;
}

function FotoKtp({ txId, ke2, judul }: { txId: string; ke2?: boolean; judul: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [gagal, setGagal] = useState(false);
  useEffect(() => {
    tautanFile(`/api/tx/${txId}/ktp${ke2 ? '?ke=2' : ''}`).then(setUrl, () => setGagal(true));
  }, [txId, ke2]);
  return (
    <figure className="lampiran-foto">
      {url ? <img src={url} alt={judul} /> : <div className="lampiran-kosong">{gagal ? 'Foto tidak bisa dibuka' : 'Memuat…'}</div>}
      <figcaption>{judul}</figcaption>
    </figure>
  );
}

function LampiranIsi({ txId, no, l }: { txId: string; no: string; l: Lampiran }) {
  const id = LABEL_ID[l.idJenis ?? 'ktp'] ?? 'Identitas';
  return (
    <div className="doc lampiran">
      <h2>Lampiran transaksi {no}</h2>
      <p className="muted noprint">Hanya tampil untuk petugas yang masuk. Pelanggan yang membuka link ini tidak melihat lampiran.</p>
      {(l.ktp || l.ktp2) && (
        <>
          <h3>Foto identitas</h3>
          <div className="lampiran-grid">
            {l.ktp && <FotoKtp txId={txId} judul={`Foto ${id} pelanggan`} />}
            {l.ktp2 && <FotoKtp txId={txId} ke2 judul="Foto identitas pemilik rekening 2" />}
          </div>
        </>
      )}
      {!!l.berkas?.length && (
        <>
          <h3>Surat pendukung</h3>
          <div className="row noprint" style={{ gap: 8, flexWrap: 'wrap' }}>
            {l.berkas.map((j) => (
              <button key={j} type="button" className="btn ghost sm" onClick={() => void bukaBerkas(txId, j)}>
                {BERKAS_LABEL[j]} ↗
              </button>
            ))}
          </div>
        </>
      )}
      {l.tunai.length > 0 && (
        <>
          <h3>Foto uang tunai</h3>
          <div className="lampiran-grid">
            {l.tunai.map((b, i) => (
              <figure key={i} className="lampiran-foto">
                <a href={b.url} target="_blank" rel="noreferrer">
                  <img src={b.url} alt={`Foto uang tunai ${i + 1}`} />
                </a>
                <figcaption>
                  Uang tunai{l.tunai.length > 1 ? ` ${i + 1}` : ''}
                  {b.jumlah != null && <> · {rupiah(b.jumlah)}</>}
                </figcaption>
              </figure>
            ))}
          </div>
        </>
      )}
    </div>
  );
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
  const txId = slug.split('.')[0];
  const lampiran = useLampiran(txId);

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
        ...(lampiran
          ? [{ key: 'lampiran', judul: 'Lampiran · foto identitas & uang tunai', isi: <LampiranIsi txId={txId} no={d.no} l={lampiran} /> }]
          : []),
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
        {bagian.map((b) =>
          b.href ? (
            <a key={b.key} href={b.href} target="_blank" rel="noreferrer">
              {b.judul}
            </a>
          ) : (
            <span key={b.key}>{b.judul}</span>
          ),
        )}
      </nav>
      <div ref={baris} className={`berkas ${berdampingan ? 'berdampingan' : ''}`} style={berdampingan ? { gap: CELAH, padding: CELAH } : undefined}>
        {bagian.map((b) => (
          <section key={b.key} className="berkas-bagian" style={berdampingan ? { flexBasis: LEBAR_DOKUMEN * skala } : undefined}>
            <div className="noprint berkas-judul">
              <span>{b.judul}</span>
              {b.href && (
                <a href={b.href} target="_blank" rel="noreferrer" title="Buka dokumen ini saja">
                  <span className="ms" aria-hidden>
                    open_in_new
                  </span>
                </a>
              )}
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
