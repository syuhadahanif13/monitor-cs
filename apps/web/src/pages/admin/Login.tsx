import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, ingatPeran, setToken } from '../../api';
import { LogoLengkap } from '../../components/ui';

export default function Login() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  // Kembali ke halaman asal (mis. /edge) setelah masuk; hanya path di situs ini.
  const next = /^\/(admin|edge|finance|checker|headstore)(\/|$)/.test(params.get('next') ?? '') ? params.get('next')! : null;
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const r = await api<{ token: string; role: string }>('/api/login', { body: { username, pin }, auth: false });
      setToken(r.token);
      ingatPeran(r.role);
      // Each role lands on its own page.
      nav(next ?? (r.role === 'finance' ? '/finance' : r.role === 'checker' ? '/checker' : r.role === 'headstore' ? '/headstore' : '/admin'));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="idle login-putih" style={{ minHeight: '100vh' }}>
      <form className="card" onSubmit={submit} style={{ width: 360, color: 'var(--ink)' }}>
        <header style={{ background: 'var(--maroon)', color: '#fff', justifyContent: 'center', padding: 18 }}>
          <LogoLengkap />
        </header>
        <div className="body">
          <h2>Masuk petugas</h2>
          <label className="f">Username</label>
          <input className="in" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
          <label className="f">PIN / Password</label>
          <input className="in" type="password" autoComplete="current-password" value={pin} onChange={(e) => setPin(e.target.value)} />
          {err && <div className="error">{err}</div>}
          <button className="btn" style={{ width: '100%', marginTop: 16 }} disabled={busy || !username || !pin}>
            Masuk
          </button>
        </div>
      </form>
    </div>
  );
}
