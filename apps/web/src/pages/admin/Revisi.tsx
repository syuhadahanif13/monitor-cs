// Revision of an unpaid sell transaction sent back by Finance or the Head Store: the Head Store of the branch, or the
// CS once it was handed to them, replaces what is missing or wrong (contact, identity photo, item photos, payout
// account). Weight, purity and price are what the seller signed: they cannot change here.
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { BANK_CODES, identitas, rupiah, totalTx, type Phase, type Transaction } from '@rajaemas/shared';
import { api, getToken, tautanFile } from '../../api';
import { RekeningBadge, TopBar, useToast } from '../../components/ui';
import { ChatTombol } from '../../components/Chat';
import RevisiInfo from '../../components/RevisiInfo';
import AdminLinks from './AdminLinks';

const fileToDataUrl = (f: File) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(new Error('Berkas tidak bisa dibaca'));
    r.readAsDataURL(f);
  });

/** A file picker that uploads a photo as soon as it is chosen. */
function UnggahFoto({ label, onFoto, disabled }: { label: string; onFoto: (dataUrl: string) => Promise<void>; disabled?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <button className="btn ghost sm" disabled={disabled || busy} onClick={() => ref.current?.click()}>
        <span className="ms" aria-hidden>
          photo_camera
        </span>{' '}
        {busy ? 'Mengunggah…' : label}
      </button>
      <input
        ref={ref}
        type="file"
        accept="image/jpeg,image/png"
        capture="environment"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          setBusy(true);
          try {
            await onFoto(await fileToDataUrl(f));
          } finally {
            setBusy(false);
          }
        }}
      />
    </>
  );
}

