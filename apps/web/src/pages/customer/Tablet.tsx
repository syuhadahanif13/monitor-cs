import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import {
  SURVEI_KRITIK,
  SURVEI_PERTANYAAN,
  type SurveiLayanan,
  ASAL_EMAS_OPTIONS,
  BANK_OPTIONS,
  DOC_SHORT,
  tanggalPanjang,
  DOC_TITLE,
  HUBUNGAN_OPTIONS,
  KEPEMILIKAN_OPTIONS,
  BERKAS_LABEL,
  berkasKurang,
  labelKepemilikan,
  lewatBatasTunai,
  meteraiMilikPribadi,
  tglLahirKurang,
  type StatusKepemilikan,
  SURAT_PEMBELIAN_OPTIONS,
  SUMBER_OPTIONS, 
  itemSelesai,
  itemBeres,
  beratBersih,
  gram,
  persen,
  rupiah,
  terbilang,
  totalBersih,
  totalTx,
  jumlahSplit,
  suratKepemilikan,
  pernyataanPersetujuan,
  umur,
  type Item,
  type Ownership,
  type Phase,
  type Transaction,
  identitas,
  finalPhase,
  kadarAcuan,
  phaseStarted, laporanPdfUrl, jualHanyaTunai, nilaiEmasTx, potonganMeterai, potonganTransfer, potonganTx, BATAS_BIAYA_TRANSFER, biayaTransferBank } from '@rajaemas/shared';
import PdfHalaman from '../../components/PdfHalaman';
import TidakJadi from '../../components/TidakJadi';
import { api, useCounterLive } from '../../api';
import { TABLET_KEY } from './Home';
import { FotoCs } from '../../components/FotoProfil';
import { SignaturePad } from '../../components/SignaturePad';
import { ButirList } from '../../components/ButirSurat';
import { Qr, TopBar, namaCabang, useToast } from '../../components/ui';
import { BatasTunai, Timeline } from '../../components/customer';
import { BeliApproval, BeliPayment, BeliProduk, BeliReceipt } from './TabletBeli';
import { useFotoTahap } from '../../components/fotoTahap';
import { Baris, Centang, LANGKAH, RincianTabel, StepBar, TahapanPemeriksaan, posisiLangkah } from './TabletKit';

