// PO (pre-order) beli LM: the store's orders — paid in full, waiting for the goods, arrived (ready to pick up), picked up.
// The Head Store marks the goods arrived (the customer gets WhatsApp) and may change the estimated arrival; the CS
// starts the pickup from the console ("Ambil PO" on an idle counter). Finance and admin pusat see every store.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PO_TAHAP_LABEL, gramasi, rupiah, tanggalPanjang, type PoTahap } from '@rajaemas/shared';
import { api, getToken } from '../../api';
import { TopBar, namaCabang, useJudul, useToast } from '../../components/ui';
import BranchSwitch from '../../components/BranchSwitch';
import AdminLinks from './AdminLinks';

interface Me {
  staff: { nama: string; role: string };
  branch: { nama: string };
}
interface Baris {
  id: string;
  no: string;
  status: string;
  step: string;
  total: number;
  demo: boolean;
  nama: string;
  hp: string;
  branch: string;
  staff: string;
  di_counter: string | null;
  tahap: PoTahap;
  estimasi: string | null;
  terlambat: boolean;
  createdAt: string;
  dipesanAt: string | null;
  tibaAt: string | null;
  po_tiba_nama: string | null;
  ambilAt: string | null;
  po_ambil_nama: string | null;
  diambilAt: string | null;
  keping: { nama: string; jenis: string; berat: number; harga: number; serial: string | null }[];
  notaUrl: string | null;
}