export default function Revisi() {
  const { id } = useParams();
  const nav = useNavigate();
  const [me, setMe] = useState<{ staff: { nama: string; role: string } } | null>(null);
  const [tx, setTx] = useState<Transaction | null>(null);
  const [galat, setGalat] = useState('');
  const [hp, setHp] = useState('');
  const [alamat, setAlamat] = useState('');
  const [bank, setBank] = useState('');
  const [norek, setNorek] = useState('');
  const [catatan, setCatatan] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, showToast] = useToast();

  const muat = () =>
    api<Transaction>(`/api/revisi/${id}`).then(
      (t) => {
        setTx(t);
        setGalat('');
        setHp(t.customer.hp ?? '');
        setAlamat(t.customer.alamat ?? '');
      },
      (e) => setGalat(e.message),
    );
  useEffect(() => {
    if (!getToken()) return void nav(`/admin/login?next=/revisi/${id}`);
    api('/api/me').then(setMe, () => nav(`/admin/login?next=/revisi/${id}`));
    void muat();
  }, [id]);

  const kirim = async (apa: string, body: object, pesan: string) => {
    setBusy(true);
    try {
      await api(`/api/revisi/${id}/${apa}`, { body });
      showToast(pesan);
      await muat();
      return true;
    } catch (e: any) {
      showToast(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const lihatKtp = async () => {
    const w = window.open('', '_blank');
    try {
      const url = await tautanFile(`/api/tx/${id}/ktp`);
      if (w) w.location.href = url;
      else window.location.href = url;
    } catch {
      w?.close();
      showToast('Foto identitas tidak bisa dibuka');
    }
  };

  const peran = me?.staff.role ?? '';
  const kembali = peran === 'cs' ? '/admin' : '/headstore';
  const transfer = tx?.pembayaran?.metode !== 'tunai';
  const idn = tx ? identitas(tx.customer) : null;

  return (
    <>
      <TopBar where={<b>Revisi transaksi</b>} right={<AdminLinks role={peran || 'cs'} nama={me?.staff.nama} />} />
      <div className="page" style={{ maxWidth: 860 }}>
        <div className="page-title">
          <h1>Revisi {tx?.no ?? ''}</h1>
          <div className="row" style={{ gap: 8 }}>
            {tx && <ChatTombol txId={tx.id} label="Chat" />}
            <button className="btn ghost sm" onClick={() => nav(kembali)}>
              ← Kembali
            </button>
          </div>
        </div>
        {galat ? (
          <div className="card">
            <div className="body">{galat}</div>
          </div>
        ) : !tx ? (
          <div className="card">
            <div className="body muted">Memuat…</div>
          </div>
        ) : (
          <>
            {tx.revisi && <RevisiInfo r={tx.revisi} />}
            <p className="muted" style={{ margin: '12px 0' }}>
              {tx.customer.nama} · {idn?.label} {idn?.nomor} · {rupiah(totalTx(tx, 'final'))}. Berat, kadar, dan harga tidak bisa diubah karena sudah
              disetujui penjual; bila itu yang salah, Head Store menolak transaksi dan CS membuat transaksi baru.
            </p>

            <div className="card revisi-kartu">
              <header>Kontak pelanggan</header>
              <div className="body">
                <label className="f">Nomor HP</label>
                <input className="in" inputMode="tel" value={hp} onChange={(e) => setHp(e.target.value)} />
                <label className="f">Alamat</label>
                <textarea className="in" rows={2} value={alamat} maxLength={300} onChange={(e) => setAlamat(e.target.value)} style={{ width: '100%' }} />
                <button
                  className="btn sm"
                  style={{ marginTop: 10 }}
                  disabled={busy || (hp === (tx.customer.hp ?? '') && alamat === (tx.customer.alamat ?? ''))}
                  onClick={() =>
                    void kirim(
                      'pelanggan',
                      { ...(hp !== (tx.customer.hp ?? '') ? { hp } : {}), ...(alamat !== (tx.customer.alamat ?? '') ? { alamat } : {}) },
                      'Kontak pelanggan disimpan',
                    )
                  }
                >
                  Simpan kontak
                </button>
              </div>
            </div>

            <div className="card revisi-kartu">
              <header>Foto identitas</header>
              <div className="body row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                {tx.hasKtp ? (
                  <button className="btn ghost sm" onClick={() => void lihatKtp()}>
                    Lihat foto sekarang
                  </button>
                ) : (
                  <span className="muted">Belum ada foto identitas</span>
                )}
                <UnggahFoto label="Ganti foto identitas" disabled={busy} onFoto={(image) => kirim('ktp', { image }, 'Foto identitas diganti').then(() => {})} />
              </div>
            </div>

            <div className="card revisi-kartu">
              <header>Foto barang</header>
              <div className="body revisi-foto">
                {tx.items.map((it) =>
                  (['awal', 'validasi'] as Phase[])
                    .filter((p) => p === 'awal' || it.validasi.berat != null || it.validasi.foto)
                    .map((p) => {
                      const foto = it[p].foto;
                      return (
                        <div key={`${it.id}-${p}`} className="revisi-foto-item">
                          <div className="revisi-foto-gambar">{foto ? <img src={foto} alt={`Item ${it.no}`} /> : <span className="muted">Belum ada foto</span>}</div>
                          <b>
                            Item {it.no} · {p === 'awal' ? 'cek awal' : 'validasi'}
                          </b>
                          <span className="muted">{it.nama ?? ''}</span>
                          <UnggahFoto
                            label={foto ? 'Ganti foto' : 'Unggah foto'}
                            disabled={busy}
                            onFoto={(image) => kirim('foto', { itemId: it.id, phase: p, image }, `Foto item ${it.no} diganti`).then(() => {})}
                          />
                        </div>
                      );
                    }),
                )}
              </div>
            </div>

            {transfer && (
              <div className="card revisi-kartu">
                <header>Rekening tujuan</header>
                <div className="body">
                  {tx.bank ? (
                    <p style={{ marginTop: 0 }}>
                      {tx.bank.bank} · <b>{tx.bank.norek}</b> a.n. {tx.bank.atasNama} <RekeningBadge v={tx.bank.validasi} compact />
                    </p>
                  ) : (
                    <p className="muted" style={{ marginTop: 0 }}>
                      Belum ada rekening
                    </p>
                  )}
                  <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                    <select className="in" style={{ width: 180 }} value={bank} onChange={(e) => setBank(e.target.value)} aria-label="Bank">
                      <option value="">Pilih bank</option>
                      {Object.keys(BANK_CODES).map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                    <input className="in" style={{ width: 220 }} inputMode="numeric" placeholder="Nomor rekening" value={norek} onChange={(e) => setNorek(e.target.value)} />
                    <button
                      className="btn sm"
                      disabled={busy || !bank || norek.replace(/\D/g, '').length < 6}
                      onClick={() =>
                        void kirim('bank', { bank, norek }, 'Rekening diganti').then((ok) => {
                          if (ok) (setBank(''), setNorek(''));
                        })
                      }
                    >
                      Cek & ganti rekening
                    </button>
                  </div>
                  <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>
                    Rekening harus atas nama {tx.customer.nama}: dicek lagi ke bank, yang tidak cocok ditolak.
                  </p>
                </div>
              </div>
            )}

            {tx.revisi?.ke === 'cs' ? (
              <div className="card revisi-kartu">
                <div className="body">
                  <label className="f">Catatan untuk Head Store (opsional)</label>
                  <textarea className="in" rows={2} value={catatan} maxLength={300} onChange={(e) => setCatatan(e.target.value)} style={{ width: '100%' }} />
                  <button
                    className="btn gold lg"
                    style={{ marginTop: 10, width: '100%' }}
                    disabled={busy}
                    onClick={() =>
                      void kirim('selesai', { catatan }, 'Revisi dikirim ke Head Store').then((ok) => {
                        if (ok) nav(kembali);
                      })
                    }
                  >
                    ✓ Revisi selesai · kirim ke Head Store
                  </button>
                </div>
              </div>
            ) : (
              peran !== 'cs' && (
                <p className="muted">
                  Setelah selesai, kembali ke halaman Head Store dan validasi ulang transaksi ini supaya bisa dibayar Finance.{' '}
                  <a href="/headstore" onClick={(e) => (e.preventDefault(), nav('/headstore'))}>
                    Ke Head Store
                  </a>
                </p>
              )
            )}
          </>
        )}
      </div>
      {toast}
    </>
  );
}
