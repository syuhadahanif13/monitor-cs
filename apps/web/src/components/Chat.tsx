// Chat Finance ↔ Head Store ↔ CS, laid out like the Finance monitoring v2 prototype: a floating button with the unread
// count opens a side panel ("Pesan"). A conversation is about one transaction or one branch, and is either Finance ↔ CS
// or Finance ↔ Head Store; Finance sees both (tabs Semua / CS / Head store), CS and Head Store only their own.
// Messages carry text, a photo/PDF, or a transaction card. A new message elsewhere pops up at the top right.
// Pages open a conversation with bukaChat('tx:<id>:cs') (party optional: the account's own).
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { STATUS_LABEL, rupiah, type TxStatus } from '@rajaemas/shared';
import { api } from '../api';
import { pollSaatTerlihat } from '../poll';

type Pihak = 'cs' | 'hs';
interface Kartu {
  id: string;
  no: string;
  nama: string;
  cabang: string;
  total: number | null;
  status: TxStatus;
}
interface Ruang {
  kunci: string;
  jenis: 'tx' | 'cabang';
  pihak: Pihak;
  judul: string;
  sub: string;
  akhir: { nama: string; role: string; teks: string; saya: boolean } | null;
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
  lampiran: { url: string; nama: string } | null;
  kartu: Kartu | null;
}
interface Isi {
  kunci: string;
  jenis: 'tx' | 'cabang';
  pihak: Pihak;
  judul: string;
  sub: string;
  tx: Kartu | null;
  pesan: Pesan[];
}
interface Belum {
  total: number;
  cs: number;
  hs: number;
  terbaru: { id: string; at: string; kunci: string; nama: string; role: string; teks: string; judul: string } | null;
}

const PERAN: Record<string, string> = { finance: 'Finance', superadmin: 'Admin pusat', headstore: 'Head store', cs: 'CS', admin: 'Admin cabang' };
export const PERAN_CHAT = Object.keys(PERAN);
const PIHAK: Record<Pihak, string> = { cs: 'CS', hs: 'Head store' };
/** Roles that take part in both conversations of a room (and so pick the party). */
const duaPihak = (role: string) => role === 'finance' || role === 'superadmin' || role === 'admin';

/** Opens the chat panel on a conversation: 'tx:<id>[:cs|:hs]' or 'cabang:<id>[:cs|:hs]'. */
export const bukaChat = (kunci: string) => window.dispatchEvent(new CustomEvent('buka-chat', { detail: kunci }));

// The page that can show a transaction (Finance) registers here; the transaction card in a conversation then opens it.
let bukaTx: ((id: string) => void) | null = null;
export function dengarBukaTx(fn: (id: string) => void) {
  bukaTx = fn;
  return () => {
    if (bukaTx === fn) bukaTx = null;
  };
}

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

const statusTx = (s: TxStatus) => (s === 'menunggu_pembayaran' ? 'Perlu dibayar' : s === 'lunas' ? 'Selesai' : STATUS_LABEL[s] ?? s);
const kelasStatus = (s: TxStatus) => (s === 'menunggu_pembayaran' ? 'wait' : s === 'lunas' || s === 'dibayar' ? 'ok' : s === 'batal' ? 'bad' : '');
const hariKey = (iso: string) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });
const jamSaja = (iso: string) => new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' });
const tglSaja = (iso: string) => new Date(iso).toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Jakarta' });
const waktuDaftar = (iso: string) => (hariKey(iso) === hariKey(new Date().toISOString()) ? jamSaja(iso) : tglSaja(iso));
const labelHari = (iso: string) => {
  const k = hariKey(iso);
  if (k === hariKey(new Date().toISOString())) return 'Hari ini';
  if (k === hariKey(new Date(Date.now() - 86_400_000).toISOString())) return 'Kemarin';
  return tglSaja(iso);
};
const bacaFile = (f: File) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = rej;
    r.readAsDataURL(f);
  });
