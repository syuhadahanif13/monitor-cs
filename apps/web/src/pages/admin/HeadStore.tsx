// Head Store: checks every sell transaction of the branch after the customer signed the agreement (BAST),
// before Finance pays. Validasi → the transaction goes up to Finance (transfer) or to CS (cash) and the
// customer's tablet says the money is on its way. Tolak → the transaction is cancelled with a reason.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { STATUS_LABEL, finalPhase, identitas, rupiah, totalTx, type Transaction, type TxStatus } from '@rajaemas/shared';
import { api, getToken } from '../../api';
import { ItemTable, RekeningBadge, TopBar, namaCabang, useToast } from '../../components/ui';
import BranchSwitch from '../../components/BranchSwitch';
import MeteraiInfo from '../../components/Meterai';
import { SignaturePad } from '../../components/SignaturePad';
import AdminLinks from './AdminLinks';
import { ChatTombol } from '../../components/Chat';
import RevisiInfo from '../../components/RevisiInfo';

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Detail for the Head Store: the transaction, plus who rejected it and why (rejected ones). */
type HsTx = Transaction & { penolakan: { alasan: string | null; oleh: string | null; at: string } | null };

interface Row {
  id: string;
  no: string;
  status: TxStatus;
  total: number;
  bank: Transaction['bank'];
  pembayaran: { metode: 'tunai' | 'transfer' } | null;
  demo: boolean;
  created_at: string;
  signed_at: string | null;
  hs_validated_at: string | null;
  hs_validated_nama: string | null;
  paid_at: string | null;
  nama: string;
  counter: string;
  staff: string;
  n_item: number;
  revisi_ke: 'headstore' | 'cs' | null;
  revisi_n: number;
}
interface Data {
  tab: string;
  perlu: { n: number; total: number };
  rows: Row[];
}
const TABS = [
  { key: 'perlu', label: 'Perlu validasi' },
  { key: 'divalidasi', label: 'Sudah divalidasi' },
  { key: 'ditolak', label: 'Ditolak' },
];

export default function HeadStore() {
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
    const t = setInterval(load, 15_000); // new signatures arrive while the page is open
    return () => clearInterval(t);
  }, [tab, query, demo]);
  useEffect(() => {
    // keep a selection only while it is still in the list; else open the first one
    if (data && !data.rows.some((r) => r.id === sel)) setSel(data.rows[0]?.id ?? null);
  }, [data]);

  return (
    <>
      <TopBar
        where={me && <BranchSwitch role={me.staff.role} nama={namaCabang(me.branch.nama)} />}
        right={<AdminLinks role={me?.staff.role ?? 'headstore'} nama={me?.staff.nama} />}
      />
      <div className="page">
        <div className="page-title">
          <h1>Validasi Head Store</h1>
        </div>
        <div className="row hs-summary" style={{ flexWrap: 'wrap', gap: 12, alignItems: 'center', marginBottom: 16 }}>
          <div className="total-card" style={{ padding: '14px 20px', minWidth: 260 }}>
            <div className="eyebrow">Menunggu validasi</div>
            <div style={{ fontSize: 26, fontWeight: 800 }}>{data ? `${data.perlu.n} transaksi` : '…'}</div>
            <div style={{ opacity: 0.85 }}>{data ? rupiah(data.perlu.total) : ''}</div>
          </div>
          <div className="grow muted" style={{ fontSize: 14, minWidth: 240 }}>
            Periksa hasil timbang, kadar, identitas, dan rekening tujuan. Setelah divalidasi, transaksi naik ke <b>Finance</b> (transfer) atau
            ke <b>CS</b> (tunai), dan tablet pelanggan menampilkan bahwa dana sedang diproses.
          </div>
        </div>

        <div className="row" style={{ flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: 16 }}>
          <div className="chips">
            {TABS.map((t) => (
              <button key={t.key} type="button" className={`chip ${tab === t.key ? 'on' : ''}`} onClick={() => setTab(t.key)}>
                {t.label}
                {t.key === 'perlu' && data?.perlu.n ? ` (${data.perlu.n})` : ''}
              </button>
            ))}
          </div>
          <input className="in" style={{ width: 260 }} placeholder="Cari no. transaksi / nama penjual" value={query} onChange={(e) => setQuery(e.target.value)} />
          {tab !== 'perlu' && (
            <label className="muted" style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
              <input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /> tampilkan demo
            </label>
          )}
        </div>

        <div className="hs-grid">
          <div className="card hs-list">
            {!data ? (
              <div className="body muted">Memuat…</div>
            ) : !data.rows.length ? (
              <div className="body muted">{tab === 'perlu' ? 'Tidak ada transaksi yang menunggu validasi.' : 'Belum ada transaksi.'}</div>
            ) : (
              data.rows.map((r) => (
                <button key={r.id} type="button" className={`hs-row ${sel === r.id ? 'sel' : ''}`} onClick={() => setSel(r.id)}>
                  <div className="row" style={{ alignItems: 'baseline', gap: 8 }}>
                    <b className="grow">{r.nama}</b>
                    <b>{rupiah(r.total)}</b>
                  </div>
                  <div className="muted" style={{ fontSize: 13 }}>
                    {r.no} · {r.n_item} item · {r.pembayaran?.metode === 'tunai' ? 'tunai' : `transfer ${r.bank?.bank ?? ''}`}
                    {r.demo && <span className="pill live" style={{ marginLeft: 6 }}>DEMO</span>}
                    {r.revisi_ke && <span className="pill revisi" style={{ marginLeft: 6 }}>{r.revisi_ke === 'cs' ? 'Revisi di CS' : 'Perlu revisi'}</span>}
                  </div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {r.counter} · CS {r.staff} · {fmtDate(r.signed_at ?? r.created_at)}
                    {r.hs_validated_at && ` · divalidasi ${fmtDate(r.hs_validated_at)}`}
                  </div>
                </button>
              ))
            )}
          </div>
          <div className="hs-detail">
            {sel ? (
              <Detail key={sel} id={sel} onDone={(msg) => (showToast(msg), load())} onError={(m) => showToast(m)} />
            ) : (
              <div className="card">
                <div className="body muted">Pilih transaksi di daftar.</div>
              </div>
            )}
          </div>
        </div>
      </div>
      {toast}
    </>
  );
}

