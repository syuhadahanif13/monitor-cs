// Harga store: CS / Head Store change gold prices for their own store only. Two lists:
//   - Jual (Raja Emas buys the customer's gold): Harga per Karat and Harga Kami Beli (logam mulia), Rp/gram
//   - Beli (the customer buys LM): the LM sell-price list, Rp per keping
// A manual price holds until the center changes that product's price (then the new central price is used),
// or until it is put back to the central price here. Transactions already running keep their frozen prices.
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { rupiah, type HargaJual, type HargaManualInfo, type PriceTable } from '@rajaemas/shared';
import { api, getToken } from '../../api';
import { TopBar, namaCabang, useJudul, useToast } from '../../components/ui';
import BranchSwitch from '../../components/BranchSwitch';
import AdminLinks from './AdminLinks';

/** Same roles as the server's PERAN_HARGA_MANUAL. */
export const PERAN_HARGA = ['cs', 'headstore', 'admin'];

interface Me {
  staff: { nama: string; role: string };
  branch: { nama: string; hargaMurni: number; hargaUpdatedAt: string | null; hargaTabel: PriceTable | null };
  harga: { sumber: 'api' | 'manual'; error: string | null };
}
type Tabel = 'karat' | 'lm' | 'jual';

const kapan = (iso: string) => new Date(iso).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

function Baris({
  label,
  sub,
  harga,
  manual,
  satuan,
  boleh,
  simpan,
}: {
  label: string;
  sub?: string;
  harga: number;
  manual?: HargaManualInfo;
  satuan: string;
  boleh: boolean;
  simpan: (harga: number | null) => Promise<void>;
}) {
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState(String(harga));
  const [busy, setBusy] = useState(false);
  const pusat = manual?.pusat ?? harga;
  const jalan = async (h: number | null) => {
    setBusy(true);
    try {
      await simpan(h);
      setEdit(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <tr className={manual ? 'hrg-manual' : undefined}>
      <td>
        <b>{label}</b>
        {sub && <div className="muted hrg-sub">{sub}</div>}
      </td>
      <td className="hrg-angka">{rupiah(pusat)}</td>
      <td className="hrg-angka">
        {edit ? (
          <span className="hrg-ubah">
            <input
              className="in"
              inputMode="numeric"
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              aria-label={`Harga store ${label}`}
              value={v}
              onChange={(e) => setV(e.target.value.replace(/\D/g, ''))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && Number(v) > 0) void jalan(Number(v));
                if (e.key === 'Escape') setEdit(false);
              }}
            />
            <button className="btn" disabled={busy || !(Number(v) > 0)} onClick={() => jalan(Number(v))}>
              Simpan
            </button>
            <button className="btn ghost" disabled={busy} onClick={() => setEdit(false)}>
              Batal
            </button>
          </span>
        ) : (
          <>
            <b>{rupiah(harga)}</b>
            <span className="muted">{satuan}</span>
            {manual && (
              <div className="hrg-oleh">
                <span className="hsv-tag wait">Manual</span> {manual.oleh} · {kapan(manual.at)}
              </div>
            )}
          </>
        )}
      </td>
      <td className="hrg-aksi">
        {boleh && !edit && (
          <>
            <button
              className="btn ghost"
              onClick={() => {
                setV(String(harga));
                setEdit(true);
              }}
            >
              Ubah
            </button>
            {manual && (
              <button className="btn ghost" disabled={busy} onClick={() => window.confirm(`Kembalikan ${label} ke harga pusat ${rupiah(pusat)}?`) && jalan(null)}>
                Harga pusat
              </button>
            )}
          </>
        )}
      </td>
    </tr>
  );
}

function Kepala({ satuan }: { satuan: string }) {
  return (
    <thead>
      <tr>
        <th>Produk</th>
        <th className="hrg-angka">Harga pusat {satuan}</th>
        <th className="hrg-angka">Harga store ini</th>
        <th />
      </tr>
    </thead>
  );
}