const gambar = (u: string) => !/\.pdf(\?|$)/i.test(u);

type Tampil = { v: 'daftar' } | { v: 'ruang'; kunci: string } | { v: 'baru' };

export default function ChatWidget({ role }: { role: string }) {
  const [buka, setBuka] = useState(false);
  const [tampil, setTampil] = useState<Tampil>({ v: 'daftar' });
  const [belum, setBelum] = useState<Belum>({ total: 0, cs: 0, hs: 0, terbaru: null });
  const [toast, setToast] = useState<Belum['terbaru']>(null);
  const terakhir = useRef<string | null | undefined>(undefined);
  const lihat = useRef<string | null>(null);
  lihat.current = buka && tampil.v === 'ruang' ? tampil.kunci : null;

  const muatBelum = () =>
    api<Belum>('/api/chat/belum').then((b) => {
      setBelum(b);
      window.dispatchEvent(new CustomEvent('chat-belum', { detail: b.total }));
      const at = b.terbaru?.at ?? null;
      // a message newer than any seen before, in a conversation that is not open: pop-up (an older unread one that
      // surfaces because another conversation was read is not news)
      if (terakhir.current !== undefined && at && (!terakhir.current || at > terakhir.current) && b.terbaru!.kunci !== lihat.current) setToast(b.terbaru);
      if (at && (!terakhir.current || at > terakhir.current)) terakhir.current = at;
      else if (terakhir.current === undefined) terakhir.current = at;
    }, () => {});
  useEffect(() => {
    void muatBelum();
    // Chat has no push channel: poll, slower than before and only while the tab is visible.
    return pollSaatTerlihat(muatBelum, buka ? 20_000 : 60_000);
  }, [buka]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 8_000);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    const dengar = (e: Event) => {
      const k = String((e as CustomEvent).detail ?? '');
      setTampil(k ? { v: 'ruang', kunci: k } : { v: 'daftar' });
      setBuka(true);
    };
    window.addEventListener('buka-chat', dengar);
    return () => window.removeEventListener('buka-chat', dengar);
  }, []);
  useEffect(() => {
    if (!buka) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setBuka(false);
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [buka]);
  const tutup = () => (setBuka(false), setTampil({ v: 'daftar' }));
  const buka2 = (kunci: string) => (setTampil({ v: 'ruang', kunci }), setBuka(true), setToast(null));

  return createPortal(
    <>
      {!buka && (
        <button type="button" className="chat-fab" onClick={() => setBuka(true)} aria-label={`Pesan${belum.total ? `, ${belum.total} belum dibaca` : ''}`} title="Pesan">
          <span className="ms" aria-hidden>
            chat
          </span>
          {belum.total > 0 && <b className="chat-badge">{belum.total > 99 ? '99+' : belum.total}</b>}
        </button>
      )}
      {toast && (
        <div className={`chat-toast ${buka ? 'geser' : ''}`} role="status">
          <button type="button" className="chat-toast-isi" onClick={() => buka2(toast.kunci)}>
            <span className="chat-av">
              <span className="ms" aria-hidden>
                chat
              </span>
            </span>
            <span>
              <b>{duaPihak(role) ? `${toast.nama} · ${PERAN[toast.role] ?? toast.role}` : `Pesan baru dari ${PERAN[toast.role] ?? toast.role}`}</b>
              <small>{toast.judul}</small>
              <span>{toast.teks}</span>
            </span>
          </button>
          <button type="button" className="icon-btn" aria-label="Tutup pemberitahuan" onClick={() => setToast(null)}>
            <span className="ms">close</span>
          </button>
        </div>
      )}
      {buka && (
        <div className="chat-latar" onClick={tutup}>
          <aside className="chat-panel" role="dialog" aria-label="Pesan" onClick={(e) => e.stopPropagation()}>
            {tampil.v === 'ruang' ? (
              <RuangChat kunci={tampil.kunci} role={role} kembali={() => (setTampil({ v: 'daftar' }), void muatBelum())} tutup={tutup} dibaca={muatBelum} />
            ) : tampil.v === 'baru' ? (
              <PesanBaru role={role} kembali={() => setTampil({ v: 'daftar' })} tutup={tutup} terkirim={(k) => setTampil({ v: 'ruang', kunci: k })} />
            ) : (
              <DaftarRuang role={role} belum={belum} pilih={(k) => setTampil({ v: 'ruang', kunci: k })} baru={() => setTampil({ v: 'baru' })} tutup={tutup} />
            )}
          </aside>
        </div>
      )}
    </>,
    document.body,
  );
}

