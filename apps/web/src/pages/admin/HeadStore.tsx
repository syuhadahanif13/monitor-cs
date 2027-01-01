// Head Store: checks every transaction of the branch before money moves.
// Jual: after the customer signed the agreement (BAST) and the CS signed the nota. Validasi → Finance (transfer) or
// CS (cash) pays; the customer's tablet says the money is on its way.
// Beli: after the CS recorded the buyer's payment. Validasi → Finance verifies the money came in (transfer), then the
// bars are handed over; paid in cash, the Head Store's validation is enough (no Finance). Kirim ke CS → the CS fixes the data (jual) or records the payment again (beli). Tolak (jual) → batal.
import { useEffect, useState, type ReactNode } from 'react';
import { DaftarPembayaran } from '../../components/BuktiBagian';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { BERKAS_LABEL, beliPerluFinance, labelKepemilikan, type JenisBerkas, finalPhase, identitas, jumlahSplit, rincianBayar, rupiah, totalTx, type MetodeBayar, type Transaction, type TxStatus } from '@rajaemas/shared';
import { api, getToken, tautanFile } from '../../api';
import { ItemTable, RekeningBadge, TopBar, namaCabang, useJudul, useToast } from '../../components/ui';
import BranchSwitch from '../../components/BranchSwitch';
import MeteraiInfo from '../../components/Meterai';
import { SignaturePad } from '../../components/SignaturePad';
import AdminLinks from './AdminLinks';
import { ChatTombol } from '../../components/Chat';
import LmKonfirmasi from '../../components/LmKonfirmasi';
import { bukaBerkas } from '../../components/BerkasWajib';
import RevisiInfo from '../../components/RevisiInfo';
import { pollSaatTerlihat } from '../../poll';

const tgl = (iso: string) =>
  new Date(iso).toLocaleString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const lalu = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  return m < 1 ? 'baru saja' : m < 60 ? `${m} menit lalu` : m < 1440 ? `${Math.floor(m / 60)} jam lalu` : tgl(iso);
};

/** Detail for the Head Store: the transaction, plus who rejected it and why (rejected ones). */
type HsTx = Transaction & { penolakan: { alasan: string | null; oleh: string | null; at: string } | null };

interface Row {
  id: string;
  no: string;
  jenis: Transaction['jenis'];
  status: TxStatus;
  total: number;
  bank: Transaction['bank'];
  pembayaran: { metode: MetodeBayar; bagian?: unknown[] | null } | null;
  demo: boolean;
  created_at: string;
  signed_at: string | null;
  masuk_diajukan_at: string | null;
  hs_validated_at: string | null;
  nama: string;
  n_item: number;
  /** PO (pre-order) beli: cash is settled by this validation alone */
  po?: boolean;
  revisi_ke: 'headstore' | 'cs' | null;
}
interface Data {
  tab: string;
  perlu: { n: number; total: number };
  rows: Row[];
}
const TABS = [
  { key: 'perlu', label: 'Perlu validasi' },
  { key: 'divalidasi', label: 'Divalidasi' },
  { key: 'ditolak', label: 'Ditolak' },
];

const Jenis = ({ beli, besar }: { beli: boolean; besar?: boolean }) => <span className={`hsv-jenis ${beli ? 'beli' : ''} ${besar ? 'besar' : ''}`}>{beli ? 'Beli' : 'Jual'}</span>;

