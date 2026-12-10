import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, getToken } from '../../api';
import { TopBar, useToast } from '../../components/ui';
import AdminLinks from './AdminLinks';

// Admin pusat: every account, live from the database (in place of the akun-monitor.html file). PINs are stored as
// hashes only: the list shows whether an account has one, and "Reset PIN" makes a new one that is shown once.

interface Akun {
  id: string;
  nama: string;
  username: string;
  role: string;
  jabatan: string | null;
  nip: string | null;
  active: boolean;
  demo: boolean;
  dari_crm: boolean;
  ada_pin: boolean;
  nonaktif_sinkron: boolean;
  branch_id: string;
  kode: string;
  cabang: string;
}
interface Menunggu {
  nip: string;
  nama: string;
  branchId: string;
  kode: string;
}
interface Data {
  csDariKaryawan: boolean;
  sinkron: { at: string | null; ok: boolean; error: string | null; karyawan: number; heads: number; cs: number; finance?: number; checker?: number };
  menunggu: Menunggu[];
  akun: Akun[];
}

const TABS: { role: string; label: string }[] = [
  { role: 'cs', label: 'CS' },
  { role: 'headstore', label: 'Head Store' },
  { role: 'admin', label: 'Admin cabang' },
  { role: 'checker', label: 'Checker' },
  { role: 'finance', label: 'Finance' },
  { role: 'superadmin', label: 'Admin pusat' },
];
const cabangPendek = (s: string) => s.replace(/^RAJA EMAS\s*-\s*/i, '');

