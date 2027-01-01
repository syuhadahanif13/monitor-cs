import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import AdminLinks from './AdminLinks';
import BranchSwitch from '../../components/BranchSwitch';
import MeteraiInfo from '../../components/Meterai';
import {
  labelSkalaSurvei,
  GOOGLE_REVIEW_LABEL,
  JENIS_OPTIONS,
  TX_PILIHAN,
  labelJenisTx,
  barangDitolak,
  STATUS_LABEL,
  DOC_SHORT,
  hasNota,
  stepsFor,
  subNo,
  XRF_POINTS,
  XRF_SETELAH_BONGKAR,
  airSetelahBongkar,
  airDilewati,
  bongkarSetuju,
  hargaItem,
  kadarXrf1,
  karat,
  KARAT_MIN_SETELAH_BONGKAR,
  itemSelesai,
  itemBeres,
  kodeLmItem,
  lmPakaiKode,
  lmJual,
  lmInfoKurang,
  LM_MEREK_LABEL,
  LM_KONDISI_LABEL,
  LM_TAMBAH_K24,
  type LmMerek,
  type LmKondisi,
  perluBongkar,
  wajibAir,
  beratBersih,
  perluPilihKadar,
  xrfSebelumBongkar,
  xrfSetelahBongkar,
  waMessage,
  waPesan,
  waNumber,
  gram,
  persen,
  rupiah,
  totalTx,
  jumlahSplit,
  type Item,
  type Phase,
  type GoogleReview,
  type ScaleRoi,
  type PriceTable,
  LM_JENIS,
  teksPembatalan,
  LM_KADAR_MIN,
  LM_KADAR_KODE,
  type StepKey,
  type Transaction,
  type TxJenis,
  ID_JENIS_LABEL,
  AGAMA_OPTIONS,
  umur,
  idKey,
  simBerNik,
  identitas,
  type IdJenis,
  phaseStarted,
  laporanPdfUrl,
  nilaiEmasTx,
  potonganMeterai,
  USIA_JUAL,
  dibawahUsiaJual,
  labelKepemilikan,
  meteraiMilikPribadi,
  potonganTransfer,
  potonganTx,
  tahapXrf,
  type TahapCek,
  jenisAlur,
  fotoBongkarAda,
  perluFotoBongkar,
  tindakanLmRusak,
  lmTanpaProduk,
  LM_XRF_BAGUS,
  xrfMin,
} from '@rajaemas/shared';
import { api, fmtTime, getToken, setToken, tautanFile, useCounterLive, type AntrianCall, type UnassignedXrf } from '../../api';
import { ELEMENT_NAMES } from '../../components/customer';
import { CamPanel, FotoBesar, RunClock, ItemTable, Qr, RekeningBadge, ScaleBadge, TopBar, namaCabang, scaleSourceText, useToast } from '../../components/ui';
import { bukaChat } from '../../components/Chat';
import { DeviceVideo, ambilBingkai, captureJpeg, captureJpegTunggu, fotoBukti, kecilkanGambar, useVideoDevices } from '../../components/deviceCam';
import { AmbilPo, BeliDone, BeliItems, MetodeBeli } from './Beli';
import { SyaratJual } from '../../components/BerkasWajib';
import { TtdCs } from '../../components/TtdCs';
import { FotoProfil } from '../../components/FotoProfil';
import TidakJadi from '../../components/TidakJadi';
import RevisiCs from '../../components/RevisiCs';
import { AcuanPicker, AirScalePanel } from './AirScale';
import { LANGKAH, StepBar as LangkahBar, posisiLangkah } from '../customer/TabletKit';

const fmtCounterUrl = (token: string) => `/tablet/${token}`;

interface Me {
  staff: { id: string; nama: string; role: string; demo?: boolean; foto?: string | null };
  branch: { id: string; nama: string; hargaMurni: number; hargaUpdatedAt: string | null; hargaTabel: PriceTable | null };
  harga: { sumber: 'api' | 'manual'; diperbarui: string | null; error: string | null };
  counters: { id: string; nama: string; displayToken: string; activeTxId: string | null; scaleRoi: ScaleRoi | null; airRoi?: ScaleRoi | null }[];
  scaleOcr: boolean;
  waGateway: boolean;
  idv: boolean;
}

/** Tablet pelanggan milik akun ini (dipasang lewat login CS di tablet). */
interface MyTablet {
  tablet: { counterId: string; counter: string; branchId: string; branch: string } | null;
  /** Counter the Head Store assigned this CS to (used while there is no tablet yet). */
  tugas?: { counterId: string; counter: string; branchId: string } | null;
  diLuarCabang: boolean;
  token?: string;
}

/** Page title for the console, by transaction step (as in the Figma screens). */
function pageTitle(tx: Transaction | null): string {
  if (!tx) return 'Transaksi baru';
  if (tx.status === 'batal') return 'Transaksi dibatalkan';
  // PO (pre-order): ordered and paid, the bars come later; picked up at a counter afterwards
  if (tx.jenis === 'beli' && tx.po && tx.status === 'dibayar') return tx.step === 'tanda_terima' ? 'Pengambilan PO' : 'PO tercatat';
  if (tx.jenis === 'beli' && tx.po && (tx.step === 'welcome' || tx.step === 'produk')) return 'PO: jenis emas & gramasi';
  if (tx.jenis === 'beli')
    return (
      { welcome: 'Beli Emas', produk: 'Jenis emas, gramasi & nomor seri', persetujuan: 'Persetujuan pesanan', pembayaran: 'Pembayaran', tanda_terima: 'Serah terima', selesai: 'Transaksi selesai' } as Record<string, string>
    )[tx.step] ?? 'Konsol';
  if (tx.jenis === 'cek') return ({ welcome: 'Cek Emas', cek: 'Cek Emas', selesai: 'Hasil Cek Emas' } as Record<string, string>)[tx.step] ?? 'Cek Emas';
  const t: Partial<Record<string, string>> = {
    welcome: 'Periksa emas pelanggan',
    cek: 'Periksa emas pelanggan',
    persetujuan: 'Penawaran dan surat kepemilikan',
    validasi: 'Validasi emas',
    tinjau: 'Surat persetujuan',
    headstore: 'Validasi Head Store',
    pembayaran: 'Proses pembayaran',
    tanda_terima: 'Tanda terima',
    selesai: 'Transaksi selesai',
  };
  return t[tx.step] ?? 'Konsol';
}

export default function Console() {
  const nav = useNavigate();
  const [me, setMe] = useState<Me | null>(null);
  const [counterId, setCounterId] = useState<string | null>(localStorage.getItem('re_counter'));
  const [myTablet, setMyTablet] = useState<MyTablet | null>(null);
  const [toast, showToast] = useToast();
  const [pairOpen, setPairOpen] = useState(false);
  const [hargaOpen, setHargaOpen] = useState(false);
  // jual / cek, first check: one item at a time (Figma "Jual Emas V2"), without the step bar and the counter tools
  const [fokus, setFokus] = useState(false);

  // Konsol mengikuti tablet milik akun ini: counter-nya dipakai otomatis, dan bila tablet ada di cabang
  // lain server memberi sesi untuk cabang itu. Dicek lagi saat jendela kembali aktif (tablet bisa dipasang ulang).
  async function load() {
    const t = await api<MyTablet>('/api/staff/tablet');
    if (t.token) setToken(t.token);
    setMyTablet(t);
    const m = await api<Me>('/api/me');
    setMe(m);
    setCounterId((cur) => {
      if (t.tablet && m.counters.some((c) => c.id === t.tablet!.counterId)) return t.tablet.counterId;
      if (t.tugas && m.counters.some((c) => c.id === t.tugas!.counterId)) return t.tugas.counterId;
      return cur && m.counters.some((c) => c.id === cur) ? cur : (m.counters[0]?.id ?? null);
    });
  }
  useEffect(() => {
    if (!getToken()) {
      nav('/admin/login');
      return;
    }
    load().catch((e) => showToast(e.message));
    const onFocus = () => load().catch(() => {});
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);
  useEffect(() => {
    if (counterId) localStorage.setItem('re_counter', counterId);
  }, [counterId]);

  const live = useCounterLive(counterId && getToken() ? `/ws/staff?token=${encodeURIComponent(getToken()!)}&counter=${counterId}` : null);
  const counter = me?.counters.find((c) => c.id === counterId);
  const tx = live.tx;
  const fokusAktif = fokus && !!tx && tx.status === 'aktif' && tx.jenis !== 'beli' && (tx.step === 'welcome' || tx.step === 'cek');
  useEffect(() => setFokus(false), [tx?.id]);
  // V2: once a jual / cek transaction runs, the queue banner (unless it still needs the ticket number) and the counter
  // tools make way for the check itself
  const txJalan = !!tx && tx.jenis !== 'beli';
  const adaTiket = live.antrianCall?.status === 'dilayani' && live.antrianCall.txId === tx?.id;
  const antrianDipanggil = live.antrianCall?.status === 'dipanggil';

  async function run(fn: () => Promise<unknown>, ok?: string) {
    try {
      await fn();
      if (ok) showToast(ok);
    } catch (e: any) {
      showToast(e.message);
    }
  }

  // CS picks its own counter: it becomes the CS's assignment (replacing the Head Store's), and a tablet paired at
  // another counter goes back to its sign-in screen.
  async function pilihCounter(id: string) {
    if (me?.staff.role !== 'cs') {
      setCounterId(id);
      return;
    }
    const tujuan = me.counters.find((c) => c.id === id)?.nama ?? 'counter ini';
    const peringatan = [
      myTablet?.tugas && myTablet.tugas.counterId !== id ? `Penugasan Anda di ${myTablet.tugas.counter} diganti.` : '',
      myTablet?.tablet && myTablet.tablet.counterId !== id ? `Tablet pelanggan di ${myTablet.tablet.counter} dilepas; pasang tablet lagi di ${tujuan}.` : '',
    ].filter(Boolean);
    if (peringatan.length && !confirm(`Bertugas di ${tujuan}?\n\n${peringatan.join('\n')}`)) return;
    try {
      await api('/api/staff/counter', { method: 'PUT', body: { counterId: id } });
      setCounterId(id);
      showToast(`Anda bertugas di ${tujuan}`);
      await load();
    } catch (e: any) {
      showToast(e.message);
    }
  }

  if (!me) return <TopBar />;

  return (
    <>
      <TopBar
        compact
        where={
          <>
            <span className="where-branch">
              <BranchSwitch role={me.staff.role} nama={me.staff.role === 'cs' ? namaCabang(me.branch.nama) : me.branch.nama} />
            </span>
            <select
              className="where-counter"
              value={counterId ?? ''}
              onChange={(e) => pilihCounter(e.target.value)}
              disabled={me.staff.role !== 'cs' && (!!myTablet?.tablet || !!myTablet?.tugas)}
              title={
                me.staff.role === 'cs'
                  ? 'Pilih counter tempat Anda bertugas. Penugasan dari Head Store ikut berganti.'
                  : myTablet?.tablet
                    ? 'Mengikuti tablet pelanggan Anda. Pindahkan tablet untuk ganti counter.'
                    : myTablet?.tugas
                      ? `Head Store menugaskan Anda di ${myTablet.tugas.counter}.`
                      : undefined
              }
            >
              {me.counters.map((c) => (
                <option key={c.id} value={c.id} style={{ color: '#000' }}>
                  {c.nama}
                </option>
              ))}
            </select>
          </>
        }
        right={
          me.staff.role === 'cs' ? (
            <AdminLinks role={me.staff.role} nama={me.staff.nama} />
          ) : (
            <>
              <FotoProfil foto={me.staff.foto} nama={me.staff.nama} onChange={(foto) => setMe({ ...me, staff: { ...me.staff, foto } })} onError={showToast} />{' '}
              <b>{me.staff.nama}</b> <AdminLinks role={me.staff.role} />
            </>
          )
        }
      />
      <div className="page cs-halaman">
        {tx && tx.status !== 'batal' && !fokusAktif && (
          <LangkahCs
            tx={tx}
            onKembali={(step, label) => {
              if (!confirm(`Kembali ke ${label}? Tablet pelanggan ikut kembali.`)) return;
              api(`/api/tx/${tx.id}/step`, { body: { step } }).catch((e) => showToast(e.message));
            }}
          />
        )}
        {!fokusAktif && (
          <div className="page-title">
            <h1>{pageTitle(tx)}</h1>
          </div>
        )}
        {counterId && (!txJalan || (!adaTiket && !fokusAktif) || antrianDipanggil) && <AntrianBar call={live.antrianCall} counterId={counterId} counterName={counter?.nama ?? ''} txId={tx?.id ?? null} nama={tx?.customer.nama} jenis={tx?.jenis} buybackLm={tx?.buybackLm} run={run} />}
        {me.staff.role === 'cs' && <RevisiCs />}
        {!txJalan && <nav className="cs-aksi" aria-label="Alat loket">
          {tx?.jenis !== 'cek' && (
            <button type="button" className="cs-aksi-item" onClick={() => setHargaOpen(true)}>
              <span className="cs-aksi-ikon emas">
                <img src="/figma-cs/harga.svg" alt="" width={20} height={20} />
              </span>
              <span className="cs-aksi-teks">Daftar harga hari ini</span>
              <img className="cs-aksi-panah" src="/figma-cs/chevron-kanan.svg" alt="" width={20} height={20} />
            </button>
          )}
          {counter && (
            <a className="cs-aksi-item" href={fmtCounterUrl(counter.displayToken)} target="_blank" title={location.origin + fmtCounterUrl(counter.displayToken)}>
              <span className="cs-aksi-ikon">
                <img src="/figma-cs/tablet.svg" alt="" width={20} height={20} />
              </span>
              <span className="cs-aksi-teks">Buka tablet pelanggan</span>
              <img className="cs-aksi-panah" src="/figma-cs/chevron-kanan.svg" alt="" width={20} height={20} />
            </a>
          )}
          <button
            type="button"
            className="cs-aksi-item"
            onClick={() => setPairOpen(true)}
            title={
              myTablet?.tablet
                ? 'Transaksi Anda tampil di tablet pelanggan ini. Untuk pindah counter, tahan logo di tablet 3 detik lalu pilih counter lain.'
                : 'Login di aplikasi Raja Emas Pelanggan di tablet, lalu pilih cabang dan counter.'
            }
          >
            <span className="cs-aksi-ikon">
              <img src="/figma-cs/qr.svg" alt="" width={20} height={20} />
            </span>
            <span className="cs-aksi-teks">
              Pasang tablet pelanggan
              {myTablet?.tablet ? (
                <small className="ok">
                  Terpasang: {myTablet.tablet.counter}
                  {myTablet.diLuarCabang ? ` · ${myTablet.tablet.branch}` : ''}
                </small>
              ) : myTablet?.tugas ? (
                <small className="bad">Belum ada tablet · ditugaskan di {myTablet.tugas.counter}</small>
              ) : (
                <small className="bad">Belum ada tablet untuk akun Anda</small>
              )}
            </span>
            <img className="cs-aksi-panah" src="/figma-cs/chevron-kanan.svg" alt="" width={20} height={20} />
          </button>
        </nav>}
        {!live.ready ? (
          <div className="muted">Memuat status counter…</div>
        ) : !tx && live.dipakai ? (
          <div className="card">
            <b>Counter ini sedang dipakai {live.dipakai.nama}</b>
            <p className="muted">Transaksi CS lain yang masih berjalan tidak ditampilkan. Pilih counter Anda sendiri.</p>
          </div>
        ) : !tx && belumDimulai(live.antrianCall) ? (
          <TungguMulai call={live.antrianCall!} />
        ) : !tx ? (
          <>
            <AmbilPo counterId={counterId!} run={run} />
            <NewTx counterId={counterId!} run={run} live={live} idvEnabled={me.idv} demo={!!me.staff.demo} />
          </>
        ) : tx.status === 'aktif' ? (
          <>
            {!fokusAktif && <FotoPelangganBelum tx={tx} />}
            <ActiveTx fokus={fokusAktif} setFokus={setFokus} tx={tx} live={live} counterId={counterId!} run={run} scaleOcr={me.scaleOcr} scaleRoi={counter?.scaleRoi ?? null} airRoi={counter?.airRoi ?? null} demo={!!me.staff.demo} />
          </>
        ) : (
          <DoneTx tx={tx} counterId={counterId!} run={run} waGateway={me.waGateway} role={me.staff.role} />
        )}
      </div>
      {hargaOpen && <HargaDialog me={me} onClose={() => setHargaOpen(false)} onSaved={() => api<Me>('/api/me').then(setMe)} run={run} />}
      {pairOpen && counterId && (
        <PairTabletDialog
          counters={me.counters}
          counterId={counterId}
          onClose={() => setPairOpen(false)}
          onPaired={() => {
            setPairOpen(false);
            showToast('✓ Tablet pelanggan terpasang ke akun Anda');
            load().catch(() => {});
          }}
        />
      )}
      {toast}
    </>
  );
}

/**
 * CS app: one-time QR (3 minutes) that the customer tablet scans to be tied to this CS account and the
 * chosen counter. Closes itself as soon as the tablet has scanned it.
 */
function PairTabletDialog({
  counters,
  counterId,
  onClose,
  onPaired,
}: {
  counters: { id: string; nama: string }[];
  counterId: string;
  onClose: () => void;
  onPaired: () => void;
}) {
  const [cid, setCid] = useState(counterId);
  const [kode, setKode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [err, setErr] = useState('');
  const [now, setNow] = useState(Date.now());
  const buat = () => {
    setErr('');
    setKode(null);
    api<{ code: string; expiresAt: string }>('/api/staff/pair-code', { body: { counterId: cid } }).then(setKode, (e) => setErr(e.message));
  };
  useEffect(buat, [cid]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!kode) return;
    const t = setInterval(() => {
      api<{ used: boolean }>(`/api/staff/pair-code/${kode.code}`).then((r) => r.used && onPaired(), () => {});
    }, 2000);
    return () => clearInterval(t);
  }, [kode]);
  const sisa = kode ? Math.max(0, Math.round((new Date(kode.expiresAt).getTime() - now) / 1000)) : 0;
  return (
    <div className="pair-overlay pasang-tablet" role="dialog" aria-label="Pasang tablet pelanggan" onClick={onClose}>
      <div className="card pair-dialog" onClick={(e) => e.stopPropagation()}>
        <header>
          Pasang tablet pelanggan
          <button type="button" className="cs-tutup" aria-label="Tutup" onClick={onClose}>
            <img src="/figma-cs/tutup.svg" alt="" width={20} height={20} />
          </button>
        </header>
        <div className="body">
          <label className="f">Tablet ini untuk loket</label>
          <select className="in" value={cid} onChange={(e) => setCid(e.target.value)}>
            {counters.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nama}
              </option>
            ))}
          </select>
          <div className="pair-qr">
            {kode && sisa > 0 ? (
              <Qr value={`${location.origin}/tablet?pasang=${kode.code}`} size={240} />
            ) : (
              <div className="muted" style={{ padding: 40 }}>{err || (kode ? 'QR kedaluwarsa' : 'Membuat QR…')}</div>
            )}
          </div>
          {kode && sisa > 0 && (
            <div className="pair-code">
              <b>{kode.code}</b>
              <span className="muted">
                berlaku {Math.floor(sisa / 60)}:{String(sisa % 60).padStart(2, '0')}
              </span>
            </div>
          )}
          <ol className="pair-steps">
            <li>
              <span>
                Buka aplikasi <b>Raja Emas Tablet Pelanggan</b> di tablet.
              </span>
            </li>
            <li>
              <span>Arahkan kamera tablet ke kode QR di atas.</span>
            </li>
            <li>
              <span>
                Tablet langsung terhubung ke <b>{counters.find((c) => c.id === cid)?.nama ?? 'counter terpilih'}</b> dan siap dipakai pelanggan.
              </span>
            </li>
          </ol>
          {kode && sisa > 0 ? (
            <button className="btn ghost block" onClick={onClose}>
              Tutup
            </button>
          ) : (
            <button className="btn ghost block" onClick={buat}>
              Buat QR baru
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Older than this, a call is no longer shown (same as the server). */
const PANGGILAN_BERLAKU_MS = 15 * 60_000;

/**
 * The queue machine called a ticket to this counter ("A012 ke Counter 2"), or CS typed the number.
 * The waiting call stands out until CS starts the transaction, which takes the ticket along (service.started).
 * Typing the number is the fallback when the queue machine is not connected.
 */
function AntrianBar({
  call,
  counterId,
  counterName,
  txId,
  nama,
  jenis,
  buybackLm,
  run,
}: {
  call: AntrianCall | null;
  counterId: string;
  counterName: string;
  txId: string | null;
  /** Customer of the open transaction, shown in the banner beside the ticket. */
  nama?: string;
  jenis?: TxJenis;
  buybackLm?: boolean | null;
  run: (fn: () => Promise<unknown>, ok?: string) => void;
}) {
  const [now, setNow] = useState(Date.now());
  const [kode, setKode] = useState('');
  const [kirim, setKirim] = useState(false);
  const bunyi = useRef<string | null>(null);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 20_000);
    return () => window.clearInterval(t);
  }, []);
  const menunggu = call?.status === 'dipanggil' && now - new Date(call.calledAt).getTime() < PANGGILAN_BERLAKU_MS ? call : null;
  const dilayani = call?.status === 'dilayani' && call.txId === txId ? call : null;
  // A new (or repeated) call chimes once, so CS notices it while looking at the customer.
  useEffect(() => {
    const k = menunggu && `${menunggu.id}:${menunggu.recalls}`;
    if (!k || bunyi.current === k) return;
    const pertama = bunyi.current === null;
    bunyi.current = k;
    if (!pertama || Date.now() - new Date(menunggu.calledAt).getTime() < 10_000) dentang();
  }, [menunggu?.id, menunggu?.recalls]);

  async function ketik() {
    const t = kode.trim();
    if (!t || kirim) return;
    setKirim(true);
    await run(async () => {
      await api(`/api/counters/${counterId}/antrian`, { body: { ticket: t } });
      setKode('');
    });
    setKirim(false);
  }

  const menit = menunggu ? Math.floor((now - new Date(menunggu.calledAt).getTime()) / 60_000) : 0;
  return (
    <div className="antrian-baris">
    <div className={`antrian-bar${menunggu ? ' dipanggil' : ' info'}`} role={menunggu ? 'alert' : undefined}>
      {menunggu ? (
        <div className="antrian-call">
          <span className="ms" aria-hidden>
            campaign
          </span>
          <div>
            <div className="eyebrow">Antrian dipanggil ke {counterName}</div>
            <div className="antrian-no">{menunggu.ticket}</div>
            <div className="antrian-meta">
              {fmtTime(menunggu.calledAt).slice(0, 5)} · {menit < 1 ? 'baru saja' : `${menit} menit lalu`}
              {menunggu.recalls > 0 && ` · dipanggil ulang ${menunggu.recalls}×`}
              {menunggu.service && ` · ${menunggu.service}`}
              {menunggu.source === 'manual' && ' · diketik CS'}
            </div>
          </div>
          <span className="muted antrian-hint">
            {txId
              ? 'Tutup transaksi ini dulu; nomor tercatat saat transaksi berikutnya dimulai.'
              : menunggu.menungguMulai
                ? 'Tekan Mulai layanan di aplikasi Antrian untuk membuka formulir pelanggan.'
                : 'Nomor ini tercatat otomatis saat Anda memulai transaksi.'}
          </span>
          <button className="btn ghost sm" onClick={() => run(() => api(`/api/counters/${counterId}/antrian/${menunggu.id}/abaikan`, { body: {} }), 'Panggilan diabaikan')}>
            Abaikan
          </button>
        </div>
      ) : (
        <span className="antrian-info" title={dilayani ? `Dipanggil ${fmtTime(dilayani.calledAt)}` : undefined}>
          <img src="/figma-cs/tiket.svg" alt="" width={22} height={22} />
          {dilayani ? (
            <span>
              Nomor antrian <b>{dilayani.ticket}</b>
              {jenis ? ` · ${jenisSingkat(jenis, buybackLm)}` : ''}
              {nama ? ` · ${nama}` : ''}
            </span>
          ) : (
            <span>{nama ? `${jenis ? `${jenisSingkat(jenis, buybackLm)} · ` : ''}${nama} · tanpa nomor antrian` : 'Belum ada panggilan antrian ke counter ini.'}</span>
          )}
        </span>
      )}
    </div>
      <form
        className="antrian-ketik antrian-cari"
        onSubmit={(e) => {
          e.preventDefault();
          void ketik();
        }}
      >
        <label className="antrian-cari-in">
          <span className="ms" aria-hidden>
            search
          </span>
          <input value={kode} onChange={(e) => setKode(e.target.value)} placeholder="Cari no. antrian, mis. A012" aria-label="Nomor antrian yang dilayani" maxLength={40} autoComplete="off" autoCapitalize="characters" spellCheck={false} />
        </label>
        <button className="btn antrian-catat" disabled={!kode.trim() || kirim}>
          Catat
        </button>
      </form>
    </div>
  );
}

