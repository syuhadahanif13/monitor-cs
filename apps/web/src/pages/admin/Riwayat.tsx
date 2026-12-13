import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import AdminLinks from './AdminLinks';
import { GOOGLE_REVIEW_LABEL, JENIS_TX_LABEL, STATUS_LABEL, hasNota, rupiah, stepLabel, teksPembatalan, type GoogleReview, type TxJenis, type TxStatus } from '@rajaemas/shared';
import { api, getToken } from '../../api';
import BranchSwitch from '../../components/BranchSwitch';
import { FotoBesar, TopBar } from '../../components/ui';
import { fotoBukti } from '../../components/deviceCam';

interface Row {
  id: string;
  no: string;
  status: TxStatus;
  demo?: boolean;
  rating: number | null;
  step: string;
  nama: string;
  hp: string | null;
  wa_sent_at: string | null;
  total: number | null;
  created_at: string;
  staff: string;
  notaUrl: string;
  hasilUrl: string | null;
  jenis: TxJenis;
  batal_kode: string | null;
  batal_alasan: string | null;
  batal_catatan: string | null;
  batal_oleh: string | null;
  invalid_at: string | null;
  invalid_alasan: string | null;
  branch: string;
  foto_mentah: number;
  foto_tablet: number;
  /** the ID photo (KTP / SIM / paspor) taken at the start is kept */
  ada_ktp: boolean;
  google_review: GoogleReview;
  googleReviewBuktiUrl?: string | null;
  documents: { kind: string; no: string; url: string }[];
  xrf: { no: number; nama: string; url: string }[];
}

const OLEH: Record<string, string> = { pelanggan: 'Pelanggan', petugas: 'Petugas', head_store: 'Head Store' };

interface FotoMentah {
  id: string;
  jenis: 'emas' | 'identitas';
  phase: string | null;
  item_no: number | null;
  bytes: number;
  created_at: string;
  oleh: string | null;
  url: string;
}

/** Raw device-camera photos of a transaction: private, so opened with the login (fetch → blob). */
function FotoAsli({ txId, n }: { txId: string; n: number }) {
  const [list, setList] = useState<FotoMentah[] | null>(null);
  const [err, setErr] = useState('');
  const buka = async (f: FotoMentah) => {
    const w = window.open('', '_blank');
    try {
      const r = await fetch(f.url, { headers: { authorization: `Bearer ${getToken()}` } });
      if (!r.ok) throw new Error('Foto tidak bisa dibuka');
      const url = URL.createObjectURL(await r.blob());
      if (w) w.location.href = url;
      else window.location.href = url;
    } catch (e: any) {
      w?.close();
      setErr(e.message);
    }
  };
  if (!list)
    return (
      <button className="btn ghost sm" onClick={() => api<FotoMentah[]>(`/api/tx/${txId}/foto-mentah`).then(setList, (e) => setErr(e.message))}>
        Foto asli ({n})
      </button>
    );
  return (
    <div className="foto-asli">
      {list.map((f) => (
        <button key={f.id} className="btn ghost sm" title={`${(f.bytes / 1024 / 1024).toLocaleString('id-ID', { maximumFractionDigits: 1 })} MB · ${f.oleh ?? ''} · ${new Date(f.created_at).toLocaleString('id-ID')}`} onClick={() => buka(f)}>
          {f.jenis === 'identitas' ? 'Asli identitas' : `Asli emas ${f.item_no ?? ''}${f.phase === 'validasi' ? ' (validasi)' : ''}`}
        </button>
      ))}
      {err && <span className="muted" style={{ fontSize: 12 }}>{err}</span>}
    </div>
  );
}

/** The ID photo kept with the transaction: private, so opened with the login (fetch → blob). */
function LihatKtp({ txId }: { txId: string }) {
  const [err, setErr] = useState('');
  const buka = async () => {
    const w = window.open('', '_blank');
    try {
      const r = await fetch(`/api/tx/${txId}/ktp`, { headers: { authorization: `Bearer ${getToken()}` } });
      if (!r.ok) throw new Error('Foto identitas tidak bisa dibuka');
      const url = URL.createObjectURL(await r.blob());
      if (w) w.location.href = url;
      else window.location.href = url;
    } catch (e: any) {
      w?.close();
      setErr(e.message);
    }
  };
  return (
    <button className="btn ghost sm" onClick={buka} title={err || 'Foto KTP / SIM / paspor pelanggan'}>
      Foto identitas{err && ' · gagal'}
    </button>
  );
}

