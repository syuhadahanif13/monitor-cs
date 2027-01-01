// Konfirmasi harga (Finance): the branch price changed while a jual was running and the CS asked whether the
// transaction keeps the price it started with or follows the latest one. Finance has 30 minutes; without an answer the
// latest price applies on its own.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { KONFIRMASI_HARGA_MENIT, rupiah, type KonfirmasiHarga as K } from '@rajaemas/shared';
import { api, getToken } from '../../api';
import { TopBar, useJudul, useToast } from '../../components/ui';
import AdminLinks from './AdminLinks';
import { pollSaatTerlihat } from '../../poll';

interface Baris {
  id: string;
  no: string;
  branch: string;
  counter: string | null;
  cs: string | null;
  nama: string;
  status: string;
  konfirmasi: K;
  nilaiLama: number;
  nilaiBaru: number;
}

const jam = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '–');

export default function KonfirmasiHarga() {
  useJudul('Konfirmasi harga · Raja Emas');
  const nav = useNavigate();
  const [me, setMe] = useState<{ staff: { nama: string; role: string } } | null>(null);
  const [data, setData] = useState<{ menunggu: number; rows: Baris[] } | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [, setDetik] = useState(0);
  const [toast, showToast] = useToast();

  const load = () =>
    api<{ menunggu: number; rows: Baris[] }>('/api/finance/konfirmasi-harga').then(
      (d) => (setData(d), setErr('')),
      (e) => setErr(e.message),
    );
  useEffect(() => {
    if (!getToken()) return void nav('/admin/login?next=/finance/harga');
    api('/api/me').then(setMe, () => nav('/admin/login?next=/finance/harga'));
    void load();
    const stop = pollSaatTerlihat(load, 15_000);
    const t = window.setInterval(() => setDetik((d) => d + 1), 1000);
    return () => (stop(), window.clearInterval(t));
  }, []);

  const putuskan = async (id: string, pilih: 'awal' | 'baru') => {
    setBusy(id);
    try {
      await api(`/api/finance/konfirmasi-harga/${id}`, { body: { pilih } });
      showToast(pilih === 'awal' ? 'Transaksi memakai harga awal' : 'Transaksi memakai harga terbaru');
    } catch (e: any) {
      showToast(e.message);
    } finally {
      setBusy('');
      await load();
    }
  };

  return (
    <>
      <TopBar where={<b>Konfirmasi harga</b>} right={<AdminLinks role={me?.staff.role} nama={me?.staff.nama} />} />
      <div className="page um">
        <div className="page-title">
          <h1>Konfirmasi harga</h1>
        </div>
        <p className="muted um-intro">
          Harga emas cabang berubah saat transaksi jual masih berjalan. Pilih apakah transaksi memakai harga awal (saat transaksi dimulai) atau harga terbaru.
          Bila tidak dijawab dalam {KONFIRMASI_HARGA_MENIT} menit, harga terbaru dipakai otomatis.
        </p>
        {err ? (
          <div className="card">
            <div className="body error">{err}</div>
          </div>
        ) : !data ? (
          <p className="muted">Memuat…</p>
        ) : !data.rows.length ? (
          <div className="card um-kosong">
            <span className="ms" aria-hidden>
              price_change
            </span>
            <b>Tidak ada permintaan konfirmasi harga</b>
          </div>
        ) : (
          <div className="um-list">
            {data.rows.map((r) => {
              const k = r.konfirmasi;
              const menunggu = k.status === 'menunggu';
              const sisa = Math.max(0, Math.ceil((Date.parse(k.batasAt) - Date.now()) / 1000));
              return (
                <div key={r.id} className="card" style={{ padding: 16, display: 'grid', gap: 8 }}>
                  <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <span>
                      <b>{r.no}</b> · {r.nama} · {r.branch}
                      {r.counter ? ` · ${r.counter}` : ''}
                    </span>
                    {menunggu ? (
                      <span className="pill bad">
                        Sisa {Math.floor(sisa / 60)}:{String(sisa % 60).padStart(2, '0')}
                      </span>
                    ) : (
                      <span className="pill ok">
                        {k.status === 'awal' ? 'Harga awal' : 'Harga terbaru'} · {k.otomatis ? 'otomatis (lewat 30 menit)' : k.diputusOleh} · {jam(k.diputusAt)}
                      </span>
                    )}
                  </div>
                  <div className="muted" style={{ fontSize: 13 }}>
                    Diminta {k.dimintaOleh} pukul {jam(k.dimintaAt)}
                  </div>
                  <table className="items">
                    <thead>
                      <tr>
                        <th />
                        <th>K24 / gram</th>
                        <th>Nilai emas</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>Harga awal</td>
                        <td>{rupiah(k.lama.hargaMurni)}</td>
                        <td>{rupiah(r.nilaiLama)}</td>
                      </tr>
                      <tr>
                        <td>Harga terbaru</td>
                        <td>{rupiah(k.baru.hargaMurni)}</td>
                        <td>
                          {rupiah(r.nilaiBaru)} ({r.nilaiBaru >= r.nilaiLama ? '+' : '−'}
                          {rupiah(Math.abs(r.nilaiBaru - r.nilaiLama))})
                        </td>
                      </tr>
                    </tbody>
                  </table>
                  {menunggu && (
                    <div className="row" style={{ gap: 8 }}>
                      <button className="btn ghost" disabled={!!busy} onClick={() => putuskan(r.id, 'awal')}>
                        Pakai harga awal
                      </button>
                      <button className="btn" disabled={!!busy} onClick={() => putuskan(r.id, 'baru')}>
                        Pakai harga terbaru
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {toast}
    </>
  );
}
