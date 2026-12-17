// Finance (pusat = every branch, or one finance_grup's branches): sell transactions once the seller signed the agreement and the branch's
// Head Store validated them. Finance pays out (uploads the transfer proof — the transaction is then done
// and the seller gets WhatsApp) and can undo a payout recorded by mistake.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { STATUS_LABEL, rupiah, type Revisi, type Transaction, type TxStatus } from '@rajaemas/shared';
import { api, fmtDate, getToken, unduh } from '../../api';
import { RekeningBadge, TopBar, useToast } from '../../components/ui';
import AdminLinks from './AdminLinks';
import { SignaturePad } from '../../components/SignaturePad';
import { ChatTombol } from '../../components/Chat';
import RevisiInfo from '../../components/RevisiInfo';

interface Row {
  id: string;
  no: string;
  status: TxStatus;
  total: number;
  bank: Transaction['bank'];
  pembayaran: { metode: 'tunai' | 'transfer' } | null;
  /** Cash sale whose counter CS already closed before recording the payout: Finance settles it. */
  tunai_ditinggal?: boolean;
  paid_at: string | null;
  paid_by: string | null;
  paid_by_nama: string | null;
  hs_validated_at: string | null;
  hs_validated_nama: string | null;
  pusat_ttd_at: string | null;
  pusat_ttd_nama: string | null;
  received_at: string | null;
  created_at: string;
  signed_at: string | null;
  demo: boolean;
  nama: string;
  hp: string;
  branch_id: string;
  branch: string;
  counter: string;
  staff: string;
  paidProofUrl: string | null;
  notaUrl: string;
  /** Finance officer working this transaction now (hold not yet expired). */
  pegang_by: string | null;
  pegang_nama: string | null;
  /** Revisions: how many times sent back, the last one's reason, and what changed. */
  revisi_n: number;
  revisi_ke: Revisi['ke'];
  revisi_dari: Revisi['dari'] | null;
  revisi_alasan: string | null;
  revisi_oleh: string | null;
  revisi_at: string | null;
  revisi_ubah: Revisi['ubah'];
}
interface Rekap {
  id: string;
  nama: string;
  username: string;
  role: string;
  n: number;
  total: number;
  n_hari_ini: number;
  terakhir: string | null;
}
interface Data {
  grup: { id: string; nama: string } | null;
  dipegangGrup: number;
  now: string;
  baru: { id: string; no: string; total: number; branch: string }[];
  ringkasan: Partial<Record<TxStatus, { n: number; total: number }>>;
  /** Demo transactions waiting for a payout, hidden while "tampilkan transaksi demo" is off. */
  demoPerlu?: number;
  /** Beli emas waiting for Finance to confirm the buyer's money came in (page /finance/masuk). */
  masukMenunggu?: number;
  rekap: Rekap[];
  rows: Row[];
}
// Transfer payouts per finance officer: those who paid something as rows (largest first, a bar for their share),
// the rest folded into one line of names. Clicking a row filters the list below by that officer.
function RekapPetugas({ rekap, oleh, setOleh, cakupan }: { rekap: Rekap[]; oleh: string; setOleh: (v: string) => void; cakupan: string }) {
  const [semua, setSemua] = useState(false);
  const aktif = rekap.filter((r) => r.n > 0).sort((a, b) => b.total - a.total || b.n - a.n);
  const kosong = rekap.filter((r) => r.n === 0);
  const maks = aktif[0]?.total || 1;
  const totalN = aktif.reduce((s, r) => s + r.n, 0);
  const totalRp = aktif.reduce((s, r) => s + r.total, 0);
  const inisial = (n: string) =>
    n
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0])
      .join('');
  return (
    <div className="card fin-rekap-card" style={{ marginTop: 16 }}>
      <header>
        <span>
          Pembayaran transfer per petugas finance
          <small>dibayar & selesai · {cakupan} · tanpa tunai</small>
        </span>
        <span className="fin-rekap-sum">
          <b>{rupiah(totalRp)}</b>
          <span className="muted">
            {totalN} transaksi · {aktif.length} petugas
          </span>
        </span>
      </header>
      {aktif.length ? (
        <ul className="fin-rekap-list">
          {aktif.map((r) => (
            <li key={r.id}>
              <button className={oleh === r.id ? 'on' : ''} onClick={() => setOleh(oleh === r.id ? '' : r.id)} aria-pressed={oleh === r.id}>
                <span className="fin-av" aria-hidden>
                  {inisial(r.nama)}
                </span>
                <span className="fin-who">
                  <b>{r.nama}</b>
                  <span className="muted">
                    {r.username}
                    {r.terakhir ? ` · terakhir ${fmtDate(r.terakhir)}` : ''}
                  </span>
                </span>
                <span className="fin-bar" aria-hidden>
                  <i style={{ width: `${Math.max(4, (r.total / maks) * 100)}%` }} />
                </span>
                <span className="fin-n">
                  {r.n} transaksi
                  {r.n_hari_ini > 0 && <em>+{r.n_hari_ini} hari ini</em>}
                </span>
                <b className="fin-rp">{rupiah(r.total)}</b>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted fin-rekap-empty">Belum ada pembayaran transfer pada periode ini.</p>
      )}
      {!!kosong.length && (
        <div className="fin-rekap-kosong">
          <button type="button" onClick={() => setSemua(!semua)} aria-expanded={semua}>
            <span className="ms" aria-hidden>
              {semua ? 'expand_less' : 'expand_more'}
            </span>
            {kosong.length} petugas belum ada pembayaran
          </button>
          {semua && <p className="muted">{kosong.map((r) => r.nama).join(' · ')}</p>}
        </div>
      )}
    </div>
  );
}

const TABS: { key: string; label: string }[] = [
  { key: 'menunggu_pembayaran', label: 'Perlu dibayar' },
  { key: 'lunas', label: 'Selesai' },
  { key: '', label: 'Semua' },
];

/** Short two-tone chime (no audio file needed). Browsers allow it once the page has been clicked. */
function bunyi() {
  try {
    const ctx = new AudioContext();
    [880, 1320].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.18);
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + i * 0.18 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.18 + 0.3);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + i * 0.18);
      o.stop(ctx.currentTime + i * 0.18 + 0.32);
    });
    setTimeout(() => ctx.close(), 1000);
  } catch {
    /* no audio */
  }
}
const bisaNotif = typeof Notification !== 'undefined';

