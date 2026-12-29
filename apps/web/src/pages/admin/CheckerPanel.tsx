// Checker dashboard (queue, work per day / per branch, where the gold is), surat mutasi and per-item tracking.
// Server: /api/checker/dashboard (routes.ts), /api/mutasi*, /api/items/:id/lacak (mutasi.ts).
import { useEffect, useState } from 'react';
import {
  labelJenisTx,
  MUTASI_STATUS_LABEL,
  POSISI_LABEL,
  STATUS_LABEL,
  beratBersih,
  finalPhase,
  gram,
  hargaItem,
  kadar,
  kadarAcuan,
  karat,
  nilaiPhase,
  persen,
  rupiah,
  subNo,
  teksSni,
  totalTx,
  type Item,
  type PhaseData,
  type PosisiEmas,
  type Transaction,
  type TxJenis,
  type TxStatus,
  laporanPdfUrl,
} from '@rajaemas/shared';
import { api, fmtDate } from '../../api';
import { SuratMutasiIsi, type MutasiDoc } from '../customer/SuratMutasi';
import { pollSaatTerlihat } from '../../poll';

const tgl = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short' });
const jam = (iso: string) => new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
const LANGKAH: Record<string, string> = { welcome: 'Data penjual', cek: 'Pemeriksaan', validasi: 'Validasi', persetujuan: 'Persetujuan', tinjau: 'Tinjau', headstore: 'Head Store', pembayaran: 'Pembayaran' };

interface Dash {
  hari: number;
  semuaCabang: boolean;
  antrean: { id: string; no: string; status: TxStatus; step: string; created_at: string; nama: string; counter: string; cs: string; branch: string; item: number; ditimbang: number }[];
  perHari: { hari: string; transaksi: number; dibeli: number; item: number; berat: number; nilai: number }[];
  perCabang: { id: string; nama: string; transaksi: number; dibeli: number; item: number; berat: number }[];
  posisi: { posisi: PosisiEmas; n: number; berat: number }[];
  penerimaan: Penerimaan[];
  mutasiMasuk: number;
}
interface Penerimaan {
  id: string;
  no: string;
  status: string;
  dari: string;
  ke: string;
  created_at: string;
  dibuat_nama: string;
  diterima_at: string | null;
  diterima_nama: string | null;
  n: number;
  n_diterima: number;
  n_tidak: number;
  berat: number;
  berat_terima: number;
  selisih: number;
}

const singkat = (nama: string) => nama.replace(/^RAJA EMAS\s*-\s*/i, '');
const selisihGram = (g: number) => (Math.abs(g) < 0.0005 ? '0 g' : `${g > 0 ? '+' : '−'}${gram(Math.abs(g))}`);

