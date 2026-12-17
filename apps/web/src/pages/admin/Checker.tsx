// Checker emas: gold the branch bought, item by item, with a 58 mm thermal label per item
// (kode barang + Code 128 barcode, jenis, nama, berat bersih, karat, petugas). Printed from the browser to the
// thermal printer installed on this PC; the page is sized 58 mm wide.
import { useEffect, useState } from 'react';
import { LOGO_URL } from '../../config';
import { useNavigate } from 'react-router-dom';
import { STATUS_LABEL, teksSni, beratBersih, finalPhase, gram, hargaItem, kadar, kadarAcuan, karat, subNo, persen, type Item, type PriceTable, type TxStatus, POSISI_LABEL, type PosisiEmas } from '@rajaemas/shared';
import { api, fmtDate, gayaUtama, getToken } from '../../api';
import { Qr, TopBar, useToast } from '../../components/ui';
import { Barcode } from '../../components/Barcode';
import BranchSwitch from '../../components/BranchSwitch';
import AdminLinks from './AdminLinks';
import { CheckerDashboard, CheckerMutasi, LacakBarang } from './CheckerPanel';

type CItem = Item & { labelPrintedAt: string | null; posisi?: PosisiEmas; lokasi?: string };
interface CTx {
  id: string;
  no: string;
  status: TxStatus;
  tanggal: string;
  staff: string;
  branch: string;
  demo: boolean;
  hargaMurni: number;
  hargaTabel: PriceTable | null;
  jenis: 'jual' | 'beli' | 'tukar';
  items: CItem[];
}
interface Label {
  tx: CTx;
  it: CItem;
}