/** A day in WIB as YYYY-MM-DD, `geser` days from today. */
const hariWib = (geser = 0) => new Date(Date.now() + geser * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });
const PERIODE: { label: string; dari: () => string; sampai: () => string }[] = [
  { label: 'Hari ini', dari: () => hariWib(), sampai: () => hariWib() },
  { label: '7 hari', dari: () => hariWib(-6), sampai: () => hariWib() },
  { label: 'Bulan ini', dari: () => `${hariWib().slice(0, 8)}01`, sampai: () => hariWib() },
];

const fileToDataUrl = (f: File) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = rej;
    r.readAsDataURL(f);
  });

export default function Finance() {
  const nav = useNavigate();
  const [me, setMe] = useState<{ staff: { id: string; nama: string; role: string } } | null>(null);
  const [branches, setBranches] = useState<{ id: string; nama: string; grup_id: string | null }[]>([]);
  // group = category filter; an account in a group starts on its own group ('' = all branches, null = not loaded)
  const [grupList, setGrupList] = useState<{ id: string; nama: string; jam: string | null; n_cabang: number }[]>([]);
  const [grup, setGrup] = useState<string | null>(null);
  const [status, setStatus] = useState('menunggu_pembayaran');
  const [branch, setBranch] = useState('');
  const [query, setQuery] = useState('');
  const [demo, setDemo] = useState(false);
  const [oleh, setOleh] = useState('');
  const [dari, setDari] = useState('');
  const [sampai, setSampai] = useState('');
  const [tgl, setTgl] = useState<'tx' | 'bayar'>('tx');
  const [mengekspor, setMengekspor] = useState('');
  const [data, setData] = useState<Data | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [toast, showToast] = useToast();

  // Transfers that became payable since the last look come back in data.baru: chime, toast, browser notification.
  const sejak = useRef<string | null>(null);
  const [izinNotif, setIzinNotif] = useState(bisaNotif ? Notification.permission : 'denied');
  // the same filter for the list, its totals and the export
  const saringan = `grup=${grup ?? ''}&status=${status}&branch=${branch}&q=${encodeURIComponent(query)}&demo=${demo ? 1 : 0}&oleh=${oleh}&dari=${dari}&sampai=${sampai}&tgl=${tgl}`;
  const load = () =>
    api<Data>(`/api/finance/tx?${saringan}${sejak.current ? `&sejak=${encodeURIComponent(sejak.current)}` : ''}`)
      .then((d) => {
        sejak.current = d.now;
        setData(d);
        if (!d.baru.length) return;
        const teks =
          d.baru.length === 1
            ? `${d.baru[0].no} · ${d.baru[0].branch} · ${rupiah(d.baru[0].total)}`
            : `${d.baru.length} transaksi · ${rupiah(d.baru.reduce((a, r) => a + r.total, 0))}`;
        bunyi();
        showToast(`Perlu dibayar: ${teks}`);
        if (bisaNotif && Notification.permission === 'granted' && document.visibilityState !== 'visible')
          new Notification('Transaksi siap dibayar', { body: teks, tag: 'finance-baru' });
      })
      .catch((e) => showToast(e.message));

  useEffect(() => {
    if (!getToken()) {
      nav('/admin/login?next=/finance');
      return;
    }
    api('/api/me').then(setMe, () => nav('/admin/login?next=/finance'));
    api<{ id: string; nama: string; grup_id: string | null }[]>('/api/finance/branches').then(setBranches, () => {});
    api<{ milik: string | null; grup: { id: string; nama: string; jam: string | null; n_cabang: number }[] }>('/api/finance/grup').then(
      (g) => (setGrupList(g.grup), setGrup(g.milik ?? '')),
      () => setGrup(''),
    );
  }, []);
  useEffect(() => {
    if (grup === null) return;
    load();
    const t = setInterval(load, 15_000); // payouts change at the counters too
    return () => clearInterval(t);
  }, [saringan]);
  const ekspor = async (format: 'xlsx' | 'pdf') => {
    setMengekspor(format);
    try {
      await unduh(`/api/finance/export?${saringan}&format=${format}`, `Pembayaran-penjual.${format}`);
    } catch (e: any) {
      showToast(e.message);
    } finally {
      setMengekspor('');
    }
  };

  const row = data?.rows.find((r) => r.id === sel) ?? null;
  const rs = data?.ringkasan ?? {};
  const perlu = rs.menunggu_pembayaran?.n ?? 0;
  useEffect(() => {
    document.title = `${perlu ? `(${perlu}) ` : ''}Finance · Raja Emas`;
  }, [perlu]);
  const grupNama = grupList.find((g) => g.id === grup)?.nama;
  const wilayah = data?.grup ? `Finance · grup ${data.grup.nama}` : 'Finance';
  const cabangPilihan = grup ? branches.filter((b) => b.grup_id === grup) : branches;

  return (
    <>
      <TopBar
        where={<b>{wilayah}</b>}
        right={<AdminLinks role={me?.staff.role ?? 'finance'} nama={me?.staff.nama} />}
      />
      <div className="page">
        <div className="page-title">
          <h1>Pembayaran ke penjual</h1>
          {bisaNotif && izinNotif === 'default' && (
            <button className="btn ghost sm" onClick={() => Notification.requestPermission().then(setIzinNotif)}>
              <span className="ms" aria-hidden>notifications</span> Aktifkan notifikasi
            </button>
          )}
          {izinNotif === 'granted' && (
            <span className="muted" style={{ fontSize: 13 }}>
              <span className="ms" aria-hidden style={{ fontSize: 16, verticalAlign: -3 }}>notifications_active</span> Notifikasi aktif
            </span>
          )}
        </div>
        {!!data?.masukMenunggu && (
          <button type="button" className="fin-masuk" onClick={() => nav('/finance/masuk')}>
            <span className="ms" aria-hidden>
              price_check
            </span>
            <span>
              <b>{data.masukMenunggu} pembayaran beli emas menunggu verifikasi uang masuk</b>
              <span className="muted">Logam mulia baru diserahkan ke pembeli setelah Anda memastikan uangnya masuk.</span>
            </span>
            <span className="btn sm">Verifikasi</span>
          </button>
        )}
        <div className="fin-stats">
          {(['menunggu_pembayaran', 'lunas'] as TxStatus[]).map((k) => (
            <button key={k} className={`fin-stat ${status === k ? 'on' : ''}`} onClick={() => setStatus(k)}>
              <span className="muted">{TABS.find((t) => t.key === k)!.label}</span>
              <b>{rs[k]?.n ?? 0}</b>
              <span>{rupiah(rs[k]?.total ?? 0)}</span>
            </button>
          ))}
        </div>
        {!!data?.rekap.length && (
          <RekapPetugas
            rekap={data.rekap}
            oleh={oleh}
            setOleh={setOleh}
            cakupan={branch ? 'cabang terpilih' : grupNama ? `cabang grup ${grupNama}` : 'semua cabang'}
          />
        )}
        <div className="row" style={{ flexWrap: 'wrap', gap: 10, alignItems: 'center', margin: '16px 0' }}>
          <div className="chips" style={{ margin: 0 }}>
            {TABS.map((t) => (
              <button key={t.key} className={`chip ${status === t.key ? 'on' : ''}`} onClick={() => setStatus(t.key)}>
                {t.label}
              </button>
            ))}
          </div>
          <select
            className="in"
            style={{ width: 270 }}
            value={grup ?? ''}
            onChange={(e) => (setGrup(e.target.value), setBranch(''))}
            aria-label="Grup cabang"
          >
            <option value="">Semua grup</option>
            {grupList.map((g) => (
              <option key={g.id} value={g.id}>
                Grup {g.nama} · {g.n_cabang} cabang{g.id === data?.grup?.id ? ' (grup saya)' : ''}
              </option>
            ))}
          </select>
          <select className="in" style={{ width: 240 }} value={branch} onChange={(e) => setBranch(e.target.value)}>
            <option value="">{grupNama ? `Semua cabang grup ${grupNama}` : 'Semua cabang'}</option>
            {cabangPilihan.map((b) => (
              <option key={b.id} value={b.id}>
                {b.nama}
              </option>
            ))}
          </select>
          <input className="in" style={{ width: 240 }} placeholder="Cari no. transaksi / nama" value={query} onChange={(e) => setQuery(e.target.value)} />
          <select className="in" style={{ width: 220 }} value={oleh} onChange={(e) => setOleh(e.target.value)} aria-label="Dibayar oleh">
            <option value="">Dibayar oleh: semua</option>
            {(data?.rekap ?? []).map((r) => (
              <option key={r.id} value={r.id}>
                {r.nama}
              </option>
            ))}
          </select>
          <label className="muted" style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
            <input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /> tampilkan transaksi demo
          </label>
        </div>
        <div className="fin-periode">
          <span className="fin-periode-label">Periode</span>
          <select className="in" value={tgl} onChange={(e) => setTgl(e.target.value as 'tx' | 'bayar')} aria-label="Tanggal yang disaring">
            <option value="tx">Tanggal transaksi</option>
            <option value="bayar">Tanggal dibayar</option>
          </select>
          <input className="in" type="date" value={dari} max={sampai || undefined} onChange={(e) => setDari(e.target.value)} aria-label="Dari tanggal" />
          <span className="muted">s.d.</span>
          <input className="in" type="date" value={sampai} min={dari || undefined} onChange={(e) => setSampai(e.target.value)} aria-label="Sampai tanggal" />
          {PERIODE.map((p) => {
            const on = dari === p.dari() && sampai === p.sampai();
            return (
              <button key={p.label} type="button" className={`chip ${on ? 'on' : ''}`} onClick={() => (setDari(p.dari()), setSampai(p.sampai()))}>
                {p.label}
              </button>
            );
          })}
          {(dari || sampai) && (
            <button type="button" className="chip" onClick={() => (setDari(''), setSampai(''))}>
              Semua tanggal
            </button>
          )}
          <span className="grow" />
          <button type="button" className="btn ghost sm" disabled={!!mengekspor} onClick={() => void ekspor('xlsx')} title="Unduh daftar sesuai filter sebagai Excel">
            <span className="ms" aria-hidden>table_view</span> {mengekspor === 'xlsx' ? 'Menyiapkan…' : 'Excel'}
          </button>
          <button type="button" className="btn ghost sm" disabled={!!mengekspor} onClick={() => void ekspor('pdf')} title="Unduh daftar sesuai filter sebagai PDF">
            <span className="ms" aria-hidden>picture_as_pdf</span> {mengekspor === 'pdf' ? 'Menyiapkan…' : 'PDF'}
          </button>
        </div>
        {!demo && !!data?.demoPerlu && (
          <div className="muted" style={{ fontSize: 13, margin: '-4px 0 12px' }}>
            Ada {data.demoPerlu} transaksi demo (akun CS demo) yang menunggu pembayaran dan tidak dihitung di atas.{' '}
            <a href="#" onClick={(e) => (e.preventDefault(), setDemo(true))}>
              Tampilkan transaksi demo
            </a>
          </div>
        )}

        <div className="row" style={{ alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
          <div className="card fin-table-wrap" style={{ flex: 2, minWidth: 520 }}>
            {!data ? (
              <div className="body muted">Memuat…</div>
            ) : !data.rows.length ? (
              <div className="body muted">Tidak ada transaksi.</div>
            ) : (
              <table className="items stackable">
                <thead>
                  <tr>
                    <th>Transaksi</th>
                    <th>Penjual</th>
                    <th>Cabang</th>
                    <th>Dibayar ke</th>
                    <th className="num">Jumlah</th>
                    <th>Status</th>
                    <th>Dibayar oleh</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={r.id} className={sel === r.id ? 'sel' : ''} onClick={() => setSel(r.id)} style={{ cursor: 'pointer' }}>
                      <td data-label="Transaksi">
                        <b>{r.no}</b>
                        {r.demo && <span className="pill live" style={{ marginLeft: 6 }}>DEMO</span>}
                        {r.revisi_n > 0 && <span className="pill revisi" style={{ marginLeft: 6 }}>Direvisi{r.revisi_n > 1 ? ` ${r.revisi_n}×` : ''}</span>}
                        {r.pegang_nama && r.pegang_by !== me?.staff.id && (
                          <div className="fin-pegang">
                            <span className="ms" aria-hidden>lock</span> dipegang {r.pegang_nama}
                          </div>
                        )}
                        <div className="muted" style={{ fontSize: 12 }}>{fmtDate(r.signed_at ?? r.created_at)}</div>
                      </td>
                      <td data-label="Penjual">{r.nama}</td>
                      <td data-label="Cabang" className="fin-cabang">
                        {r.branch.replace(/^RAJA EMAS\s*-\s*/i, '')}
                        <div className="muted" style={{ fontSize: 12 }}>
                          {r.counter} · {r.staff}
                        </div>
                      </td>
                      <td data-label="Dibayar ke">
                        {r.bank ? (
                          <>
                            {r.bank.bank} <b>{r.bank.norek}</b>
                            <div>
                              <RekeningBadge v={r.bank.validasi} compact />
                            </div>
                          </>
                        ) : (
                          <b>Tunai di counter</b>
                        )}
                      </td>
                      <td className="num" data-label="Jumlah">
                        <b>{rupiah(r.total)}</b>
                      </td>
                      <td data-label="Status">
                        <span className={`pill ${r.status === 'lunas' ? 'ok' : r.status === 'dibayar' ? 'live' : 'bad'}`}>{STATUS_LABEL[r.status]}</span>
                      </td>
                      <td data-label="Dibayar oleh">
                        {r.paid_by_nama ?? <span className="muted">–</span>}
                        {r.paid_at && <div className="muted" style={{ fontSize: 12 }}>{fmtDate(r.paid_at)}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <div style={{ flex: 1, minWidth: 340 }}>
            {row ? <Detail key={row.id} row={row} onDone={(m) => (showToast(m), load())} onError={showToast} /> : <div className="card"><div className="body muted">Pilih transaksi untuk membayar atau melihat bukti.</div></div>}
          </div>
        </div>
      </div>
      {toast}
    </>
  );
}

function Detail({ row, onDone, onError }: { row: Row; onDone: (msg: string) => void; onError: (msg: string) => void }) {
  const [bukti, setBukti] = useState<string | null>(null);
  const [ttd, setTtd] = useState<string | null>(null);
  const [tandaTangan, setTandaTangan] = useState(false);
  const [busy, setBusy] = useState(false);
  // send back to the branch: reason + to whom (Head Store checks it first, or straight to the CS)
  const [kembali, setKembali] = useState(false);
  const [alasanKembali, setAlasanKembali] = useState('');
  const [keKembali, setKeKembali] = useState<'headstore' | 'cs'>('headstore');
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setBukti(null);
    setTtd(null);
    setTandaTangan(false);
  }, [row.id]);
  // Take the hold while this transaction is open (renewed every minute), release it when leaving. Held by someone
  // else: the actions stay locked until they release it or their hold goes idle.
  const [lain, setLain] = useState<string | null>(null);
  useEffect(() => {
    let aktif = true;
    const ambil = () =>
      api<{ ok: boolean; oleh?: string }>(`/api/finance/tx/${row.id}/pegang`, { body: {} }).then(
        (r) => aktif && setLain(r.ok ? null : (r.oleh ?? 'petugas lain')),
        () => {},
      );
    ambil();
    const t = setInterval(ambil, 60_000);
    return () => {
      aktif = false;
      clearInterval(t);
      api(`/api/finance/tx/${row.id}/lepas`, { body: {} }).catch(() => {});
    };
  }, [row.id]);
  const terkunci = !!lain;
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    setBusy(true);
    try {
      await fn();
      onDone(msg);
    } catch (e: any) {
      onError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const cash = !row.bank;
  return (
    <div className="card">
      <header>
        {row.no} <span className={`pill ${row.status === 'lunas' ? 'ok' : row.status === 'dibayar' ? 'live' : 'bad'}`}>{STATUS_LABEL[row.status]}</span>
      </header>
      <div className="body">
        {row.revisi_at && row.revisi_dari && (
          <div style={{ marginBottom: 12 }}>
            <RevisiInfo
              r={{ ke: row.revisi_ke, dari: row.revisi_dari, alasan: row.revisi_alasan ?? '', oleh: row.revisi_oleh, at: row.revisi_at, n: row.revisi_n, ubah: row.revisi_ubah }}
            />
          </div>
        )}
        {lain && (
          <div className="banner warn" style={{ marginBottom: 12 }}>
            <span className="ms" aria-hidden>lock</span>
            <span>
              Sedang dipegang <b>{lain}</b>. Pembayaran, tanda tangan, dan pembatalan terkunci sampai dilepas (otomatis setelah 15 menit tanpa kegiatan).
            </span>
          </div>
        )}
        <div className="total-card" style={{ marginBottom: 12 }}>
          <div className="eyebrow">Dibayarkan ke {row.nama}</div>
          <div className="big">{rupiah(row.total)}</div>
          {row.bank ? (
            <div style={{ fontSize: 15 }}>
              {row.bank.bank} · <b style={{ letterSpacing: 1 }}>{row.bank.norek}</b> a.n. {row.bank.atasNama}
              <div style={{ marginTop: 6 }}>
                <RekeningBadge v={row.bank.validasi} />
              </div>
              <div>
                <button className="btn gold sm" style={{ marginTop: 8 }} onClick={() => navigator.clipboard.writeText(row.bank!.norek)}>
                  Salin nomor rekening
                </button>
              </div>
            </div>
          ) : (
            <div>
              Penjual memilih tunai — dibayar CS di counter {row.counter}.
              {row.tunai_ditinggal && row.status === 'menunggu_pembayaran' && (
                <div className="error" style={{ marginTop: 6 }}>
                  CS sudah menutup layanan sebelum penyerahan uang tunai dicatat. Pastikan uang sudah diterima penjual, lalu tandai sudah dibayar.
                </div>
              )}
            </div>
          )}
        </div>
        <dl className="kv" style={{ fontSize: 14 }}>
          <dt>Cabang</dt>
          <dd>
            {row.branch} · {row.counter}
          </dd>
          <dt>CS</dt>
          <dd>{row.staff}</dd>
          <dt>HP penjual</dt>
          <dd>{row.hp || '–'}</dd>
          <dt>Disetujui</dt>
          <dd>{fmtDate(row.signed_at ?? row.created_at)}</dd>
          {row.hs_validated_at && (
            <>
              <dt>Head Store</dt>
              <dd>
                ✓ {row.hs_validated_nama} · {new Date(row.hs_validated_at).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}
              </dd>
            </>
          )}
          {row.paid_at && (
            <>
              <dt>Dibayar</dt>
              <dd>
                {new Date(row.paid_at).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}
                {row.paid_by_nama && (
                  <>
                    {' '}
                    oleh <b>{row.paid_by_nama}</b>
                  </>
                )}
              </dd>
            </>
          )}
          {row.received_at && (
            <>
              <dt>Tanda terima</dt>
              <dd>{fmtDate(row.received_at)}</dd>
            </>
          )}
        </dl>

        {row.status === 'menunggu_pembayaran' && (
          <>
            <div
              className="panel"
              style={{ minHeight: 120, cursor: 'pointer', background: '#fffaf0', color: 'var(--ink)', border: '2px dashed var(--gold)', marginTop: 12 }}
              onClick={() => fileRef.current?.click()}
            >
              {bukti && bukti.startsWith('data:image') ? (
                <img src={bukti} alt="Bukti transfer" style={{ objectFit: 'contain' }} />
              ) : (
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: 26 }}>🧾</div>
                  <b>{bukti ? 'PDF bukti dipilih' : cash ? 'Foto bukti serah terima uang (wajib)' : 'Pilih bukti transfer (JPG, PNG, PDF)'}</b>
                </div>
              )}
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,application/pdf"
              hidden
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) setBukti(await fileToDataUrl(f));
                e.target.value = '';
              }}
            />
            <button
              className="btn gold"
              style={{ marginTop: 10, width: '100%' }}
              disabled={terkunci || busy || !bukti}
              onClick={() => act(() => api(`/api/finance/tx/${row.id}/paid`, { body: { bukti: bukti ?? undefined } }), 'Dibayar — transaksi selesai, penjual menerima WhatsApp')}
            >
              {cash ? 'Tandai sudah dibayar tunai' : 'Simpan bukti & tandai dibayar'}
            </button>
          </>
        )}

        <div style={{ marginTop: 10 }}>
          <ChatTombol txId={row.id} label="Chat dengan cabang tentang transaksi ini" />
        </div>
        {row.status === 'menunggu_pembayaran' && !row.paid_at && (
          <div className="fin-kembali">
            {!kembali ? (
              <button className="btn ghost sm" disabled={terkunci || busy} onClick={() => setKembali(true)}>
                <span className="ms" aria-hidden>undo</span> Kembalikan ke cabang (data tidak sesuai)
              </button>
            ) : (
              <>
                <label className="f">Apa yang tidak sesuai atau kurang?</label>
                <textarea
                  className="in"
                  rows={2}
                  maxLength={300}
                  value={alasanKembali}
                  onChange={(e) => setAlasanKembali(e.target.value)}
                  placeholder="mis. nama rekening beda dengan KTP, foto barang buram"
                  style={{ width: '100%' }}
                />
                <div className="chips" style={{ margin: '8px 0' }}>
                  <button type="button" className={`chip ${keKembali === 'headstore' ? 'on' : ''}`} onClick={() => setKeKembali('headstore')}>
                    Ke Head Store
                  </button>
                  <button type="button" className={`chip ${keKembali === 'cs' ? 'on' : ''}`} onClick={() => setKeKembali('cs')}>
                    Langsung ke CS
                  </button>
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <button
                    className="btn sm"
                    disabled={terkunci || busy || alasanKembali.trim().length < 5}
                    onClick={() =>
                      act(
                        () => api(`/api/finance/tx/${row.id}/kembalikan`, { body: { alasan: alasanKembali, ke: keKembali } }),
                        `${row.no} dikembalikan ke ${keKembali === 'cs' ? 'CS' : 'Head Store'} untuk revisi`,
                      )
                    }
                  >
                    Kembalikan
                  </button>
                  <button className="btn ghost sm" onClick={() => setKembali(false)}>
                    Batal
                  </button>
                </div>
                <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>
                  Transaksi kembali menunggu validasi Head Store; setelah diperbaiki dan divalidasi lagi, muncul lagi di daftar perlu dibayar.
                </p>
              </>
            )}
          </div>
        )}
        {row.paidProofUrl && (
          // the proof itself on the page (a PDF stays a link): cash paid by CS at the counter, or a transfer
          <div className="fin-bukti">
            <span className="muted">
              Bukti {cash ? 'serah terima tunai' : 'transfer'}
              {row.paid_by_nama ? ` · ${row.paid_by_nama}` : ''}
            </span>
            {/\.pdf(\?|$)/i.test(row.paidProofUrl) ? (
              <a href={row.paidProofUrl} target="_blank" rel="noreferrer">
                Buka bukti (PDF)
              </a>
            ) : (
              <a href={row.paidProofUrl} target="_blank" rel="noreferrer">
                <img src={row.paidProofUrl} alt={`Bukti ${cash ? 'serah terima tunai' : 'transfer'}`} />
              </a>
            )}
          </div>
        )}
        {(row.status === 'dibayar' || row.status === 'lunas') && row.paid_at && !row.received_at && (
          <button
            className="btn ghost sm"
            disabled={terkunci || busy}
            onClick={() => {
              const alasan = prompt('Alasan membatalkan status dibayar (mis. transfer gagal, salah bukti)?');
              if (alasan) act(() => api(`/api/finance/tx/${row.id}/batal-bayar`, { body: { alasan } }), 'Kembali ke: menunggu pembayaran');
            }}
          >
            Batalkan status dibayar
          </button>
        )}
        <div className="ttd-pusat">
          <b>Tanda tangan Pusat di nota</b>{' '}
          {row.pusat_ttd_at ? (
            <span className="pill ok">
              ✓ {row.pusat_ttd_nama} · {new Date(row.pusat_ttd_at).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}
            </span>
          ) : !row.hs_validated_at ? (
            <span className="muted">setelah Head Store memvalidasi</span>
          ) : tandaTangan ? (
            <>
              <div style={{ marginTop: 8 }}>
                <SignaturePad onChange={setTtd} />
              </div>
              <div className="row" style={{ gap: 8, marginTop: 8 }}>
                <button
                  className="btn sm"
                  disabled={terkunci || busy || !ttd}
                  onClick={() => act(() => api(`/api/finance/tx/${row.id}/ttd-pusat`, { body: { ttd } }), 'Nota ditandatangani Pusat')}
                >
                  Simpan tanda tangan
                </button>
                <button className="btn ghost sm" onClick={() => setTandaTangan(false)}>
                  Batal
                </button>
              </div>
            </>
          ) : (
            <button className="btn ghost sm" disabled={terkunci} onClick={() => setTandaTangan(true)}>
              Tanda tangani sebagai Pusat
            </button>
          )}
        </div>
        <p style={{ marginBottom: 0 }}>
          <a href={row.notaUrl} target="_blank">
            Buka nota
          </a>
        </p>
      </div>
    </div>
  );
}