function Kepala({ judul, kembali, tutup }: { judul: string; kembali?: () => void; tutup: () => void }) {
  return (
    <header className="chat-kepala">
      {kembali && (
        <button type="button" className="icon-btn" aria-label="Kembali ke daftar pesan" onClick={kembali}>
          <span className="ms">arrow_back</span>
        </button>
      )}
      <b className="chat-judul">{judul}</b>
      <button type="button" className="icon-btn" aria-label="Tutup pesan" onClick={tutup}>
        <span className="ms">close</span>
      </button>
    </header>
  );
}

function Avatar({ jenis }: { jenis: 'tx' | 'cabang' }) {
  return (
    <span className={`chat-av ${jenis === 'cabang' ? 'cab' : ''}`}>
      <span className="ms" aria-hidden>
        {jenis === 'tx' ? 'receipt_long' : 'storefront'}
      </span>
    </span>
  );
}

function DaftarRuang({ role, belum, pilih, baru, tutup }: { role: string; belum: Belum; pilih: (k: string) => void; baru: () => void; tutup: () => void }) {
  const dua = duaPihak(role);
  const [rows, setRows] = useState<Ruang[] | null>(null);
  const [tab, setTab] = useState<'' | Pihak>('');
  const [cari, setCari] = useState('');
  const [hanyaBelum, setHanyaBelum] = useState(false);
  useEffect(() => {
    let batal = false;
    const muat = () =>
      api<Ruang[]>(`/api/chat/ruang?q=${encodeURIComponent(cari)}`).then(
        (r) => !batal && setRows(r),
        () => !batal && setRows([]),
      );
    const t0 = setTimeout(muat, cari ? 300 : 0);
    const henti = pollSaatTerlihat(muat, 30_000);
    return () => {
      batal = true;
      clearTimeout(t0);
      henti();
    };
  }, [cari, belum.total]);
  const diTab = (rows ?? []).filter((r) => !tab || r.pihak === tab);
  const tampil = diTab.filter((r) => !hanyaBelum || r.belum > 0);
  const nBelum = diTab.filter((r) => r.belum > 0).length;

  return (
    <>
      <Kepala judul="Pesan" tutup={tutup} />
      {dua && (
        <div className="chat-tab" role="tablist" aria-label="Percakapan dengan">
          {(
            [
              ['', 'Semua'],
              ['cs', 'CS'],
              ['hs', 'Head store'],
            ] as const
          ).map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
              {label} ({(rows ?? []).filter((r) => !k || r.pihak === k).length})
            </button>
          ))}
        </div>
      )}
      <div className="chat-alat">
        <label className="chat-cari">
          <span className="ms" aria-hidden>
            search
          </span>
          <input type="search" placeholder="Cari no. atau cabang" value={cari} onChange={(e) => setCari(e.target.value)} aria-label="Cari percakapan" />
        </label>
        <button type="button" className={`chat-pil ${hanyaBelum ? 'on' : ''}`} aria-pressed={hanyaBelum} onClick={() => setHanyaBelum(!hanyaBelum)}>
          Belum dibaca ({nBelum})
        </button>
      </div>
      <div className="chat-daftar">
        {!rows ? (
          <p className="muted chat-kosong">Memuat…</p>
        ) : !tampil.length ? (
          <p className="muted chat-kosong">
            {cari || hanyaBelum ? 'Tidak ada percakapan yang cocok.' : 'Belum ada percakapan. Tekan tombol pensil untuk mulai bertanya tentang transaksi atau cabang.'}
          </p>
        ) : (
          <ul>
            {tampil.map((r) => (
              <li key={r.kunci}>
                <button type="button" onClick={() => pilih(r.kunci)} className={r.belum ? 'belum' : ''}>
                  <Avatar jenis={r.jenis} />
                  <span className="chat-baris-isi">
                    <span className="chat-baris">
                      {dua && <span className={`chat-chip ${r.pihak}`}>{PIHAK[r.pihak]}</span>}
                      <b className="chat-baris-judul">{r.judul}</b>
                      <small>{waktuDaftar(r.at)}</small>
                    </span>
                    <span className="chat-baris">
                      <span className="chat-cuplik">
                        {r.akhir ? `${r.akhir.saya ? 'Anda: ' : ''}${r.akhir.teks}` : 'Belum ada pesan'}
                      </span>
                      {r.belum > 0 && <b className="chat-badge kecil">{r.belum}</b>}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <button type="button" className="chat-tulis-baru" onClick={baru} aria-label="Pesan baru" title="Pesan baru">
        <span className="ms" aria-hidden>
          edit_square
        </span>
      </button>
    </>
  );
}

function KartuTx({ k, buka }: { k: Kartu; buka?: () => void }) {
  const isi = (
    <>
      <span className="grow">
        <small>{k.no}</small>
        <b>{k.nama || k.cabang}</b>
        {k.total != null && <span>{rupiah(k.total)}</span>}
      </span>
      <span className={`hsv-status ${kelasStatus(k.status)}`}>{statusTx(k.status)}</span>
    </>
  );
  return buka ? (
    <button type="button" className="chat-kartu" onClick={buka}>
      {isi}
      <span className="ms" aria-hidden>
        chevron_right
      </span>
    </button>
  ) : (
    <div className="chat-kartu">{isi}</div>
  );
}

function RuangChat({ kunci, role, kembali, tutup, dibaca }: { kunci: string; role: string; kembali: () => void; tutup: () => void; dibaca: () => void }) {
  const [isi, setIsi] = useState<Isi | null>(null);
  const [galat, setGalat] = useState('');
  const [teks, setTeks] = useState('');
  const [lamp, setLamp] = useState<{ url: string; nama: string } | null>(null);
  const [kartu, setKartu] = useState<Kartu | null>(null);
  const [menu, setMenu] = useState<'' | 'lampir' | 'kartu'>('');
  const [pilihan, setPilihan] = useState<Kartu[] | null>(null);
  const [kirimBusy, setKirimBusy] = useState(false);
  const akhir = useRef<string | null>(null);
  const bawah = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dua = duaPihak(role);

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
          return sejak && lama ? { ...lama, tx: d.tx, pesan } : { ...d, pesan };
        });
        if (d.pesan.length) dibaca();
      } catch (e: any) {
        if (!batal) setGalat(e.message);
      }
    };
    void muat();
    const henti = pollSaatTerlihat(muat, 10_000);
    return () => {
      batal = true;
      henti();
    };
  }, [kunci]);
  const n = isi?.pesan.length ?? 0;
  useEffect(() => {
    // a block, not an arrow expression: newer browsers return a Promise from scrollIntoView, and an effect may only return a cleanup
    bawah.current?.scrollIntoView({ block: 'end' });
  }, [n]);
  useEffect(() => {
    if (menu !== 'kartu' || pilihan) return;
    const cabang = isi?.tx?.cabang;
    api<{ tx: Kartu[] }>('/api/chat/cari?q=').then(
      (r) => setPilihan(r.tx.filter((t) => !cabang || t.cabang === cabang)),
      () => setPilihan([]),
    );
  }, [menu]);

  const kirim = async () => {
    const t = teks.trim();
    if ((!t && !lamp && !kartu) || kirimBusy) return;
    setKirimBusy(true);
    try {
      const p = await api<Pesan>('/api/chat/pesan', { body: { ruang: isi?.kunci ?? kunci, teks: t, lampiran: lamp?.url, lampiranNama: lamp?.nama, kartu: kartu?.id } });
      setTeks('');
      setLamp(null);
      setKartu(null);
      setGalat('');
      setIsi((lama) => (lama && !lama.pesan.some((x) => x.id === p.id) ? { ...lama, pesan: [...lama.pesan, p] } : lama));
      akhir.current = p.at;
    } catch (e: any) {
      setGalat(e.message);
    } finally {
      setKirimBusy(false);
    }
  };
  const bukaKartu = (k: Kartu) => (bukaTx ? () => (bukaTx!(k.id), tutup()) : undefined);

  // the stream: day dividers, the "connected" note before the other side's first message, bubbles
  const aliran: ReactElement[] = [];
  if (isi) {
    let hari = '';
    let catat = false;
    let siapaLalu = '';
    for (const p of isi.pesan) {
      const h = hariKey(p.at);
      if (h !== hari) {
        aliran.push(
          <div key={`h-${p.id}`} className="chat-hari">
            {labelHari(p.at)}
          </div>,
        );
        hari = h;
        siapaLalu = '';
      }
      if (!p.saya && !catat && isi.sub) {
        aliran.push(
          <div key="terhubung" className="chat-sistem">
            <i aria-hidden /> {isi.sub}
          </div>,
        );
        catat = true;
        siapaLalu = '';
      }
      const siapa = `${p.role}|${p.nama}`;
      const tampilNama = siapa !== siapaLalu && !p.saya;
      siapaLalu = siapa;
      aliran.push(
        <div key={p.id} className={`chat-gelembung ${p.saya ? 'saya' : ''}`}>
          {tampilNama && (
            <small className="chat-pengirim">
              {p.nama} · {dua || p.role !== 'finance' ? (PERAN[p.role] ?? p.role) : 'Finance'}
            </small>
          )}
          {p.lampiran && (
            <a className="chat-lampiran" href={p.lampiran.url} target="_blank" rel="noreferrer">
              {gambar(p.lampiran.url) ? (
                <img src={p.lampiran.url} alt="" />
              ) : (
                <span className="ms" aria-hidden>
                  picture_as_pdf
                </span>
              )}
              <b>{p.lampiran.nama}</b>
            </a>
          )}
          {p.kartu && <KartuTx k={p.kartu} buka={bukaKartu(p.kartu)} />}
          {p.teks && <span>{p.teks}</span>}
          <small className="chat-waktu">{jamSaja(p.at)}</small>
        </div>,
      );
    }
  }

  return (
    <>
      <Kepala judul={isi?.judul ?? 'Pesan'} kembali={kembali} tutup={tutup} />
      {dua && isi && <div className="chat-pihak">{isi.pihak === 'hs' ? 'Percakapan dengan Head store' : isi.jenis === 'tx' ? 'Percakapan dengan CS' : 'Percakapan dengan CS cabang'}</div>}
      {isi?.tx && (
        <div className="chat-txbar">
          <KartuTx k={isi.tx} buka={bukaKartu(isi.tx)} />
        </div>
      )}
      <div className="chat-pesan">
        {galat && !isi ? (
          <p className="muted">{galat}</p>
        ) : !isi ? (
          <p className="muted">Memuat…</p>
        ) : isi.pesan.length === 0 ? (
          <p className="muted chat-kosong">Belum ada pesan. {isi.sub}</p>
        ) : (
          aliran
        )}
        <div ref={bawah} />
      </div>
      {galat && isi && <p className="chat-galat">{galat}</p>}
      {(lamp || kartu) && (
        <div className="chat-akan">
          <span className="ms" aria-hidden>
            {lamp ? 'image' : 'receipt_long'}
          </span>
          <span className="grow">{lamp ? lamp.nama : `Kartu transaksi ${kartu!.no}`}</span>
          <button type="button" className="icon-btn" aria-label="Hapus lampiran" onClick={() => (setLamp(null), setKartu(null))}>
            <span className="ms">close</span>
          </button>
        </div>
      )}
      {menu === 'kartu' && (
        <div className="chat-menu-kartu">
          <div className="chat-menu-judul">
            <b>Pilih transaksi</b>
            <button type="button" className="icon-btn" aria-label="Tutup" onClick={() => setMenu('')}>
              <span className="ms">close</span>
            </button>
          </div>
          {!pilihan ? (
            <p className="muted">Memuat…</p>
          ) : !pilihan.length ? (
            <p className="muted">Tidak ada transaksi.</p>
          ) : (
            pilihan.map((t) => (
              <button key={t.id} type="button" onClick={() => (setKartu(t), setLamp(null), setMenu(''))}>
                <b>{t.no}</b>
                <span>
                  {t.nama}
                  {t.total != null ? ` · ${rupiah(t.total)}` : ''}
                </span>
              </button>
            ))
          )}
        </div>
      )}
      <form
        className="chat-tulis"
        onSubmit={(e) => {
          e.preventDefault();
          void kirim();
        }}
      >
        <div className="chat-lampir">
          <button type="button" className="icon-btn" aria-label="Lampirkan" aria-expanded={menu === 'lampir'} onClick={() => setMenu(menu ? '' : 'lampir')}>
            <span className="ms">attach_file</span>
          </button>
          {menu === 'lampir' && (
            <div className="chat-menu" role="menu">
              <button type="button" role="menuitem" onClick={() => (setMenu(''), fileRef.current?.click())}>
                <span className="ms" aria-hidden>
                  image
                </span>
                Foto atau PDF
              </button>
              <button type="button" role="menuitem" onClick={() => (setPilihan(null), setMenu('kartu'))}>
                <span className="ms" aria-hidden>
                  receipt_long
                </span>
                Kartu transaksi
              </button>
            </div>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,application/pdf"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              if (f.size > 8 * 1024 * 1024) return setGalat('File terlalu besar (maksimal 8 MB)');
              setLamp({ url: await bacaFile(f), nama: f.name });
              setKartu(null);
            }}
          />
        </div>
        <textarea
          className="in"
          rows={1}
          maxLength={2000}
          placeholder="Tulis pesan"
          value={teks}
          onChange={(e) => setTeks(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void kirim();
            }
          }}
        />
        <button type="submit" className="chat-kirim" disabled={(!teks.trim() && !lamp && !kartu) || kirimBusy} aria-label="Kirim">
          <span className="ms">send</span>
        </button>
      </form>
    </>
  );
}