export default function Harga() {
  useJudul('Harga emas store · Raja Emas');
  const nav = useNavigate();
  const [me, setMe] = useState<Me | null>(null);
  const [hj, setHj] = useState<HargaJual | null | undefined>(undefined);
  const [cari, setCari] = useState('');
  const [murni, setMurni] = useState('');
  const [toast, showToast] = useToast();

  const loadMe = () => api<Me>('/api/me').then((m) => (setMe(m), setMurni(String(m.branch.hargaMurni ?? ''))));
  const loadLm = () => api<{ hargaJual: HargaJual | null }>('/api/branch/harga-lm').then((r) => setHj(r.hargaJual));
  useEffect(() => {
    if (!getToken()) {
      nav('/admin/login?next=/harga');
      return;
    }
    loadMe().catch(() => nav('/admin/login?next=/harga'));
    loadLm().catch((e) => showToast(e.message));
  }, []);

  const boleh = !!me && PERAN_HARGA.includes(me.staff.role);
  async function simpan(tabel: Tabel, produk: string, label: string, harga: number | null) {
    try {
      const r = await api<{ harga: number; manual: boolean }>('/api/branch/harga-manual', { method: 'PUT', body: { tabel, produk, harga } });
      showToast(r.manual ? `${label} di store ini: ${rupiah(r.harga)}` : `${label} kembali ke harga pusat`);
      await (tabel === 'jual' ? loadLm() : loadMe());
    } catch (e: any) {
      showToast(e.message);
      throw e;
    }
  }

  const t = me?.harga.sumber === 'api' ? me.branch.hargaTabel : null;
  const produk = useMemo(() => {
    const k = cari.trim().toLowerCase();
    const all = hj?.produk ?? [];
    return k ? all.filter((p) => `${p.nama} ${p.sku} ${p.jenis ?? ''}`.toLowerCase().includes(k)) : all;
  }, [hj, cari]);
  const jumlahManual = (Object.keys(t?.manual?.karat ?? {}).length + Object.keys(t?.manual?.lm ?? {}).length) + (hj?.produk.filter((p) => p.manual).length ?? 0);

  return (
    <>
      <TopBar
        where={me && <BranchSwitch role={me.staff.role} nama={namaCabang(me.branch.nama)} />}
        right={<AdminLinks role={me?.staff.role} nama={me?.staff.nama} />}
      />
      <div className="page hsv hrg">
        <div className="hsv-judul">
          <h1>Harga emas store</h1>
          <span className="hsv-ringkas">
            <span className="ms" aria-hidden>
              info
            </span>
            <span>
              Perubahan hanya berlaku di {me ? namaCabang(me.branch.nama) : 'store ini'}, sampai pusat mengubah harga produk itu. Transaksi baru memakai harga
              store; transaksi yang sedang berjalan tetap memakai harga saat dimulai. Setiap perubahan tercatat.
            </span>
          </span>
          {jumlahManual > 0 && <span className="hsv-tag wait">{jumlahManual} harga manual aktif</span>}
        </div>
        {me && !boleh && <p className="hsv-kosong">Hanya CS dan Head Store yang bisa mengubah harga store-nya. Anda hanya bisa melihat.</p>}

        <section className="hsv-kartu pgc-kartu" aria-label="Harga Jual">
          <h2 className="pgc-sub">Jual · Raja Emas membeli emas pelanggan (buyback)</h2>
          {!me ? (
            <p className="hsv-kosong">Memuat…</p>
          ) : me.harga.sumber !== 'api' ? (
            <div className="hrg-murni">
              <label>
                <span className="f">Harga emas murni (24K) per gram</span>
                <input className="in" inputMode="numeric" value={murni} disabled={!boleh} onChange={(e) => setMurni(e.target.value.replace(/\D/g, ''))} />
              </label>
              {boleh && (
                <button
                  className="btn"
                  onClick={() =>
                    api('/api/branch/harga', { method: 'PUT', body: { hargaMurni: Number(murni) } }).then(
                      () => (showToast('Harga disimpan'), loadMe()),
                      (e) => showToast(e.message),
                    )
                  }
                >
                  Simpan
                </button>
              )}
              <p className="muted">
                Saat ini {rupiah(me.branch.hargaMurni)}/g{me.branch.hargaUpdatedAt && ` · diubah ${kapan(me.branch.hargaUpdatedAt)}`}
              </p>
            </div>
          ) : !t ? (
            <p className="hsv-kosong">Daftar harga pusat belum tersedia untuk wilayah store ini — cek koneksi server ke api-harga.</p>
          ) : (
            <>
              <p className="muted hrg-ket">
                {t.wilayahKarat.nama} · harga pusat diperbarui {kapan(t.diperbarui)}
                {me.harga.error && ' · pembaruan terakhir gagal, memakai salinan tersimpan'}
              </p>
              <table className="pgc-tabel hrg-tabel">
                <Kepala satuan="/g" />
                <tbody>
                  <tr>
                    <td colSpan={4} className="hrg-grup">
                      Harga per Karat (perhiasan)
                    </td>
                  </tr>
                  {Object.entries(t.karat).map(([k, h]) => (
                    <Baris key={'k' + k} label={k} harga={h} manual={t.manual?.karat?.[k]} satuan="/g" boleh={boleh} simpan={(x) => simpan('karat', k, k, x)} />
                  ))}
                  <tr>
                    <td colSpan={4} className="hrg-grup">
                      Harga Kami Beli (logam mulia) · {t.wilayahBeli.nama}
                    </td>
                  </tr>
                  {Object.entries(t.lm).map(([k, h]) => (
                    <Baris key={'l' + k} label={k} harga={h} manual={t.manual?.lm?.[k]} satuan="/g" boleh={boleh} simpan={(x) => simpan('lm', k, k, x)} />
                  ))}
                </tbody>
              </table>
            </>
          )}
        </section>

        <section className="hsv-kartu pgc-kartu" aria-label="Harga Beli LM">
          <h2 className="pgc-sub">Beli · pelanggan membeli logam mulia</h2>
          {hj === undefined ? (
            <p className="hsv-kosong">Memuat…</p>
          ) : !hj ? (
            <p className="hsv-kosong">Daftar harga jual LM belum tersedia — cek koneksi server ke Google Sheet harga.</p>
          ) : (
            <>
              <p className="muted hrg-ket">Harga pusat diambil {kapan(hj.diambil)} · harga per keping</p>
              <div className="hsv-cari">
                <span className="ms" aria-hidden>
                  search
                </span>
                <input placeholder="Cari produk / SKU" value={cari} onChange={(e) => setCari(e.target.value)} aria-label="Cari produk LM" />
              </div>
              <table className="pgc-tabel hrg-tabel">
                <Kepala satuan="/keping" />
                <tbody>
                  {produk.map((p) => (
                    <Baris
                      key={p.sku}
                      label={p.nama}
                      sub={p.sku}
                      harga={p.harga}
                      manual={p.manual}
                      satuan="/keping"
                      boleh={boleh}
                      simpan={(x) => simpan('jual', p.sku, p.nama, x)}
                    />
                  ))}
                  {!produk.length && (
                    <tr>
                      <td colSpan={4} className="muted">
                        Tidak ada produk yang cocok.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </>
          )}
        </section>
      </div>
      {toast}
    </>
  );
}
