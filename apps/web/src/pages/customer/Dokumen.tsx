import { useContext, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { LM_RAJA_EMAS, gram, gramasi, persen, rupiah, tanggalPanjang, type ButirSurat, type DocRef } from '@rajaemas/shared';
import { api } from '../../api';
import { DalamBerkas } from '../../components/berkas';
import { Brand, PrintBar, Qr } from '../../components/ui';
import PdfHalaman from '../../components/PdfHalaman';
import { ButirList } from '../../components/ButirSurat';
import { pollSaatTerlihat } from '../../poll';

/** Frozen copy of a signed document (server: documents.ts). Rendered as stored — never recomputed. */
interface Doc {
  id: string;
  kind: 'kepemilikan' | 'persetujuan' | 'pembelian';
  no: string;
  signatureUrl: string;
  signedAt: string;
  contentHash: string;
  verified: boolean;
  meterai?: DocRef['meterai'];
  /** The transaction was voided after payment (at set) or cancelled. */
  tidakBerlaku?: { at: string | null; alasan: string } | null;
  /** CS signature from the nota, shown as the witness (ownership letter only). */
  saksi?: { url: string; nama: string | null; at: string | null; diPdf?: boolean } | null;
  content: {
    title: string;
    no: string;
    tx_no: string;
    jenis_transaksi?: string;
    gerai: { nama: string; alamat: string };
    petugas: string;
    pihak: { nama: string; nik: string; id_label?: string; id_nomor?: string; kewarganegaraan?: string | null; tgl_lahir: string | null; umur?: number | null; agama?: string | null; alamat?: string | null; hp: string | null };
    kepemilikan?: { status: string; pemilik?: string; hubungan?: string; asal: string };
    surat_pembelian?: string | null;
    surat_kuasa?: string | null;
    items: {
      no: number;
      jenis: string;
      nama: string;
      kondisi: string;
      berat_kotor: number | null;
      non_emas: number;
      berat_bersih: number | null;
      kadar: number | null;
      kadar_dari?: string;
      sub_item?: { no: string; nama: string; berat: number | null }[];
      karat?: number | null;
      kelas_harga?: string | null;
      harga_per_gram?: number | null;
      nilai?: number | null;
    }[];
    harga_murni?: number;
    daftar_harga?: { sumber: string; wilayah: string; wilayah_lm: string; diperbarui: string } | null;
    total?: number;
    /** jual: gold value and the fees taken off it (total = nilai_emas − biaya_meterai − biaya_transfer) */
    nilai_emas?: number;
    biaya_meterai?: number;
    /** jual: the customer's own materai on the paper letter, no fee */
    meterai_sendiri?: boolean;
    /** jual: bank admin fee, transfer to a non-BCA account under Rp20 juta */
    biaya_transfer?: number;
    terbilang?: string;
    rekening?: { bank: string; norek: string; atas_nama: string; jumlah?: number } | null;
    rekening_2?: {
      bank: string;
      norek: string;
      atas_nama: string;
      jumlah: number;
      /** rekening 2 atas nama orang lain (KTP kedua) */
      pemilik?: { nama: string; nik: string; hubungan: string };
      pernyataan?: string;
    } | null;
    kepemilikan_no?: string | null;
    keping?: { no: number; sku: string | null; jenis?: string; nama: string; berat: number; serial: string | null; harga: number }[];
    /** PO (pre-order) order letter: estimated arrival; serial numbers come at pickup */
    po?: { estimasi: string | null };
    metode_bayar?: string;
    pernyataan: string[];
    /** Ownership letter in Legal's wording (Surat Pernyataan Kepemilikan, Asal-Usul, dan Keabsahan Barang). */
    pembuka?: string;
    pengantar?: string;
    butir?: ButirSurat[];
    penutup?: string;
  };
}

const waktu = (iso: string) =>
  new Date(iso).toLocaleString('id-ID', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Jakarta' }) + ' WIB';


export default function Dokumen({ slug: slugProp }: { slug?: string }) {
  const params = useParams();
  const slug = slugProp ?? params.slug ?? '';
  const dalamBerkas = useContext(DalamBerkas);
  const [d, setD] = useState<Doc | null>(null);
  const [err, setErr] = useState('');
  const [pdfGagal, setPdfGagal] = useState(false);
  /** Whether the officer signature could be laid over the stamped PDF (else it is shown below the letter). */
  const [saksiDiPdf, setSaksiDiPdf] = useState<boolean | null>(null);
  useEffect(() => {
    api<Doc>(`/api/public/dokumen/${slug}`, { auth: false }).then(setD, (e) => setErr(e.message));
  }, [slug]);
  // e-meterai still being stamped: look again until the stamped letter is there
  const menunggu = d?.meterai && (d.meterai.status === 'antre' || d.meterai.status === 'proses');
  useEffect(() => {
    if (!menunggu) return;
    return pollSaatTerlihat(() => api<Doc>(`/api/public/dokumen/${slug}`, { auth: false }).then(setD, () => {}), 15_000);
  }, [slug, menunggu]);
  if (err) return <div className="doc">{err}</div>;
  if (!d) return <div className="doc muted">Memuat…</div>;
  const c = d.content;
  const sale = d.kind === 'persetujuan';
  const buy = d.kind === 'pembelian';
  const bermeterai = d.meterai?.status === 'selesai' && !!d.meterai.pdfUrl && !pdfGagal;

  return (
    <>
      <PrintBar />
      {/* A stamped letter is shown as the stamped PDF itself (the e-meterai is a signature over that file). */}
      {bermeterai ? (
        <div className="doc-meterai noprint">
          <span className="ms" aria-hidden>
            verified_user
          </span>
          <div className="grow">
            <b>Surat bermeterai</b>
            {d.meterai!.at && <> · e-meterai dibubuhkan {waktu(d.meterai!.at)}</>}
          </div>
        </div>
      ) : (
        d.meterai &&
        d.meterai.status !== 'gagal' &&
        d.meterai.status !== 'selesai' && (
          <div className="doc-meterai noprint">
            <span className="ms" aria-hidden>
              history
            </span>
            <div className="grow">E-meterai surat ini sedang dibubuhkan. Setelah selesai, halaman ini otomatis menampilkan surat bermeterai.</div>
          </div>
        )
      )}
      {bermeterai && d.tidakBerlaku && (
        <div className="nota-void" style={{ maxWidth: 800, margin: '12px auto 0' }}>
          <b>⛔ Surat ini TIDAK BERLAKU</b>
          {d.tidakBerlaku.at ? ` sejak ${waktu(d.tidakBerlaku.at)}` : ''} — {d.tidakBerlaku.alasan}.
        </div>
      )}
      {bermeterai ? (
        <>
          <PdfHalaman url={d.meterai!.pdfUrl!} gagal={() => setPdfGagal(true)} saksi={d.saksi?.diPdf ? null : d.saksi?.url} ditempel={(ok) => setSaksiDiPdf(ok)} />
          {d.saksi && !d.saksi.diPdf && saksiDiPdf === false && (
            <div className="doc-saksi">
              <div>Disaksikan petugas</div>
              <img src={d.saksi.url} alt="Tanda tangan petugas" />
              <b>{d.saksi.nama ?? c.petugas}</b>
              {d.saksi.at && <small>ditandatangani di nota {waktu(d.saksi.at)}</small>}
            </div>
          )}
        </>
      ) : (
      <div className="doc">
        <div className="head">
          <div style={{ background: 'var(--maroon)', color: '#fff', padding: '10px 14px', borderRadius: 10 }}>
            <Brand />
          </div>
          <div style={{ textAlign: 'right', fontSize: 12 }}>
            <div className="muted" style={{ maxWidth: 320 }}>
              {c.gerai.nama} · {c.gerai.alamat}
            </div>
          </div>
        </div>
        <div style={{ textAlign: 'center', margin: '8px 0 20px' }}>
          <h2 style={{ letterSpacing: '.08em', margin: 0, textTransform: 'uppercase' }}>{c.title}</h2>
          <div>
            No. <b>{c.no}</b> · Transaksi {c.tx_no}
            {c.jenis_transaksi && <> · {c.jenis_transaksi}</>}
          </div>
        </div>

        <p style={{ fontSize: 14 }}>Yang bertanda tangan di bawah ini:</p>
        <dl className="kv" style={{ fontSize: 14 }}>
          <dt>{c.butir ? 'Nama lengkap (sesuai ID)' : 'Nama'}</dt>
          <dd>
            <b>{c.pihak.nama}</b>
          </dd>
          <dt>{c.butir ? `Nomor ID (${c.pihak.id_label ?? 'NIK'})` : (c.pihak.id_label ?? 'NIK')}</dt>
          <dd>{c.pihak.id_nomor ?? c.pihak.nik}</dd>
          {c.pihak.kewarganegaraan && (
            <>
              <dt>Kewarganegaraan</dt>
              <dd>{c.pihak.kewarganegaraan}</dd>
            </>
          )}
          {c.pihak.tgl_lahir && (
            <>
              <dt>Tanggal lahir</dt>
              <dd>{c.pihak.tgl_lahir}</dd>
            </>
          )}
          {c.pihak.umur != null && (
            <>
              <dt>Usia</dt>
              <dd>{c.pihak.umur} tahun</dd>
            </>
          )}
          {c.pihak.agama && (
            <>
              <dt>Agama</dt>
              <dd>{c.pihak.agama}</dd>
            </>
          )}
          {c.pihak.alamat && (
            <>
              <dt>{c.butir ? 'Alamat lengkap (sesuai ID)' : 'Alamat'}</dt>
              <dd>{c.pihak.alamat}</dd>
            </>
          )}
          {c.pihak.hp && (
            <>
              <dt>No. HP</dt>
              <dd>{c.pihak.hp}</dd>
            </>
          )}
          {c.kepemilikan && (
            <>
              <dt>Status emas</dt>
              <dd>
                {c.kepemilikan.status}
                {c.kepemilikan.pemilik && ` — pemilik ${c.kepemilikan.pemilik} (${c.kepemilikan.hubungan})`}
              </dd>
              <dt>Asal perolehan</dt>
              <dd>{c.kepemilikan.asal}</dd>
              {c.surat_pembelian && (
                <>
                  <dt>Surat pembelian</dt>
                  <dd>{c.surat_pembelian}</dd>
                </>
              )}
              {c.surat_kuasa && (
                <>
                  <dt>Surat kuasa pemilik</dt>
                  <dd>{c.surat_kuasa}</dd>
                </>
              )}
            </>
          )}
        </dl>

        {buy && c.keping && (
          <>
            <p style={{ fontSize: 14 }}>
              {c.po ? `memesan (pre-order) dari Raja Emas logam mulia berikut, perkiraan tiba ${tanggalPanjang(c.po.estimasi)}:` : 'membeli dari Raja Emas logam mulia berikut:'}
            </p>
            <table>
              <thead>
                <tr>
                  <th>No</th>
                  <th>Uraian barang</th>
                  <th>Nomor seri</th>
                  <th style={{ textAlign: 'right' }}>Harga</th>
                </tr>
              </thead>
              <tbody>
                {c.keping.map((k) => (
                  <tr key={k.no}>
                    <td>{k.no}</td>
                    <td>
                      {k.nama}
                      <div className="muted" style={{ fontSize: 12 }}>
                        {[k.sku, gramasi(k.berat)].filter(Boolean).join(' · ')}
                      </div>
                    </td>
                    <td>
                      {k.serial ? <b>{k.serial}</b> : c.po ? 'dicatat saat diambil' : 'tanpa nomor seri'}
                    </td>
                    <td style={{ textAlign: 'right' }}>{rupiah(k.harga)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="row" style={{ justifyContent: 'space-between', borderTop: '2px solid var(--ink)', marginTop: 16, paddingTop: 10 }}>
              <b>Harga total</b>
              <b style={{ fontSize: 20 }}>{rupiah(c.total)}</b>
            </div>
            <div className="muted" style={{ textAlign: 'right', fontStyle: 'italic', fontSize: 13 }}>
              {c.terbilang}
            </div>
            <p style={{ fontSize: 14 }}>{c.keping.some((k) => !k.sku) ? 'Harga per keping sebagaimana tercantum di atas.' : c.keping.some((k) => k.jenis && k.jenis !== LM_RAJA_EMAS) ? 'Harga menurut daftar harga jual Raja Emas.' : 'Harga menurut daftar harga jual LM Raja Emas.'} Cara pembayaran: {c.metode_bayar}.</p>
          </>
        )}
        {!buy && <>
        <p style={{ fontSize: 14 }}>{sale ? 'menjual dan menyerahkan kepada Raja Emas barang berikut:' : (c.pembuka ?? 'atas barang berikut:')}</p>
        <table>
          <thead>
            <tr>
              <th>No</th>
              <th>Uraian barang</th>
              <th style={{ textAlign: 'right' }}>Berat bersih</th>
              <th style={{ textAlign: 'right' }}>Kadar</th>
              {sale && <th style={{ textAlign: 'right' }}>Nilai</th>}
            </tr>
          </thead>
          <tbody>
            {c.items.map((it) => (
              <tr key={it.no}>
                <td>{it.no}</td>
                <td>
                  {it.jenis}, {it.nama}
                  <div className="muted" style={{ fontSize: 12 }}>
                    {it.kondisi} · berat kotor {gram(it.berat_kotor)}
                    {it.non_emas ? ` · non-emas ${gram(it.non_emas)}` : ''}
                    {it.kadar_dari ? ` · kadar: ${it.kadar_dari}` : ''}
                    {it.kelas_harga ? ` · ${it.kelas_harga}` : it.karat != null ? ` · ${it.karat}K` : ''}
                    {sale && it.harga_per_gram != null ? ` · ${rupiah(it.harga_per_gram)}/g` : ''}
                  </div>
                  {(it.sub_item ?? []).length > 0 && (
                    <div className="muted" style={{ fontSize: 12 }}>
                      {(it.sub_item ?? []).map((pt) => (
                        <div key={pt.no}>
                          ↳ {pt.no} {pt.nama}
                          {pt.berat != null ? ` · ${gram(pt.berat)}` : ''} <i>(termasuk berat item)</i>
                        </div>
                      ))}
                    </div>
                  )}
                </td>
                <td style={{ textAlign: 'right' }}>{gram(it.berat_bersih)}</td>
                <td style={{ textAlign: 'right' }}>{persen(it.kadar)}</td>
                {sale && <td style={{ textAlign: 'right' }}>{rupiah(it.nilai)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
        </>}
        {sale && (
          <>
            {c.biaya_meterai || c.biaya_transfer || c.meterai_sendiri ? (
              <>
                <div className="row" style={{ justifyContent: 'space-between', marginTop: 12, fontSize: 14 }}>
                  <span>Nilai emas</span>
                  <span>{rupiah(c.nilai_emas ?? c.total)}</span>
                </div>
                {c.biaya_meterai ? (
                  <div className="row" style={{ justifyContent: 'space-between', fontSize: 14 }}>
                    <span>Biaya materai</span>
                    <span>− {rupiah(c.biaya_meterai)}</span>
                  </div>
                ) : null}
                {c.meterai_sendiri ? (
                  <div className="row" style={{ justifyContent: 'space-between', fontSize: 14 }}>
                    <span>Biaya materai</span>
                    <span>Rp 0 (materai milik pribadi)</span>
                  </div>
                ) : null}
                {c.biaya_transfer ? (
                  <div className="row" style={{ justifyContent: 'space-between', fontSize: 14 }}>
                    <span>Biaya admin transfer bank</span>
                    <span>− {rupiah(c.biaya_transfer)}</span>
                  </div>
                ) : null}
              </>
            ) : null}
            <div className="row" style={{ justifyContent: 'space-between', borderTop: '2px solid var(--ink)', marginTop: 16, paddingTop: 10 }}>
              <b>Harga total</b>
              <b style={{ fontSize: 20 }}>{rupiah(c.total)}</b>
            </div>
            <div className="muted" style={{ textAlign: 'right', fontStyle: 'italic', fontSize: 13 }}>
              {c.terbilang}
            </div>
            <p style={{ fontSize: 14 }}>
              {c.daftar_harga
                ? `Harga per gram menurut daftar harga resmi Raja Emas wilayah ${c.daftar_harga.wilayah} (diperbarui ${new Date(c.daftar_harga.diperbarui).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB), sesuai kelas karat hasil uji XRF.`
                : `Harga emas murni ${rupiah(c.harga_murni)}/g.`}{' '}
              {c.rekening && c.rekening_2
                ? `Dibayar melalui transfer ke dua rekening: ${rupiah(c.rekening.jumlah ?? 0)} ke ${c.rekening.bank} ${c.rekening.norek} a.n. ${c.rekening.atas_nama}, dan ${rupiah(c.rekening_2.jumlah)} ke ${c.rekening_2.bank} ${c.rekening_2.norek} a.n. ${c.rekening_2.atas_nama}${c.rekening_2.pemilik ? ` (${c.rekening_2.pemilik.hubungan.toLowerCase()} penjual, NIK ${c.rekening_2.pemilik.nik})` : ''}.`
                : c.rekening
                  ? `Dibayar melalui transfer ke ${c.rekening.bank} ${c.rekening.norek} a.n. ${c.rekening.atas_nama}.`
                  : 'Dibayar tunai di gerai.'}
            </p>
          </>
        )}

        {c.butir ? (
          <>
            <p style={{ fontSize: 14, marginBottom: 4 }}>{c.pengantar}</p>
            <ButirList butir={c.butir} style={{ fontSize: 14, lineHeight: 1.6, paddingLeft: 20 }} />
            {c.penutup && <p style={{ fontSize: 14 }}>{c.penutup}</p>}
          </>
        ) : (
          <>
            <p style={{ fontSize: 14, marginBottom: 4 }}>dengan ini menyatakan:</p>
            <ol style={{ fontSize: 14, lineHeight: 1.6, paddingLeft: 20 }}>
              {c.pernyataan.map((t) => (
                <li key={t}>{t}</li>
              ))}
              {c.rekening_2?.pernyataan && <li>{c.rekening_2.pernyataan}</li>}
            </ol>
          </>
        )}

        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-end', marginTop: 28 }}>
          <div style={{ fontSize: 12 }}>
            <Qr value={`${location.origin}/dokumen/${slug}`} size={90} />
          </div>
          <div style={{ textAlign: 'center' }}>
            <div>
              {c.gerai.nama}, {waktu(d.signedAt)}
            </div>
            <div>{c.butir ? 'Yang membuat pernyataan,' : 'Yang menyatakan,'}</div>
            <img src={d.signatureUrl} style={{ height: 80 }} alt="Tanda tangan elektronik" />
            <div style={{ borderTop: '1px solid var(--ink)', paddingTop: 4, minWidth: 220 }}>
              <b>{c.pihak.nama}</b>
            </div>
          </div>
          <div style={{ textAlign: 'center' }}>
            <div>Disaksikan petugas,</div>
            {d.saksi ? <img src={d.saksi.url} style={{ height: 80 }} alt="Tanda tangan petugas" /> : <div style={{ height: 80 }} />}
            <div style={{ borderTop: '1px solid var(--ink)', paddingTop: 4, minWidth: 200 }}>
              <b>{d.saksi?.nama ?? c.petugas}</b>
            </div>
            {d.saksi?.at && <div className="muted" style={{ fontSize: 11 }}>ditandatangani di nota {waktu(d.saksi.at)}</div>}
          </div>
        </div>

        <div
          style={{
            marginTop: 28,
            padding: '10px 14px',
            borderRadius: 10,
            fontSize: 12,
            background: d.verified ? '#e5f4e4' : '#fbebeb',
            color: d.verified ? '#1d5b2a' : '#8a1f1f',
          }}
        >
          <b>{d.verified ? '✓ Dokumen asli' : '✗ Dokumen tidak cocok dengan catatan'}</b> — ditandatangani secara elektronik di tablet gerai pada{' '}
          {waktu(d.signedAt)}.{' '}
          {d.verified
            ? `Isi dan tanda tangan pelanggan sama persis dengan saat ditandatangani.${d.saksi ? ' Tanda tangan petugas diambil dari nota yang ditandatangani CS.' : ''}`
            : 'Isi atau tanda tangan berbeda dari saat ditandatangani. Hubungi Raja Emas.'}
          <div style={{ fontFamily: 'monospace', marginTop: 4, overflowWrap: 'anywhere' }}>Kode verifikasi: {d.contentHash}</div>
        </div>
        {d.tidakBerlaku && (
          <div className="nota-void" style={{ marginTop: 10 }}>
            <b>⛔ Surat ini TIDAK BERLAKU</b>
            {d.tidakBerlaku.at ? ` sejak ${waktu(d.tidakBerlaku.at)}` : ''} — {d.tidakBerlaku.alasan}. Keaslian tanda tangan di atas tetap tercatat.
          </div>
        )}
      </div>
      )}
      {!dalamBerkas && (
        <div className="noprint" style={{ textAlign: 'center', marginBottom: 30 }}>
          <button className="btn" onClick={() => print()}>
            Simpan / cetak PDF
          </button>
        </div>
      )}
    </>
  );
}
