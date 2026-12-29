import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import AdminLinks from './AdminLinks';
import { GOOGLE_REVIEW_LABEL, JENIS_TX_LABEL, TX_PILIHAN, STATUS_LABEL, STATUS_MANUAL, hasNota, labelJenisTx, persen, rupiah, stepLabel, teksPembatalan, type GoogleReview, type TxJenis, type TxStatus } from '@rajaemas/shared';
import { api, getToken, tautanFile } from '../../api';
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
  /** All documents of the transaction in one page (/berkas/…); null while it has no nota or result yet. */
  berkasUrl: string | null;
  jenis: TxJenis;
  buyback_lm: boolean | null;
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
  /** photos of the cash that changed hands (beli tunai / tunai + transfer / split cash parts, jual paid in cash) */
  buktiTunai?: { url: string; jumlah: number | null }[];
  documents: { kind: string; no: string; url: string }[];
  xrf: { no: number; nama: string; url: string }[];
  /** items (or LM bars for beli emas) with fineness, price and tray photo */
  ringkasan: RingkasItem[];
}
interface RingkasItem {
  no: number;
  nama: string;
  sub: string | null;
  kadar: number | null;
  kelas: string | null;
  harga: number | null;
  foto: string | null;
}


/** Ubah status (khusus admin pusat): pilih status baru sesuai jenis transaksi, wajib alasan; tercatat di audit log. */
function UbahStatusDialog({ r, onClose, onDone }: { r: Row; onClose: () => void; onDone: () => void }) {
  const pilihan = (STATUS_MANUAL[r.jenis] ?? STATUS_MANUAL.jual).filter((x) => x !== r.status);
  const [ke, setKe] = useState<TxStatus | ''>('');
  const [alasan, setAlasan] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [busy]);
  const efek: Partial<Record<TxStatus, string>> = {
    aktif: 'Transaksi kembali aktif di konsol CS. Validasi Head Store dan data pembayaran dikosongkan.',
    menunggu_validasi: 'Masuk lagi ke daftar validasi Head Store. Validasi dan pembayaran sebelumnya dikosongkan.',
    menunggu_pembayaran: 'Masuk ke daftar Perlu dibayar Finance. Data pembayaran sebelumnya (waktu, bukti) dikosongkan.',
    dibayar: 'Pembayaran dianggap sudah masuk; menunggu serah terima.',
    lunas: 'Transaksi selesai. Bila belum ada waktu bayar, dicatat sekarang atas nama Anda.',
    dicek: 'Cek emas dianggap selesai.',
    batal: 'Transaksi dibatalkan dengan alasan di bawah (tercatat oleh admin pusat).',
  };
  const simpan = async () => {
    if (!ke) return;
    setBusy(true);
    setErr('');
    try {
      await api(`/api/admin/tx/${r.id}/status`, { body: { status: ke, alasan: alasan.trim() } });
      onDone();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  return createPortal(
    <div className="pair-overlay cs-dialog" role="dialog" aria-modal="true" aria-label={`Ubah status ${r.no}`} onClick={() => !busy && onClose()}>
      <div className="cs-dialog-kotak rw-ubah-status" onClick={(e) => e.stopPropagation()}>
        <div className="cs-dialog-kepala">
          <div>
            <h2>Ubah status</h2>
            <p>
              {r.no} · {labelJenisTx(r.jenis, r.buyback_lm)} · {r.nama}
            </p>
          </div>
          <button type="button" className="cs-tutup" aria-label="Tutup" disabled={busy} onClick={onClose}>
            <img src="/figma-cs/tutup.svg" alt="" width={20} height={20} />
          </button>
        </div>
        <div>
          <label className="f">Status sekarang</label>
          <div className="rw-ubah-kini">
            {STATUS_LABEL[r.status] ?? r.status} <span className="rw-abu">· tahap {stepLabel(r.step, r.jenis)}</span>
          </div>
        </div>
        <div>
          <label className="f" htmlFor="rw-ubah-ke">Status baru</label>
          <select id="rw-ubah-ke" className="in" value={ke} disabled={busy} onChange={(e) => setKe(e.target.value as TxStatus)}>
            <option value="">Pilih status…</option>
            {pilihan.map((x) => (
              <option key={x} value={x}>
                {STATUS_LABEL[x]}
              </option>
            ))}
          </select>
          {ke && <p className="rw-ubah-efek">{efek[ke]}</p>}
        </div>
        <div>
          <label className="f" htmlFor="rw-ubah-alasan">Alasan <b className="wajib">*</b></label>
          <textarea
            id="rw-ubah-alasan"
            className="in"
            rows={3}
            maxLength={300}
            value={alasan}
            disabled={busy}
            placeholder="Mis. sudah ditransfer manual di luar sistem, bukti di grup Finance"
            onChange={(e) => setAlasan(e.target.value)}
          />
        </div>
        {err && <div className="error">{err}</div>}
        <div className="rw-ubah-aksi">
          <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>
            Batal
          </button>
          <button type="button" className={ke === 'batal' ? 'btn danger' : 'btn'} disabled={busy || !ke || alasan.trim().length < 5} onClick={simpan}>
            {busy ? 'Menyimpan…' : 'Simpan status'}
          </button>
        </div>
        <p className="rw-kecil rw-abu" style={{ margin: 0 }}>Perubahan dicatat di audit log beserta nilai sebelumnya.</p>
      </div>
    </div>,
    document.body,
  );
}

/** Ringkasan dialog (from the Lihat menu): transaction number, then each item with photo, name, fineness and price. */
function RingkasanDialog({ r, onClose }: { r: Row; onClose: () => void }) {
  const [besar, setBesar] = useState<string | null>(null);
  const [rusak, setRusak] = useState<Set<string>>(new Set()); // photo file missing in storage: show the empty slot
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !besar && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [besar]);
  return createPortal(
    <div className="pair-overlay cs-dialog" role="dialog" aria-modal="true" aria-label={`Ringkasan ${r.no}`} onClick={onClose}>
      <div className="cs-dialog-kotak rw-ringkas" onClick={(e) => e.stopPropagation()}>
        <div className="cs-dialog-kepala">
          <div>
            <h2>Ringkasan</h2>
            <p>
              {r.no} · {labelJenisTx(r.jenis, r.buyback_lm)} · {r.nama}
            </p>
          </div>
          <button type="button" className="cs-tutup" aria-label="Tutup" onClick={onClose}>
            <img src="/figma-cs/tutup.svg" alt="" width={20} height={20} />
          </button>
        </div>
        {!r.ringkasan.length && <span className="rw-abu">Belum ada item</span>}
        {r.ringkasan.map((it) => (
          <div key={it.no} className="rw-ringkas-item">
            {it.foto && !rusak.has(it.foto) ? (
              <button type="button" className="rw-ringkas-foto" onClick={() => setBesar(it.foto)} title="Perbesar foto">
                <img src={it.foto} alt={`Foto ${it.nama}`} loading="lazy" onError={() => setRusak((x) => new Set(x).add(it.foto!))} />
              </button>
            ) : (
              <span className="rw-ringkas-foto kosong" aria-hidden>
                <span className="ms">{r.jenis === 'beli' ? 'redeem' : 'no_photography'}</span>
              </span>
            )}
            <div className="rw-ringkas-isi">
              <b>
                {it.no}. {it.nama}
              </b>
              <div className="rw-kecil">{it.kadar != null ? `Kadar ${persen(it.kadar)}${it.kelas ? ` · ${it.kelas}` : ''}` : (it.sub ?? '–')}</div>
            </div>
            {it.harga != null && r.status !== 'batal' && <b className="rw-ringkas-harga">{rupiah(it.harga)}</b>}
          </div>
        ))}
        {besar && <FotoBesar src={besar} alt="Foto item" onClose={() => setBesar(null)} />}
      </div>
    </div>,
    document.body,
  );
}

