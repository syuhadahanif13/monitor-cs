// Surat mutasi emas (server: mutasi.ts): printed and sent with the gold; its QR opens this page, which shows the
// letter as issued and whether the receiving branch has received each item.
import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { MUTASI_STATUS_LABEL, gram, persen, teksSni } from '@rajaemas/shared';
import { api } from '../../api';
import { Brand, PrintBar, Qr } from '../../components/ui';

export interface MutasiDoc {
  id: string;
  no: string;
  status: string;
  dari: string;
  dari_alamat: string | null;
  ke: string;
  ke_alamat: string | null;
  catatan: string | null;
  dibuat_nama: string;
  created_at: string;
  diterima_nama: string | null;
  diterima_at: string | null;
  catatan_terima: string | null;
  batal_alasan: string | null;
  url: string;
  items: {
    item_id?: string;
    kode: string;
    no: number;
    jenis: string;
    nama: string;
    tx_no: string;
    berat: number | null;
    kadar: number | null;
    diterima: boolean | null;
    berat_terima: number | null;
    catatan: string | null;
  }[];
}

const waktu = (iso: string) => new Date(iso).toLocaleString('id-ID', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Jakarta' }) + ' WIB';

export default function SuratMutasi() {
  const { slug } = useParams();
  const [m, setM] = useState<MutasiDoc | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    api<MutasiDoc>(`/api/public/mutasi/${slug}`, { auth: false }).then(setM, (e) => setErr(e.message));
  }, [slug]);
  if (err) return <div className="page muted">{err}</div>;
  if (!m) return <div className="page muted">Memuat…</div>;
  return (
    <>
      <PrintBar />
      <SuratMutasiIsi m={m} />
    </>
  );
}

export function SuratMutasiIsi({ m }: { m: MutasiDoc }) {
  const total = m.items.reduce((a, it) => a + (it.berat ?? 0), 0);
  const selesai = m.status !== 'dikirim';
  return (
    <div className="doc surat-mutasi">
      <div className="head">
        <div style={{ background: 'var(--maroon)', color: '#fff', padding: '10px 14px', borderRadius: 10 }}>
          <Brand />
        </div>
        <div style={{ textAlign: 'right', fontSize: 12 }}>
          <div className="muted">{m.dari}</div>
        </div>
      </div>
      <div style={{ textAlign: 'center', margin: '8px 0 16px' }}>
        <h2 style={{ letterSpacing: '.08em', margin: 0 }}>SURAT MUTASI EMAS</h2>
        <div>
          No. <b>{m.no}</b> · {waktu(m.created_at)}
        </div>
        <span className={`pill ${m.status === 'diterima' ? 'ok' : m.status === 'dikirim' ? 'live' : 'bad'}`} style={{ marginTop: 6, display: 'inline-block' }}>
          {MUTASI_STATUS_LABEL[m.status] ?? m.status}
        </span>
      </div>
      <dl className="kv" style={{ fontSize: 14 }}>
        <dt>Dari</dt>
        <dd>
          <b>{m.dari}</b>
          {m.dari_alamat && <div className="muted">{m.dari_alamat}</div>}
        </dd>
        <dt>Kepada</dt>
        <dd>
          <b>{m.ke}</b>
          {m.ke_alamat && <div className="muted">{m.ke_alamat}</div>}
        </dd>
        {m.catatan && (
          <>
            <dt>Catatan</dt>
            <dd>{m.catatan}</dd>
          </>
        )}
      </dl>
      <table className="items" style={{ marginTop: 12, fontSize: 13 }}>
        <thead>
          <tr>
            <th>#</th>
            <th>Kode barang</th>
            <th>Barang</th>
            <th>Transaksi</th>
            <th className="num">Berat bersih</th>
            <th className="num">Kadar</th>
            <th>Kode SNI</th>
            {selesai && <th>Penerimaan</th>}
          </tr>
        </thead>
        <tbody>
          {m.items.map((it, i) => (
            <tr key={it.kode}>
              <td>{i + 1}</td>
              <td>
                <b>{it.kode}</b>
              </td>
              <td>
                {it.jenis} · {it.nama}
              </td>
              <td>{it.tx_no}</td>
              <td className="num">{gram(it.berat)}</td>
              <td className="num">{persen(it.kadar)}</td>
              <td>{it.kadar != null ? teksSni(it.kadar) : '–'}</td>
              {selesai && (
                <td>
                  {it.diterima == null ? (
                    '–'
                  ) : it.diterima ? (
                    <>✓ diterima{it.berat_terima != null ? ` · ${gram(it.berat_terima)}` : ''}</>
                  ) : (
                    <span style={{ color: 'var(--bad, #b42318)' }}>✗ {it.catatan ?? 'tidak diterima'}</span>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={4}>
              <b>{m.items.length} barang</b>
            </td>
            <td className="num">
              <b>{gram(total)}</b>
            </td>
            <td colSpan={selesai ? 3 : 2} />
          </tr>
        </tfoot>
      </table>
      {m.status === 'batal' && <p style={{ color: 'var(--bad, #b42318)' }}>Mutasi dibatalkan: {m.batal_alasan}</p>}
      <div className="mutasi-ttd">
        <div>
          <span className="muted">Dikirim oleh</span>
          <div className="mutasi-ttd-ruang" />
          <b>{m.dibuat_nama}</b>
          <div className="muted">{m.dari}</div>
        </div>
        <div>
          <span className="muted">Pembawa</span>
          <div className="mutasi-ttd-ruang" />
          <b>(.................................)</b>
        </div>
        <div>
          <span className="muted">Diterima oleh</span>
          <div className="mutasi-ttd-ruang">{m.diterima_at && <small className="muted">dicatat {waktu(m.diterima_at)}</small>}</div>
          <b>{m.diterima_nama ?? '(.................................)'}</b>
          <div className="muted">{m.ke}</div>
        </div>
      </div>
      {m.catatan_terima && <p style={{ fontSize: 13 }}>Catatan penerima: {m.catatan_terima}</p>}
      <div className="mutasi-qr">
        <Qr value={location.origin + m.url} size={90} />
        <span className="muted">Pindai untuk memeriksa keaslian surat ini dan status penerimaannya.</span>
      </div>
    </div>
  );
}
