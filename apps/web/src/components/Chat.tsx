// Chat Finance ↔ Head Store ↔ CS: a floating button with the unread count, opening a panel with two kinds of room,
// chosen with the tabs at the top: per transaction (one transaction, e.g. a revision) or per branch (anything else).
// Pages open a room directly with bukaChat('tx:<id>') (e.g. the Chat button on a transaction).
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api';

type Jenis = 'tx' | 'cabang';
interface Ruang {
  kunci: string;
  jenis: Jenis;
  judul: string;
  sub: string;
  akhir: { nama: string; role: string; teks: string } | null;
  at: string;
  belum: number;
}
interface Pesan {
  id: string;
  nama: string;
  role: string;
  teks: string;
  at: string;
  saya: boolean;
}
interface Isi {
  kunci: string;
  jenis: Jenis;
  judul: string;
  sub: string;
  pesan: Pesan[];
}
interface Belum {
  tx: number;
  cabang: number;
  total: number;
}

const PERAN: Record<string, string> = { finance: 'Finance', superadmin: 'Admin pusat', headstore: 'Head Store', cs: 'CS', admin: 'Admin cabang' };
export const PERAN_CHAT = Object.keys(PERAN);
const KUNCI_JENIS = 'chat-jenis';

/** Opens the chat panel on a room: 'tx:<transaction id>' or 'cabang:<branch id>'. */
export const bukaChat = (kunci: string) => window.dispatchEvent(new CustomEvent('buka-chat', { detail: kunci }));

/** A button that opens the chat of one transaction. */
export function ChatTombol({ txId, label = 'Chat transaksi' }: { txId: string; label?: string }) {
  return (
    <button type="button" className="btn ghost sm" onClick={() => bukaChat(`tx:${txId}`)}>
      <span className="ms" aria-hidden>
        chat
      </span>{' '}
      {label}
    </button>
  );
}