const URUT: (PoTahap | '')[] = ['', 'tiba', 'menunggu_barang', 'dipesan', 'diambil', 'batal'];
const TAG: Record<PoTahap, string> = { dipesan: 'wait', menunggu_barang: 'wait', tiba: 'ok', diambil: 'ok', batal: 'bad' };
const kapan = (iso: string | null) => (iso ? new Date(iso).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–');

/** Bars grouped: "LM Raja Emas 5 g × 2". */
function ringkas(k: Baris['keping']) {
  const m = new Map<string, number>();
  for (const x of k) {
    const n = x.nama || `${x.jenis} ${gramasi(x.berat)}`;
    m.set(n, (m.get(n) ?? 0) + 1);
  }
  return [...m].map(([n, j]) => (j > 1 ? `${n} × ${j}` : n));
}

export default function Po() {
  useJudul('PO logam mulia · Raja Emas');
  const nav = useNavigate();
  const [me, setMe] = useState<Me | null>(null);
  const [tahap, setTahap] = useState<PoTahap | ''>('');
  const [cari, setCari] = useState('');
  const [data, setData] = useState<{ jumlah: Record<PoTahap, number>; rows: Baris[] } | null>(null);
  const [toast, showToast] = useToast();
  const muat = () =>
    api<{ jumlah: Record<PoTahap, number>; rows: Baris[] }>(`/api/po?${new URLSearchParams({ ...(tahap ? { tahap } : {}), ...(cari.trim() ? { q: cari.trim() } : {}) })}`).then(setData, (e) =>
      showToast(e.message),
    );
  useEffect(() => {
    if (!getToken()) {
      nav('/admin/login?next=/po');
      return;
    }
    api<Me>('/api/me').then(setMe, () => nav('/admin/login?next=/po'));
  }, []);
  useEffect(() => {
    const t = setTimeout(muat, cari ? 300 : 0);
    return () => clearTimeout(t);
  }, [tahap, cari]);
  useEffect(() => {
    const t = setInterval(muat, 30_000);
    return () => clearInterval(t);
  }, [tahap, cari]);

  const role = me?.staff.role ?? '';
  const hs = role === 'headstore' || role === 'admin' || role === 'superadmin';
  const semua = role === 'finance' || role === 'superadmin';
  const aksi = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      showToast(ok);
      await muat();
    } catch (e: any) {
      showToast(e.message);
    }
  };
  const total = data ? Object.values(data.jumlah).reduce((a, b) => a + b, 0) : 0;

  return (
    <>
      <TopBar where={me && <BranchSwitch role={me.staff.role} nama={namaCabang(me.branch.nama)} />} right={<AdminLinks role={me?.staff.role} nama={me?.staff.nama} />} />
      <div className="page hsv po">
        <div className="hsv-judul">
          <h1>PO logam mulia</h1>
          <span className="hsv-ringkas">
            <span className="ms" aria-hidden>
              info
            </span>
            <span>
              Pesanan logam mulia yang belum ada di store: dibayar lunas saat memesan (harga dikunci, tidak bisa dibatalkan), diambil di store yang sama.
              {hs && !semua ? ' Tandai Barang tiba saat barang sampai — pelanggan dikabari lewat WhatsApp.' : ''}
              {role === 'cs' ? ' Pelanggan datang mengambil: buka Konsol, tombol Ambil PO saat counter kosong.' : ''}
            </span>
          </span>
          {!!data?.jumlah.tiba && <span className="hsv-tag ok">{data.jumlah.tiba} siap diambil</span>}
        </div>

        <div className="po-filter">
          {URUT.map((k) => (
            <button key={k || 'semua'} className={`chip${tahap === k ? ' on' : ''}`} onClick={() => setTahap(k)}>
              {k ? PO_TAHAP_LABEL[k] : 'Semua'} <b>{data ? (k ? data.jumlah[k] : total) : '…'}</b>
            </button>
          ))}
          <input className="in" placeholder="Cari no. transaksi / nama / HP" value={cari} onChange={(e) => setCari(e.target.value)} />
        </div>

        <section className="hsv-kartu">
          {!data ? (
            <p className="hsv-kosong">Memuat…</p>
          ) : !data.rows.length ? (
            <p className="hsv-kosong">Belum ada PO{tahap ? ` dengan status ${PO_TAHAP_LABEL[tahap].toLowerCase()}` : ''}.</p>
          ) : (
            <table className="items stackable po-tabel">
              <thead>
                <tr>
                  <th>PO</th>
                  <th>Pelanggan</th>
                  <th>Logam mulia</th>
                  <th className="num">Total</th>
                  <th>Perkiraan tiba</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id}>
                    <td data-label="PO">
                      <b>{r.no}</b>
                      {r.demo && <span className="hsv-tag wait"> DEMO</span>}
                      <div className="muted po-kecil">
                        {kapan(r.createdAt)} · {r.staff}
                        {semua ? ` · ${namaCabang(r.branch)}` : ''}
                      </div>
                    </td>
                    <td data-label="Pelanggan">
                      <b>{r.nama}</b>
                      <div className="muted po-kecil">{r.hp}</div>
                    </td>
                    <td data-label="Logam mulia">
                      {ringkas(r.keping).map((k) => (
                        <div key={k}>{k}</div>
                      ))}
                      {r.tahap === 'diambil' && (
                        <div className="muted po-kecil">No. seri: {r.keping.map((k) => k.serial ?? '–').join(', ')}</div>
                      )}
                    </td>
                    <td className="num" data-label="Total">
                      <b>{rupiah(r.total)}</b>
                    </td>
                    <td data-label="Perkiraan tiba">
                      {tanggalPanjang(r.estimasi)}
                      {r.terlambat && <div className="hsv-tag bad po-kecil">lewat perkiraan</div>}
                    </td>
                    <td data-label="Status">
                      <span className={`hsv-tag ${TAG[r.tahap]}`}>{PO_TAHAP_LABEL[r.tahap]}</span>
                      <div className="muted po-kecil">
                        {r.tahap === 'tiba' && `tiba ${kapan(r.tibaAt)}${r.po_tiba_nama ? ` · ${r.po_tiba_nama}` : ''}`}
                        {r.tahap === 'tiba' && r.di_counter && ` · sedang diambil di ${r.di_counter}`}
                        {r.tahap === 'diambil' && `diambil ${kapan(r.diambilAt)}${r.po_ambil_nama ? ` · ${r.po_ambil_nama}` : ''}`}
                        {r.tahap === 'menunggu_barang' && `lunas ${kapan(r.dipesanAt)}`}
                        {r.tahap === 'dipesan' && (r.status === 'aktif' ? 'sedang dipesan di counter' : 'pembayaran menunggu validasi')}
                      </div>
                    </td>
                    <td className="po-aksi">
                      {hs && !semua && r.tahap === 'menunggu_barang' && (
                        <button
                          className="btn gold sm"
                          onClick={() =>
                            confirm(`Barang PO ${r.no} (${r.nama}) sudah tiba di store? Pelanggan dikabari lewat WhatsApp.`) &&
                            aksi(() => api(`/api/po/${r.id}/tiba`, { body: {} }), 'Barang ditandai tiba — pelanggan dikabari')
                          }
                        >
                          Barang tiba
                        </button>
                      )}
                      {hs && !semua && (r.tahap === 'menunggu_barang' || r.tahap === 'dipesan') && (
                        <button
                          className="btn ghost sm"
                          onClick={() => {
                            const v = prompt('Perkiraan tiba baru (YYYY-MM-DD)', r.estimasi ?? '');
                            if (v) aksi(() => api(`/api/po/${r.id}/estimasi`, { body: { estimasi: v.trim() } }), 'Perkiraan tiba diubah');
                          }}
                        >
                          Ubah perkiraan
                        </button>
                      )}
                      {hs && !semua && r.tahap === 'tiba' && !r.ambilAt && !r.di_counter && (
                        <button
                          className="btn ghost sm"
                          onClick={() => {
                            const alasan = prompt('Batalkan tanda barang tiba — alasannya?');
                            if (alasan) aksi(() => api(`/api/po/${r.id}/tiba-batal`, { body: { alasan } }), 'Tanda tiba dibatalkan');
                          }}
                        >
                          Batalkan tiba
                        </button>
                      )}
                      {r.notaUrl && (
                        <a className="btn ghost sm" href={r.notaUrl} target="_blank" rel="noreferrer">
                          {r.tahap === 'diambil' ? 'Nota' : 'Bukti'}
                        </a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
      {toast}
    </>
  );
}