/** "Pesan baru": pick a transaction or a branch, (Finance) pick CS or Head store, write the first message. */
function PesanBaru({ role, kembali, tutup, terkirim }: { role: string; kembali: () => void; tutup: () => void; terkirim: (kunci: string) => void }) {
  const dua = duaPihak(role);
  const [cari, setCari] = useState('');
  const [hasil, setHasil] = useState<{ tx: Kartu[]; cabang: { id: string; nama: string }[] } | null>(null);
  const [tab, setTab] = useState<'tx' | 'cabang'>('tx');
  const [pilih, setPilih] = useState<{ jenis: 'tx' | 'cabang'; id: string; judul: string; sub: string; cs?: string } | null>(null);
  const [pihak, setPihak] = useState<Pihak | ''>(dua ? '' : role === 'headstore' ? 'hs' : 'cs');
  const [teks, setTeks] = useState('');
  const [busy, setBusy] = useState(false);
  const [galat, setGalat] = useState('');
  useEffect(() => {
    if (pilih) return;
    const t = setTimeout(
      () =>
        api<NonNullable<typeof hasil>>(`/api/chat/cari?q=${encodeURIComponent(cari)}`).then(setHasil, (e) => setGalat(e.message)),
      cari ? 300 : 0,
    );
    return () => clearTimeout(t);
  }, [cari, pilih]);
  const kirim = async () => {
    if (!pilih || !pihak || !teks.trim() || busy) return;
    setBusy(true);
    try {
      const p = await api<{ kunci: string }>('/api/chat/pesan', { body: { ruang: `${pilih.jenis}:${pilih.id}:${pihak}`, teks: teks.trim() } });
      terkirim(p.kunci);
    } catch (e: any) {
      setGalat(e.message);
      setBusy(false);
    }
  };
  const ke = !pilih || !pihak ? '' : !dua ? 'Tim Finance pusat' : pihak === 'hs' ? `Head store ${pilih.sub}` : pilih.jenis === 'tx' ? `CS ${pilih.sub}` : `Semua CS ${pilih.judul}`;

  return (
    <>
      <Kepala judul="Pesan baru" kembali={kembali} tutup={tutup} />
      <div className="chat-baru">
        {pilih ? (
          <div className="chat-dipilih">
            <Avatar jenis={pilih.jenis} />
            <span className="grow">
              <b>{pilih.judul}</b>
              <small>{pilih.jenis === 'tx' ? pilih.sub : 'Cabang'}</small>
            </span>
            <button type="button" className="icon-btn" aria-label="Ganti" onClick={() => (setPilih(null), dua && setPihak(''))}>
              <span className="ms">close</span>
            </button>
          </div>
        ) : (
          <>
            <label className="chat-cari">
              <span className="ms" aria-hidden>
                search
              </span>
              <input type="search" autoFocus placeholder="Cari no. transaksi, nama, atau cabang" value={cari} onChange={(e) => setCari(e.target.value)} aria-label="Cari transaksi atau cabang" />
            </label>
            <div className="chat-tab kecil" role="tablist">
              {(
                [
                  ['tx', 'Transaksi', hasil?.tx.length ?? 0],
                  ['cabang', 'Cabang', hasil?.cabang.length ?? 0],
                ] as const
              ).map(([k, label, nn]) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
                  {label} ({nn})
                </button>
              ))}
            </div>
            <ul className="chat-hasil">
              {!hasil ? (
                <li className="muted">Memuat…</li>
              ) : tab === 'tx' ? (
                hasil.tx.length ? (
                  hasil.tx.map((t) => (
                    <li key={t.id}>
                      <button type="button" onClick={() => setPilih({ jenis: 'tx', id: t.id, judul: `${t.no} · ${t.nama}`, sub: t.cabang })}>
                        <Avatar jenis="tx" />
                        <span className="grow">
                          <b>
                            {t.no} · {t.nama}
                          </b>
                          <small>
                            {t.cabang} · {statusTx(t.status)}
                          </small>
                        </span>
                      </button>
                    </li>
                  ))
                ) : (
                  <li className="muted">Tidak ada transaksi yang cocok.</li>
                )
              ) : hasil.cabang.length ? (
                hasil.cabang.map((c) => (
                  <li key={c.id}>
                    <button type="button" onClick={() => setPilih({ jenis: 'cabang', id: c.id, judul: c.nama, sub: c.nama })}>
                      <Avatar jenis="cabang" />
                      <span className="grow">
                        <b>{c.nama}</b>
                        <small>Cabang</small>
                      </span>
                    </button>
                  </li>
                ))
              ) : (
                <li className="muted">Tidak ada cabang yang cocok.</li>
              )}
            </ul>
          </>
        )}
        {pilih && dua && (
          <div className="chat-ke">
            <span>Kirim ke</span>
            {(['cs', 'hs'] as const).map((p) => (
              <button key={p} type="button" className={`chat-pil ${pihak === p ? 'on' : ''}`} aria-pressed={pihak === p} onClick={() => setPihak(p)}>
                {PIHAK[p]}
              </button>
            ))}
          </div>
        )}
        {ke && (
          <p className="chat-tujuan">
            Ke: <b>{ke}</b>
          </p>
        )}
        {pilih && pihak && (
          <textarea className="in" rows={4} maxLength={2000} autoFocus placeholder="Tulis pesan" value={teks} onChange={(e) => setTeks(e.target.value)} />
        )}
        {galat && <p className="chat-galat">{galat}</p>}
      </div>
      <div className="chat-baru-kaki">
        <button type="button" className="btn" disabled={!pilih || !pihak || !teks.trim() || busy} onClick={() => void kirim()}>
          Kirim
        </button>
      </div>
    </>
  );
}