function Detail({ id, onDone, onError }: { id: string; onDone: (msg: string) => void; onError: (msg: string) => void }) {
  const nav = useNavigate();
  const [tx, setTx] = useState<HsTx | null>(null);
  const [catatan, setCatatan] = useState('');
  const [ttd, setTtd] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const muat = () => void api<HsTx>(`/api/headstore/tx/${id}`).then(setTx, (e) => onError(e.message));
  useEffect(muat, [id]);
  if (!tx) return <div className="card"><div className="body muted">Memuat…</div></div>;

  const total = totalTx(tx, 'final');
  const tunai = tx.pembayaran?.metode === 'tunai';
  const idn = identitas(tx.customer);
  const act = async (path: string, body: unknown, msg: string) => {
    setBusy(true);
    try {
      await api(`/api/headstore/tx/${tx.id}/${path}`, { body });
      onDone(msg);
    } catch (e: any) {
      onError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const openKtp = async () => {
    const res = await fetch(`/api/tx/${tx.id}/ktp`, { headers: { authorization: `Bearer ${getToken()}` } });
    if (!res.ok) return onError('Foto identitas tidak bisa dibuka');
    window.open(URL.createObjectURL(await res.blob()), '_blank');
  };

  return (
    <>
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="body">
          <div className="row" style={{ alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div className="eyebrow grow">{tx.no}</div>
            <span className={`pill ${tx.status === 'menunggu_validasi' ? 'live' : tx.status === 'batal' ? 'bad' : 'ok'}`}>{STATUS_LABEL[tx.status]}</span>
          </div>
          <h2 style={{ margin: '4px 0' }}>{tx.customer.nama}</h2>
          <div className="muted" style={{ fontSize: 14 }}>
            {idn.label} {idn.nomor} · {tx.customer.hp || 'tanpa HP'}
            {tx.hasKtp && (
              <>
                {' '}·{' '}
                <a href="#" onClick={(e) => (e.preventDefault(), void openKtp())}>
                  lihat {idn.dokumen}
                </a>
              </>
            )}
            {tx.idv?.result === 'verified' && <span className="pill ok" style={{ marginLeft: 6 }}>✓ Dukcapil</span>}
            {tx.idv?.result === 'override' && (
              <span className="pill bad" style={{ marginLeft: 6 }} title={tx.idv.alasan}>
                Tanpa verifikasi Dukcapil
              </span>
            )}
          </div>
          {tx.customer.alamat && (
            <div className="hs-alamat">
              <span className="ms" aria-hidden>
                home
              </span>
              {tx.customer.alamat}
            </div>
          )}
          <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
            {tx.counter.nama} · dilayani {tx.staff.nama} · {fmtDate(tx.createdAt)}
            {tx.survey && <> · {tx.survey.kepemilikan ?? '–'}</>}
          </div>
          <div className="row" style={{ flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 10 }}>
            {tx.documents.map((d) => (
              <a key={d.no} className="btn ghost sm" style={{ textDecoration: 'none' }} href={d.url} target="_blank" rel="noreferrer">
                {d.kind === 'kepemilikan' ? 'Surat kepemilikan' : d.kind === 'persetujuan' ? 'Surat persetujuan (BAST)' : d.no} ↗
              </a>
            ))}
            {tx.notaUrl && (
              <a className="btn ghost sm" style={{ textDecoration: 'none' }} href={tx.notaUrl} target="_blank" rel="noreferrer">
                Nota ↗
              </a>
            )}
            <MeteraiInfo tx={tx} run={(fn, ok) => fn().then(() => (ok && onError(ok), muat()), (e) => onError(e.message))} />
          </div>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <header>
          Hasil pemeriksaan <small>awal → final</small>
        </header>
        <ItemTable tx={tx} phase="validasi" />
        <div className="body hs-photos">
          {tx.items.map((it) => {
            const p = finalPhase(it);
            const foto = p.foto ?? it.awal.foto;
            return (
              <figure key={it.id}>
                {foto ? <a href={foto} target="_blank" rel="noreferrer"><img src={foto} alt={`Foto item ${it.no}`} /></a> : <div className="hs-nofoto">tanpa foto</div>}
                <figcaption>
                  Item {it.no} · {it.nama}
                  {p.beratFoto && (
                    <>
                      {' '}· <a href={p.beratFoto} target="_blank" rel="noreferrer">foto timbangan</a>
                    </>
                  )}
                </figcaption>
              </figure>
            );
          })}
        </div>
      </div>

      <div className="total-card" style={{ marginBottom: 16 }}>
        <div className="eyebrow">{tunai ? 'Dibayar tunai di counter' : 'Transfer ke rekening penjual'}</div>
        <div className="big">{rupiah(total)}</div>
        {tx.bank && (
          <div style={{ fontSize: 15 }}>
            {tx.bank.bank} · <b style={{ letterSpacing: 1 }}>{tx.bank.norek}</b> a.n. {tx.bank.atasNama}
            <div style={{ marginTop: 6 }}>
              <RekeningBadge v={tx.bank.validasi} />
            </div>
          </div>
        )}
      </div>

      <div className="card">
        <div className="body">
          {tx.revisi && <div style={{ marginBottom: 12 }}><RevisiInfo r={tx.revisi} /></div>}
          <div style={{ marginBottom: 12 }}>
            <ChatTombol txId={tx.id} label="Chat dengan Finance / CS tentang transaksi ini" />
          </div>
          {tx.status === 'menunggu_validasi' && (
            <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
              <button className="btn sm" onClick={() => nav(`/revisi/${tx.id}`)}>
                <span className="ms" aria-hidden>undo</span> Revisi data
              </button>
              {tx.revisi?.ke !== 'cs' && (
                <button
                  className="btn ghost sm"
                  disabled={busy}
                  onClick={() => {
                    const alasan = prompt('Apa yang perlu diperbaiki CS? (CS bisa mengubah data transaksi ini sampai selesai merevisi)', tx.revisi?.ke ? tx.revisi.alasan : '');
                    if (alasan) void act('kembalikan', { ke: 'cs', alasan }, `${tx.no} dikembalikan ke CS untuk revisi`);
                  }}
                >
                  Minta CS merevisi
                </button>
              )}
            </div>
          )}
          {tx.status === 'menunggu_validasi' && tx.revisi?.ke === 'cs' ? (
            <p className="muted" style={{ margin: 0 }}>
              Menunggu CS <b>{tx.staff.nama}</b> menyelesaikan revisi. Validasi bisa dilakukan setelah CS mengirimnya kembali.
            </p>
          ) : tx.status === 'menunggu_validasi' ? (
            <>
              <div className="ttd-urutan">
                <span className="ok">✓ Pelanggan</span>
                <span className={tx.ttdCs ? 'ok' : 'wait'}>{tx.ttdCs ? `✓ CS (${tx.ttdCs.nama ?? tx.staff.nama})` : '… CS belum tanda tangan'}</span>
                <span className="wait">Head Store</span>
              </div>
              {!tx.ttdCs && !tx.demo ? (
                <p className="error" style={{ marginTop: 8 }}>
                  CS <b>{tx.staff.nama}</b> belum menandatangani nota. Validasi bisa dilakukan setelah CS menandatangani di konsolnya.
                </p>
              ) : (
                <>
                  <label className="f">Tanda tangan Head Store (Diperiksa oleh){tx.demo ? ' — opsional untuk demo' : ''}</label>
                  <SignaturePad onChange={setTtd} />
                </>
              )}
              <label className="f">Catatan Head Store (opsional)</label>
              <textarea className="in" rows={2} value={catatan} maxLength={300} onChange={(e) => setCatatan(e.target.value)} style={{ width: '100%' }} />
              <div className="row" style={{ gap: 10, marginTop: 12, flexWrap: 'wrap' }}>
                <button
                  className="btn danger lg"
                  disabled={busy}
                  onClick={() => {
                    const alasan = prompt('Alasan menolak transaksi ini? (transaksi dibatalkan)');
                    if (alasan) void act('tolak', { alasan }, `${tx.no} ditolak`);
                  }}
                >
                  Tolak
                </button>
                <span className="grow" />
                <button
                  className="btn gold lg"
                  disabled={busy || (!tx.demo && (!tx.ttdCs || !ttd))}
                  title={!tx.demo && !ttd ? 'Tanda tangani dulu' : undefined}
                  onClick={() => void act('validasi', { catatan, ttd }, `${tx.no} divalidasi — diteruskan ke ${tunai ? 'CS (tunai)' : 'Finance'}`)}
                >
                  ✓ Validasi · teruskan ke {tunai ? 'CS (tunai)' : 'Finance'}
                </button>
              </div>
            </>
          ) : tx.headStore ? (
            <p style={{ margin: 0 }}>
              ✓ Divalidasi <b>{tx.headStore.by}</b> · {fmtDate(tx.headStore.validatedAt)}
              {tx.headStore.catatan && <> — “{tx.headStore.catatan}”</>}
              <br />
              <span className="muted">
                {tx.status === 'lunas' ? `Dana sudah dibayarkan${tx.paidBy ? ` oleh ${tx.paidBy}` : ''}.` : tunai ? 'Menunggu CS menyerahkan uang tunai.' : 'Menunggu Finance mentransfer.'}
              </span>
              {tx.status === 'menunggu_pembayaran' && !tx.paidAt && (
                <>
                  <br />
                  <button
                    className="btn ghost sm"
                    style={{ marginTop: 8 }}
                    disabled={busy}
                    onClick={() => {
                      const alasan = prompt('Alasan menarik transaksi ini untuk revisi? (Finance belum bisa membayar sampai divalidasi lagi)');
                      if (alasan) void act('kembalikan', { ke: 'headstore', alasan }, `${tx.no} ditarik untuk revisi`);
                    }}
                  >
                    <span className="ms" aria-hidden>undo</span> Tarik untuk revisi
                  </button>
                </>
              )}
              {tx.invalid ? (
                <span className="hs-tolak" style={{ display: 'block', marginTop: 10 }}>
                  <b>⛔ Diinvalidasi{tx.invalid.oleh ? ` oleh ${tx.invalid.oleh}` : ''}</b> · {fmtDate(tx.invalid.at)}
                  <br />
                  Alasan: <b>{tx.invalid.alasan}</b>. Nota dan surat transaksi ini tertulis TIDAK BERLAKU.
                </span>
              ) : (
                tx.status === 'lunas' && (
                  <button
                    className="btn danger sm"
                    style={{ display: 'block', marginTop: 10 }}
                    disabled={busy}
                    onClick={() => {
                      const alasan = prompt('Alasan invalidasi transaksi yang sudah dibayar ini? (minimal 10 huruf)\nNota dan suratnya akan tertulis TIDAK BERLAKU. Tidak bisa dibatalkan.');
                      if (alasan) void act('invalidasi', { alasan }, `${tx.no} diinvalidasi`);
                    }}
                  >
                    Invalidasi transaksi
                  </button>
                )
              )}
            </p>
          ) : (
            <div className="hs-tolak">
              <div>
                <b>✕ Ditolak{tx.penolakan?.oleh ? ` oleh ${tx.penolakan.oleh}` : ''}</b>
                {tx.penolakan?.at && <span className="muted"> · {fmtDate(tx.penolakan.at)}</span>}
              </div>
              <div>
                Alasan: <b>{tx.penolakan?.alasan || '–'}</b>
              </div>
              <div className="muted" style={{ fontSize: 13 }}>
                Transaksi dibatalkan; emas dikembalikan kepada pelanggan.
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