/** Customer-facing tablet. Authenticated by the counter's display token in the URL. */
export default function Tablet() {
  const { token = '' } = useParams();
  // Remember this tablet's counter so opening "/" returns here (kiosk refresh).
  useEffect(() => {
    if (token) localStorage.setItem(TABLET_KEY, token);
  }, [token]);
  // Counter dihapus / token diganti → kembali ke layar masuk petugas untuk memasang ulang.
  const nav = useNavigate();
  const [where, setWhere] = useState<{ counter: string; branch: string; cs: string | null; csFoto?: string | null } | null>(null);
  // Dicek berkala: tablet bisa dilepas (akun CS memasang tablet lain, counter dipakai tablet lain).
  useEffect(() => {
    if (!token) return;
    const check = () =>
      fetch(`/api/display/${encodeURIComponent(token)}/info`)
        .then(async (r) => {
          if (r.status === 404) {
            localStorage.removeItem(TABLET_KEY);
            nav('/tablet?alasan=tidak-dikenal', { replace: true });
          } else if (r.ok) setWhere(await r.json());
        })
        .catch(() => {});
    check();
    const t = window.setInterval(check, 60_000);
    return () => clearInterval(t);
  }, [token, nav]);
  // Tahan logo 3 detik di layar sambutan → layar masuk petugas (ganti counter; butuh login CS).
  const hold = useRef<number | undefined>(undefined);
  const holdStart = () => {
    hold.current = window.setTimeout(() => nav('/tablet'), 3000);
  };
  const holdEnd = () => clearTimeout(hold.current);
  // Ganti shift: CS keluar dari tablet ini, lalu akun lain masuk / memindai QR.
  const [keluar, setKeluar] = useState<'tanya' | 'proses' | null>(null);
  const [keluarErr, setKeluarErr] = useState('');
  const logout = async () => {
    setKeluar('proses');
    setKeluarErr('');
    const r = await fetch(`/api/display/${encodeURIComponent(token)}/logout`, { method: 'POST' }).catch(() => null);
    if (r && (r.ok || r.status === 404)) {
      localStorage.removeItem(TABLET_KEY);
      nav('/tablet?alasan=keluar', { replace: true });
      return;
    }
    setKeluar('tanya');
    setKeluarErr(r ? ((await r.json().catch(() => null))?.error ?? 'Gagal keluar') : 'Tidak terhubung ke server');
  };
  // kamera: only the camera the checking screen shows is sent, as binary pictures (light on the tablet)
  const live = useCounterLive(`/ws/display?token=${encodeURIComponent(token)}`, { kamera: true });
  const tx = live.tx;
  useFotoTahap(token, tx);
  const [toast, showToast] = useToast();
  const post = (path: string, body: unknown) => api(`/api/display/${token}/${path}`, { body, auth: false }).catch((e) => showToast(e.message));
  // Penawaran → Surat kepemilikan happen in the same step: the step bar follows the customer's tap.
  const [signing, setSigning] = useState(false);
  useEffect(() => setSigning(false), [tx?.id, tx?.step]);
  const langkah = tx ? posisiLangkah(tx, signing) : null;
  // a new step starts at its title, not where the customer had scrolled in the previous one
  useEffect(() => {
    window.scrollTo(0, 0); // braces: newer Chrome returns a Promise here, which React would call as a cleanup
  }, [tx?.id, tx?.step, tx?.status]);

  if (!tx)
    return (
      <div className="display standby">
        <header className="sb-header">
          <img
            className="sb-logo-lengkap sb-logo-emas"
            src="/figma-cs/logo-header.png"
            alt="Raja Emas Indonesia"
            draggable={false}
            onPointerDown={holdStart}
            onPointerUp={holdEnd}
            onPointerLeave={holdEnd}
            onPointerCancel={holdEnd}
            onContextMenu={(e) => e.preventDefault()}
            style={{ userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none' } as React.CSSProperties}
          />
        </header>
        <main className="sb-main">
          <section className="sb-teks">
            <h1>Selamat datang di Raja Emas Indonesia</h1>
            <p>{live.ready ? 'Petugas kami akan segera melayani Anda' : 'Menghubungkan…'}</p>
            {where && (
              <span className="sb-lokasi">
                <span className="ms" aria-hidden>location_on</span>
                {namaCabang(where.branch)}
              </span>
            )}
            <div className="sb-layanan">
              <small>LAYANAN KAMI</small>
              <div>
                <span><span className="ms" aria-hidden>paid</span>Jual emas</span>
                <span><span className="ms" aria-hidden>search_check</span>Cek emas</span>
                <span><span className="ms" aria-hidden>shopping_bag</span>Beli emas</span>
              </div>
            </div>
          </section>
          <section className="sb-kartu">
            <FotoCs foto={where?.csFoto} nama={where?.cs ?? '—'} size={112} />
            {where?.cs ? (
              <>
                <small>Anda dilayani oleh</small>
                <b>{where.cs}</b>
              </>
            ) : (
              <small>Petugas sedang bersiap</small>
            )}
            {where && <span className="sb-loket">{where.counter}</span>}
          </section>
        </main>
          {where && (
            <button type="button" className="tablet-keluar" onClick={() => setKeluar('tanya')}>
              <span className="ms" aria-hidden>logout</span> Keluar / ganti akun
            </button>
          )}
        {keluar && (
          <div className="tablet-keluar-dialog" role="dialog" aria-modal="true" onClick={() => keluar === 'tanya' && setKeluar(null)}>
            <div className="card" onClick={(e) => e.stopPropagation()}>
              <span className="ms tkd-ikon" aria-hidden>logout</span>
              <h2>Keluar dari tablet ini?</h2>
              <p>
                Tablet dilepas dari {where?.cs ? <>akun <b>{where.cs}</b></> : 'counter'} ({where?.counter}). Setelah itu petugas berikutnya masuk dengan akunnya
                atau memindai QR "Pasang tablet" dari aplikasi CS.
              </p>
              {keluarErr && <p className="tkd-err">{keluarErr}</p>}
              <div className="tkd-aksi">
                <button type="button" className="btn ghost" disabled={keluar === 'proses'} onClick={() => setKeluar(null)}>
                  Batal
                </button>
                <button type="button" className="btn" disabled={keluar === 'proses'} onClick={logout}>
                  {keluar === 'proses' ? 'Keluar…' : 'Ya, keluar'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );

  return (
    <div className="display">
      <TopBar
        right={
          <span className="tablet-cs">
            <span className="tc-lokasi">{namaCabang(tx.branch.nama)}</span>
            <i className="tc-garis" aria-hidden />
            <span className="tc-loket">{tx.counter.nama}</span>
            <span className="tc-oleh">
              Dilayani oleh <b>{tx.staff.nama}</b>
            </span>
          </span>
        }
      />
      {langkah != null && <StepBar labels={LANGKAH[tx.jenis === 'cek' ? 'cek' : tx.jenis === 'beli' ? 'beli' : 'jual']} idx={langkah} />}
      <div className="page tb-halaman">
        {tx.status === 'batal' ? (
          <Dibatalkan tx={tx} post={post} />
        ) : tx.status === 'dicek' ? (
          <CekSelesai tx={tx} post={post} />
        ) : tx.jenis === 'beli' && tx.step === 'produk' ? (
          <BeliProduk tx={tx} />
        ) : tx.jenis === 'beli' && tx.step === 'persetujuan' ? (
          <BeliApproval tx={tx} post={post} SignaturePad={SignaturePad} />
        ) : tx.jenis === 'beli' && tx.step === 'pembayaran' ? (
          <BeliPayment tx={tx} rating={<RatingCard tx={tx} post={post} />} />
        ) : tx.jenis === 'beli' && tx.step === 'tanda_terima' ? (
          <BeliReceipt tx={tx} post={post} SignaturePad={SignaturePad} rating={<RatingCard tx={tx} post={post} />} />
        ) : tx.step === 'welcome' ? (
          <Welcome tx={tx} post={post} />
        ) : tx.step === 'validasi' && !tx.items.some((it) => phaseStarted(it.validasi)) ? (
          <Validating tx={tx} />
        ) : tx.step === 'cek' || tx.step === 'validasi' ? (
          <Checking tx={tx} live={live} phase={tx.step === 'cek' ? 'awal' : 'validasi'} onBongkar={(itemId, setuju) => void post('bongkar', { itemId, setuju })} />
        ) : tx.step === 'persetujuan' ? (
          <Approval tx={tx} post={post} signing={signing} setSigning={setSigning} />
        ) : tx.step === 'tinjau' ? (
          <Review tx={tx} post={post} token={token} />
        ) : tx.step === 'headstore' || tx.status === 'menunggu_validasi' || tx.step === 'pembayaran' ? (
          // Head Store validation and payment (CS signs the receipt, prepares the money): graphics run full screen
          <LayarTunggu tx={tx} post={post} token={token} />
        ) : (
          <PromoLaluSelesai tx={tx} token={token} post={post} />
        )}
      </div>
      {toast}
    </div>
  );
}

function Welcome({ tx, post }: { tx: Transaction; post: (p: string, b: unknown) => void }) {
  const [s, setS] = useState({ sumber: tx.survey?.sumber, kepemilikan: tx.survey?.kepemilikan, jumlah: tx.survey?.jumlah ?? 1, suratPembelian: tx.survey?.suratPembelian });
  const update = (patch: Partial<typeof s>) => {
    const next = { ...s, ...patch };
    setS(next);
    post('survey', next);
  };
  const nama = tx.customer.nama.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  const beli = tx.jenis === 'beli';
  const [siap, setSiap] = useState(false);
  const proses: [string, string][] = beli
    ? [
        ['Pesanan disiapkan', 'Petugas akan menyiapkan produk yang Anda pilih dan menampilkannya di layar ini.'],
        ['Pembayaran dilakukan', 'Anda dapat membayar melalui transfer bank atau tunai.'],
        ['Emas diserahkan', 'Periksa emas Anda sebelum menandatangani tanda terima.'],
      ]
    : [
        ['Emas ditimbang dan didokumentasikan', 'Petugas akan menimbang dan mengambil foto emas Anda sebagai bagian dari proses pemeriksaan.'],
        ['Kadar emas diperiksa', 'Pengujian dilakukan menggunakan alat XRF. Anda dapat melihat hasilnya secara langsung di layar.'],
        tx.jenis === 'cek'
          ? ['Hasil dikirim ke WhatsApp', 'Hasil pemeriksaan dikirim ke WhatsApp Anda. Emas tetap milik Anda dan dikembalikan utuh.']
          : ['Penawaran diberikan', 'Penawaran akan diberikan berdasarkan hasil pemeriksaan. Anda bebas menerima atau menolaknya.'],
      ];
  return (
    <div className="sapa">
      <div className="sapa-kepala">
        <h1>Selamat datang, {nama}</h1>
        <div className="served-by served-by-foto">
          <FotoCs foto={tx.staff.foto} nama={tx.staff.nama} size={48} />
          <span>
            <small>Anda dilayani oleh</small>
            <b>{tx.staff.nama}</b>
          </span>
        </div>
      </div>
      <div className="sapa-grid">
        <section className="card sapa-proses">
          <h2>{beli ? 'Proses pembelian emas' : 'Proses pemeriksaan emas'}</h2>
          <ol>
            {proses.map(([judul, isi], i) => (
              <li key={judul}>
                <span className="no">{i + 1}</span>
                <span>
                  <b>{judul}</b>
                  <small>{isi}</small>
                </span>
              </li>
            ))}
          </ol>
        </section>
        <section className="card sapa-data">
          <h2>Lengkapi data berikut</h2>
          {!beli && (
            <>
              <div className="sapa-isian">
                <label>Jumlah barang yang dibawa</label>
                <div className="sapa-qty">
                  <button type="button" aria-label="Kurangi" onClick={() => update({ jumlah: Math.max(1, s.jumlah - 1) })}>
                    −
                  </button>
                  <span>{s.jumlah}</span>
                  <button type="button" aria-label="Tambah" onClick={() => update({ jumlah: s.jumlah + 1 })}>
                    +
                  </button>
                  <small>barang</small>
                </div>
              </div>
              <hr />
              <div className="sapa-isian">
                <label>Emas ini milik siapa?</label>
                <div className="sapa-pilihan">
                  {KEPEMILIKAN_OPTIONS.map((o) => (
                    <button type="button" key={o} className={s.kepemilikan === o ? 'on' : ''} onClick={() => update({ kepemilikan: o })}>
                      {labelKepemilikan(o)}
                    </button>
                  ))}
                </div>
                {s.kepemilikan && s.kepemilikan !== 'Milik sendiri' && tx.jenis !== 'cek' && (
                  <small className="sapa-catatan">Emas milik orang lain wajib disertai surat kuasa dari pemiliknya. Serahkan kepada petugas untuk difoto.</small>
                )}
              </div>
              <hr />
              {tx.jenis !== 'cek' && (
                <>
                  <div className="sapa-isian">
                    <label>Apakah ada surat pembelian emas ini?</label>
                    <div className="sapa-pilihan">
                      {SURAT_PEMBELIAN_OPTIONS.map((o) => (
                        <button type="button" key={o} className={s.suratPembelian === o ? 'on' : ''} onClick={() => update({ suratPembelian: o })}>
                          {o}
                        </button>
                      ))}
                    </div>
                  </div>
                  <hr />
                </>
              )}
            </>
          )}
          <div className="sapa-isian">
            <label>Dari mana Anda mengetahui Raja Emas?</label>
            <div className="sapa-pilihan">
              {SUMBER_OPTIONS.map((o) => (
                <button type="button" key={o} className={s.sumber === o ? 'on' : ''} onClick={() => update({ sumber: o })}>
                  {o}
                </button>
              ))}
            </div>
          </div>
          <button className="btn block sapa-mulai" disabled={siap} onClick={() => (post('survey', s), setSiap(true))}>
            {siap ? '✓ Terima kasih, mohon tunggu petugas' : beli ? 'Selanjutnya' : 'Mulai pemeriksaan'}
          </button>
        </section>
      </div>
    </div>
  );
}

/**
 * Results for the customer, one short block per item: gross weight, kadar, price per gram, price.
 * Validasi: the re-measured values once CS started re-measuring an item, else the first check.
 */
function currentItem(tx: Transaction, phase: Phase): Item | null {
  return tx.items.find((it) => !itemBeres(it, phase)) ?? tx.items[tx.items.length - 1] ?? null;
}

/** Step 4 without re-measuring: CS reviews the first check, the customer sees its results. */
function Validating({ tx }: { tx: Transaction }) {
  return (
    <>
      <h1 className="tb-judul">Validasi emas</h1>
      <p className="tb-info-baris">
        <span className="tb-putar" aria-hidden />
        Petugas sedang memeriksa ulang emas Anda
      </p>
      <h2 className="tb-judul2">Rincian pemeriksaan</h2>
      <RincianTabel tx={tx} phase="awal" />
    </>
  );
}

function Checking({
  tx,
  live,
  phase,
  onBongkar,
}: {
  tx: Transaction;
  live: ReturnType<typeof useCounterLive>;
  phase: Phase;
  onBongkar?: (itemId: string, setuju: boolean) => void;
}) {
  const proc = live.xrfProcessing;
  const air = live.airRun?.phase === phase ? live.airRun.itemId : null;
  // the item CS has open stays here when it is done, until CS opens another one
  const item = (proc && tx.items.find((i) => i.id === proc.itemId)) || (air && tx.items.find((i) => i.id === air)) || (tx.tahapTablet?.phase === phase && tx.items.find((i) => i.id === tx.tahapTablet!.itemId)) || currentItem(tx, phase);
  return (
    <>
      <h1 className="tb-judul">{phase === 'awal' ? 'Pemeriksaan Emas' : 'Validasi Emas'}</h1>
      {phase === 'validasi' && <p className="tb-sub">Petugas menimbang dan menguji ulang kadar emas Anda. Harga final dihitung dari hasil validasi ini.</p>}
      {item ? <TahapanPemeriksaan tx={tx} live={live} phase={phase} item={item} onBongkar={onBongkar} /> : <p className="tb-sub">Petugas sedang menyiapkan emas Anda.</p>}
      <h2 className="tb-judul2">Rincian pemeriksaan</h2>
      <RincianTabel tx={tx} phase={phase} aktifId={item?.id} />
      <div className="tb-riwayat">
        <Timeline entries={tx.timeline} />
      </div>
    </>
  );
}

function Approval({ tx, post, signing, setSigning }: { tx: Transaction; post: (p: string, b: unknown) => Promise<unknown> | void; signing: boolean; setSigning: (v: boolean) => void }) {
  const total = totalTx(tx, 'awal');
  const [batal, setBatal] = useState(false);
  const [pernyataan, setPernyataan] = useState(false);
  if (signing && !tx.approvedAt) return <OwnershipSign tx={tx} post={post} onBack={() => setSigning(false)} />;
  return (
    <>
      <h1 className="tb-judul">Penawaran harga</h1>
      <section className="card tb-tawar">
        <small>Total penawaran untuk {tx.items.length} barang</small>
        <b>{rupiah(total)}</b>
        {tx.approvedAt ? (
          <p className="tb-ok">
            <span className="ms" aria-hidden>check_circle</span> Terima kasih. Petugas akan memvalidasi emas Anda sekali lagi.
          </p>
        ) : (
          <div className="tb-aksi">
            <button className="btn ghost" onClick={() => setBatal(true)}>
              Batalkan
            </button>
            <button className="btn" onClick={() => setPernyataan(true)}>
              Setuju dan lanjutkan
            </button>
          </div>
        )}
        {batal && <TidakJadi jenis={tx.jenis} onClose={() => setBatal(false)} onSubmit={(b) => post('approve', { setuju: false, ...b })} />}
        {pernyataan && (
          <PernyataanBongkar
            onBatal={() => setPernyataan(false)}
            onSetuju={() => {
              setPernyataan(false);
              setSigning(true);
            }}
          />
        )}
      </section>
      <h2 className="tb-judul2">Rincian pemeriksaan</h2>
      <RincianTabel tx={tx} phase="awal" />
    </>
  );
}

/**
 * Pressing "Setuju dan lanjutkan" on the offer: the customer first reads and agrees that the goods may be taken
 * apart, cut or melted for checking (also note 6 on the nota), then signs the ownership statement.
 */
function PernyataanBongkar({ onBatal, onSetuju }: { onBatal: () => void; onSetuju: () => void }) {
  const [ok, setOk] = useState(false);
  return createPortal(
    <div className="pair-overlay" role="dialog" aria-modal="true" aria-label="Pernyataan pembongkaran barang" onClick={onBatal}>
      <div className="card pair-dialog tb-pernyataan" onClick={(e) => e.stopPropagation()}>
        <header>Pernyataan pembongkaran barang</header>
        <div className="body">
          <ol className="tb-daftar">
            <li>Saya menyetujui barang yang saya jual diperiksa, dibongkar, dipatahkan, atau dirusak oleh petugas untuk memastikan kadar dan berat emasnya.</li>
            <li>Bagian non-emas (batu, pengait, mata, dan sejenisnya) yang dilepas tidak dihargai dan dapat saya terima kembali bila saya minta.</li>
            <li>Barang yang sudah dibongkar tidak dapat dikembalikan ke bentuk semula, termasuk bila transaksi tidak jadi.</li>
            <li>Harga akhir mengikuti hasil validasi setelah barang dibongkar.</li>
          </ol>
          <Centang checked={ok} onChange={setOk}>
            Saya sudah membaca dan menyetujui pernyataan ini
          </Centang>
          <div className="tb-aksi">
            <button className="btn ghost" onClick={onBatal}>
              Kembali
            </button>
            <button className="btn" disabled={!ok} onClick={onSetuju}>
              Setuju dan lanjutkan
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Pill buttons (Figma "chips"). */
function Pilihan<T extends string>({ opsi, nilai, pilih, label = (o) => o }: { opsi: readonly T[]; nilai: T | undefined | null; pilih: (v: T) => void; label?: (v: T) => string }) {
  return (
    <div className="sapa-pilihan">
      {opsi.map((o) => (
        <button type="button" key={o} className={nilai === o ? 'on' : ''} onClick={() => pilih(o)}>
          {label(o)}
        </button>
      ))}
    </div>
  );
}

/** Surat Pernyataan Kepemilikan, Asal-Usul, dan Keabsahan Barang: the customer states who owns the gold and signs, then the sale goes ahead. */
function OwnershipSign({ tx, post, onBack }: { tx: Transaction; post: (p: string, b: unknown) => Promise<unknown> | void; onBack: () => void }) {
  // nothing chosen in advance: the customer states whose gold it is (kept on the server when this page is opened again)
  const [own, setOwn] = useState<Omit<Ownership, 'status'> & { status: StatusKepemilikan | null }>({
    status: tx.milikPribadi == null ? null : tx.milikPribadi ? 'Milik sendiri' : 'Bukan milik pribadi',
    asal: '',
  });
  const [ok, setOk] = useState(false);
  const [sig, setSig] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const orangLain = own.status === 'Bukan milik pribadi';
  const kurang = own.status ? berkasKurang(tx, !orangLain) : [];
  const filled = !!own.status && !kurang.length && !tglLahirKurang(tx) && !!own.asal && (!orangLain || ((own.pemilik ?? '').trim().length >= 3 && !!own.hubungan));
  const id = identitas(tx.customer);
  const surat = suratKepemilikan({ ...own, status: own.status ?? 'Milik sendiri' }, { cabang: tx.branch.nama, txNo: tx.no });
  return (
    <>
      <h1 className="tb-judul">{DOC_TITLE.kepemilikan}</h1>
      <div className="tb-grid kiri">
        <section className="card">
          <h2>Data Anda</h2>
          <Baris
            rows={[
              ['Nama lengkap (sesuai ID)', tx.customer.nama],
              [`Nomor ID (${id.label})`, id.nomor],
              ...(tx.customer.tglLahir ? [['Tanggal lahir', tx.customer.tglLahir] as [string, ReactNode]] : []),
              ['Usia', umur(tx.customer.tglLahir) != null ? `${umur(tx.customer.tglLahir)} tahun` : '–'],
              ['Agama', tx.customer.agama || '–'],
              ...(tx.customer.alamat ? [['Alamat lengkap (sesuai ID)', tx.customer.alamat] as [string, ReactNode]] : []),
              ['No. HP', tx.customer.hp || '–'],
              ['No. transaksi', tx.no],
            ]}
          />
        </section>
        <section className="card tb-surat">
          <h2>Pernyataan</h2>
          <p>{surat.pembuka}</p>
          <ol className="tb-daftar">
            {tx.items.map((it) => (
              <li key={it.id}>
                {it.jenis.toLowerCase()} {it.nama} ({it.kondisi}), berat bersih {gram(beratBersih(it.awal))}
              </li>
            ))}
          </ol>
          <div className="sapa-isian">
            <label>Emas ini milik</label>
            <Pilihan
              opsi={KEPEMILIKAN_OPTIONS}
              nilai={own.status}
              label={labelKepemilikan}
              pilih={(v) => {
                setOwn({ ...own, status: v });
                void post('milik', { pribadi: v === 'Milik sendiri' });
              }}
            />
          </div>
          {(kurang.length > 0 || tglLahirKurang(tx)) && (
            <p className="tb-info" role="status">
              <span className="ms" aria-hidden>hourglass_top</span>
              <span>{kurang.length ? `Menunggu petugas mengunggah ${kurang.map((j) => BERKAS_LABEL[j]).join(' dan ')}.` : 'Menunggu petugas mengisi tanggal lahir Anda.'} Tanda tangan bisa dilanjutkan setelah itu.</span>
            </p>
          )}
          {orangLain && (
            <>
              <div className="sapa-isian">
                <label>Nama pemilik emas</label>
                <input className="in" value={own.pemilik ?? ''} onChange={(e) => setOwn({ ...own, pemilik: e.target.value })} placeholder="Sesuai KTP pemilik" />
              </div>
              <div className="sapa-isian">
                <label>Hubungan Anda dengan pemilik</label>
                <Pilihan opsi={HUBUNGAN_OPTIONS} nilai={own.hubungan} pilih={(v) => setOwn({ ...own, hubungan: v })} />
              </div>
            </>
          )}
          <div className="sapa-isian">
            <label>Emas diperoleh dari</label>
            <Pilihan opsi={ASAL_EMAS_OPTIONS} nilai={own.asal} pilih={(v) => setOwn({ ...own, asal: v })} />
          </div>
          <p>{surat.pengantar}</p>
          <ButirList className="tb-daftar" butir={surat.butir} />
          <p>{surat.penutup}</p>
          <Centang checked={ok} onChange={setOk}>
            Saya sudah membaca dan menyetujui isi surat ini
          </Centang>
          <hr />
          <div className="sapa-isian">
            <label>Tanda tangan Anda</label>
            <SignaturePad onChange={setSig} />
          </div>
          <div className="tb-aksi">
            <button className="btn ghost" onClick={onBack} disabled={busy}>
              Kembali
            </button>
            <button
              className="btn"
              disabled={busy || !filled || !ok || !sig}
              onClick={async () => {
                setBusy(true);
                const own2 = orangLain ? own : { status: own.status, asal: own.asal };
                await post('approve', { setuju: true, kepemilikan: own2, pernyataan: ok, signature: sig });
                setBusy(false);
              }}
            >
              Selanjutnya
            </button>
          </div>
        </section>
      </div>
    </>
  );
}

type BankCheckRes = { status: 'cocok' | 'tidak_cocok' | 'tidak_dicek'; score?: number | null; namaBank?: string | null; pesan?: string; alasan?: string };

/** One payout account on the tablet: bank, number, and the check against the KTP name (ke = 2 for the second account). */
function useRekening(token: string, post: (p: string, b: unknown) => Promise<unknown> | void, ke: 1 | 2) {
  const [bank, setBankRaw] = useState('');
  const [norek, setNorekRaw] = useState('');
  // "Lainnya": the customer picks one of every bank the account check supports
  const [others, setOthers] = useState<{ name: string; code: string }[] | null>(null);
  const [otherCode, setOtherCodeRaw] = useState('');
  const [check, setCheck] = useState<BankCheckRes | null>(null);
  const [checking, setChecking] = useState(false);
  const setBank = (v: string) => {
    setBankRaw(v);
    setCheck(null);
    if (v === 'Lainnya' && !others)
      api<{ banks: { name: string; code: string }[] }>(`/api/display/${token}/banks`, { auth: false })
        .then((r) => setOthers(r.banks))
        .catch(() => setOthers([]));
  };
  const setOtherCode = (v: string) => {
    setOtherCodeRaw(v);
    setCheck(null);
  };
  const ketik = (k: string) => {
    setNorekRaw((n) => (k === 'del' ? n.slice(0, -1) : k === 'clr' ? '' : (n + k).slice(0, 20)));
    setCheck(null);
  };
  const otherBank = others?.find((b) => b.code === otherCode) ?? null;
  const bankName = bank === 'Lainnya' && otherBank ? otherBank.name : bank;
  const bankCode = bank === 'Lainnya' ? otherCode || undefined : undefined;
  const ready = !!bank && (bank !== 'Lainnya' || !others?.length || !!otherCode) && norek.length >= 6;
  const runCheck = async () => {
    setChecking(true);
    const r = (await post('check-bank', { bank: bankName, bankCode, norek, ...(ke === 2 ? { ke: 2 } : {}) })) as BankCheckRes | undefined;
    setChecking(false);
    if (r) setCheck(r);
  };
  const ok = check?.status === 'cocok' || check?.status === 'tidak_dicek';
  return { ke, bank, setBank, norek, ketik, others, otherCode, setOtherCode, bankName, bankCode, ready, check, checking, runCheck, ok };
}
type Rekening = ReturnType<typeof useRekening>;

/** Bank choice and the number typed on the keypad; with two accounts, tapping a block makes it the keypad's target. */
function RekeningIsian({ r, aktif, onPilih, judul }: { r: Rekening; aktif?: boolean; onPilih?: () => void; judul?: ReactNode }) {
  return (
    <div className={`tb-rek-blok${judul ? ' dua' : ''}${aktif ? ' aktif' : ''}`} onClick={onPilih}>
      {judul}
      <div className={judul ? 'tb-rek-baris' : 'tb-rek-satu'}>
        <select className="in" value={r.bank} onChange={(e) => r.setBank(e.target.value)} onFocus={onPilih} aria-label={`Bank rekening ${r.ke}`}>
          <option value="">Pilih bank…</option>
          {BANK_OPTIONS.map((b) => (
            <option key={b}>{b}</option>
          ))}
        </select>
        {r.bank === 'Lainnya' && !!r.others?.length && (
          <select className="in" value={r.otherCode} onChange={(e) => r.setOtherCode(e.target.value)} onFocus={onPilih} aria-label={`Bank lain rekening ${r.ke}`}>
            <option value="">Pilih bank lain…</option>
            {r.others.map((b) => (
              <option key={b.code} value={b.code}>
                {b.name}
              </option>
            ))}
          </select>
        )}
        <div className={`in tb-norek ${r.norek ? 'isi' : ''}${aktif ? ' fokus' : ''}`}>{r.norek || (judul ? 'Isi nomor rekening' : 'Nomor rekening')}</div>
      </div>
      {(!r.check || r.check.status === 'tidak_cocok') && (
        <button
          className="btn ghost block"
          disabled={!r.ready || r.checking}
          onClick={(e) => {
            e.stopPropagation();
            void r.runCheck();
          }}
        >
          {r.checking ? 'Mengecek rekening ke bank… (maks. ±25 detik)' : r.check ? 'Cek ulang rekening' : 'Cek rekening'}
        </button>
      )}
      {r.check?.status === 'cocok' && (
        <div className="bank-check ok">✓ Rekening terverifikasi — pemilik {r.check.namaBank ? <b>{r.check.namaBank}</b> : 'rekening'} cocok dengan nama di KTP.</div>
      )}
      {r.check?.status === 'tidak_cocok' && <div className="bank-check bad">✕ {r.check.pesan}</div>}
      {r.check?.status === 'tidak_dicek' && (
        <div className="bank-check warn">Rekening belum bisa dicek otomatis saat ini. Petugas keuangan akan memastikan nama pemilik rekening sebelum mentransfer.</div>
      )}
    </div>
  );
}

function Review({ tx: txAsli, post, token }: { tx: Transaction; post: (p: string, b: unknown) => Promise<unknown> | void; token: string }) {
  // Jual under BATAS_TUNAI: cash only, the transfer option does not show
  const hanyaTunai = jualHanyaTunai(txAsli);
  const [pilihMetode, setMetode] = useState<'transfer' | 'tunai'>('transfer');
  const metode = hanyaTunai ? 'tunai' : pilihMetode;
  const r1 = useRekening(token, post, 1);
  // the bank being chosen decides the admin fee (transfer to a non-BCA account under Rp20 juta), shown before signing
  const tx: Transaction = { ...txAsli, bank: metode === 'transfer' && r1.bankName ? { bank: r1.bankName, bankCode: r1.bankCode, norek: r1.norek, atasNama: txAsli.customer.nama } : null };
  const total = totalTx(tx, 'final');
  const tunaiMati = lewatBatasTunai(totalTx({ ...txAsli, bank: null }, 'final')); // cash carries no bank fee
  const rekeningSiap = metode === 'tunai' || (r1.ready && r1.ok);
  const rekeningBelumDicek = metode === 'transfer' && !rekeningSiap && r1.ready;
  const [sig, setSig] = useState<string | null>(null);
  const [setuju, setSetuju] = useState(false);
  const [busy, setBusy] = useState(false);
  const pernyataan = pernyataanPersetujuan(tx.documents.find((d) => d.kind === 'kepemilikan')?.no ?? null, metode, false);
  return (
    <>
      <h1 className="tb-judul">Surat persetujuan transaksi</h1>
      <div className="tb-grid kanan">
        <section className="card tb-surat">
          <div className="tb-dana">
            <small>Dana yang Anda terima</small>
            <b>{rupiah(total)}</b>
            <span>
              {tx.items.length} barang · berat bersih {gram(totalBersih(tx, 'final'))} · {terbilang(total)} rupiah
            </span>
            {potonganTx(tx) > 0 && (
              <span>
                Nilai emas {rupiah(nilaiEmasTx(tx, 'final'))}
                {potonganMeterai(tx) > 0 && <> − biaya materai {rupiah(potonganMeterai(tx))}</>}
                {potonganTransfer(tx) > 0 && <> − biaya admin transfer {rupiah(potonganTransfer(tx))}</>}
              </span>
            )}
            {meteraiMilikPribadi(tx) && <span>Materai milik pribadi: tanpa biaya materai</span>}
          </div>
          <hr />
          <table className="items tb-ringkas">
            <thead>
              <tr>
                <th>Barang</th>
                <th className="num">Berat bersih</th>
                <th className="num">Kadar</th>
                <th className="num">Nilai</th>
              </tr>
            </thead>
            <tbody>
              {tx.items.map((it) => (
                <tr key={it.id}>
                  <td>
                    {it.no}. {it.jenis}, {it.nama}
                  </td>
                  <td className="num">{gram(beratBersih(finalPhase(it)))}</td>
                  <td className="num">{persen(kadarAcuan(finalPhase(it)))}</td>
                  <td className="num">{rupiah(nilaiEmasTx({ ...tx, items: [it] }, 'final'))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ol className="tb-daftar">
            {pernyataan.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ol>
          <Centang checked={setuju} onChange={setSetuju}>
            Saya sudah membaca dan menyetujui isi surat ini
          </Centang>
          <hr />
          <div className="sapa-isian">
            <label>Tanda tangan Anda</label>
            <SignaturePad onChange={setSig} />
          </div>
          <button
            className="btn block"
            disabled={busy || !rekeningSiap || !sig || !setuju}
            onClick={async () => {
              setBusy(true);
              await post('finalize', {
                metode,
                bank: r1.bankName,
                bankCode: r1.bankCode,
                norek: r1.norek,
                signature: sig,
                setuju,
              });
              setBusy(false);
            }}
          >
            Selanjutnya
          </button>
          {rekeningBelumDicek && (
            <p className="tb-catatan center">
              Tekan “Cek rekening” dulu — rekening harus atas nama Anda sendiri.
            </p>
          )}
        </section>
        <section className="card tb-rekening">
          <h2>Cara menerima dana</h2>
          <div className="tb-metode">
            {!hanyaTunai && (
              <button type="button" className={metode === 'transfer' ? 'on' : ''} onClick={() => setMetode('transfer')}>
                <span className="ms" aria-hidden>account_balance</span> Transfer bank
              </button>
            )}
            <button type="button" className={metode === 'tunai' ? 'on' : ''} disabled={tunaiMati} onClick={() => setMetode('tunai')}>
              <span className="ms" aria-hidden>payments</span> Tunai
            </button>
          </div>
          {metode === 'tunai' ? (
            <p className="tb-info">
              <span className="ms" aria-hidden>info</span>
              <span>
                Uang tunai <b>{rupiah(total)}</b> diserahkan petugas di counter ini setelah divalidasi Head Store. Hitung bersama petugas saat menerimanya.
              </span>
            </p>
          ) : (
            <>
              <p className="tb-info">
                <span className="ms" aria-hidden>info</span>
                <span>
                  Nama pemilik rekening harus sama dengan nama Anda: <b>{tx.customer.nama}</b>.
                </span>
              </p>
              <RekeningIsian r={r1} />
              <div className="tb-keypad">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clr', '0', 'del'].map((k) => (
                  <button
                    type="button"
                    key={k}
                    onClick={() => r1.ketik(k)}
                    aria-label={k === 'del' ? 'Hapus satu angka' : k === 'clr' ? 'Hapus semua' : k}
                  >
                    {k === 'del' ? <span className="ms" aria-hidden>backspace</span> : k === 'clr' ? 'Hapus' : k}
                  </button>
                ))}
              </div>
            </>
          )}
          <BatasTunai total={total} tunai={metode === 'tunai'} />
          {metode === 'transfer' && nilaiEmasTx(tx, 'final') < BATAS_BIAYA_TRANSFER && !!tx.biayaTransfer && (
            <div className="batas-tunai" role="note">
              <span className="ms" aria-hidden>
                account_balance
              </span>
              <div>
                Transfer ke rekening <b>selain BCA</b> untuk transaksi di bawah {rupiah(BATAS_BIAYA_TRANSFER)} dikenai biaya admin bank{' '}
                <b>{rupiah(tx.biayaTransfer)}</b> (blu dan BCA Syariah <b>{rupiah(biayaTransferBank(tx.biayaTransfer, 'blu'))}</b>), dipotong dari
                dana yang Anda terima.
              </div>
            </div>
          )}
        </section>
      </div>
    </>
  );
}

/** Cek Emas finished: rating on the left, the report (QR) on the right; the item table underneath. */
function CekSelesai({ tx, post }: { tx: Transaction; post: (p: string, b: unknown) => Promise<unknown> | void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {open && <DocViewer url={tx.hasilUrl!} title="Hasil Cek Emas" onClose={() => setOpen(false)} />}
      <h1 className="tb-judul">Hasil pemeriksaan emas Anda</h1>
      <div className="tb-grid kiri">
        <div className="tb-kolom">
          <RatingCard tx={tx} post={post} sapa />
          <UlasanGoogle tx={tx} />
        </div>
        <section className="card">
          <h2>Laporan pemeriksaan</h2>
          <p className="tb-sub">
            {tx.waSentAt ? 'Laporan pemeriksaan sudah dikirim ke WhatsApp Anda' : 'Laporan pemeriksaan dikirim ke WhatsApp Anda'}
            {tx.customer.hp ? ` (${tx.customer.hp.replace(/\d(?=\d{4})/g, '•')})` : ''}. Anda juga dapat memindai kode QR di bawah ini untuk melihat laporan lengkap, termasuk hasil uji XRF.
          </p>
          <hr />
          <div className="tb-qr-daftar">
            <button type="button" className="tb-qr" onClick={() => setOpen(true)}>
              <Qr value={location.origin + tx.hasilUrl} size={96} />
              <span>Laporan pemeriksaan</span>
            </button>
          </div>
        </section>
      </div>
      <h2 className="tb-judul2">Rincian pemeriksaan</h2>
      <RincianTabel tx={tx} phase="awal" />
    </>
  );
}

/** Step 6 (jual): signed — the Head Store checks the transaction before the money is paid. */
/**
 * Seconds the details (total, CS rating, Google review QR) show first, and again after the customer taps the
 * graphic; the graphics then start by themselves (no button). Just rated: a little more time to scan the Google
 * review QR.
 */
const TUNGGU_DETAIL_AWAL = 15;
const TUNGGU_DETAIL_SETELAH_NILAI = 20;
const TUNGGU_DETAIL_SENTUH = 30;

/**
 * Waiting for the Head Store: the details first (total, rating), then the graphics uploaded by admin pusat
 * (Pengaturan → Materi grafis layar tunggu) full screen, one after another. A tap shows the details again for a while.
 * Without graphics: the details only.
 */
function LayarTunggu({ tx, post, token }: { tx: Transaction; post: (p: string, b: unknown) => Promise<unknown> | void; token: string }) {
  const [materi, setMateri] = useState<Promo[]>([]);
  const [i, setI] = useState(0);
  const [detailSampai, setDetailSampai] = useState(() => Date.now() + TUNGGU_DETAIL_AWAL * 1000);
  const [, setDetik] = useState(0);
  // the customer just rated the CS: time to scan the Google review QR before the graphics start
  const dinilai = !!tx.rating;
  const dinilaiAwal = useRef(dinilai);
  useEffect(() => {
    if (!dinilai || dinilaiAwal.current) return;
    dinilaiAwal.current = true;
    setDetailSampai(Date.now() + TUNGGU_DETAIL_SETELAH_NILAI * 1000);
  }, [dinilai]);
  useEffect(() => {
    api<Promo[]>(`/api/display/${encodeURIComponent(token)}/promo?tempat=tunggu`, { auth: false }).then(
      (p) => {
        const list = Array.isArray(p) ? p : [];
        for (const m of list) new Image().src = m.gambarUrl; // no blank screen between graphics
        setMateri(list);
      },
      () => setMateri([]),
    );
  }, [token, tx.id]);
  const detail = !materi.length || Date.now() < detailSampai;
  useEffect(() => {
    if (!detail) return;
    const t = window.setTimeout(() => setDetik((n) => n + 1), Math.max(200, detailSampai - Date.now()));
    return () => clearTimeout(t);
  }, [detail, detailSampai]);
  const m = materi.length ? materi[i % materi.length] : null;
  useEffect(() => {
    if (detail || !m) return;
    const t = window.setTimeout(() => setI((n) => n + 1), m.durasi * 1000);
    return () => clearTimeout(t);
  }, [detail, i, m?.id]);
  if (detail || !m) return <Dana tx={tx} post={post} />;
  return (
    <div className="layar-tunggu" onClick={() => setDetailSampai(Date.now() + TUNGGU_DETAIL_SENTUH * 1000)} role="button" aria-label="Lihat detail transaksi">
      <img key={m.id} src={m.gambarUrl} alt={m.judul} />
      {m.tautan && (
        <div className="layar-tunggu-qr">
          <Qr value={m.tautan} size={110} />
        </div>
      )}
      <div className="layar-tunggu-bar">
        <span className="ms" aria-hidden>
          hourglass_top
        </span>
        <div>
          <b>{tx.status === 'menunggu_validasi' || tx.step === 'headstore' ? 'Transaksi Anda sedang divalidasi Head Store' : tx.bank ? 'Dana sedang dikirim ke rekening Anda' : 'Petugas menyiapkan uang tunai Anda'}</b>
          <div>{rupiah(totalTx(tx, 'final'))} · sentuh layar untuk melihat detail</div>
        </div>
        {materi.length > 1 && (
          <div className="layar-tunggu-titik">
            {materi.map((x, n) => (
              <i key={x.id} className={n === i % materi.length ? 'on' : ''} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

const waktuId = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '–');

/** "Konfirmasi penerimaan dana" (jual): waiting for the Head Store, then the transfer / cash. */
function Dana({ tx, post }: { tx: Transaction; post: (p: string, b: unknown) => Promise<unknown> | void }) {
  const bagi = jumlahSplit(totalTx(tx, 'final'), tx.split);
  const validasi = tx.status === 'menunggu_validasi' || tx.step === 'headstore';
  const hp = tx.customer.hp ? `nomor ${tx.customer.hp.replace(/\d(?=\d{4})/g, '•')}` : 'WhatsApp Anda';
  return (
    <>
      <h1 className="tb-judul">Konfirmasi penerimaan dana</h1>
      <div className="tb-grid sama">
        <div className="tb-kolom">
          <section className="card">
            <h2>Detail transaksi</h2>
            <Baris
              rows={[
                ['Jumlah', <b className="tb-jumlah">{rupiah(totalTx(tx, 'final'))}</b>],
                ...(tx.bank && tx.bank2 && bagi
                  ? ([
                      ['Rekening 1', <>{rupiah(bagi[0])} · {tx.bank.bank} {tx.bank.norek}</>],
                      ['Rekening 2', <>{rupiah(bagi[1])} · {tx.bank2.bank} {tx.bank2.norek}</>],
                      ['Rekening penerima', tx.bank2.atasNama === tx.bank.atasNama ? tx.bank.atasNama : `${tx.bank.atasNama} · ${tx.bank2.atasNama} (${tx.bank2.hubungan ?? ''})`],
                    ] as [string, ReactNode][])
                  : tx.bank
                  ? ([
                      ['Bank tujuan', tx.bank.bank],
                      ['Nomor rekening', tx.bank.norek],
                      ['Rekening penerima', tx.bank.atasNama],
                    ] as [string, ReactNode][])
                  : ([
                      ['Metode', 'Tunai di counter'],
                      ['Penerima', tx.customer.nama],
                    ] as [string, ReactNode][])),
                ['Waktu', waktuId(tx.approvedAt ?? tx.createdAt)],
                ['No. referensi', tx.no],
              ]}
            />
          </section>
          {/* while waiting, not at the end: after the Head Store approves a transfer the customer may already leave */}
          <UlasanGoogle tx={tx} />
        </div>
        <div className="tb-kolom">
          <section className="card tb-status">
            <h2>Tanda terima dana</h2>
            <div className="tb-status-isi">
              <span className="tb-putar" aria-hidden />
              <b>{validasi ? 'Transaksi sedang divalidasi' : tx.bank ? (tx.bank2 ? 'Dana sedang dikirim ke 2 rekening' : 'Dana sedang dikirim') : 'Petugas menyiapkan uang tunai'}</b>
              <span>
                {validasi
                  ? 'Head Store sedang memeriksa transaksi Anda. Mohon tunggu sebentar di counter.'
                  : tx.bank
                    ? `Kami mengirim pemberitahuan ke ${hp} setelah dana ditransfer. Anda boleh meninggalkan counter.`
                    : 'Uang tunai dihitung dan diserahkan kepada Anda di counter.'}
              </span>
            </div>
          </section>
          <RatingCard tx={tx} post={post} />
        </div>
      </div>
    </>
  );
}

/**
 * Rating of the CS: opens the service survey (the questions of the Google Form "Survey Layanan Customer Service";
 * "Dilayani oleh" is not asked, the CS is known from the transaction).
 */
function RatingCard({ tx, post, sapa }: { tx: Transaction; post: (p: string, b: unknown) => Promise<unknown> | void; sapa?: boolean }) {
  const [buka, setBuka] = useState(false);
  const depan = tx.customer.nama.split(' ')[0].toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
  const tanya = `Bagaimana pelayanan ${tx.staff.nama}?`;
  const dinilai = tx.rating != null;
  useEffect(() => {
    if (dinilai) setBuka(false);
  }, [dinilai]);
  return (
    <section className="card tb-nilai">
      {sapa ? (
        <div>
          <h2>Terima kasih, {depan}</h2>
          <p className="tb-sub">{tanya}</p>
        </div>
      ) : (
        <h2>{tanya}</h2>
      )}
      {dinilai ? (
        <p className="tb-ok">
          <span className="ms" aria-hidden>check_circle</span> Terima kasih atas penilaian Anda.
        </p>
      ) : (
        <>
          <p className="tb-sub">Bantu kami menjadi lebih baik untuk melayani Anda. Survei ini hanya 6 pertanyaan.</p>
          <button className="btn block" onClick={() => setBuka(true)}>
            Isi survei layanan
          </button>
        </>
      )}
      {buka && !dinilai && <SurveiLaman tx={tx} post={post} onTutup={() => setBuka(false)} />}
    </section>
  );
}

type JawabanSurvei = Partial<Omit<SurveiLayanan, 'kritik'>> & { kritik: string };

/** Full-screen survey page on the customer tablet. */
function SurveiLaman({ tx, post, onTutup }: { tx: Transaction; post: (p: string, b: unknown) => Promise<unknown> | void; onTutup: () => void }) {
  const [j, setJ] = useState<JawabanSurvei>({ kritik: '' });
  const [kirim, setKirim] = useState(false);
  const lengkap = SURVEI_PERTANYAAN.every((p) => j[p.key] != null) && !!j.kritik.trim();
  const set = (k: keyof JawabanSurvei, v: unknown) => setJ((x) => ({ ...x, [k]: v }));
  return createPortal(
    <div className="survei" role="dialog" aria-label="Survei layanan">
      <div className="survei-isi">
        <header className="survei-kepala">
          <div>
            <h1>Survei layanan Customer Service</h1>
            <p>
              Raja Emas Indonesia cabang {namaCabang(tx.branch.nama)} · dilayani oleh <b>{tx.staff.nama}</b>
            </p>
          </div>
          <button type="button" className="btn ghost" onClick={onTutup}>
            Nanti saja
          </button>
        </header>
        <ol className="survei-daftar">
          <li>
            <span className="survei-tanya">Nama lengkap</span>
            <span className="survei-nama">{tx.customer.nama}</span>
          </li>
          {SURVEI_PERTANYAAN.map((p) => (
            <li key={p.key}>
              <span className="survei-tanya">
                {p.tanya} <i aria-hidden>*</i>
              </span>
              <div className="survei-pilih" role="radiogroup" aria-label={p.tanya}>
                {(p.jenis === 'yatidak'
                  ? ([
                      ['ya', 'Ya'],
                      ['tidak', 'Tidak'],
                    ] as [unknown, string][])
                  : p.pilihan.map((l, n) => [5 - n, l] as [unknown, string])
                ).map(([v, l]) => (
                  <button key={l} type="button" role="radio" aria-checked={j[p.key] === v} className={j[p.key] === v ? 'on' : ''} onClick={() => set(p.key, v)}>
                    {l}
                  </button>
                ))}
              </div>
            </li>
          ))}
          <li>
            <label className="survei-tanya" htmlFor="survei-kritik">
              {SURVEI_KRITIK} <i aria-hidden>*</i>
            </label>
            <textarea id="survei-kritik" className="in" rows={3} placeholder="Tulis kritik dan saran Anda" value={j.kritik} onChange={(e) => set('kritik', e.target.value)} />
          </li>
        </ol>
        <button
          className="btn block"
          disabled={!lengkap || kirim}
          onClick={async () => {
            setKirim(true);
            await post('rating', { survei: j });
            setKirim(false);
          }}
        >
          {kirim ? 'Mengirim…' : 'Kirim survei'}
        </button>
      </div>
    </div>,
    document.body,
  );
}

/** QR to the branch's Google review page (or its Maps page). */
function UlasanGoogle({ tx }: { tx: Transaction }) {
  const url = tx.branch.googleReviewUrl || tx.branch.mapsUrl;
  if (!url) return null;
  return (
    <section className="card tb-ulasan">
      <Qr value={url} size={72} />
      <div>
        <b>Puas dengan pelayanan kami?</b>
        <span>{tx.branch.googleReviewUrl ? 'Pindai untuk memberi ulasan di Google Maps.' : 'Pindai untuk membuka toko kami di Google Maps, lalu beri ulasan.'}</span>
      </div>
    </section>
  );
}

/** Every document of a finished transaction, opened right on the tablet (no QR scan needed). */
function DocViewer({ url, title, onClose }: { url: string; title: string; onClose: () => void }) {
  return (
    <div className="docviewer" role="dialog" aria-label={title}>
      <div className="docviewer-bar">
        <b>{title}</b>
        <button className="btn gold" onClick={onClose}>
          Tutup
        </button>
      </div>
      {/\/pdf(\?|$)/.test(url) ? (
        // a PDF (the XRF report): drawn page by page, Android WebViews do not show PDFs in a frame
        <div className="docviewer-pdf">
          <PdfHalaman url={url} gagal={() => window.open(url, '_blank')} />
        </div>
      ) : (
        <iframe src={url} title={title} />
      )}
    </div>
  );
}

interface Promo {
  id: string;
  judul: string;
  teks: string | null;
  gambarUrl: string;
  tautan: string | null;
  durasi: number;
}

/** After a finished transaction: the active promos (admin pusat, Pengaturan) once, then the thank-you page with Maps. */
function PromoLaluSelesai({ tx, token, post }: { tx: Transaction; token: string; post: (p: string, b: unknown) => Promise<unknown> | void }) {
  const kunci = `promo-dilihat-${tx.id}`;
  const [promo, setPromo] = useState<Promo[] | null>(() => (sessionStorage.getItem(kunci) ? [] : null));
  const [i, setI] = useState(0);
  useEffect(() => {
    if (promo) return;
    api<Promo[]>(`/api/display/${encodeURIComponent(token)}/promo`, { auth: false }).then(
      (p) => setPromo(Array.isArray(p) ? p : []),
      () => setPromo([]),
    );
  }, [token, tx.id]);
  const p = promo?.[i];
  const lanjut = () => {
    if (promo && i + 1 < promo.length) setI(i + 1);
    else {
      sessionStorage.setItem(kunci, '1');
      setPromo([]);
    }
  };
  useEffect(() => {
    if (!p) return;
    const t = window.setTimeout(lanjut, p.durasi * 1000);
    return () => clearTimeout(t);
  }, [p?.id]);
  if (promo === null) return null;
  if (!p) return <Finished tx={tx} post={post} />;
  return (
    <div className="promo-layar" key={p.id}>
      <div className="promo-gambar">
        <img src={p.gambarUrl} alt={p.judul} />
      </div>
      <div className="promo-info">
        <div className="eyebrow">Promo Raja Emas</div>
        <h2>{p.judul}</h2>
        {p.teks && <p className="muted">{p.teks}</p>}
        {p.tautan && (
          <div className="promo-qr">
            <Qr value={p.tautan} size={120} />
            <span className="muted">Pindai untuk info lengkap</span>
          </div>
        )}
        <div className="promo-bar">
          <span style={{ animationDuration: `${p.durasi}s` }} />
        </div>
        <button className="btn ghost" onClick={lanjut}>
          {promo.length > 1 ? `Lanjut (${i + 1}/${promo.length})` : 'Lanjut'}
          <span className="ms" aria-hidden>
            arrow_forward
          </span>
        </button>
      </div>
    </div>
  );
}

function Finished({ tx, post }: { tx: Transaction; post: (p: string, b: unknown) => Promise<unknown> | void }) {
  const [open, setOpen] = useState<{ url: string; title: string } | null>(null);
  // PO paid, the bars come later: the order receipt and the order letter
  const poMenunggu = tx.jenis === 'beli' && !!tx.po && tx.status === 'dibayar';
  const docs = [
    ...(tx.notaUrl ? [{ url: tx.notaUrl, title: poMenunggu ? 'Bukti pemesanan' : 'Nota' }] : []),
    ...tx.documents.map((d) => ({ url: d.url, title: tx.po && d.kind === 'pembelian' ? 'Surat pemesanan' : DOC_SHORT[d.kind] })),
    ...(tx.paidProofUrl ? [{ url: tx.paidProofUrl, title: tx.paidProof2Url ? 'Bukti transfer 1' : 'Bukti transfer' }] : []),
    ...(tx.paidProof2Url ? [{ url: tx.paidProof2Url, title: 'Bukti transfer 2' }] : []),
    ...tx.items.filter((it) => it.reportUrl).map((it) => ({ url: laporanPdfUrl(it.reportUrl!), title: tx.items.length > 1 ? `Laporan XRF · Barang ${it.no}` : 'Laporan XRF' })),
  ];
  const hp = tx.customer.hp ? ` (${tx.customer.hp.replace(/\d(?=\d{4})/g, '•')})` : '';
  return (
    <>
      {open && <DocViewer url={open.url} title={open.title} onClose={() => setOpen(null)} />}
      <h1 className="tb-judul">{poMenunggu ? 'Pesanan tercatat' : tx.jenis === 'beli' ? 'Pembelian selesai' : 'Penjualan selesai'}</h1>
      <div className="tb-grid kiri">
        <div className="tb-kolom">
          <RatingCard tx={tx} post={post} sapa />
          <UlasanGoogle tx={tx} />
        </div>
        <section className="card">
          <h2>Dokumen transaksi</h2>
          <p className="tb-sub">
            {poMenunggu
              ? `Pesanan ${tx.beli.length} keping logam mulia (${rupiah(totalTx(tx, 'final'))}) sudah lunas. Perkiraan tiba ${tanggalPanjang(tx.po!.estimasi)}; kami kabari lewat WhatsApp saat barang siap diambil di ${tx.branch.nama}. Bawa identitas yang sama saat mengambil. Pesanan yang sudah dibayar tidak dapat dibatalkan.`
              : tx.jenis === 'beli'
              ? `${tx.beli.length} keping logam mulia (${rupiah(totalTx(tx, 'final'))}) sudah Anda terima.`
              : `Dana ${rupiah(totalTx(tx, 'final'))} sudah ${tx.bank ? `ditransfer ke ${tx.bank.bank} •••${tx.bank.norek.slice(-4)}${tx.bank2 ? ` dan ${tx.bank2.bank} •••${tx.bank2.norek.slice(-4)}` : ''}` : 'dibayarkan tunai'}.`}{' '}
            {tx.waSentAt ? `Seluruh dokumen transaksi sudah dikirim ke WhatsApp Anda${hp}. ` : ''}Anda juga dapat memindai kode QR di bawah ini, atau mengetuknya untuk membaca di sini.
          </p>
          <hr />
          <div className="tb-qr-daftar">
            {docs.map((d) => (
              <button type="button" className="tb-qr" key={d.url} onClick={() => setOpen(d)}>
                <Qr value={location.origin + d.url} size={96} />
                <span>{d.title}</span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}

/** Cancelled: what goes back to the customer, and the rating. */
function Dibatalkan({ tx, post }: { tx: Transaction; post: (p: string, b: unknown) => Promise<unknown> | void }) {
  const beli = tx.jenis === 'beli';
  return (
    <>
      <h1 className="tb-judul">{tx.jenis === 'cek' ? 'Pemeriksaan dibatalkan' : 'Transaksi dibatalkan'}</h1>
      <div className="tb-grid kanan">
        <section className="card">
          <h2>{beli ? 'Terima kasih sudah berkunjung' : 'Barang yang dikembalikan'}</h2>
          {beli || !tx.items.length ? (
            <p className="tb-sub">{beli ? 'Kami tunggu kedatangan Anda kembali.' : 'Emas Anda dikembalikan utuh oleh petugas.'}</p>
          ) : (
            <ul className="tb-kembali">
              {tx.items.map((it) => (
                <li key={it.id}>
                  <span>
                    {it.nama} · {it.jenis}
                  </span>
                  <span>{it.awal.berat != null ? gram(it.awal.berat) : '–'}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <RatingCard tx={tx} post={post} />
      </div>
    </>
  );
}