/** "Pesan" in the phone bottom menu (Finance, Head Store): opens the panel, shows the unread count. */
export function ChatNavItem() {
  const [n, setN] = useState(0);
  useEffect(() => {
    const dengar = (e: Event) => setN(Number((e as CustomEvent).detail) || 0);
    window.addEventListener('chat-belum', dengar);
    return () => window.removeEventListener('chat-belum', dengar);
  }, []);
  return (
    <button type="button" className="cs-nav-item chat-nav" onClick={() => bukaChat('')} aria-label={`Pesan${n ? `, ${n} belum dibaca` : ''}`}>
      <span className="ms" aria-hidden>
        chat
      </span>
      {n > 0 && <b className="chat-badge">{n > 99 ? '99+' : n}</b>}
      Pesan
    </button>
  );
}

/** Finance: the chat button of a transaction, with a menu for its CS and its Head store and their unread counts. */
export function ChatTxMenu({ txId, cabang, cs, hs }: { txId: string; cabang: string; cs: string; hs?: string | null }) {
  const [buka, setBuka] = useState(false);
  const [rows, setRows] = useState<Ruang[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let batal = false;
    const muat = () => api<Ruang[]>(`/api/chat/ruang?tx=${txId}`).then((r) => !batal && setRows(r), () => {});
    void muat();
    const henti = pollSaatTerlihat(muat, 60_000);
    return () => {
      batal = true;
      henti();
    };
  }, [txId]);
  useEffect(() => {
    if (!buka) return;
    const luar = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setBuka(false);
    document.addEventListener('mousedown', luar);
    return () => document.removeEventListener('mousedown', luar);
  }, [buka]);
  const nOf = (p: Pihak) => rows.find((r) => r.pihak === p)?.belum ?? 0;
  const total = nOf('cs') + nOf('hs');
  const items: { p: Pihak; nama: string; peran: string }[] = [
    { p: 'cs', nama: cs, peran: `CS · ${cabang}` },
    { p: 'hs', nama: hs || 'Head store', peran: `Head store · ${cabang}` },
  ];
  return (
    <div className="chat-txmenu" ref={ref}>
      <button type="button" className="icon-btn" aria-label={`Chat transaksi${total ? `, ${total} belum dibaca` : ''}`} aria-expanded={buka} title="Chat" onClick={() => setBuka(!buka)}>
        <span className="ms">chat</span>
        {total > 0 && <b className="chat-badge">{total}</b>}
      </button>
      {buka && (
        <div className="chat-menu" role="menu">
          {items.map((it) => (
            <button key={it.p} type="button" role="menuitem" onClick={() => (setBuka(false), bukaChat(`tx:${txId}:${it.p}`))}>
              <span className="grow">
                <b>{it.nama}</b>
                <small>{it.peran}</small>
              </span>
              {nOf(it.p) > 0 && <b className="chat-badge kecil">{nOf(it.p)}</b>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