const jam = (iso: string) => {
  const d = new Date(iso);
  const hariIni = new Date().toDateString() === d.toDateString();
  return hariIni
    ? d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

export default function ChatWidget({ role }: { role: string }) {
  const [buka, setBuka] = useState(false);
  const [jenis, setJenis] = useState<Jenis>(() => (localStorage.getItem(KUNCI_JENIS) === 'cabang' ? 'cabang' : 'tx'));
  const [ruang, setRuang] = useState<string | null>(null);
  const [belum, setBelum] = useState<Belum>({ tx: 0, cabang: 0, total: 0 });

  const muatBelum = () => api<Belum>('/api/chat/belum').then(setBelum, () => {});
  useEffect(() => {
    void muatBelum();
    const t = setInterval(muatBelum, buka ? 8_000 : 20_000);
    return () => clearInterval(t);
  }, [buka]);
  useEffect(() => {
    const dengar = (e: Event) => {
      const k = String((e as CustomEvent).detail ?? '');
      if (k.startsWith('cabang:') || k.startsWith('tx:')) setJenis(k.startsWith('tx:') ? 'tx' : 'cabang');
      setRuang(k || null);
      setBuka(true);
    };
    window.addEventListener('buka-chat', dengar);
    return () => window.removeEventListener('buka-chat', dengar);
  }, []);
  const pilihJenis = (j: Jenis) => {
    setJenis(j);
    setRuang(null);
    localStorage.setItem(KUNCI_JENIS, j);
  };

  return createPortal(
    <>
      {!buka && (
        <button type="button" className="chat-fab" onClick={() => setBuka(true)} aria-label={`Chat${belum.total ? `, ${belum.total} belum dibaca` : ''}`} title="Chat">
          <span className="ms" aria-hidden>
            forum
          </span>
          {belum.total > 0 && <b className="chat-badge">{belum.total > 99 ? '99+' : belum.total}</b>}
        </button>
      )}
      {buka && (
        <aside className="chat-panel" role="dialog" aria-label="Chat">
          {ruang ? (
            <RuangChat kunci={ruang} kembali={() => (setRuang(null), void muatBelum())} tutup={() => (setBuka(false), setRuang(null))} dibaca={muatBelum} />
          ) : (
            <>
              <header className="chat-kepala">
                <b>Chat</b>
                <button type="button" className="icon-btn" aria-label="Tutup chat" onClick={() => setBuka(false)}>
                  <span className="ms">close</span>
                </button>
              </header>
              <div className="chat-jenis" role="tablist" aria-label="Jenis chat">
                {(
                  [
                    ['tx', 'Per transaksi', belum.tx],
                    ['cabang', 'Per cabang', belum.cabang],
                  ] as const
                ).map(([j, label, n]) => (
                  <button key={j} type="button" role="tab" aria-selected={jenis === j} className={jenis === j ? 'on' : ''} onClick={() => pilihJenis(j)}>
                    {label}
                    {n > 0 && <b className="chat-badge kecil">{n}</b>}
                  </button>
                ))}
              </div>
              <DaftarRuang jenis={jenis} role={role} pilih={setRuang} />
            </>
          )}
        </aside>
      )}
    </>,
    document.body,
  );
}

function DaftarRuang({ jenis, role, pilih }: { jenis: Jenis; role: string; pilih: (k: string) => void }) {
  const [rows, setRows] = useState<Ruang[] | null>(null);
  const [cari, setCari] = useState('');
  const [cabang, setCabang] = useState<{ id: string; kode: string; nama: string }[]>([]);
  const pusat = role === 'finance' || role === 'superadmin';
  useEffect(() => {
    let batal = false;
    const muat = () =>
      api<Ruang[]>(`/api/chat/ruang?jenis=${jenis}&q=${encodeURIComponent(cari)}`).then(
        (r) => !batal && setRows(r),
        () => !batal && setRows([]),
      );
    const t0 = setTimeout(muat, cari ? 300 : 0);
    const t = setInterval(muat, 10_000);
    return () => {
      batal = true;
      clearTimeout(t0);
      clearInterval(t);
    };
  }, [jenis, cari]);
  useEffect(() => {
    if (jenis === 'cabang') api<typeof cabang>('/api/chat/cabang').then(setCabang, () => {});
  }, [jenis]);

  return (
    <div className="chat-daftar">
      {jenis === 'cabang' &&
        (pusat ? (
          <select className="in" value="" onChange={(e) => e.target.value && pilih(`cabang:${e.target.value}`)} aria-label="Mulai chat dengan cabang">
            <option value="">+ Mulai chat dengan cabang…</option>
            {cabang.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nama}
              </option>
            ))}
          </select>
        ) : (
          cabang[0] &&
          !rows?.some((r) => r.kunci === `cabang:${cabang[0].id}`) && (
            <button type="button" className="btn ghost sm" onClick={() => pilih(`cabang:${cabang[0].id}`)}>
              + Mulai chat cabang dengan Finance
            </button>
          )
        ))}
      <input className="in" type="search" placeholder={jenis === 'tx' ? 'Cari no. transaksi, pelanggan, cabang' : 'Cari cabang'} value={cari} onChange={(e) => setCari(e.target.value)} />
      {!rows ? (
        <p className="muted">Memuat…</p>
      ) : rows.length === 0 ? (
        <p className="muted chat-kosong">
          {jenis === 'tx'
            ? 'Belum ada chat transaksi. Buka transaksi lalu tekan “Chat transaksi” untuk bertanya tentang transaksi itu.'
            : 'Belum ada chat cabang.'}
        </p>
      ) : (
        <ul>
          {rows.map((r) => (
            <li key={r.kunci}>
              <button type="button" onClick={() => pilih(r.kunci)} className={r.belum ? 'belum' : ''}>
                <span className="chat-baris">
                  <b>{r.judul}</b>
                  <small>{jam(r.at)}</small>
                </span>
                {r.sub && <small className="muted">{r.sub}</small>}
                <span className="chat-baris">
                  <span className="chat-cuplik">{r.akhir ? `${r.akhir.nama}: ${r.akhir.teks}` : ''}</span>
                  {r.belum > 0 && <b className="chat-badge kecil">{r.belum}</b>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RuangChat({ kunci, kembali, tutup, dibaca }: { kunci: string; kembali: () => void; tutup: () => void; dibaca: () => void }) {
  const [isi, setIsi] = useState<Isi | null>(null);
  const [galat, setGalat] = useState('');
  const [teks, setTeks] = useState('');
  const [kirimBusy, setKirimBusy] = useState(false);
  const akhir = useRef<string | null>(null);
  const bawah = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let batal = false;
    akhir.current = null;
    setIsi(null);
    setGalat('');
    const muat = async () => {
      try {
        const sejak = akhir.current;
        const d = await api<Isi>(`/api/chat/pesan?ruang=${encodeURIComponent(kunci)}${sejak ? `&sejak=${encodeURIComponent(sejak)}` : ''}`);
        if (batal) return;
        setIsi((lama) => {
          const ada = new Set((lama?.pesan ?? []).map((p) => p.id));
          const pesan = sejak && lama ? [...lama.pesan, ...d.pesan.filter((p) => !ada.has(p.id))] : d.pesan;
          if (pesan.length) akhir.current = pesan[pesan.length - 1].at;
          return { ...d, pesan };
        });
        if (d.pesan.length) dibaca();
      } catch (e: any) {
        if (!batal) setGalat(e.message);
      }
    };
    void muat();
    const t = setInterval(muat, 4_000);
    return () => {
      batal = true;
      clearInterval(t);
    };
  }, [kunci]);
  const n = isi?.pesan.length ?? 0;
  useEffect(() => {
    // a block, not an arrow expression: newer browsers return a Promise from scrollIntoView, and an effect may only return a cleanup
    bawah.current?.scrollIntoView({ block: 'end' });
  }, [n]);

  const kirim = async () => {
    const t = teks.trim();
    if (!t || kirimBusy) return;
    setKirimBusy(true);
    try {
      const p = await api<Pesan>('/api/chat/pesan', { body: { ruang: kunci, teks: t } });
      setTeks('');
      setIsi((lama) => (lama && !lama.pesan.some((x) => x.id === p.id) ? { ...lama, pesan: [...lama.pesan, p] } : lama));
      akhir.current = p.at;
    } catch (e: any) {
      setGalat(e.message);
    } finally {
      setKirimBusy(false);
    }
  };

  return (
    <>
      <header className="chat-kepala">
        <button type="button" className="icon-btn" aria-label="Kembali ke daftar chat" onClick={kembali}>
          <span className="ms">arrow_back</span>
        </button>
        <span className="chat-judul">
          <b>{isi?.judul ?? 'Chat'}</b>
          {isi?.sub && <small>{isi.sub}</small>}
        </span>
        <button type="button" className="icon-btn" aria-label="Tutup chat" onClick={tutup}>
          <span className="ms">close</span>
        </button>
      </header>
      <div className="chat-pesan">
        {galat && !isi ? (
          <p className="muted">{galat}</p>
        ) : !isi ? (
          <p className="muted">Memuat…</p>
        ) : isi.pesan.length === 0 ? (
          <p className="muted chat-kosong">
            Belum ada pesan. {isi.jenis === 'tx' ? 'Tulis pertanyaan tentang transaksi ini' : 'Tulis pesan untuk cabang ini'}; Finance, Head Store, dan CS
            cabangnya bisa membaca dan membalas.
          </p>
        ) : (
          isi.pesan.map((p) => (
            <div key={p.id} className={`chat-gelembung ${p.saya ? 'saya' : ''}`}>
              {!p.saya && (
                <small className="chat-pengirim">
                  {p.nama} · {PERAN[p.role] ?? p.role}
                </small>
              )}
              <span>{p.teks}</span>
              <small className="chat-waktu">{jam(p.at)}</small>
            </div>
          ))
        )}
        <div ref={bawah} />
      </div>
      {galat && isi && <p className="chat-galat">{galat}</p>}
      <form
        className="chat-tulis"
        onSubmit={(e) => {
          e.preventDefault();
          void kirim();
        }}
      >
        <textarea
          className="in"
          rows={1}
          maxLength={2000}
          placeholder="Tulis pesan…"
          value={teks}
          onChange={(e) => setTeks(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void kirim();
            }
          }}
        />
        <button type="submit" className="btn" disabled={!teks.trim() || kirimBusy} aria-label="Kirim">
          <span className="ms">send</span>
        </button>
      </form>
    </>
  );
}
