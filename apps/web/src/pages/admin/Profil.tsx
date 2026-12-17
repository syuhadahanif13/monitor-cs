import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, getToken, setToken } from '../../api';
import BranchSwitch from '../../components/BranchSwitch';
import { FotoProfil } from '../../components/FotoProfil';
import { TopBar, namaCabang, useToast } from '../../components/ui';
import AdminLinks from './AdminLinks';

interface Profil {
  nama: string;
  username: string;
  email: string | null;
  nip: string | null;
  jabatan: string | null;
  role: string;
  cabang: string;
  foto: string | null;
  /** where the name comes from when synced (then read-only here) */
  namaDari: 'karyawan' | 'crm' | null;
  emailDari: 'crm' | null;
}

const PERAN: Record<string, string> = {
  cs: 'Customer Service',
  admin: 'Admin cabang',
  superadmin: 'Admin pusat',
  headstore: 'Head Store',
  checker: 'Checker',
  finance: 'Finance',
};
const DARI = { karyawan: 'Mengikuti data karyawan REI', crm: 'Mengikuti data CRM' };

/** Own profile for every staff role: photo (shown on the customer tablet), name, e-mail and PIN. */
export default function ProfilPage() {
  const nav = useNavigate();
  const [p, setP] = useState<Profil | null>(null);
  const [nama, setNama] = useState('');
  const [email, setEmail] = useState('');
  const [simpan, setSimpan] = useState(false);
  const [pin, setPin] = useState({ lama: '', baru: '', ulang: '' });
  const [gantiPin, setGantiPin] = useState(false);
  const [toast, showToast] = useToast();

  const isi = (x: Profil) => {
    setP(x);
    setNama(x.nama);
    setEmail(x.email ?? '');
  };
  useEffect(() => {
    if (!getToken()) return void nav('/admin/login?next=/admin/profil');
    api<Profil>('/api/me/profil').then(isi, () => nav('/admin/login?next=/admin/profil'));
  }, []);

  const berubah = !!p && (nama.trim().toUpperCase() !== p.nama || email.trim().toLowerCase() !== (p.email ?? ''));
  const simpanProfil = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!p || !berubah) return;
    setSimpan(true);
    try {
      const r = await api<Profil & { token?: string }>('/api/me/profil', {
        method: 'PUT',
        body: { ...(p.namaDari ? {} : { nama }), ...(p.emailDari ? {} : { email }) },
      });
      if (r.token) setToken(r.token);
      isi(r);
      showToast('Profil tersimpan');
    } catch (err: any) {
      showToast(err.message);
    } finally {
      setSimpan(false);
    }
  };
  const pinValid = /^\d{6}$/.test(pin.baru) && pin.baru === pin.ulang && /^\d{6}$/.test(pin.lama);
  const simpanPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinValid) return;
    setSimpan(true);
    try {
      await api('/api/me/pin', { method: 'PUT', body: { lama: pin.lama, baru: pin.baru } });
      setPin({ lama: '', baru: '', ulang: '' });
      setGantiPin(false);
      showToast('PIN berhasil diganti');
    } catch (err: any) {
      showToast(err.message);
    } finally {
      setSimpan(false);
    }
  };
  const angka = (v: string) => v.replace(/\D/g, '').slice(0, 6);

  return (
    <>
      <TopBar
        where={p ? <BranchSwitch role={p.role} nama={p.role === 'cs' ? namaCabang(p.cabang) : p.cabang} /> : undefined}
        right={<AdminLinks role={p?.role} nama={p?.nama} />}
      />
      <div className="page profil-halaman">
        <h1>Profil saya</h1>
        {!p ? (
          <p className="muted">Memuat…</p>
        ) : (
          <>
            <section className="card profil-kepala">
              <FotoProfil foto={p.foto} nama={p.nama} onChange={(foto) => setP({ ...p, foto })} onError={showToast} />
              <div>
                <b>{p.nama}</b>
                <span>
                  {PERAN[p.role] ?? p.role}
                  {p.jabatan ? ` · ${p.jabatan}` : ''} · {namaCabang(p.cabang)}
                </span>
                <small>Ketuk foto untuk mengganti. Foto tampil di tablet pelanggan saat Anda melayani.</small>
              </div>
            </section>

            <form className="card profil-form" onSubmit={simpanProfil}>
              <header>Data akun</header>
              <div className="body">
                <label>
                  Nama lengkap
                  <input className="in" value={nama} disabled={!!p.namaDari} onChange={(e) => setNama(e.target.value)} maxLength={80} autoComplete="name" />
                  {p.namaDari && <small>{DARI[p.namaDari]} — tidak bisa diubah di sini.</small>}
                </label>
                <label>
                  Email (opsional)
                  <input
                    className="in"
                    type="email"
                    value={email}
                    disabled={!!p.emailDari}
                    placeholder="nama@rajaemas.id"
                    onChange={(e) => setEmail(e.target.value)}
                    autoComplete="email"
                  />
                  <small>{p.emailDari ? `${DARI[p.emailDari]} — tidak bisa diubah di sini.` : 'Bisa dipakai untuk login selain username.'}</small>
                </label>
                <dl className="profil-info">
                  <dt>Username</dt>
                  <dd>{p.username}</dd>
                  {p.nip && (
                    <>
                      <dt>NIP</dt>
                      <dd>{p.nip}</dd>
                    </>
                  )}
                  <dt>Peran</dt>
                  <dd>{PERAN[p.role] ?? p.role}</dd>
                  <dt>Cabang</dt>
                  <dd>{namaCabang(p.cabang)}</dd>
                </dl>
                <button className="btn block profil-simpan" disabled={!berubah || simpan}>
                  {simpan ? 'Menyimpan…' : 'Simpan perubahan'}
                </button>
              </div>
            </form>

            <form className="card profil-form" onSubmit={simpanPin}>
              <header className="profil-pin-kepala">
                <span>
                  PIN login
                  <small>Dipakai untuk masuk ke akun ini.</small>
                </span>
                {!gantiPin && (
                  <button type="button" className="btn ghost profil-ganti" onClick={() => setGantiPin(true)}>
                    Ganti PIN
                  </button>
                )}
              </header>
              <div className="body" hidden={!gantiPin}>
                {gantiPin && (
                  <>
                    <label>
                      PIN lama
                      <input className="in" type="password" inputMode="numeric" value={pin.lama} onChange={(e) => setPin({ ...pin, lama: angka(e.target.value) })} autoComplete="current-password" />
                    </label>
                    <label>
                      PIN baru (6 angka)
                      <input className="in" type="password" inputMode="numeric" value={pin.baru} onChange={(e) => setPin({ ...pin, baru: angka(e.target.value) })} autoComplete="new-password" />
                    </label>
                    <label>
                      Ulangi PIN baru
                      <input className="in" type="password" inputMode="numeric" value={pin.ulang} onChange={(e) => setPin({ ...pin, ulang: angka(e.target.value) })} autoComplete="new-password" />
                      {pin.ulang.length === 6 && pin.ulang !== pin.baru && <small className="error">PIN baru tidak sama.</small>}
                    </label>
                    <div className="row">
                      <button type="button" className="btn ghost" onClick={() => (setGantiPin(false), setPin({ lama: '', baru: '', ulang: '' }))}>
                        Batal
                      </button>
                      <button className="btn" disabled={!pinValid || simpan}>
                        Simpan PIN
                      </button>
                    </div>
                  </>
                )}
              </div>
            </form>
          </>
        )}
      </div>
      {toast}
    </>
  );
}