export default function HeadStore() {
  useJudul('Validasi · Raja Emas');
  const nav = useNavigate();
  const [me, setMe] = useState<{ staff: { nama: string; role: string }; branch: { nama: string } } | null>(null);
  const [tab, setTab] = useState('perlu');
  const [query, setQuery] = useState('');
  const [demo, setDemo] = useState(false);
  const [data, setData] = useState<Data | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [toast, showToast] = useToast();

  const load = () =>
    api<Data>(`/api/headstore/tx?tab=${tab}&q=${encodeURIComponent(query)}&demo=${demo ? 1 : 0}`).then(setData, (e) => showToast(e.message));
  useEffect(() => {
    if (!getToken()) {
      nav('/admin/login?next=/headstore');
      return;
    }
    api('/api/me').then(setMe, () => nav('/admin/login?next=/headstore'));
  }, []);
  useEffect(() => {
    load();
    // new signatures and payments arrive while the page is open: once a minute, only while the tab is visible
    return pollSaatTerlihat(load, 60_000);
  }, [tab, query, demo]);
  useEffect(() => {
    // keep a selection only while it is still in the list; else open the first one
    if (data && !data.rows.some((r) => r.id === sel)) setSel(data.rows[0]?.id ?? null);
  }, [data]);

  return (
    <>
      <TopBar
        where={me && <BranchSwitch role={me.staff.role} nama={namaCabang(me.branch.nama)} />}
        right={<AdminLinks role={me?.staff.role} nama={me?.staff.nama} />}
      />
      <div className="page hsv">
        <div className="hsv-judul">
          <h1>Validasi transaksi</h1>
          {data && (
            <span className="hsv-ringkas" role="status">
              <span className="ms" aria-hidden>
                info
              </span>
              {data.perlu.n ? (
                <span>
                  {data.perlu.n} menunggu validasi · <b>{rupiah(data.perlu.total)}</b>
                </span>
              ) : (
                <span>Tidak ada yang menunggu validasi</span>
              )}
            </span>
          )}
        </div>

        <LmKonfirmasi onPesan={showToast} />

        <div className="hsv-grid">
          <section className="hsv-kartu hsv-antrian" aria-label="Antrian validasi">
            <div className="hsv-tab" role="tablist">
              {TABS.map((t) => (
                <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'on' : ''} onClick={() => setTab(t.key)}>
                  {t.label}
                  {t.key === 'perlu' && data ? <span> ({data.perlu.n})</span> : null}
                </button>
              ))}
            </div>
            <div className="hsv-cari">
              <span className="ms" aria-hidden>
                search
              </span>
              <input placeholder="Cari no. transaksi atau nama" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Cari transaksi" />
            </div>
            {tab !== 'perlu' && (
              <label className="hsv-demo">
                <input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /> tampilkan demo
              </label>
            )}
            <div className="hsv-daftar">
              {!data ? (
                <p className="hsv-kosong">Memuat…</p>
              ) : !data.rows.length ? (
                <p className="hsv-kosong">{query ? 'Tidak ada transaksi yang cocok.' : tab === 'perlu' ? 'Tidak ada transaksi yang menunggu validasi.' : 'Belum ada transaksi.'}</p>
              ) : (
                data.rows.map((r) => (
                  <button key={r.id} type="button" className={`hsv-baris ${sel === r.id ? 'sel' : ''}`} onClick={() => setSel(r.id)} aria-current={sel === r.id}>
                    <span className="hsv-baris-atas">
                      <b>{r.nama}</b>
                      <b>{rupiah(r.total)}</b>
                    </span>
                    <span className="hsv-baris-bawah">
                      <Jenis beli={r.jenis === 'beli'} />
                      <span className="grow">
                        {r.pembayaran?.metode === 'tunai' ? 'Tunai' : r.pembayaran?.metode === 'campuran' ? 'Transfer + tunai' : r.pembayaran?.metode === 'bagi' ? 'Split' : 'Transfer'} · {tgl(r.masuk_diajukan_at ?? r.signed_at ?? r.created_at)}
                      </span>
                      {r.po && <span className="hsv-tag info">PO</span>}
                      {r.pembayaran?.metode === 'bagi' && !!r.pembayaran.bagian?.length && <span className="hsv-tag info">{r.pembayaran.bagian.length} pembayaran</span>}
                      {r.revisi_ke && <span className="hsv-tag info">{r.revisi_ke === 'cs' ? 'Revisi di CS' : 'Perlu revisi'}</span>}
                      {r.demo && <span className="hsv-tag">Demo</span>}
                    </span>
                  </button>
                ))
              )}
            </div>
          </section>
          <section className="hsv-kartu hsv-detail" aria-label="Detail transaksi">
            {sel ? (
              <Detail key={sel} id={sel} onDone={(msg) => (showToast(msg), load())} onError={(m) => showToast(m)} />
            ) : (
              <p className="hsv-kosong tengah">{data ? 'Pilih transaksi di antrian.' : 'Memuat…'}</p>
            )}
          </section>
        </div>
      </div>
      {toast}
    </>
  );
}

type Dialog = null | 'validasi' | 'kirim' | 'tolak' | 'tarik' | 'invalidasi';