export default function Checker() {
  const nav = useNavigate();
  const [me, setMe] = useState<{ staff: { nama: string; role: string }; branch: { nama: string } } | null>(null);
  const [rows, setRows] = useState<CTx[] | null>(null);
  const [query, setQuery] = useState('');
  const [onlyNew, setOnlyNew] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [printing, setPrinting] = useState<Label[]>([]);
  const [tab, setTab] = useState<'dashboard' | 'barang' | 'mutasi'>('dashboard');
  const [mutasiAwal, setMutasiAwal] = useState<string | null>(null); // letter opened from the dashboard
  const [lacak, setLacak] = useState<string | null>(null);
  const [toast, showToast] = useToast();

  const load = () => api<CTx[]>(`/api/checker/items?q=${encodeURIComponent(query)}`).then(setRows, (e) => showToast(e.message));
  useEffect(() => {
    if (!getToken()) {
      nav('/admin/login?next=/checker');
      return;
    }
    api('/api/me').then(setMe, () => nav('/admin/login?next=/checker'));
  }, []);
  useEffect(() => {
    load();
  }, [query]);

  // Print the chosen labels: render them, open the print dialog, then record them as printed.
  useEffect(() => {
    if (!printing.length) return;
    document.documentElement.classList.add('print-thermal');
    const done = () => {
      document.documentElement.classList.remove('print-thermal');
      api('/api/checker/printed', { body: { itemIds: printing.map((l) => l.it.id) } })
        .then(load)
        .catch(() => {});
      setPrinting([]);
    };
    window.addEventListener('afterprint', done, { once: true });
    const t = setTimeout(() => window.print(), 400); // QR images render first
    return () => {
      clearTimeout(t);
      window.removeEventListener('afterprint', done);
    };
  }, [printing]);

  const all: Label[] = (rows ?? []).flatMap((tx) => tx.items.map((it) => ({ tx, it })));
  const shown = onlyNew ? all.filter((l) => !l.it.labelPrintedAt) : all;
  const toggle = (id: string) => setPicked((p) => (p.has(id) ? new Set([...p].filter((x) => x !== id)) : new Set([...p, id])));

  return (
    <>
      <TopBar
        where={me && <BranchSwitch role={me.staff.role} nama={me.branch.nama} />}
        right={
          <>
            {!gayaUtama(me?.staff.role) && <b>{me?.staff.nama}</b>} <AdminLinks role={me?.staff.role} nama={me?.staff.nama} />
          </>
        }
      />
      <div className="page chk-hal">
        <div className="page-title">
          <h1>Checker emas</h1>
        </div>
        {me?.staff.role === 'checker' && (
          <div className="chk-tugas">
            <span className="ms" aria-hidden>
              storefront
            </span>
            <div className="grow">
              Bertugas di <b>{me.branch.nama}</b>. Label, stok, dan surat mutasi dicatat atas nama cabang ini — pindah cabang lewat pilihan cabang di atas.
            </div>
          </div>
        )}
        <div className="chips chk-tab" style={{ marginBottom: 16 }}>
          {(
            [
              ['dashboard', 'Dashboard'],
              ['barang', 'Barang & label'],
              ['mutasi', 'Surat mutasi'],
            ] as const
          ).map(([k, l]) => (
            <button key={k} className={`chip ${tab === k ? 'on' : ''}`} onClick={() => (setMutasiAwal(null), setTab(k))}>
              {l}
            </button>
          ))}
        </div>
        {lacak && <LacakBarang id={lacak} tutup={() => (setLacak(null), load())} toast={showToast} />}
        {tab === 'dashboard' && <CheckerDashboard toast={showToast} keMutasi={(id) => (setMutasiAwal(id ?? null), setTab('mutasi'))} />}
        {tab === 'mutasi' && <CheckerMutasi key={mutasiAwal ?? ''} awal={mutasiAwal} toast={showToast} onLacak={setLacak} />}
        {tab === 'barang' && (
        <>
        <div className="row" style={{ flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: 16 }}>
          <div className="rw-cari">
            <span className="ms" aria-hidden>
              search
            </span>
            <input placeholder="Cari kode barang atau no. transaksi" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Cari barang" />
          </div>
          <label className="chk-cek">
            <input type="checkbox" checked={onlyNew} onChange={(e) => setOnlyNew(e.target.checked)} /> Hanya yang belum dicetak
          </label>
          <span className="grow" />
          <button
            className="btn gold chk-cetak"
            disabled={!picked.size}
            onClick={() => setPrinting(all.filter((l) => picked.has(l.it.id)))}
          >
            <span className="ms" aria-hidden>print</span> Cetak label terpilih{picked.size ? ` (${picked.size})` : ''}
          </button>
        </div>
        <div className="card">
          {!rows ? (
            <div className="body muted">Memuat…</div>
          ) : !shown.length ? (
            <div className="body muted">Belum ada emas yang dibeli cabang ini.</div>
          ) : (
            <table className="items stackable">
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      aria-label="Pilih semua"
                      checked={shown.length > 0 && shown.every((l) => picked.has(l.it.id))}
                      onChange={(e) => setPicked(e.target.checked ? new Set(shown.map((l) => l.it.id)) : new Set())}
                    />
                  </th>
                  <th>Kode barang</th>
                  <th>Transaksi</th>
                  <th>Item</th>
                  <th className="num">Berat bersih</th>
                  <th className="num">Kadar</th>
                  <th>Karat</th>
                  <th>Kode SNI</th>
                  <th>Posisi</th>
                  <th>Label</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {shown.map(({ tx, it }) => {
                  const p = finalPhase(it);
                  const k = kadarAcuan(p);
                  return (
                    <tr key={it.id} className={picked.has(it.id) ? 'sel' : ''}>
                      <td>
                        <input type="checkbox" checked={picked.has(it.id)} onChange={() => toggle(it.id)} aria-label={`Pilih item ${it.no}`} />
                      </td>
                      <td data-label="Kode barang">
                        <b className="kode-barang">{it.kodeBarang ?? '–'}</b>
                      </td>
                      <td data-label="Transaksi">
                        <b>{tx.no}</b>
                        {tx.demo && <span className="pill live" style={{ marginLeft: 6 }}>DEMO</span>}
                        <div className="muted" style={{ fontSize: 12 }}>
                          {fmtDate(tx.tanggal)} · {STATUS_LABEL[tx.status]}
                        </div>
                      </td>
                      <td data-label="Item" className="m-title">
                        <b>
                          {it.no}. {it.nama}
                        </b>
                        <div className="muted" style={{ fontSize: 12 }}>
                          {it.jenis} · {it.kondisi}
                        </div>
                        {(it.parts ?? []).map((pt, i) => (
                          <div key={pt.id} className="muted" style={{ fontSize: 12 }}>
                            ↳ {subNo(it.no, i)} {pt.nama}
                            {pt.berat != null ? ` · ${gram(pt.berat)}` : ''}
                          </div>
                        ))}
                      </td>
                      <td className="num" data-label="Berat bersih">
                        <b>{gram(beratBersih(p))}</b>
                      </td>
                      <td className="num" data-label="Kadar">
                        {persen(k)}
                      </td>
                      <td data-label="Karat">{k != null && <span className="karat">{hargaItem(tx, it, p).kelas ?? `${karat(k)}K`}</span>}</td>
                      <td data-label="Kode SNI">{k != null ? <b>{teksSni(k)}</b> : '–'}</td>
                      <td data-label="Posisi">
                        {it.posisi && (
                          <button className="link-btn" onClick={() => setLacak(it.id)} title="Lacak barang">
                            {POSISI_LABEL[it.posisi]}
                            {it.posisi !== 'stok' || it.lokasi !== tx.branch ? ` · ${(it.lokasi ?? '').replace(/^RAJA EMAS\s*-\s*/i, '')}` : ''}
                          </button>
                        )}
                      </td>
                      <td data-label="Label">
                        {it.labelPrintedAt ? (
                          <span className="pill ok" title={`Dicetak ${fmtDate(it.labelPrintedAt)}`}>
                            Sudah
                          </span>
                        ) : (
                          <span className="pill wait">Belum</span>
                        )}
                      </td>
                      <td>
                        <button className="btn ghost sm chk-cetak-satu" onClick={() => setPrinting([{ tx, it }])}>
                          <span className="ms" aria-hidden>print</span> Cetak
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        </>
        )}
      </div>
      <div className="thermal-sheet" aria-hidden>
        {printing.map((l) => (
          <ThermalLabel key={l.it.id} {...l} />
        ))}
      </div>
      {toast}
    </>
  );
}

/** One 58 mm label, kept short: brand, item code, kind, name, net weight, karat, staff. */
function ThermalLabel({ tx, it }: Label) {
  const p = finalPhase(it);
  const k = kadarAcuan(p);
  return (
    <div className="thermal-label">
      {/* the logo, printed black (thermal printers have no colour) */}
      <img className="tl-brand" src={LOGO_URL} alt="Raja Emas Indonesia" />
      {it.kodeBarang && (
        <div className="tl-kode">
          <Barcode value={it.kodeBarang} height={42} module={1.4} />
          <b>{it.kodeBarang}</b>
        </div>
      )}
      <div className="tl-rule" />
      <div className="tl-big">{it.jenis.toUpperCase()}</div>
      <div className="tl-name">
        {it.nama}
        {it.produkLm ? ` · ${it.produkLm}` : ''}
      </div>
      <div className="tl-grid">
        <div>
          <span>Berat bersih</span>
          <b>{gram(beratBersih(p))}</b>
        </div>
        <div>
          <span>Karat</span>
          <b>{k != null ? (hargaItem(tx, it, p).kelas ?? `${karat(k)}K`) : '–'}</b>
        </div>
      </div>
      <div className="tl-row">
        <span>Petugas</span>
        <b>{tx.staff}</b>
      </div>
    </div>
  );
}