export default function AkunPage() {
  const nav = useNavigate();
  const [role, setRole] = useState<string | null>(null);
  const [d, setD] = useState<Data | null>(null);
  const [tab, setTab] = useState('cs');
  const [cari, setCari] = useState('');
  const [status, setStatus] = useState<'aktif' | 'nonaktif' | 'semua'>('aktif');
  const [cek, setCek] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [pinBaru, setPinBaru] = useState<{ username: string; pin: string } | null>(null);
  const [toast, showToast] = useToast();

  const load = () => api<Data>('/api/admin/akun').then(setD, (e) => showToast(e.message));
  useEffect(() => {
    if (!getToken()) {
      nav('/admin/login');
      return;
    }
    api<{ staff: { role: string } }>('/api/me').then(
      (m) => {
        setRole(m.staff.role);
        if (m.staff.role === 'superadmin') load();
      },
      (e) => showToast(e.message),
    );
  }, []);

  const aksi = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try {
      const r: any = await fn();
      if (r && r.ok === false) showToast(`Gagal: ${r.error}`);
      else if (r?.pin) setPinBaru({ username: r.username, pin: r.pin });
      else if (ok) showToast(ok);
      await load();
    } catch (e: any) {
      showToast(e.message);
    } finally {
      setBusy(null);
    }
  };

  const hitung = useMemo(() => {
    const n: Record<string, number> = {};
    for (const a of d?.akun ?? []) if (a.active) n[a.role] = (n[a.role] ?? 0) + 1;
    return n;
  }, [d]);
  const belumTertaut = useMemo(() => (d?.akun ?? []).filter((a) => a.role === 'cs' && a.dari_crm && !a.nip && a.active), [d]);
  const baris = useMemo(() => {
    const qq = cari.trim().toLowerCase();
    return (d?.akun ?? []).filter(
      (a) =>
        a.role === tab &&
        (status === 'semua' || (status === 'aktif') === a.active) &&
        (!qq || `${a.nama} ${a.username} ${a.kode} ${a.cabang} ${a.nip ?? ''} ${a.jabatan ?? ''}`.toLowerCase().includes(qq)),
    );
  }, [d, tab, cari, status]);

  if (role && role !== 'superadmin')
    return (
      <>
        <TopBar right={<AdminLinks role={role} />} />
        <div className="page">Halaman ini khusus admin pusat.</div>
      </>
    );

  const perluCek = belumTertaut.length + (d?.menunggu.length ?? 0);
  return (
    <>
      <TopBar right={<AdminLinks role={role ?? undefined} />} />
      <div className="page">
        <div className="page-head">
          <h1>Daftar akun</h1>
          <p className="muted">
            Langsung dari database. PIN tidak bisa dilihat (tersimpan teracak); buat PIN baru dengan <b>Reset PIN</b>.
            {d && (
              <>
                {' '}
                CS, Head Store, Finance, dan Checker mengikuti data karyawan REI
                {d.csDariKaryawan ? '' : ' (saat ini CS masih dari CRM)'}
                {d.sinkron.at
                  ? d.sinkron.ok
                    ? ` — sinkron ${new Date(d.sinkron.at).toLocaleString('id-ID')}: ${d.sinkron.cs} CS, ${d.sinkron.heads} Head Store/Vice Head, ${d.sinkron.finance ?? 0} Finance, ${d.sinkron.checker ?? 0} Checker dari ${d.sinkron.karyawan} karyawan.`
                    : ` — sinkron terakhir gagal: ${d.sinkron.error}`
                  : ' — belum sinkron sejak server menyala.'}
              </>
            )}
          </p>
        </div>

        {d && d.csDariKaryawan && perluCek > 0 && (
          <div className="card" style={{ marginBottom: 16 }}>
            <header>
              Perlu dicek <small>akun CS dari CRM yang belum cocok dengan data karyawan</small>
              <span className="pill wait">{perluCek}</span>
            </header>
            <div className="body">
              <p className="muted" style={{ marginTop: 0, fontSize: 14 }}>
                <b>{belumTertaut.length}</b> akun CS dari CRM belum tertaut ke NIP (nama tidak ketemu di data karyawan). Akun ini tetap bisa login sampai
                dipasangkan atau dinonaktifkan. <b>{d.menunggu.length}</b> karyawan Frontliner belum punya akun karena cabangnya masih punya akun CRM yang
                belum tertaut: pasangkan dengan akun lamanya, atau buat akun baru.
              </p>
              <button className="btn ghost sm" onClick={() => setCek(!cek)}>
                {cek ? 'Sembunyikan' : 'Tampilkan'}
              </button>
            </div>
            {cek && (
              <table className="items">
                <tbody>
                  {belumTertaut.map((a) => {
                    const calon = d.menunggu.filter((m) => m.branchId === a.branch_id);
                    return (
                      <tr key={a.id}>
                        <td data-label="Akun CRM">
                          <b>{a.nama}</b>
                          <div className="muted" style={{ fontSize: 12 }}>
                            <code>{a.username}</code> · {a.kode}
                          </div>
                        </td>
                        <td data-label="Pasangkan dengan" style={{ minWidth: 260 }}>
                          <select
                            className="in"
                            disabled={busy === a.id}
                            value=""
                            onChange={(e) =>
                              e.target.value &&
                              aksi(a.id, () => api(`/api/admin/akun/${a.id}/nip`, { body: { nip: e.target.value } }), 'Akun dipasangkan ke data karyawan')
                            }
                          >
                            <option value="">{calon.length ? '— pilih karyawan di cabang ini —' : '— pilih karyawan (cabang lain) —'}</option>
                            {(calon.length ? calon : d.menunggu).map((m) => (
                              <option key={m.nip} value={m.nip}>
                                {m.nama} · {m.nip} · {m.kode}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <button
                            className="btn ghost sm"
                            disabled={busy === a.id}
                            onClick={() =>
                              confirm(`Nonaktifkan ${a.username}? Akun ini tidak bisa login lagi.`) &&
                              aksi(a.id, () => api(`/api/admin/akun/${a.id}/active`, { body: { active: false } }), 'Akun dinonaktifkan')
                            }
                          >
                            Nonaktifkan
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {d.menunggu.map((m) => (
                    <tr key={m.nip}>
                      <td data-label="Karyawan tanpa akun">
                        <b>{m.nama}</b>
                        <div className="muted" style={{ fontSize: 12 }}>
                          NIP {m.nip} · {m.kode}
                        </div>
                      </td>
                      <td className="muted" style={{ fontSize: 13 }}>
                        Belum punya akun
                      </td>
                      <td>
                        <button
                          className="btn sm"
                          disabled={busy === m.nip}
                          onClick={() => aksi(m.nip, () => api(`/api/admin/akun-karyawan/${encodeURIComponent(m.nip)}`, { method: 'POST' }))}
                        >
                          Buat akun
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
          {TABS.map((t) => (
            <button key={t.role} className={`btn sm ${tab === t.role ? '' : 'ghost'}`} onClick={() => setTab(t.role)}>
              {t.label} ({hitung[t.role] ?? 0})
            </button>
          ))}
        </div>
        <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 12, alignItems: 'center' }}>
          <input className="in" style={{ maxWidth: 360 }} placeholder="Cari nama, username, NIP, cabang…" value={cari} onChange={(e) => setCari(e.target.value)} />
          <select className="in" style={{ maxWidth: 160 }} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="aktif">Aktif</option>
            <option value="nonaktif">Nonaktif</option>
            <option value="semua">Semua</option>
          </select>
          <span className="muted" style={{ fontSize: 13 }}>
            {d ? `${baris.length} akun` : 'Memuat…'}
          </span>
        </div>

        <div className="card">
          <table className="items">
            <tbody>
              {baris.map((a) => (
                <tr key={a.id} style={a.active ? undefined : { opacity: 0.55 }}>
                  <td data-label="Cabang">
                    <b>{a.kode}</b>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {cabangPendek(a.cabang)}
                    </div>
                  </td>
                  <td data-label="Nama">
                    {a.nama}
                    <div className="muted" style={{ fontSize: 12 }}>
                      {[a.jabatan, a.nip ? `NIP ${a.nip}` : a.dari_crm ? 'dari CRM, belum tertaut' : 'dibuat di aplikasi', a.demo ? 'demo' : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </td>
                  <td data-label="Username">
                    <code>{a.username}</code>
                  </td>
                  <td data-label="Status" className="muted" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                    {!a.active ? (a.nonaktif_sinkron ? 'nonaktif (ada akun pribadi)' : 'nonaktif') : a.ada_pin ? 'aktif · ada PIN' : 'aktif · belum ada PIN'}
                  </td>
                  <td>
                    <button
                      className={`btn sm ${a.ada_pin ? 'ghost' : ''}`}
                      disabled={busy === a.id}
                      onClick={() =>
                        (!a.ada_pin || confirm(`Buat PIN baru untuk ${a.username}? PIN lama tidak berlaku lagi.`)) &&
                        aksi(a.id, () => api(`/api/admin/akun/${a.id}/pin`, { method: 'POST' }))
                      }
                    >
                      {a.ada_pin ? 'Reset PIN' : 'Buat PIN'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {pinBaru && (
        <div className="akun-modal" onClick={() => setPinBaru(null)}>
          <div className="card" style={{ maxWidth: 380, margin: '20vh auto 0' }} onClick={(e) => e.stopPropagation()}>
            <header>PIN baru</header>
            <div className="body">
              <p className="muted" style={{ marginTop: 0 }}>
                Untuk <code>{pinBaru.username}</code>. Catat dan berikan ke pemilik akun: PIN ini hanya ditampilkan sekali.
              </p>
              <div style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 36, fontWeight: 800, letterSpacing: 6, textAlign: 'center', margin: '12px 0' }}>
                {pinBaru.pin}
              </div>
              <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                <button className="btn ghost" onClick={() => navigator.clipboard?.writeText(pinBaru.pin).then(() => showToast('PIN disalin'))}>
                  Salin
                </button>
                <button className="btn" onClick={() => setPinBaru(null)}>
                  Selesai
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {toast}
    </>
  );
}