function Detail({ id, onDone, onError }: { id: string; onDone: (msg: string) => void; onError: (msg: string) => void }) {
  const nav = useNavigate();
  const [tx, setTx] = useState<HsTx | null>(null);
  const [tabIsi, setTabIsi] = useState<'barang' | 'pelanggan' | 'dokumen'>('barang');
  const [dlg, setDlg] = useState<Dialog>(null);
  const [catatan, setCatatan] = useState('');
  const [alasan, setAlasan] = useState('');
  const [ttd, setTtd] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const muat = () => void api<HsTx>(`/api/headstore/tx/${id}`).then(setTx, (e) => onError(e.message));
  useEffect(muat, [id]);
  if (!tx) return <p className="hsv-kosong tengah">Memuat…</p>;

  const beli = tx.jenis === 'beli';
  const total = beli ? tx.beli.reduce((s, b) => s + b.harga, 0) : totalTx(tx, 'final');
  const tunai = tx.pembayaran?.metode === 'tunai';
  // split payment (beli): part cash (photo = paidProof2Url), the rest by transfer (proof = paidProofUrl)
  const campuran = beli && tx.pembayaran?.metode === 'campuran';
  const rinci = rincianBayar(tx.pembayaran, total);
  const idn = identitas(tx.customer);
  // beli paid in cash only: the Head Store's validation settles it, no Finance
  const beliTunai = beli && !beliPerluFinance(tx.pembayaran);
  const perlu = beli ? tx.status === 'menunggu_pembayaran' && !!tx.masuk?.diajukanAt && !tx.headStore : tx.status === 'menunggu_validasi';
  const revisiCs = !beli && perlu && tx.revisi?.ke === 'cs';
  const belumTtdCs = !beli && !tx.ttdCs && !tx.demo;
  const selesai = ['lunas', 'selesai'].includes(tx.status) || (beli && tx.status === 'dibayar');
  // validated, not paid out (jual) / not verified by Finance (beli): the validation can still be pulled back
  const bisaTarik = !!tx.headStore && !tx.invalid && (beli ? tx.status === 'menunggu_pembayaran' && !tx.masuk?.verifAt : tx.status === 'menunggu_pembayaran' && !tx.paidAt);
  const status: [string, string] = tx.invalid
    ? ['bad', 'Diinvalidasi']
    : tx.status === 'batal'
      ? ['bad', 'Ditolak']
      : revisiCs
        ? ['info', 'Revisi di CS']
        : perlu
          ? ['wait', 'Perlu validasi']
          : selesai
            ? ['ok', 'Selesai']
            : tx.headStore
              ? ['ok', 'Divalidasi']
              : ['', beli ? 'Menunggu pembayaran dicatat' : 'Belum siap divalidasi'];
  const lanjut = beli
    ? tx.masuk?.verifAt
      ? `Uang masuk diverifikasi Finance${tx.masuk.verifOleh ? ` (${tx.masuk.verifOleh})` : ''}${tx.status === 'dibayar' ? ' — logam mulia diserahkan CS.' : '.'}`
      : beliTunai
        ? tx.status === 'dibayar' || tx.status === 'lunas'
          ? `Pembayaran tunai divalidasi Head Store${tx.po ? '.' : ' — logam mulia diserahkan CS.'}`
          : 'Pembayaran tunai: cukup divalidasi Head Store, tanpa Finance.'
        : 'Diteruskan ke finance untuk memastikan uang masuk.'
    : tx.status === 'lunas'
      ? `Dana sudah dibayarkan${tx.paidBy ? ` oleh ${tx.paidBy}` : ''}.`
      : tunai
        ? 'CS membayar tunai di counter.'
        : 'Diteruskan ke finance untuk dibayar.';

  const tutup = () => (setDlg(null), setAlasan(''));
  const act = async (path: string, body: unknown, msg: string) => {
    setBusy(true);
    try {
      await api(`/api/headstore/tx/${tx.id}/${path}`, { body });
      tutup();
      onDone(msg);
    } catch (e: any) {
      onError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const openKtp = async (ke?: 2) => {
    const w = window.open('', '_blank');
    try {
      const url = await tautanFile(`/api/tx/${tx.id}/ktp${ke ? '?ke=2' : ''}`);
      if (w) w.location.href = url;
      else window.location.href = url;
    } catch {
      w?.close();
      onError('Foto identitas tidak bisa dibuka');
    }
  };

  const berkas = Object.keys(tx.berkasWajib ?? {}) as JenisBerkas[];
  const docs: { label: string; url: string }[] = [
    ...tx.documents.map((d) => ({ label: d.kind === 'kepemilikan' ? 'Surat kepemilikan' : d.kind === 'persetujuan' ? 'Surat persetujuan (BAST)' : d.no, url: d.url })),
    ...(tx.notaUrl ? [{ label: 'Nota', url: tx.notaUrl }] : []),
    ...(beli && !tunai
      ? tx.buktiBagian?.length
        ? tx.buktiBagian.filter((b) => b.url).map((b, i) => ({ label: `Pembayaran ${i + 1}: ${b.cara === 'tunai' ? 'foto uang tunai' : 'bukti transfer'} ${rupiah(b.jumlah)}`, url: b.url! }))
        : tx.buktiRekening?.length
        ? tx.buktiRekening.filter((r) => r.url).map((r) => ({ label: `Bukti transfer ${r.untuk === 'lm_rei' ? 'LM Raja Emas' : 'LM brand lain'} (${r.bank} ${r.norek})`, url: r.url! }))
        : tx.paidProofUrl
          ? [{ label: 'Bukti transfer', url: tx.paidProofUrl }]
          : []
      : []),
    ...(campuran && tx.paidProof2Url ? [{ label: 'Foto uang tunai', url: tx.paidProof2Url }] : []),
    ...(beli
      ? []
      : tx.items.flatMap((it) => {
          const p = finalPhase(it);
          return p.beratFoto ? [{ label: `Foto timbangan · item ${it.no}`, url: p.beratFoto }] : [];
        })),
  ];

  return (
    <>
      <div className="hsv-isi">
        <div className="hsv-kepala">
          <Jenis beli={beli} besar />
          <span className="grow">
            {tx.no} · {tgl(tx.createdAt)} · {tx.counter.nama} · {tx.staff.nama}
          </span>
          {tx.demo && <span className="hsv-tag">Demo</span>}
          <span className={`hsv-status ${status[0]}`}>{status[1]}</span>
        </div>
        <h2 className="hsv-nama">{tx.customer.nama}</h2>

        <div className="hsv-jumlah">
          <div>
            <div className="hsv-label">{beli ? 'Dibayar pembeli' : tunai ? 'Dibayar tunai di counter' : 'Ditransfer ke penjual'}</div>
            <div className="hsv-angka">{rupiah(total)}</div>
          </div>
          {/* Split (Figma): one row per payment under the total, with its proof */}
          {beli && !!tx.buktiBagian?.length && (
            <div className="hsv-bagian">
              <DaftarPembayaran tx={tx} bagian={tx.buktiBagian} />
            </div>
          )}
          {!(beli && tx.buktiBagian?.length) && <div className="hsv-rek">
            {beli ? (
              tunai ? (
                <>
                  <div className="hsv-label">Dibayar tunai di counter</div>
                  <b>Uang tunai diterima CS</b>
                  {tx.masuk?.diajukanOleh && <div className="hsv-label">{tx.masuk.diajukanOleh}</div>}
                  {tx.paidProofUrl && (
                    <a className="hsv-foto-tunai" href={tx.paidProofUrl} target="_blank" rel="noreferrer" title="Buka foto uang tunai">
                      <img src={tx.paidProofUrl} alt="Foto uang tunai dari CS" />
                    </a>
                  )}
                </>
              ) : (
                <>

                {campuran && (
                  <div>
                    <div className="hsv-label">Tunai {rupiah(rinci.tunai)} + transfer {rupiah(rinci.transfer)}</div>
                    <b>Tunai diterima CS</b>
                    {tx.paidProof2Url && (
                      <a className="hsv-foto-tunai" href={tx.paidProof2Url} target="_blank" rel="noreferrer" title="Buka foto uang tunai">
                        <img src={tx.paidProof2Url} alt="Foto uang tunai dari CS" />
                      </a>
                    )}
                  </div>
                )}
                {(tx.rekeningBeli ?? []).map((r) => (
                  <div key={r.norek}>
                    <div className="hsv-label">Transfer ke rekening {r.untuk === 'lm_rei' ? 'LM Raja Emas' : 'perusahaan'}</div>
                    <b>
                      {r.bank} · {r.norek}
                    </b>
                    <div className="hsv-label">
                      a.n. {r.atasNama}
                      {(tx.rekeningBeli?.length ?? 0) > 1 ? ` · ${rupiah(r.jumlah)}` : ''}
                    </div>
                  </div>
                ))}
                </>
              )
            ) : tx.bank && tx.bank2 && jumlahSplit(totalTx(tx, 'final'), tx.split) ? (
              ([tx.bank, tx.bank2] as const).map((b, i) => (
                <div key={i}>
                  <div className="hsv-label">
                    Rekening {i + 1} · {rupiah(jumlahSplit(totalTx(tx, 'final'), tx.split)![i])}
                  </div>
                  <b>
                    {b.bank} · {b.norek}
                  </b>
                  <div className="hsv-label">
                    a.n. {b.atasNama} {b.hubungan && <span className="rek-hubungan">{b.hubungan} penjual</span>}
                  </div>
                </div>
              ))
            ) : tx.bank ? (
              <>
                <div className="hsv-label">Rekening tujuan</div>
                <b>
                  {tx.bank.bank} · {tx.bank.norek}
                </b>
                <div className="hsv-label">a.n. {tx.bank.atasNama}</div>
              </>
            ) : (
              <>
                <div className="hsv-label">Pembayaran</div>
                <b>Tunai oleh CS</b>
              </>
            )}
          </div>}
        </div>

        <div className="hsv-cek">
          {tx.idv?.result === 'verified' && <Cek ok>Data cocok Dukcapil</Cek>}
          {tx.idv?.result === 'override' && <Cek title={tx.idv.alasan}>Tanpa verifikasi Dukcapil</Cek>}
          {!beli && tx.bank?.validasi && (tx.bank.validasi.status === 'cocok' ? <Cek ok>Rekening{tx.bank2 ? ' 1' : ''} cocok dengan KTP</Cek> : <Cek title={tx.bank.validasi.alasan ?? ''}>Rekening{tx.bank2 ? ' 1' : ''} belum dicek</Cek>)}
          {!beli && tx.bank2?.validasi && (tx.bank2.validasi.status === 'cocok' ? <Cek ok>Rekening 2 cocok dengan KTP{tx.bank2.hubungan ? ' kedua' : ''}</Cek> : <Cek title={tx.bank2.validasi.alasan ?? ''}>Rekening 2 belum dicek</Cek>)}
          {tx.documents.some((d) => d.meterai?.status === 'selesai') && <Cek ok>Surat bermeterai</Cek>}
          {tx.survey?.suratPembelian && <Cek ok={tx.survey.suratPembelian === 'Ada'}>Surat pembelian: {tx.survey.suratPembelian}</Cek>}
          {beli && !tx.buktiBagian?.length && (tx.paidProofUrl ? <Cek ok>{tunai ? 'Foto uang tunai diunggah CS' : 'Bukti transfer diunggah CS'}</Cek> : <Cek>{tunai ? 'Tanpa foto uang tunai' : 'Tanpa bukti transfer'}</Cek>)}
          {beli && !!tx.buktiBagian?.length && <Cek ok>{tx.buktiBagian.length} bukti pembayaran diunggah CS</Cek>}
          {campuran && (tx.paidProof2Url ? <Cek ok>Foto uang tunai diunggah CS</Cek> : <Cek>Tanpa foto uang tunai</Cek>)}
          {!beli && (tx.ttdCs ? <Cek ok>Nota ditandatangani CS</Cek> : !tx.demo && perlu && <Cek>CS belum tanda tangan</Cek>)}
          {berkas.map((j) => (
            <Cek key={j} ok>
              {BERKAS_LABEL[j]} diunggah
            </Cek>
          ))}
          {tx.ttdKtpCek && <Cek ok>TTD pelanggan sesuai KTP (dicek {tx.ttdKtpCek.nama ?? 'CS'})</Cek>}
        </div>

        {tx.revisi && <RevisiInfo r={tx.revisi} />}

        <div className="hsv-subtab" role="tablist">
          {(
            [
              ['barang', beli ? 'Pesanan' : 'Barang'],
              ['pelanggan', 'Pelanggan'],
              ['dokumen', `Dokumen (${docs.length + berkas.length})`],
            ] as const
          ).map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={tabIsi === k} className={tabIsi === k ? 'on' : ''} onClick={() => setTabIsi(k)}>
              {l}
            </button>
          ))}
          <span className="grow" />
          <ChatTombol txId={tx.id} label="Chat" />
        </div>

        {tabIsi === 'barang' &&
          (beli ? (
            <table className="hsv-tabel">
              <thead>
                <tr>
                  <th>Produk</th>
                  <th>No. seri</th>
                  <th className="num">Jumlah</th>
                  <th className="num">Subtotal</th>
                </tr>
              </thead>
              <tbody>
                {tx.beli.map((b) => (
                  <tr key={b.id}>
                    <td>
                      <b>{b.nama}</b>
                      <div className="hsv-label">{b.jenis}</div>
                    </td>
                    <td className="hsv-seri">{b.serial ?? (b.tanpaSerial ? 'tanpa nomor seri' : '–')}</td>
                    <td className="num">1 keping</td>
                    <td className="num">
                      <b>{rupiah(b.harga)}</b>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <>
              <ItemTable tx={tx} phase="validasi" />
              <div className="hs-photos">
                {tx.items.map((it) => {
                  const p = finalPhase(it);
                  const foto = p.foto ?? it.awal.foto;
                  return (
                    <figure key={it.id}>
                      {foto ? (
                        <a href={foto} target="_blank" rel="noreferrer">
                          <img src={foto} alt={`Foto item ${it.no}`} />
                        </a>
                      ) : (
                        <div className="hs-nofoto">tanpa foto</div>
                      )}
                      <figcaption>
                        Item {it.no} · {it.nama}
                      </figcaption>
                    </figure>
                  );
                })}
              </div>
            </>
          ))}

        {tabIsi === 'pelanggan' && (
          <dl className="hsv-dl">
            <dt>Nama lengkap</dt>
            <dd>{tx.customer.nama}</dd>
            <dt>{idn.label}</dt>
            <dd>{idn.nomor || '–'}</dd>
            <dt>No. HP</dt>
            <dd>{tx.customer.hp || '–'}</dd>
            <dt>Alamat</dt>
            <dd>{tx.customer.alamat || '–'}</dd>
            {!beli && (
              <>
                <dt>Rekening tujuan</dt>
                <dd>
                  {tx.bank ? (
                    <>
                      {tx.bank2 && 'Rekening 1: '}
                      {tx.bank.bank} · {tx.bank.norek} · a.n. {tx.bank.atasNama}
                      <div style={{ marginTop: 6 }}>
                        <RekeningBadge v={tx.bank.validasi} />
                      </div>
                      {tx.bank2 && (
                        <div style={{ marginTop: 8 }}>
                          Rekening 2: {tx.bank2.bank} · {tx.bank2.norek} · a.n. {tx.bank2.atasNama}
                          {tx.split?.pihak2 && (
                            <>
                              {' '}
                              ({tx.split.pihak2.hubungan.toLowerCase()} penjual, NIK {tx.split.pihak2.nikSamar}) ·{' '}
                              <a href="#" onClick={(e) => (e.preventDefault(), void openKtp(2))}>
                                Lihat KTP kedua
                              </a>
                            </>
                          )}
                          <div style={{ marginTop: 6 }}>
                            <RekeningBadge v={tx.bank2.validasi} />
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    'Tunai'
                  )}
                </dd>
              </>
            )}
            {(tx.milikPribadi != null || tx.survey?.kepemilikan) && (
              <>
                <dt>Kepemilikan</dt>
                <dd>{tx.milikPribadi != null ? (tx.milikPribadi ? 'Milik pribadi' : 'Bukan milik pribadi') : labelKepemilikan(tx.survey?.kepemilikan)}</dd>
              </>
            )}
            <dt>Kartu identitas</dt>
            <dd>
              {tx.hasKtp ? (
                <a href="#" onClick={(e) => (e.preventDefault(), void openKtp())}>
                  Lihat {idn.dokumen}
                </a>
              ) : (
                '–'
              )}
            </dd>
          </dl>
        )}

        {tabIsi === 'dokumen' && (
          <div className="hsv-dok">
            {docs.map((d) => (
              <div key={d.url} className="hsv-dok-baris">
                <span className="ms" aria-hidden>
                  description
                </span>
                <span className="grow">{d.label}</span>
                <a className="btn ghost sm" href={d.url} target="_blank" rel="noreferrer">
                  Buka
                </a>
              </div>
            ))}
            {berkas.map((j) => (
              <div key={j} className="hsv-dok-baris">
                <span className="ms" aria-hidden>
                  lock
                </span>
                <span className="grow">{BERKAS_LABEL[j]}</span>
                <button type="button" className="btn ghost sm" onClick={() => void bukaBerkas(tx.id, j)}>
                  Buka
                </button>
              </div>
            ))}
            {!docs.length && !berkas.length && <p className="hsv-kosong">Belum ada dokumen.</p>}
            <MeteraiInfo tx={tx} run={(fn, ok) => fn().then(() => (ok && onError(ok), muat()), (e) => onError(e.message))} />
          </div>
        )}
      </div>

      <footer className="hsv-kaki">
        {revisiCs ? (
          <p className="hsv-pesan">
            <b>Menunggu revisi dari CS.</b> Alasan: {tx.revisi?.alasan}
          </p>
        ) : perlu ? (
          <>
            {!beli && (
              <button className="btn-teks bahaya" disabled={busy} onClick={() => setDlg('tolak')}>
                Tolak transaksi
              </button>
            )}
            {!beli && (
              <button className="btn-teks" onClick={() => nav(`/revisi/${tx.id}`)}>
                <span className="ms" aria-hidden>
                  undo
                </span>
                Revisi sendiri
              </button>
            )}
            <span className="grow" />
            <button className="btn ghost hsv-tombol" disabled={busy} onClick={() => setDlg('kirim')}>
              Kirim ke CS untuk revisi
            </button>
            <button className="btn hsv-tombol" disabled={busy} onClick={() => setDlg('validasi')}>
              Validasi
            </button>
          </>
        ) : tx.status === 'batal' ? (
          <div className="hsv-info bad grow">
            <b>
              ✕ Ditolak{tx.penolakan?.oleh ? ` oleh ${tx.penolakan.oleh}` : ''}
              {tx.penolakan?.at ? ` · ${lalu(tx.penolakan.at)}` : ''}
            </b>
            <span>
              Alasan: {tx.penolakan?.alasan || tx.batal?.catatan || '–'}. {beli ? '' : 'Emas dikembalikan kepada pelanggan.'}
            </span>
          </div>
        ) : tx.headStore ? (
          <>
            <div className={`hsv-info ${tx.invalid ? 'bad' : ''} grow`}>
              {tx.invalid ? (
                <>
                  <b>
                    ⛔ Diinvalidasi{tx.invalid.oleh ? ` oleh ${tx.invalid.oleh}` : ''} · {lalu(tx.invalid.at)}
                  </b>
                  <span>Alasan: {tx.invalid.alasan}. Nota dan surat transaksi ini tertulis TIDAK BERLAKU.</span>
                </>
              ) : (
                <>
                  <b>
                    <span className="ms" aria-hidden>
                      check
                    </span>{' '}
                    Divalidasi {lalu(tx.headStore.validatedAt)}
                    {tx.headStore.by ? ` oleh ${tx.headStore.by}` : ''}
                  </b>
                  <span>
                    {lanjut}
                    {tx.headStore.catatan && <> Catatan: “{tx.headStore.catatan}”</>}
                  </span>
                </>
              )}
            </div>
            {bisaTarik && (
              <button className="btn-teks bahaya" disabled={busy} onClick={() => setDlg('tarik')}>
                Invalidasi transaksi
              </button>
            )}
            {!tx.invalid && !beli && tx.status === 'lunas' && (
              <button className="btn-teks bahaya" disabled={busy} onClick={() => setDlg('invalidasi')}>
                Invalidasi transaksi
              </button>
            )}
          </>
        ) : (
          <p className="hsv-pesan">{beli ? 'CS belum mencatat pembayaran pembeli.' : 'Transaksi belum sampai ke tahap validasi.'}</p>
        )}
      </footer>

      {dlg === 'validasi' && (
        <Dialog judul="Validasi transaksi ini?" onClose={tutup}>
          <p>
            Transaksi {beli ? 'beli' : 'jual'} {tx.customer.nama} senilai {rupiah(total)} akan divalidasi.{' '}
            {beli
              ? beliTunai
                ? `Pembayaran tunai: tidak perlu verifikasi Finance — setelah divalidasi, ${tx.po ? 'PO tercatat lunas' : 'CS menyerahkan logam mulia'}.`
                : 'Setelah divalidasi, Finance memastikan uang pembeli sudah masuk sebelum logam mulia diserahkan.'
              : tunai
                ? 'Setelah divalidasi, CS membayar tunai di counter.'
                : 'Setelah divalidasi, transaksi diteruskan ke finance untuk dibayar.'}
          </p>
          {!beli && (
            <>
              <div className="ttd-urutan">
                <span className="ok">✓ Pelanggan</span>
                <span className={tx.ttdCs ? 'ok' : 'wait'}>{tx.ttdCs ? `✓ CS (${tx.ttdCs.nama ?? tx.staff.nama})` : '… CS belum tanda tangan'}</span>
                <span className="wait">Head Store</span>
              </div>
              {belumTtdCs ? (
                <p className="error" style={{ margin: 0 }}>
                  CS <b>{tx.staff.nama}</b> belum menandatangani nota. Validasi bisa dilakukan setelah CS menandatangani di konsolnya.
                </p>
              ) : (
                <div>
                  <label className="f">Tanda tangan Head Store (diperiksa oleh){tx.demo ? ' — opsional untuk demo' : ''}</label>
                  <SignaturePad onChange={setTtd} />
                </div>
              )}
            </>
          )}
          <div>
            <label className="f">Catatan (opsional)</label>
            <textarea className="in" rows={2} value={catatan} maxLength={300} onChange={(e) => setCatatan(e.target.value)} />
          </div>
          <div className="hsv-dlg-aksi">
            <button className="btn ghost" onClick={tutup}>
              Batal
            </button>
            <button
              className="btn"
              disabled={busy || (!beli && !tx.demo && (belumTtdCs || !ttd))}
              title={!beli && !tx.demo && !ttd ? 'Tanda tangani dulu' : undefined}
              onClick={() =>
                void act(
                  'validasi',
                  beli ? { catatan } : { catatan, ttd },
                  `${tx.no} divalidasi — ${beliTunai ? 'pembayaran tunai selesai' : `diteruskan ke ${beli ? 'Finance (uang masuk)' : tunai ? 'CS (tunai)' : 'Finance'}`}`,
                )
              }
            >
              Ya, validasi
            </button>
          </div>
        </Dialog>
      )}

      {(dlg === 'kirim' || dlg === 'tolak' || dlg === 'tarik' || dlg === 'invalidasi') && (
        <Dialog
          judul={dlg === 'kirim' ? 'Kirim ke CS untuk revisi?' : dlg === 'tolak' ? 'Tolak transaksi?' : 'Invalidasi transaksi?'}
          onClose={tutup}
        >
          <p>
            {dlg === 'kirim'
              ? beli
                ? 'Catatan pembayaran dikembalikan ke CS. CS memperbaiki dan mencatat ulang pembayaran, lalu transaksi kembali untuk divalidasi.'
                : 'CS akan memperbaiki data, lalu mengirim ulang transaksi ini untuk divalidasi.'
              : dlg === 'tolak'
                ? 'Transaksi dibatalkan dan emas dikembalikan kepada pelanggan. Tidak bisa diurungkan.'
                : dlg === 'tarik'
                  ? `Validasi akan dibatalkan dan transaksi kembali ke daftar Perlu validasi. ${beli ? 'Finance belum bisa memverifikasi uang masuk' : 'Finance belum bisa membayar'} sampai divalidasi lagi.`
                  : 'Transaksi ini sudah dibayar. Nota dan suratnya akan tertulis TIDAK BERLAKU. Tidak bisa dibatalkan.'}
          </p>
          <div>
            <label className="f">
              Alasan<span className="wajib">*</span>
            </label>
            <textarea
              className="in"
              rows={3}
              autoFocus
              maxLength={300}
              placeholder={dlg === 'kirim' ? (beli ? 'Contoh: nominal uang diterima salah' : 'Contoh: foto KTP buram, mohon foto ulang') : dlg === 'invalidasi' ? 'Minimal 10 huruf' : 'Tulis alasannya'}
              value={alasan}
              onChange={(e) => setAlasan(e.target.value)}
            />
          </div>
          <div className="hsv-dlg-aksi">
            {dlg === 'kirim' ? (
              <>
                <button className="btn ghost" onClick={tutup}>
                  Batal
                </button>
                <button
                  className="btn"
                  disabled={busy || alasan.trim().length < 3}
                  onClick={() =>
                    void (beli
                      ? act('beli-kembalikan', { ke: 'cs', alasan }, `${tx.no} dikembalikan ke CS`)
                      : act('kembalikan', { ke: 'cs', alasan }, `${tx.no} dikembalikan ke CS untuk revisi`))
                  }
                >
                  Kirim ke CS
                </button>
              </>
            ) : (
              <>
                <button
                  className="btn ghost bahaya"
                  disabled={busy || alasan.trim().length < (dlg === 'invalidasi' ? 10 : dlg === 'tolak' ? 5 : 3)}
                  onClick={() =>
                    void (dlg === 'tolak'
                      ? act('tolak', { alasan }, `${tx.no} ditolak`)
                      : dlg === 'invalidasi'
                        ? act('invalidasi', { alasan }, `${tx.no} diinvalidasi`)
                        : beli
                          ? act('beli-kembalikan', { ke: 'headstore', alasan }, `${tx.no}: validasi dibatalkan`)
                          : act('kembalikan', { ke: 'headstore', alasan }, `${tx.no}: validasi dibatalkan`))
                  }
                >
                  {dlg === 'tolak' ? 'Ya, tolak' : 'Ya, invalidasi'}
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

function Cek({ ok, title, children }: { ok?: boolean; title?: string; children: ReactNode }) {
  return (
    <span className={`hsv-cek-item ${ok ? 'ok' : 'bad'}`} title={title}>
      <span className="ms" aria-hidden>
        {ok ? 'check' : 'error'}
      </span>
      {children}
    </span>
  );
}

/** Centered dialog (Figma "Headstore monitoring"), also used by the Finance page. */
export function Dialog({ judul, onClose, children }: { judul: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);
  return createPortal(
    <div className="pair-overlay cs-dialog" role="dialog" aria-modal="true" aria-label={judul} onClick={onClose}>
      <div className="cs-dialog-kotak hsv-dlg" onClick={(e) => e.stopPropagation()}>
        <h2>{judul}</h2>
        {children}
      </div>
    </div>,
    document.body,
  );
}