/** Called ticket not started yet at the queue machine (and still fresh): the identity form waits. */
const belumDimulai = (call: AntrianCall | null) =>
  !!call?.menungguMulai && call.status === 'dipanggil' && Date.now() - new Date(call.calledAt).getTime() < PANGGILAN_BERLAKU_MS;

/** In place of the identity form until CS presses "Mulai layanan" in the queue app. */
function TungguMulai({ call }: { call: AntrianCall }) {
  return (
    <div className="card tunggu-mulai">
      <div className="body">
        <span className="ms" aria-hidden>
          lock_clock
        </span>
        <div>
          <h2>Antrian {call.ticket} sedang dipanggil</h2>
          <p>
            Setelah pelanggan duduk di depan counter, tekan <b>Mulai layanan</b> di aplikasi Antrian. Formulir KTP dan data pelanggan terbuka otomatis
            {call.jenis ? <> dengan jenis transaksi <b>{labelJenisTx(call.jenis, call.buybackLm)}</b></> : null}.
          </p>
          <p className="muted">Pelanggan tidak datang? Lewati nomornya di aplikasi Antrian, atau tekan Abaikan di atas.</p>
        </div>
      </div>
    </div>
  );
}

/** Two short tones; silent when the browser has not allowed sound yet. */
function dentang() {
  try {
    const ctx = new AudioContext();
    [0, 0.22].forEach((t, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = i ? 660 : 880;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.2);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + t);
      o.stop(ctx.currentTime + t + 0.22);
    });
    window.setTimeout(() => void ctx.close(), 800);
  } catch {
    /* no sound */
  }
}