const OLEH: Record<string, string> = { pelanggan: 'Pelanggan', petugas: 'Petugas', head_store: 'Head Store', admin_pusat: 'Admin pusat' };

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

/** Raw device-camera photos of a transaction: private, opened through a short-lived link given after the access check. */
function FotoAsli({ txId, n, cls = 'btn ghost sm' }: { txId: string; n: number; cls?: string }) {
  const [list, setList] = useState<FotoMentah[] | null>(null);
  const [err, setErr] = useState('');
  const buka = async (f: FotoMentah) => {
    const w = window.open('', '_blank');
    try {
      const url = await tautanFile(f.url).catch(() => {
        throw new Error('Foto tidak bisa dibuka');
      });
      if (w) w.location.href = url;
      else window.location.href = url;
    } catch (e: any) {
      w?.close();
      setErr(e.message);
    }
  };
  if (!list)
    return (
      <button className={cls} onClick={() => api<FotoMentah[]>(`/api/tx/${txId}/foto-mentah`).then(setList, (e) => setErr(e.message))}>
        Foto asli ({n})
      </button>
    );
  return (
    <div className="foto-asli">
      {list.map((f) => (
        <button key={f.id} className={cls} title={`${(f.bytes / 1024 / 1024).toLocaleString('id-ID', { maximumFractionDigits: 1 })} MB · ${f.oleh ?? ''} · ${new Date(f.created_at).toLocaleString('id-ID')}`} onClick={() => buka(f)}>
          {f.jenis === 'identitas' ? 'Asli identitas' : `Asli emas ${f.item_no ?? ''}${f.phase === 'validasi' ? ' (validasi)' : ''}`}
        </button>
      ))}
      {err && <span className="muted" style={{ fontSize: 12 }}>{err}</span>}
    </div>
  );
}