export function CheckerDashboard({ toast, keMutasi }: { toast: (m: string) => void; keMutasi: (id?: string) => void }) {
  const [hari, setHari] = useState(14);
  const [d, setD] = useState<Dash | null>(null);
  const [txBuka, setTxBuka] = useState<string | null>(null);
  const [hariBuka, setHariBuka] = useState<string | null>(null);
  useEffect(() => {
    const load = () => api<Dash>(`/api/checker/dashboard?hari=${hari}`).then(setD, (e) => toast(e.message));
    load();
    return pollSaatTerlihat(load, 20_000); // the queue moves with the counters
  }, [hari]);
  if (!d) return <div className="card"><div className="body muted">Memuat…</div></div>;
  const pos = (k: PosisiEmas) => d.posisi.find((p) => p.posisi === k);
  return (
    <>
      {txBuka && <DetailTransaksi id={txBuka} tutup={() => setTxBuka(null)} toast={toast} />}
      <div className="chk-stats">
        {(['stok', 'dikirim', 'bermasalah'] as const).map((k) => (
          <div key={k} className={`chk-stat ${k === 'bermasalah' && pos(k)?.n ? 'bad' : ''}`}>
            <span className="muted">{POSISI_LABEL[k]}</span>
            <b>{pos(k)?.n ?? 0} barang</b>
            <span>{gram(pos(k)?.berat ?? 0)}</span>
          </div>
        ))}
        <button className={`chk-stat ${d.mutasiMasuk ? 'live' : ''}`} onClick={() => keMutasi()}>
          <span className="muted">Mutasi masuk menunggu diterima</span>
          <b>{d.mutasiMasuk}</b>
          <span className="chk-buka">Buka mutasi</span>
        </button>
      </div>

      <div className="chk-dua chk-atas">
      <PanelPenerimaan rows={d.penerimaan} hari={d.hari} semuaCabang={d.semuaCabang} buka={keMutasi} />

      <div className="card">
        <header>
          Antrean pemeriksaan <small>transaksi berjalan, urut dari yang paling awal</small>
        </header>
        {!d.antrean.length ? (
          <div className="body muted">Tidak ada transaksi yang sedang berjalan.</div>
        ) : (
          <table className="items stackable">
            <thead>
              <tr>
                <th>#</th>
                <th>Transaksi</th>
                {d.semuaCabang && <th>Cabang</th>}
                <th>Counter · CS</th>
                <th>Tahap</th>
                <th className="num">Item ditimbang</th>
                <th>Mulai</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {d.antrean.map((r, i) => (
                <tr key={r.id} className="chk-klik" onClick={() => setTxBuka(r.id)}>
                  <td data-label="#">{i + 1}</td>
                  <td data-label="Transaksi" className="m-title">
                    <b>{r.no}</b>
                    <div className="muted" style={{ fontSize: 12 }}>{r.nama}</div>
                  </td>
                  {d.semuaCabang && <td data-label="Cabang">{r.branch.replace(/^RAJA EMAS\s*-\s*/i, '')}</td>}
                  <td data-label="Counter · CS">
                    {r.counter} · {r.cs}
                  </td>
                  <td data-label="Tahap">
                    <span className="pill live">{r.status === 'aktif' ? (LANGKAH[r.step] ?? r.step) : STATUS_LABEL[r.status]}</span>
                  </td>
                  <td className="num" data-label="Item ditimbang">
                    {r.ditimbang}/{r.item}
                  </td>
                  <td data-label="Mulai">{jam(r.created_at)}</td>
                  <td>
                    <button className="btn ghost sm">Detail</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      </div>

      <div className="row chk-periode" style={{ marginTop: 16, alignItems: 'center', gap: 8 }}>
        <span>Periode</span>
        {[7, 14, 30].map((n) => (
          <button key={n} className={`chip ${hari === n ? 'on' : ''}`} onClick={() => setHari(n)}>
            {n} hari
          </button>
        ))}
      </div>
      <div className="chk-dua">
        <div className="card">
          <header>
            Pekerjaan per hari <small>klik hari untuk melihat transaksinya</small>
          </header>
          <table className="items">
            <thead>
              <tr>
                <th>Hari</th>
                <th className="num">Transaksi</th>
                <th className="num">Dibeli</th>
                <th className="num">Item</th>
                <th className="num">Berat bersih</th>
                <th className="num">Nilai</th>
              </tr>
            </thead>
            <tbody>
              {d.perHari.map((r) => (
                <tr key={r.hari} className={`chk-klik ${hariBuka === r.hari ? 'sel' : ''}`} onClick={() => setHariBuka(hariBuka === r.hari ? null : r.hari)}>
                  <td>{tgl(r.hari)}</td>
                  <td className="num">{r.transaksi}</td>
                  <td className="num">{r.dibeli}</td>
                  <td className="num">{r.item}</td>
                  <td className="num">{gram(r.berat)}</td>
                  <td className="num">{rupiah(r.nilai)}</td>
                </tr>
              ))}
              {!d.perHari.length && (
                <tr>
                  <td colSpan={6} className="muted">
                    Belum ada transaksi dalam periode ini.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="card">
          <header>Pekerjaan per cabang</header>
          <table className="items">
            <thead>
              <tr>
                <th>Cabang</th>
                <th className="num">Transaksi</th>
                <th className="num">Dibeli</th>
                <th className="num">Item</th>
                <th className="num">Berat bersih</th>
              </tr>
            </thead>
            <tbody>
              {d.perCabang.map((r) => (
                <tr key={r.id}>
                  <td>{r.nama.replace(/^RAJA EMAS\s*-\s*/i, '')}</td>
                  <td className="num">{r.transaksi}</td>
                  <td className="num">{r.dibeli}</td>
                  <td className="num">{r.item}</td>
                  <td className="num">{gram(r.berat)}</td>
                </tr>
              ))}
              {!d.perCabang.length && (
                <tr>
                  <td colSpan={5} className="muted">
                    Belum ada transaksi dalam periode ini.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      {hariBuka && <TransaksiHari hari={hariBuka} semuaCabang={d.semuaCabang} buka={setTxBuka} tutup={() => setHariBuka(null)} toast={toast} />}
    </>
  );
}

interface TxHari {
  id: string;
  no: string;
  status: TxStatus;
  jenis: TxJenis;
  buyback_lm: boolean | null;
  created_at: string;
  nama: string;
  counter: string;
  cs: string;
  branch: string;
  total: number | null;
  invalid_at: string | null;
  item: number;
  berat: number;
}

/** Every transaction of one day, each opening its detail. */
function TransaksiHari({ hari, semuaCabang, buka, tutup, toast }: { hari: string; semuaCabang: boolean; buka: (id: string) => void; tutup: () => void; toast: (m: string) => void }) {
  const [rows, setRows] = useState<TxHari[] | null>(null);
  useEffect(() => {
    setRows(null);
    api<TxHari[]>(`/api/checker/transaksi?hari=${hari}`).then(setRows, (e) => toast(e.message));
  }, [hari]);
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        Transaksi {tgl(hari)}
        <button className="btn ghost sm" style={{ marginLeft: 'auto' }} onClick={tutup}>
          Tutup
        </button>
      </header>
      {!rows ? (
        <div className="body muted">Memuat…</div>
      ) : !rows.length ? (
        <div className="body muted">Tidak ada transaksi.</div>
      ) : (
        <table className="items stackable">
          <thead>
            <tr>
              <th>Transaksi</th>
              {semuaCabang && <th>Cabang</th>}
              <th>Counter · CS</th>
              <th>Status</th>
              <th className="num">Item</th>
              <th className="num">Berat bersih</th>
              <th className="num">Nilai</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="chk-klik" onClick={() => buka(r.id)}>
                <td data-label="Transaksi" className="m-title">
                  <b>{r.no}</b>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {jam(r.created_at)} · {labelJenisTx(r.jenis, r.buyback_lm)} · {r.nama}
                  </div>
                </td>
                {semuaCabang && <td data-label="Cabang">{singkat(r.branch)}</td>}
                <td data-label="Counter · CS">
                  {r.counter} · {r.cs}
                </td>
                <td data-label="Status">
                  <span className={`pill ${r.invalid_at ? 'bad' : ['dibayar', 'lunas'].includes(r.status) ? 'ok' : r.status === 'batal' ? 'bad' : 'live'}`}>
                    {r.invalid_at ? 'Tidak berlaku' : STATUS_LABEL[r.status]}
                  </span>
                </td>
                <td className="num" data-label="Item">{r.item}</td>
                <td className="num" data-label="Berat bersih">{gram(r.berat)}</td>
                <td className="num" data-label="Nilai">{r.total ? rupiah(r.total) : '–'}</td>
                <td>
                  <button className="btn ghost sm">Detail</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

type DItem = Item & { posisi?: PosisiEmas; lokasi?: string };
type DTx = Transaction & { items: DItem[] };

const sumberBerat: Record<string, string> = { rs232: 'kabel timbangan', kamera: 'kamera timbangan', manual: 'diketik' };
const acuanTeks = (p: PhaseData) => {
  const a = p.acuan;
  if (!a || a.sumber === 'rata') return p.xrf.length ? (p.xrf.some((x) => x.setelahBongkar) ? 'rata-rata XRF 2' : 'rata-rata XRF') : null;
  if (a.sumber === 'xrf') {
    const x = p.xrf.find((t) => t.id === a.id);
    return `titik XRF${x?.setelahBongkar ? ' 2' : ''} ${x?.pointNo ?? ''}`.trim();
  }
  if (a.sumber === 'ketik') return `diketik petugas${a.alasan ? ` (${a.alasan})` : ''}`;
  return 'timbangan air';
};

/** A transaction as the Checker needs it: every item with weights, XRF points, water scale, kadar, value and where it is now. */
export function DetailTransaksi({ id, tutup, toast }: { id: string; tutup: () => void; toast: (m: string) => void }) {
  const [tx, setTx] = useState<DTx | null>(null);
  const [lacak, setLacak] = useState<string | null>(null);
  const load = () => api<DTx>(`/api/checker/tx/${id}`).then(setTx, (e) => (toast(e.message), tutup()));
  useEffect(() => {
    load();
  }, [id]);
  const ada = (tx?.items ?? []).length > 0;
  return (
    <>
    <div className="lacak-latar" onClick={tutup}>
      <div className="card lacak chk-detail" onClick={(e) => e.stopPropagation()}>
        <header>
          Detail transaksi {tx && <b>{tx.no}</b>}
          <button className="btn ghost sm" style={{ marginLeft: 'auto' }} onClick={tutup}>
            Tutup
          </button>
        </header>
        {!tx ? (
          <div className="body muted">Memuat…</div>
        ) : (
          <div className="body">
            <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
              <span className={`pill ${tx.invalid ? 'bad' : ['dibayar', 'lunas'].includes(tx.status) ? 'ok' : tx.status === 'batal' ? 'bad' : 'live'}`}>
                {tx.invalid ? 'Tidak berlaku' : STATUS_LABEL[tx.status]}
              </span>
              <span className="pill">{labelJenisTx(tx.jenis, tx.buybackLm)}</span>
            </div>
            <dl className="kv chk-kv">
              <dt>Cabang</dt>
              <dd>{singkat(tx.branch.nama)}</dd>
              <dt>Counter · CS</dt>
              <dd>
                {tx.counter.nama} · {tx.staff.nama}
              </dd>
              <dt>Penjual</dt>
              <dd>{tx.customer.nama}</dd>
              <dt>Dibuat</dt>
              <dd>{jam(tx.createdAt)}</dd>
              {tx.headStore && (
                <>
                  <dt>Validasi Head Store</dt>
                  <dd>
                    {jam(tx.headStore.validatedAt)} · {tx.headStore.by}
                    {tx.headStore.catatan && <div className="muted">{tx.headStore.catatan}</div>}
                  </dd>
                </>
              )}
              {tx.paidAt && (
                <>
                  <dt>Dibayar</dt>
                  <dd>{jam(tx.paidAt)}</dd>
                </>
              )}
              {tx.batal && (
                <>
                  <dt>Batal</dt>
                  <dd>{tx.batal.alasan}</dd>
                </>
              )}
              {tx.jenis !== 'cek' && ada && (
                <>
                  <dt>Total</dt>
                  <dd>
                    <b>{rupiah(totalTx(tx, 'final'))}</b>
                  </dd>
                </>
              )}
            </dl>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap', margin: '10px 0' }}>
              {tx.notaUrl && (
                <a className="btn ghost sm" style={{ textDecoration: 'none' }} href={tx.notaUrl} target="_blank" rel="noreferrer">
                  Nota
                </a>
              )}
              {tx.hasilUrl && (
                <a className="btn ghost sm" style={{ textDecoration: 'none' }} href={tx.hasilUrl} target="_blank" rel="noreferrer">
                  Hasil cek
                </a>
              )}
            </div>
            {!ada && <div className="muted">Belum ada item.</div>}
            {tx.items.map((it) => (
              <DetailItem key={it.id} tx={tx} it={it} lacak={() => setLacak(it.id)} />
            ))}
          </div>
        )}
      </div>
    </div>
    {lacak && <LacakBarang id={lacak} tutup={() => (setLacak(null), load())} toast={toast} />}
    </>
  );
}

function DetailItem({ tx, it, lacak }: { tx: DTx; it: DItem; lacak: () => void }) {
  const p = finalPhase(it);
  const k = kadarAcuan(p);
  const ulang = it.validasi.berat != null;
  const nilai = tx.jenis !== 'cek' ? nilaiPhase(tx, it, p) : null;
  const foto = [
    p.foto && { url: p.foto, ket: 'Foto barang' },
    p.beratFoto && { url: p.beratFoto, ket: 'Layar timbangan' },
    ...p.xrf.filter((x) => x.fotoUrl).map((x) => ({ url: x.fotoUrl!, ket: `XRF${x.setelahBongkar ? ' 2' : ''} titik ${x.pointNo}` })),
  ].filter(Boolean) as { url: string; ket: string }[];
  return (
    <section className="chk-item">
      <div className="chk-item-kepala">
        <div>
          <b>
            {it.no}. {it.nama}
          </b>
          <div className="muted" style={{ fontSize: 13 }}>
            {it.jenis}
            {it.produkLm ? ` · ${it.produkLm}` : ''} · {it.kondisi}
          </div>
          {(it.parts ?? []).map((pt, i) => (
            <div key={pt.id} className="muted" style={{ fontSize: 12 }}>
              ↳ {subNo(it.no, i)} {pt.nama}
              {pt.berat != null ? ` · ${gram(pt.berat)}` : ''}
            </div>
          ))}
        </div>
        <div style={{ textAlign: 'right' }}>
          {it.kodeBarang && <b className="kode-barang">{it.kodeBarang}</b>}
          {it.posisi && (
            <div>
              <button className="link-btn" onClick={lacak} title="Lacak barang">
                {POSISI_LABEL[it.posisi]}
                {it.lokasi && it.lokasi !== tx.branch.nama ? ` · ${singkat(it.lokasi)}` : ''}
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="chk-angka">
        <div>
          <span>Berat kotor</span>
          <b>{gram(p.berat)}</b>
          <small>
            {ulang ? `awal ${gram(it.awal.berat)} · ditimbang ulang` : p.beratSumber ? sumberBerat[p.beratSumber] : ''}
          </small>
        </div>
        <div>
          <span>Non emas</span>
          <b>{gram(p.nonEmas || 0)}</b>
        </div>
        <div>
          <span>Berat bersih</span>
          <b>{gram(beratBersih(p))}</b>
        </div>
        <div>
          <span>Kadar</span>
          <b>{persen(k)}</b>
          <small>{acuanTeks(p) ?? ''}</small>
        </div>
        <div>
          <span>Karat · SNI</span>
          <b>{k != null ? `${hargaItem(tx, it, p).kelas ?? `${karat(k)}K`}` : '–'}</b>
          <small>{k != null ? `SNI ${teksSni(k)}` : ''}</small>
        </div>
        {tx.jenis !== 'cek' && (
          <div>
            <span>Nilai</span>
            <b>{nilai != null ? rupiah(nilai) : '–'}</b>
          </div>
        )}
      </div>
      {p.xrf.length > 0 && (
        <div className="chk-xrf">
          <span className="muted">
            XRF ({p.xrf.length} titik, rata-rata{p.xrf.some((x) => x.setelahBongkar) ? ' XRF 2' : ''} {persen(kadar(p))}):
          </span>{' '}
          {p.xrf.map((x, i) => (
            <span key={x.id} className="chk-titik">
              {x.setelahBongkar && !p.xrf[i - 1]?.setelahBongkar && <b>XRF 2: </b>}#{x.pointNo} {persen(x.au)}
              {x.pdfUrl && (
                <a href={x.pdfUrl} target="_blank" rel="noreferrer" title="PDF TrueX">
                  {' '}
                  PDF
                </a>
              )}
            </span>
          ))}
        </div>
      )}
      {(p.airs ?? []).length > 0 && (
        <div className="chk-xrf">
          <span className="muted">Timbangan air:</span>{' '}
          {p.airs!.map((a) => (
            <span key={a.id} className="chk-titik">
              {persen(a.kadar)}
              {a.densitas != null ? ` · ${a.densitas.toLocaleString('id-ID', { maximumFractionDigits: 3 })} g/cm³` : ''}
            </span>
          ))}
        </div>
      )}
      {(foto.length > 0 || it.reportUrl) && (
        <div className="chk-foto">
          {foto.map((f) => (
            <a key={f.url} href={f.url} target="_blank" rel="noreferrer" title={f.ket}>
              <img src={f.url} alt={f.ket} loading="lazy" />
              <small>{f.ket}</small>
            </a>
          ))}
          {it.reportUrl && (
            <a className="btn ghost sm" style={{ textDecoration: 'none', alignSelf: 'center' }} href={laporanPdfUrl(it.reportUrl)} target="_blank" rel="noreferrer">
              Laporan uji XRF
            </a>
          )}
        </div>
      )}
    </section>
  );
}

function PanelPenerimaan({ rows, hari, semuaCabang, buka }: { rows: Penerimaan[]; hari: number; semuaCabang: boolean; buka: (id: string) => void }) {
  const selesai = rows.filter((r) => r.status !== 'dikirim');
  const menunggu = rows.length - selesai.length;
  const jumlah = (f: (r: Penerimaan) => number) => selesai.reduce((a, r) => a + f(r), 0);
  const selisih = jumlah((r) => r.selisih);
  const tidak = jumlah((r) => r.n_tidak);
  return (
    <div className="card">
      <header>
        Penerimaan mutasi <small>surat yang menunggu diterima, dan yang diterima dalam {hari} hari terakhir</small>
      </header>
      {!rows.length ? (
        <div className="body muted">Tidak ada mutasi masuk dalam periode ini.</div>
      ) : (
        <>
          <div className="chk-terima-ringkas">
            <span>
              <b>{menunggu}</b> menunggu diterima
            </span>
            <span>
              <b>{selesai.length}</b> surat diterima · {jumlah((r) => r.n_diterima)} barang · {gram(jumlah((r) => r.berat_terima))}
            </span>
            <span className={Math.abs(selisih) >= 0.0005 ? 'warn' : ''}>
              Selisih timbang ulang <b>{selisihGram(selisih)}</b>
            </span>
            <span className={tidak ? 'bad' : ''}>
              <b>{tidak}</b> barang tidak datang
            </span>
          </div>
          <table className="items stackable">
            <thead>
              <tr>
                <th>No. surat</th>
                <th>{semuaCabang ? 'Dari → Ke' : 'Dari'}</th>
                <th className="num">Barang</th>
                <th className="num">Berat kirim</th>
                <th className="num">Berat terima</th>
                <th className="num">Selisih</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const tunggu = r.status === 'dikirim';
                return (
                  <tr key={r.id}>
                    <td data-label="No. surat" className="m-title">
                      <b>{r.no}</b>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {tunggu ? `dikirim ${jam(r.created_at)} · ${r.dibuat_nama}` : `diterima ${jam(r.diterima_at!)} · ${r.diterima_nama ?? ''}`}
                      </div>
                    </td>
                    <td data-label={semuaCabang ? 'Dari → Ke' : 'Dari'}>
                      {singkat(r.dari)}
                      {semuaCabang && <> → {singkat(r.ke)}</>}
                    </td>
                    <td className="num" data-label="Barang">
                      {tunggu ? r.n : `${r.n_diterima}/${r.n}`}
                      {r.n_tidak > 0 && <div className="chk-tidak">{r.n_tidak} tidak datang</div>}
                    </td>
                    <td className="num" data-label="Berat kirim">{gram(r.berat)}</td>
                    <td className="num" data-label="Berat terima">{tunggu ? '–' : gram(r.berat_terima)}</td>
                    <td className="num" data-label="Selisih">
                      {tunggu ? '–' : <span className={Math.abs(r.selisih) >= 0.0005 ? 'chk-selisih' : 'muted'}>{selisihGram(r.selisih)}</span>}
                    </td>
                    <td data-label="Status">
                      <span className={`pill ${r.status === 'diterima' ? 'ok' : tunggu ? 'live' : 'bad'}`}>{MUTASI_STATUS_LABEL[r.status] ?? r.status}</span>
                    </td>
                    <td>
                      <button className={`btn sm ${tunggu ? 'gold' : 'ghost'}`} onClick={() => buka(r.id)}>
                        {tunggu ? 'Terima' : 'Buka'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

interface MutasiRow {
  id: string;
  no: string;
  status: string;
  dari: string;
  ke: string;
  created_at: string;
  dibuat_nama: string;
  diterima_nama: string | null;
  n: number;
  n_diterima: number;
  berat: number;
  keluar: boolean;
  masuk: boolean;
  url: string;
}
interface Stok {
  id: string;
  kode: string;
  no: number;
  jenis: string;
  nama: string;
  tx_no: string;
  tanggal: string;
  berat: number | null;
  kadar: number | null;
  tidak_berlaku: boolean;
}

export function CheckerMutasi({ toast, onLacak, awal }: { toast: (m: string) => void; onLacak: (itemId: string) => void; awal?: string | null }) {
  const [arah, setArah] = useState('');
  const [rows, setRows] = useState<MutasiRow[] | null>(null);
  const [buka, setBuka] = useState<string | null>(awal ?? null);
  const [buat, setBuat] = useState(false);
  const load = () => api<MutasiRow[]>(`/api/mutasi?arah=${arah}`).then(setRows, (e) => toast(e.message));
  useEffect(() => {
    load();
  }, [arah]);
  if (buat) return <BuatMutasi toast={toast} selesai={(id) => (setBuat(false), id && setBuka(id), load())} />;
  if (buka) return <DetailMutasi id={buka} toast={toast} onLacak={onLacak} tutup={() => (setBuka(null), load())} />;
  return (
    <>
      <div className="row" style={{ gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        {[
          ['', 'Semua'],
          ['masuk', 'Masuk'],
          ['keluar', 'Keluar'],
        ].map(([k, l]) => (
          <button key={k} className={`chip ${arah === k ? 'on' : ''}`} onClick={() => setArah(k)}>
            {l}
          </button>
        ))}
        <span className="grow" />
        <button className="btn gold chk-cetak" onClick={() => setBuat(true)}>
          + Buat surat mutasi
        </button>
      </div>
      <div className="card">
        {!rows ? (
          <div className="body muted">Memuat…</div>
        ) : !rows.length ? (
          <div className="body muted">Belum ada surat mutasi.</div>
        ) : (
          <table className="items stackable">
            <thead>
              <tr>
                <th>No. surat</th>
                <th>Dari → Ke</th>
                <th className="num">Barang</th>
                <th className="num">Berat</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td data-label="No. surat" className="m-title">
                    <b>{r.no}</b>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {fmtDate(r.created_at)} · {r.dibuat_nama}
                    </div>
                  </td>
                  <td data-label="Dari → Ke">
                    {r.dari.replace(/^RAJA EMAS\s*-\s*/i, '')} → {r.ke.replace(/^RAJA EMAS\s*-\s*/i, '')}
                    {r.masuk && <span className="pill live" style={{ marginLeft: 6 }}>masuk</span>}
                  </td>
                  <td className="num" data-label="Barang">
                    {r.status === 'dikirim' || r.status === 'batal' ? r.n : `${r.n_diterima}/${r.n}`}
                  </td>
                  <td className="num" data-label="Berat">{gram(r.berat)}</td>
                  <td data-label="Status">
                    <span className={`pill ${r.status === 'diterima' ? 'ok' : r.status === 'dikirim' ? 'live' : 'bad'}`}>{MUTASI_STATUS_LABEL[r.status] ?? r.status}</span>
                  </td>
                  <td>
                    <button className="btn ghost sm" onClick={() => setBuka(r.id)}>
                      {r.masuk && r.status === 'dikirim' ? 'Terima' : 'Buka'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

interface Tujuan {
  id: string;
  kode: string;
  nama: string;
  kota: string | null;
  gudang: boolean;
}

/** Destination of a surat mutasi: type to search (name, code, city); Gudang always on top. */
function PilihTujuan({ daftar, value, onChange }: { daftar: Tujuan[]; value: string; onChange: (id: string) => void }) {
  const [teks, setTeks] = useState('');
  const [buka, setBuka] = useState(false);
  const [aktif, setAktif] = useState(0);
  const dipilih = daftar.find((c) => c.id === value);
  const k = teks.trim().toLowerCase();
  const hasil = daftar.filter((c) => !k || `${c.nama} ${c.kode} ${c.kota ?? ''} ${c.gudang ? 'gudang' : ''}`.toLowerCase().includes(k)).slice(0, 60);
  const pilih = (c: Tujuan) => {
    onChange(c.id);
    setTeks('');
    setBuka(false);
  };
  const label = (c: Tujuan) => c.nama.replace(/^RAJA EMAS\s*-\s*/i, '');
  return (
    <div className="pilih-tujuan">
      <input
        className="in"
        role="combobox"
        aria-expanded={buka}
        aria-label="Tujuan mutasi"
        placeholder={dipilih ? `Tujuan: ${label(dipilih)}` : 'Cari tujuan: Gudang, nama, kode, atau kota cabang…'}
        value={buka ? teks : dipilih ? `Tujuan: ${label(dipilih)}` : teks}
        onFocus={() => (setBuka(true), setAktif(0))}
        onBlur={() => setTimeout(() => setBuka(false), 150)}
        onChange={(e) => (setTeks(e.target.value), setBuka(true), setAktif(0))}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') (e.preventDefault(), setAktif((a) => Math.min(a + 1, hasil.length - 1)));
          else if (e.key === 'ArrowUp') (e.preventDefault(), setAktif((a) => Math.max(a - 1, 0)));
          else if (e.key === 'Enter' && hasil[aktif]) (e.preventDefault(), pilih(hasil[aktif]));
          else if (e.key === 'Escape') setBuka(false);
        }}
      />
      {buka && (
        <ul className="pilih-tujuan-daftar" role="listbox">
          {hasil.length ? (
            hasil.map((c, i) => (
              <li
                key={c.id}
                role="option"
                aria-selected={c.id === value}
                className={`${i === aktif ? 'aktif' : ''} ${c.gudang ? 'gudang' : ''}`}
                onMouseDown={(e) => (e.preventDefault(), pilih(c))}
                onMouseEnter={() => setAktif(i)}
              >
                {c.gudang && <span className="material-symbols-rounded">warehouse</span>}
                <b>{label(c)}</b>
                <small className="muted">{c.gudang ? 'Gudang' : [c.kode, c.kota].filter(Boolean).join(' · ')}</small>
              </li>
            ))
          ) : (
            <li className="muted kosong">Tidak ada cabang yang cocok</li>
          )}
        </ul>
      )}
    </div>
  );
}

function BuatMutasi({ toast, selesai }: { toast: (m: string) => void; selesai: (id?: string) => void }) {
  const [stok, setStok] = useState<Stok[] | null>(null);
  const [cabang, setCabang] = useState<Tujuan[]>([]);
  const [ke, setKe] = useState('');
  const [pilih, setPilih] = useState<Set<string>>(new Set());
  const [catatan, setCatatan] = useState('');
  const [cari, setCari] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<Stok[]>('/api/mutasi/stok').then(setStok, (e) => toast(e.message));
    api<typeof cabang>('/api/mutasi/cabang').then(setCabang, () => {});
  }, []);
  const k = cari.trim().toLowerCase();
  const tampil = (stok ?? []).filter((r) => !k || `${r.kode} ${r.tx_no} ${r.nama} ${r.jenis}`.toLowerCase().includes(k));
  const dipilih = (stok ?? []).filter((r) => pilih.has(r.id));
  const kirim = async () => {
    setBusy(true);
    try {
      const m = await api<{ id: string; no: string }>('/api/mutasi', { body: { ke, itemIds: [...pilih], catatan } });
      toast(`Surat mutasi ${m.no} dibuat`);
      selesai(m.id);
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <header>
        Buat surat mutasi <small>barang di stok cabang ini dikirim ke gudang atau cabang lain</small>
      </header>
      <div className="body">
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <PilihTujuan daftar={cabang} value={ke} onChange={setKe} />
          <input className="in" style={{ maxWidth: 260 }} placeholder="Cari kode / transaksi / nama" value={cari} onChange={(e) => setCari(e.target.value)} />
          <span className="muted">
            {dipilih.length} barang · {gram(dipilih.reduce((a, r) => a + (r.berat ?? 0), 0))}
          </span>
        </div>
        {!stok ? (
          <p className="muted">Memuat stok…</p>
        ) : !stok.length ? (
          <p className="muted">Tidak ada barang di stok cabang ini (barang masuk stok setelah transaksinya dibayar).</p>
        ) : (
          <table className="items stackable" style={{ marginTop: 10 }}>
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label="Pilih semua"
                    checked={tampil.length > 0 && tampil.every((r) => pilih.has(r.id))}
                    onChange={(e) => setPilih(e.target.checked ? new Set([...pilih, ...tampil.map((r) => r.id)]) : new Set([...pilih].filter((x) => !tampil.some((r) => r.id === x))))}
                  />
                </th>
                <th>Kode barang</th>
                <th>Barang</th>
                <th>Transaksi</th>
                <th className="num">Berat bersih</th>
                <th className="num">Kadar</th>
              </tr>
            </thead>
            <tbody>
              {tampil.map((r) => (
                <tr key={r.id} className={pilih.has(r.id) ? 'sel' : ''}>
                  <td>
                    <input
                      type="checkbox"
                      checked={pilih.has(r.id)}
                      onChange={() => setPilih((p) => (p.has(r.id) ? new Set([...p].filter((x) => x !== r.id)) : new Set([...p, r.id])))}
                      aria-label={`Pilih ${r.kode}`}
                    />
                  </td>
                  <td data-label="Kode barang">
                    <b className="kode-barang">{r.kode}</b>
                    {r.tidak_berlaku && <span className="pill bad" style={{ marginLeft: 6 }}>Tidak berlaku</span>}
                  </td>
                  <td data-label="Barang">
                    {r.jenis} · {r.nama}
                  </td>
                  <td data-label="Transaksi">
                    {r.tx_no}
                    <div className="muted" style={{ fontSize: 12 }}>{fmtDate(r.tanggal)}</div>
                  </td>
                  <td className="num" data-label="Berat bersih">{gram(r.berat)}</td>
                  <td className="num" data-label="Kadar">
                    {persen(r.kadar)}
                    {r.kadar != null && <div className="muted" style={{ fontSize: 12 }}>SNI {teksSni(r.kadar)}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <textarea className="in" rows={2} style={{ marginTop: 10 }} placeholder="Catatan (opsional), mis. dikirim lewat kurir internal" value={catatan} onChange={(e) => setCatatan(e.target.value)} />
        <div className="row" style={{ gap: 8, marginTop: 10 }}>
          <button className="btn gold" disabled={busy || !ke || !pilih.size} onClick={kirim}>
            Terbitkan surat mutasi ({pilih.size} barang)
          </button>
          <button className="btn ghost" onClick={() => selesai()}>
            Batal
          </button>
        </div>
      </div>
    </div>
  );
}

function DetailMutasi({ id, toast, onLacak, tutup }: { id: string; toast: (m: string) => void; onLacak: (itemId: string) => void; tutup: () => void }) {
  const [m, setM] = useState<(MutasiDoc & { dari_branch_id: string; ke_branch_id: string }) | null>(null);
  const [me, setMe] = useState<{ staff: { role: string }; branch: { id: string } } | null>(null);
  const [isian, setIsian] = useState<Record<string, { diterima: boolean; berat: string; catatan: string }>>({});
  const [catatan, setCatatan] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () =>
    api<NonNullable<typeof m>>(`/api/mutasi/${id}`).then((x) => {
      setM(x);
      setIsian(Object.fromEntries(x.items.map((it) => [it.item_id!, { diterima: true, berat: '', catatan: '' }])));
    }, (e) => toast(e.message));
  useEffect(() => {
    load();
    api('/api/me').then(setMe, () => {});
  }, [id]);
  if (!m) return <div className="card"><div className="body muted">Memuat…</div></div>;
  const pusat = me?.staff.role === 'superadmin';
  const bisaTerima = m.status === 'dikirim' && (pusat || me?.branch.id === m.ke_branch_id);
  const bisaBatal = m.status === 'dikirim' && (pusat || me?.branch.id === m.dari_branch_id);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast(ok);
      await load();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="row noprint" style={{ gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <button className="btn ghost" onClick={tutup}>
          ← Daftar mutasi
        </button>
        <a className="btn ghost" href={`${m.url}?print=1`} target="_blank" rel="noreferrer">
          <span className="ms" aria-hidden>print</span> Cetak surat
        </a>
        {bisaBatal && (
          <button
            className="btn ghost"
            disabled={busy}
            onClick={() => {
              const alasan = prompt('Alasan membatalkan mutasi ini? Barang kembali ke stok cabang pengirim.');
              if (alasan) run(() => api(`/api/mutasi/${id}/batal`, { body: { alasan } }), 'Mutasi dibatalkan');
            }}
          >
            Batalkan mutasi
          </button>
        )}
      </div>
      {bisaTerima && (
        <div className="card" style={{ marginBottom: 16 }}>
          <header>
            Terima barang <small>periksa setiap barang; timbang ulang bila perlu</small>
          </header>
          <table className="items stackable">
            <thead>
              <tr>
                <th>Kode barang</th>
                <th className="num">Berat dikirim</th>
                <th>Diterima?</th>
                <th>Berat terima (g)</th>
                <th>Catatan</th>
              </tr>
            </thead>
            <tbody>
              {m.items.map((it) => {
                const v = isian[it.item_id!];
                const ubah = (p: Partial<typeof v>) => setIsian({ ...isian, [it.item_id!]: { ...v, ...p } });
                return (
                  <tr key={it.kode}>
                    <td data-label="Kode barang">
                      <b>{it.kode}</b>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {it.jenis} · {it.nama}
                      </div>
                    </td>
                    <td className="num" data-label="Berat dikirim">{gram(it.berat)}</td>
                    <td data-label="Diterima?">
                      <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input type="checkbox" checked={v?.diterima ?? true} onChange={(e) => ubah({ diterima: e.target.checked })} /> {v?.diterima ? 'Ya' : 'Tidak'}
                      </label>
                    </td>
                    <td data-label="Berat terima">
                      <input className="in" style={{ maxWidth: 110 }} inputMode="decimal" placeholder="opsional" value={v?.berat ?? ''} onChange={(e) => ubah({ berat: e.target.value })} />
                    </td>
                    <td data-label="Catatan">
                      <input className="in" placeholder={v?.diterima ? 'opsional' : 'wajib: alasan'} value={v?.catatan ?? ''} onChange={(e) => ubah({ catatan: e.target.value })} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="body">
            <input className="in" placeholder="Catatan penerimaan (opsional)" value={catatan} onChange={(e) => setCatatan(e.target.value)} />
            <button
              className="btn gold"
              style={{ marginTop: 10 }}
              disabled={busy}
              onClick={() =>
                run(
                  () =>
                    api(`/api/mutasi/${id}/terima`, {
                      body: {
                        catatan,
                        items: m.items.map((it) => {
                          const v = isian[it.item_id!];
                          const b = Number(String(v.berat).replace(',', '.'));
                          return { id: it.item_id, diterima: v.diterima, berat: v.berat.trim() ? b : null, catatan: v.catatan };
                        }),
                      },
                    }),
                  'Penerimaan mutasi dicatat',
                )
              }
            >
              Simpan penerimaan
            </button>
          </div>
        </div>
      )}
      <SuratMutasiIsi m={m} />
      <div className="card noprint" style={{ marginTop: 16 }}>
        <header>Lacak barang</header>
        <div className="body" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {m.items.map((it) => (
            <button key={it.kode} className="btn ghost sm" onClick={() => onLacak(it.item_id!)}>
              {it.kode}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

interface Lacak {
  id: string;
  kode: string;
  jenis: string;
  nama: string;
  txNo: string;
  posisi: PosisiEmas;
  lokasi: string;
  berat: number | null;
  kadar: number | null;
  riwayat: { at: string; judul: string; ket?: string | null; cabang?: string | null; url?: string }[];
}

/** One item's journey, from the counter to where it is now; staff of its current branch can record its fate. */
export function LacakBarang({ id, tutup, toast }: { id: string; tutup: () => void; toast: (m: string) => void }) {
  const [d, setD] = useState<Lacak | null>(null);
  const load = () => api<Lacak>(`/api/items/${id}/lacak`).then(setD, (e) => (toast(e.message), tutup()));
  useEffect(() => {
    load();
  }, [id]);
  const ubah = (posisi: string, tanya: string) => {
    const catatan = prompt(tanya);
    if (catatan) api(`/api/items/${id}/posisi`, { body: { posisi, catatan } }).then(() => (toast('Posisi barang dicatat'), load()), (e) => toast(e.message));
  };
  return (
    <div className="lacak-latar" onClick={tutup}>
      <div className="card lacak" onClick={(e) => e.stopPropagation()}>
        <header>
          Lacak barang {d && <b className="kode-barang">{d.kode}</b>}
          <button className="btn ghost sm" style={{ marginLeft: 'auto' }} onClick={tutup}>
            Tutup
          </button>
        </header>
        {!d ? (
          <div className="body muted">Memuat…</div>
        ) : (
          <div className="body">
            <div style={{ marginBottom: 10 }}>
              <b>
                {d.jenis} · {d.nama}
              </b>{' '}
              <span className="muted">
                {d.txNo} · {gram(d.berat)} · {persen(d.kadar)}
                {d.kadar != null && ` · SNI ${teksSni(d.kadar)}`}
              </span>
            </div>
            <div className={`pill ${d.posisi === 'stok' ? 'ok' : d.posisi === 'bermasalah' ? 'bad' : 'live'}`}>
              {POSISI_LABEL[d.posisi]} · {d.lokasi.replace(/^RAJA EMAS\s*-\s*/i, '')}
            </div>
            <ol className="lacak-garis">
              {d.riwayat.map((e, i) => (
                <li key={i}>
                  <b>{POSISI_LABEL[e.judul as PosisiEmas] ?? e.judul}</b>
                  <span className="muted">
                    {' '}
                    · {jam(e.at)}
                    {e.cabang && ` · ${e.cabang.replace(/^RAJA EMAS\s*-\s*/i, '')}`}
                  </span>
                  {e.ket && <div style={{ fontSize: 13 }}>{e.ket}</div>}
                  {e.url && (
                    <a href={e.url} target="_blank" rel="noreferrer" style={{ fontSize: 13 }}>
                      Buka surat mutasi
                    </a>
                  )}
                </li>
              ))}
            </ol>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {d.posisi === 'stok' && (
                <>
                  <button className="btn ghost sm" onClick={() => ubah('dilebur', 'Keterangan peleburan (mis. batch / tempat lebur)?')}>
                    Tandai dilebur
                  </button>
                  <button className="btn ghost sm" onClick={() => ubah('dijual', 'Keterangan penjualan (mis. dijual ke / no. nota)?')}>
                    Tandai dijual
                  </button>
                  <button className="btn ghost sm" onClick={() => ubah('bermasalah', 'Apa masalahnya (mis. tidak ditemukan di brankas)?')}>
                    Tandai bermasalah
                  </button>
                </>
              )}
              {d.posisi === 'bermasalah' && (
                <button className="btn ghost sm" onClick={() => ubah('stok', 'Keterangan (mis. ditemukan di brankas)?')}>
                  Kembalikan ke stok
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