/** Price list of the day as a pop-up (Figma "Daftar harga hari ini"); admins edit the manual price here. */
function HargaDialog({ me, onClose, onSaved, run }: { me: Me; onClose: () => void; onSaved: () => void; run: (fn: () => Promise<unknown>, ok?: string) => void }) {
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState(String(me.branch.hargaMurni));
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);
  const t = me.harga.sumber === 'api' ? me.branch.hargaTabel : null;
  const kapan = (iso: string) => {
    const d = new Date(iso);
    const jam = d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? `pukul ${jam}` : `${d.toLocaleDateString('id-ID')} pukul ${jam}`;
  };
  const sub =
    me.harga.sumber === 'api'
      ? t
        ? `${t.wilayahKarat.nama} · diperbarui ${kapan(t.diperbarui)}`
        : 'Belum tersedia · cek koneksi server ke api-harga / wilayah cabang'
      : me.branch.hargaUpdatedAt
        ? `Harga cabang · diubah ${kapan(me.branch.hargaUpdatedAt)}`
        : 'Harga cabang';
  const rows: [string, number][] = t ? [...Object.entries(t.karat), ...Object.entries(t.lm)] : me.harga.sumber === 'api' ? [] : [['Emas 24K', me.branch.hargaMurni]];
  const admin = me.staff.role === 'admin' || me.staff.role === 'superadmin';
  return (
    <div className="pair-overlay cs-dialog" role="dialog" aria-label="Daftar harga hari ini" onClick={onClose}>
      <div className="cs-dialog-kotak" onClick={(e) => e.stopPropagation()}>
        <div className="cs-dialog-kepala">
          <div>
            <h2>Daftar harga hari ini</h2>
            <p>{sub}</p>
          </div>
          <button type="button" className="cs-tutup" aria-label="Tutup" onClick={onClose}>
            <img src="/figma-cs/tutup.svg" alt="" width={20} height={20} />
          </button>
        </div>
        {me.harga.error && t && <p className="cs-dialog-catatan">Pembaruan terakhir gagal, memakai salinan tersimpan.</p>}
        {rows.length > 0 && (
          <dl className="cs-harga">
            {rows.map(([k, h]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>
                  {rupiah(h)}/gr
                  {(t?.manual?.karat?.[k] || t?.manual?.lm?.[k]) && (
                    <span className="hsv-tag wait" title={`Harga manual store ini · harga pusat ${rupiah((t.manual.karat?.[k] ?? t.manual.lm?.[k])!.pusat)}`} style={{ marginLeft: 6 }}>
                      Manual
                    </span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {me.harga.sumber === 'api' && ['cs', 'headstore', 'admin'].includes(me.staff.role) && (
          <Link className="btn ghost block" to="/harga">
            Ubah harga store
          </Link>
        )}
        {me.harga.sumber !== 'api' &&
          admin &&
          (edit ? (
            <div className="cs-harga-ubah">
              <input className="in" aria-label="Harga emas 24K per gram" value={v} onChange={(e) => setV(e.target.value.replace(/\D/g, ''))} />
              <button
                className="btn"
                onClick={() =>
                  run(async () => {
                    await api('/api/branch/harga', { method: 'PUT', body: { hargaMurni: Number(v) } });
                    setEdit(false);
                    onSaved();
                  }, 'Harga disimpan')
                }
              >
                Simpan
              </button>
            </div>
          ) : (
            <button className="btn ghost block" onClick={() => setEdit(true)}>
              Ubah harga
            </button>
          ))}
      </div>
    </div>
  );
}

/** Transaction kind as in the queue banner ("Nomor antrian 024 · Jual emas · Siti Rahayu"). */
const JENIS_SINGKAT: Record<TxJenis, string> = { jual: 'Jual emas', cek: 'Cek emas', beli: 'Beli emas', tukar: 'Tukar tambah' };
const jenisSingkat = (jenis: TxJenis, buybackLm?: boolean | null) => (jenis === 'jual' && buybackLm != null ? labelJenisTx(jenis, buybackLm) : JENIS_SINGKAT[jenis]);

/** CS step bar (Figma CS monitoring): the tablet's numbered bar, with Penawaran and Surat kepemilikan as one step. */
const LANGKAH_CS_JUAL = ['Pemeriksaan', 'Penawaran', 'Validasi', 'Surat persetujuan', 'Pembayaran', 'Selesai'] as const;
/** The step each bar position goes back to; positions past these (signed by the customer) cannot be reopened by CS. */
const KEMBALI_KE: Record<TxJenis, readonly StepKey[]> = {
  jual: ['cek', 'persetujuan', 'validasi', 'tinjau'],
  tukar: ['cek', 'persetujuan', 'validasi', 'tinjau'],
  cek: ['cek'],
  beli: ['produk', 'persetujuan'],
};
/**
 * CS can jump back to any earlier step of a running transaction from the bar (MOM 29-12-2026): e.g. at Validasi
 * straight back to Pemeriksaan to correct an item. The customer's tablet follows. After the customer signed the
 * BAST (Head Store, payment) the transaction is no longer the CS's to reopen.
 */
function LangkahCs({ tx, onKembali }: { tx: Transaction; onKembali: (step: StepKey, label: string) => void }) {
  const p = posisiLangkah(tx, false);
  if (p == null) return null;
  const labels = tx.jenis === 'cek' || tx.jenis === 'beli' ? LANGKAH[tx.jenis] : LANGKAH_CS_JUAL;
  const idx = tx.jenis === 'cek' || tx.jenis === 'beli' ? p : p <= 1 ? p : p - 1;
  const tujuan = KEMBALI_KE[tx.jenis] ?? [];
  return (
    <LangkahBar
      labels={labels}
      idx={idx}
      bisa={(i) => tx.status === 'aktif' && i < tujuan.length && tujuan[i] !== tx.step}
      onPilih={(i) => onKembali(tujuan[i], labels[i])}
    />
  );
}

type KtpSource = 'baki' | 'device' | 'file';
/**
 * Birth date typed as on the KTP (DD-MM-YYYY), digits only: the dashes come by themselves. The browser date picker
 * follows the device language (MM/DD/YYYY on some) and needs scrolling decades back. value/onChange: YYYY-MM-DD,
 * '' while incomplete or not a real date.
 */
/** YYYY-MM-DD that exists on the calendar, from 1900 up to today. */
function tglSah(iso: string) {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return false;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d && y >= 1900 && t.getTime() <= Date.now();
}

function TanggalLahir({ value, onChange }: { value: string; onChange: (iso: string) => void }) {
  const [teks, setTeks] = useState(isoToDmy(value));
  // filled from the KTP or a known customer
  useEffect(() => {
    if (value && value !== dmyToIso(teks)) setTeks(isoToDmy(value));
  }, [value]);
  const angka = teks.replace(/\D/g, '');
  const salah = angka.length === 8 && !tglSah(dmyToIso(teks));
  return (
    <div className="grow">
      <input
        className="in"
        inputMode="numeric"
        placeholder="HH-BB-TTTT, mis. 17-08-1985"
        aria-label="Tanggal lahir (hari-bulan-tahun)"
        aria-invalid={salah || undefined}
        value={teks}
        maxLength={10}
        onChange={(e) => {
          const n = e.target.value.replace(/\D/g, '').slice(0, 8);
          const t = [n.slice(0, 2), n.slice(2, 4), n.slice(4)].filter(Boolean).join('-');
          setTeks(t);
          const i = dmyToIso(t);
          onChange(tglSah(i) ? i : '');
        }}
        style={{ width: '100%' }}
      />
      {salah && <div className="error" style={{ margin: '4px 0 0', fontSize: 12 }}>Tanggal tidak ada atau di masa depan. Tulis hari-bulan-tahun, mis. 17-08-1985.</div>}
    </div>
  );
}

const isoToDmy = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split('-').reverse().join('-') : '');
const dmyToIso = (v: string | null) => (v && /^\d{2}-\d{2}-\d{4}$/.test(v) ? v.split('-').reverse().join('-') : '');

interface KnownCustomer {
  found: boolean;
  nama: string;
  tglLahir: string | null;
  hp: string | null;
  alamat?: string | null;
  agama?: string | null;
  kota?: string | null;
  verified: boolean;
  verifiedAt: string | null;
  referenceNumber: string | null;
  txCount: number;
  googleReviewSudah?: boolean;
}
/** Returning customer from the old CRM (IONBIT): matched by NIK or by the exact phone number. */
interface PelangganIonbit {
  found: boolean;
  id: number;
  nama: string;
  hp: string | null;
  sudahUlasan: boolean;
  transaksi: number;
  terakhir: string | null;
  cocok: 'nik' | 'hp';
}

interface IdvState {
  result: 'verified' | 'rejected';
  ref: string | null;
  referenceNumber: string | null;
  rejectReason?: string | null;
  cached?: boolean;
  key: string; // data that was verified; any edit invalidates it
}

function NewTx({
  counterId,
  run,
  live,
  idvEnabled: idvOn,
  demo,
}: {
  counterId: string;
  run: (fn: () => Promise<unknown>, ok?: string) => void | Promise<void>;
  live: ReturnType<typeof useCounterLive>;
  idvEnabled: boolean;
  demo: boolean;
}) {
  // Demo account: no KTP photo and no Dukcapil check.
  const idvEnabled = idvOn && !demo;
  const [c, setC] = useState({ nama: '', nik: '', hp: '', tglLahir: '', alamat: '', agama: '', kota: '', idNomor: '', kewarganegaraan: '' }); // tglLahir: YYYY-MM-DD (date input)
  // Identity document: KTP (NIK + Dukcapil) or SIM / passport (number only, no Dukcapil)
  const [idJenis, setIdJenis] = useState<IdJenis>('ktp');
  const isKtp = idJenis === 'ktp';
  const docLabel = ID_JENIS_LABEL[idJenis];
  // The type the customer chose for the ticket at the kiosk, if the queue machine sent it.
  const tiket = live.antrianCall?.status === 'dipanggil' ? live.antrianCall : null;
  const [jenis, setJenis] = useState<TxJenis>(tiket?.jenis ?? 'jual');
  // Jual only: Buyback LM (logam mulia) or Jual Perhiasan
  const [buybackLm, setBuybackLm] = useState(tiket?.buybackLm === true);
  useEffect(() => {
    setBuybackLm(tiket?.buybackLm === true); // the next ticket is another customer
    if (tiket?.jenis) setJenis(tiket.jenis);
  }, [tiket?.id, tiket?.jenis, tiket?.buybackLm]);
  const [ktp, setKtp] = useState<{ ref: string; preview: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // "Mulai transaksi" is being sent: a second click (or Enter) must not start a second transaction for the same ticket
  const [mulai, setMulai] = useState(false);
  const mulaiRef = useRef(false);
  const [note, setNote] = useState('');
  // ID photo: device camera or file only (the tray camera is for the gold, not the card)
  const [source, setSource] = useState<'device' | 'file'>('device');
  const [deviceId, setDeviceId] = useState(localStorage.getItem('re_ktp_cam') ?? '');
  const { devices, error: camError } = useVideoDevices(source === 'device');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const kameraRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [idv, setIdv] = useState<IdvState | null>(null);
  const [idvBusy, setIdvBusy] = useState(false);
  const [idvError, setIdvError] = useState<{ msg: string; providerDown: boolean } | null>(null);
  const [override, setOverride] = useState('');

  // A newer SIM whose number is the NIK (agreeing with the birth date): verified at Dukcapil like a KTP.
  const simNik = idJenis === 'sim' && simBerNik(c.idNomor, isoToDmy(c.tglLahir) || null);
  const pakaiNik = isKtp || simNik;
  const nikAktif = isKtp ? c.nik : simNik ? c.idNomor : '';
  const dataKey = `${nikAktif}|${c.nama.trim().toUpperCase()}|${c.tglLahir}|${ktp?.ref ?? ''}`;
  const idNomorOk = idJenis === 'sim' ? /^\d{10,16}$/.test(c.idNomor) : idJenis === 'paspor' ? /^[A-Z0-9]{6,12}$/.test(c.idNomor) : true;
  const custKey = pakaiNik ? nikAktif : idNomorOk ? idKey(idJenis, c.idNomor) : '';
  const idvValid = idv && idv.key === dataKey ? idv : null;

  // Customer lookup as soon as the NIK is complete (from KTP OCR or typed).
  const [known, setKnown] = useState<KnownCustomer | null>(null);
  useEffect(() => {
    setKnown(null);
    if (isKtp ? c.nik.length !== 16 : !custKey) return;
    let cancelled = false;
    api<KnownCustomer>(`/api/customers/${encodeURIComponent(custKey)}`)
      .then((k) => {
        if (cancelled || !k.found) return;
        setKnown(k);
        setC((prev) => ({
          ...prev,
          // A verified customer's name & birth date are the verified ones.
          nama: k.verified ? k.nama : prev.nama || k.nama,
          tglLahir: k.verified ? dmyToIso(k.tglLahir) || prev.tglLahir : prev.tglLahir || dmyToIso(k.tglLahir),
          hp: prev.hp || k.hp || '',
          alamat: prev.alamat || k.alamat || '',
          agama: prev.agama || k.agama || '',
          kota: prev.kota || k.kota || '',
        }));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [custKey]);
  // Old CRM (IONBIT): once the NIK and name are in (KTP read), or else a typed phone number, look the person up; their
  // phone number and Google review status fill in. A short pause so typing does not ask on every key.
  const [ionbit, setIonbit] = useState<PelangganIonbit | null>(null);
  const hpDigit = c.hp.replace(/\D/g, '');
  const ionbitKunci = pakaiNik && nikAktif.length === 16 && c.nama.trim().length >= 3 ? `nik:${nikAktif}:${c.nama.trim().toUpperCase()}` : hpDigit.length >= 10 ? `hp:${hpDigit}` : '';
  useEffect(() => {
    if (!ionbitKunci) {
      setIonbit(null);
      return;
    }
    let batal = false;
    const t = setTimeout(() => {
      api<PelangganIonbit>('/api/customers/ionbit', { body: ionbitKunci.startsWith('nik:') ? { nik: nikAktif, nama: c.nama, hp: c.hp } : { hp: c.hp, nama: c.nama } })
        .then((p) => {
          if (batal) return;
          setIonbit(p.found ? p : null);
          if (p.found && p.hp) setC((prev) => (prev.hp ? prev : { ...prev, hp: p.hp!.startsWith('62') ? '0' + p.hp!.slice(2) : p.hp! }));
        })
        .catch(() => {});
    }, 600);
    return () => {
      batal = true;
      clearTimeout(t);
    };
  }, [ionbitKunci]);
  const knownVerified =
    !!known?.verified && known.nama === c.nama.trim().toUpperCase() && dmyToIso(known.tglLahir) === c.tglLahir;

  // Tray camera normally runs only during a transaction; keep it on while this form is open.
  useEffect(() => {
    const on = () => api(`/api/counters/${counterId}/preview`, { body: { on: true } }).catch(() => {});
    on();
    const t = setInterval(on, 60_000);
    return () => {
      clearInterval(t);
      api(`/api/counters/${counterId}/preview`, { body: { on: false } }).catch(() => {});
    };
  }, [counterId]);

  useEffect(() => {
    // none chosen yet, or the remembered camera is not on this device (any more): the first one
    if (source === 'device' && devices[0] && !devices.some((d) => d.deviceId === deviceId)) setDeviceId(devices[0].deviceId);
  }, [devices, source]);

  /** The picture just taken, shown at once while the server stores and reads it. */
  const [pratinjau, setPratinjau] = useState<string | null>(null);
  /**
   * Sends the photo to be read. `mentah`: the full-resolution original (device camera), sent after the reading
   * so CS does not wait for its upload.
   */
  async function readKtp(body: { fromCamera?: boolean; image?: string }, foto?: string | null, mentah?: () => string | null) {
    if (foto) setPratinjau(foto);
    setBusy(true);
    setNote('');
    setIdv(null);
    setIdvError(null);
    const mulai = performance.now();
    try {
      const r = await api<{
        ref: string;
        preview?: string;
        nik?: string | null;
        nomor?: string | null;
        kewarganegaraan?: string | null;
        nama: string | null;
        tglLahir: string | null;
        alamat?: string | null;
        agama?: string | null;
        kota?: string | null;
        source: string | null;
        note?: string;
      }>(`/api/counters/${counterId}/ktp`, { body: { ...body, jenis: idJenis, pratinjau: !body.image } });
      const detik = ((performance.now() - mulai) / 1000).toLocaleString('id-ID', { maximumFractionDigits: 1 });
      setKtp({ ref: r.ref, preview: r.preview ?? body.image ?? '' });
      if (mentah) {
        // after the screen has shown the result: encoding a 4K picture takes a moment on a tablet
        setTimeout(() => {
          const image = mentah();
          if (image) api(`/api/counters/${counterId}/ktp-mentah`, { body: { ktpRef: r.ref, image } }).catch((e) => console.warn('foto mentah KTP gagal dikirim', e));
        }, 300);
      }
      setPratinjau(null);
      setC((prev) => ({
        ...prev,
        nik: isKtp ? (r.nik ?? prev.nik) : prev.nik,
        idNomor: !isKtp ? (r.nomor ?? prev.idNomor) : prev.idNomor,
        kewarganegaraan: idJenis === 'paspor' ? (r.kewarganegaraan ?? prev.kewarganegaraan) : prev.kewarganegaraan,
        nama: r.nama ?? prev.nama,
        tglLahir: dmyToIso(r.tglLahir) || prev.tglLahir,
        alamat: r.alamat || prev.alamat,
        agama: r.agama || prev.agama,
        kota: r.kota || prev.kota,
      }));
      const got = isKtp ? r.nik : r.nomor;
      setNote(
        got
          ? `✓ Terisi otomatis dari ${docLabel}${r.source === 'api.co.id' ? ` (OCR ${docLabel})` : ' (AI)'} dalam ${detik} detik — cocokkan dengan dokumen aslinya.`
          : `${r.note ? r.note + '. ' : ''}Isi data manual.`,
      );
    } catch (e: any) {
      setPratinjau(null);
      setNote(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    setIdvBusy(true);
    setIdvError(null);
    try {
      const res = await fetch(`/api/counters/${counterId}/ktp-verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${getToken()}` },
        body: JSON.stringify({ ktpRef: ktp?.ref, nik: nikAktif, nama: c.nama, tglLahir: isoToDmy(c.tglLahir) }),
      });
      const d = await res.json();
      if (!res.ok) setIdvError({ msg: d.error ?? `HTTP ${res.status}`, providerDown: !!d.providerDown });
      else setIdv({ ...d, key: dataKey });
    } catch (e: any) {
      setIdvError({ msg: e.message, providerDown: true });
    } finally {
      setIdvBusy(false);
    }
  }

  // Agama and Kota/Kabupaten are required too (not for demo accounts; a passport carries no religion).
  const agamaWajib = !demo && idJenis !== 'paspor';
  const kotaWajib = !demo;
  // every jual needs the birth date: under 21 a parent's consent is required
  const tglWajib = !isKtp || idvEnabled || (jenis === 'jual' && !demo);
  // What Dukcapil needs: photo, name, NIK / number, birth date.
  const identitasLengkap =
    (!!ktp || demo) &&
    !!c.nama.trim() &&
    (isKtp
      ? c.nik.length === 16 && (!tglWajib || !!c.tglLahir)
      : idNomorOk && !!c.tglLahir && (idJenis !== 'paspor' || !!c.kewarganegaraan.trim()));
  const filled = identitasLengkap && (demo || c.alamat.trim().length >= 10) && (!agamaWajib || !!c.agama) && (!kotaWajib || !!c.kota.trim());
  // Older SIM / passport: no Dukcapil (no NIK on those documents) — the document itself is the identity
  const waOk = jenis !== 'cek' || demo || !!waNumber(c.hp); // Cek Emas: the result is sent there
  const idvOk = !pakaiNik || !idvEnabled || knownVerified || idvValid?.result === 'verified' || (!!idvError?.providerDown && override.trim().length >= 5);
  const canStart = filled && waOk && idvOk;
  // What still stops "Mulai transaksi", in form order; `kolom` is the data-wajib of the field to go back to.
  const kurang: { kolom: string; label: string }[] = [];
  if (!ktp && !demo) kurang.push({ kolom: 'foto', label: `Foto ${docLabel}` });
  if (!c.nama.trim()) kurang.push({ kolom: 'nama', label: 'Nama lengkap' });
  if (isKtp && c.nik.length !== 16) kurang.push({ kolom: 'nomor', label: 'NIK (16 angka)' });
  if (!isKtp && !idNomorOk) kurang.push({ kolom: 'nomor', label: idJenis === 'sim' ? 'Nomor SIM (10–16 angka)' : 'Nomor paspor (6–12 huruf/angka)' });
  if (idJenis === 'paspor' && !c.kewarganegaraan.trim()) kurang.push({ kolom: 'kewarganegaraan', label: 'Kewarganegaraan' });
  if (!c.tglLahir && tglWajib) kurang.push({ kolom: 'tglLahir', label: 'Tanggal lahir' });
  if (agamaWajib && !c.agama) kurang.push({ kolom: 'agama', label: 'Agama' });
  if (kotaWajib && !c.kota.trim()) kurang.push({ kolom: 'kota', label: 'Kota/Kabupaten' });
  if (!demo && c.alamat.trim().length < 10) kurang.push({ kolom: 'alamat', label: 'Alamat (minimal 10 karakter)' });
  if (!waOk) kurang.push({ kolom: 'hp', label: 'Nomor HP WhatsApp (untuk kirim hasil cek)' });
  if (identitasLengkap && !idvOk) kurang.push({ kolom: 'verifikasi', label: 'Verifikasi identitas ke Dukcapil' });
  // Shown once CS presses "Mulai transaksi" with something missing; it goes away when the data is complete.
  const [tolak, setTolak] = useState(false);
  useEffect(() => {
    if (canStart) setTolak(false);
  }, [canStart]);
  const kartuRef = useRef<HTMLDivElement>(null);
  /** Back to the data form: scrolls to the first field still missing and puts the cursor in it. */
  const kembaliKeData = () => {
    const kolom = kurang[0]?.kolom;
    const el = (kolom && (kartuRef.current?.parentElement?.querySelector<HTMLElement>(`[data-wajib="${kolom}"]`) ?? null)) || kartuRef.current;
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const fokus = el?.matches('input, select, textarea, button') ? el : el?.querySelector<HTMLElement>('input, select, textarea, button');
    setTimeout(() => fokus?.focus({ preventScroll: true }), 350);
  };
  const chooseDoc = (j: IdJenis) => {
    if (j === idJenis) return;
    setIdJenis(j);
    setKtp(null);
    setPratinjau(null);
    setNote('');
    setIdv(null);
    setIdvError(null);
  };

  return (
    <div className="cs-isi">
      <div className="card cs-ktp" data-wajib="foto">
        <header>
          <span>
            Foto kartu identitas
            {demo && <small> · opsional (akun demo)</small>}
          </span>
          <span className="cs-pilih">
            <select className="in" aria-label="Sumber foto" value={source} onChange={(e) => setSource(e.target.value as 'device' | 'file')}>
              <option value="device">Kamera perangkat</option>
              <option value="file">Unggah file</option>
            </select>
            <img src="/figma-cs/chevron-bawah.svg" alt="" width={18} height={18} />
          </span>
        </header>
        <div className="body">
          <div className="cs-pil" role="group" aria-label="Dokumen identitas">
            {(['ktp', 'sim', 'paspor'] as const).map((j) => (
              <button key={j} type="button" className={idJenis === j ? 'on' : ''} aria-pressed={idJenis === j} onClick={() => chooseDoc(j)}>
                {ID_JENIS_LABEL[j]}
              </button>
            ))}
          </div>
          {!isKtp && (
            <div className="muted" style={{ fontSize: 12, margin: '-4px 0 10px' }}>
              {idJenis === 'sim'
                ? simNik
                  ? 'Nomor SIM ini adalah NIK, jadi diverifikasi ke Dukcapil seperti KTP.'
                  : 'SIM baru bernomor NIK diverifikasi ke Dukcapil; SIM lama (nomor belum NIK) tidak. Isi nomor dan tanggal lahir sesuai kartu.'
                : `${docLabel} tidak memuat NIK, jadi tidak diverifikasi ke Dukcapil.`}{' '}
              Tercatat di transaksi sebagai identitas {docLabel}.
            </div>
          )}

          {(pratinjau || ktp) && (
            <div className="ktp-pratinjau">
              <img src={pratinjau ?? ktp!.preview} alt={`Foto ${docLabel}`} />
              {busy && <span className="ktp-membaca">Membaca {docLabel}…</span>}
            </div>
          )}

          {source === 'device' && (
            <>
              {camError ? (
                <>
                  <div className="error">{camError}</div>
                  <button className="btn block cs-ambil" disabled={busy} onClick={() => kameraRef.current?.click()}>
                    <img src="/figma-cs/kamera.svg" alt="" width={20} height={20} />
                    Buka aplikasi kamera tablet
                  </button>
                </>
              ) : (
                <>
                  {devices.length > 0 && <DeviceVideo deviceId={deviceId} videoRef={videoRef} />}
                  {devices.length > 1 && (
                    <select
                      className="in"
                      aria-label="Kamera perangkat"
                      style={{ marginTop: 10 }}
                      value={deviceId}
                      onChange={(e) => {
                        setDeviceId(e.target.value);
                        localStorage.setItem('re_ktp_cam', e.target.value);
                      }}
                    >
                      {devices.map((d) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {d.label}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    className="btn block cs-ambil"
                    disabled={busy || devices.length === 0}
                    onClick={async () => {
                      // full camera resolution is kept by the server as foto mentah, sent after the reading copy
                      setNote('Mengambil gambar…');
                      // a small copy first, on screen at once; the full-size picture is made after it is painted
                      const cepat = await captureJpegTunggu(() => videoRef.current, 960, 0.7);
                      if (cepat) {
                        setPratinjau(cepat);
                        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
                      }
                      // one frame: a copy sized for reading goes now, the full-resolution original after the reading
                      const bingkai = cepat ? ambilBingkai(videoRef.current) : null;
                      const img = bingkai?.salin(2000, 0.88) ?? (cepat && captureJpeg(videoRef.current, 2000, 0.88));
                      if (img) readKtp({ image: img }, cepat, bingkai ? () => bingkai.salin(Infinity, 0.85) : undefined);
                      else setNote('Kamera belum menampilkan gambar. Tunggu sampai gambar kamera muncul di atas, pilih kamera lain, atau unggah file.');
                    }}
                  >
                    <img src="/figma-cs/kamera.svg" alt="" width={20} height={20} />
                    {ktp ? 'Foto ulang' : `Ambil foto ${docLabel}`}
                  </button>
                  <button className="btn ghost block" disabled={busy} onClick={() => kameraRef.current?.click()}>
                    Pakai aplikasi kamera tablet
                  </button>
                </>
              )}
            </>
          )}

          {source === 'file' && (
            <button className="btn block cs-ambil" disabled={busy} onClick={() => fileRef.current?.click()}>
              Pilih foto {docLabel} (JPG/PNG)
            </button>
          )}
          {/* the device's own camera app: works where the in-page camera cannot open (some tablets' WebView) */}
          <input
            ref={kameraRef}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) {
                const img = await kecilkanGambar(await fileToDataUrl(f));
                await readKtp({ image: img }, img);
              }
              e.target.value = '';
            }}
          />
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) {
                const img = await kecilkanGambar(await fileToDataUrl(f));
                await readKtp({ image: img }, img);
              }
              e.target.value = '';
            }}
          />
          <div className="cs-catatan">
            {busy ? `Membaca ${docLabel}…` : note || (idJenis === 'paspor' ? 'Foto halaman data paspor (dengan foto & baris MRZ), jelas dan tidak silau.' : 'Pastikan seluruh kartu terlihat jelas dan tidak silau.')}
          </div>
        </div>
      </div>

      <div className="card cs-data" ref={kartuRef}>
        <header>Data pelanggan</header>
        <form
          className="body"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canStart) {
              setTolak(true);
              return;
            }
            if (mulaiRef.current) return;
            mulaiRef.current = true;
            setMulai(true);
            void Promise.resolve(
              run(
              () =>
                api(`/api/counters/${counterId}/transactions`, {
                  body: {
                    customer: isKtp
                      ? { nama: c.nama, nik: c.nik, hp: c.hp, tglLahir: isoToDmy(c.tglLahir), alamat: c.alamat, agama: c.agama, kota: c.kota }
                      : { nama: c.nama, nik: '', hp: c.hp, tglLahir: isoToDmy(c.tglLahir), alamat: c.alamat, agama: c.agama, kota: c.kota, idJenis, idNomor: c.idNomor, kewarganegaraan: c.kewarganegaraan },
                    ktpRef: ktp?.ref,
                    idvRef: pakaiNik ? (idvValid?.ref ?? undefined) : undefined,
                    idvOverride: pakaiNik && !idvValid && idvError?.providerDown ? override : undefined,
                    jenis,
                    buybackLm: jenis === 'jual' ? buybackLm : null,
                  },
                }),
              'Transaksi dibuat — tablet pelanggan menampilkan sapaan',
              ),
            ).finally(() => {
              mulaiRef.current = false;
              setMulai(false);
            });
          }}
        >
          <label className="f">
            Jenis transaksi
            {tiket?.jenis && (
              <small className="muted">
                {' '}
                · {tiket.jenis === jenis && (tiket.jenis !== 'jual' || tiket.buybackLm == null || tiket.buybackLm === buybackLm) ? `sesuai tiket antrian ${tiket.ticket}` : `tiket antrian ${tiket.ticket}: ${labelJenisTx(tiket.jenis, tiket.buybackLm)}`}
              </small>
            )}
          </label>
          <div className="cs-pil" role="group" aria-label="Jenis transaksi">
            {TX_PILIHAN.map((p) => {
              const on = jenis === p.jenis && (p.buybackLm == null || p.buybackLm === buybackLm);
              return (
                <button
                  type="button"
                  key={p.key}
                  className={on ? 'on' : ''}
                  aria-pressed={on}
                  onClick={() => {
                    setJenis(p.jenis);
                    setBuybackLm(p.buybackLm === true);
                  }}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
          {jenis === 'jual' && buybackLm && (
            <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>
              Khusus logam mulia: LM Raja Emas, ANTAM, atau brand lain. Merek dan kondisi menentukan cara cek dan harganya.
            </div>
          )}
          {jenis === 'cek' && (
            <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>
              Berat dan kadar emas diperiksa seperti Jual, tanpa harga. Hasilnya dikirim ke WhatsApp pelanggan.
            </div>
          )}
          <label className="f">
            Nama lengkap<b className="wajib">*</b>
          </label>
          <input className="in" data-wajib="nama" value={c.nama} placeholder={`Sesuai ${docLabel}`} onChange={(e) => setC({ ...c, nama: e.target.value })} />
          {isKtp ? (
            <>
              <label className="f">
                NIK<b className="wajib">*</b>
              </label>
              <input className="in" data-wajib="nomor" inputMode="numeric" value={c.nik} placeholder="16 angka" onChange={(e) => setC({ ...c, nik: e.target.value.replace(/\D/g, '').slice(0, 16) })} />
            </>
          ) : idJenis === 'sim' ? (
            <>
              <label className="f">
                Nomor SIM<b className="wajib">*</b>
              </label>
              <input className="in" data-wajib="nomor" inputMode="numeric" value={c.idNomor} onChange={(e) => setC({ ...c, idNomor: e.target.value.replace(/\D/g, '').slice(0, 16) })} />
            </>
          ) : (
            <>
              <label className="f">
                Nomor paspor<b className="wajib">*</b>
              </label>
              <input className="in" data-wajib="nomor" value={c.idNomor} onChange={(e) => setC({ ...c, idNomor: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) })} />
              <label className="f">
                Kewarganegaraan<b className="wajib">*</b>
              </label>
              <input className="in" data-wajib="kewarganegaraan" value={c.kewarganegaraan} placeholder="mis. INDONESIA, MALAYSIA" onChange={(e) => setC({ ...c, kewarganegaraan: e.target.value.toUpperCase().slice(0, 60) })} />
            </>
          )}
          <label className="f">
            Tanggal lahir{tglWajib ? <b className="wajib">*</b> : ''}
          </label>
          <div className="row" data-wajib="tglLahir" style={{ alignItems: 'center', gap: 10 }}>
            <TanggalLahir value={c.tglLahir} onChange={(tglLahir) => setC((prev) => ({ ...prev, tglLahir }))} />
            {umur(isoToDmy(c.tglLahir)) != null && <span className="pill">Usia {umur(isoToDmy(c.tglLahir))} tahun</span>}
          </div>
          {jenis === 'jual' && dibawahUsiaJual(isoToDmy(c.tglLahir)) && (
            <div className="batas-tunai" role="alert">
              <span className="ms" aria-hidden>
                group
              </span>
              <div>
                <b>Di bawah {USIA_JUAL} tahun: wajib surat izin orang tua.</b> Siapkan suratnya; diunggah setelah transaksi dimulai, sebelum tahap Persetujuan.
              </div>
            </div>
          )}
          <label className="f">
            Agama{agamaWajib ? <b className="wajib">*</b> : ''}
          </label>
          <select className={`in${c.agama ? '' : ' kosong'}`} data-wajib="agama" value={c.agama} onChange={(e) => setC({ ...c, agama: e.target.value })}>
            <option value="">Contoh: Islam</option>
            {AGAMA_OPTIONS.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
          <label className="f">
            Kota/Kabupaten{kotaWajib ? <b className="wajib">*</b> : ''}
          </label>
          <input className="in" data-wajib="kota" value={c.kota} placeholder="Contoh: Jakarta Pusat" onChange={(e) => setC({ ...c, kota: e.target.value.toUpperCase().slice(0, 80) })} />
          <label className="f">
            Alamat{idJenis === 'paspor' ? ' tempat tinggal' : ''}
            {demo ? '' : <b className="wajib">*</b>}
          </label>
          <textarea
            className="in"
            data-wajib="alamat"
            rows={2}
            value={c.alamat}
            placeholder="Nama jalan, RT/RW, kelurahan"
            onChange={(e) => setC({ ...c, alamat: e.target.value.toUpperCase().slice(0, 300) })}
            style={{ resize: 'vertical', width: '100%' }}
          />
          <label className="f">
            Nomor HP{jenis === 'cek' && !demo ? <b className="wajib">*</b> : ''} <small className="muted">· WhatsApp, {jenis === 'cek' ? 'untuk kirim hasil cek' : 'untuk kirim nota & laporan'}</small>
          </label>
          <input className="in" data-wajib="hp" inputMode="tel" value={c.hp} placeholder="08xxx" onChange={(e) => setC({ ...c, hp: e.target.value })} />
          {(ionbit || known?.googleReviewSudah) && (
            <div className="pelanggan-lama">
              <span className="ms" aria-hidden>
                person_check
              </span>
              <span>
                {ionbit ? (
                  <>
                    <b>Pelanggan lama (CRM IONBIT)</b> · {ionbit.nama}
                    {ionbit.transaksi ? ` · ${ionbit.transaksi} transaksi` : ''}
                    {ionbit.terakhir ? `, terakhir ${new Date(ionbit.terakhir).toLocaleDateString('id-ID')}` : ''}
                    {ionbit.cocok === 'hp' ? ' · dikenali dari No. HP, pastikan orangnya sama' : ''}
                    <br />
                  </>
                ) : null}
                Ulasan Google Maps:{' '}
                <b className={ionbit?.sudahUlasan || known?.googleReviewSudah ? 'ok' : ''}>{ionbit?.sudahUlasan || known?.googleReviewSudah ? 'sudah mengulas' : 'belum mengulas'}</b>
              </span>
            </div>
          )}

          {idvEnabled && pakaiNik && (
            <div data-wajib="verifikasi" style={{ marginTop: 14, padding: 12, borderRadius: 12, background: '#faf6ee', border: '1px solid var(--line)' }}>
              <div style={{ fontWeight: 700, marginBottom: 6 }}>3 · Verifikasi ke data kependudukan (Dukcapil)</div>
              {knownVerified && (
                <div className="pill ok" style={{ fontSize: 13, whiteSpace: 'normal' }}>
                  ✓ Pelanggan terdaftar — sudah terverifikasi sejak {new Date(known!.verifiedAt!).toLocaleDateString('id-ID')}
                  {known!.txCount ? ` · ${known!.txCount} transaksi sebelumnya` : ''}. Tidak perlu verifikasi ulang.
                </div>
              )}
              {known?.verified && !knownVerified && (
                <div className="error" style={{ margin: '0 0 6px' }}>
                  NIK ini sudah terverifikasi atas nama <b>{known.nama}</b> ({known.tglLahir}). Data yang diisi berbeda — kembalikan sesuai data
                  terverifikasi atau verifikasi ulang.
                </div>
              )}
              {known && !known.verified && (
                <div className="muted" style={{ fontSize: 13, marginBottom: 6 }}>
                  Pelanggan pernah bertransaksi {known.txCount}× tetapi belum terverifikasi.
                </div>
              )}
              {idvValid?.result === 'verified' && (
                <div className="pill ok" style={{ fontSize: 13 }}>
                  ✓ Identitas terverifikasi{idvValid.cached ? ' (hasil verifikasi sebelumnya, tanpa biaya)' : ''}
                  {idvValid.referenceNumber ? ` · ${idvValid.referenceNumber}` : ''}
                </div>
              )}
              {idvValid?.result === 'rejected' && (
                <div className="error" style={{ margin: 0 }}>
                  ✗ Identitas ditolak: {idvValid.rejectReason ?? 'data tidak cocok'}. Periksa ulang nama, NIK, dan tanggal lahir sesuai KTP. Transaksi
                  tidak bisa dilanjutkan dengan identitas ini.
                </div>
              )}
              {idvError && (
                <div className="error" style={{ margin: '6px 0' }}>
                  {idvError.msg}
                </div>
              )}
              {idvError?.providerDown && (
                <>
                  <label className="f">Layanan verifikasi gangguan — lanjut tanpa verifikasi? Tulis alasannya (tercatat di audit):</label>
                  <input className="in" value={override} onChange={(e) => setOverride(e.target.value)} placeholder="mis. layanan verifikasi timeout, KTP asli sudah diperiksa" />
                </>
              )}
              {!idvValid && !knownVerified && (
                <button type="button" className="btn gold sm" style={{ marginTop: 8 }} disabled={!identitasLengkap || idvBusy} onClick={verify}>
                  {idvBusy ? 'Memverifikasi…' : 'Verifikasi identitas'}
                </button>
              )}
              {!identitasLengkap && <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>Lengkapi foto KTP, nama, NIK, dan tanggal lahir dulu.</div>}
            </div>
          )}

          {tolak && kurang.length > 0 && (
            <div className="data-kurang" role="alert">
              <span className="ms" aria-hidden>
                error
              </span>
              <div>
                <b>Transaksi tidak dapat dimulai</b>
                <div>Data wajib pelanggan belum lengkap. Lengkapi dulu:</div>
                <ul>
                  {kurang.map((k) => (
                    <li key={k.kolom + k.label}>{k.label}</li>
                  ))}
                </ul>
                <button type="button" className="btn ghost sm" onClick={kembaliKeData}>
                  <span className="ms" aria-hidden>
                    arrow_back
                  </span>
                  Kembali ke verifikasi data
                </button>
              </div>
            </div>
          )}
          <button className={`btn block cs-mulai${canStart ? '' : ' belum-lengkap'}`} disabled={mulai} aria-disabled={!canStart}>
            {mulai ? 'Membuat transaksi…' : 'Mulai transaksi'}
          </button>
        </form>
      </div>
    </div>
  );
}

const fileToDataUrl = (f: File) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = rej;
    r.readAsDataURL(f);
  });

/** Opens the private KTP photo: the server checks access and gives a short-lived link. */
/**
 * Branch price changed while this jual runs (before the BAST signature): CS asks Finance whether the transaction keeps
 * its starting price or follows the latest one. Finance has KONFIRMASI_HARGA_MENIT minutes, then the latest price applies.
 */
function KonfirmasiHargaCs({ tx, run }: { tx: Transaction; run: (fn: () => Promise<unknown>, ok?: string) => void }) {
  const [cek, setCek] = useState<{ berubah: boolean; lama?: { hargaMurni: number }; baru?: { hargaMurni: number } } | null>(null);
  const [, setDetik] = useState(0);
  const k = tx.konfirmasiHarga;
  const aktif = tx.jenis === 'jual' && tx.status === 'aktif' && !tx.signatureUrl;
  useEffect(() => {
    if (!aktif || k?.status === 'menunggu') return;
    const muat = () => api<typeof cek>(`/api/tx/${tx.id}/harga-terbaru`).then(setCek, () => {});
    void muat();
    const t = window.setInterval(muat, 60_000);
    return () => window.clearInterval(t);
  }, [tx.id, aktif, k?.status, tx.hargaMurni]);
  useEffect(() => {
    if (k?.status !== 'menunggu') return;
    const t = window.setInterval(() => setDetik((d) => d + 1), 1000);
    return () => window.clearInterval(t);
  }, [k?.status]);
  if (!aktif && !k) return null;
  const gram = (n?: number) => (n ? `${rupiah(n)}/g` : '–');
  if (k?.status === 'menunggu') {
    const sisa = Math.max(0, Math.ceil((Date.parse(k.batasAt) - Date.now()) / 1000));
    return (
      <span className="pill bad" title={`Diminta ${k.dimintaOleh}`}>
        Harga berubah {gram(k.lama.hargaMurni)} → {gram(k.baru.hargaMurni)} · menunggu Finance {Math.floor(sisa / 60)}:{String(sisa % 60).padStart(2, '0')} (lewat batas = harga terbaru)
      </span>
    );
  }
  return (
    <>
      {k && (
        <span className="pill ok" title={k.diputusOleh ? `Diputuskan ${k.diputusOleh}` : 'Batas 30 menit terlewati'}>
          Harga: {k.status === 'awal' ? 'harga awal' : 'harga terbaru'} {k.otomatis ? '(otomatis, lewat 30 menit)' : `(Finance${k.diputusOleh ? ` · ${k.diputusOleh}` : ''})`}
        </span>
      )}
      {aktif && cek?.berubah && (
        <>
          <span className="pill bad">
            Harga cabang berubah: {gram(cek.lama?.hargaMurni)} → {gram(cek.baru?.hargaMurni)}
          </span>
          <button type="button" className="btn sm" onClick={() => run(() => api(`/api/tx/${tx.id}/konfirmasi-harga`, { body: {} }), 'Konfirmasi harga dikirim ke Finance')}>
            Minta konfirmasi Finance
          </button>
        </>
      )}
    </>
  );
}

async function openKtp(txId: string) {
  const w = window.open('', '_blank');
  try {
    const url = await tautanFile(`/api/tx/${txId}/ktp`);
    if (w) w.location.href = url;
    else window.location.href = url;
  } catch {
    w?.close();
    alert('Foto identitas tidak bisa dibuka');
  }
}

/** Seconds after the transaction opened before a missing customer photo is reported. */
const FOTO_TABLET_TENGGANG = 45;

/**
 * Every transaction needs one front-camera photo of the customer from the tablet. The tablet keeps trying by itself;
 * when it still has none after a while, CS is told so the tablet gets fixed while the customer is still there.
 */
function FotoPelangganBelum({ tx }: { tx: Transaction }) {
  const lewat = () => Date.now() - new Date(tx.createdAt).getTime() > FOTO_TABLET_TENGGANG * 1000;
  const [telat, setTelat] = useState(lewat);
  useEffect(() => {
    if (telat) return;
    const t = setTimeout(() => setTelat(true), Math.max(0, new Date(tx.createdAt).getTime() + FOTO_TABLET_TENGGANG * 1000 - Date.now()));
    return () => clearTimeout(t);
  }, [tx.id, telat]);
  useEffect(() => setTelat(lewat()), [tx.id]);
  if (!telat || (tx.fotoTablet ?? 0) > 0) return null;
  return (
    <div className="foto-belum" role="alert">
      <span className="ms" aria-hidden>
        no_photography
      </span>
      <div>
        <b>Foto pelanggan dari tablet belum terambil</b>
        <div>
          Pastikan tablet pelanggan menyala dan menampilkan transaksi ini, dan izin kamera untuk aplikasi atau browser tablet sudah diberikan. Tablet
          terus mencoba sendiri; peringatan ini hilang begitu foto masuk.
        </div>
      </div>
    </div>
  );
}

function ActiveTx({
  tx,
  live,
  counterId,
  run,
  scaleOcr,
  scaleRoi,
  airRoi,
  demo,
  fokus,
  setFokus,
}: {
  demo?: boolean;
  /** first check of jual/cek: one item at a time (camera + stages) instead of the table */
  fokus: boolean;
  setFokus: (v: boolean) => void;
  tx: Transaction;
  live: ReturnType<typeof useCounterLive>;
  counterId: string;
  run: (fn: () => Promise<unknown>, ok?: string) => void;
  scaleOcr: boolean;
  scaleRoi: ScaleRoi | null;
  airRoi: ScaleRoi | null;
}) {
  const phase: Phase = tx.step === 'validasi' ? 'validasi' : 'awal';
  const [sel, setSel] = useState<string | null>(null);
  // An item whose XRF test is still running is not done yet: CS may shoot more points than the minimum and
  // presses Selesai when the test is complete.
  const xrfJalanItem = live.xrfProcessing?.itemId ?? null;
  const selesai = (it: Transaction['items'][number]) => itemBeres(it, phase) && xrfJalanItem !== it.id;
  // Without a choice by CS: the first item that is not done yet.
  const item = useMemo(() => tx.items.find((i) => i.id === sel) ?? tx.items.find((i) => !selesai(i)) ?? tx.items[0] ?? null, [tx, sel, phase]);
  const p = item ? item[phase] : null;
  const STEPS = stepsFor(tx.jenis);
  const beli = tx.jenis === 'beli';
  const cek = tx.jenis === 'cek';
  const keys = STEPS.map((s) => s.key);
  const idx = keys.indexOf(tx.step);
  const goto = (step: StepKey) => run(() => api(`/api/tx/${tx.id}/step`, { body: { step } }));
  // Validasi = CS confirms the first check; re-weighing / XRF is optional (opened on demand).
  const started = tx.items.some((it) => phaseStarted(it.validasi));
  // Validasi opens on the comparison table; "Cek ulang" on a row opens that item's check (ulang).
  const [ulang, setUlang] = useState(false);
  const [batal, setBatal] = useState(false);
  const measuring = tx.step === 'cek' || tx.step === 'welcome' || (tx.step === 'validasi' && ulang);

  const lanjut = tx.step !== 'tinjau' && tx.step !== 'persetujuan' && tx.step !== 'validasi' && STEPS[idx + 1] ? keys[idx + 1] : tx.step === 'persetujuan' && tx.approvedAt ? 'validasi' : null;
  const inisial = tx.customer.nama
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase();

  const kaki = (
    <div className="cs-kaki">
      <div className="cs-pelanggan">
        <span className="cs-pelanggan-chip">
          <i aria-hidden>{inisial}</i>
          <b>{tx.customer.nama}</b> · {jenisSingkat(tx.jenis, tx.buybackLm)}
        </span>
        <span className="cs-pelanggan-detail">
          {tx.no} · {identitas(tx.customer).label} {identitas(tx.customer).nomor}
          {tx.customer.idJenis === 'paspor' && tx.customer.kewarganegaraan ? ` (${tx.customer.kewarganegaraan})` : ''} · {tx.customer.hp || 'tanpa HP'}
          {tx.hasKtp && (
            <>
              {' '}
              ·{' '}
              <a href="#" onClick={(e) => (e.preventDefault(), openKtp(tx.id))}>
                lihat {identitas(tx.customer).dokumen}
              </a>
            </>
          )}
          {tx.idv?.result === 'verified' && <span className="pill ok">✓ Dukcapil</span>}
          {tx.idv?.result === 'override' && (
            <span className="pill bad" title={tx.idv.alasan}>
              {tx.customer.idJenis ? `Identitas ${identitas(tx.customer).dokumen} · tanpa Dukcapil` : 'Tanpa verifikasi'}
            </span>
          )}
          {tx.survey && (
            <>
              {' '}
              · tahu dari <b>{tx.survey.sumber ?? '–'}</b> · {labelKepemilikan(tx.survey.kepemilikan)} · bawa {tx.survey.jumlah ?? '–'} item
              {tx.survey.suratPembelian && <> · surat pembelian: <b>{tx.survey.suratPembelian}</b></>}
            </>
          )}
        </span>
        <TxExtras tx={tx} run={run} />
      </div>
      <button type="button" className="cs-batal" onClick={() => setBatal(true)}>
        Batalkan transaksi
      </button>
      {batal && (
        <TidakJadi
          jenis={tx.jenis}
          petugas
          onClose={() => setBatal(false)}
          onSubmit={(body) => {
            setBatal(false);
            run(() => api(`/api/tx/${tx.id}/cancel`, { body }), 'Transaksi dibatalkan');
          }}
        />
      )}
    </div>
  );

  const syarat = <SyaratJual tx={tx} run={run} />;

  // First check of jual / cek (Figma "Jual Emas V2"): the table with "Selanjutnya", then one item at a time.
  const awal = !beli && (tx.step === 'welcome' || tx.step === 'cek');
  const [subBuka, setSubBuka] = useState<string | null>(null);
  const [ubahKadar, setUbahKadar] = useState(false);
  useEffect(() => setUbahKadar(false), [item?.id]);
  const belumSelesai = tx.items.filter((i) => !selesai(i));
  // Opening an item starts the check: still at the welcome step, the step moves to Pemeriksaan so the customer's
  // tablet leaves the welcome form and shows the testing screen.
  const bukaItem = (id: string) => {
    setSel(id);
    setFokus(true);
    window.scrollTo(0, 0);
    if (tx.step === 'welcome' && tx.status === 'aktif') goto('cek');
  };
  const tahap = item && p ? tahapItem(tx, item, phase, live.xrfProcessing?.itemId === item.id) : null;
  // every stage saved but the measurement for the price is not chosen yet: the kadar screen
  const layarKadar = !!(fokus && item && p && tahap?.lengkap && !selesai(item) && perluPilihKadar(p));
  const itemSelesaiNow = !!(item && selesai(item));
  const nextItem = item ? [...tx.items.slice(tx.items.indexOf(item) + 1), ...tx.items].find((i) => i.id !== item.id && !selesai(i)) : undefined;
  const lanjutLabel = cek && lanjut === 'selesai' ? 'Selesai & kirim hasil' : 'Selanjutnya';
  const keLanjut = () => {
    if (!lanjut) return;
    if (cek && lanjut === 'selesai' && !confirm('Selesaikan Cek Emas? Hasil dikunci dan dikirim ke WhatsApp pelanggan.')) return;
    setFokus(false);
    goto(lanjut);
  };
  const demoBar = measuring && item && p && demo && tx.demo && (
    <div className="demo-bar">
      <span className="pill live">MODE DEMO</span>
      <span className="muted">Tanpa emas sungguhan: berat & {XRF_POINTS[phase]} titik XRF diisi otomatis.</span>
      <button className="btn gold sm" onClick={() => run(() => api(`/api/items/${item.id}/demo-fill`, { body: { phase } }), `Item ${item.no} diisi otomatis`)}>
        ⚡ Isi otomatis item {item.no}
      </button>
      {tx.items.length > 1 && (
        <button
          className="btn ghost sm"
          onClick={() =>
            run(async () => {
              for (const it of tx.items) await api(`/api/items/${it.id}/demo-fill`, { body: { phase } });
            }, 'Semua item diisi otomatis')
          }
        >
          Isi semua item
        </button>
      )}
    </div>
  );
  const acuan = measuring && item && p && (
    <AcuanPicker cek={cek} item={item} phase={phase} run={run} locked={!(phase === 'awal' ? tx.step === 'welcome' || tx.step === 'cek' : tx.step === 'validasi')} />
  );
  const periksa = measuring && item && p && (
    <TahapPeriksa
      tx={tx}
      item={item}
      phase={phase}
      pilihXrf2={acuan}
      pilihXrf1={
        <AcuanPicker
          cek={cek}
          item={item}
          phase={phase}
          run={run}
          judul="Hasil XRF 1 untuk pelanggan"
          locked={!(phase === 'awal' ? tx.step === 'welcome' || tx.step === 'cek' : tx.step === 'validasi')}
        />
      }
      xrfJalan={live.xrfProcessing?.itemId === item.id}
      onItem={setSel}
      onTahap={(t) => run(() => api(`/api/items/${item.id}/tahap`, { body: { phase, tahap: t } }))}
      foto={<GoldPhoto itemId={item.id} phase={phase} saved={p.foto} live={live} run={run} />}
      berat={
        <>
          <CamPanel src={live.frames.timbangan} live={{ feed: live.feed, cam: 'timbangan' }} empty="Kamera timbangan belum mengirim gambar">
            <ScaleBadge p={p} scale={live.scale} weighing={live.weighing} live={live.scaleLive} source={live.scaleSource} />
          </CamPanel>
          <WeighControls item={item} phase={phase} counterId={counterId} live={live} run={run} />
          {live.scaleSource?.mode !== 'rs232' && (scaleOcr || !!live.frames.timbangan) && <ScaleRoiEditor counterId={counterId} frame={live.frames.timbangan} initial={scaleRoi} />}
        </>
      }
      beratSub={scaleSourceText(live.scaleSource, live.scaleLive, scaleOcr)}
      xrf={<XrfUpload tx={tx} item={item} phase={phase} run={run} live={live} />}
      kodeLm={<KodeLm tx={tx} item={item} phase={phase} run={run} />}
      fotoBongkar={<FotoBongkarLm tx={tx} item={item} run={run} />}
      lmInfo={<LmInfo tx={tx} item={item} run={run} />}
      air={
        <>
          <AirScalePanel item={item} phase={phase} run={run} cek={cek} live={live} counterId={counterId} ai={scaleOcr} roi={airRoi} />
          {scaleOcr && !!live.frames.air && <ScaleRoiEditor counterId={counterId} frame={live.frames.air} initial={airRoi} kind="air" />}
        </>
      }
      kaki={
        fokus && itemSelesaiNow ? (
          <>
            {nextItem ? (
              <button type="button" className="cs-tahap-link" onClick={() => setSel(nextItem.id)}>
                Periksa barang berikutnya
              </button>
            ) : (
              <button type="button" className="btn cs-tahap-lanjut" onClick={keLanjut} disabled={!lanjut}>
                {lanjutLabel}
              </button>
            )}
            <button type="button" className="cs-tahap-link kecil" onClick={() => setUbahKadar((v) => !v)}>
              {ubahKadar ? 'Tutup pilihan kadar' : `Ubah kadar untuk ${cek ? 'hasil' : 'harga'}`}
            </button>
          </>
        ) : !fokus && itemSelesaiNow && nextItem ? (
          <button type="button" className="cs-tahap-link" onClick={() => setSel(nextItem.id)}>
            Periksa barang berikutnya
          </button>
        ) : undefined
      }
    />
  );

  if (awal && fokus && item && p)
    return (
      <>
        {demoBar}
        {syarat}
        {layarKadar ? acuan : periksa}
        {!layarKadar && ubahKadar && acuan}
        <div className="cs-navigasi cs-navigasi-kiri">
          <button type="button" className="btn ghost" onClick={() => setFokus(false)}>
            <span className="ms" aria-hidden>
              arrow_back
            </span>
            Rincian pemeriksaan
          </button>
        </div>
        {kaki}
      </>
    );

  if (!beli && tx.step === 'persetujuan')
    return (
      <>
        <div className="cs-tawar">
          <StepHint tx={tx} />
          {syarat}
          <div className="card cs-tawar-kartu">
            <div className="cs-tawar-total">
              <small>{cek ? 'Hasil cek' : 'Total penawaran'}</small>
              <b>{rupiah(totalTx(tx, 'awal'))}</b>
            </div>
            <dl>
              <div>
                <dt>Pelanggan</dt>
                <dd>{tx.customer.nama}</dd>
              </div>
              <div>
                <dt>Barang</dt>
                <dd>
                  <ul>
                    {tx.items.map((it) => (
                      <li key={it.id}>
                        {it.nama} · {gram(beratBersih(it.awal))}
                      </li>
                    ))}
                  </ul>
                </dd>
              </div>
            </dl>
            <button type="button" className="btn" disabled={!lanjut} onClick={keLanjut} title={lanjut ? undefined : 'Menunggu persetujuan dan tanda tangan pelanggan di tablet'}>
              Selanjutnya
            </button>
            <button type="button" className="cs-tahap-link kecil" onClick={() => goto(keys[idx - 1])}>
              Kembali ke pemeriksaan
            </button>
          </div>
        </div>
        <div className="cs-rincian-lepas">
          <h2>Rincian pemeriksaan</h2>
          <ItemTable tx={tx} phase="awal" total />
        </div>
        {kaki}
      </>
    );

  if (!beli && !cek && tx.step === 'tinjau')
    return (
      <>
        <div className="cs-tawar">
          <StepHint tx={tx} />
          <div className="card cs-tawar-kartu">
            <div className="cs-tawar-total">
              <small>Jumlah yang diterima pelanggan</small>
              <b>{rupiah(totalTx(tx, 'final'))}</b>
              {potonganTx(tx) > 0 && (
                <small>
                  Nilai emas {rupiah(nilaiEmasTx(tx, 'final'))}
                  {potonganMeterai(tx) > 0 && <> − biaya materai {rupiah(potonganMeterai(tx))}</>}
                  {potonganTransfer(tx) > 0 && <> − biaya admin transfer {rupiah(potonganTransfer(tx))}</>}
                </small>
              )}
              {meteraiMilikPribadi(tx) && <small>Materai milik pribadi: tanpa biaya materai</small>}
            </div>
            <div className="cs-tawar-aksi">
              <button
                type="button"
                className="btn ghost"
                onClick={() => confirm('Kembali ke Validasi? Tablet pelanggan ikut kembali; pelanggan belum menandatangani apa pun.') && goto('validasi')}
              >
                Kembali ke validasi
              </button>
            </div>
          </div>
        </div>
        {kaki}
      </>
    );

  if (!beli && tx.step === 'validasi' && !ulang)
    return (
      <>
        <StepHint tx={tx} />
        {syarat}
        <div className="cs-rincian-lepas">
          <h2>Rincian pemeriksaan</h2>
          <ItemTable
            tx={tx}
            phase="validasi"
            total
            aksi={(it) => (
              <button
                type="button"
                className="cs-cek-ulang"
                onClick={() => {
                  setSel(it.id);
                  setUlang(true);
                }}
              >
                <span className="ms" aria-hidden>
                  refresh
                </span>
                Cek ulang
              </button>
            )}
          />
        </div>
        <div className="cs-navigasi">
          {/* back to Penawaran; the step bar above goes straight back to Pemeriksaan */}
          <button className="btn ghost" onClick={() => goto('persetujuan')}>
            Kembali
          </button>
          <button className="btn" onClick={() => goto('tinjau')}>
            Selanjutnya
          </button>
        </div>
        {kaki}
      </>
    );

  return (
    <>
      <StepHint tx={tx} />
      {syarat}

      {beli ? (
        tx.step === 'persetujuan' ? <MetodeBeli tx={tx} run={run} /> : <BeliItems tx={tx} run={run} />
      ) : (
        <>
          <div className="card cs-rincian">
            <header>
              Rincian pemeriksaan
              {tx.step === 'validasi' && <small>validasi</small>}
            </header>
            {awal && <AddItem key={`${tx.id}-${tx.buybackLm}`} txId={tx.id} buybackLm={tx.buybackLm ?? null} run={run} />}
            <ItemTable
              tx={tx}
              phase={phase}
              selectedId={awal ? null : item?.id}
              onSelect={awal ? bukaItem : setSel}
              renderNonEmas={(it) => (
                <>
                  <NonEmas it={it} phase={phase} run={run} />
                  <LmProduct tx={tx} it={it} run={run} />
                </>
              )}
              aksi={
                awal
                  ? (it) => (
                      <span className="it-aksi-isi">
                        <button type="button" className="it-sub-btn" onClick={() => setSubBuka(subBuka === it.id ? null : it.id)}>
                          <span className="ms" aria-hidden>
                            add
                          </span>
                          Sub item
                        </button>
                        <button
                          type="button"
                          className="it-hapus"
                          aria-label={`Hapus barang ${it.no} ${it.nama}`}
                          title="Hapus barang"
                          onClick={() => confirm(`Hapus barang ${it.no} (${it.nama}) beserta hasil pemeriksaannya?`) && run(() => api(`/api/items/${it.id}`, { method: 'DELETE' }), 'Barang dihapus')}
                        >
                          <span className="ms" aria-hidden>
                            delete
                          </span>
                        </button>
                      </span>
                    )
                  : undefined
              }
              subBerat={awal ? (it, pt) => <BeratSub it={it} pt={pt} run={run} /> : undefined}
              subAksi={
                awal
                  ? (it, pt) => (
                      <button
                        type="button"
                        className="it-hapus"
                        aria-label={`Hapus sub item ${pt.nama}`}
                        title="Hapus sub item"
                        onClick={() => run(() => api(`/api/items/${it.id}/parts/${pt.id}`, { method: 'DELETE' }), 'Sub item dihapus')}
                      >
                        <span className="ms" aria-hidden>
                          delete
                        </span>
                      </button>
                    )
                  : undefined
              }
              setelah={awal ? (it) => (subBuka === it.id ? <SubBaru item={it} run={run} onClose={() => setSubBuka(null)} cek={cek} /> : null) : undefined}
            />
            {(tx.step === 'validasi' || tx.step === 'tinjau') && (
              <div className="body cs-jumlah">
                Jumlah harga awal {rupiah(totalTx(tx, 'awal'))} → total final <b>{rupiah(totalTx(tx, 'final'))}</b>
              </div>
            )}
          </div>

          {tx.step === 'validasi' && (
            <div className="card cs-validasi">
              <header>Validasi CS</header>
              <div className="body">
                <p>
                  {started
                    ? 'Pengukuran ulang dipakai sebagai hasil final. Lengkapi berat dan XRF / timbangan air tiap item yang diukur ulang.'
                    : 'Periksa hasil cek awal di tabel. Bila sesuai, lanjutkan — harga final memakai hasil cek awal. Timbang ulang / XRF hanya bila perlu.'}
                </p>
                <div className="cs-validasi-aksi">
                  <button className="btn ghost" onClick={() => setUlang(false)}>
                    <span className="ms" aria-hidden>
                      arrow_back
                    </span>
                    Rincian validasi
                  </button>
                  <button className="btn" onClick={() => goto('tinjau')}>
                    Validasi sesuai, lanjut
                  </button>
                </div>
              </div>
            </div>
          )}

          {!awal && demoBar}
          {!awal && periksa}
          {!awal && acuan}
        </>
      )}

      {awal ? (
        <div className="cs-navigasi">
          {idx > 0 && (
            <button className="btn ghost" onClick={() => goto(keys[idx - 1])}>
              Kembali
            </button>
          )}
          {tx.step === 'welcome' ? (
            // as before V2: the welcome step always has Selanjutnya, which moves the customer's tablet to Pemeriksaan
            <button className="btn" title="Lanjut ke Pemeriksaan" onClick={() => goto('cek')}>
              Selanjutnya
            </button>
          ) : (
            <button
              className="btn"
              disabled={!tx.items.length || (!belumSelesai.length && !lanjut)}
              onClick={() => (belumSelesai.length ? bukaItem(belumSelesai[0].id) : keLanjut())}
              title={belumSelesai.length ? `Periksa barang ${belumSelesai[0].no} · ${belumSelesai[0].nama}` : undefined}
            >
              {belumSelesai.length ? 'Selanjutnya' : lanjutLabel}
            </button>
          )}
        </div>
      ) : (
        (idx > 0 || lanjut) && (
          <div className="cs-navigasi">
            {/* every step of a running transaction can go back one step; once the customer has signed (Head Store,
                payment) the transaction is no longer here, and Head Store returns or rejects it instead */}
            {idx > 0 && (
              <button
                className="btn ghost"
                onClick={() => {
                  if (tx.step === 'tinjau' && !confirm('Kembali ke Validasi? Tablet pelanggan ikut kembali; pelanggan belum menandatangani apa pun.')) return;
                  goto(keys[idx - 1]);
                }}
              >
                Kembali{beli && tx.step === 'persetujuan' ? ': ubah daftar' : ''}
              </button>
            )}
            {lanjut && (
              <button className="btn" title={`Lanjut ke ${STEPS.find((s) => s.key === lanjut)?.label ?? lanjut}`} onClick={keLanjut}>
                {lanjutLabel}
              </button>
            )}
          </div>
        )
      )}

      {kaki}
    </>
  );
}


type Tahap = TahapCek;
/** The check stages of one item and which are saved. Jewellery, first check: XRF 1 → the customer agrees on the
 *  tablet to take it apart → XRF 2 → water scale. */
/** Jual of a logam mulia: checked by its code (serial, weight, photo) in the first check; nothing in Validasi. */
// checked by its LM code: only bars recorded that way before 29 Dec 2026 (every bar is tested since, see jenisAlur)
const pakaiKodeLm = (tx: Transaction, item: Item, phase: Phase) => (phase === 'awal' ? lmPakaiKode(tx.jenis, item) || kodeLmItem(item) : kodeLmItem(item));
function tahapItem(tx: Transaction, item: Item, phase: Phase, xrfJalan: boolean) {
  const p = item[phase];
  // Jual of a logam mulia: brand and condition first (items checked by code before this rule have none and keep it)
  const merek = phase === 'awal' && lmJual(tx.jenis, item) && !(kodeLmItem(item) && !item.lmMerek);
  const merekOk = !merek || !lmInfoKurang(tx.jenis, item);
  if (!merekOk) {
    const done = { merek: false, foto: false, berat: false, xrf: false, bongkar: false, xrf2: false, air: false, kode: false };
    return { bongkar: false, xrf1: 0, done, urutan: ['merek'] as Tahap[], lengkap: false };
  }
  const awalan: Tahap[] = merek ? ['merek'] : [];
  if (pakaiKodeLm(tx, item, phase)) {
    const done = { merek: true, foto: false, berat: false, xrf: false, bongkar: false, xrf2: false, air: false, kode: kodeLmItem(item) } as Record<Tahap, boolean>;
    return { bongkar: false, xrf1: 0, done, urutan: [...awalan, 'kode'] as Tahap[], lengkap: done.kode };
  }
  const bongkar = perluBongkar(jenisAlur(item), phase);
  const xrf1 = bongkar ? xrfSebelumBongkar(p).length : p.xrf.length;
  const done: Record<Tahap, boolean> = {
    merek: true,
    foto: !!p.foto,
    berat: p.berat != null,
    xrf: xrf1 >= xrfMin(phase, jenisAlur(item)) && !(xrfJalan && !bongkarSetuju(p)),
    // damaged logam mulia: also photographed out of its packaging (unknown brand: split open) before XRF 2
    bongkar: bongkarSetuju(p) && fotoBongkarAda(p, jenisAlur(item)),
    xrf2: xrfSetelahBongkar(p).length >= XRF_SETELAH_BONGKAR && !xrfJalan,
    air: (bongkar ? airSetelahBongkar(p) : p.airs ?? []).length > 0 || airDilewati(p),
    kode: false,
  };
  const urutan: Tahap[] = [...awalan, ...((bongkar ? ['foto', 'berat', 'xrf', 'bongkar', 'xrf2', 'air'] : ['foto', 'berat', 'xrf', 'air']) as Tahap[])];
  // the water scale is optional for some items: the stages are complete once everything required is saved
  const wajibSemua = bongkar || (phase === 'awal' && wajibAir(jenisAlur(item)));
  const lengkap = urutan.every((t) => done[t] || (t === 'air' && !wajibSemua));
  return { bongkar, xrf1, done, urutan, lengkap };
}
/**
 * Figma "Periksa emas pelanggan": the stage of the selected item on the left (camera + its controls), and on the
 * right the item with arrows to the other items and its four stages (Tersimpan / Sekarang / Belum). A saved stage
 * stays open until CS presses "Selanjutnya" (or a stage in the list); the customer tablet shows the same stage.
 */
function TahapPeriksa({
  tx,
  item,
  phase,
  xrfJalan,
  onItem,
  onTahap,
  foto,
  berat,
  beratSub,
  xrf,
  air,
  kodeLm,
  lmInfo,
  fotoBongkar,
  kaki,
  pilihXrf1,
  pilihXrf2,
}: {
  tx: Transaction;
  item: Item;
  phase: Phase;
  /** under the list of stages: what to do once the item is done */
  kaki?: ReactNode;
  /** jewellery: which XRF 1 measurement the customer sees in the provisional offer, until they answer */
  pilihXrf1?: ReactNode;
  /** jewellery: which measurement sets the kadar, offered right after XRF 2 */
  pilihXrf2?: ReactNode;
  /** the XRF test of this item is running: its stage is not done yet, however many points are in */
  xrfJalan: boolean;
  onItem: (id: string) => void;
  /** CS opened this stage: the customer tablet follows */
  onTahap: (t: Tahap) => void;
  foto: ReactNode;
  berat: ReactNode;
  beratSub: string;
  xrf: ReactNode;
  air: ReactNode;
  /** logam mulia in a jual: serial number, weight and photo of the code instead of the measurements */
  kodeLm: ReactNode;
  /** logam mulia in a jual: brand, condition and (LM REI) serial number */
  lmInfo: ReactNode;
  /** damaged logam mulia: photo of the bar out of its packaging (unknown brand: split open), before XRF 2 */
  fotoBongkar?: ReactNode;
}) {
  const p = item[phase];
  const wajib = phase === 'awal' && wajibAir(jenisAlur(item));
  const { bongkar, xrf1, done, urutan } = tahapItem(tx, item, phase, xrfJalan);
  const buka = urutan.find((t) => !done[t]) ?? 'air';
  // the stage recorded for this item (reopened item, other console); one that no longer applies does not count
  const rekam = tx.tahapTablet?.itemId === item.id && tx.tahapTablet.phase === phase && urutan.includes(tx.tahapTablet.tahap) ? tx.tahapTablet.tahap : null;
  const [pilih, setPilih] = useState<{ item: string; tahap: Tahap } | null>(null);
  const tahap: Tahap = pilih?.item === item.id && urutan.includes(pilih.tahap) ? pilih.tahap : (rekam ?? buka);
  const bukaTahap = (t: Tahap) => {
    setPilih({ item: item.id, tahap: t });
    if (t !== rekam) onTahap(t);
  };
  useEffect(() => {
    if (rekam) setPilih({ item: item.id, tahap: rekam });
  }, [rekam]);
  // an item just opened (or its stages changed): its current stage goes to the tablet
  const berlaku = urutan.includes(tahap);
  useEffect(() => {
    if (!rekam) bukaTahap(tahap);
  }, [item.id, phase, berlaku, urutan.join()]);
  // a finished item has its own next action (kaki); its other stages, e.g. an optional water scale, open from the list
  const berikut = done[tahap] && !kaki ? urutan[urutan.indexOf(tahap) + 1] : undefined;
  // damaged logam mulia: "taking it apart" = out of its packaging (unknown brand: split open too), with a photo
  const lmRusak = perluFotoBongkar(jenisAlur(item));
  const tindakan = tindakanLmRusak(item.lmMerek);
  const barang = lmRusak ? 'logam mulia' : 'perhiasan';
  const at = tx.items.findIndex((i) => i.id === item.id);
  const prev = tx.items[at - 1];
  const next = tx.items[at + 1];
  const label: Record<Tahap, string> = {
    foto: 'Foto emas',
    berat: 'Timbangan digital',
    xrf: bongkar ? 'Uji XRF 1' : 'Uji kadar XRF',
    bongkar: lmRusak ? (item.lmMerek === 'tidak_dikenal' ? 'Lepas kemasan & belah' : 'Lepas kemasan') : 'Persetujuan bongkar',
    xrf2: 'Uji XRF 2 (setelah bongkar)',
    air: bongkar ? 'Timbangan air (setelah bongkar)' : 'Timbangan air',
    kode: 'Kode LM',
    merek: 'Merek & kondisi LM',
  };
  const sub: Record<Tahap, string> = {
    foto: `Barang ${item.no}`,
    berat: beratSub,
    xrf: `${xrf1} titik · min. ${xrfMin(phase, jenisAlur(item))}`,
    bongkar: p.bongkar?.status === 'setuju' ? (lmRusak && !p.bongkar.foto ? 'disetujui · foto LM dulu' : 'disetujui pelanggan') : done.xrf ? 'menunggu jawaban pelanggan di tablet' : 'setelah uji XRF 1',
    xrf2: `${xrfSetelahBongkar(p).length} titik · min. ${XRF_SETELAH_BONGKAR}`,
    kode: item.awal.acuan?.sumber === 'lm' ? `No. seri ${item.awal.acuan.serial}` : 'tanpa XRF & timbangan',
    merek: item.lmMerek && item.lmKondisi ? `${LM_MEREK_LABEL[item.lmMerek]} · ${LM_KONDISI_LABEL[item.lmKondisi].toLowerCase()}` : 'belum dipilih',
    air: p.airLewat ? `dilewati · ${p.airLewat.alasan}` : wajib && !done.air ? `wajib · ${item.jenis} barang solid` : `${(bongkar ? airSetelahBongkar(p) : p.airs ?? []).length} pengukuran`,
  };
  const panelBongkar = (
    <div className="cs-bongkar">
      {p.bongkar?.status === 'setuju' ? (
        lmRusak ? (
          <>
            <p>
              <span className="pill ok">✓ Disetujui</span> Pelanggan setuju logam mulia {tindakan} ({fmtTime(p.bongkar.at)}). Logam mulia rusak wajib{' '}
              {tindakan}; foto hasilnya, lalu lanjut uji XRF 2.
            </p>
            {fotoBongkar}
          </>
        ) : (
          <p>
            <span className="pill ok">✓ Disetujui</span> Pelanggan setuju perhiasan dibongkar ({fmtTime(p.bongkar.at)}). Bongkar perhiasan, lalu lanjut uji XRF 2.
          </p>
        )
      ) : done.xrf ? (
        <p>
          <span className="pill live">● Menunggu</span> Tablet pelanggan menanyakan persetujuan {lmRusak ? `${barang} ${tindakan}` : 'bongkar perhiasan ini'}. Bila pelanggan tidak bersedia,
          {tx.items.length > 1 ? ` item ${item.no} keluar dari transaksi dan dikembalikan ke pelanggan; item lain tetap dilanjutkan.` : ' transaksi otomatis tercatat tidak jadi.'}
        </p>
      ) : (
        <p className="muted">
          Persetujuan bongkar ditanyakan di tablet pelanggan setelah uji XRF 1 selesai: minimal {XRF_POINTS[phase]} titik, lalu tekan ■ Selesai.
        </p>
      )}
    </div>
  );
  return (
    <div className="cs-periksa">
      <div className="cs-periksa-kiri">
        <div className="card cs-tahap-isi">
          <header>
            {label[tahap]} <small>{sub[tahap]}</small>
          </header>
          <div className="body">{{ merek: lmInfo, foto, berat, xrf, bongkar: panelBongkar, xrf2: xrf, air, kode: kodeLm }[tahap]}</div>
        </div>
        {/* XRF 1 done, the customer has not answered yet: CS chooses the XRF 1 result shown on the tablet */}
        {bongkar && done.xrf && !p.bongkar && (tahap === 'xrf' || tahap === 'bongkar') && pilihXrf1}
        {/* XRF 2 done, no water scale yet: CS may already choose the kadar (the XRF 2 average counts by default). The
            card stays at the water scale too, until that one is saved or skipped. */}
        {bongkar && done.xrf2 && !done.air && (tahap === 'xrf2' || tahap === 'air') && pilihXrf2}
      </div>
      <div className="card cs-tahap">
        <header>
          <span>
            Barang {item.no} · {item.nama}
          </span>
          <span className="cs-tahap-panah">
            <button type="button" aria-label="Barang sebelumnya" disabled={!prev} onClick={() => prev && onItem(prev.id)}>
              <span className="ms" aria-hidden>
                chevron_left
              </span>
            </button>
            <button type="button" aria-label="Barang berikutnya" disabled={!next} onClick={() => next && onItem(next.id)}>
              <span className="ms" aria-hidden>
                chevron_right
              </span>
            </button>
          </span>
        </header>
        <ol className="cs-tahap-daftar">
          {urutan.map((t, i) => (
            <li key={t}>
              <button type="button" className={`${tahap === t ? 'now' : ''}${done[t] ? ' done' : ''}`} aria-current={tahap === t ? 'step' : undefined} onClick={() => bukaTahap(t)}>
                <span className="cs-tahap-no">{i + 1}</span>
                <span className="cs-tahap-nama">
                  {bongkar && (t === 'xrf2' || t === 'air') ? (t === 'xrf2' ? 'Uji XRF 2' : 'Timbangan air') : label[t]}
                  {t === 'air' && !wajib && !bongkar && <small> (opsional)</small>}
                  {bongkar && (t === 'xrf2' || t === 'air') && <small className="cs-tahap-sub">Setelah bongkar</small>}
                </span>
                <span className="cs-tahap-status">{t === 'air' && p.airLewat ? 'Dilewati' : done[t] ? 'Tersimpan' : tahap === t ? 'Sekarang' : 'Belum'}</span>
              </button>
            </li>
          ))}
        </ol>
        {(berikut || kaki) && (
          <div className="cs-tahap-kaki">
            {berikut && (
              <button type="button" className="btn cs-tahap-lanjut" onClick={() => bukaTahap(berikut)}>
                Selanjutnya
              </button>
            )}
            {kaki}
          </div>
        )}
      </div>
    </div>
  );
}

/** Gold photo from the tray camera, this device's camera, or an uploaded file. */
function GoldPhoto({
  itemId,
  phase,
  saved,
  live,
  run,
}: {
  itemId: string;
  phase: Phase;
  saved: string | null;
  live: ReturnType<typeof useCounterLive>;
  run: (fn: () => Promise<unknown>, ok?: string) => Promise<void> | void;
}) {
  const [source, setSource] = useState<KtpSource>((localStorage.getItem('re_photo_src') as KtpSource) || 'baki');
  const [deviceId, setDeviceId] = useState(localStorage.getItem('re_photo_cam') ?? '');
  const { devices, error: camError } = useVideoDevices(source === 'device');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (source === 'device' && devices[0] && !devices.some((d) => d.deviceId === deviceId)) setDeviceId(devices[0].deviceId);
  }, [devices, source]);
  const choose = (k: KtpSource) => {
    setSource(k);
    localStorage.setItem('re_photo_src', k);
  };
  // the picture just taken, on screen at once while it is saved; the saved photo takes over after that
  const [pratinjau, setPratinjau] = useState<string | null>(null);
  const [menyimpan, setMenyimpan] = useState(false);
  useEffect(() => setPratinjau(null), [itemId, phase, saved]);
  const save = async (image?: string, mentah = false, tampil?: string | null) => {
    setPratinjau(tampil ?? image ?? null);
    setMenyimpan(true);
    let gagal = false;
    await run(async () => {
      try {
        await api(`/api/items/${itemId}/photo`, { body: { phase, image, mentah } });
      } catch (e) {
        gagal = true;
        throw e;
      }
    }, 'Foto emas disimpan — tampil di tablet pelanggan');
    setMenyimpan(false);
    if (gagal) setPratinjau(null);
  };
  const hasil = pratinjau ?? saved;
  const [besar, setBesar] = useState(false);
  const tutupBesar = useCallback(() => setBesar(false), []);

  return (
    <>
      {hasil && (
        <div className="foto-hasil">
          {/* tap: the photo large over the page, closed with ✕ (was a new browser tab with no way back on the tablet app) */}
          <button type="button" className="ktp-pratinjau" disabled={!saved} onClick={() => setBesar(true)} title={saved ? 'Lihat foto besar' : undefined}>
            <img src={hasil} alt="Foto emas" />
            <span className={menyimpan ? 'ktp-membaca' : 'foto-hasil-tanda'}>{menyimpan ? 'Menyimpan foto…' : '✓ Foto tersimpan · tampil di tablet pelanggan'}</span>
          </button>
        </div>
      )}
      {besar && saved && <FotoBesar src={saved} alt="Foto emas" onClose={tutupBesar} />}
      {source === 'baki' && <CamPanel src={live.frames.baki} live={{ feed: live.feed, cam: 'baki' }} empty="Kamera baki belum mengirim gambar" />}
      {source === 'device' &&
        (camError ? (
          <div className="error">{camError}</div>
        ) : (
          <>
            {devices.length > 0 && <DeviceVideo deviceId={deviceId} videoRef={videoRef} />}
            {devices.length > 1 && (
              <select
                className="in"
                aria-label="Kamera perangkat"
                style={{ marginTop: 10 }}
                value={deviceId}
                onChange={(e) => {
                  setDeviceId(e.target.value);
                  localStorage.setItem('re_photo_cam', e.target.value);
                }}
              >
                {devices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label}
                  </option>
                ))}
              </select>
            )}
          </>
        ))}
      <div className="chips photo-src" style={{ marginTop: 12 }}>
        {(
          [
            ['baki', 'Baki'],
            ['device', 'Perangkat'],
            ['file', 'Unggah'],
          ] as const
        ).map(([k, label]) => (
          <button key={k} className={`chip ${source === k ? 'on' : ''}`} style={{ minWidth: 0, padding: '6px 10px', fontSize: 13 }} onClick={() => choose(k)}>
            {label}
          </button>
        ))}
      </div>
      <div className="row" style={{ marginTop: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        {source === 'baki' && (
          <button className="btn sm" disabled={!live.frames.baki || menyimpan} onClick={() => save(undefined, false, live.feed.foto.baki ?? live.frames.baki)}>
            📷 {hasil ? 'Foto ulang' : 'Ambil foto'}
          </button>
        )}
        {source === 'device' && (
          <button
            className="btn sm"
            disabled={devices.length === 0 || menyimpan}
            onClick={async () => {
              const img = await captureJpegTunggu(() => videoRef.current, Infinity, 0.85);
              if (img) void save(img, true);
              else alert('Kamera belum menampilkan gambar. Tunggu sampai gambar kamera muncul, pilih kamera lain, atau unggah file.');
            }}
          >
            📷 {hasil ? 'Foto ulang' : 'Ambil foto'}
          </button>
        )}
        {source === 'file' && (
          <button className="btn sm" onClick={() => fileRef.current?.click()}>
            Pilih foto emas
          </button>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f) void save(await fileToDataUrl(f));
            e.target.value = '';
          }}
        />
      </div>
    </>
  );
}

/** Status banner under the title (Figma: "Pelanggan sudah selesai mengisi data"); green once the customer has done their part. */
function StepHint({ tx }: { tx: Transaction }) {
  let teks: string | undefined;
  let ok = false;
  if (tx.jenis === 'beli') {
    const h: Record<string, string> = {
      welcome: 'Pembeli mengisi survei di tablet. Pilih jenis emas dan gramasinya.',
      produk: tx.po
        ? 'PO: tambah jenis emas & gramasi dan isi perkiraan tiba. Nomor seri diisi saat barang diambil.'
        : 'Tambah jenis emas & gramasi, lalu isi nomor seri tiap keping (bisa di-scan).',
      persetujuan: tx.pembayaran?.metode
        ? 'Menunggu pembeli menyetujui pesanan & menandatangani surat pembelian di tablet…'
        : 'Pilih metode pembayaran: Transfer, Tunai, atau Split. Tablet pembeli menampilkannya untuk ditandatangani.',
    };
    teks = h[tx.step];
  } else if (tx.jenis === 'cek') {
    teks = tx.step === 'welcome' ? 'Pelanggan mengisi survei di tablet. Tambahkan item emas.' : 'Timbang, foto, dan uji kadar tiap item. Pelanggan jadi menjual? Ganti jenis ke Jual.';
  } else {
    const hint: Partial<Record<StepKey, string>> = {
      welcome: 'Pelanggan mengisi survei di tablet. Tambahkan item emas.',
      cek: 'Pelanggan sudah selesai mengisi data',
      persetujuan: tx.approvedAt ? 'Surat kepemilikan sudah ditandatangani pelanggan' : 'Menunggu persetujuan dan tanda tangan pelanggan',
      validasi: 'Pastikan data semua barang sudah benar. Lakukan pemeriksaan ulang barang jika diperlukan.',
      tinjau: 'Menunggu pelanggan mengisi rekening dan tanda tangan',
    };
    teks = hint[tx.step];
    ok = tx.step === 'cek' || (tx.step === 'persetujuan' && !!tx.approvedAt);
  }
  if (!teks) return null;
  const tunggu = !ok && teks.startsWith('Menunggu');
  return (
    <div className={`cs-status${ok ? ' ok' : ''}`} role="status">
      {tunggu ? (
        <span className="cs-status-putar" aria-hidden />
      ) : (
        <span className="ms" aria-hidden>
          {ok ? 'check_circle' : 'info'}
        </span>
      )}
      {teks}
    </div>
  );
}

function NonEmas({ it, phase, run }: { it: Item; phase: Phase; run: (fn: () => Promise<unknown>) => void }) {
  const [v, setV] = useState(String(it[phase].nonEmas));
  useEffect(() => setV(String(it[phase].nonEmas)), [it, phase]);
  return (
    <span className="in-satuan">
      <input
        className="in sm"
        inputMode="decimal"
        value={v}
        aria-label={`Berat non-emas barang ${it.no}`}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => setV(e.target.value.replace(',', '.'))}
        onBlur={() => {
          if (Number(v) !== it[phase].nonEmas)
            run(() => api(`/api/items/${it.id}`, { method: 'PATCH', body: { [phase === 'awal' ? 'awalNonEmas' : 'validasiNonEmas']: Number(v) || 0 } }));
        }}
      />
      <i>gr</i>
    </span>
  );
}

/** Weight of a sub item (1.a …) in the table: included in the item's weight, saved when the field is left. */
function BeratSub({ it, pt, run }: { it: Item; pt: NonNullable<Item['parts']>[number]; run: (fn: () => Promise<unknown>, ok?: string) => void }) {
  const tampil = (b: number | null) => (b == null ? '' : String(b).replace('.', ','));
  const [v, setV] = useState(tampil(pt.berat));
  useEffect(() => setV(tampil(pt.berat)), [pt.berat]);
  const angka = (t: string) => (t.trim() === '' ? null : Number(t.replace(',', '.')));
  return (
    <span className="in-satuan">
      <input
        className="in sm"
        inputMode="decimal"
        value={v}
        aria-label={`Berat sub item ${pt.nama}`}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => angka(v) !== pt.berat && run(() => api(`/api/items/${it.id}/parts/${pt.id}`, { method: 'PATCH', body: { berat: angka(v) } }))}
      />
      <i>gr</i>
    </span>
  );
}

