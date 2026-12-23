import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, getToken } from '../../api';
import BranchSwitch from '../../components/BranchSwitch';
import { TopBar, namaCabang, useToast } from '../../components/ui';
import AdminLinks from './AdminLinks';

interface Me {
  staff: { nama: string; role: string };
  branch: { nama: string };
}
interface Candidate {
  id: string;
  name: string | null;
  phone_mask: string | null;
  branch_code: string | null;
  branch_name: string | null;
  source: string | null;
  status: string | null;
  created_at: string | null;
}
interface VerifiedCustomer {
  monitor_customer_id: string;
  name: string;
  phone_mask: string | null;
  branch_code: string | null;
  branch_name: string | null;
  candidate_id: string | null;
  verified_at: string | null;
  last_visit_at: string | null;
}
interface Form {
  phone: string;
  nik: string;
  nama: string;
  tglLahir: string;
  alamat: string;
  agama: string;
  kota: string;
  ktpRef: string;
  preview: string;
  ocrNote: string;
}
const FORM_KOSONG: Form = { phone: '', nik: '', nama: '', tglLahir: '', alamat: '', agama: '', kota: '', ktpRef: '', preview: '', ocrNote: '' };

const tanggal = (v: string | null) => (v ? new Date(v).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '–');

/**
 * Candidate customer dari antrian: CS memilih candidate pending, mengunggah
 * foto KTP (OCR mengisi saran, semua kolom bisa diubah), mengisi No. HP
 * customer (dicocokkan server ke phone_hash candidate), lalu verifikasi
 * KTP/IDV standalone — tanpa transaksi. Customer verified diterbitkan ke
 * Rapig/antrian oleh server lewat outbox.
 */
