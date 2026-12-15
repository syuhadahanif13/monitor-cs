// Rekonsiliasi bank (finance pusat): import the company account's statement from internet banking (CSV / Excel),
// see each movement matched to its payment (automatically: same amount, within 3 days, name or account number in the
// description), match the rest by hand or mark them as not a payment, and see transfers recorded as paid that no
// bank movement confirms yet.
import { Fragment, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { rupiah } from '@rajaemas/shared';
import { api, fmtDate, getToken } from '../../api';
import { TopBar, useToast } from '../../components/ui';
import AdminLinks from './AdminLinks';

interface TxRingkas {
  id: string;
  no: string;
  jenis: 'jual' | 'beli';
  total: number;
  paid_at: string;
  paid_by_nama: string | null;
  nama: string | null;
  bank: { bank: string; norek: string; atasNama: string } | null;
  cabang: string;
}
interface Mutasi {
  id: string;
  rekening: string;
  tanggal: string;
  keterangan: string;
  arah: 'keluar' | 'masuk';
  jumlah: number;
  saldo: number | null;
  cocok_oleh: string | null;
  abaikan_alasan: string | null;
  abaikan_nama: string | null;
  tx: TxRingkas | null;
}
interface Data {
  rekening: { rekening: string; n: number; terakhir: string }[];
  impor: { id: string; rekening: string; nama_file: string | null; n_baris: number; n_baru: number; n_cocok: number; oleh: string; created_at: string }[];
  ringkasan: { n: number; cocok: number; abaikan: number; belum: number; keluar: number; masuk: number; pertama: string | null; terakhir: string | null };
  sejak: string | null;
  rows: Mutasi[];
  tanpaMutasi: TxRingkas[];
}
type Kandidat = TxRingkas & { sama: boolean; skor: number };

const tgl = (s: string) => new Date(`${s}T00:00:00+07:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
const cabang = (b: string) => b.replace(/^RAJA EMAS\s*-\s*/i, '');
const STATUS = [
  { key: '', label: 'Semua' },
  { key: 'belum', label: 'Belum cocok' },
  { key: 'cocok', label: 'Cocok' },
  { key: 'abaikan', label: 'Bukan pembayaran' },
];

export default function Rekonsiliasi() {
  const nav = useNavigate();
  const [me, setMe] = useState<{ staff: { nama: string; role: string } } | null>(null);
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState('');
  const [rekening, setRekening] = useState('');
  const [status, setStatus] = useState('belum');
  const [dari, setDari] = useState('');
  const [sampai, setSampai] = useState('');
  const [cari, setCari] = useState('');
  const [buka, setBuka] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, showToast] = useToast();

  const saringan = `rekening=${encodeURIComponent(rekening)}&status=${status}&dari=${dari}&sampai=${sampai}&q=${encodeURIComponent(cari)}`;
  const load = () =>
    api<Data>(`/api/finance/rekonsiliasi?${saringan}`).then(
      (d) => (setData(d), setErr('')),
      (e) => setErr(e.message),
    );
  useEffect(() => {
    if (!getToken()) return void nav('/admin/login?next=/finance/rekonsiliasi');
    api('/api/me').then(setMe, () => nav('/admin/login?next=/finance/rekonsiliasi'));
  }, []);
  useEffect(() => {
    void load();
  }, [saringan]);
  useEffect(() => {
    document.title = 'Rekonsiliasi bank · Raja Emas';
  }, []);

  const act = async (fn: () => Promise<unknown>, msg?: string) => {
    setBusy(true);
    try {
      await fn();
      if (msg) showToast(msg);
      await load();
    } catch (e: any) {
      showToast(e.message);
    } finally {
      setBusy(false);
    }
  };
  const r = data?.ringkasan;

  return (
    <>
      <TopBar where={<b>Rekonsiliasi bank</b>} right={<AdminLinks role={me?.staff.role ?? 'finance'} nama={me?.staff.nama} />} />
      <div className="page rk">
        <div className="page-title">
          <h1>Rekonsiliasi bank</h1>
        </div>
        {err ? (
          <div className="card">
            <div className="body error">{err}</div>
          </div>
        ) : (
          <>
            <Impor rekeningAda={data?.rekening ?? []} onDone={(m, rek) => (showToast(m), setRekening(rek), setStatus('belum'), void load())} onError={showToast} />

            <div className="rk-stats">
              {[
                ['', 'Mutasi', r?.n],
                ['cocok', 'Cocok dengan transaksi', r?.cocok],
                ['belum', 'Belum cocok', r?.belum],
                ['abaikan', 'Bukan pembayaran', r?.abaikan],
              ].map(([k, label, n]) => (
                <button key={String(k)} type="button" className={`fin-stat ${status === k ? 'on' : ''} ${k === 'belum' && n ? 'rk-perlu' : ''}`} onClick={() => setStatus(String(k))}>
                  <span className="muted">{label}</span>
                  <b>{n ?? '…'}</b>
                </button>
              ))}
              <a className={`fin-stat rk-tanpa ${data?.tanpaMutasi.length ? 'rk-perlu' : ''}`} href="#tanpa-mutasi">
                <span className="muted">Dibayar di sistem, tidak ada di mutasi</span>
                <b>{data ? data.tanpaMutasi.length : '…'}</b>
              </a>
            </div>
            {r?.pertama && (
              <p className="muted rk-cakupan">
                Mutasi {rekening || 'semua rekening'} dari {tgl(r.pertama)} sampai {tgl(r.terakhir!)} · keluar {rupiah(r.keluar)} · masuk {rupiah(r.masuk)}
              </p>
            )}

            <div className="fin-periode">
              <select className="in" value={rekening} onChange={(e) => setRekening(e.target.value)} aria-label="Rekening">
                <option value="">Semua rekening</option>
                {data?.rekening.map((x) => (
                  <option key={x.rekening} value={x.rekening}>
                    {x.rekening} ({x.n})
                  </option>
                ))}
              </select>
              <div className="chips" style={{ margin: 0 }}>
                {STATUS.map((s) => (
                  <button key={s.key} type="button" className={`chip ${status === s.key ? 'on' : ''}`} onClick={() => setStatus(s.key)}>
                    {s.label}
                  </button>
                ))}
              </div>
              <input className="in" type="date" value={dari} max={sampai || undefined} onChange={(e) => setDari(e.target.value)} aria-label="Dari tanggal" />
              <span className="muted">s.d.</span>
              <input className="in" type="date" value={sampai} min={dari || undefined} onChange={(e) => setSampai(e.target.value)} aria-label="Sampai tanggal" />
              <input className="in" style={{ width: 220 }} placeholder="Cari keterangan / no. / jumlah" value={cari} onChange={(e) => setCari(e.target.value)} />
              <span className="grow" />
              <button
                type="button"
                className="btn ghost sm"
                disabled={busy}
                title="Cocokkan lagi mutasi yang belum cocok dengan pembayaran yang baru dicatat"
                onClick={() => act(async () => showToast(`${(await api<{ cocok: number }>('/api/finance/rekonsiliasi/cocokkan', { body: {} })).cocok} mutasi baru cocok`))}
              >
                Cocokkan ulang
              </button>
            </div>

            <div className="card rk-tabel">
              {!data ? (
                <div className="body muted">Memuat…</div>
              ) : !data.rows.length ? (
                <div className="body muted">{r?.n ? 'Tidak ada mutasi untuk filter ini.' : 'Belum ada mutasi. Impor file mutasi rekening dari internet banking di atas.'}</div>
              ) : (
                <table className="items stackable">
                  <thead>
                    <tr>
                      <th>Tanggal</th>
                      <th>Keterangan bank</th>
                      <th className="num">Jumlah</th>
                      <th>Pembayaran di sistem</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((m) => (
                      <Fragment key={m.id}>
                        <tr className={buka === m.id ? 'sel' : ''}>
                          <td data-label="Tanggal">
                            {tgl(m.tanggal)}
                            {!rekening && <div className="muted rk-kecil">{m.rekening}</div>}
                          </td>
                          <td data-label="Keterangan" className="rk-ket">
                            {m.keterangan}
                          </td>
                          <td className="num" data-label="Jumlah">
                            <b className={m.arah === 'keluar' ? 'rk-keluar' : 'rk-masuk'}>
                              {m.arah === 'keluar' ? '−' : '+'}
                              {rupiah(m.jumlah)}
                            </b>
                          </td>
                          <td data-label="Pembayaran">
                            {m.tx ? (
                              <>
                                <span className="pill ok">✓ {m.tx.no}</span>
                                <div className="rk-kecil">
                                  {m.tx.nama} · {cabang(m.tx.cabang)} · dibayar {fmtDate(m.tx.paid_at)}
                                </div>
                                <div className="muted rk-kecil">{m.cocok_oleh === 'otomatis' ? 'dicocokkan otomatis' : `dicocokkan ${m.cocok_oleh}`}</div>
                              </>
                            ) : m.abaikan_alasan ? (
                              <>
                                <span className="pill">Bukan pembayaran</span>
                                <div className="muted rk-kecil">
                                  {m.abaikan_alasan} · {m.abaikan_nama}
                                </div>
                              </>
                            ) : (
                              <span className="pill bad">Belum cocok</span>
                            )}
                          </td>
                          <td className="rk-aksi">
                            {m.tx ? (
                              <button className="btn ghost sm" disabled={busy} onClick={() => act(() => api(`/api/finance/rekonsiliasi/${m.id}/lepas`, { body: {} }), 'Pencocokan dilepas')}>
                                Lepas
                              </button>
                            ) : m.abaikan_alasan ? (
                              <button className="btn ghost sm" disabled={busy} onClick={() => act(() => api(`/api/finance/rekonsiliasi/${m.id}/abaikan`, { body: { alasan: null } }))}>
                                Batalkan
                              </button>
                            ) : (
                              <>
                                <button className="btn sm" disabled={busy} onClick={() => setBuka(buka === m.id ? null : m.id)}>
                                  {buka === m.id ? 'Tutup' : 'Cocokkan'}
                                </button>
                                <button
                                  className="btn ghost sm"
                                  disabled={busy}
                                  onClick={() => {
                                    const alasan = prompt('Mutasi ini bukan pembayaran transaksi. Alasannya? (mis. biaya admin bank, setoran tunai, pindah buku)');
                                    if (alasan) void act(() => api(`/api/finance/rekonsiliasi/${m.id}/abaikan`, { body: { alasan } }), 'Ditandai bukan pembayaran');
                                  }}
                                >
                                  Bukan pembayaran
                                </button>
                              </>
                            )}
                          </td>
                        </tr>
                        {buka === m.id && (
                          <tr className="rk-kandidat-baris">
                            <td colSpan={5}>
                              <PilihKandidat m={m} busy={busy} onPilih={(t) => act(() => api(`/api/finance/rekonsiliasi/${m.id}/cocok`, { body: { txId: t.id } }), `${m.keterangan.slice(0, 30)} ↔ ${t.no}`).then(() => setBuka(null))} onError={showToast} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="card rk-tabel" id="tanpa-mutasi">
              <header>
                Dibayar di sistem, tidak ada di mutasi bank{' '}
                <small>
                  transfer yang dicatat dibayar{data?.sejak ? ` sejak ${tgl(data.sejak)}` : ''} tanpa mutasi yang cocok · periksa apakah dana benar-benar keluar/masuk
                </small>
              </header>
              {!data?.tanpaMutasi.length ? (
                <div className="body muted">{data?.sejak ? 'Semua transfer yang dicatat dibayar sudah ada di mutasi bank.' : 'Impor mutasi bank dulu untuk membandingkan.'}</div>
              ) : (
                <table className="items stackable">
                  <thead>
                    <tr>
                      <th>Transaksi</th>
                      <th>Penjual / pembeli</th>
                      <th>Cabang</th>
                      <th>Dibayar</th>
                      <th className="num">Jumlah</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.tanpaMutasi.map((t) => (
                      <tr key={t.id}>
                        <td data-label="Transaksi">
                          <b>{t.no}</b>
                          <div className="muted rk-kecil">{t.jenis === 'jual' ? 'Pembayaran ke penjual (dana keluar)' : 'Pembelian LM (dana masuk)'}</div>
                        </td>
                        <td data-label="Nama">
                          {t.nama}
                          {t.bank && <div className="muted rk-kecil">{`${t.bank.bank} ${t.bank.norek}`}</div>}
                        </td>
                        <td data-label="Cabang">{cabang(t.cabang)}</td>
                        <td data-label="Dibayar">
                          {fmtDate(t.paid_at)}
                          {t.paid_by_nama && <div className="muted rk-kecil">{t.paid_by_nama}</div>}
                        </td>
                        <td className="num" data-label="Jumlah">
                          <b>{rupiah(t.total)}</b>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </>
        )}
      </div>
      {toast}
    </>
  );
}

function Impor({ rekeningAda, onDone, onError }: { rekeningAda: Data['rekening']; onDone: (msg: string, rekening: string) => void; onError: (m: string) => void }) {
  const [rek, setRek] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!rek && rekeningAda.length) setRek(rekeningAda[0].rekening);
  }, [rekeningAda]);
  const kirim = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const dataUrl = await new Promise<string>((ok, no) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result));
        r.onerror = no;
        r.readAsDataURL(file);
      });
      const h = await api<{ baris: number; baru: number; cocok: number; dilewati: number }>('/api/finance/rekonsiliasi/impor', { body: { rekening: rek, file: dataUrl, namaFile: file.name } });
      onDone(`${h.baris} mutasi terbaca, ${h.baru} baru${h.baris > h.baru ? ` (${h.baris - h.baru} sudah pernah diimpor)` : ''}, ${h.cocok} langsung cocok${h.dilewati ? `, ${h.dilewati} baris bukan mutasi dilewati` : ''}`, rek);
      setFile(null);
      if (ref.current) ref.current.value = '';
    } catch (e: any) {
      onError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card rk-impor">
      <header>
        Impor mutasi rekening <small>CSV atau Excel dari internet banking (KlikBCA, BRImo/CMS, Livin' Mandiri, BNI, …) · impor ulang aman, baris yang sama tidak digandakan</small>
      </header>
      <div className="body rk-impor-isi">
        <label>
          <span>Rekening perusahaan</span>
          <input className="in" list="rk-rekening" placeholder="mis. BCA 123-456-7890" value={rek} onChange={(e) => setRek(e.target.value)} />
          <datalist id="rk-rekening">
            {rekeningAda.map((x) => (
              <option key={x.rekening} value={x.rekening} />
            ))}
          </datalist>
        </label>
        <label>
          <span>File mutasi</span>
          <input ref={ref} className="in" type="file" accept=".csv,.txt,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <button className="btn gold" disabled={busy || !file || !rek.trim()} onClick={() => void kirim()}>
          {busy ? 'Mengimpor…' : 'Impor & cocokkan'}
        </button>
      </div>
    </div>
  );
}

function PilihKandidat({ m, busy, onPilih, onError }: { m: Mutasi; busy: boolean; onPilih: (t: Kandidat) => void; onError: (msg: string) => void }) {
  const [cari, setCari] = useState('');
  const [list, setList] = useState<Kandidat[] | null>(null);
  useEffect(() => {
    const t = setTimeout(
      () => api<Kandidat[]>(`/api/finance/rekonsiliasi/${m.id}/kandidat?q=${encodeURIComponent(cari)}`).then(setList, (e) => onError(e.message)),
      cari ? 300 : 0,
    );
    return () => clearTimeout(t);
  }, [m.id, cari]);
  return (
    <div className="rk-kandidat">
      <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <b>{m.arah === 'keluar' ? 'Pembayaran ke penjual' : 'Pembayaran pembeli logam mulia'} yang belum punya mutasi</b>
        <span className="muted rk-kecil">jumlah sama ditaruh paling atas · ±14 hari dari {tgl(m.tanggal)}</span>
        <span className="grow" />
        <input className="in" style={{ width: 240 }} placeholder="Cari no. transaksi / nama" value={cari} onChange={(e) => setCari(e.target.value)} />
      </div>
      {!list ? (
        <p className="muted">Memuat…</p>
      ) : !list.length ? (
        <p className="muted">Tidak ada pembayaran yang cocok. Bila ini bukan pembayaran transaksi, tandai “Bukan pembayaran”.</p>
      ) : (
        <ul className="rk-kandidat-list">
          {list.map((t) => (
            <li key={t.id}>
              <span>
                <b>{t.no}</b> · {t.nama} · {cabang(t.cabang)}
                <span className="muted rk-kecil">
                  {' '}
                  · dibayar {fmtDate(t.paid_at)}
                  {t.bank ? ` · ${t.bank.bank} ${t.bank.norek}` : ''}
                </span>
              </span>
              <b className={t.sama ? 'rk-sama' : 'rk-beda'}>
                {rupiah(t.total)}
                {!t.sama && <small> (selisih {rupiah(Math.abs(t.total - m.jumlah))})</small>}
              </b>
              <button className="btn sm" disabled={busy} onClick={() => onPilih(t)}>
                Pilih
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