/** "+ Sub item" on an item row: the new sub item (name + weight) as a row under it. */
function SubBaru({ item, run, onClose, cek }: { item: Item; run: (fn: () => Promise<unknown>, ok?: string) => void; onClose: () => void; cek: boolean }) {
  const [nama, setNama] = useState('');
  const [berat, setBerat] = useState('');
  const no = subNo(item.no, (item.parts ?? []).length);
  return (
    <tr className="sub-item sub-baru">
      <td>{no}</td>
      <td colSpan={cek ? 10 : 12}>
        <form
          className="sub-baru-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!nama.trim()) return;
            run(async () => {
              await api(`/api/items/${item.id}/parts`, { body: { nama, berat: berat.trim() === '' ? null : Number(berat.replace(',', '.')) } });
              onClose();
            }, `Sub item ${no} ditambahkan`);
          }}
        >
          <input className="in" autoFocus placeholder="Nama sub item, mis. Pengait" value={nama} onChange={(e) => setNama(e.target.value)} aria-label="Nama sub item" />
          <span className="in-satuan">
            <input className="in" inputMode="decimal" placeholder="Berat" value={berat} onChange={(e) => setBerat(e.target.value)} aria-label="Berat sub item" />
            <i>gr</i>
          </span>
          <button className="btn sm" disabled={!nama.trim()}>
            Simpan sub item
          </button>
          <button type="button" className="btn ghost sm" onClick={onClose}>
            Batal
          </button>
          <span className="muted">beratnya termasuk dalam berat barang {item.no}</span>
        </form>
      </td>
    </tr>
  );
}