/** The ID photo kept with the transaction: private, opened through a short-lived link given after the access check. */
function LihatKtp({ txId, cls = 'btn ghost sm' }: { txId: string; cls?: string }) {
  const [err, setErr] = useState('');
  const buka = async () => {
    const w = window.open('', '_blank');
    try {
      const url = await tautanFile(`/api/tx/${txId}/ktp`).catch(() => {
        throw new Error('Foto identitas tidak bisa dibuka');
      });
      if (w) w.location.href = url;
      else window.location.href = url;
    } catch (e: any) {
      w?.close();
      setErr(e.message);
    }
  };
  return (
    <button className={cls} onClick={buka} title={err || 'Foto KTP / SIM / paspor pelanggan'}>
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

/** Front-camera photos from the customer tablet, one per step (admin only; private, short-lived links after the access check). */
function FotoTablet({ txId, n, jenis, cls = 'btn ghost sm' }: { txId: string; n: number; jenis: TxJenis; cls?: string }) {
  const [list, setList] = useState<(FotoTabletRow & { blob?: string })[] | null>(null);
  const [besar, setBesar] = useState<string | null>(null);
  const tutupBesar = useCallback(() => setBesar(null), []);
  const [err, setErr] = useState('');
  const muat = async () => {
    try {
      const rows = await api<FotoTabletRow[]>(`/api/tx/${txId}/foto-tablet`);
      const isi = await Promise.all(
        rows.map(async (f) => {
          return { ...f, blob: await tautanFile(f.url).catch(() => undefined) };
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
      <button className={cls} onClick={muat}>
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
  const [ubah, setUbah] = useState<Row | null>(null);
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
  const nFilter = [status, branch, petugas, jenis, dari || sampai].filter(Boolean).length;
  const [panel, setPanel] = useState(false);
  return (
    <>
      <TopBar where={me ? <BranchSwitch role={me.staff.role} nama={lintas ? 'Finance' : me.branch.nama} /> : undefined} right={<AdminLinks role={role} nama={me?.staff.nama} />} />
      <div className="page rw">
        <h1 className="rw-judul">Riwayat transaksi</h1>
        <div className="rw-alat">
          <div className="rw-cari">
            <span className="ms" aria-hidden>
              search
            </span>
            <input placeholder="Cari no., nama, atau no. HP" value={cari} onChange={(e) => setCari(e.target.value)} aria-label="Cari transaksi" />
          </div>
          <button type="button" className={`rw-filter-btn ${nFilter ? 'on' : ''}`} onClick={() => setPanel(true)}>
            <img src="/figma-cs/filter.svg" alt="" width={18} height={18} />
            Filter
            {nFilter > 0 && <span className="rw-badge">{nFilter}</span>}
          </button>
          {adaFilter && (
            <button type="button" className="btn-teks" onClick={reset}>
              Reset filter
            </button>
          )}
          <span className="grow" />
          <span className="rw-sub">{SUB[role ?? ''] ?? 'Semua transaksi cabang ini'}, terbaru di atas</span>
        </div>
        <div className="rw-kartu">
          <table className="items stackable riwayat">
            <thead>
              <tr>
                <th>Waktu</th>
                <th>No. transaksi</th>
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
              {rows.map((r) => {
                const w = new Date(r.created_at);
                const warna = r.invalid_at || r.status === 'batal' ? 'bad' : r.status === 'lunas' || r.status === 'dicek' ? 'ok' : r.status === 'aktif' ? 'live' : 'wait';
                return (
                  <tr key={r.id}>
                    <td data-label="Waktu" className="rw-waktu">
                      {w.toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric' })}
                      <br />
                      {w.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td data-label="No. transaksi">
                      <span className="rw-no">{r.no}</span>
                      <div className="rw-kecil">{labelJenisTx(r.jenis, r.buyback_lm)}</div>
                    </td>
                    {lintas && <td data-label="Cabang">{r.branch.replace(/^RAJA EMAS\s*-\s*/i, '')}</td>}
                    <td data-label="Pelanggan" className="m-title">
                      <b>{r.nama}</b>
                    </td>
                    <td data-label="Petugas" className="rw-abu">{r.staff}</td>
                    <td data-label="Status">
                      <span className={`rw-status ${warna}`}>{r.invalid_at ? 'Tidak berlaku' : STATUS_LABEL[r.status] ?? r.status}</span>
                      {r.invalid_at && <div className="rw-kecil" title={r.invalid_alasan ?? ''}>{STATUS_LABEL[r.status] ?? r.status} · diinvalidasi</div>}
                      {role === 'superadmin' && !r.invalid_at && (
                        <button type="button" className="btn ghost sm rw-ubah" onClick={() => setUbah(r)}>
                          Ubah status
                        </button>
                      )}
                      {r.demo && (
                        <span className="hsv-tag" style={{ marginTop: 4 }} title="Transaksi akun demo: tidak masuk Perlu dibayar Finance kecuali transaksi demo ditampilkan">
                          Demo
                        </span>
                      )}
                    </td>
                    <td data-label="Alasan tidak jadi" className="alasan">
                      {r.status === 'batal' ? (
                        <>
                          {teksPembatalan({ kode: r.batal_kode, alasan: r.batal_alasan, catatan: r.batal_catatan }) ?? <span className="rw-abu">Tidak dicatat</span>}
                          {r.batal_oleh && <div className="rw-kecil">Oleh {(OLEH[r.batal_oleh] ?? r.batal_oleh).toLowerCase()}</div>}
                        </>
                      ) : (
                        <span className="rw-abu">–</span>
                      )}
                    </td>
                    <td className="num" data-label="Total">
                      {r.jenis === 'cek' || r.status === 'batal' ? <span className="rw-abu">–</span> : <b>{rupiah(r.total)}</b>}
                      {!!r.buktiTunai?.length && (
                        <div className="rw-tunai">
                          <span className="rw-kecil">Foto uang tunai</span>
                          <div className="rw-tunai-foto">
                            {r.buktiTunai.map((b, i) => (
                              <a key={i} href={b.url} target="_blank" rel="noreferrer" title={b.jumlah != null ? `Uang tunai ${rupiah(b.jumlah)}` : 'Foto uang tunai'}>
                                <img src={b.url} alt={b.jumlah != null ? `Foto uang tunai ${rupiah(b.jumlah)}` : 'Foto uang tunai'} loading="lazy" />
                              </a>
                            ))}
                          </div>
                        </div>
                      )}
                    </td>
                    <td data-label="Rating" className="rw-rating">
                      {r.rating ? '★'.repeat(r.rating) : <span className="rw-abu">–</span>}
                    </td>
                    <td data-label="Ulasan Google">
                      {!counter ? (
                        <span className={r.google_review === 'belum' ? 'rw-abu' : 'rw-hijau'}>{GOOGLE_REVIEW_LABEL[r.google_review] ?? r.google_review}</span>
                      ) : hasNota(r.status) || r.hasilUrl ? (
                        <select className="in in-kecil" value={r.google_review} onChange={(e) => setReview(r.id, e.target.value as GoogleReview)}>
                          {(Object.keys(GOOGLE_REVIEW_LABEL) as GoogleReview[]).map((g) => (
                            <option key={g} value={g}>
                              {GOOGLE_REVIEW_LABEL[g]}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="rw-abu">–</span>
                      )}
                      {r.googleReviewBuktiUrl && (
                        <a className="ulasan-bukti" href={r.googleReviewBuktiUrl} target="_blank" rel="noreferrer" title="Bukti ulasan">
                          <img src={r.googleReviewBuktiUrl} alt="Bukti ulasan Google" />
                        </a>
                      )}
                    </td>
                    <td data-label="Dokumen">
                      <div className="rw-dok">
                        <LihatMenu r={r} admin={role === 'admin' || role === 'superadmin'} />
                        {r.berkasUrl && (
                          <a className="btn ghost sm rw-berdampingan" href={`${r.berkasUrl}?tampil=berdampingan`} target="_blank" rel="noreferrer" title="Nota, laporan XRF, dan surat berdampingan dalam satu layar">
                            <span className="ms" aria-hidden>
                              view_column
                            </span>
                            Semua dokumen
                          </a>
                        )}
                        {counter && (r.status === 'lunas' || r.status === 'dicek' || (r.jenis === 'beli' && r.status === 'dibayar')) && !r.invalid_at && (
                          <KirimWa r={r} bebas={role === 'admin' || role === 'superadmin'} />
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {ubah && (
            <UbahStatusDialog
              r={ubah}
              onClose={() => setUbah(null)}
              onDone={() => {
                setUbah(null);
                load();
              }}
            />
          )}
          {!rows.length && <p className="rw-abu" style={{ padding: 16, margin: 0 }}>{memuat ? 'Memuat…' : 'Tidak ada transaksi.'}</p>}
        </div>
        {!habis && rows.length > 0 && (
          <div style={{ textAlign: 'center', marginTop: 12 }}>
            <button className="btn ghost" disabled={memuat} onClick={() => load(true)}>
              {memuat ? 'Memuat…' : 'Muat transaksi lebih lama'}
            </button>
          </div>
        )}
      </div>
      {panel && (
        <PanelFilter
          awal={{ status, branch, petugas, jenis, dari, sampai }}
          lintas={lintas}
          branches={branches}
          staff={staffList}
          onClose={() => setPanel(false)}
          onApply={(f) => {
            setStatus(f.status);
            setBranch(f.branch);
            setPetugas(f.petugas);
            setJenis(f.jenis);
            setDari(f.dari);
            setSampai(f.sampai);
            setPanel(false);
          }}
        />
      )}
    </>
  );
}

interface Saring {
  status: string;
  branch: string;
  petugas: string;
  jenis: string;
  dari: string;
  sampai: string;
}
const KOSONG: Saring = { status: '', branch: '', petugas: '', jenis: '', dari: '', sampai: '' };

/** Filter as a side panel (Figma "Headstore monitoring"): choices apply only on "Terapkan". */
function PanelFilter({
  awal,
  lintas,
  branches,
  staff,
  onClose,
  onApply,
}: {
  awal: Saring;
  lintas: boolean;
  branches: { id: string; nama: string }[];
  staff: { id: string; nama: string; role: string; active: boolean; branchId: string }[];
  onClose: () => void;
  onApply: (f: Saring) => void;
}) {
  const [f, setF] = useState(awal);
  const ubah = (k: keyof Saring) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value, ...(k === 'branch' ? { petugas: '' } : {}) }));
  // staff of the chosen branch (and admin pusat / roaming checkers, who serve anywhere)
  const pilihan = staff.filter((x) => !f.branch || x.branchId === f.branch || x.role === 'superadmin' || x.role === 'checker');
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);
  return createPortal(
    <div className="rw-latar" onClick={onClose}>
      <aside className="rw-panel" role="dialog" aria-modal="true" aria-label="Filter" onClick={(e) => e.stopPropagation()}>
        <div className="rw-panel-kepala">
          <h2>Filter</h2>
          <button type="button" className="cs-tutup" aria-label="Tutup" onClick={onClose}>
            <img src="/figma-cs/tutup.svg" alt="" width={20} height={20} />
          </button>
        </div>
        <div className="rw-panel-isi">
          <label>
            <span>Status</span>
            <select className="in" value={f.status} onChange={ubah('status')}>
              {STATUS_FILTER.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.label}
                </option>
              ))}
            </select>
          </label>
          {lintas && (
            <label>
              <span>Cabang</span>
              <select className="in" value={f.branch} onChange={ubah('branch')}>
                <option value="">Semua cabang ({branches.length})</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.nama.replace(/^RAJA EMAS\s*-\s*/i, '')}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            <span>Petugas</span>
            <select className="in" value={f.petugas} onChange={ubah('petugas')}>
              <option value="">Semua petugas</option>
              {pilihan.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.nama}
                  {x.active ? '' : ' (nonaktif)'}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Jenis</span>
            <select className="in" value={f.jenis} onChange={ubah('jenis')}>
              <option value="">Semua jenis</option>
              <option value="jual">Semua jual</option>
              {[...TX_PILIHAN, { key: 'tukar', label: JENIS_TX_LABEL.tukar }].map(({ key, label }) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <div className="rw-tgl">
            <span>Tanggal transaksi</span>
            <div>
              <input className="in" type="date" aria-label="Dari tanggal" value={f.dari} max={f.sampai || undefined} onChange={ubah('dari')} />
              <span>–</span>
              <input className="in" type="date" aria-label="Sampai tanggal" value={f.sampai} min={f.dari || undefined} onChange={ubah('sampai')} />
            </div>
          </div>
        </div>
        <div className="rw-panel-kaki">
          <button type="button" className="btn ghost" onClick={() => setF(KOSONG)}>
            Reset
          </button>
          <button type="button" className="btn" onClick={() => onApply(f)}>
            Terapkan
          </button>
        </div>
      </aside>
    </div>,
    document.body,
  );
}

/** "Lihat (n)": every document and photo of a transaction in one menu, grouped. Opened over the table (portal),
 *  so the card's scrolling does not cut it off. */
function LihatMenu({ r, admin }: { r: Row; admin: boolean }) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [ringkas, setRingkas] = useState(false);
  const L = 'rw-menu-item';
  const grup: ReactNode[][] = [
    [
      <button key="ringkas" type="button" className={L} onClick={() => (setPos(null), setRingkas(true))}>
        Ringkasan
      </button>,
      hasNota(r.status) && (
        <a key="nota" className={L} href={r.notaUrl} target="_blank" rel="noreferrer">
          Nota
        </a>
      ),
      r.hasilUrl && (
        <a key="hasil" className={L} href={r.hasilUrl} target="_blank" rel="noreferrer">
          Hasil cek
        </a>
      ),
      r.berkasUrl && (
        <a key="berkas" className={L} href={r.berkasUrl} target="_blank" rel="noreferrer" title="Semua dokumen dalam satu file, satu dokumen per halaman">
          Semua dokumen (satu file)
        </a>
      ),
      r.ada_ktp && <LihatKtp key="ktp" txId={r.id} cls={L} />,
    ].filter(Boolean),
    [
      ...r.xrf.map((x) => (
        <a key={`xrf${x.no}`} className={L} href={x.url} target="_blank" rel="noreferrer" title={`Laporan uji XRF item ${x.no}: ${x.nama}`}>
          {r.xrf.length > 1 ? `Uji XRF ${x.no}` : 'Uji XRF'}
        </a>
      )),
      r.foto_mentah > 0 && <FotoAsli key="asli" txId={r.id} n={r.foto_mentah} cls={L} />,
      admin && r.foto_tablet > 0 && <FotoTablet key="tablet" txId={r.id} n={r.foto_tablet} jenis={r.jenis} cls={L} />,
    ].filter(Boolean),
    r.documents.map((d) => (
      <a key={d.no} className={L} href={d.url} target="_blank" rel="noreferrer" title={d.no}>
        {d.kind === 'kepemilikan' ? 'Kepemilikan' : d.kind === 'pembelian' ? 'Pembelian' : 'Persetujuan'}
      </a>
    )),
  ].filter((g) => g.length);
  const n = grup.reduce((s, g) => s + g.length, 0);
  useEffect(() => {
    if (!pos) return;
    const tutup = (e: Event) => {
      if (e.type === 'mousedown' && (menu.current?.contains(e.target as Node) || btn.current?.contains(e.target as Node))) return;
      if (e.type === 'scroll' && menu.current?.contains(e.target as Node)) return;
      setPos(null);
    };
    document.addEventListener('mousedown', tutup);
    window.addEventListener('scroll', tutup, true);
    window.addEventListener('resize', tutup);
    return () => {
      document.removeEventListener('mousedown', tutup);
      window.removeEventListener('scroll', tutup, true);
      window.removeEventListener('resize', tutup);
    };
  }, [pos]);
  return (
    <>
      <button
        ref={btn}
        type="button"
        className="rw-lihat"
        aria-expanded={!!pos}
        onClick={() => {
          if (pos) return setPos(null);
          const b = btn.current!.getBoundingClientRect();
          setPos({ top: b.bottom + 6, left: Math.max(8, Math.min(b.right - 220, window.innerWidth - 228)) });
        }}
      >
        <img src="/figma-cs/dokumen.svg" alt="" width={16} height={16} />
        Lihat ({n})
      </button>
      {pos &&
        createPortal(
          <div ref={menu} className="rw-menu" role="menu" style={{ top: pos.top, left: pos.left }}>
            {grup.map((g, i) => (
              <div key={i} className="rw-menu-grup">
                {g}
              </div>
            ))}
          </div>,
          document.body,
        )}
      {ringkas && <RingkasanDialog r={r} onClose={() => setRingkas(false)} />}
    </>
  );
}
