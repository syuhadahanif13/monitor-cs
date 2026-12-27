// Head Store: which CS works at which counter of the branch. One CS per counter, one counter per CS (like the tablets).
// An assigned CS can pair a tablet only at its counter (signing in on the tablet goes straight there), and nobody else
// can pair one at it. Moving a CS releases the tablets in the way (back to the sign-in screen).
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, getToken } from '../../api';
import { TopBar, namaCabang, useJudul, useToast } from '../../components/ui';
import BranchSwitch from '../../components/BranchSwitch';
import AdminLinks from './AdminLinks';
import { pollSaatTerlihat } from '../../poll';

interface CounterRow {
  id: string;
  nama: string;
  melayani: boolean;
  tugas: { staffId: string; nama: string; oleh: string; at: string } | null;
  tablet: { staffId: string; nama: string } | null;
}
interface CsRow {
  id: string;
  nama: string;
  username: string;
  demo: boolean;
  counterId: string | null;
  tablet: { counterId: string; counter: string } | null;
}
interface Data {
  counters: CounterRow[];
  cs: CsRow[];
}

const tgl = (iso: string) => new Date(iso).toLocaleString('id-ID', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export default function PenugasanCounter() {
  useJudul('Penugasan counter · Raja Emas');
  const nav = useNavigate();
  const [me, setMe] = useState<{ staff: { nama: string; role: string }; branch: { nama: string } } | null>(null);
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, showToast] = useToast();

  const load = () => api<Data>('/api/headstore/penugasan').then(setData, (e) => showToast(e.message));
  useEffect(() => {
    if (!getToken()) {
      nav('/admin/login?next=/headstore/counter');
      return;
    }
    api('/api/me').then(setMe, () => nav('/admin/login?next=/headstore/counter'));
    load();
    return pollSaatTerlihat(load, 20_000); // tablets are paired and released while the page is open
  }, []);

  async function ubah(c: CounterRow, staffId: string) {
    if (!data) return;
    const cs = data.cs.find((x) => x.id === staffId);
    // "kosong": release the CS assigned here
    const body = staffId ? { staffId, counterId: c.id } : { staffId: c.tugas!.staffId, counterId: null };
    const lepas: string[] = [];
    if (cs?.tablet && cs.tablet.counterId !== c.id) lepas.push(`tablet ${cs.nama} di ${cs.tablet.counter}`);
    if (staffId && c.tablet && c.tablet.staffId !== staffId) lepas.push(`tablet ${c.tablet.nama} di ${c.nama}`);
    const pesan = staffId
      ? `Tugaskan ${cs?.nama} di ${c.nama}?${cs?.counterId && cs.counterId !== c.id ? ` Penugasan lamanya di ${data.counters.find((x) => x.id === cs.counterId)?.nama ?? 'counter lain'} dilepas.` : ''}${c.tugas && c.tugas.staffId !== staffId ? ` ${c.tugas.nama} tidak lagi ditugaskan di sini.` : ''}${lepas.length ? `\n\nAkan dilepas (kembali ke layar masuk): ${lepas.join(', ')}.` : ''}`
      : `Lepas penugasan ${c.tugas?.nama} dari ${c.nama}? Tablet yang terpasang tidak diubah.`;
    if (!window.confirm(pesan)) return;
    setBusy(c.id);
    try {
      await api('/api/headstore/penugasan', { method: 'PUT', body });
      showToast(staffId ? `${cs?.nama} ditugaskan di ${c.nama}` : `Penugasan ${c.nama} dilepas`);
      await load();
    } catch (e: any) {
      showToast(e.message);
    } finally {
      setBusy(null);
    }
  }

  const tanpaCounter = data?.cs.filter((x) => !x.counterId) ?? [];

  return (
    <>
      <TopBar
        where={me && <BranchSwitch role={me.staff.role} nama={namaCabang(me.branch.nama)} />}
        right={<AdminLinks role={me?.staff.role} nama={me?.staff.nama} />}
      />
      <div className="page hsv">
        <div className="hsv-judul">
          <h1>Penugasan counter</h1>
          <span className="hsv-ringkas">
            <span className="ms" aria-hidden>
              info
            </span>
            <span>CS yang ditugaskan langsung masuk ke counternya saat login di tablet, dan hanya CS itu yang bisa memakai counter tersebut.</span>
          </span>
        </div>
        <section className="hsv-kartu pgc-kartu" aria-label="Counter cabang">
          {!data ? (
            <p className="hsv-kosong">Memuat…</p>
          ) : !data.counters.length ? (
            <p className="hsv-kosong">Cabang ini belum punya counter.</p>
          ) : (
            <table className="pgc-tabel">
              <thead>
                <tr>
                  <th>Counter</th>
                  <th>CS bertugas</th>
                  <th>Tablet terpasang</th>
                </tr>
              </thead>
              <tbody>
                {data.counters.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <b>{c.nama}</b> {c.melayani && <span className="pill live">Melayani</span>}
                    </td>
                    <td>
                      <select
                        className="in pgc-pilih"
                        value={c.tugas?.staffId ?? ''}
                        disabled={busy === c.id || !data.cs.length}
                        onChange={(e) => ubah(c, e.target.value)}
                        aria-label={`CS bertugas di ${c.nama}`}
                      >
                        <option value="">— Belum ditugaskan —</option>
                        {data.cs.map((x) => {
                          const di = x.counterId && x.counterId !== c.id ? data.counters.find((k) => k.id === x.counterId)?.nama : null;
                          return (
                            <option key={x.id} value={x.id}>
                              {x.nama}
                              {x.demo ? ' (demo)' : ''}
                              {di ? ` · kini di ${di}` : ''}
                            </option>
                          );
                        })}
                      </select>
                      {c.tugas && (
                        <div className="muted pgc-oleh">
                          {/ \(CS\)$/.test(c.tugas.oleh) ? 'dipilih sendiri oleh CS' : `oleh ${c.tugas.oleh.replace(/ \(Head Store\)$/, '')}`} · {tgl(c.tugas.at)}
                        </div>
                      )}
                    </td>
                    <td>
                      {c.tablet ? (
                        <span className={`pill ${c.tugas && c.tugas.staffId !== c.tablet.staffId ? 'bad' : 'ok'}`}>{c.tablet.nama}</span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
        {data && (
          <section className="hsv-kartu pgc-kartu" aria-label="CS tanpa counter">
            <h2 className="pgc-sub">CS aktif tanpa penugasan ({tanpaCounter.length})</h2>
            {!data.cs.length ? (
              <p className="hsv-kosong">Belum ada akun CS aktif di cabang ini.</p>
            ) : !tanpaCounter.length ? (
              <p className="hsv-kosong">Semua CS aktif sudah ditugaskan.</p>
            ) : (
              <ul className="pgc-daftar">
                {tanpaCounter.map((x) => (
                  <li key={x.id}>
                    <b>{x.nama}</b>
                    {x.demo && <span className="pill wait">Demo</span>}
                    <span className="muted">{x.tablet ? `tablet di ${x.tablet.counter}` : 'belum ada tablet'}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
      {toast}
    </>
  );
}