function AddItem({ txId, buybackLm, run }: { txId: string; buybackLm: boolean | null; run: (fn: () => Promise<unknown>, ok?: string) => void }) {
  const [jenis, setJenis] = useState(buybackLm ? LM_JENIS : JENIS_OPTIONS[0]);
  const [nama, setNama] = useState('');
  return (
    <form
      className="body cs-tambah"
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          await api(`/api/tx/${txId}/items`, { body: { jenis, nama: nama || jenis } });
          setNama('');
        });
      }}
    >
      <label className="cs-tambah-jenis">
        <span>
          Jenis barang<b className="wajib">*</b>
        </span>
        <select className="in" value={jenis} onChange={(e) => setJenis(e.target.value)}>
          {JENIS_OPTIONS.filter((j) => !barangDitolak(buybackLm, j)).map((j) => (
            <option key={j}>{j}</option>
          ))}
        </select>
      </label>
      <label className="cs-tambah-nama">
        <span>Nama barang</span>
        <input className="in" placeholder={buybackLm ? 'Contoh: LM Raja Emas 5 g, ANTAM 10 g' : buybackLm === false ? 'Contoh: cincin, kalung, gelang' : 'Contoh: cincin, kalung, batangan'} value={nama} onChange={(e) => setNama(e.target.value)} />
      </label>
      <button className="btn cs-tambah-btn">
        <span className="ms" aria-hidden>
          add
        </span>
        Tambah barang
      </button>
    </form>
  );
}

