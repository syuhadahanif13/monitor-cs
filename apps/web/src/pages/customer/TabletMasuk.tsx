import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { LogoLengkap } from '../../components/ui';
import { QrScanner } from '../../components/QrScanner';
import { TABLET_KEY } from './Home';

interface BranchOpt {
  id: string;
  kode: string;
  nama: string;
}
interface CounterOpt {
  id: string;
  nama: string;
  melayani: boolean;
  tablet: { cs: string; milikSaya: boolean } | null;
  /** Assigned by the Head Store: only that CS can pair here. */
  tugas?: { cs: string; untukSaya: boolean } | null;
}

async function call<T>(path: string, token: string | null, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(path, { method: body !== undefined ? 'POST' : 'GET', headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data as T;
}

/** "RAJA EMAS - JAKARTA BARAT - CENGKARENG" → "Jakarta Barat - Cengkareng" */
const namaCabang = (n: string) =>
  n
    .replace(/^RAJA EMAS\s*-\s*/i, '')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());

/**
 * Memasang tablet pelanggan ke akun CS: CS masuk, memilih cabang (semua cabang, cabangnya sendiri
 * terpilih otomatis) lalu counter. Tablet terikat ke akun itu; konsol CS mengikuti counter tablet-nya.
 * Sesi petugas hanya dipakai di layar ini dan tidak disimpan di tablet.
 */
export default function TabletMasuk() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [staffToken, setStaffToken] = useState<string | null>(null);
  const [staffNama, setStaffNama] = useState('');
  const [branches, setBranches] = useState<BranchOpt[] | null>(null);
  const [home, setHome] = useState<string | null>(null);
  // QR first: the CS shows "Pasang tablet" from the CS app; typing username + PIN stays as a fallback.
  const [step, setStep] = useState<'scan' | 'login' | 'cabang' | 'counter'>('scan');
  const [cari, setCari] = useState('');
  const [branch, setBranch] = useState<{ id: string; nama: string } | null>(null);
  const [counters, setCounters] = useState<CounterOpt[]>([]);
  const [current, setCurrent] = useState<{ counter: string; branch: string; cs: string | null } | null>(null);
  const [err, setErr] = useState(params.get('alasan') === 'tidak-dikenal' ? 'Tablet ini sudah tidak terpasang (dipindah, akun nonaktif, atau counter dihapus). Masuk untuk memasang ulang.' : params.get('alasan') === 'keluar' ? 'Akun CS sudah keluar dari tablet ini. Masuk dengan akun petugas berikutnya atau pindai QR "Pasang tablet".' : '');
  const [busy, setBusy] = useState(false);
  const saved = localStorage.getItem(TABLET_KEY);

  useEffect(() => {
    if (!saved) return;
    call<{ counter: string; branch: string; cs: string | null }>(`/api/display/${encodeURIComponent(saved)}/info`, null)
      .then(setCurrent)
      .catch(() => setCurrent(null));
  }, [saved]);

  // Scanned QR (or …/tablet?pasang=CODE opened directly) → tablet tied to that CS + counter.
  async function pasangQr(text: string) {
    if (busy) return;
    setBusy(true);
    setErr('');
    try {
      const r = await call<{ displayToken: string }>('/api/tablet/pair-code', null, { code: text });
      localStorage.setItem(TABLET_KEY, r.displayToken);
      nav(`/tablet/${r.displayToken}`, { replace: true });
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  }
  useEffect(() => {
    const k = params.get('pasang');
    if (k) void pasangQr(k);
  }, []);

  async function bukaCabang(token: string, id: string) {
    const r = await call<{ branch: { id: string; nama: string }; counters: CounterOpt[] }>(`/api/tablet/counters?branchId=${encodeURIComponent(id)}`, token);
    setBranch(r.branch);
    setCounters(r.counters);
    setStep('counter');
    if (!r.counters.length) setErr('Cabang ini belum punya counter. Minta admin cabang menambahkannya di Pengaturan.');
    return r.counters;
  }

  async function login(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const r = await call<{ token: string }>('/api/login', null, { username, pin });
      const b = await call<{ staff: { nama: string }; home: string; branches: BranchOpt[] }>('/api/tablet/branches', r.token);
      setPin('');
      setStaffToken(r.token);
      setStaffNama(b.staff.nama);
      setBranches(b.branches);
      setHome(b.home);
      const cs = await bukaCabang(r.token, b.home);
      // Assigned to a counter by the Head Store: straight to it, no choosing.
      const tugas = cs.find((c) => c.tugas?.untukSaya);
      if (tugas) {
        await pasang(r.token, tugas.id);
        return;
      }
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function pilihCabang(b: BranchOpt) {
    setBusy(true);
    setErr('');
    try {
      await bukaCabang(staffToken!, b.id);
      setCari('');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function pilihCounter(c: CounterOpt) {
    if (c.tablet && !c.tablet.milikSaya && !window.confirm(`${c.nama} sedang dipakai tablet milik ${c.tablet.cs}. Pindahkan counter ini ke akun Anda? Tablet ${c.tablet.cs} akan terlepas.`)) return;
    setBusy(true);
    setErr('');
    try {
      await pasang(staffToken!, c.id);
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  }

  async function pasang(token: string, counterId: string) {
    const r = await call<{ displayToken: string }>('/api/tablet/pair', token, { counterId });
    localStorage.setItem(TABLET_KEY, r.displayToken);
    setStaffToken(null);
    nav(`/tablet/${r.displayToken}`, { replace: true });
  }

  function keluar() {
    setStaffToken(null);
    setBranches(null);
    setBranch(null);
    setCounters([]);
    setUsername('');
    setErr('');
    setStep('scan');
  }

  const hasilCari = useMemo(() => {
    const k = cari.trim().toLowerCase();
    const list = branches ?? [];
    const f = k ? list.filter((b) => b.nama.toLowerCase().includes(k) || b.kode.toLowerCase().includes(k)) : list;
    return [...f].sort((a, b) => (a.id === home ? -1 : b.id === home ? 1 : a.nama.localeCompare(b.nama)));
  }, [branches, cari, home]);

  return (
    <div className="idle tablet-masuk login-putih">
      <div className="card tm-card">
        <header className="tm-head">
          <LogoLengkap />
        </header>
        <div className="body">
          {step === 'scan' && (
            <div>
              <h2 style={{ marginTop: 0 }}>Pasang tablet pelanggan</h2>
              <p className="muted" style={{ marginTop: -4 }}>
                Di aplikasi <b>Raja Emas CS</b>, tekan <b>Pasang tablet (QR)</b>, lalu arahkan QR-nya ke kamera ini. Tablet langsung terpasang ke
                CS dan counter yang bertugas.
              </p>
              {current && saved && (
                <div className="tm-current">
                  <div>
                    Sekarang terpasang di <b>{current.counter}</b> · {namaCabang(current.branch)}
                    {current.cs && (
                      <>
                        <br />
                        Milik akun <b>{current.cs}</b>
                      </>
                    )}
                  </div>
                  <button type="button" className="btn ghost sm" onClick={() => nav(`/tablet/${saved}`, { replace: true })}>
                    Kembali ke layar pelanggan
                  </button>
                </div>
              )}
              <QrScanner onCode={pasangQr} paused={busy} />
              {busy && <div className="muted" style={{ textAlign: 'center', marginTop: 8 }}>Memasang tablet…</div>}
              {err && <div className="error">{err}</div>}
              <button
                type="button"
                className="btn ghost"
                style={{ width: '100%', marginTop: 16 }}
                onClick={() => {
                  setErr('');
                  setStep('login');
                }}
              >
                Masuk dengan username & PIN
              </button>
            </div>
          )}

          {step === 'login' && (
            <form onSubmit={login}>
              <h2 style={{ marginTop: 0 }}>Pasang tablet pelanggan</h2>
              <p className="muted" style={{ marginTop: -4 }}>
                Masuk dengan akun CS. Tablet ini akan menjadi tablet pelanggan milik akun Anda.
              </p>
              {current && saved && (
                <div className="tm-current">
                  <div>
                    Sekarang terpasang di <b>{current.counter}</b> · {namaCabang(current.branch)}
                    {current.cs && (
                      <>
                        <br />
                        Milik akun <b>{current.cs}</b>
                      </>
                    )}
                  </div>
                  <button type="button" className="btn ghost sm" onClick={() => nav(`/tablet/${saved}`, { replace: true })}>
                    Kembali ke layar pelanggan
                  </button>
                </div>
              )}
              <label className="f">Username atau email</label>
              <input className="in" value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="off" autoComplete="username" autoFocus />
              <label className="f">PIN / Password</label>
              <input className="in" type="password" autoComplete="current-password" value={pin} onChange={(e) => setPin(e.target.value)} />
              {err && <div className="error">{err}</div>}
              <button className="btn" style={{ width: '100%', marginTop: 16 }} disabled={busy || !username || !pin}>
                {busy ? 'Memeriksa…' : 'Masuk'}
              </button>
              <button
                type="button"
                className="btn ghost"
                style={{ width: '100%', marginTop: 8 }}
                onClick={() => {
                  setErr('');
                  setStep('scan');
                }}
              >
                ← Pindai QR dari aplikasi CS
              </button>
            </form>
          )}

          {step === 'cabang' && (
            <div>
              <h2 style={{ marginTop: 0 }}>Pilih cabang</h2>
              <p className="muted" style={{ marginTop: -4 }}>
                Masuk sebagai <b>{staffNama}</b>
              </p>
              <input className="in" placeholder="Cari cabang, mis. Cengkareng" value={cari} onChange={(e) => setCari(e.target.value)} autoFocus />
              <div className="tm-list tm-scroll">
                {hasilCari.map((b) => (
                  <button key={b.id} className="tm-counter" disabled={busy} onClick={() => pilihCabang(b)}>
                    <span className="material-symbols-rounded" aria-hidden>
                      storefront
                    </span>
                    <b>{namaCabang(b.nama)}</b>
                    {b.id === home && <span className="pill ok">Cabang Anda</span>}
                  </button>
                ))}
                {!hasilCari.length && <div className="muted">Tidak ada cabang yang cocok.</div>}
              </div>
              {err && <div className="error">{err}</div>}
              <div className="row" style={{ gap: 8, marginTop: 16 }}>
                {branch && (
                  <button className="btn ghost grow" onClick={() => setStep('counter')} disabled={busy}>
                    ← Kembali
                  </button>
                )}
                <button className="btn ghost grow" onClick={keluar} disabled={busy}>
                  Keluar
                </button>
              </div>
            </div>
          )}

          {step === 'counter' && branch && (
            <div>
              <h2 style={{ marginTop: 0 }}>Pilih counter</h2>
              <div className="tm-branch">
                <div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    Cabang
                  </div>
                  <b>{namaCabang(branch.nama)}</b>
                </div>
                <button
                  className="btn ghost sm"
                  onClick={() => {
                    setErr('');
                    setStep('cabang');
                  }}
                  disabled={busy}
                >
                  Ganti cabang
                </button>
              </div>
              {branch.id !== home && (
                <div className="tm-note">Ini bukan cabang akun Anda. Selama tablet di sini, Anda bertugas di cabang ini dengan hak CS.</div>
              )}
              <div className="tm-list">
                {counters.map((c) => (
                  <button key={c.id} className="tm-counter" disabled={busy || (!!c.tugas && !c.tugas.untukSaya)} onClick={() => pilihCounter(c)}>
                    <span className="material-symbols-rounded" aria-hidden>
                      point_of_sale
                    </span>
                    <b>{c.nama}</b>
                    {c.tablet && <span className={`pill ${c.tablet.milikSaya ? 'ok' : ''}`}>{c.tablet.milikSaya ? 'Tablet Anda' : `Tablet ${c.tablet.cs}`}</span>}
                    {c.tugas && <span className={`pill ${c.tugas.untukSaya ? 'ok' : ''}`}>{c.tugas.untukSaya ? 'Tugas Anda' : `Tugas ${c.tugas.cs}`}</span>}
                    {c.melayani && <span className="pill live">Melayani</span>}
                  </button>
                ))}
              </div>
              {err && <div className="error">{err}</div>}
              <p className="muted" style={{ fontSize: 13 }}>
                Masuk sebagai <b>{staffNama}</b>. Transaksi yang Anda mulai di konsol akan tampil di tablet ini.
              </p>
              <button className="btn ghost" style={{ width: '100%' }} onClick={keluar} disabled={busy}>
                Bukan saya — keluar
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