export default function CandidatePage() {
  const nav = useNavigate();
  const [me, setMe] = useState<Me | null>(null);
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [verified, setVerified] = useState<VerifiedCustomer[]>([]);
  const [cari, setCari] = useState('');
  const [pilih, setPilih] = useState<Candidate | null>(null);
  const [form, setForm] = useState<Form>(FORM_KOSONG);
  const [sibuk, setSibuk] = useState('');
  const [toast, showToast] = useToast();

  const muat = useCallback(async () => {
    try {
      const [c, v] = await Promise.all([
        api<{ candidates: Candidate[] }>('/api/rapig/candidates'),
        api<{ customers: VerifiedCustomer[] }>('/api/rapig/customers/verified').catch(() => ({ customers: [] })),
      ]);
      setCandidates(c.candidates);
      setVerified(v.customers);
    } catch (e: any) {
      setCandidates([]);
      showToast(e.message);
    }
  }, []);

  useEffect(() => {
    if (!getToken()) return void nav('/admin/login?next=/admin/candidate');
    api<Me>('/api/me').then(setMe, () => nav('/admin/login?next=/admin/candidate'));
    void muat();
  }, [muat, nav]);

  const tampil = (candidates ?? []).filter((c) => {
    const q = cari.trim().toLowerCase();
    return !q || [c.id, c.name, c.phone_mask, c.branch_code, c.branch_name].some((v) => v?.toLowerCase().includes(q));
  });

  const buka = (c: Candidate) => {
    setPilih(c);
    setForm({ ...FORM_KOSONG, nama: (c.name ?? '').toUpperCase() });
  };

  const unggahKtp = async (file: File | undefined) => {
    if (!file || !pilih) return;
    setSibuk('Membaca KTP…');
    try {
      const image = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(new Error('Foto tidak bisa dibaca'));
        r.readAsDataURL(file);
      });
      const r = await api<any>(`/api/rapig/candidates/${encodeURIComponent(pilih.id)}/ktp`, { body: { image } });
      setForm((f) => ({
        ...f,
        ktpRef: r.ref,
        preview: image,
        nik: r.nik ?? f.nik,
        nama: r.nama ?? f.nama,
        tglLahir: r.tglLahir ?? f.tglLahir,
        alamat: r.alamat ?? f.alamat,
        agama: r.agama ?? f.agama,
        kota: r.kota ?? f.kota,
        ocrNote: r.note ?? (r.source ? `Terbaca dari KTP (${r.source}) — periksa dan ubah bila perlu.` : 'KTP belum terbaca — isi manual dari kartu.'),
      }));
    } catch (e: any) {
      showToast(e.message);
    } finally {
      setSibuk('');
    }
  };

  const verifikasi = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pilih) return;
    setSibuk('Memverifikasi…');
    try {
      const r = await api<any>(`/api/rapig/candidates/${encodeURIComponent(pilih.id)}/verify-ktp`, {
        body: {
          phone: form.phone,
          nik: form.nik,
          nama: form.nama,
          tglLahir: form.tglLahir,
          ktpRef: form.ktpRef,
          alamat: form.alamat,
          agama: form.agama,
          kota: form.kota,
        },
      });
      if (r.result === 'rejected') {
        showToast(`Verifikasi ditolak: ${r.rejectReason ?? 'data tidak cocok'}`);
        return;
      }
      showToast(`${form.nama} terverifikasi — tampil di antrian sebagai customer verified.`);
      setPilih(null);
      setForm(FORM_KOSONG);
      await muat();
    } catch (err: any) {
      showToast(err.message);
    } finally {
      setSibuk('');
    }
  };

  const batalkanVerifikasi = async (c: VerifiedCustomer) => {
    if (!window.confirm(`Batalkan verifikasi ${c.name}? Customer hilang dari antrian/Rapig.`)) return;
    try {
      await api(`/api/rapig/customers/${c.monitor_customer_id}/unverify`, { body: {} });
      showToast(`Verifikasi ${c.name} dibatalkan.`);
      await muat();
    } catch (e: any) {
      showToast(e.message);
    }
  };

  const isian = (k: keyof Form) => ({
    value: form[k],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value }),
  });

  return (
    <>
      <TopBar
        where={me ? <BranchSwitch role={me.staff.role} nama={me.staff.role === 'cs' ? namaCabang(me.branch.nama) : me.branch.nama} /> : undefined}
        right={<AdminLinks role={me?.staff.role} nama={me?.staff.nama} />}
      />
      <div className="page">
        <h1>Candidate customer</h1>
        <p className="muted">
          Customer dari form antrian yang belum terverifikasi. Verifikasi KTP di sini (tanpa transaksi) supaya tampil sebagai
          customer verified di antrian.
        </p>
        <section className="card">
          <header>
            Candidate pending <small>{candidates ? `${tampil.length} dari ${candidates.length}` : 'memuat…'}</small>
          </header>
          <div className="body">
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14, marginBottom: 14 }}>
              Cari nama / HP / cabang
              <input className="in" value={cari} onChange={(e) => setCari(e.target.value)} placeholder="mis. Budi, 0812, Petojo" />
            </label>
            {candidates === null ? (
              <p className="muted">Memuat…</p>
            ) : tampil.length === 0 ? (
              <p className="muted">Tidak ada candidate pending.</p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="items" style={{ width: '100%' }}>
                  <thead>
                    <tr>
                      <th>Nama</th>
                      <th>No. HP</th>
                      <th>Cabang</th>
                      <th>Masuk</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {tampil.map((c) => (
                      <tr key={c.id}>
                        <td>{c.name ?? '–'}</td>
                        <td>{c.phone_mask ?? '–'}</td>
                        <td>{c.branch_name ?? c.branch_code ?? '–'}</td>
                        <td>{tanggal(c.created_at)}</td>
                        <td>
                          <button type="button" className="btn sm" onClick={() => buka(c)}>
                            Verifikasi KTP
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <button type="button" className="btn ghost sm" style={{ marginTop: 12 }} onClick={() => void muat()}>
              Muat ulang
            </button>
          </div>
        </section>

        {pilih && (
          <form className="card profil-form" style={{ marginTop: 16 }} onSubmit={verifikasi}>
            <header>
              Verifikasi KTP — {pilih.name ?? pilih.id} <small>{pilih.phone_mask ?? ''}</small>
            </header>
            <div className="body">
              <label>
                Foto KTP (unggah / ambil dari kamera)
                <input
                  className="in"
                  type="file"
                  accept="image/jpeg,image/png"
                  capture="environment"
                  onChange={(e) => void unggahKtp(e.target.files?.[0])}
                />
                {form.ocrNote && <small>{form.ocrNote}</small>}
              </label>
              {form.preview && <img src={form.preview} alt="Foto KTP" style={{ maxWidth: 360, width: '100%', borderRadius: 12, marginBottom: 14 }} />}
              <label>
                No. HP customer (sesuai form antrian {pilih.phone_mask ?? ''})
                <input className="in" inputMode="tel" autoComplete="tel" placeholder="08…" required {...isian('phone')} />
              </label>
              <label>
                NIK
                <input className="in" inputMode="numeric" maxLength={16} required {...isian('nik')} />
              </label>
              <label>
                Nama sesuai KTP
                <input className="in" required {...isian('nama')} />
              </label>
              <label>
                Tanggal lahir (DD-MM-YYYY)
                <input className="in" placeholder="01-01-1990" required {...isian('tglLahir')} />
              </label>
              <label>
                Alamat sesuai KTP
                <input className="in" {...isian('alamat')} />
              </label>
              <label>
                Agama
                <input className="in" {...isian('agama')} />
              </label>
              <label>
                Kota / kabupaten
                <input className="in" {...isian('kota')} />
              </label>
              <div className="row">
                <button type="button" className="btn ghost" onClick={() => setPilih(null)} disabled={!!sibuk}>
                  Batal
                </button>
                <button className="btn" disabled={!!sibuk || !form.ktpRef}>
                  {sibuk || 'Verifikasi KTP'}
                </button>
              </div>
              {!form.ktpRef && <small className="muted">Unggah foto KTP dulu sebelum verifikasi.</small>}
            </div>
          </form>
        )}

        <section className="card" style={{ marginTop: 16 }}>
          <header>
            Customer verified (Monitor-CS) <small>{verified.length} terakhir</small>
          </header>
          <div className="body">
            {verified.length === 0 ? (
              <p className="muted">Belum ada customer verified.</p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="items" style={{ width: '100%' }}>
                  <thead>
                    <tr>
                      <th>Nama</th>
                      <th>No. HP</th>
                      <th>Cabang</th>
                      <th>Terverifikasi</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {verified.map((c) => (
                      <tr key={c.monitor_customer_id}>
                        <td>{c.name}</td>
                        <td>{c.phone_mask ?? '–'}</td>
                        <td>{c.branch_name ?? c.branch_code ?? '–'}</td>
                        <td>{tanggal(c.verified_at)}</td>
                        <td>
                          {me?.staff.role === 'superadmin' && (
                            <button type="button" className="btn danger sm" onClick={() => void batalkanVerifikasi(c)}>
                              Batalkan verifikasi
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </div>
      {toast}
    </>
  );
}