interface FotoTabletRow {
  id: string;
  tahap: string;
  created_at: string;
  url: string;
}

/** Front-camera photos from the customer tablet, one per step (admin only; private, fetched with the login). */
function FotoTablet({ txId, n, jenis }: { txId: string; n: number; jenis: TxJenis }) {
  const [list, setList] = useState<(FotoTabletRow & { blob?: string })[] | null>(null);
  const [besar, setBesar] = useState<string | null>(null);
  const tutupBesar = useCallback(() => setBesar(null), []);
  const [err, setErr] = useState('');
  useEffect(() => () => list?.forEach((f) => f.blob && URL.revokeObjectURL(f.blob)), [list]);
  const muat = async () => {
    try {
      const rows = await api<FotoTabletRow[]>(`/api/tx/${txId}/foto-tablet`);
      const isi = await Promise.all(
        rows.map(async (f) => {
          const r = await fetch(f.url, { headers: { authorization: `Bearer ${getToken()}` } });
          return { ...f, blob: r.ok ? URL.createObjectURL(await r.blob()) : undefined };
        }),
      );
      setList(isi);
    } catch (e: any) {
      setErr(e.message);
    }
  };
  const label = (t: string) => {
    const [step, status] = t.split(':');
    return stepLabel(step, jenis) + (status ? ` · ${STATUS_LABEL[status as keyof typeof STATUS_LABEL] ?? status}` : '');
  };
  if (!list)
    return (
      <button className="btn ghost sm" onClick={muat}>
        Foto tablet ({n}){err && ` · ${err}`}
      </button>
    );
  return (
    <div className="foto-tablet">
      {list.map((f) => (
        <button key={f.id} className="foto-tablet-kotak" onClick={() => f.blob && setBesar(f.blob)} title={new Date(f.created_at).toLocaleString('id-ID')}>
          {f.blob ? <img src={f.blob} alt={label(f.tahap)} /> : <span className="muted">gagal</span>}
          <small>{label(f.tahap)}</small>
          <small className="muted">{new Date(f.created_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</small>
        </button>
      ))}
      {besar && <FotoBesar src={besar} alt="Foto tablet" onClose={tutupBesar} />}
    </div>
  );
}

/** Sends the closing message (nota and every document) over WhatsApp. Admin and admin pusat may send it to another
 *  number, e.g. to check the message; CS only to the customer's number. */
function KirimWa({ r, bebas }: { r: Row; bebas: boolean }) {
  const [buka, setBuka] = useState(false);
  const [nomor, setNomor] = useState(r.hp ?? '');
  const [busy, setBusy] = useState(false);
  const [hasil, setHasil] = useState<string | null>(null);
  const kirim = async () => {
    setBusy(true);
    setHasil(null);
    try {
      const x = await api<{ to: string }>(`/api/tx/${r.id}/whatsapp`, { body: { to: bebas ? nomor.trim() : undefined } });
      setHasil(`Terkirim ke +${x.to}`);
    } catch (e: any) {
      setHasil(e.message);
    } finally {
      setBusy(false);
    }
  };
  if (!buka)
    return (
      <button className="btn ghost sm" onClick={() => setBuka(true)} title={r.wa_sent_at ? `Terakhir dikirim ${new Date(r.wa_sent_at).toLocaleString('id-ID')}` : 'Belum pernah dikirim'}>
        Kirim WhatsApp{r.wa_sent_at ? ' ✓' : ''}
      </button>
    );
  return (
    <div className="kirim-wa">
      <input
        className="in in-kecil"
        type="tel"
        inputMode="tel"
        value={nomor}
        readOnly={!bebas}
        onChange={(e) => setNomor(e.target.value)}
        placeholder="08… atau +62…"
        aria-label="Nomor WhatsApp tujuan"
        title={bebas ? 'Nomor pelanggan; ganti untuk mengirim ke nomor lain (tidak menandai pelanggan sudah dikirimi)' : 'Nomor HP pelanggan'}
      />
      <button className="btn sm" disabled={busy || !nomor.trim()} onClick={kirim}>
        {busy ? 'Mengirim…' : 'Kirim'}
      </button>
      <button className="btn ghost sm" disabled={busy} onClick={() => (setBuka(false), setHasil(null), setNomor(r.hp ?? ''))}>
        Tutup
      </button>
      {hasil && <div className="muted kirim-wa-hasil">{hasil}</div>}
    </div>
  );
}

const STATUS_FILTER: { key: string; label: string }[] = [
  { key: '', label: 'Semua status' },
  { key: 'aktif', label: STATUS_LABEL.aktif },
  { key: 'menunggu_validasi', label: STATUS_LABEL.menunggu_validasi },
  { key: 'menunggu_pembayaran', label: STATUS_LABEL.menunggu_pembayaran },
  { key: 'lunas', label: STATUS_LABEL.lunas },
  { key: 'dicek', label: STATUS_LABEL.dicek },
  { key: 'batal', label: STATUS_LABEL.batal },
  { key: 'tidak_berlaku', label: 'Tidak berlaku (diinvalidasi)' },
];
const SUB: Record<string, string> = {
  finance: 'Transaksi semua cabang dalam cakupan akun finance ini',
  superadmin: 'Transaksi semua cabang dan semua petugas',
  headstore: 'Semua transaksi cabang ini',
  checker: 'Semua transaksi cabang ini',
};

export default function Riwayat() {
  const nav = useNavigate();
  const [rows, setRows] = useState<Row[]>([]);
  const [habis, setHabis] = useState(false);
  const [memuat, setMemuat] = useState(false);
  const [cari, setCari] = useState('');
  const [status, setStatus] = useState('');
  const [branch, setBranch] = useState('');
  const [petugas, setPetugas] = useState('');
  const [jenis, setJenis] = useState('');
  const [dari, setDari] = useState('');
  const [sampai, setSampai] = useState('');
  const [branches, setBranches] = useState<{ id: string; nama: string }[]>([]);
  const [staffList, setStaffList] = useState<{ id: string; nama: string; role: string; active: boolean; branchId: string }[]>([]);
  const [me, setMe] = useState<{ staff: { role: string; nama?: string }; branch: { nama: string } } | null>(null);
  const role = me?.staff.role;
  // several branches: show the branch column and filter. Admin pusat sees every branch and CS.
  const lintas = role === 'finance' || role === 'superadmin';
  const counter = role === 'cs' || role === 'admin' || role === 'superadmin';
  useEffect(() => {
    if (!getToken()) {
      nav('/admin/login?next=/admin/riwayat');
      return;
    }
    api<NonNullable<typeof me>>('/api/me').then((m) => {
      setMe(m);
      api<{ branches: typeof branches; staff: typeof staffList }>('/api/transactions/pilihan').then((p) => {
        setBranches(p.branches);
        setStaffList(p.staff);
      }, () => {});
    }, () => nav('/admin/login?next=/admin/riwayat'));
  }, []);
  const urutan = useRef(0);
  const load = async (lanjut = false) => {
    const n = ++urutan.current;
    setMemuat(true);
    const sebelum = lanjut && rows.length ? rows[rows.length - 1].created_at : '';
    try {
      const p = new URLSearchParams({ q: cari.trim(), status, branch, staff: petugas, jenis, dari, sampai, sebelum });
      const r = await api<Row[]>(`/api/transactions?${p}`);
      if (n !== urutan.current) return; // an older request answering late
      setRows(lanjut ? [...rows, ...r] : r);
      setHabis(r.length < 100);
    } finally {
      if (n === urutan.current) setMemuat(false);
    }
  };
  useEffect(() => {
    if (!getToken()) return;
    const t = setTimeout(() => load(), cari ? 300 : 0);
    return () => clearTimeout(t);
  }, [cari, status, branch, petugas, jenis, dari, sampai]);
  // staff of the chosen branch (and admin pusat / roaming checkers, who serve anywhere)
  const petugasPilihan = staffList.filter((x) => !branch || x.branchId === branch || x.role === 'superadmin' || x.role === 'checker');
  const adaFilter = !!(cari || status || branch || petugas || jenis || dari || sampai);
  const reset = () => {
    setCari('');
    setStatus('');
    setBranch('');
    setPetugas('');
    setJenis('');
    setDari('');
    setSampai('');
  };
  // "Sudah mengulas" needs a photo of the posted review: the camera opens first
  const setReview = async (id: string, status: GoogleReview) => {
    const bukti = status === 'sudah' ? await fotoBukti() : undefined;
    if (status === 'sudah' && !bukti) return load();
    await api(`/api/tx/${id}/google-review`, { body: { status, bukti: bukti ?? undefined } }).catch((e) => alert(e.message));
    load();
  };
  return (
    <>
      <TopBar where={me ? <BranchSwitch role={me.staff.role} nama={lintas ? 'Finance' : me.branch.nama} /> : undefined} right={<AdminLinks role={role}  nama={me?.staff.nama} />} />
      <div className="page">
        <div className="page-head">
          <h1>Riwayat transaksi</h1>
          <p className="muted">{SUB[role ?? ''] ?? 'Semua transaksi cabang ini'}, terbaru di atas. Buka nota untuk melihat detail & tanda tangan.</p>
        </div>
        <div className="row riwayat-filter">
          <input className="in" placeholder="Cari no. transaksi, nama, atau no. HP pelanggan" value={cari} onChange={(e) => setCari(e.target.value)} />
          <select className="in" value={status} onChange={(e) => setStatus(e.target.value)}>
            {STATUS_FILTER.map((x) => (
              <option key={x.key} value={x.key}>
                {x.label}
              </option>
            ))}
          </select>
          {lintas && (
            <select
              className="in"
              value={branch}
              onChange={(e) => {
                setBranch(e.target.value);
                setPetugas('');
              }}
              aria-label="Cabang"
            >
              <option value="">Semua cabang ({branches.length})</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.nama.replace(/^RAJA EMAS\s*-\s*/i, '')}
                </option>
              ))}
            </select>
          )}
          <select className="in" value={petugas} onChange={(e) => setPetugas(e.target.value)} aria-label="Petugas">
            <option value="">Semua petugas ({petugasPilihan.length})</option>
            {petugasPilihan.map((x) => (
              <option key={x.id} value={x.id}>
                {x.nama}
                {x.active ? '' : ' (nonaktif)'}
              </option>
            ))}
          </select>
          <select className="in" value={jenis} onChange={(e) => setJenis(e.target.value)} aria-label="Jenis transaksi">
            <option value="">Semua jenis</option>
            {Object.entries(JENIS_TX_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <label className="riwayat-tgl">
            <span className="muted">Dari</span>
            <input className="in" type="date" value={dari} max={sampai || undefined} onChange={(e) => setDari(e.target.value)} />
          </label>
          <label className="riwayat-tgl">
            <span className="muted">Sampai</span>
            <input className="in" type="date" value={sampai} min={dari || undefined} onChange={(e) => setSampai(e.target.value)} />
          </label>
          {adaFilter && (
            <button className="btn ghost sm" onClick={reset}>
              Hapus filter
            </button>
          )}
        </div>
        <div className="card">
          <table className="items stackable riwayat">
            <thead>
              <tr>
                <th>Waktu</th>
                <th>No</th>
                {lintas && <th>Cabang</th>}
                <th>Pelanggan</th>
                <th>Petugas</th>
                <th>Status</th>
                <th>Alasan tidak jadi</th>
                <th className="num">Total</th>
                <th>Rating</th>
                <th>Ulasan Google</th>
                <th>Dokumen</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td data-label="Waktu">{new Date(r.created_at).toLocaleString('id-ID')}</td>
                  <td data-label="No">
                    {r.no}
                    <div className="muted" style={{ fontSize: 12 }}>{JENIS_TX_LABEL[r.jenis] ?? r.jenis}</div>
                  </td>
                  {lintas && <td data-label="Cabang">{r.branch.replace(/^RAJA EMAS\s*-\s*/i, '')}</td>}
                  <td data-label="Pelanggan" className="m-title"><b>{r.nama}</b></td>
                  <td data-label="Petugas">{r.staff}</td>
                  <td data-label="Status">
                    <span className={`pill ${r.status === 'lunas' || r.status === 'dicek' ? 'ok' : r.status === 'batal' ? 'bad' : 'live'}`}>{STATUS_LABEL[r.status] ?? r.status}</span>
                    {r.demo && (
                      <span className="pill" style={{ marginLeft: 4 }} title="Transaksi akun demo: tidak masuk Perlu dibayar Finance kecuali transaksi demo ditampilkan">
                        Demo
                      </span>
                    )}
                    {r.invalid_at && (
                      <div style={{ marginTop: 4 }} title={r.invalid_alasan ?? ''}>
                        <span className="pill bad">Tidak berlaku</span>
                      </div>
                    )}
                  </td>
                  <td data-label="Alasan tidak jadi" className="alasan">
                    {r.status === 'batal' ? (
                      <>
                        {teksPembatalan({ kode: r.batal_kode, alasan: r.batal_alasan, catatan: r.batal_catatan }) ?? <span className="muted">Tidak dicatat</span>}
                        {r.batal_oleh && <div className="muted" style={{ fontSize: 12 }}>Oleh {OLEH[r.batal_oleh] ?? r.batal_oleh}</div>}
                      </>
                    ) : (
                      <span className="muted">–</span>
                    )}
                  </td>
                  <td className="num" data-label="Total">{r.jenis === 'cek' ? <span className="muted">–</span> : rupiah(r.total)}</td>
                  <td data-label="Rating" style={{ color: 'var(--gold)' }}>{r.rating ? '★'.repeat(r.rating) : <span className="muted">–</span>}</td>
                  <td data-label="Ulasan Google">
                    {!counter ? (
                      <span className={r.google_review === 'belum' ? 'muted' : undefined}>{GOOGLE_REVIEW_LABEL[r.google_review] ?? r.google_review}</span>
                    ) : hasNota(r.status) || r.hasilUrl ? (
                      <select
                        className="in in-kecil"
                        value={r.google_review}
                        onChange={(e) => setReview(r.id, e.target.value as GoogleReview)}
                      >
                        {(Object.keys(GOOGLE_REVIEW_LABEL) as GoogleReview[]).map((g) => (
                          <option key={g} value={g}>
                            {GOOGLE_REVIEW_LABEL[g]}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="muted">–</span>
                    )}
                    {r.googleReviewBuktiUrl && (
                      <a className="ulasan-bukti" href={r.googleReviewBuktiUrl} target="_blank" rel="noreferrer" title="Bukti ulasan">
                        <img src={r.googleReviewBuktiUrl} alt="Bukti ulasan Google" />
                      </a>
                    )}
                  </td>
                  <td data-label="Dokumen">
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {hasNota(r.status) && (
                        <a className="btn ghost sm" style={{ textDecoration: 'none' }} href={r.notaUrl} target="_blank">
                          Nota
                        </a>
                      )}
                      {r.hasilUrl && (
                        <a className="btn ghost sm" style={{ textDecoration: 'none' }} href={r.hasilUrl} target="_blank">
                          Hasil cek
                        </a>
                      )}
                      {r.xrf.map((x) => (
                        <a key={x.no} className="btn ghost sm" style={{ textDecoration: 'none' }} href={x.url} target="_blank" title={`Laporan uji XRF item ${x.no}: ${x.nama}`}>
                          {r.xrf.length > 1 ? `Uji XRF ${x.no}` : 'Uji XRF'}
                        </a>
                      ))}
                      {counter && (r.status === 'lunas' || r.status === 'dicek' || (r.jenis === 'beli' && r.status === 'dibayar')) && !r.invalid_at && (
                        <KirimWa r={r} bebas={role === 'admin' || role === 'superadmin'} />
                      )}
                      {r.ada_ktp && <LihatKtp txId={r.id} />}
                      {r.foto_mentah > 0 && <FotoAsli txId={r.id} n={r.foto_mentah} />}
                      {(role === 'admin' || role === 'superadmin') && r.foto_tablet > 0 && <FotoTablet txId={r.id} n={r.foto_tablet} jenis={r.jenis} />}
                      {r.documents.map((d) => (
                        <a key={d.no} className="btn ghost sm" style={{ textDecoration: 'none' }} href={d.url} target="_blank" title={d.no}>
                          {d.kind === 'kepemilikan' ? 'Kepemilikan' : d.kind === 'pembelian' ? 'Pembelian' : 'Persetujuan'}
                        </a>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && !memuat && <p className="muted" style={{ padding: 16, margin: 0 }}>Tidak ada transaksi.</p>}
        </div>
        {!habis && rows.length > 0 && (
          <div style={{ textAlign: 'center', marginTop: 12 }}>
            <button className="btn ghost" disabled={memuat} onClick={() => load(true)}>
              {memuat ? 'Memuat…' : 'Muat transaksi lebih lama'}
            </button>
          </div>
        )}
      </div>
    </>
  );
}
