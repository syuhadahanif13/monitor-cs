// Finance (pusat = every branch, or one finance_grup's branches): sell transactions once the seller signed the agreement and the branch's
// Head Store validated them. Finance pays out (uploads the transfer proof — the transaction is then done
// and the seller gets WhatsApp) and can undo a payout recorded by mistake.
// Layout from Figma "Finance monitoring": a list on the left (tabs, search, branch), the transaction on the right.
import { bukaBerkas } from '../../components/BerkasWajib';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { STATUS_LABEL, jumlahSplit, rupiah, type Revisi, type Transaction, type TxStatus, BERKAS_LABEL, type JenisBerkas } from '@rajaemas/shared';
import { api, fmtDate, getToken, unduh } from '../../api';
import { RekeningBadge, TopBar, useJudul, useToast } from '../../components/ui';
import AdminLinks from './AdminLinks';
import { SignaturePad } from '../../components/SignaturePad';
import { ChatTxMenu, dengarBukaTx } from '../../components/Chat';
import RevisiInfo from '../../components/RevisiInfo';
import { Dialog } from './HeadStore';
import { pollSaatTerlihat } from '../../poll';

interface Row {
  id: string;
  no: string;
  status: TxStatus;
  total: number;
  bank: Transaction['bank'];
  /** Dana dibagi ke dua rekening: rekening kedua dan jumlah ke rekening 1 (sisanya ke rekening 2). */
  bank2?: Transaction['bank'];
  split?: { jumlah1: number } | null;
  paidProof2Url?: string | null;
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
  /** Jual: required letters uploaded (parent's consent, Surat Kuasa, the owner's KTP) */
  berkas?: JenisBerkas[];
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

const cabangPendek = (n: string) => n.replace(/^RAJA EMAS\s*-\s*/i, '');
const tglPendek = (iso: string) => new Date(iso).toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Jakarta' });
const tglJam = (iso: string) =>
  new Date(iso).toLocaleString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' });
const namaDepan = (n: string | null) => (n ?? '').split(/\s+/)[0] || '–';
const PERAN_LABEL: Record<string, string> = { finance: 'Finance', superadmin: 'Admin pusat', cs: 'CS', admin: 'Admin cabang' };

/** Transfer payouts per finance officer, folded to one line; open, a card per officer who paid something.
 *  A card opens Selesai filtered to that officer (again: the filter is cleared). */
function RekapPetugas({ rekap, oleh, pilih }: { rekap: Rekap[]; oleh: string; pilih: (id: string) => void }) {
  const [buka, setBuka] = useState(false);
  const aktif = rekap.filter((r) => r.n > 0).sort((a, b) => b.total - a.total || b.n - a.n);
  const totalN = aktif.reduce((s, r) => s + r.n, 0);
  const totalRp = aktif.reduce((s, r) => s + r.total, 0);
  return (
    <section className={`fin2-rekap ${buka ? 'buka' : ''}`}>
      <button type="button" className="fin2-rekap-kepala" onClick={() => setBuka(!buka)} aria-expanded={buka}>
        <span>
          <b>Pembayaran per petugas</b>
          <span>
            <i className="fin2-titik"> · </i>selesai {totalN} transaksi · {rupiah(totalRp)}
          </span>
        </span>
        <img src="/figma-cs/chevron-bawah.svg" alt="" width={20} height={20} />
      </button>
      {buka &&
        (aktif.length ? (
          <div className="fin2-rekap-isi">
            {aktif.map((r) => (
              <button key={r.id} type="button" className={`fin2-petugas ${oleh === r.id ? 'on' : ''}`} onClick={() => pilih(r.id)} aria-pressed={oleh === r.id}>
                <span>
                  <b>{r.nama}</b>
                  <span>
                    {r.n} transaksi{r.n_hari_ini > 0 ? ` · +${r.n_hari_ini} hari ini` : ''}
                  </span>
                </span>
                <span>
                  <span>{PERAN_LABEL[r.role] ?? r.role}</span>
                  <b>{rupiah(r.total)}</b>
                </span>
              </button>
            ))}
          </div>
        ) : (
          <p className="fin2-rekap-kosong">Belum ada pembayaran transfer pada periode ini.</p>
        ))}
    </section>
  );
}

const TABS: { key: string; label: string }[] = [
  { key: 'menunggu_pembayaran', label: 'Proses' },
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

/**
 * A pasted image (screenshot of the banking app, Ctrl+V / Cmd+V) as an upload. The server takes JPG and PNG, so
 * other image types (WebP, GIF, …) are redrawn as PNG.
 */
async function gambarTempel(f: File): Promise<{ url: string; nama: string; ukuran: number }> {
  const jam = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).replace(/\D/g, '');
  if (f.type === 'image/png' || f.type === 'image/jpeg') {
    return { url: await fileToDataUrl(f), nama: `tempel-${jam}.${f.type === 'image/png' ? 'png' : 'jpg'}`, ukuran: f.size };
  }
  const bmp = await createImageBitmap(f);
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext('2d')!.drawImage(bmp, 0, 0);
  const url = c.toDataURL('image/png');
  return { url, nama: `tempel-${jam}.png`, ukuran: Math.round((url.length - 22) * 0.75) };
}

interface Saring {
  grup: string;
  branch: string;
  oleh: string;
  tgl: 'tx' | 'bayar';
  dari: string;
  sampai: string;
  demo: boolean;
}

export default function Finance() {
  const nav = useNavigate();
  const [me, setMe] = useState<{ staff: { id: string; nama: string; role: string } } | null>(null);
  const [branches, setBranches] = useState<{ id: string; nama: string; grup_id: string | null }[]>([]);
  // group = category filter; an account in a group starts on its own group ('' = all branches, null = not loaded)
  const [grupList, setGrupList] = useState<{ id: string; nama: string; jam: string | null; n_cabang: number }[]>([]);
  const [grupMilik, setGrupMilik] = useState('');
  const [grup, setGrup] = useState<string | null>(null);
  const [gagal, setGagal] = useState<string | null>(null);
  const [status, setStatus] = useState('menunggu_pembayaran');
  const [branch, setBranch] = useState('');
  const [query, setQuery] = useState('');
  const [demo, setDemo] = useState(false);
  const [oleh, setOleh] = useState('');
  const [dari, setDari] = useState('');
  const [sampai, setSampai] = useState('');
  const [tgl, setTgl] = useState<'tx' | 'bayar'>('tx');
  const [panel, setPanel] = useState(false);
  const [data, setData] = useState<Data | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  // phones: the list on its own; a tap opens the payment full screen
  const [mDet, setMDet] = useState(false);
  useEffect(() => {
    document.body.classList.toggle('fin2-mdet-buka', mDet);
    return () => document.body.classList.remove('fin2-mdet-buka');
  }, [mDet]);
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
        setGagal(null);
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
      .catch((e) => (setGagal(e.message), showToast(e.message)));

  useEffect(() => {
    if (!getToken()) {
      nav('/admin/login?next=/finance');
      return;
    }
    api('/api/me').then(setMe, () => nav('/admin/login?next=/finance'));
    api<{ id: string; nama: string; grup_id: string | null }[]>('/api/finance/branches').then(setBranches, () => {});
    api<{ milik: string | null; grup: { id: string; nama: string; jam: string | null; n_cabang: number }[] }>('/api/finance/grup').then(
      (g) => (setGrupList(g.grup), setGrupMilik(g.milik ?? ''), setGrup(g.milik ?? '')),
      () => setGrup(''),
    );
  }, []);
  useEffect(() => {
    if (grup === null) return;
    load();
    return pollSaatTerlihat(load, 60_000); // payouts change at the counters too
    // grup null → '' (an account without a group) leaves `saringan` unchanged: without grup === null here the list never loaded
  }, [saringan, grup === null]);
  // the first transaction of the list is open; another one once the open one leaves the list
  useEffect(() => {
    if (data && !data.rows.some((r) => r.id === sel) && !(tujuan.current && data.rows.some((r) => r.id === tujuan.current))) setSel(data.rows[0]?.id ?? null);
  }, [data]);

  // a transaction card in the chat opens the transaction here: from the "Semua" list, filters cleared
  const tujuan = useRef<string | null>(null);
  useEffect(
    () =>
      dengarBukaTx((id) => {
        setMDet(true);
        if (data?.rows.some((r) => r.id === id)) return setSel(id);
        tujuan.current = id;
        setStatus('');
        setQuery('');
        setBranch('');
        setOleh('');
      }),
    [data],
  );
  useEffect(() => {
    if (data && tujuan.current && data.rows.some((r) => r.id === tujuan.current)) {
      setSel(tujuan.current);
      tujuan.current = null;
    }
  }, [data]);
  const row = data?.rows.find((r) => r.id === sel) ?? null;
  const rs = data?.ringkasan ?? {};
  const perlu = rs.menunggu_pembayaran?.n ?? 0;
  useJudul(`${perlu ? `(${perlu}) ` : ''}Finance · Raja Emas`);
  const grupNama = grupList.find((g) => g.id === grup)?.nama;
  const nFilter = (grup !== grupMilik ? 1 : 0) + (dari || sampai ? 1 : 0) + (demo ? 1 : 0) + (branch ? 1 : 0) + (oleh && status !== 'menunggu_pembayaran' ? 1 : 0);
  const n = (k: string) => (k ? (rs[k as TxStatus]?.n ?? 0) : Object.values(rs).reduce((a, v) => a + (v?.n ?? 0), 0));

  return (
    <>
      <TopBar where={<span>{data?.grup ? `Grup ${data.grup.nama}` : grupNama ? `Grup ${grupNama}` : 'Semua cabang'}</span>} right={<AdminLinks role={me?.staff.role} nama={me?.staff.nama} />} />
      <div className={`page hsv fin2 ${mDet && row ? 'fin2-mdet' : ''}`}>
        <div className="hsv-judul">
          <h1>Pembayaran</h1>
          {data && (
            <span className="hsv-ringkas" role="status">
              <span className="ms" aria-hidden>
                info
              </span>
              {perlu ? (
                <span>
                  {perlu} perlu diproses · <b>{rupiah(rs.menunggu_pembayaran?.total ?? 0)}</b>
                </span>
              ) : (
                <span>Tidak ada yang perlu diproses</span>
              )}
            </span>
          )}
          <span className="grow" />
          {bisaNotif && izinNotif === 'default' && (
            <button className="btn ghost fin2-notif" onClick={() => Notification.requestPermission().then(setIzinNotif)}>
              <span className="ms" aria-hidden>
                notifications
              </span>
              Aktifkan notifikasi
            </button>
          )}
          {izinNotif === 'granted' && (
            <span className="fin2-notif-aktif">
              <span className="ms" aria-hidden>
                notifications_active
              </span>
              Notifikasi aktif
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
        {!!data?.rekap.length && (
          <RekapPetugas
            rekap={data.rekap}
            oleh={oleh}
            pilih={(id) => (oleh === id ? setOleh('') : (setOleh(id), setStatus('lunas')))}
          />
        )}

        <div className="hsv-grid fin2-grid">
          <section className="hsv-kartu hsv-antrian" aria-label="Daftar transaksi">
            <div className="hsv-tab" role="tablist">
              {TABS.map((t) => (
                <button key={t.key} type="button" role="tab" aria-selected={status === t.key} className={status === t.key ? 'on' : ''} onClick={() => setStatus(t.key)}>
                  {t.label}
                  {data ? <span> ({n(t.key)})</span> : null}
                </button>
              ))}
            </div>
            <div className="fin2-alat">
              <div className="hsv-cari">
                <span className="ms" aria-hidden>
                  search
                </span>
                <input placeholder="Cari no. transaksi atau nama" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Cari transaksi" />
              </div>
              <button type="button" className={`fin2-filter ${nFilter ? 'on' : ''}`} onClick={() => setPanel(true)} title="Cabang, petugas, grup, periode, unduh" aria-label={nFilter ? `Filter, ${nFilter} aktif` : 'Filter'}>
                <img src="/figma-cs/filter.svg" alt="" width={20} height={20} />
                {!!nFilter && <span>{nFilter}</span>}
              </button>
            </div>
            {!demo && !!data?.demoPerlu && (
              <p className="fin2-demo">
                {data.demoPerlu} transaksi demo disembunyikan ·{' '}
                <button type="button" className="btn-teks" onClick={() => setDemo(true)}>
                  Tampilkan
                </button>
              </p>
            )}
            <div className="hsv-daftar">
              {!data ? (
                <p className="hsv-kosong">{gagal ?? 'Memuat…'}</p>
              ) : !data.rows.length ? (
                <p className="hsv-kosong">{query || branch || oleh ? 'Tidak ada transaksi yang cocok.' : status === 'menunggu_pembayaran' ? 'Tidak ada yang perlu dibayar.' : 'Belum ada transaksi.'}</p>
              ) : (
                data.rows.map((r) => (
                  <button key={r.id} type="button" className={`hsv-baris ${sel === r.id ? 'sel' : ''}`} onClick={() => (setSel(r.id), setMDet(true), window.matchMedia('(max-width: 767px)').matches && window.scrollTo(0, 0))} aria-current={sel === r.id}>
                    <span className="hsv-baris-atas">
                      <b>{r.nama}</b>
                      <b>{rupiah(r.total)}</b>
                    </span>
                    <span className="hsv-baris-bawah">
                      <span className="grow fin2-sub">
                        {r.bank ? 'Transfer' : 'Tunai'} · {cabangPendek(r.branch)} ·{' '}
                        {r.paid_at ? `dibayar${r.paid_by_nama ? ` ${namaDepan(r.paid_by_nama)}` : ''} ${tglPendek(r.paid_at)}` : tglPendek(r.created_at)}
                      </span>
                      {status === '' && <span className={`hsv-tag ${r.status === 'menunggu_pembayaran' ? 'wait' : r.status === 'lunas' || r.status === 'dibayar' ? 'ok' : ''}`}>{r.status === 'menunggu_pembayaran' ? 'Perlu dibayar' : r.status === 'lunas' ? 'Selesai' : STATUS_LABEL[r.status]}</span>}
                      {r.revisi_n > 0 && <span className="hsv-tag info">Direvisi{r.revisi_n > 1 ? ` ${r.revisi_n}×` : ''}</span>}
                      {r.demo && <span className="hsv-tag">Demo</span>}
                      {r.pegang_nama && r.pegang_by !== me?.staff.id && (
                        <span className="hsv-tag" title={`Sedang dipegang ${r.pegang_nama}`}>
                          <span className="ms" aria-hidden style={{ fontSize: 14 }}>
                            lock
                          </span>
                          {namaDepan(r.pegang_nama)}
                        </span>
                      )}
                    </span>
                  </button>
                ))
              )}
            </div>
          </section>
          <section className="hsv-kartu hsv-detail" aria-label="Detail transaksi">
            {row && (
              <div className="fin2-mkembali">
                <button type="button" aria-label="Kembali ke daftar" onClick={() => setMDet(false)}>
                  <span className="ms">arrow_back</span>
                </button>
                Detail pembayaran
              </div>
            )}
            {row ? (
              <Detail key={row.id} row={row} onDone={(m) => (showToast(m), load())} onError={showToast} />
            ) : (
              <p className="hsv-kosong tengah">{data ? 'Pilih transaksi di daftar.' : gagal ? '' : 'Memuat…'}</p>
            )}
          </section>
        </div>
      </div>
      {panel && (
        <PanelFilter
          awal={{ grup: grup ?? '', branch, oleh, tgl, dari, sampai, demo }}
          grupMilik={grupMilik}
          grupList={grupList}
          cabangList={branches}
          rekap={data?.rekap ?? []}
          bayarOleh={status !== 'menunggu_pembayaran'}
          saringan={saringan}
          onError={showToast}
          onClose={() => setPanel(false)}
          onApply={(f) => {
            setBranch(f.grup !== grup && !branches.some((b) => b.id === f.branch && b.grup_id === f.grup) ? '' : f.branch);
            setOleh(f.oleh);
            setGrup(f.grup);
            setTgl(f.tgl);
            setDari(f.dari);
            setSampai(f.sampai);
            setDemo(f.demo);
            setPanel(false);
          }}
        />
      )}
      {toast}
    </>
  );
}

/** Less-used filters (group, period, demo) and the download of the list, in a side panel like Riwayat's. */
function PanelFilter({
  awal,
  grupMilik,
  grupList,
  cabangList,
  rekap,
  bayarOleh,
  saringan,
  onApply,
  onClose,
  onError,
}: {
  awal: Saring;
  grupMilik: string;
  grupList: { id: string; nama: string; n_cabang: number }[];
  cabangList: { id: string; nama: string; grup_id: string | null }[];
  rekap: Rekap[];
  bayarOleh: boolean;
  saringan: string;
  onApply: (f: Saring) => void;
  onClose: () => void;
  onError: (m: string) => void;
}) {
  const [f, setF] = useState(awal);
  const [mengekspor, setMengekspor] = useState('');
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);
  const ekspor = async (format: 'xlsx' | 'pdf') => {
    setMengekspor(format);
    try {
      await unduh(`/api/finance/export?${saringan}&format=${format}`, `Pembayaran-penjual.${format}`);
    } catch (e: any) {
      onError(e.message);
    } finally {
      setMengekspor('');
    }
  };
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
            <span>Grup cabang</span>
            <select className="in" value={f.grup} onChange={(e) => setF({ ...f, grup: e.target.value })}>
              <option value="">Semua grup</option>
              {grupList.map((g) => (
                <option key={g.id} value={g.id}>
                  Grup {g.nama} · {g.n_cabang} cabang{g.id === grupMilik ? ' (grup saya)' : ''}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Cabang</span>
            <select className="in" value={f.branch} onChange={(e) => setF({ ...f, branch: e.target.value })}>
              {(() => {
                const daftar = f.grup ? cabangList.filter((b) => b.grup_id === f.grup) : cabangList;
                return (
                  <>
                    <option value="">Semua cabang ({daftar.length})</option>
                    {daftar.map((b) => (
                      <option key={b.id} value={b.id}>
                        {cabangPendek(b.nama)}
                      </option>
                    ))}
                  </>
                );
              })()}
            </select>
          </label>
          {bayarOleh && (
            <label>
              <span>Dibayar oleh</span>
              <select className="in" value={f.oleh} onChange={(e) => setF({ ...f, oleh: e.target.value })}>
                <option value="">Semua petugas</option>
                {rekap.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.nama}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            <span>Periode menurut</span>
            <select className="in" value={f.tgl} onChange={(e) => setF({ ...f, tgl: e.target.value as 'tx' | 'bayar' })}>
              <option value="tx">Tanggal transaksi</option>
              <option value="bayar">Tanggal dibayar</option>
            </select>
          </label>
          <div className="rw-tgl">
            <span>Tanggal</span>
            <div>
              <input className="in" type="date" aria-label="Dari tanggal" value={f.dari} max={f.sampai || undefined} onChange={(e) => setF({ ...f, dari: e.target.value })} />
              <span>–</span>
              <input className="in" type="date" aria-label="Sampai tanggal" value={f.sampai} min={f.dari || undefined} onChange={(e) => setF({ ...f, sampai: e.target.value })} />
            </div>
            <div className="fin2-periode">
              {PERIODE.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className={`chip ${f.dari === p.dari() && f.sampai === p.sampai() ? 'on' : ''}`}
                  onClick={() => setF({ ...f, dari: p.dari(), sampai: p.sampai() })}
                >
                  {p.label}
                </button>
              ))}
              <button type="button" className={`chip ${!f.dari && !f.sampai ? 'on' : ''}`} onClick={() => setF({ ...f, dari: '', sampai: '' })}>
                Semua
              </button>
            </div>
          </div>
          <label className="fin2-cek">
            <input type="checkbox" checked={f.demo} onChange={(e) => setF({ ...f, demo: e.target.checked })} /> Tampilkan transaksi demo
          </label>
          <div className="rw-tgl">
            <span>Unduh daftar (filter yang sedang dipakai)</span>
            <div>
              <button type="button" className="btn ghost fin2-unduh" disabled={!!mengekspor} onClick={() => void ekspor('xlsx')}>
                <span className="ms" aria-hidden>
                  table_view
                </span>
                {mengekspor === 'xlsx' ? 'Menyiapkan…' : 'Excel'}
              </button>
              <button type="button" className="btn ghost fin2-unduh" disabled={!!mengekspor} onClick={() => void ekspor('pdf')}>
                <span className="ms" aria-hidden>
                  picture_as_pdf
                </span>
                {mengekspor === 'pdf' ? 'Menyiapkan…' : 'PDF'}
              </button>
            </div>
          </div>
        </div>
        <div className="rw-panel-kaki">
          <button type="button" className="btn ghost" onClick={() => setF({ grup: grupMilik, branch: '', oleh: '', tgl: 'tx', dari: '', sampai: '', demo: false })}>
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

function Salin({ teks, label }: { teks: string; label: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className="fin2-salin"
      title={ok ? 'Tersalin' : label}
      aria-label={label}
      onClick={() => navigator.clipboard.writeText(teks).then(() => (setOk(true), setTimeout(() => setOk(false), 1500)))}
    >
      <span className="ms" aria-hidden>
        {ok ? 'check' : 'content_copy'}
      </span>
    </button>
  );
}

type Dlg = null | 'bayar' | 'kirim' | 'batal';
type Bukti = { url: string; nama: string; ukuran: number };

/** One payment proof: pick a file (or paste a picture on the page), shown as name and size with "Ganti". */
function UnggahBukti({ judul, tombol, bukti, onPilih, terkunci }: { judul: string; tombol: string; bukti: Bukti | null; onPilih: (b: Bukti) => void; terkunci: boolean }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const pdf = (u: string) => /\.pdf(\?|$)/i.test(u) || u.startsWith('data:application/pdf');
  return (
    <div className="fin2-blok">
      <div className="fin2-blok-judul">
        {judul}
        <span className="wajib">*</span>
      </div>
      {bukti ? (
        <div className="fin2-file">
          <span className="fin2-file-ikon">
            <span className="ms" aria-hidden>
              {pdf(bukti.url) ? 'picture_as_pdf' : 'image'}
            </span>
          </span>
          <span className="grow">
            <b>{bukti.nama}</b>
            <span>{Math.max(1, Math.round(bukti.ukuran / 1024))} KB</span>
          </span>
          <button type="button" className="btn-teks garis" onClick={() => fileRef.current?.click()}>
            Ganti
          </button>
        </div>
      ) : (
        <button type="button" className="fin2-unggah" disabled={terkunci} onClick={() => fileRef.current?.click()}>
          <span className="ms" aria-hidden>
            upload
          </span>
          <b>{tombol}</b>
          <span>JPG, PNG, atau PDF · atau tempel gambar ({/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'}+V)</span>
        </button>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="image/jpeg,image/png,application/pdf"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (f) onPilih({ url: await fileToDataUrl(f), nama: f.name, ukuran: f.size });
          e.target.value = '';
        }}
      />
    </div>
  );
}

function Detail({ row, onDone, onError }: { row: Row; onDone: (msg: string) => void; onError: (msg: string) => void }) {
  // One proof per transfer: two when the payout is divided over two accounts.
  const [buktiList, setBuktiList] = useState<(Bukti | null)[]>([null, null]);
  const bagi = row.bank && row.bank2 ? jumlahSplit(row.total, row.split) : null;
  const nBukti = bagi ? 2 : 1;
  const bukti = buktiList[0];
  const setBuktiKe = (i: number, b: Bukti | null) => setBuktiList((l) => l.map((x, j) => (j === i ? b : x)));
  const lengkap = buktiList.slice(0, nBukti).every(Boolean);
  const [ttd, setTtd] = useState<string | null>(null);
  const [tandaTangan, setTandaTangan] = useState(false);
  const [padKe, setPadKe] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dlg, setDlg] = useState<Dlg>(null);
  const [alasan, setAlasan] = useState('');
  const [ke, setKe] = useState<'cs' | 'headstore'>('cs');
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
      setDlg(null);
      onDone(msg);
    } catch (e: any) {
      onError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const tutup = () => (setDlg(null), setAlasan(''));
  const cash = !row.bank;
  const perlu = row.status === 'menunggu_pembayaran';
  const dibayar = (row.status === 'dibayar' || row.status === 'lunas') && !!row.paid_at;
  const [kelas, label] =
    row.status === 'menunggu_pembayaran'
      ? ['wait', 'Perlu dibayar']
      : row.status === 'lunas'
        ? ['ok', 'Selesai']
        : row.status === 'dibayar'
          ? ['info', STATUS_LABEL.dibayar]
          : row.status === 'batal'
            ? ['bad', STATUS_LABEL.batal]
            : ['', STATUS_LABEL[row.status]];
  const pdf = (u: string) => /\.pdf(\?|$)/i.test(u) || u.startsWith('data:application/pdf');
  // Paste the transfer proof straight from the clipboard (Ctrl+V / Cmd+V) anywhere on the page while it is still
  // to be paid; text pastes (into the reason box, the search) are left alone.
  useEffect(() => {
    if (!perlu || terkunci) return;
    const tempel = (e: ClipboardEvent) => {
      const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith('image/'));
      if (!f) return;
      e.preventDefault();
      // a pasted picture fills the first empty proof (rekening 1, then rekening 2)
      gambarTempel(f).then(
        (b) =>
          setBuktiList((l) => {
            const i = l.slice(0, nBukti).findIndex((x) => !x);
            return l.map((x, j) => (j === (i < 0 ? nBukti - 1 : i) ? b : x));
          }),
        () => onError('Gambar dari clipboard tidak bisa dibaca — simpan dulu sebagai file, lalu unggah'),
      );
    };
    window.addEventListener('paste', tempel);
    return () => window.removeEventListener('paste', tempel);
  }, [perlu, terkunci, row.id, nBukti]);

  const ttdPusat = (
    <div className="fin2-blok">
      <div className="fin2-blok-judul">Tanda tangan Pusat di nota</div>
      {row.pusat_ttd_at ? (
        <p className="fin2-ok">
          <span className="ms" aria-hidden>
            check
          </span>
          Ditandatangani {row.pusat_ttd_nama} · {tglJam(row.pusat_ttd_at)}
        </p>
      ) : !row.hs_validated_at ? (
        <p className="fin2-teks">Bisa setelah Head Store memvalidasi.</p>
      ) : tandaTangan ? (
        <>
          <div className="fin2-pad-kepala">
            <span>Tanda tangan Pusat</span>
            <button type="button" className="btn-teks" onClick={() => (setTtd(null), setPadKe(padKe + 1))}>
              Ulangi
            </button>
          </div>
          <div className="fin2-pad">
            <SignaturePad key={padKe} onChange={setTtd} />
          </div>
          <div className="fin2-pad-aksi">
            <button type="button" className="btn ghost" onClick={() => (setTandaTangan(false), setTtd(null))}>
              Batal
            </button>
            <button
              type="button"
              className="btn"
              disabled={terkunci || busy || !ttd}
              onClick={() => act(() => api(`/api/finance/tx/${row.id}/ttd-pusat`, { body: { ttd } }), 'Nota ditandatangani Pusat')}
            >
              Simpan tanda tangan
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="fin2-teks">Belum ditandatangani.</p>
          <button type="button" className="btn ghost fin2-pil" disabled={terkunci} onClick={() => setTandaTangan(true)}>
            <span className="ms" aria-hidden>
              signature
            </span>
            Tanda tangani sebagai Pusat
          </button>
        </>
      )}
    </div>
  );

  return (
    <>
      <div className="hsv-isi">
        <div className="hsv-kepala">
          <span className="grow">
            {row.no} · {tglPendek(row.created_at)} · {cabangPendek(row.branch)} · {row.staff}
          </span>
          {row.demo && <span className="hsv-tag">Demo</span>}
          <ChatTxMenu txId={row.id} cabang={cabangPendek(row.branch)} cs={row.staff} hs={row.hs_validated_nama} />
          <span className={`hsv-status ${kelas}`}>{label}</span>
        </div>
        <h2 className="hsv-nama">{row.nama}</h2>
        {lain && (
          <div className="hsv-info bad">
            <b>
              <span className="ms" aria-hidden>
                lock
              </span>
              Sedang dipegang {lain}
            </b>
            <span>Pembayaran, tanda tangan, dan pembatalan terkunci sampai dilepas (otomatis setelah 15 menit tanpa kegiatan).</span>
          </div>
        )}
        {row.revisi_at && row.revisi_dari && (
          <RevisiInfo r={{ ke: row.revisi_ke, dari: row.revisi_dari, alasan: row.revisi_alasan ?? '', oleh: row.revisi_oleh, at: row.revisi_at, n: row.revisi_n, ubah: row.revisi_ubah }} />
        )}

        <div className="fin2-jumlah">
          <div>
            <div className="hsv-label">{cash ? 'Dibayar tunai ke penjual' : 'Ditransfer ke penjual'}</div>
            <div className="fin2-baris">
              <span className="hsv-angka">{rupiah(row.total)}</span>
              {!cash && <Salin teks={String(row.total)} label="Salin jumlah" />}
            </div>
          </div>
          <div>
            {row.bank && row.bank2 && bagi ? (
              <div className="fin2-rek-dua">
                {([row.bank, row.bank2] as const).map((b, i) => (
                  <div key={i}>
                    <div className="hsv-label">
                      Rekening {i + 1} · <b>{rupiah(bagi[i])}</b> <Salin teks={String(bagi[i])} label={`Salin jumlah rekening ${i + 1}`} />
                    </div>
                    <div className="fin2-baris">
                      <b className="fin2-rek">
                        {b.bank} · {b.norek}
                      </b>
                      <Salin teks={b.norek} label={`Salin nomor rekening ${i + 1}`} />
                    </div>
                    <div className="fin2-an">
                      a.n. {b.atasNama} {b.hubungan && <span className="rek-hubungan">{b.hubungan} penjual</span>} <RekeningBadge v={b.validasi} compact />
                    </div>
                  </div>
                ))}
              </div>
            ) : row.bank ? (
              <>
                <div className="hsv-label">Rekening tujuan</div>
                <div className="fin2-baris">
                  <b className="fin2-rek">
                    {row.bank.bank} · {row.bank.norek}
                  </b>
                  <Salin teks={row.bank.norek} label="Salin nomor rekening" />
                </div>
                <div className="fin2-an">
                  a.n. {row.bank.atasNama} <RekeningBadge v={row.bank.validasi} compact />
                </div>
              </>
            ) : (
              <>
                <div className="hsv-label">Dibayar di</div>
                <b className="fin2-rek">
                  {cabangPendek(row.branch)} · {row.counter}
                </b>
                <div className="fin2-an">oleh {dibayar && row.paid_by_nama ? row.paid_by_nama : `${row.staff} (CS)`}</div>
              </>
            )}
          </div>
        </div>

        {row.hs_validated_at && (
          <div className="fin2-hs">
            <span className="ms" aria-hidden>
              check
            </span>
            Disetujui head store · {row.hs_validated_nama} · {tglJam(row.hs_validated_at)}
          </div>
        )}

        {perlu && (
          <>
            {cash && row.tunai_ditinggal && (
              <p className="error" style={{ margin: 0 }}>
                CS sudah menutup layanan sebelum penyerahan uang tunai dicatat. Pastikan uang sudah diterima penjual, lalu tandai sudah dibayar.
              </p>
            )}
            {cash && !row.tunai_ditinggal && <p className="fin2-teks">Penjual memilih tunai — dibayar CS di counter {row.counter}.</p>}
            {Array.from({ length: nBukti }, (_, i) => (
              <UnggahBukti
                key={i}
                judul={cash ? 'Foto bukti serah terima uang' : bagi ? `Bukti transfer ke rekening ${i + 1} · ${rupiah(bagi[i])}` : 'Bukti pembayaran'}
                tombol={cash ? 'Unggah foto serah terima' : bagi ? `Unggah bukti transfer ${i + 1}` : 'Unggah bukti pembayaran'}
                bukti={buktiList[i]}
                onPilih={(b) => setBuktiKe(i, b)}
                terkunci={terkunci}
              />
            ))}
            {row.pusat_ttd_at && ttdPusat}
          </>
        )}

        {!perlu && cash && dibayar && !row.paidProofUrl && <p className="fin2-teks">Transaksi tunai dibayar CS di counter.</p>}
        {!perlu && (
          <div className="fin2-dua">
            {row.paidProofUrl ? (
              <div className="fin2-blok">
                <div className="fin2-blok-judul">{cash ? 'Bukti serah terima' : row.paidProof2Url ? 'Bukti transfer rekening 1' : 'Bukti pembayaran'}</div>
                <a className="fin2-thumb" href={row.paidProofUrl} target="_blank" rel="noreferrer" title="Buka bukti">
                  {pdf(row.paidProofUrl) ? (
                    <span className="ms" aria-hidden>
                      receipt_long
                    </span>
                  ) : (
                    <img src={row.paidProofUrl} alt={`Bukti ${cash ? 'serah terima tunai' : 'transfer'}`} />
                  )}
                </a>
              </div>
            ) : null}
            {row.paidProof2Url && (
              <div className="fin2-blok">
                <div className="fin2-blok-judul">Bukti transfer rekening 2</div>
                <a className="fin2-thumb" href={row.paidProof2Url} target="_blank" rel="noreferrer" title="Buka bukti rekening 2">
                  {pdf(row.paidProof2Url) ? (
                    <span className="ms" aria-hidden>
                      receipt_long
                    </span>
                  ) : (
                    <img src={row.paidProof2Url} alt="Bukti transfer rekening 2" />
                  )}
                </a>
              </div>
            )}
            {(dibayar || row.pusat_ttd_at) && ttdPusat}
          </div>
        )}
      </div>

      <footer className="hsv-kaki">
        {perlu ? (
          <>
            <span className="grow" />
            {!row.paid_at && (
              <button className="btn ghost hsv-tombol" disabled={terkunci || busy} onClick={() => setDlg('kirim')}>
                Revisi
              </button>
            )}
            <button
              className="btn hsv-tombol"
              disabled={terkunci || busy || !lengkap}
              title={!lengkap ? (bagi ? 'Unggah bukti kedua transfer dulu' : 'Unggah bukti dulu') : undefined}
              onClick={() => setDlg('bayar')}
            >
              Konfirmasi
            </button>
          </>
        ) : (
          <>
            <span className="grow fin2-kaki-teks">
              {row.paid_at ? (
                <>
                  Dibayar {tglJam(row.paid_at)}
                  {row.paid_by_nama && (
                    <>
                      {' '}
                      oleh <b>{row.paid_by_nama}</b>
                    </>
                  )}
                  {row.received_at && <> · tanda terima {fmtDate(row.received_at)}</>}
                </>
              ) : (
                STATUS_LABEL[row.status]
              )}
            </span>
            {dibayar && !row.received_at && (
              <button className="btn-teks bahaya" disabled={terkunci || busy} onClick={() => setDlg('batal')}>
                Batalkan status dibayar
              </button>
            )}
            {row.berkas?.map((j) => (
              <button key={j} type="button" className="btn ghost fin2-pil" onClick={() => void bukaBerkas(row.id, j)}>
                {BERKAS_LABEL[j]}
              </button>
            ))}
            <a className="btn ghost fin2-pil" href={row.notaUrl} target="_blank" rel="noreferrer">
              Buka nota
            </a>
          </>
        )}
      </footer>

      {dlg === 'bayar' && (
        <Dialog judul="Konfirmasi pembayaran?" onClose={tutup}>
          <p>
            {row.bank && row.bank2 && bagi ? (
              <>
                Pastikan Anda sudah mentransfer <b>{rupiah(bagi[0])}</b> ke {row.bank.bank} {row.bank.norek} dan <b>{rupiah(bagi[1])}</b> ke {row.bank2.bank} {row.bank2.norek}
                {row.bank2.atasNama === row.bank.atasNama ? (
                  <>
                    , keduanya a.n. <b>{row.bank.atasNama}</b>.
                  </>
                ) : (
                  <>
                    {' '}
                    a.n. <b>{row.bank2.atasNama}</b> ({row.bank2.hubungan?.toLowerCase()} penjual <b>{row.bank.atasNama}</b>).
                  </>
                )}
              </>
            ) : row.bank ? (
              <>
                Pastikan Anda sudah mentransfer <b>{rupiah(row.total)}</b> ke {row.bank.bank} {row.bank.norek} a.n. <b>{row.bank.atasNama}</b>.
              </>
            ) : (
              <>
                Pastikan uang tunai <b>{rupiah(row.total)}</b> sudah diterima <b>{row.nama}</b>.
              </>
            )}{' '}
            Bukti pembayaran disimpan, transaksi pindah ke Selesai, dan penjual menerima WhatsApp.
          </p>
          <div className="hsv-dlg-aksi">
            <button className="btn ghost" onClick={tutup}>
              Batal
            </button>
            <button
              className="btn"
              disabled={busy || !lengkap}
              onClick={() =>
                act(
                  () => api(`/api/finance/tx/${row.id}/paid`, { body: { bukti: bukti?.url, ...(bagi ? { bukti2: buktiList[1]?.url } : {}) } }),
                  'Dibayar — transaksi selesai, penjual menerima WhatsApp',
                )
              }
            >
              Konfirmasi
            </button>
          </div>
        </Dialog>
      )}

      {(dlg === 'kirim' || dlg === 'batal') && (
        <Dialog judul={dlg === 'kirim' ? 'Kirim ke CS untuk revisi?' : 'Batalkan status dibayar?'} onClose={tutup}>
          <p>
            {dlg === 'kirim'
              ? ke === 'cs'
                ? 'CS akan memperbaiki data. Setelah divalidasi Head Store lagi, transaksi kembali ke daftar Perlu dibayar.'
                : 'Head Store memeriksa dan memvalidasi ulang, lalu transaksi kembali ke daftar Perlu dibayar.'
              : 'Transaksi kembali ke daftar Perlu dibayar. Pakai bila transfer gagal atau bukti yang diunggah salah.'}
          </p>
          <div>
            <label className="f">
              Alasan<span className="wajib">*</span>
            </label>
            <textarea
              className="in"
              rows={3}
              autoFocus
              maxLength={dlg === 'kirim' ? 300 : 200}
              placeholder={dlg === 'kirim' ? 'Contoh: nomor rekening tidak terdaftar di bank' : 'Contoh: transfer gagal, salah unggah bukti'}
              value={alasan}
              onChange={(e) => setAlasan(e.target.value)}
            />
          </div>
          {dlg === 'kirim' && (
            <div className="fin2-ke" role="radiogroup" aria-label="Dikirim ke">
              <span>Dikirim ke</span>
              <label>
                <input type="radio" name="ke" checked={ke === 'cs'} onChange={() => setKe('cs')} /> CS
              </label>
              <label>
                <input type="radio" name="ke" checked={ke === 'headstore'} onChange={() => setKe('headstore')} /> Head Store dulu
              </label>
            </div>
          )}
          <div className="hsv-dlg-aksi">
            {dlg === 'kirim' ? (
              <>
                <button className="btn ghost" onClick={tutup}>
                  Batal
                </button>
                <button
                  className="btn"
                  disabled={busy || alasan.trim().length < 5}
                  title={alasan.trim().length < 5 ? 'Tulis alasannya (minimal 5 huruf)' : undefined}
                  onClick={() =>
                    act(
                      () => api(`/api/finance/tx/${row.id}/kembalikan`, { body: { alasan, ke } }),
                      `${row.no} dikembalikan ke ${ke === 'cs' ? 'CS' : 'Head Store'} untuk revisi`,
                    )
                  }
                >
                  {ke === 'cs' ? 'Kirim ke CS' : 'Kirim ke Head Store'}
                </button>
              </>
            ) : (
              <>
                <button
                  className="btn ghost bahaya"
                  disabled={busy || alasan.trim().length < 5}
                  onClick={() => act(() => api(`/api/finance/tx/${row.id}/batal-bayar`, { body: { alasan } }), 'Kembali ke: menunggu pembayaran')}
                >
                  Ya, batalkan
                </button>
                <button className="btn" onClick={tutup}>
                  Kembali
                </button>
              </>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}