function WeighControls({
  item,
  phase,
  counterId,
  live,
  run,
}: {
  item: Item;
  phase: Phase;
  counterId: string;
  live: ReturnType<typeof useCounterLive>;
  run: (fn: () => Promise<unknown>, ok?: string) => void;
}) {
  const [v, setV] = useState('');
  // Weighing: the server's reading (RS232 or camera). Otherwise the live RS232 weight, if the cable sends one.
  const reading = live.weighing ? live.scale : live.scaleLive;
  const ocr = reading?.value;
  useEffect(() => {
    if (ocr != null && (live.weighing || reading?.stable)) setV(String(ocr));
  }, [ocr, live.weighing, reading?.stable]);
  const source = ocr != null && Number(v) === ocr ? (reading?.source === 'rs232' ? 'rs232' : 'kamera') : 'manual';
  // No stable weight after a while: say so, so CS cancels and retries or types it (nothing moves on by itself).
  const [macet, setMacet] = useState(false);
  const stabil = !!live.scale?.stable;
  useEffect(() => {
    setMacet(false);
    if (!live.weighing || stabil) return;
    const t = setTimeout(() => setMacet(true), 20_000);
    return () => clearTimeout(t);
  }, [live.weighing, stabil]);
  const batal = () =>
    run(async () => {
      await api(`/api/counters/${counterId}/weighing`, { body: { on: false } });
      setV('');
    }, 'Penimbangan dibatalkan — belum ada berat yang dicatat');
  // when this weighing started (for the running clock, like the XRF test)
  const [sejak, setSejak] = useState<string | undefined>(undefined);
  useEffect(() => setSejak(live.weighing ? new Date().toISOString() : undefined), [live.weighing]);
  return (
    <div style={{ marginTop: 10 }}>
      <div className={`xrf-run ${live.weighing ? 'on' : ''}`} style={{ marginTop: 0, marginBottom: 10 }}>
        {live.weighing ? (
          <>
            <span className="xrf-run-state">
              <span className="dot" /> Uji timbangan berjalan <RunClock since={sejak} />
            </span>
            <button type="button" className="btn ghost sm" onClick={batal}>
              ■ Batal
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn gold"
            onClick={() => run(() => api(`/api/counters/${counterId}/weighing`, { body: { on: true } }), 'Uji timbangan dimulai — tablet pelanggan menampilkan prosesnya')}
          >
            ▶ {item[phase].berat != null ? 'Uji timbangan ulang' : 'Mulai uji timbangan'}
          </button>
        )}
      </div>
      <div className="row" style={{ alignItems: 'center' }}>
        <input className="in sm" style={{ width: 90 }} placeholder="0,000" value={v} onChange={(e) => setV(e.target.value.replace(',', '.'))} />
        <span>g</span>
        <button
          className="btn sm"
          disabled={!(Number(v) > 0)}
          onClick={() =>
            run(async () => {
              await api(`/api/items/${item.id}/weight`, { body: { phase, value: Number(v), source } });
              setV('');
            }, 'Berat ditetapkan — foto timbangan disimpan')
          }
        >
          Tetapkan
        </button>
      </div>
      {macet && (
        <div className="weigh-macet" role="alert">
          Timbangan belum memberi angka stabil. Tekan <b>Batal</b> lalu timbang ulang, atau ketik beratnya dan tekan <b>Tetapkan</b>. Transaksi tidak lanjut sebelum berat ditetapkan.
        </div>
      )}
      <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
        {live.weighing && live.scale?.stable && '✓ Angka stabil dari kamera. '}
        Foto layar timbangan disimpan saat berat ditetapkan.
        {item[phase].beratFoto && (
          <>
            {' '}
            <a href={item[phase].beratFoto!} target="_blank">
              Lihat foto
            </a>
          </>
        )}
      </div>
    </div>
  );
}

const EL_COLORS: Record<string, string> = { Au: '#D4AF37', Ag: '#a9b1bb', Cu: '#c46a3a', Zn: '#7f8fa6', Ni: '#8a9a5b', Fe: '#9a6b4a', Pd: '#b0a8c0' };
const elColor = (el: string) => EL_COLORS[el] ?? '#737373';

/** A number that animates up to `value` on mount — mimics the handheld counting up. */
function CountUp({ value, decimals = 2, duration = 850 }: { value: number; decimals?: number; duration?: number }) {
  const [disp, setDisp] = useState(0);
  useEffect(() => {
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setDisp(value * eased);
      if (t < 1) raf = requestAnimationFrame(tick);
      else setDisp(value);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  return <>{disp.toLocaleString('id-ID', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}</>;
}

/** Device-style readout of one XRF reading, with growing element bars + counting numbers. */
function DeviceReadingCard({ r, onAttach }: { r: UnassignedXrf; onAttach: () => void }) {
  const [grown, setGrown] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setGrown(true), 60);
    return () => clearTimeout(t);
  }, []);
  const els = Object.entries(r.elements).sort((a, b) => b[1] - a[1]);
  return (
    <div className="devxrf-card">
      <div className="top">
        <span>
          {r.sampleName ?? 'Hasil XRF'} <small>{fmtTime(r.measuredAt)}</small>
        </span>
        {r.bestMatch && <span className="devxrf-grade">{r.bestMatch}</span>}
      </div>
      {r.screenshotUrl && (
        <a href={r.screenshotUrl} target="_blank" rel="noreferrer" title="Foto kamera alat saat pengukuran">
          <img className="devxrf-photo" src={r.screenshotUrl} alt="Foto kamera alat XRF" />
        </a>
      )}
      <div className="devxrf-au">
        <b>
          <CountUp value={r.au ?? 0} />
          <i>%</i>
        </b>
        <div className="cap">Emas (Au)</div>
      </div>
      <div className="stack">
        {els.map(([el, v]) => (
          <span key={el} title={`${ELEMENT_NAMES[el] ?? el} ${v}%`} style={{ width: grown ? `${v}%` : 0, background: elColor(el) }} />
        ))}
      </div>
      <div className="legend">
        {els.slice(0, 5).map(([el, v]) => (
          <span key={el}>
            <i style={{ background: elColor(el) }} />
            {ELEMENT_NAMES[el] ?? el} <CountUp value={v} />%
          </span>
        ))}
      </div>
      <button className="btn" onClick={onAttach}>
        Tautkan ke item ini
      </button>
    </div>
  );
}

