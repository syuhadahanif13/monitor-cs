// Uang masuk (Finance): beli emas payments the CS recorded, waiting for Finance to confirm the money came in — the
// transfer is on the company account, or the cash was handed in — before the bars are handed over. "Sudah masuk"
// opens the handover on the customer tablet; "Belum masuk" sends the record back to the CS with a reason.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { rupiah, rincianBayar, METODE_BAYAR_LABEL, type BuktiBagian, type PembayaranBeli } from '@rajaemas/shared';
import BuktiBagianList from '../../components/BuktiBagian';
import { api, getToken } from '../../api';
import { TopBar, useJudul, useToast } from '../../components/ui';
import AdminLinks from './AdminLinks';
import { pollSaatTerlihat } from '../../poll';

interface Baris {
  id: string;
  no: string;
  total: number;
  pembayaran: PembayaranBeli | null;
  demo: boolean;
  nama: string | null;
  hp: string | null;
  branch: string;
  counter: string;
  n_keping: number;
  /** PO (pre-order): verified → the order is official, the bars come later */
  po?: boolean;
  masuk_diajukan_at: string;
  masuk_diajukan_nama: string | null;
  masuk_verif_at: string | null;
  masuk_verif_nama: string | null;
  buktiUrl: string | null;
  /** split payment: photo of the cash part */
  bukti2Url?: string | null;
  /** LM Raja Emas with other brands: one transfer proof per company account (empty = the single buktiUrl) */
  buktiBagian?: BuktiBagian[];
  buktiRekening?: { untuk: 'lm_rei' | 'lain'; bank: string; norek: string; atasNama: string; jumlah: number; url: string | null }[];
  notaUrl: string | null;
}
interface Data {
  menunggu: number;
  demoMenunggu: number;
  rows: Baris[];
}

const jam = (iso: string) => new Date(iso).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const lalu = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  return m < 1 ? 'baru saja' : m < 60 ? `${m} menit lalu` : m < 1440 ? `${Math.floor(m / 60)} jam lalu` : `${Math.floor(m / 1440)} hari lalu`;
};

export default function UangMasuk() {
  useJudul('Uang masuk · Raja Emas');
  const nav = useNavigate();
  const [me, setMe] = useState<{ staff: { nama: string; role: string } } | null>(null);
  const [status, setStatus] = useState<'menunggu' | 'selesai'>('menunggu');
  const [cari, setCari] = useState('');
  const [demo, setDemo] = useState(false);
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState('');
  const [tolak, setTolak] = useState<string | null>(null);
  const [alasan, setAlasan] = useState('');
  const [busy, setBusy] = useState('');
  const [toast, showToast] = useToast();

  const url = `/api/finance/masuk?status=${status}&q=${encodeURIComponent(cari)}&demo=${demo ? 1 : 0}`;
  const load = () =>
    api<Data>(url).then(
      (d) => (setData(d), setErr('')),
      (e) => setErr(e.message),
    );
  useEffect(() => {
    if (!getToken()) return void nav('/admin/login?next=/finance/masuk');
    api('/api/me').then(setMe, () => nav('/admin/login?next=/finance/masuk'));
  }, []);
  useEffect(() => {
    void load();
    return pollSaatTerlihat(load, 60_000);
  }, [url]);

  const act = async (id: string, fn: () => Promise<unknown>, msg: string) => {
    setBusy(id);
    try {
      await fn();
      showToast(msg);
      setTolak(null);
      setAlasan('');
      await load();
    } catch (e: any) {
      showToast(e.message);
    } finally {
      setBusy('');
    }
  };

  return (
    <>
      <TopBar where={<b>Uang masuk</b>} right={<AdminLinks role={me?.staff.role} nama={me?.staff.nama} />} />
      <div className="page um">
        <div className="page-title">
          <h1>Uang masuk · beli emas</h1>
        </div>
        <p className="muted um-intro">
          Pembayaran pembeli logam mulia yang sudah dicatat CS. Pastikan uangnya benar-benar masuk — transfer ada di mutasi rekening perusahaan, uang tunai
          sudah diterima — lalu tandai. Logam mulia baru diserahkan ke pembeli setelah Anda memverifikasinya.
        </p>
        <div className="row um-saring">
          <div className="chips" style={{ margin: 0 }}>
            <button className={`chip ${status === 'menunggu' ? 'on' : ''}`} onClick={() => setStatus('menunggu')}>
              Perlu diverifikasi{data && status === 'menunggu' ? ` · ${data.menunggu}` : ''}
            </button>
            <button className={`chip ${status === 'selesai' ? 'on' : ''}`} onClick={() => setStatus('selesai')}>
              Sudah diverifikasi
            </button>
          </div>
          <input className="in" style={{ width: 260 }} placeholder="Cari no. transaksi / nama pembeli" value={cari} onChange={(e) => setCari(e.target.value)} />
          <label className="muted" style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
            <input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /> tampilkan transaksi demo
          </label>
        </div>
        {!!data?.demoMenunggu && !demo && status === 'menunggu' && (
          <p className="muted" style={{ fontSize: 13 }}>
            {data.demoMenunggu} transaksi demo juga menunggu — centang “tampilkan transaksi demo” untuk melihatnya.
          </p>
        )}

        {err ? (
          <div className="card">
            <div className="body error">{err}</div>
          </div>
        ) : !data ? (
          <p className="muted">Memuat…</p>
        ) : !data.rows.length ? (
          <div className="card um-kosong">
            <span className="ms" aria-hidden>
              price_check
            </span>
            <b>{status === 'menunggu' ? 'Tidak ada pembayaran yang menunggu verifikasi' : 'Belum ada yang diverifikasi'}</b>
          </div>
        ) : (
          <div className="um-list">
            {data.rows.map((r) => {
              const metode = r.pembayaran?.metode ?? 'tunai';
              const pdf = r.buktiUrl && /\.pdf(\?|$)/i.test(r.buktiUrl);
              const rinci = rincianBayar(r.pembayaran, r.total);
              const kembalian = r.pembayaran?.diterima && rinci.tunai > 0 && r.pembayaran.diterima > rinci.tunai ? r.pembayaran.diterima - rinci.tunai : 0;
              return (
                <article key={r.id} className="card um-card">
                  <div className="um-bukti">
                    {r.buktiBagian?.length ? (
                      <BuktiBagianList bagian={r.buktiBagian} no={r.no} />
                    ) : r.buktiRekening?.length ? (
                      r.buktiRekening.map((b) => {
                        const label = b.untuk === 'lm_rei' ? 'LM Raja Emas' : 'LM brand lain';
                        return (
                          <div key={b.untuk} className="um-bukti-rek">
                            <div className="um-bukti-label">
                              {label} · {b.bank} {b.norek} · <b>{rupiah(b.jumlah)}</b>
                            </div>
                            {b.url ? (
                              <a href={b.url} target="_blank" rel="noreferrer" title={`Buka bukti transfer ${label}`}>
                                {/\.pdf(\?|$)/i.test(b.url) ? (
                                  <span className="um-pdf">
                                    <span className="ms" aria-hidden>
                                      picture_as_pdf
                                    </span>
                                    Bukti transfer {label} (PDF)
                                  </span>
                                ) : (
                                  <img src={b.url} alt={`Bukti transfer ${label} ${r.no}`} />
                                )}
                              </a>
                            ) : (
                              <span className="um-pdf">Tanpa bukti transfer</span>
                            )}
                          </div>
                        );
                      })
                    ) : r.buktiUrl ? (
                      <a href={r.buktiUrl} target="_blank" rel="noreferrer" title={metode === 'tunai' ? 'Buka foto uang tunai' : 'Buka bukti transfer'}>
                        {pdf ? (
                          <span className="um-pdf">
                            <span className="ms" aria-hidden>
                              picture_as_pdf
                            </span>
                            Bukti transfer (PDF)
                          </span>
                        ) : (
                          <img src={r.buktiUrl} alt={`${metode === 'tunai' ? 'Foto uang tunai' : 'Bukti transfer'} ${r.no}`} />
                        )}
                      </a>
                    ) : (
                      <span className="um-pdf">
                        <span className="ms" aria-hidden>
                          {metode === 'tunai' ? 'payments' : 'error'}
                        </span>
                        {metode === 'tunai' ? 'Tunai di counter' : 'Tanpa bukti transfer'}
                      </span>
                    )}
                    {metode === 'campuran' && r.bukti2Url && (
                      <a href={r.bukti2Url} target="_blank" rel="noreferrer" title="Buka foto uang tunai">
                        <img src={r.bukti2Url} alt={`Foto uang tunai ${r.no}`} />
                      </a>
                    )}
                  </div>
                  <div className="um-isi">
                    <div className="um-atas">
                      <span className={`pill ${metode === 'tunai' ? '' : 'live'}`}>{METODE_BAYAR_LABEL[metode]}</span>
                      {r.demo && <span className="pill">Demo</span>}
                      {r.po && <span className="pill">PO</span>}
                      <span className="muted">{status === 'menunggu' ? lalu(r.masuk_diajukan_at) : `diverifikasi ${jam(r.masuk_verif_at!)}`}</span>
                    </div>
                    <div className="um-jumlah">{rupiah(r.total)}</div>
                    <div className="um-nama">
                      <b>{r.nama ?? '–'}</b> · {r.n_keping} keping logam mulia
                    </div>
                    <dl className="um-dl">
                      <dt>Transaksi</dt>
                      <dd>
                        {r.notaUrl ? (
                          <a href={r.notaUrl} target="_blank" rel="noreferrer">
                            {r.no}
                          </a>
                        ) : (
                          r.no
                        )}
                      </dd>
                      <dt>Cabang</dt>
                      <dd>
                        {r.branch} · {r.counter}
                      </dd>
                      <dt>Dicatat CS</dt>
                      <dd>
                        {r.masuk_diajukan_nama ?? '–'} · {jam(r.masuk_diajukan_at)}
                      </dd>
                      {(metode === 'campuran' || metode === 'bagi') && (
                        <>
                          <dt>Tunai</dt>
                          <dd>{rupiah(rinci.tunai)}</dd>
                          <dt>Transfer</dt>
                          <dd>{rupiah(rinci.transfer)}</dd>
                        </>
                      )}
                      {kembalian ? (
                        <>
                          <dt>Uang diterima</dt>
                          <dd>
                            {rupiah(r.pembayaran!.diterima!)} · kembalian {rupiah(kembalian)}
                          </dd>
                        </>
                      ) : null}
                      {r.masuk_verif_nama && (
                        <>
                          <dt>Diverifikasi</dt>
                          <dd>{r.masuk_verif_nama}</dd>
                        </>
                      )}
                    </dl>
                    {status === 'menunggu' &&
                      (tolak === r.id ? (
                        <div className="um-tolak">
                          <label className="f">Alasan (dikirim ke CS)</label>
                          <textarea
                            className="in"
                            rows={2}
                            autoFocus
                            placeholder={metode === 'tunai' ? 'mis. uang tunai belum disetor ke kasir' : metode === 'campuran' ? 'mis. transfer sisanya belum ada di mutasi rekening' : 'mis. transfer belum ada di mutasi rekening'}
                            value={alasan}
                            onChange={(e) => setAlasan(e.target.value)}
                          />
                          <div className="row" style={{ gap: 8 }}>
                            <button
                              className="btn danger"
                              disabled={busy === r.id || alasan.trim().length < 3}
                              onClick={() => act(r.id, () => api(`/api/finance/masuk/${r.id}/tolak`, { body: { alasan } }), `${r.no}: dikembalikan ke CS`)}
                            >
                              Kirim ke CS
                            </button>
                            <button className="btn ghost" onClick={() => (setTolak(null), setAlasan(''))}>
                              Batal
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="row um-aksi">
                          <button
                            className="btn"
                            disabled={busy === r.id}
                            onClick={() => {
                              if (
                                !confirm(
                                  `${r.no}: ${metode === 'bagi' ? `${r.pembayaran?.bagian?.length ?? 0} pembayaran (split bill) total ${rupiah(r.total)}` : metode === 'campuran' ? `tunai ${rupiah(rinci.tunai)} dan transfer ${rupiah(rinci.transfer)}` : `${rupiah(r.total)} ${metode === 'tunai' ? 'tunai' : 'transfer'}`} sudah masuk? Logam mulia akan diserahkan ke pembeli.`,
                                )
                              )
                                return;
                              void act(r.id, () => api(`/api/finance/masuk/${r.id}/verifikasi`, { body: {} }), `${r.no}: uang masuk — logam mulia siap diserahkan`);
                            }}
                          >
                            <span className="ms" aria-hidden>
                              check_circle
                            </span>
                            Uang sudah masuk
                          </button>
                          <button className="btn ghost" disabled={busy === r.id} onClick={() => (setTolak(r.id), setAlasan(''))}>
                            Belum masuk
                          </button>
                        </div>
                      ))}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
      {toast}
    </>
  );
}