/** Latest device reading shown big (animated); older ones hidden behind a toggle. */
function DeviceXrfPanel({ readings, itemNo, onAttach }: { readings: UnassignedXrf[]; itemNo: number; onAttach: (rid: string) => void }) {
  const [showOthers, setShowOthers] = useState(false);
  const latestAny = readings[0]; // paling baru, apa pun hasilnya
  // Semua hasil bisa ditautkan, juga yang tanpa emas (Au 0 %): CS yang memilih titik mana yang dipakai untuk harga.
  const latestGold = latestAny;
  const others = readings.filter((r) => r.id !== latestAny?.id);
  if (!latestAny)
    return (
      <div className="devxrf">
        <div className="lbl">Hasil uji dari alat XRF</div>
        <div className="devxrf-card devxrf-waiting">
          <div className="top">
            <span>Alat XRF</span>
            <span className="devxrf-grade muted-grade">—</span>
          </div>
          <div className="devxrf-au">
            <b>
              –<i>%</i>
            </b>
            <div className="cap">Emas (Au)</div>
          </div>
          <div className="stack" />
          <div className="devxrf-wait-note">
            <span className="dot" /> Menunggu hasil… Tembakkan alat XRF ke emas item {itemNo}; hasilnya muncul di sini otomatis dari tablet edge.
          </div>
        </div>
      </div>
    );
  return (
    <div className="devxrf">
      <div className="lbl">Hasil terbaru dari alat XRF — tautkan ke item {itemNo}:</div>
      {!latestGold ? (
        <div className="devxrf-empty">Belum ada hasil beremas untuk ditautkan.</div>
      ) : (
        <DeviceReadingCard key={latestGold.id} r={latestGold} onAttach={() => onAttach(latestGold.id)} />
      )}
      {others.length > 0 && (
        <div className="devxrf-more">
          <button className="btn ghost sm" onClick={() => setShowOthers((v) => !v)}>
            {showOthers ? 'Sembunyikan hasil lain' : `Hasil alat lainnya (${others.length})`}
          </button>
          {showOthers && (
            <table className="devxrf-list">
              <tbody>
                {others.slice(0, 8).map((d) => (
                  <tr key={d.id}>
                    <td>
                      <span className="au">Au {persen(d.au)}</span>
                      {d.bestMatch && <span className="grade">{d.bestMatch}</span>}
                    </td>
                    <td className="t">{fmtTime(d.measuredAt)}</td>
                    <td className="act">
                      <button className="btn sm" onClick={() => onAttach(d.id)}>
                        Tautkan
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

/** mm:ss since `since` (ISO), ticking every second. */

function XrfUpload({
  tx,
  item,
  phase,
  run,
  live,
}: {
  tx: Transaction;
  item: Item;
  phase: Phase;
  run: (fn: () => Promise<unknown>, ok?: string) => void;
  live: ReturnType<typeof useCounterLive>;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [warn, setWarn] = useState<string[]>([]);
  const p = item[phase];
  const devReadings = live.unassigned;

  async function onFile(f: File) {
    setBusy(true);
    setWarn([]);
    try {
      const b64 = await new Promise<string>((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).split(',')[1]);
        r.onerror = rej;
        r.readAsDataURL(f);
      });
      await run(async () => {
        const out = await api<{ points: { au: number }[]; warnings: string[]; source: string }>(`/api/items/${item.id}/xrf-pdf`, {
          body: { phase, fileName: f.name, pdf: b64 },
        });
        setWarn(out.warnings);
      }, 'PDF XRF terbaca');
    } finally {
      setBusy(false);
      if (ref.current) ref.current.value = '';
    }
  }

  const proc = live.xrfProcessing;
  const running = proc?.mode === 'device' && proc.itemId === item.id && proc.phase === phase;
  const otherItem = proc?.mode === 'device' && !running;
  const lock = live.xrfLock; // another counter of the branch is using the analyzer
  const setRun = (on: boolean) =>
    run(() => api(`/api/items/${item.id}/xrf-run`, { body: { phase, on } }), on ? `Uji XRF item ${item.no} dimulai — tablet pelanggan menampilkan analisis` : 'Uji XRF selesai');

  return (
    <div>
      <DeviceXrfPanel
        readings={devReadings}
        itemNo={item.no}
        onAttach={(rid) =>
          run(
            () => api(`/api/items/${item.id}/xrf-device/attach`, { body: { phase, readingIds: [rid] } }),
            'Hasil XRF alat ditautkan',
          )
        }
      />
      <div className={`xrf-run ${running ? 'on' : ''}`}>
        {running ? (
          <>
            <span className="xrf-run-state">
              <span className="dot" /> Uji XRF berjalan <RunClock since={proc!.startedAt} />
            </span>
            <button type="button" className="btn ghost sm" onClick={() => setRun(false)}>
              ■ Selesai
            </button>
          </>
        ) : lock ? (
          <span className="xrf-run-busy">
            Alat XRF sedang dipakai <b>{lock.counterNama}</b>
            {lock.oleh ? ` (${lock.oleh})` : ''} <RunClock since={lock.startedAt} /> · tunggu sampai ujinya selesai
          </span>
        ) : (
          <button type="button" className="btn gold" onClick={() => setRun(true)}>
            ▶ Mulai uji XRF{otherItem ? ` item ${item.no}` : ''}
          </button>
        )}
      </div>
      {running && (
        <p className="muted xrf-run-catatan">
          {(() => {
            const bk = perluBongkar(jenisAlur(item), phase);
            const tahap2 = bk && bongkarSetuju(p);
            const n = bk ? (tahap2 ? xrfSetelahBongkar(p).length : xrfSebelumBongkar(p).length) : p.xrf.length;
            const min = tahap2 ? XRF_SETELAH_BONGKAR : xrfMin(phase, jenisAlur(item));
            const nama = bk ? (tahap2 ? 'XRF 2' : 'XRF 1') : 'XRF';
            return n >= min
              ? `${nama}: ${n} titik, minimal sudah terpenuhi. Tembak titik tambahan bila perlu, lalu tekan ■ Selesai${bk && !tahap2 ? ' — tablet pelanggan baru menanyakan persetujuan bongkar setelah itu' : ''}.`
              : `${nama}: ${n} dari minimal ${min} titik. Boleh lebih dari ${min} titik.`;
          })()}
        </p>
      )}
      <EstimasiXrf1 tx={tx} item={item} phase={phase} />
      {/* PDF PEDX: optional fallback when the analyzer is not connected */}
      <div className="xrf-pdf-opt">
        <button type="button" className="btn ghost sm" disabled={busy} onClick={() => ref.current?.click()}>
          {busy ? 'Membaca PDF…' : 'Upload PDF (opsional)'}
        </button>
        <span className="muted">bila alat XRF tidak tersambung · {phase === 'awal' ? 'cek awal' : 'validasi'}</span>
      </div>
      <input ref={ref} type="file" accept="application/pdf,.pdf" hidden onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
      {warn.map((w) => (
        <div key={w} className="error">
          {w}
        </div>
      ))}
      <table className="items" style={{ marginTop: 8 }}>
        {/* Jewellery: XRF 1 and XRF 2 each numbered from 1, with their own average (XRF 2 is the one that counts). */}
        {tahapXrf(p).map((th, _, semua) => (
        <tbody key={th.judul}>
          {semua.length > 1 && (
            <tr>
              <td colSpan={4} className="muted" style={{ fontSize: 12, fontWeight: 700 }}>
                {th.judul} · rata-rata {persen(th.rata)}
                {th.dipakai ? ' (dipakai)' : ''}
              </td>
            </tr>
          )}
          {th.titik.map((x) => (
            <tr key={x.id}>
              <td>Titik {x.pointNo}</td>
              <td className="num">
                <b>Au {persen(x.au)}</b>
                <div className="arrow">
                  {Object.entries(x.elements)
                    .filter(([k]) => k !== 'Au')
                    .map(([k, v]) => `${k} ${v}`)
                    .join(' · ')}
                </div>
              </td>
              <td className="muted" style={{ fontSize: 12 }}>
                {fmtTime(x.measuredAt)}
                {x.pdfUrl && (
                  <>
                    {' '}
                    · <a href={x.pdfUrl} target="_blank">PDF</a>
                  </>
                )}
              </td>
              <td>
                <button
                  className="btn danger sm"
                  onClick={() => {
                    const alasan = prompt(`Hapus ${x.setelahBongkar ? 'XRF 2 ' : ''}titik ${x.pointNo} (Au ${x.au}%)? Tulis alasannya:`);
                    if (alasan) run(() => api(`/api/xrf/${x.id}/exclude`, { body: { alasan } }), 'Titik dihapus');
                  }}
                >
                  ✕
                </button>
              </td>
            </tr>
          ))}
        </tbody>
        ))}
      </table>
    </div>
  );
}

/**
 * Jewellery, XRF 1 stage (before taking the piece apart): the price estimate from the XRF 1 kadar, so CS can tell the
 * customer before asking to take it apart. Gone once XRF 2 is in (the item's own price then counts). No price in Cek Emas.
 */
function EstimasiXrf1({ tx, item, phase }: { tx: Transaction; item: Item; phase: Phase }) {
  const p = item[phase];
  const tahap1 = xrfSebelumBongkar(p);
  if (tx.jenis === 'cek' || !perluBongkar(jenisAlur(item), phase) || !tahap1.length || xrfSetelahBongkar(p).length) return null;
  const k = kadarXrf1(p);
  if (k == null) return null;
  const p1 = { ...p, xrf: tahap1, airs: [], acuan: { sumber: 'ketik' as const, kadar: k, alasan: null } };
  const h = hargaItem(tx, item, p1);
  const kt = karat(k);
  // 5K is bought only after taking it apart (XRF 2): show its price as provisional
  const k5 = h.perGram == null && kt === KARAT_MIN_SETELAH_BONGKAR ? (tx.hargaTabel?.karat[`K${kt}`] ?? null) : null;
  const perGram = h.perGram ?? k5;
  const bersih = beratBersih(p);
  const nilai = perGram != null && bersih != null ? Math.round(bersih * perGram) : null;
  return (
    <div className="estimasi-xrf1">
      <div className="estimasi-xrf1-judul">Estimasi harga dari XRF 1</div>
      <div className="estimasi-xrf1-grid">
        <div>
          <span className="muted">Kadar</span>
          <b>
            {persen(k)}
            {kt != null ? ` · ${kt}K` : ''}
          </b>
        </div>
        <div>
          <span className="muted">Harga per gram{h.perGram != null && h.kelas ? ` (${h.kelas})` : k5 != null ? ` (K${kt})` : ''}</span>
          <b>{perGram != null ? rupiah(perGram) : '–'}</b>
        </div>
        <div>
          <span className="muted">Estimasi{bersih != null ? ` · ${gram(bersih)}` : ''}</span>
          <b className="estimasi-xrf1-nilai">{nilai != null ? rupiah(nilai) : '–'}</b>
        </div>
      </div>
      <div className="muted estimasi-xrf1-catatan">
        {k5 != null
          ? `${KARAT_MIN_SETELAH_BONGKAR}K diterima hanya setelah dibongkar dan diuji XRF 2 (batas normal 6K).`
          : perGram == null
            ? h.kelas
              ? `Belum ada harga untuk ${h.kelas}.`
              : 'Kadar di bawah 5K: tidak diterima.'
            : bersih == null
              ? 'Timbang dulu untuk menghitung estimasi.'
              : 'Sementara: harga akhir mengikuti XRF 2 setelah dibongkar.'}
      </div>
    </div>
  );
}

function DoneTx({
  tx,
  counterId,
  run,
  waGateway,
  role,
}: {
  tx: Transaction;
  counterId: string;
  run: (fn: () => Promise<unknown>, ok?: string) => void;
  waGateway: boolean;
  role: string;
}) {
  // Bank transfers are paid by Finance pusat; cash is handed over by CS. Admins keep the upload as a fallback.
  const fileRef = useRef<HTMLInputElement>(null);
  const [bukti, setBukti] = useState<string | null>(null);
  const close = () => run(() => api(`/api/counters/${counterId}/close`, { body: {} }), 'Berhasil, pelayanan selesai.');
  const total = totalTx(tx, 'final');

  if (tx.status === 'dicek') return <CekDone tx={tx} run={run} close={close} waGateway={waGateway} />;
  if (tx.status !== 'batal' && tx.jenis === 'beli') return <BeliDone tx={tx} run={run} close={close} />;
  if (tx.status === 'batal')
    return (
      <div className="card" style={{ maxWidth: 560 }}>
        <div className="body">
          <span className="pill bad">DIBATALKAN</span>
          <h2 style={{ marginTop: 10 }}>
            {tx.no} · {tx.customer.nama}
          </h2>
          <p>
            {tx.batal?.oleh === 'pelanggan' ? 'Pelanggan memilih tidak jadi di tablet' : tx.batal?.oleh === 'head_store' ? 'Tidak disetujui Head Store' : 'Dibatalkan petugas'}
            {teksPembatalan(tx.batal) && (
              <>
                . Alasan: <b>{teksPembatalan(tx.batal)}</b>
              </>
            )}
          </p>
          <button className="btn" onClick={close}>
            Tutup & layani pelanggan berikutnya
          </button>
        </div>
      </div>
    );

  const wa = waNumber(tx.customer.hp);
  const waLink = wa ? `https://wa.me/${wa}?text=${encodeURIComponent(waMessage(tx, location.origin))}` : null;

  const jam = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '');
  const lunas = tx.status === 'lunas';
  const disetujui = tx.status === 'menunggu_pembayaran' || lunas;
  // Payment progress as in Konsol CS V2: done (✓ + time), the current one (spinner), the rest still to come.
  const alur: { teks: string; selesai: boolean; at?: string | null }[] = [
    { teks: 'Pembayaran diajukan ke head store', selesai: true },
    { teks: 'Pembayaran disetujui oleh head store', selesai: disetujui, at: tx.headStore?.validatedAt },
    { teks: tx.bank ? 'Pembayaran sedang diproses oleh tim finance' : 'Uang tunai disiapkan di loket', selesai: lunas },
    { teks: tx.bank ? (tx.bank2 ? 'Dana berhasil dikirim ke 2 rekening pelanggan' : 'Dana berhasil dikirim ke pelanggan') : 'Uang tunai diserahkan ke pelanggan', selesai: lunas, at: tx.paidAt },
    { teks: 'Pelanggan mengonfirmasi penerimaan dana', selesai: !!tx.receivedAt, at: tx.receivedAt },
  ];
  const sekarang = alur.findIndex((a) => !a.selesai);

  return (
    <div className="cs-bayar">
      <div className="card cs-bayar-detail">
        <h2>{tx.bank ? 'Detail transfer' : 'Detail pembayaran'}</h2>
        <dl>
          <div>
            <dt>{tx.bank ? 'Jumlah yang dikirim' : 'Jumlah yang dibayar tunai'}</dt>
            <dd className="cs-bayar-jumlah">{rupiah(total)}</dd>
          </div>
          {tx.bank && tx.bank2 && jumlahSplit(total, tx.split) ? (
            ([tx.bank, tx.bank2] as const).map((b, i) => (
              <div key={i}>
                <dt>
                  Rekening {i + 1} · {rupiah(jumlahSplit(total, tx.split)![i])}
                </dt>
                <dd className="cs-bayar-norek">
                  {b.bank} · {b.norek}
                  <button type="button" className="cs-salin" title={`Salin nomor rekening ${i + 1}`} aria-label={`Salin nomor rekening ${i + 1}`} onClick={() => navigator.clipboard.writeText(b.norek)}>
                    <span className="ms" aria-hidden>
                      content_copy
                    </span>
                  </button>
                </dd>
                <dd>
                  a.n. {b.atasNama} {b.hubungan && <span className="rek-hubungan">{b.hubungan} penjual</span>} <RekeningBadge v={b.validasi} />
                </dd>
              </div>
            ))
          ) : tx.bank ? (
            <>
              <div>
                <dt>Bank tujuan</dt>
                <dd>{tx.bank.bank}</dd>
              </div>
              <div>
                <dt>Nomor rekening</dt>
                <dd className="cs-bayar-norek">
                  {tx.bank.norek}
                  <button type="button" className="cs-salin" title="Salin nomor rekening" aria-label="Salin nomor rekening" onClick={() => navigator.clipboard.writeText(tx.bank!.norek)}>
                    <span className="ms" aria-hidden>
                      content_copy
                    </span>
                  </button>
                </dd>
              </div>
              <div>
                <dt>Nama pemilik rekening</dt>
                <dd>
                  {tx.bank.atasNama} <RekeningBadge v={tx.bank.validasi} />
                </dd>
              </div>
            </>
          ) : (
            <div>
              <dt>Cara pembayaran</dt>
              <dd>Tunai di loket</dd>
            </div>
          )}
          <div>
            <dt>Transaksi</dt>
            <dd>
              {tx.no} · {tx.items.length} barang
              {tx.rating != null && (
                <>
                  {' '}
                  · penilaian {'★'.repeat(tx.rating)}
                  {tx.ratingComment ? ` — “${tx.ratingComment}”` : ''}
                </>
              )}
              {tx.survei && (
                <span className="muted" style={{ display: 'block', fontSize: 13 }}>
                  Survei: disambut {tx.survei.disambut} · pelayanan {labelSkalaSurvei('pelayanan', tx.survei.pelayanan).toLowerCase()} · fasilitas{' '}
                  {labelSkalaSurvei('fasilitas', tx.survei.fasilitas).toLowerCase()} · hasil di tablet {tx.survei.hasilDiTablet} · ditawari minum{' '}
                  {tx.survei.ditawariMinum}
                </span>
              )}
            </dd>
          </div>
        </dl>
      </div>

      <div className="card cs-bayar-status">
        <header>
          <h2>Status pembayaran</h2>
          <button type="button" className="cs-chat-fin" onClick={() => bukaChat(`tx:${tx.id}`)}>
            <span className="ms" aria-hidden>
              chat
            </span>
            Chat finance
          </button>
        </header>
        <div className="body">
          {!lunas && <p className="cs-bayar-cat">Pembayaran sedang diproses. Status akan diperbarui secara otomatis.</p>}
          <ol className="cs-bayar-alur">
            {alur.map((a, i) => (
              <li key={a.teks} className={a.selesai ? 'ok' : i === sekarang ? 'kini' : ''}>
                {a.selesai ? (
                  <span className="ms" aria-hidden>
                    check_circle
                  </span>
                ) : i === sekarang ? (
                  <span className="cs-status-putar" aria-hidden />
                ) : (
                  <span className="cs-bayar-bulat" aria-hidden />
                )}
                <span>{a.teks}</span>
                {a.selesai && a.at && <time>{jam(a.at)}</time>}
              </li>
            ))}
          </ol>
          {tx.status === 'menunggu_validasi' && (
            <p style={{ marginTop: 0 }}>
              <span className="analysing" style={{ color: 'var(--maroon)', justifyContent: 'flex-start' }}>
                <span className="dot" style={{ background: 'var(--gold)' }} />
                <span>
                  Menunggu validasi <b>Head Store</b>.
                </span>
              </span>{' '}
              Pelanggan sudah menandatangani surat persetujuan. Setelah Head Store memvalidasi, transaksi {tx.bank ? <>naik ke <b>Finance</b> untuk ditransfer</> : <>kembali ke sini untuk penyerahan uang tunai</>}.
            </p>
          )}
          {tx.status === 'menunggu_validasi' && <TtdCs tx={tx} run={run} />}
          {tx.status === 'menunggu_pembayaran' && !(tx.bank && role === 'cs') && (
            <>
              <p style={{ marginTop: 0 }}>
                {tx.bank
                  ? <>Transfer <b>{rupiah(total)}</b> ke rekening di samping, lalu unggah bukti transfernya. Transaksi selesai dan pelanggan menerima notifikasi WhatsApp.</>
                  : <>✓ Divalidasi Head Store. Pelanggan memilih <b>tunai</b>: serahkan uang <b>{rupiah(total)}</b>, foto bukti serah terimanya (wajib, tampil di Finance), lalu tekan tombol di bawah. Transaksi langsung selesai.</>}
              </p>
              <div
                className="panel"
                style={{ minHeight: 120, cursor: 'pointer', background: '#fffaf0', color: 'var(--ink)', border: '2px dashed var(--gold)' }}
                onClick={() => fileRef.current?.click()}
              >
                {bukti && bukti.startsWith('data:image') ? (
                  <img src={bukti} alt="Bukti transfer" style={{ objectFit: 'contain' }} />
                ) : (
                  <div style={{ textAlign: 'center' }}>
                    <div style={{ fontSize: 26 }}>🧾</div>
                    <b>{bukti ? 'PDF bukti dipilih' : tx.bank ? 'Pilih bukti transfer (JPG, PNG, PDF)' : 'Foto bukti serah terima uang (wajib)'}</b>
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
                style={{ marginTop: 10 }}
                disabled={!bukti}
                onClick={() => run(() => api(`/api/tx/${tx.id}/paid`, { body: { bukti: bukti ?? undefined } }), tx.bank ? 'Bukti transfer terkirim ke tablet pelanggan' : 'Pembayaran tunai dicatat')}
              >
                {tx.bank ? 'Kirim bukti transfer' : 'Uang tunai sudah diserahkan'}
              </button>
            </>
          )}

          {tx.status === 'lunas' && tx.paidProofUrl && (
            <p style={{ marginTop: 0 }}>
              <a href={tx.paidProofUrl} target="_blank">
                Lihat bukti {tx.bank ? 'transfer' : 'serah terima'}
              </a>
            </p>
          )}

          {tx.status === 'lunas' && (
            <>
              <p style={{ marginTop: 0 }}>
                {tx.receivedAt ? (
                  <>
                    ✓ Pelanggan sudah menandatangani tanda terima pukul{' '}
                    {new Date(tx.receivedAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}.
                  </>
                ) : (
                  <>✓ Dana sudah dibayarkan{tx.paidBy ? ` oleh ${tx.paidBy}` : ''}{tx.paidAt ? ` pukul ${new Date(tx.paidAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}` : ''}.</>
                )}
                {tx.waSentAt && ' Nota & laporan sudah dikirim ke WhatsApp.'}
              </p>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                {waGateway && wa && (
                  <button className="btn sm" onClick={() => run(() => api(`/api/tx/${tx.id}/whatsapp`, { body: {} }), 'Dikirim ke WhatsApp pelanggan')}>
                    {tx.waSentAt ? 'Kirim ulang WhatsApp' : 'Kirim ke WhatsApp'}
                  </button>
                )}
                {waLink && (
                  <a className="btn ghost sm" href={waLink} target="_blank" style={{ textDecoration: 'none' }}>
                    Buka di WhatsApp
                  </a>
                )}
                {!wa && <span className="muted" style={{ fontSize: 13 }}>Nomor HP pelanggan tidak valid untuk WhatsApp.</span>}
              </div>
              <ReviewRequest tx={tx} run={run} waGateway={waGateway} />
            </>
          )}

          <p className="muted" style={{ fontSize: 13 }}>
            {tx.notaUrl && (
              <>
                <a href={tx.notaUrl} target="_blank">
                  Nota
                </a>{' '}
                ·{' '}
              </>
            )}
            Laporan XRF:{' '}
            {tx.items.map((it) => (
              <a key={it.id} href={laporanPdfUrl(it.reportUrl!)} target="_blank" style={{ marginRight: 8 }}>
                Item {it.no}
              </a>
            ))}
          </p>
          <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
            {tx.items.map((it) => (
              <a key={it.id} className="btn ghost sm" style={{ textDecoration: 'none' }} href={laporanPdfUrl(it.reportUrl!)} target="_blank">
                <span className="ms" aria-hidden>print</span> Cetak laporan XRF item {it.no}
              </a>
            ))}
            {tx.notaUrl && (
              <a className="btn ghost sm" style={{ textDecoration: 'none' }} href={`${tx.notaUrl}?print=1`} target="_blank">
                <span className="ms" aria-hidden>print</span> Cetak nota
              </a>
            )}
          </div>
          <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
            {tx.hasKtp && (
              <>
                {' '}
                ·{' '}
                <a href="#" onClick={(e) => (e.preventDefault(), openKtp(tx.id))}>
                  KTP
                </a>
              </>
            )}
          </p>
          <button
            className={tx.status === 'lunas' ? 'btn' : 'btn ghost'}
            onClick={() => {
              if (tx.status !== 'lunas' && !confirm('Transaksi belum selesai dibayar. Tetap tutup counter?')) return;
              close();
            }}
          >
            Tutup & pelanggan berikutnya
          </button>
        </div>
      </div>
    </div>
  );
}

/** Finished Cek Emas: the result, its WhatsApp message, and the reports. No price anywhere. */
function CekDone({ tx, run, close, waGateway }: { tx: Transaction; run: (fn: () => Promise<unknown>, ok?: string) => void; close: () => void; waGateway: boolean }) {
  const wa = waNumber(tx.customer.hp);
  return (
    <>
      <div className="card" style={{ marginBottom: 16 }}>
        <header>
          Hasil Cek Emas · {tx.customer.nama} <span className="pill ok">{STATUS_LABEL[tx.status]}</span>
        </header>
        <ItemTable tx={tx} phase="awal" />
      </div>
      <div className="card">
        <header>
          Kirim hasil ke pelanggan <small>{tx.no}</small>
        </header>
        <div className="body">
          <p style={{ marginTop: 0 }}>
            {tx.waSentAt
              ? `✓ Hasil dikirim ke WhatsApp ${tx.customer.hp} pukul ${fmtTime(tx.waSentAt)}.`
              : waGateway
                ? 'Hasil belum tercatat terkirim. Bila tetap begini setelah beberapa detik, kirim ulang dari sini.'
                : 'WhatsApp otomatis belum diatur. Tekan Buka di WhatsApp untuk mengirim hasilnya.'}
          </p>
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            {waGateway && wa && (
              <button className="btn sm" onClick={() => run(() => api(`/api/tx/${tx.id}/whatsapp`, { body: {} }), 'Hasil dikirim ke WhatsApp pelanggan')}>
                {tx.waSentAt ? 'Kirim ulang WhatsApp' : 'Kirim ke WhatsApp'}
              </button>
            )}
            {wa && (
              <a
                className={`btn sm ${waGateway ? 'ghost' : 'gold'}`}
                href={`https://wa.me/${wa}?text=${encodeURIComponent(waMessage(tx, location.origin))}`}
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: 'none' }}
              >
                Buka di WhatsApp
              </a>
            )}
            {!wa && <span className="muted" style={{ fontSize: 13 }}>Nomor HP pelanggan tidak valid untuk WhatsApp.</span>}
            <a className="btn ghost sm" style={{ textDecoration: 'none' }} href={tx.hasilUrl!} target="_blank">
              Lihat hasil
            </a>
            <a className="btn ghost sm" style={{ textDecoration: 'none' }} href={`${tx.hasilUrl}?print=1`} target="_blank">
              <span className="ms" aria-hidden>print</span> Cetak hasil
            </a>
          </div>
          <ReviewRequest tx={tx} run={run} waGateway={waGateway} />
          <button className="btn" style={{ marginTop: 16 }} onClick={close}>
            Tutup & pelanggan berikutnya
          </button>
        </div>
      </div>
    </>
  );
}

/**
 * Google review request after the transaction: through the WhatsApp gateway (template re_minta_ulasan)
 * when it is set up, else a wa.me link the CS sends from their own WhatsApp.
 */
function ReviewRequest({ tx, run, waGateway }: { tx: Transaction; run: (fn: () => Promise<unknown>, ok?: string) => void; waGateway: boolean }) {
  const review = tx.googleReview.status;
  const wa = waNumber(tx.customer.hp);
  const reviewUrl = tx.branch.googleReviewUrl;
  const setReview = (status: GoogleReview, ok: string, bukti?: string) => run(() => api(`/api/tx/${tx.id}/google-review`, { body: { status, bukti } }), ok);
  // after the customer posted the review: CS photographs it, and the status becomes "Sudah mengulas"
  const fotoUlasan = async () => {
    const bukti = await fotoBukti();
    if (bukti) setReview('sudah', 'Bukti ulasan disimpan — status: sudah mengulas', bukti);
  };
  return (
    <div className="row" style={{ alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 12, fontSize: 13 }}>
      <span className={`pill ${review === 'sudah' ? 'ok' : review === 'diminta' ? 'live' : 'wait'}`}>Ulasan Google: {GOOGLE_REVIEW_LABEL[review]}</span>
      {review !== 'sudah' && reviewUrl && wa && waGateway && (
        <button className="btn ghost sm" onClick={() => run(() => api(`/api/tx/${tx.id}/whatsapp`, { body: { jenis: 'ulasan' } }), 'Permintaan ulasan dikirim ke WhatsApp')}>
          Minta ulasan (WA)
        </button>
      )}
      {review !== 'sudah' && reviewUrl && wa && !waGateway && (
        <a
          className="btn ghost sm"
          style={{ textDecoration: 'none' }}
          target="_blank"
          rel="noreferrer"
          href={`https://wa.me/${wa}?text=${encodeURIComponent(waPesan('minta_ulasan', tx, location.origin).text)}`}
          onClick={() => review === 'belum' && setReview('diminta', 'Ditandai: ulasan sudah diminta')}
        >
          Minta ulasan (WA)
        </a>
      )}
      {!reviewUrl && <span className="muted">Atur link ulasan Google di Pengaturan.</span>}
      {review === 'belum' && (
        <button className="btn ghost sm" onClick={() => setReview('diminta', 'Ditandai: ulasan sudah diminta')}>
          Tandai sudah diminta
        </button>
      )}
      {review !== 'sudah' ? (
        <button className="btn ghost sm" onClick={fotoUlasan} title="Foto ulasan yang sudah diposting pelanggan; status berubah menjadi sudah mengulas">
          📷 Foto bukti ulasan
        </button>
      ) : (
        <>
          {tx.googleReview.buktiUrl && (
            <a className="ulasan-bukti" href={tx.googleReview.buktiUrl} target="_blank" rel="noreferrer" title="Bukti ulasan">
              <img src={tx.googleReview.buktiUrl} alt="Bukti ulasan Google" />
            </a>
          )}
          <button className="btn ghost sm" onClick={fotoUlasan}>
            {tx.googleReview.buktiUrl ? 'Ganti foto' : '📷 Foto bukti ulasan'}
          </button>
        </>
      )}
    </div>
  );
}

/** Jenis transaksi, signed documents, and the Google review request for the open transaction. */
function TxExtras({ tx, run }: { tx: Transaction; run: (fn: () => Promise<unknown>, ok?: string) => void }) {
  // a jual from before the split and tukar are not among the choices: shown as they are
  const pilihan = TX_PILIHAN.find((p) => p.jenis === tx.jenis && p.buybackLm === (tx.buybackLm ?? null));
  const sekarang = pilihan?.key ?? tx.jenis;
  return (
    <div className="row" style={{ alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 8, fontSize: 13 }}>
      <select
        className="pill-select"
        value={sekarang}
        onChange={(e) => {
          const p = TX_PILIHAN.find((x) => x.key === e.target.value);
          if (p) run(() => api(`/api/tx/${tx.id}/jenis`, { body: { jenis: p.jenis, buybackLm: p.buybackLm } }), 'Jenis transaksi diubah');
        }}
        aria-label="Jenis transaksi"
      >
        {!pilihan && <option value={sekarang}>{labelJenisTx(tx.jenis, tx.buybackLm)}</option>}
        {TX_PILIHAN.map(({ key, jenis: j, buybackLm, label }) => (
          <option key={key} value={key} disabled={
              tx.items.some((it) => barangDitolak(buybackLm, it.jenis)) ||
              ((j === 'beli') !== (tx.jenis === 'beli') && (tx.step !== 'welcome' || tx.items.length + tx.beli.length > 0)) ||
              ((j === 'cek') !== (tx.jenis === 'cek') && tx.step !== 'welcome' && tx.step !== 'cek')
            }>
            {label}
          </option>
        ))}
      </select>
      {tx.documents.map((d) => (
        <a key={d.no} className="btn ghost sm" style={{ textDecoration: 'none' }} href={d.url} target="_blank" rel="noreferrer">
          {DOC_SHORT[d.kind]} ↗
        </a>
      ))}
      <MeteraiInfo tx={tx} run={run} pilih />
      <KonfirmasiHargaCs tx={tx} run={run} />
    </div>
  );
}

/**
 * Where the scale's LCD sits in the scale-camera frame. The camera stands at the side of the
 * scale, so the display is small and slanted in the full frame; the server crops this area,
 * enlarges it and stretches the contrast before reading. Drag a box around the digits.
 */
function ScaleRoiEditor({ counterId, frame, initial, kind = 'scale' }: { counterId: string; frame?: string; initial: ScaleRoi | null; kind?: 'scale' | 'air' }) {
  const base = `/api/counters/${counterId}/${kind === 'air' ? 'air-roi' : 'scale-roi'}`;
  const alat = kind === 'air' ? 'timbangan air' : 'timbangan';
  const [open, setOpen] = useState(false);
  const [roi, setRoi] = useState<ScaleRoi | null>(initial);
  const [draft, setDraft] = useState<ScaleRoi | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const start = useRef<{ x: number; y: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const at = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const loadPreview = async () => {
    const res = await fetch(`${base}/preview`, { headers: { authorization: `Bearer ${getToken()}` } });
    if (!res.ok) return setMsg((await res.json().catch(() => ({}))).error ?? 'Pratinjau gagal');
    setPreview(URL.createObjectURL(await res.blob()));
  };
  const save = async (next: ScaleRoi | null) => {
    try {
      await api(base, { body: { roi: next } });
      setRoi(next);
      setDraft(null);
      setMsg(next ? 'Area layar disimpan — pembacaan berikutnya memakai area ini.' : 'Area dihapus — frame utuh yang dibaca.');
      if (next) await loadPreview();
      else setPreview(null);
    } catch (e: any) {
      setMsg(e.message);
    }
  };
  const shown = draft ?? roi;
  return (
    <div style={{ marginTop: 10 }}>
      <button
        className="btn ghost sm"
        onClick={() => {
          setOpen(!open);
          setMsg('');
          if (!open && roi) loadPreview();
        }}
      >
        {open ? 'Tutup pengaturan area' : roi ? `▣ Area layar ${alat}: diatur manual` : `▣ Atur area layar ${alat} (opsional — edge mencari otomatis)`}
      </button>
      {open && (
        <div style={{ marginTop: 8 }}>
          {!frame ? (
            <p className="muted" style={{ fontSize: 13 }}>
              Kamera {alat} belum mengirim gambar. Nyalakan pratinjau kamera atau mulai menimbang dulu.
            </p>
          ) : (
            <>
              <p className="muted" style={{ fontSize: 13, margin: '0 0 6px' }}>
                Tidak wajib: edge Linux 1.5+ menemukan angka timbangan sendiri, juga bila layar terlihat miring atau menyamping. Atur di
                sini hanya bila pencarian otomatis keliru — seret kotak mengelilingi <b>angka di layar {alat}</b> (sisakan sedikit ruang, jangan
                sampai angka terpotong). Area yang diatur di sini selalu didahulukan.
              </p>
              <div
                ref={box}
                style={{ position: 'relative', touchAction: 'none', cursor: 'crosshair', userSelect: 'none' }}
                onPointerDown={(e) => {
                  (e.target as Element).setPointerCapture?.(e.pointerId);
                  start.current = at(e);
                  setDraft({ ...start.current, w: 0, h: 0 });
                }}
                onPointerMove={(e) => {
                  if (!start.current) return;
                  const p = at(e);
                  const s = start.current;
                  setDraft({ x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), w: Math.abs(p.x - s.x), h: Math.abs(p.y - s.y) });
                }}
                onPointerUp={() => {
                  start.current = null;
                }}
              >
                <img src={frame} alt={`Kamera ${alat}`} style={{ width: '100%', display: 'block', borderRadius: 8 }} draggable={false} />
                {shown && shown.w > 0 && (
                  <div
                    style={{
                      position: 'absolute',
                      left: `${shown.x * 100}%`,
                      top: `${shown.y * 100}%`,
                      width: `${shown.w * 100}%`,
                      height: `${shown.h * 100}%`,
                      border: '2px solid var(--gold)',
                      boxShadow: '0 0 0 9999px rgba(0,0,0,.35)',
                      borderRadius: 4,
                      pointerEvents: 'none',
                    }}
                  />
                )}
              </div>
              <div className="row" style={{ marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <button className="btn sm" disabled={!draft || draft.w < 0.03 || draft.h < 0.02} onClick={() => save(draft)}>
                  Simpan area
                </button>
                {roi && (
                  <button className="btn ghost sm" onClick={() => save(null)}>
                    Hapus area
                  </button>
                )}
                {roi && (
                  <button className="btn ghost sm" onClick={loadPreview}>
                    Segarkan pratinjau
                  </button>
                )}
              </div>
            </>
          )}
          {msg && (
            <p className="muted" style={{ fontSize: 13 }}>
              {msg}
            </p>
          )}
          {preview && (
            <div style={{ marginTop: 6 }}>
              <div className="eyebrow">Yang dibaca sistem</div>
              <img src={preview} alt="Area layar yang dibaca" style={{ width: '100%', borderRadius: 8, border: '1px solid var(--line)' }} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Jual of a logam mulia: no XRF, scale or water scale. CS types the serial number and the weight printed on the bar,
 * takes a photo of the code, and picks the LM product (its price per gram).
 */
function KodeLm({ tx, item, phase, run }: { tx: Transaction; item: Item; phase: Phase; run: (fn: () => Promise<unknown>, ok?: string) => void }) {
  const a = item.awal.acuan?.sumber === 'lm' ? item.awal.acuan : null;
  const [serial, setSerial] = useState(a?.serial ?? '');
  const [berat, setBerat] = useState(a && item.awal.berat != null ? String(item.awal.berat).replace('.', ',') : '');
  const [foto, setFoto] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setSerial(a?.serial ?? '');
    setBerat(a && item.awal.berat != null ? String(item.awal.berat).replace('.', ',') : '');
    setFoto(null);
  }, [item.id, a?.serial, item.awal.berat]); // eslint-disable-line react-hooks/exhaustive-deps
  const terkunci = phase !== 'awal' || !(tx.step === 'welcome' || tx.step === 'cek') || tx.status !== 'aktif';
  const gram = Number(berat.replace(',', '.'));
  const bisa = serial.trim().length >= 3 && gram > 0 && (!!foto || !!a?.foto || tx.demo);
  const simpan = () =>
    run(async () => {
      await api(`/api/items/${item.id}/kode-lm`, { body: { serial, berat: gram, image: foto ?? undefined } });
      setFoto(null);
    }, `Kode LM barang ${item.no} dicatat`);
  return (
    <div className="kode-lm">
      <p className="muted" style={{ marginTop: 0 }}>
        {item.lmMerek ? LM_MEREK_LABEL[item.lmMerek] : 'Logam mulia'} kondisi bagus tidak diuji XRF, ditimbang, atau diuji timbangan
        air: catat nomor seri dan berat yang tertera di LM, lalu foto kodenya. Kadar dihitung {persen(LM_KADAR_KODE)},{' '}
        {lmTanpaProduk(item.lmMerek) ? `harga K24* + ${rupiah(LM_TAMBAH_K24)}/g.` : 'harga dari produk LM.'}
      </p>
      {terkunci ? (
        <p>
          {a ? (
            <>
              <span className="pill ok">✓ Kode LM</span> No. seri <b>{a.serial}</b> · {gram ? `${berat} g` : '–'}
            </>
          ) : (
            'Kode LM belum dicatat.'
          )}
        </p>
      ) : (
        <div className="kode-lm-isian">
          <label>
            Nomor seri / kode LM
            <input className="in" value={serial} onChange={(e) => setSerial(e.target.value.toUpperCase())} placeholder="mis. ABC123456" autoComplete="off" />
          </label>
          <label>
            Berat tertera (gram)
            <input className="in" inputMode="decimal" value={berat} onChange={(e) => setBerat(e.target.value.replace(/[^\d.,]/g, ''))} placeholder="mis. 5" />
          </label>
          <div>
            Produk LM
            <LmProduct tx={tx} it={item} run={run} />
          </div>
        </div>
      )}
      <div className="kode-lm-foto">
        {(foto || a?.foto) && <img src={foto ?? a!.foto!} alt="Foto kode LM" />}
        {!terkunci && (
          <>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              capture="environment"
              hidden
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) setFoto(await kecilkanGambar(await fileToDataUrl(f)));
              }}
            />
            <button type="button" className="btn ghost sm" onClick={() => fileRef.current?.click()}>
              📷 {foto || a?.foto ? 'Foto ulang kode LM' : 'Foto kode LM'}
            </button>
          </>
        )}
      </div>
      {!terkunci && (
        <div className="row" style={{ gap: 8, marginTop: 10 }}>
          <button type="button" className="btn gold" disabled={!bisa} onClick={simpan}>
            {a ? 'Simpan perubahan' : 'Simpan kode LM'}
          </button>
          {a && (
            <button type="button" className="btn ghost sm" onClick={() => run(() => api(`/api/items/${item.id}/kode-lm`, { body: { hapus: true } }), 'Kode LM dihapus')}>
              Hapus
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Damaged logam mulia, after the customer agreed on the tablet: CS takes the bar out of its packaging (an unknown brand
 * is split open too) and photographs it; XRF 2 starts only after that.
 */
function FotoBongkarLm({ tx, item, run }: { tx: Transaction; item: Item; run: (fn: () => Promise<unknown>, ok?: string) => void }) {
  const b = item.awal.bongkar;
  const [foto, setFoto] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => setFoto(null), [item.id, b?.foto]);
  const terkunci = !(tx.step === 'welcome' || tx.step === 'cek') || tx.status !== 'aktif';
  const tindakan = tindakanLmRusak(item.lmMerek);
  const ada = foto ?? b?.foto ?? null;
  const xrf2 = xrfSetelahBongkar(item.awal).length > 0;
  return (
    <div className="kode-lm">
      <div className="muted" style={{ fontSize: 12 }}>
        Foto logam mulia setelah {tindakan}
        {b?.fotoAt ? ` · ${fmtTime(b.fotoAt)}${b.fotoOleh ? ` oleh ${b.fotoOleh}` : ''}` : ''}
      </div>
      <div className="kode-lm-foto">
        {ada && <img src={ada} alt={`Logam mulia setelah ${tindakan}`} />}
        {!terkunci && !xrf2 && (
          <>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              capture="environment"
              hidden
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) setFoto(await kecilkanGambar(await fileToDataUrl(f)));
              }}
            />
            <button type="button" className="btn ghost sm" onClick={() => fileRef.current?.click()}>
              📷 {ada ? 'Foto ulang' : 'Ambil foto'}
            </button>
          </>
        )}
      </div>
      {!terkunci && foto && (
        <div className="row" style={{ gap: 8, marginTop: 10 }}>
          <button
            type="button"
            className="btn gold"
            onClick={() =>
              run(async () => {
                await api(`/api/items/${item.id}/bongkar-foto`, { body: { image: foto } });
                setFoto(null);
              }, 'Foto logam mulia tersimpan')
            }
          >
            Simpan foto
          </button>
        </div>
      )}
      {!foto && !b?.foto && <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>Wajib sebelum uji XRF 2.</div>}
    </div>
  );
}

/**
 * Logam mulia in a Jual: brand (LM REI / ANTAM / other) and condition, which decide the check (code or XRF + water
 * scale) and the price; LM REI also needs its serial number, matched against the customer's invoice.
 */
function LmInfo({ tx, item, run }: { tx: Transaction; item: Item; run: (fn: () => Promise<unknown>, ok?: string) => void }) {
  const [serial, setSerial] = useState(item.lmSerial ?? '');
  useEffect(() => setSerial(item.lmSerial ?? ''), [item.id, item.lmSerial]);
  const terkunci = !(tx.step === 'welcome' || tx.step === 'cek') || tx.status !== 'aktif';
  const simpan = (body: Record<string, unknown>, ok: string) => run(() => api(`/api/items/${item.id}/lm-info`, { body }), ok);
  const aturan =
    item.lmKondisi === 'rusak'
      ? `Rusak: dicek seperti perhiasan — XRF 1, persetujuan di tablet pelanggan, logam mulia wajib ${tindakanLmRusak(item.lmMerek)} dan difoto, XRF 2, lalu timbangan air. Harga per gram menurut kelas karat; K24*, K24 (99.5%), dan K23 menunggu konfirmasi Head Store.`
      : item.lmKondisi === 'bagus'
        ? `Bagus: cukup uji XRF ${LM_XRF_BAGUS} titik, tanpa timbangan air. Harga ${lmTanpaProduk(item.lmMerek) ? `K24* + ${rupiah(LM_TAMBAH_K24)}/g` : item.lmMerek === 'antam' ? 'dari produk LM ANTAM' : item.lmMerek === 'rei' ? 'buyback LM Raja Emas' : 'menurut merek'}.${item.lmMerek === 'rei' ? ' Nomor seri dicocokkan dengan invoice.' : ''}`
        : 'Merek dan kondisi menentukan cara cek dan harganya.';
  return (
    <div className="kode-lm">
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        {(Object.keys(LM_MEREK_LABEL) as LmMerek[]).map((m) => (
          <button key={m} type="button" disabled={terkunci} className={`btn sm ${item.lmMerek === m ? 'gold' : 'ghost'}`} onClick={() => simpan({ merek: m }, `${LM_MEREK_LABEL[m]} dipilih`)}>
            {LM_MEREK_LABEL[m]}
          </button>
        ))}
      </div>
      <div className="row" style={{ gap: 6, marginTop: 8 }}>
        {(Object.keys(LM_KONDISI_LABEL) as LmKondisi[]).map((k) => (
          <button key={k} type="button" disabled={terkunci} className={`btn sm ${item.lmKondisi === k ? 'gold' : 'ghost'}`} onClick={() => simpan({ kondisi: k }, `Kondisi ${LM_KONDISI_LABEL[k].toLowerCase()}`)}>
            {LM_KONDISI_LABEL[k]}
          </button>
        ))}
      </div>
      {item.lmMerek === 'rei' && (
        <div className="row" style={{ gap: 8, marginTop: 10, alignItems: 'flex-end' }}>
          <label style={{ flex: 1 }}>
            Nomor seri LM (cocokkan dengan invoice)
            <input className="in" value={serial} disabled={terkunci} onChange={(e) => setSerial(e.target.value.toUpperCase())} placeholder="mis. REI123456" autoComplete="off" />
          </label>
          {!terkunci && (
            <button type="button" className="btn gold sm" disabled={serial.trim().length < 3 || serial === (item.lmSerial ?? '')} onClick={() => simpan({ serial }, 'Nomor seri dicatat')}>
              Simpan
            </button>
          )}
        </div>
      )}
      <p className="muted" style={{ marginBottom: 0 }}>
        {aturan}
      </p>
    </div>
  );
}

/** Logam mulia (bars) are priced by product from the "Harga Kami Beli" table — CS picks which one. */
function LmProduct({ tx, it, run }: { tx: Transaction; it: Item; run: (fn: () => Promise<unknown>, ok?: string) => void }) {
  const lm = tx.hargaTabel?.lm;
  if (it.jenis !== LM_JENIS || !lm || tx.status !== 'aktif') return null;
  // other / unknown brands (K24* + Rp10.000) and damaged bars (karat class) are not priced by a product
  if (lmTanpaProduk(it.lmMerek) || it.lmKondisi === 'rusak') return null;
  return (
    <div style={{ marginTop: 4 }} onClick={(e) => e.stopPropagation()}>
      <select
        className="in sm"
        style={{ width: 'auto', fontSize: 12, padding: '2px 6px' }}
        value={it.produkLm ?? ''}
        onChange={(e) => run(() => api(`/api/items/${it.id}`, { method: 'PATCH', body: { produkLm: e.target.value || null } }), 'Produk logam mulia diatur')}
        title={`Harga produk dipakai bila kadar XRF ≥ ${LM_KADAR_MIN}%`}
      >
        <option value="">Produk LM…</option>
        {Object.entries(lm).map(([k, h]) => (
          <option key={k} value={k}>
            {k} · {rupiah(h)}/g
          </option>
        ))}
      </select>
    </div>
  );
}
