import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { rupiah, type PriceTable } from '@rajaemas/shared';
import { api, getToken } from '../../api';
import { Qr, TopBar, useToast } from '../../components/ui';
import AdminLinks from './AdminLinks';
import BranchSwitch from '../../components/BranchSwitch';

interface Overview {
  today: { n: number; deal: number; batal: number; nilai: number; rating_avg: number | null; rating_n: number };
  counters: { id: string; nama: string; displayToken: string; agentToken: string; busy: boolean; agentOnline: boolean }[];
  staff: {
    id: string;
    nama: string;
    username: string;
    role: string;
    email: string | null;
    active: boolean;
    crm_cs_id: number | null;
    has_pin: boolean;
    rating_avg: number | null;
    rating_n: number;
  }[];
}
interface CrmStaff {
  enabled: boolean;
  url: string | null;
  outletId: number | null;
  outlets: { id: number; name: string; city: string | null; province: string | null; linked_branch: string | null }[];
  lastSync: {
    at: string | null;
    ok: boolean;
    error: string | null;
    outlets: number;
    cs: number;
    changes: {
      branches: { linked: string[]; created: string[]; updated: string[] };
      added: string[];
      updated: string[];
      deactivated: string[];
    } | null;
    held: { deactivate: number; active: number } | null;
  };
  everyMinutes: number;
}
interface ApiKeyRow {
  id: string;
  name: string;
  prefix: string;
  created_by: string;
  created_at: string;
  last_used_at: string | null;
  request_count: number;
  revoked_at: string | null;
  branch_kode: string | null;
  branch_nama: string | null;
}
interface Me {
  branch: {
    nama: string;
    hargaMurni: number;
    hargaUpdatedAt: string | null;
    googleReviewUrl: string | null;
    hargaWilayahKarat: string;
    hargaWilayahBeli: string;
    hargaTabel: PriceTable | null;
  };
  harga: {
    sumber: 'api' | 'manual';
    url: string | null;
    diperbarui: string | null;
    error: string | null;
    wilayah: { karat: { id: string; nama: string }[]; beli: { id: string; nama: string }[] };
  };
  staff: { id: string; role: string };
}

/** Setup link read by the edge: Android app (QR) or Linux/Orange Pi (`sudo rajaemas-edge setup '<link>'`). */
const EDGE_CAMS = [
  { key: 'baki', label: 'Baki' },
  { key: 'timbangan', label: 'Timbangan' },
  { key: 'xrf', label: 'XRF' },
  { key: 'air', label: 'Timbangan air' },
] as const;
type EdgeCams = Record<(typeof EDGE_CAMS)[number]['key'], string>;

const edgeSetupLink = (server: string, token: string, cams: EdgeCams, xrfDevice: string) => {
  const q = new URLSearchParams({ server, token });
  // Only cameras the admin filled in; the tablet keeps its own setting for the rest.
  for (const { key } of EDGE_CAMS) if (cams[key].trim()) q.set(key, cams[key].trim());
  // XRF analyzer: TrueX "usb" or "wifi:IP:5555", "niton" (Niton XL2, edge Linux 1.8.4+) or "off"; empty = keep the edge's own setting.
  if (xrfDevice.trim()) q.set('xrfdevice', xrfDevice.trim());
  return `rajaemas-edge://setup?${q.toString()}`;
};

const ROLE_NAMA: Record<string, string> = {
  superadmin: 'Admin pusat',
  admin: 'Admin cabang',
  cs: 'Petugas CS',
  checker: 'Checker emas',
  headstore: 'Head Store',
  finance: 'Finance',
};

interface MeteraiStatusInfo {
  aktif: boolean;
  dimatikan: boolean;
  /** Superadmin may switch e-meterai on or off here. */
  bisaUbah: boolean;
  diubah: { at: string; oleh: string | null } | null;
  webhook: boolean;
  webhookUrl: string;
  antre: number;
  gagal: number;
  selesai: number;
  kuota: number | null;
  error: string | null;
}

/** E-meterai (ezMeterai): is it on, quota left, and what still has to be set up there. */
function MeteraiCard({ toast }: { toast: (m: string) => void }) {
  const [d, setD] = useState<MeteraiStatusInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api<MeteraiStatusInfo>('/api/admin/meterai').then(setD, () => {});
  useEffect(() => {
    void load();
  }, []);
  const ubah = async (aktif: boolean) => {
    const teks = aktif
      ? 'Nyalakan e-meterai? Surat kepemilikan Jual Rp5 juta ke atas dibubuhi e-meterai dan dipotong biaya materai Rp12.000, juga transaksi berjalan yang belum TTD BAST.'
      : 'Matikan e-meterai? Surat ditandatangani di kertas dengan meterai tempel dan Jual tidak dipotong biaya materai Rp12.000, juga transaksi berjalan yang belum TTD BAST.';
    if (!confirm(teks)) return;
    setBusy(true);
    try {
      const r = await api<{ transaksiDiubah: number }>('/api/admin/meterai/aktif', { method: 'PUT', body: { aktif } });
      toast(`E-meterai ${aktif ? 'dinyalakan' : 'dimatikan'}${r.transaksiDiubah ? ` · biaya materai ${r.transaksiDiubah} transaksi berjalan disesuaikan` : ''}`);
      await load();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <header>
        E-meterai surat kepemilikan
        {d && <span className={`pill ${!d.aktif ? 'wait' : d.error ? 'bad' : 'ok'}`}>{d.dimatikan ? 'dimatikan' : !d.aktif ? 'belum aktif' : d.error ? 'bermasalah' : 'aktif'}</span>}
      </header>
      <div className="body">
        {!d && <div className="muted">Memeriksa ezMeterai…</div>}
        {d?.dimatikan && (
          <p className="muted" style={{ margin: 0 }}>
            E-meterai sedang dimatikan: surat ditandatangani di kertas dengan meterai tempel dan transaksi Jual tidak dipotong biaya materai.
            {!d.bisaUbah && ' Hanya admin pusat yang dapat menyalakannya lagi.'}
          </p>
        )}
        {d?.bisaUbah && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', margin: '12px 0' }}>
            <button type="button" className={`btn sm ${d.dimatikan ? 'gold' : 'ghost'}`} disabled={busy} onClick={() => void ubah(d.dimatikan)}>
              {d.dimatikan ? 'Nyalakan e-meterai' : 'Matikan e-meterai'}
            </button>
            {d.diubah && (
              <small className="muted">
                Terakhir diubah {new Date(d.diubah.at).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}
                {d.diubah.oleh ? ` oleh ${d.diubah.oleh}` : ''}
              </small>
            )}
          </div>
        )}
        {d && !d.aktif && !d.dimatikan && (
          <p className="muted" style={{ margin: 0 }}>
            Isi <code>EZMETERAI_CLIENT_ID</code>, <code>EZMETERAI_API_KEY</code>, dan <code>EZMETERAI_WEBHOOK_TOKEN</code> di server. Tanpa itu surat terbit
            tanpa e-meterai.
          </p>
        )}
        {d?.aktif && (
          <>
            <dl className="kv">
              <dt>Sisa kuota</dt>
              <dd>{d.kuota == null ? '–' : `${d.kuota.toLocaleString('id-ID')} e-meterai`}</dd>
              <dt>Sudah dibubuhkan</dt>
              <dd>{d.selesai.toLocaleString('id-ID')} surat</dd>
              <dt>Dalam antrean</dt>
              <dd>{d.antre.toLocaleString('id-ID')} surat</dd>
              <dt>Gagal</dt>
              <dd>{d.gagal.toLocaleString('id-ID')} surat</dd>
              <dt>Webhook URL</dt>
              <dd style={{ overflowWrap: 'anywhere' }}>{d.webhookUrl}</dd>
            </dl>
            {d.error && <p style={{ color: 'var(--c-error)', marginBottom: 0 }}>{d.error}</p>}
            {!d.webhook && (
              <p className="muted" style={{ marginBottom: 0 }}>
                Webhook token belum diisi. E-meterai tetap berjalan; hasilnya diperiksa berkala.
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

interface KaryawanInfo {
  enabled: boolean;
  url: string;
  everyHours: number;
  jabatan: string[];
  lastSync: {
    at: string | null;
    ok: boolean;
    error: string | null;
    karyawan: number;
    heads: number;
    held: { deactivate: number; active: number } | null;
    changes: { added: string[]; updated: string[]; deactivated: string[]; umumOff: string[]; umumOn: string[]; paired: string[] } | null;
  };
  pairs: { nama: string; branch_id: string | null; manual: boolean; seen_at: string; kode: string | null }[];
  akun: { id: string; username: string; nama: string; nip: string; jabatan: string | null; active: boolean; has_pin: boolean; kode: string }[];
  branches: { id: string; kode: string; nama: string }[];
}

/** Admin pusat: Head Store & Vice Head accounts from the REI employee data, and which branch each employee-data branch name means. */
function KaryawanHeadStoreCard({ toast }: { toast: (m: string) => void }) {
  const [d, setD] = useState<KaryawanInfo | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [lihatAkun, setLihatAkun] = useState(false);
  const load = () => api<KaryawanInfo>('/api/admin/karyawan-headstore').then(setD, (e) => toast(e.message));
  useEffect(() => {
    load();
  }, []);
  if (!d) return null;
  const hasil = (r: { ok: boolean; error?: string }, ok: string) => toast(r.ok ? ok : `Sinkron gagal: ${r.error}`);
  const sinkron = async (paksa = false) => {
    if (paksa && !confirm(`Paksa sinkron? ${d.lastSync.held?.deactivate ?? ''} akun Head Store pribadi akan dinonaktifkan.`)) return;
    setBusy('sync');
    try {
      hasil(await api<{ ok: boolean; error?: string }>('/api/admin/karyawan-headstore/sync', { body: { paksa } }), 'Akun Head Store disinkronkan dari data karyawan REI');
      await load();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(null);
    }
  };
  const pilih = async (nama: string, branchId: string) => {
    setBusy(nama);
    try {
      hasil(
        await api<{ ok: boolean; error?: string }>('/api/admin/karyawan-headstore/cabang', { method: 'PUT', body: { nama, branchId: branchId || null } }),
        'Cabang disimpan, akun Head Store disinkronkan',
      );
      await load();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(null);
    }
  };
  const aktif = d.akun.filter((a) => a.active);
  const tanpaPin = aktif.filter((a) => !a.has_pin).length;
  const belum = d.pairs.filter((p) => !p.branch_id && !p.manual);
  const rows = [...d.pairs].sort((a, b) => Number(!!a.branch_id || a.manual) - Number(!!b.branch_id || b.manual) || a.nama.localeCompare(b.nama));
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <header>
        Head Store dari data karyawan REI <small>{d.jabatan.join(' & ')} · akun pribadi · sinkron otomatis tiap {d.everyHours} jam</small>
        <span className={`pill ${!d.enabled ? 'wait' : d.lastSync.at && !d.lastSync.ok ? 'bad' : 'ok'}`}>
          {!d.enabled ? 'belum aktif' : d.lastSync.at && !d.lastSync.ok ? 'bermasalah' : 'aktif'}
        </span>
      </header>
      <div className="body">
        {!d.enabled ? (
          <p className="muted" style={{ margin: 0 }}>
            Isi <code>KARYAWAN_API_KEY</code> di server (kunci dari Dashboard API Karyawan REI). Tanpa itu Head Store memakai akun umum{' '}
            <code>headstore.&lt;kode&gt;</code>.
          </p>
        ) : (
          <>
            <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
              {d.lastSync.at
                ? d.lastSync.ok
                  ? `Sinkron terakhir ${new Date(d.lastSync.at).toLocaleString('id-ID')}: ${d.lastSync.heads} Head Store / Vice Head dari ${d.lastSync.karyawan} karyawan. `
                  : `Sinkron terakhir gagal (${new Date(d.lastSync.at).toLocaleString('id-ID')}): ${d.lastSync.error}. Akun tidak diubah. `
                : 'Belum pernah sinkron sejak server jalan. '}
              <b>{aktif.length}</b> akun pribadi aktif{tanpaPin ? <>, <b>{tanpaPin}</b> belum punya PIN (buat lewat “Buat akun / PIN Head Store” di atas)</> : ''}.
              Username = NIP. Selama cabang punya akun pribadi yang aktif, akun umum <code>headstore.&lt;kode&gt;</code> cabang itu nonaktif.
              {belum.length ? (
                <>
                  {' '}
                  <b>{belum.length}</b> nama cabang belum dikenali — pilih cabangnya di bawah supaya Head Store-nya mendapat akun.
                </>
              ) : null}
            </p>
            <div className="row" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <button className="btn ghost" disabled={busy === 'sync'} onClick={() => sinkron()}>
                Sinkronkan sekarang
              </button>
              {d.lastSync.held && (
                <button className="btn" disabled={busy === 'sync'} onClick={() => sinkron(true)}>
                  Paksa sinkron
                </button>
              )}
              <label className="muted" style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
                <input type="checkbox" checked={lihatAkun} onChange={(e) => setLihatAkun(e.target.checked)} /> Tampilkan akun ({d.akun.length})
              </label>
            </div>
          </>
        )}
      </div>
      {d.enabled && lihatAkun && (
        <table className="items">
          <tbody>
            {d.akun.map((a) => (
              <tr key={a.id} style={a.active ? undefined : { opacity: 0.55 }}>
                <td data-label="Nama">
                  <b>{a.nama}</b>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {a.jabatan ?? '–'} · {a.kode}
                  </div>
                </td>
                <td data-label="Username">
                  <code>{a.username}</code>
                </td>
                <td data-label="Status" className="muted" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                  {!a.active ? 'nonaktif' : a.has_pin ? 'aktif' : 'belum ada PIN'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {d.enabled && rows.length > 0 && (
        <table className="items">
          <tbody>
            {rows.map((p) => (
              <tr key={p.nama}>
                <td data-label="Cabang di data karyawan">
                  <b>{p.nama}</b>
                </td>
                <td data-label="Cabang" style={{ minWidth: 280 }}>
                  <select
                    className="in"
                    disabled={busy === p.nama}
                    value={p.branch_id ?? (p.manual ? '' : 'pilih')}
                    onChange={(e) => e.target.value !== 'pilih' && pilih(p.nama, e.target.value)}
                  >
                    {!p.branch_id && !p.manual && <option value="pilih">— pilih cabang —</option>}
                    <option value="">Bukan cabang toko</option>
                    {d.branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.kode} — {b.nama}
                      </option>
                    ))}
                  </select>
                </td>
                <td data-label="Asal" className="muted" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                  {p.manual ? 'dipilih admin' : p.branch_id ? 'otomatis' : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

interface ReiInfo {
  enabled: boolean;
  url: string;
  everyHours: number;
  lastSync: { at: string | null; ok: boolean; error: string | null; branches: number; changes: { linked: string[]; updated: string[] } | null };
  branches: { id: string; kode: string; nama: string; rei_branch_id: number | null; rei_manual: boolean; rei_synced_at: string | null; rei_title: string | null }[];
  rei: { id: number; branch_number: number | null; title: string }[];
}

/** Admin pusat: which REI record (store list on the website) gives each branch its name, address, phone and hours. */
function ReiCard({ toast }: { toast: (m: string) => void }) {
  const [d, setD] = useState<ReiInfo | null>(null);
  const [semua, setSemua] = useState(false);
  const [cari, setCari] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => api<ReiInfo>('/api/admin/rei-branches').then(setD, (e) => toast(e.message));
  useEffect(() => {
    load();
  }, []);
  if (!d) return null;
  const tertaut = new Map(d.branches.filter((b) => b.rei_branch_id != null).map((b) => [b.rei_branch_id!, b.kode]));
  const belum = d.branches.filter((b) => b.rei_branch_id == null && !b.rei_manual);
  const reiBebas = d.rei.filter((r) => !tertaut.has(r.id));
  const k = cari.trim().toLowerCase();
  const rows = d.branches.filter(
    (b) => (semua || k || (b.rei_branch_id == null && !b.rei_manual)) && (!k || `${b.kode} ${b.nama} ${b.rei_title ?? ''}`.toLowerCase().includes(k)),
  );
  const simpan = async (branchId: string, reiId: string) => {
    setBusy(branchId);
    try {
      const r = await api<{ ok: boolean; error?: string }>(`/api/admin/rei-branches/${branchId}`, { method: 'PUT', body: { reiId: reiId === '' ? null : reiId } });
      toast(r.ok ? 'Tautan REI disimpan, data cabang disinkronkan' : `Tautan disimpan, tetapi sinkron gagal: ${r.error}`);
      await load();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <header>
        Data cabang dari API-REI <small>nama, alamat, telepon, jam buka, peta · sinkron otomatis tiap {d.everyHours} jam</small>
        <span className={`pill ${!d.enabled ? 'wait' : d.lastSync.at && !d.lastSync.ok ? 'bad' : 'ok'}`}>
          {!d.enabled ? 'belum aktif' : d.lastSync.at && !d.lastSync.ok ? 'bermasalah' : 'aktif'}
        </span>
      </header>
      <div className="body">
        {!d.enabled ? (
          <p className="muted" style={{ margin: 0 }}>
            Isi <code>REI_API_KEY</code> di server. Tanpa itu nama, alamat, dan telepon cabang mengikuti CRM.
          </p>
        ) : (
          <>
            <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
              {d.lastSync.at
                ? d.lastSync.ok
                  ? `Sinkron terakhir ${new Date(d.lastSync.at).toLocaleString('id-ID')}: ${d.lastSync.branches} cabang REI. `
                  : `Sinkron terakhir gagal (${new Date(d.lastSync.at).toLocaleString('id-ID')}): ${d.lastSync.error}. Data tidak diubah. `
                : 'Belum pernah sinkron sejak server jalan. '}
              <b>{tertaut.size}</b> dari {d.branches.length} cabang
              tertaut ke REI, <b>{belum.length}</b> belum, {reiBebas.length} cabang REI belum dipakai. Cabang yang tertaut memakai nama, alamat, telepon,
              jam buka, dan peta dari REI; sinkron CRM tidak mengubahnya lagi (kota tetap dari CRM). Tautan otomatis dibuat bila nama dan nomor telepon cocok. Pilihan di
              sini tidak diubah lagi oleh sinkron; pilih “Tidak ada di REI” untuk cabang yang memang tidak ada di website.
            </p>
            <div className="row" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <input className="in" style={{ maxWidth: 260 }} placeholder="Cari kode atau nama cabang" value={cari} onChange={(e) => setCari(e.target.value)} />
              <label className="muted" style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
                <input type="checkbox" checked={semua} onChange={(e) => setSemua(e.target.checked)} /> Tampilkan semua cabang
              </label>
              <button
                className="btn ghost"
                disabled={busy === 'sync'}
                onClick={async () => {
                  setBusy('sync');
                  try {
                    const r = await api<{ ok: boolean; error?: string }>('/api/admin/rei-branches/sync', { method: 'POST' });
                    toast(r.ok ? 'Data cabang disinkronkan dari REI' : `Sinkron gagal: ${r.error}`);
                    await load();
                  } catch (e: any) {
                    toast(e.message);
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                Sinkronkan sekarang
              </button>
            </div>
          </>
        )}
      </div>
      {d.enabled && (
        <table className="items">
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td className="muted">{k ? 'Tidak ada cabang yang cocok.' : 'Semua cabang sudah tertaut atau ditandai tidak ada di REI.'}</td>
              </tr>
            )}
            {rows.map((b) => (
              <tr key={b.id}>
                <td data-label="Cabang">
                  <b>{b.kode}</b>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {b.nama}
                  </div>
                </td>
                <td data-label="Cabang REI" style={{ minWidth: 280 }}>
                  <select
                    className="in"
                    disabled={busy === b.id}
                    value={b.rei_branch_id != null ? String(b.rei_branch_id) : b.rei_manual ? '' : 'pilih'}
                    onChange={(e) => e.target.value !== 'pilih' && simpan(b.id, e.target.value)}
                  >
                    {b.rei_branch_id == null && !b.rei_manual && <option value="pilih">— pilih cabang REI —</option>}
                    <option value="">Tidak ada di REI</option>
                    {b.rei_branch_id != null && !d.rei.some((r) => r.id === b.rei_branch_id) && (
                      <option value={String(b.rei_branch_id)}>#{b.rei_branch_id} (tidak ada lagi di REI)</option>
                    )}
                    {d.rei.map((r) => (
                      <option key={r.id} value={r.id} disabled={tertaut.has(r.id) && r.id !== b.rei_branch_id}>
                        {r.branch_number != null ? `${r.branch_number}. ` : ''}
                        {r.title}
                        {tertaut.has(r.id) && r.id !== b.rei_branch_id ? ` (${tertaut.get(r.id)})` : ''}
                      </option>
                    ))}
                  </select>
                </td>
                <td data-label="Asal" className="muted" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                  {b.rei_manual ? 'dipilih admin' : b.rei_branch_id != null ? 'otomatis' : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

interface FinGrupData {
  grup: { id: string; nama: string; cabang: string[] }[];
  cabang: { id: string; kode: string; nama: string; kota: string | null }[];
  finance: { id: string; nama: string; username: string; active: boolean; grup: string | null }[];
}

/** New finance account: which branches it holds — finance pusat, an existing group, or branches picked here. */
function FinanceCakupan({
  grup,
  cabang,
  onChange,
}: {
  grup: string;
  cabang: string[];
  onChange: (v: { grup: string; cabang: string[] }) => void;
}) {
  const [d, setD] = useState<FinGrupData | null>(null);
  const [cari, setCari] = useState('');
  useEffect(() => {
    api<FinGrupData>('/api/admin/finance-grup').then(setD, () => setD({ grup: [], cabang: [], finance: [] }));
  }, []);
  if (!d) return <div className="muted" style={{ fontSize: 13, marginTop: 10 }}>Memuat cabang…</div>;
  const grupCabang = new Map<string, string>();
  for (const g of d.grup) for (const c of g.cabang) grupCabang.set(c, g.nama);
  const k = cari.trim().toLowerCase();
  const daftar = d.cabang.filter((c) => !k || `${c.kode} ${c.nama} ${c.kota ?? ''}`.toLowerCase().includes(k));
  const pilih = new Set(cabang);
  return (
    <div className="fin-grup-edit" style={{ marginTop: 10 }}>
      <label className="f" style={{ margin: 0 }}>Cabang yang dipegang akun finance ini</label>
      <select className="in" style={{ maxWidth: 420 }} value={grup} onChange={(e) => onChange({ grup: e.target.value, cabang: [] })}>
        <option value="">Finance pusat (semua cabang di luar grup)</option>
        <option value="pilih">Pilih cabang tertentu…</option>
        {d.grup.map((g) => (
          <option key={g.id} value={g.id}>
            Grup {g.nama} ({g.cabang.length} cabang)
          </option>
        ))}
      </select>
      {grup === 'pilih' && (
        <>
          <div className="row" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <input className="in" style={{ maxWidth: 260 }} placeholder="Cari kode, nama, atau kota cabang" value={cari} onChange={(e) => setCari(e.target.value)} />
            <span className="muted" style={{ fontSize: 14 }}>{pilih.size} cabang dipilih</span>
          </div>
          <div className="fin-grup-cabang">
            {daftar.map((c) => {
              const lain = grupCabang.get(c.id);
              return (
                <label key={c.id} className={pilih.has(c.id) ? 'on' : ''}>
                  <input
                    type="checkbox"
                    checked={pilih.has(c.id)}
                    onChange={(e) => {
                      const n = new Set(pilih);
                      if (e.target.checked) n.add(c.id);
                      else n.delete(c.id);
                      onChange({ grup, cabang: [...n] });
                    }}
                  />
                  <span>
                    {c.nama.replace(/^RAJA EMAS\s*-\s*/i, '')}
                    <small className="muted">
                      {' '}
                      {c.kota ?? c.kode}
                      {lain && ` · ${pilih.has(c.id) ? 'pindah dari' : 'grup'} ${lain}`}
                    </small>
                  </span>
                </label>
              );
            })}
          </div>
          <div className="muted" style={{ fontSize: 13 }}>
            Cabang yang dipilih hanya terlihat oleh akun ini (dibuat grup “Finance &lt;nama&gt;”, bisa diubah di kartu Grup Finance).
          </div>
        </>
      )}
    </div>
  );
}

/** Admin pusat: Finance groups — a free set of branches; a finance account in a group sees and pays only those. */
function FinanceGrupCard({ toast }: { toast: (m: string) => void }) {
  const [d, setD] = useState<FinGrupData | null>(null);
  const [edit, setEdit] = useState<{ id: string | null; nama: string; cabang: Set<string> } | null>(null);
  const [cari, setCari] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api<FinGrupData>('/api/admin/finance-grup').then(setD, (e) => toast(e.message));
  useEffect(() => {
    load();
  }, []);
  if (!d) return null;
  const grupCabang = new Map<string, string>();
  for (const g of d.grup) for (const c of g.cabang) grupCabang.set(c, g.nama);
  const k = cari.trim().toLowerCase();
  const daftar = d.cabang.filter((c) => !k || `${c.kode} ${c.nama} ${c.kota ?? ''}`.toLowerCase().includes(k));
  const run = async (f: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await f();
      toast(ok);
      await load();
      return true;
    } catch (e: any) {
      toast(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const simpan = async () => {
    if (!edit) return;
    const body = { nama: edit.nama, cabang: [...edit.cabang] };
    const ok = await run(
      () => api(edit.id ? `/api/admin/finance-grup/${edit.id}` : '/api/admin/finance-grup', { method: edit.id ? 'PUT' : 'POST', body }),
      `Grup ${edit.nama.trim()} disimpan`,
    );
    if (ok) setEdit(null);
  };
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <header>
        Grup Finance <small>akun finance dalam grup hanya melihat dan membayar transaksi cabang grupnya</small>
      </header>
      <div className="body">
        <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
          Cabang dalam grup yang punya akun finance hanya terlihat oleh finance grup itu: finance pusat (akun tanpa grup) dan grup lain tidak melihat
          transaksinya. Grup tanpa akun finance belum memisahkan apa pun. Satu cabang hanya bisa ikut satu grup; memilihnya di grup lain memindahkannya.
          {d.cabang.length - grupCabang.size > 0 && ` ${d.cabang.length - grupCabang.size} cabang belum masuk grup mana pun — dipegang finance pusat.`}
        </p>
        {!!d.grup.length && (
          <table className="items" style={{ marginBottom: 12 }}>
            <tbody>
              {d.grup.map((g) => {
                const anggota = d.finance.filter((f) => f.grup === g.id);
                return (
                  <tr key={g.id}>
                    <td>
                      <b>{g.nama}</b>
                    </td>
                    <td className="muted">{g.cabang.length} cabang</td>
                    <td className="muted">{anggota.length ? anggota.map((f) => f.nama).join(', ') : 'belum ada akun finance'}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button className="btn ghost sm" disabled={busy} onClick={() => setEdit({ id: g.id, nama: g.nama, cabang: new Set(g.cabang) })}>
                        Ubah
                      </button>
                      <button
                        className="btn ghost sm"
                        style={{ marginLeft: 6 }}
                        disabled={busy}
                        onClick={() => {
                          if (!confirm(`Hapus grup ${g.nama}? Akun finance di grup ini menjadi finance pusat, dan cabangnya kembali dipegang finance pusat.`)) return;
                          run(() => api(`/api/admin/finance-grup/${g.id}`, { method: 'DELETE' }), `Grup ${g.nama} dihapus`);
                        }}
                      >
                        Hapus
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {edit ? (
          <div className="fin-grup-edit">
            <div className="row" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <input className="in" style={{ maxWidth: 260 }} placeholder="Nama grup, mis. Jawa Barat" value={edit.nama} autoFocus onChange={(e) => setEdit({ ...edit, nama: e.target.value })} />
              <input className="in" style={{ maxWidth: 260 }} placeholder="Cari kode, nama, atau kota cabang" value={cari} onChange={(e) => setCari(e.target.value)} />
              <span className="muted" style={{ fontSize: 14 }}>{edit.cabang.size} cabang dipilih</span>
            </div>
            <div className="fin-grup-cabang">
              {daftar.map((c) => {
                const lain = grupCabang.get(c.id);
                const pilih = edit.cabang.has(c.id);
                return (
                  <label key={c.id} className={pilih ? 'on' : ''}>
                    <input
                      type="checkbox"
                      checked={pilih}
                      onChange={(e) => {
                        const n = new Set(edit.cabang);
                        if (e.target.checked) n.add(c.id);
                        else n.delete(c.id);
                        setEdit({ ...edit, cabang: n });
                      }}
                    />
                    <span>
                      {c.nama.replace(/^RAJA EMAS\s*-\s*/i, '')}
                      <small className="muted">
                        {' '}
                        {c.kota ?? c.kode}
                        {lain && lain !== edit.nama && !pilih && ` · grup ${lain}`}
                        {lain && pilih && !d.grup.find((g) => g.id === edit.id)?.cabang.includes(c.id) && ` · pindah dari ${lain}`}
                      </small>
                    </span>
                  </label>
                );
              })}
            </div>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn sm" disabled={busy || edit.nama.trim().length < 2} onClick={simpan}>
                Simpan grup
              </button>
              <button className="btn ghost sm" onClick={() => setEdit(null)}>
                Batal
              </button>
            </div>
          </div>
        ) : (
          <button className="btn ghost sm" onClick={() => setEdit({ id: null, nama: '', cabang: new Set() })}>
            + Grup baru
          </button>
        )}
        <h4 style={{ margin: '18px 0 6px' }}>Akun finance</h4>
        {d.finance.length ? (
          <table className="items">
            <tbody>
              {d.finance.map((f) => (
                <tr key={f.id} style={f.active ? undefined : { opacity: 0.55 }}>
                  <td>
                    <b>{f.nama}</b> <span className="muted">{f.username}</span>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <select
                      className="in"
                      style={{ maxWidth: 260 }}
                      value={f.grup ?? ''}
                      disabled={busy}
                      onChange={(e) =>
                        run(
                          () => api(`/api/admin/staff/${f.id}/finance-grup`, { body: { grup: e.target.value || null } }),
                          `${f.nama}: ${e.target.value ? `grup ${d.grup.find((g) => g.id === e.target.value)?.nama}` : 'finance pusat'}`,
                        )
                      }
                    >
                      <option value="">Finance pusat (cabang di luar grup)</option>
                      {d.grup.map((g) => (
                        <option key={g.id} value={g.id}>
                          Grup {g.nama} ({g.cabang.length} cabang)
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted" style={{ margin: 0 }}>
            Belum ada akun finance. Buat di “Tambah petugas” dengan peran Finance.
          </p>
        )}
      </div>
    </div>
  );
}

interface PromoRow {
  id: string;
  judul: string;
  teks: string | null;
  gambarUrl: string | null;
  tautan: string | null;
  mulai: string | null;
  selesai: string | null;
  durasi: number;
  aktif: boolean;
  cabang: string[];
}
type PromoForm = Omit<PromoRow, 'id' | 'gambarUrl' | 'teks' | 'tautan' | 'mulai' | 'selesai'> & {
  id: string | null;
  teks: string;
  tautan: string;
  mulai: string;
  selesai: string;
  gambarUrl: string | null;
  gambar?: string;
};

interface UlasanRow {
  id: string;
  kode: string;
  nama: string;
  alamat: string | null;
  url: string | null;
  placeId: string | null;
  placeNama: string | null;
  placeAlamat: string | null;
  /** false: the Google place found earlier does not name this branch's area */
  cocok: boolean | null;
}

/**
 * Admin pusat: the Google review link (and QR) of every branch, found on Google Places by the branch's name and
 * address. Goes through the branches one by one; a found place is shown so its match can be checked.
 */
function UlasanGoogleCard({ toast }: { toast: (m: string) => void }) {
  const [d, setD] = useState<{ aktif: boolean; cabang: UlasanRow[] } | null>(null);
  const [jalan, setJalan] = useState<{ i: number; n: number } | null>(null);
  const [gagal, setGagal] = useState<Record<string, string>>({});
  const [timpa, setTimpa] = useState(false);
  const [lihat, setLihat] = useState<UlasanRow | null>(null);
  const [cari, setCari] = useState('');
  const load = () => api<{ aktif: boolean; cabang: UlasanRow[] }>('/api/admin/ulasan-google').then(setD, (e) => toast(e.message));
  useEffect(() => {
    load();
  }, []);
  if (!d) return null;
  // a link that does not match its branch is searched again too
  const daftar = d.cabang.filter((c) => timpa || !c.url || c.cocok === false);
  const mulai = async () => {
    setGagal({});
    const g: Record<string, string> = {};
    let ok = 0;
    for (let i = 0; i < daftar.length; i++) {
      setJalan({ i: i + 1, n: daftar.length });
      try {
        const r = await api<{ ok: boolean; error?: string; dilewati?: boolean }>(`/api/admin/ulasan-google/${daftar[i].id}/cari`, { body: { timpa } });
        if (r.ok && !r.dilewati) ok++;
        if (!r.ok) g[daftar[i].id] = r.error ?? 'gagal';
      } catch (e: any) {
        g[daftar[i].id] = e.message;
        if (/GOOGLE_PLACES_API_KEY|admin pusat/.test(e.message)) break;
      }
    }
    setGagal(g);
    setJalan(null);
    toast(`${ok} link ulasan diisi${Object.keys(g).length ? `, ${Object.keys(g).length} perlu dicek` : ''}`);
    load();
  };
  const k = cari.trim().toLowerCase();
  const terisi = d.cabang.filter((c) => c.url).length;
  const salah = d.cabang.filter((c) => c.cocok === false).length;
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <header>
        Link ulasan Google semua cabang{' '}
        <small>
          {terisi} dari {d.cabang.length} cabang sudah punya QR ulasan{salah ? ` · ${salah} perlu dicek` : ''}
        </small>
      </header>
      <div className="body">
        <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
          Dicari di Google Maps berdasarkan nama dan alamat cabang; hanya tempat bernama “Raja Emas …” yang dipakai. Link ini menjadi QR ulasan di
          tablet pelanggan (kartu rating CS dan halaman terima kasih). Periksa nama tempat yang ditemukan; bila salah, isi link yang benar dari akun
          admin cabang itu.
        </p>
        {!d.aktif ? (
          <div className="error">GOOGLE_PLACES_API_KEY belum diisi di server (Environment Dokploy).</div>
        ) : (
          <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <button className="btn gold" disabled={!!jalan || !daftar.length} onClick={mulai}>
              {jalan ? `Mencari ${jalan.i} / ${jalan.n}…` : `Cari link ulasan (${daftar.length} cabang)`}
            </button>
            <label className="muted" style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'center' }}>
              <input type="checkbox" checked={timpa} disabled={!!jalan} onChange={(e) => setTimpa(e.target.checked)} /> cari ulang juga cabang yang sudah punya link
            </label>
          </div>
        )}
        <input className="in" style={{ marginTop: 12, maxWidth: 320 }} placeholder="Cari cabang" value={cari} onChange={(e) => setCari(e.target.value)} />
        <div style={{ overflow: 'auto', maxHeight: 420, marginTop: 8 }}>
          <table className="items">
            <thead>
              <tr>
                <th>Cabang</th>
                <th>Tempat di Google Maps</th>
                <th>QR</th>
              </tr>
            </thead>
            <tbody>
              {d.cabang
                .filter((c) => !k || `${c.kode} ${c.nama} ${c.placeNama ?? ''}`.toLowerCase().includes(k))
                .map((c) => (
                  <tr key={c.id}>
                    <td>
                      <b>{c.nama.replace(/^RAJA EMAS\s*-\s*/i, '')}</b>
                      <div className="muted" style={{ fontSize: 12 }}>{c.alamat || '–'}</div>
                    </td>
                    <td>
                      {gagal[c.id] ? (
                        <span className="bad" style={{ fontSize: 13 }}>{gagal[c.id]}</span>
                      ) : c.placeNama ? (
                        <>
                          {c.cocok === false && (
                            <div className="bad" style={{ fontSize: 13 }}>
                              Bukan tempat cabang ini? Cari ulang atau isi link yang benar.
                            </div>
                          )}
                          {c.placeNama}
                          <div className="muted" style={{ fontSize: 12 }}>{c.placeAlamat}</div>
                        </>
                      ) : c.url ? (
                        <span className="muted" style={{ fontSize: 13 }}>diisi manual</span>
                      ) : (
                        <span className="muted" style={{ fontSize: 13 }}>belum ada</span>
                      )}
                    </td>
                    <td>
                      {c.url && (
                        <button className="btn ghost sm" onClick={() => setLihat(c)}>
                          Lihat QR
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        {lihat?.url && (
          <div className="lacak-latar" onClick={() => setLihat(null)}>
            <div className="card" style={{ maxWidth: 360, width: '100%', textAlign: 'center' }} onClick={(e) => e.stopPropagation()}>
              <header>{lihat.nama.replace(/^RAJA EMAS\s*-\s*/i, '')}</header>
              <div className="body">
                <Qr value={lihat.url} size={220} />
                <p style={{ fontSize: 13, overflowWrap: 'anywhere' }}>
                  <a href={lihat.url} target="_blank" rel="noreferrer">
                    {lihat.url}
                  </a>
                </p>
                <button className="btn" onClick={() => setLihat(null)}>
                  Tutup
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Admin pusat: graphics on the customer tablet. tempat 'selesai' = promos after a finished transaction, before the
 * thank-you + Google Maps page; 'tunggu' = full screen, one after another, while the Head Store validates.
 */
function PromoCard({ toast, tempat = 'selesai' }: { toast: (m: string) => void; tempat?: 'selesai' | 'tunggu' }) {
  const tunggu = tempat === 'tunggu';
  const nama = tunggu ? 'Materi' : 'Promo';
  const [d, setD] = useState<{ promo: PromoRow[]; cabang: FinGrupData['cabang'] } | null>(null);
  const [f, setF] = useState<PromoForm | null>(null);
  const [cari, setCari] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api<{ promo: PromoRow[]; cabang: FinGrupData['cabang'] }>(`/api/admin/promo?tempat=${tempat}`).then(setD, (e) => toast(e.message));
  useEffect(() => {
    load();
  }, []);
  if (!d) return null;
  const hariIni = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });
  const berlaku = (p: PromoRow) => p.aktif && (!p.mulai || p.mulai <= hariIni) && (!p.selesai || p.selesai >= hariIni);
  const namaCabang = (id: string) => d.cabang.find((c) => c.id === id)?.nama.replace(/^RAJA EMAS\s*-\s*/i, '') ?? '?';
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast(ok);
      await load();
      return true;
    } catch (e: any) {
      toast(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const pilihGambar = (file: File | undefined) => {
    if (!file || !f) return;
    const r = new FileReader();
    r.onload = () => setF({ ...f, gambar: String(r.result), gambarUrl: String(r.result) });
    r.readAsDataURL(file);
  };
  const simpan = async () => {
    if (!f) return;
    const { id, gambarUrl, gambar, ...rest } = f;
    const body = { ...rest, tempat, ...(gambar ? { gambar } : {}) };
    if (await run(() => api(id ? `/api/admin/promo/${id}` : '/api/admin/promo', { method: id ? 'PUT' : 'POST', body }), `${nama} “${f.judul.trim()}” disimpan`)) setF(null);
  };
  const k = cari.trim().toLowerCase();
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <header>
        {tunggu ? (
          <>
            Materi grafis layar tunggu <small>satu layar penuh di tablet pelanggan selama transaksi menunggu validasi Head Store</small>
          </>
        ) : (
          <>
            Promo di tablet pelanggan <small>tampil setelah transaksi selesai, lalu halaman terima kasih dengan QR Google Maps cabang</small>
          </>
        )}
      </header>
      <div className="body">
        <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
          {tunggu ? (
            <>
              Selama menunggu validasi, tablet menampilkan detail transaksi 15 detik, lalu materi yang berlaku hari ini (hingga 20, terbaru lebih dulu)
              bergantian satu layar penuh, masing-masing selama durasinya. Pelanggan menyentuh layar untuk melihat detail lagi. Ukuran terbaik:
              gambar mendatar <b>1920 × 1200 px</b> (rasio 16:10, layar tablet); rasio lain diberi latar ungu tua. Tautan diisi → QR kecil di pojok kanan atas.
            </>
          ) : (
            <>
              Tablet menampilkan hingga 5 promo yang berlaku hari ini (terbaru lebih dulu), masing-masing selama durasinya; pelanggan bisa menekan “Lanjut”.
              QR Google Maps memakai tautan ulasan cabang bila diisi, selain itu peta cabang dari REI.
            </>
          )}
        </p>
        {!!d.promo.length && (
          <div className="promo-admin">
            {d.promo.map((p) => (
              <div key={p.id} className={`promo-admin-item ${berlaku(p) ? '' : 'mati'}`}>
                {p.gambarUrl && <img src={p.gambarUrl} alt="" />}
                <div>
                  <b>{p.judul}</b>{' '}
                  <span className={`pill ${berlaku(p) ? 'ok' : 'wait'}`}>{!p.aktif ? 'nonaktif' : berlaku(p) ? 'tampil' : 'di luar tanggal'}</span>
                  <div className="muted" style={{ fontSize: 13 }}>
                    {p.mulai || p.selesai ? `${p.mulai ?? '…'} s.d. ${p.selesai ?? '…'}` : 'tanpa batas tanggal'} · {p.durasi} detik ·{' '}
                    {p.cabang.length ? `${p.cabang.length} cabang (${p.cabang.slice(0, 3).map(namaCabang).join(', ')}${p.cabang.length > 3 ? ', …' : ''})` : 'semua cabang'}
                  </div>
                </div>
                <div style={{ whiteSpace: 'nowrap' }}>
                  <button
                    className="btn ghost sm"
                    disabled={busy}
                    onClick={() =>
                      setF({ ...p, teks: p.teks ?? '', tautan: p.tautan ?? '', mulai: p.mulai ?? '', selesai: p.selesai ?? '' })
                    }
                  >
                    Ubah
                  </button>
                  <button
                    className="btn ghost sm"
                    style={{ marginLeft: 6 }}
                    disabled={busy}
                    onClick={() => confirm(`Hapus ${nama.toLowerCase()} “${p.judul}”?`) && run(() => api(`/api/admin/promo/${p.id}`, { method: 'DELETE' }), `${nama} dihapus`)}
                  >
                    Hapus
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {f ? (
          <div className="fin-grup-edit" style={{ marginTop: 12 }}>
            <div className="promo-form">
              <label className="promo-foto">
                {f.gambarUrl ? <img src={f.gambarUrl} alt="" /> : <span className="muted">{tunggu ? 'Unggah materi grafis (JPG/PNG, 1920 × 1200 px)' : 'Pilih gambar promo (JPG/PNG)'}</span>}
                <input type="file" accept="image/jpeg,image/png" hidden onChange={(e) => pilihGambar(e.target.files?.[0])} />
              </label>
              <div style={{ display: 'grid', gap: 8 }}>
                <input
                  className="in"
                  placeholder={tunggu ? 'Nama materi, mis. Emas batangan LM Desember' : 'Judul, mis. Bonus cashback 0,5%'}
                  value={f.judul}
                  onChange={(e) => setF({ ...f, judul: e.target.value })}
                />
                {!tunggu && <textarea className="in" rows={3} placeholder="Keterangan singkat (opsional)" value={f.teks} onChange={(e) => setF({ ...f, teks: e.target.value })} />}
                <input className="in" placeholder="Tautan info lengkap, tampil sebagai QR (opsional)" value={f.tautan} onChange={(e) => setF({ ...f, tautan: e.target.value })} />
                <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <label className="muted" style={{ fontSize: 13 }}>
                    Mulai <input className="in" type="date" value={f.mulai} onChange={(e) => setF({ ...f, mulai: e.target.value })} />
                  </label>
                  <label className="muted" style={{ fontSize: 13 }}>
                    Selesai <input className="in" type="date" value={f.selesai} onChange={(e) => setF({ ...f, selesai: e.target.value })} />
                  </label>
                  <label className="muted" style={{ fontSize: 13 }}>
                    Durasi{' '}
                    <input className="in" type="number" min={3} max={60} style={{ width: 70 }} value={f.durasi} onChange={(e) => setF({ ...f, durasi: Number(e.target.value) })} /> detik
                  </label>
                  <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
                    <input type="checkbox" checked={f.aktif} onChange={(e) => setF({ ...f, aktif: e.target.checked })} /> Aktif
                  </label>
                </div>
              </div>
            </div>
            <details>
              <summary style={{ cursor: 'pointer' }}>
                Cabang: <b>{f.cabang.length ? `${f.cabang.length} cabang dipilih` : 'semua cabang'}</b>
              </summary>
              <input className="in" style={{ maxWidth: 260, margin: '8px 0' }} placeholder="Cari cabang" value={cari} onChange={(e) => setCari(e.target.value)} />
              <div className="fin-grup-cabang">
                {d.cabang
                  .filter((c) => !k || `${c.kode} ${c.nama} ${c.kota ?? ''}`.toLowerCase().includes(k))
                  .map((c) => (
                    <label key={c.id} className={f.cabang.includes(c.id) ? 'on' : ''}>
                      <input
                        type="checkbox"
                        checked={f.cabang.includes(c.id)}
                        onChange={(e) => setF({ ...f, cabang: e.target.checked ? [...f.cabang, c.id] : f.cabang.filter((x) => x !== c.id) })}
                      />
                      <span>
                        {c.nama.replace(/^RAJA EMAS\s*-\s*/i, '')} <small className="muted">{c.kota ?? c.kode}</small>
                      </span>
                    </label>
                  ))}
              </div>
            </details>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn sm" disabled={busy || f.judul.trim().length < 3 || !f.gambarUrl} onClick={simpan}>
                Simpan {nama.toLowerCase()}
              </button>
              <button className="btn ghost sm" onClick={() => setF(null)}>
                Batal
              </button>
            </div>
          </div>
        ) : (
          <button
            className="btn ghost sm"
            style={{ marginTop: d.promo.length ? 12 : 0 }}
            onClick={() => setF({ id: null, judul: '', teks: '', tautan: '', mulai: '', selesai: '', durasi: tunggu ? 10 : 8, aktif: true, cabang: [], gambarUrl: null })}
          >
            {tunggu ? '+ Unggah materi grafis' : '+ Promo baru'}
          </button>
        )}
      </div>
    </div>
  );
}

export default function Pengaturan() {
  const nav = useNavigate();
  const [me, setMe] = useState<Me | null>(null);
  const [ov, setOv] = useState<Overview | null>(null);
  const [toast, showToast] = useToast();
  const [harga, setHarga] = useState('');
  const [reviewUrl, setReviewUrl] = useState('');
  const [wil, setWil] = useState({ karat: '', beli: '' });
  const [counterNama, setCounterNama] = useState('');
  const [counterJumlah, setCounterJumlah] = useState(1);
  const [st, setSt] = useState({ nama: '', username: '', pin: '', role: 'cs' });
  const [finCakupan, setFinCakupan] = useState<{ grup: string; cabang: string[] }>({ grup: '', cabang: [] });
  const [finVer, setFinVer] = useState(0); // remounts the Grup Finance card after a finance account is added
  const [showToken, setShowToken] = useState<string | null>(null);
  const [edgeServer, setEdgeServer] = useState(location.origin);
  const [edgeCams, setEdgeCams] = useState<EdgeCams>({ baki: '', timbangan: '', xrf: '', air: '' });
  const [edgeXrf, setEdgeXrf] = useState('usb');
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [keyName, setKeyName] = useState('');
  const [keyBranchOnly, setKeyBranchOnly] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [crm, setCrm] = useState<CrmStaff | null>(null);
  const [crmOutlet, setCrmOutlet] = useState('');
  const [pinFor, setPinFor] = useState<{ id: string; pin: string } | null>(null);

  const load = async () => {
    const m = await api<Me>('/api/me');
    setMe(m);
    setHarga(String(m.branch.hargaMurni));
    setReviewUrl(m.branch.googleReviewUrl ?? '');
    setWil({ karat: m.branch.hargaWilayahKarat, beli: m.branch.hargaWilayahBeli });
    if (m.staff.role === 'admin' || m.staff.role === 'superadmin') {
      setOv(await api<Overview>('/api/admin/overview'));
      if (m.staff.role === 'superadmin') setKeys(await api<ApiKeyRow[]>('/api/admin/api-keys'));
      const c = await api<CrmStaff>('/api/admin/crm-staff');
      setCrm(c);
      setCrmOutlet(c.outletId != null ? String(c.outletId) : '');
    }
  };
  useEffect(() => {
    if (!getToken()) {
      nav('/admin/login');
      return;
    }
    load().catch((e) => showToast(e.message));
  }, []);

  // Nomor lanjutan "Counter N" (server menghitung ulang saat menyimpan).
  const counterAkhir = Math.max(0, ...(ov?.counters ?? []).map((c) => Number(/^counter\s*(\d{1,4})$/i.exec(c.nama.trim())?.[1] ?? 0)));
  const counterBaru = `Counter ${counterAkhir + 1}${counterJumlah > 1 ? `–${counterAkhir + counterJumlah}` : ''}`;

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      showToast(ok);
      await load();
    } catch (e: any) {
      showToast(e.message);
    }
  };

  if (!me) return <TopBar right={<AdminLinks />} />;
  if (me.staff.role !== 'admin' && me.staff.role !== 'superadmin')
    return (
      <>
        <TopBar right={<AdminLinks role={me.staff.role} />} />
        <div className="page">Halaman ini khusus admin.</div>
      </>
    );

  return (
    <>
      <TopBar where={<BranchSwitch role={me.staff.role} nama={me.branch.nama} />} right={<AdminLinks role={me.staff.role} />} />
      <div className="page">
        <div className="page-head">
          <h1>Pengaturan cabang</h1>
          <p className="muted">Ringkasan hari ini, harga emas, petugas, counter, dan pemasangan edge.</p>
          {me.staff.role === 'superadmin' && (
            <a className="btn ghost sm" href="/admin/latih-air" style={{ marginTop: 12 }}>
              Foto latih timbangan air
            </a>
          )}
        </div>

        {ov && (
          <div className="stats">
            <div className="card">
              <div className="body">
                <div className="eyebrow">Transaksi hari ini</div>
                <h2>{ov.today.n}</h2>
              </div>
            </div>
            <div className="card">
              <div className="body">
                <div className="eyebrow">Jadi jual</div>
                <h2>{ov.today.deal}</h2>
              </div>
            </div>
            <div className="card">
              <div className="body">
                <div className="eyebrow">Batal</div>
                <h2>{ov.today.batal}</h2>
              </div>
            </div>
            <div className="card">
              <div className="body">
                <div className="eyebrow">Rating hari ini</div>
                <h2>{ov.today.rating_avg != null ? `★ ${ov.today.rating_avg.toLocaleString('id-ID')}` : '–'}</h2>
                <div className="muted" style={{ fontSize: 12 }}>{ov.today.rating_n} penilaian</div>
              </div>
            </div>
            <div className="card">
              <div className="body">
                <div className="eyebrow">Nilai pembelian</div>
                <h2>{rupiah(Number(ov.today.nilai))}</h2>
              </div>
            </div>
          </div>
        )}

        <div className="settings">
          {me.harga.sumber === 'api' ? (
            <div className="card">
              <header>
                Harga emas <small>daftar harga resmi · api-harga</small>
              </header>
              <div className="body">
                <div className="form-grid">
                  <label>
                    <span className="f">Wilayah Harga per Karat (perhiasan)</span>
                    <select className="in" value={wil.karat} onChange={(e) => setWil({ ...wil, karat: e.target.value })}>
                      {me.harga.wilayah.karat.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.nama}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span className="f">Wilayah Harga Kami Beli (logam mulia)</span>
                    <select className="in" value={wil.beli} onChange={(e) => setWil({ ...wil, beli: e.target.value })}>
                      {me.harga.wilayah.beli.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.nama}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <button
                  className="btn"
                  style={{ marginTop: 10 }}
                  disabled={wil.karat === me.branch.hargaWilayahKarat && wil.beli === me.branch.hargaWilayahBeli}
                  onClick={() => run(() => api('/api/branch/harga-wilayah', { method: 'PUT', body: wil }), 'Wilayah harga disimpan')}
                >
                  Simpan wilayah
                </button>
                <p className="muted" style={{ fontSize: 13 }}>
                  {me.branch.hargaTabel
                    ? `K24* ${rupiah(me.branch.hargaTabel.karat['K24*'])}/g · diperbarui ${new Date(me.branch.hargaTabel.diperbarui).toLocaleString('id-ID')}. `
                    : 'Daftar harga belum tersedia — cek koneksi server ke api-harga. '}
                  {me.harga.error && `Pembaruan terakhir gagal (${me.harga.error}), memakai salinan tersimpan. `}
                  Harga diperbarui otomatis tiap 5 menit dari sheet harga pusat. Setiap transaksi memakai daftar harga saat transaksi dimulai.
                  Kelas karat dari kadar XRF dibulatkan ke bawah (K18 mulai 75,00%); ≥ 99,90% = K24*, 99,50–99,89% = K24 (99,5%).
                </p>
              </div>
            </div>
          ) : (
          <div className="card">
            <header>Harga emas murni (24K) per gram</header>
            <div className="body">
              <div className="row" style={{ alignItems: 'center' }}>
                <input className="in" style={{ maxWidth: 220 }} inputMode="numeric" value={harga} onChange={(e) => setHarga(e.target.value.replace(/\D/g, ''))} />
                <button className="btn" onClick={() => run(() => api('/api/branch/harga', { method: 'PUT', body: { hargaMurni: Number(harga) } }), 'Harga disimpan')}>
                  Simpan
                </button>
              </div>
              <p className="muted" style={{ fontSize: 13 }}>
                Saat ini {rupiah(me.branch.hargaMurni)}/g
                {me.branch.hargaUpdatedAt && ` · diubah ${new Date(me.branch.hargaUpdatedAt).toLocaleString('id-ID')}`}. Transaksi yang sudah berjalan
                tetap memakai harga saat transaksi dibuat.
              </p>
            </div>
          </div>
          )}

          <div className="card">
            <header>Link ulasan Google Maps</header>
            <div className="body">
              <div className="row" style={{ alignItems: 'center' }}>
                <input className="in" placeholder="https://g.page/r/…/review" value={reviewUrl} onChange={(e) => setReviewUrl(e.target.value)} />
                <button
                  className="btn"
                  onClick={() => run(() => api('/api/branch/google-review-url', { method: 'PUT', body: { url: reviewUrl } }), 'Link ulasan disimpan')}
                >
                  Simpan
                </button>
              </div>
              <p className="muted" style={{ fontSize: 13 }}>
                Dari Google Business Profile → <i>Minta ulasan</i>. Ditampilkan sebagai QR di tablet setelah transaksi selesai, dan dikirim lewat tombol
                “Minta ulasan (WA)” di konsol.
              </p>
            </div>
          </div>

          <MeteraiCard toast={showToast} />

          <div className="card">
            <header>Tambah petugas</header>
            <div className="body">
              <div className="form-grid">
                <input className="in" placeholder="Nama" value={st.nama} onChange={(e) => setSt({ ...st, nama: e.target.value })} />
                <input className="in" placeholder="Username" value={st.username} onChange={(e) => setSt({ ...st, username: e.target.value })} />
                <input className="in" placeholder="PIN 6 digit" inputMode="numeric" value={st.pin} onChange={(e) => setSt({ ...st, pin: e.target.value.replace(/\D/g, '').slice(0, 6) })} />
                <select className="in" value={st.role} onChange={(e) => setSt({ ...st, role: e.target.value })}>
                  <option value="cs">Petugas CS</option>
                  <option value="admin">Admin cabang</option>
                  <option value="headstore">Head Store</option>
                  {me.staff.role === 'superadmin' && <option value="checker">Checker emas (keliling, pilih cabang)</option>}
                  {me.staff.role === 'superadmin' && <option value="finance">Finance (pusat atau grup)</option>}
                  {me.staff.role === 'superadmin' && <option value="superadmin">Admin pusat (semua cabang)</option>}
                </select>
              </div>
              {st.role === 'finance' && me.staff.role === 'superadmin' && <FinanceCakupan grup={finCakupan.grup} cabang={finCakupan.cabang} onChange={setFinCakupan} />}
              <button
                className="btn"
                style={{ marginTop: 10 }}
                onClick={() =>
                  run(async () => {
                    if (st.role === 'finance' && finCakupan.grup === 'pilih' && !finCakupan.cabang.length) throw new Error('Pilih minimal satu cabang untuk akun finance ini');
                    const fin =
                      st.role === 'finance'
                        ? finCakupan.grup === 'pilih'
                          ? { financeCabang: finCakupan.cabang }
                          : { financeGrup: finCakupan.grup || null }
                        : {};
                    await api('/api/admin/staff', { body: { ...st, ...fin } });
                    setSt({ nama: '', username: '', pin: '', role: 'cs' });
                    setFinCakupan({ grup: '', cabang: [] });
                    if (st.role === 'finance') setFinVer((v) => v + 1);
                  }, 'Petugas ditambahkan')
                }
              >
                Tambah
              </button>
              {me.staff.role === 'superadmin' && (
                <div style={{ marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--line, #eee)' }}>
                  <b>Akun Head Store semua cabang</b>
                  <p className="muted" style={{ fontSize: 13, margin: '4px 0 8px' }}>
                    Memberi PIN acak ke akun Head Store / Vice Head dari data karyawan REI yang belum punya PIN (username = NIP), dan membuat akun{' '}
                    <code>headstore.&lt;kode cabang&gt;</code> untuk tiap cabang yang belum punya Head Store sama sekali. Daftar username + PIN diunduh
                    sekali sebagai CSV — simpan di tempat aman dan bagikan ke Head Store masing-masing.
                  </p>
                  <button
                    className="btn"
                    onClick={() => {
                      if (!confirm('Buat PIN untuk akun Head Store yang belum punya, dan akun Head Store untuk cabang yang belum punya?')) return;
                      run(async () => {
                        const r = await api<{ dibuat: { kode: string; cabang: string; nama: string; username: string; pin: string }[] }>('/api/admin/headstore-accounts', { body: {} });
                        if (!r.dibuat.length) return alert('Semua akun Head Store sudah punya PIN, dan semua cabang sudah punya Head Store.');
                        const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
                        const csv = ['kode,cabang,nama,username,pin', ...r.dibuat.map((d) => [d.kode, d.cabang, d.nama, d.username, d.pin].map(esc).join(','))].join('\n');
                        const a = document.createElement('a');
                        a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
                        a.download = 'akun-headstore.csv';
                        a.click();
                      }, 'Akun Head Store dibuat — CSV diunduh');
                    }}
                  >
                    Buat akun / PIN Head Store
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="card" style={{ marginTop: 16 }}>
          <header>
            Counter & tablet pelanggan <small>buka link tablet di tablet counter (mode kios)</small>
          </header>
          <table className="items">
            <thead>
              <tr>
                <th>Counter</th>
                <th>Status</th>
                <th>Link tablet pelanggan</th>
                <th>Edge (tablet / laptop)</th>
              </tr>
            </thead>
            <tbody>
              {ov?.counters.map((c) => (
                <tr key={c.id}>
                  <td>
                    <b>{c.nama}</b>
                  </td>
                  <td>
                    <span className={`pill ${c.agentOnline ? 'ok' : 'bad'}`}>Kamera {c.agentOnline ? 'online' : 'offline'}</span>{' '}
                    {c.busy && <span className="pill live">Melayani</span>}
                  </td>
                  <td>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <a className="btn ghost sm" style={{ textDecoration: 'none' }} href={`/tablet/${c.displayToken}`} target="_blank">
                        Buka ↗
                      </a>
                      <button
                        className="btn ghost sm"
                        onClick={() => navigator.clipboard.writeText(`${location.origin}/tablet/${c.displayToken}`).then(() => showToast('Link tablet pelanggan disalin'))}
                      >
                        Salin link
                      </button>
                    </div>
                  </td>
                  <td style={{ fontSize: 13 }}>
                    {showToken === c.id ? (
                      <div>
                        <div style={{ display: 'grid', gap: 4, marginBottom: 8, maxWidth: 260 }}>
                          {EDGE_CAMS.map(({ key, label }) => (
                            <input
                              key={key}
                              className="in"
                              style={{ padding: '6px 8px', fontSize: 12 }}
                              placeholder={`${label}: rtsp://akun:pass@IP:554/stream1, "tablet" (kamera perangkat) atau v4l2:/dev/video0`}
                              value={edgeCams[key]}
                              onChange={(e) => setEdgeCams({ ...edgeCams, [key]: e.target.value })}
                            />
                          ))}
                          <select className="in" style={{ padding: '6px 8px', fontSize: 12 }} value={edgeXrf.startsWith('wifi') ? 'wifi' : edgeXrf} onChange={(e) => setEdgeXrf(e.target.value === 'wifi' ? 'wifi:' : e.target.value)}>
                            <option value="usb">Alat XRF TrueX: kabel USB</option>
                            <option value="wifi">Alat XRF TrueX: Wi-Fi ADB</option>
                            <option value="niton">Alat XRF Niton XL2: kabel USB (edge Linux)</option>
                            <option value="off">Alat XRF: tidak dipakai</option>
                            <option value="">Alat XRF: biarkan pengaturan edge</option>
                          </select>
                          {edgeXrf.startsWith('wifi') && (
                            <input
                              className="in"
                              style={{ padding: '6px 8px', fontSize: 12 }}
                              placeholder="IP alat XRF, mis. 192.168.1.50:5555"
                              value={edgeXrf.slice(5)}
                              onChange={(e) => setEdgeXrf(`wifi:${e.target.value.trim()}`)}
                            />
                          )}
                        </div>
                        <Qr value={edgeSetupLink(edgeServer, c.agentToken, edgeCams, edgeXrf)} size={170} />
                        <div className="muted" style={{ fontSize: 11, maxWidth: 220 }}>
                          Tablet Android: pindai dengan kamera tablet (aplikasi Raja Emas Edge). Token: <code style={{ wordBreak: 'break-all' }}>{c.agentToken}</code>
                        </div>
                        <button
                          className="btn ghost sm"
                          style={{ margin: '6px 0' }}
                          onClick={() =>
                            navigator.clipboard
                              .writeText(`sudo rajaemas-edge setup '${edgeSetupLink(edgeServer, c.agentToken, edgeCams, edgeXrf)}'`)
                              .then(() => showToast('Perintah disalin — tempel di terminal Orange Pi / Linux'))
                          }
                        >
                          Salin perintah Linux / Orange Pi
                        </button>
                        <button className="btn ghost sm" onClick={() => setShowToken(null)}>
                          Sembunyikan
                        </button>
                      </div>
                    ) : (
                      <button className="btn ghost sm" onClick={() => setShowToken(c.id)}>
                        Pasang tablet edge
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="body" style={{ borderTop: '1px solid var(--line)', fontSize: 13 }}>
            <label className="f">Alamat server untuk QR tablet edge (harus bisa diakses dari tablet, bukan localhost)</label>
            <input className="in" style={{ maxWidth: 420 }} value={edgeServer} onChange={(e) => setEdgeServer(e.target.value.trim())} />
          </div>
          <div className="body row" style={{ alignItems: 'center', flexWrap: 'wrap', borderTop: '1px solid var(--line)' }}>
            <select
              className="in"
              style={{ maxWidth: 160 }}
              aria-label="Jumlah counter yang ditambah"
              value={counterJumlah}
              onChange={(e) => setCounterJumlah(Number(e.target.value))}
            >
              {Array.from({ length: 10 }, (_, i) => (
                <option key={i} value={i + 1}>
                  {i + 1} counter
                </option>
              ))}
            </select>
            <button
              className="btn sm"
              disabled={!ov}
              onClick={() =>
                run(async () => {
                  await api('/api/admin/counters', { body: { jumlah: counterJumlah } });
                  setCounterJumlah(1);
                }, `${counterJumlah} counter ditambahkan`)
              }
            >
              + Tambah {counterBaru}
            </button>
            <span className="muted" style={{ fontSize: 13 }}>
              atau beri nama sendiri:
            </span>
            <input className="in" style={{ maxWidth: 240 }} placeholder="Nama lain, mis. Counter VIP" value={counterNama} onChange={(e) => setCounterNama(e.target.value)} />
            <button
              className="btn ghost sm"
              disabled={!counterNama.trim()}
              onClick={() =>
                run(async () => {
                  await api('/api/admin/counters', { body: { nama: counterNama } });
                  setCounterNama('');
                }, 'Counter ditambahkan')
              }
            >
              Tambah nama ini
            </button>
          </div>
        </div>

        {me.staff.role === 'superadmin' && (
          <div className="card" style={{ marginTop: 16 }}>
            <header>
              Integrasi CRM · kunci API <small>untuk tim CRM menarik data pelanggan (read-only)</small>
            </header>
            <div className="body">
              <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
                Alamat API: <code>{location.origin}/api/crm/v1</code> · spesifikasi: <a href="/api/crm/v1/openapi.yaml" target="_blank" rel="noreferrer">openapi.yaml</a>. Kunci memberi akses ke
                NIK, tanggal lahir, dan nomor HP pelanggan — berikan hanya ke sistem CRM resmi, dan cabut bila tidak dipakai.
              </p>
              {newKey && (
                <div className="notice" style={{ background: 'var(--gold-soft, #fff6db)', borderRadius: 12, padding: 12, marginBottom: 12 }}>
                  <b>Salin kunci ini sekarang — tidak akan ditampilkan lagi.</b>
                  <div className="row" style={{ alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}>
                    <code style={{ overflowWrap: 'anywhere', flex: 1 }}>{newKey}</code>
                    <button
                      className="btn"
                      onClick={() => navigator.clipboard.writeText(newKey).then(() => showToast('Kunci disalin'))}
                    >
                      Salin
                    </button>
                    <button className="btn ghost" onClick={() => setNewKey(null)}>
                      Selesai
                    </button>
                  </div>
                </div>
              )}
              <div className="row" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
                <input className="in" style={{ maxWidth: 320 }} placeholder='Nama, mis. "CRM — Tim Marketing"' value={keyName} onChange={(e) => setKeyName(e.target.value)} />
                <label className="muted" style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
                  <input type="checkbox" checked={keyBranchOnly} onChange={(e) => setKeyBranchOnly(e.target.checked)} /> Hanya cabang ini
                </label>
                <button
                  className="btn"
                  onClick={() =>
                    run(async () => {
                      const r = await api<{ key: string }>('/api/admin/api-keys', { body: { name: keyName, branchOnly: keyBranchOnly } });
                      setNewKey(r.key);
                      setKeyName('');
                    }, 'Kunci API dibuat')
                  }
                >
                  Buat kunci
                </button>
              </div>
            </div>
            {keys.length > 0 && (
              <table className="items">
                <tbody>
                  {keys.map((k) => (
                    <tr key={k.id} style={k.revoked_at ? { opacity: 0.55 } : undefined}>
                      <td data-label="Nama">
                        <b>{k.name}</b>
                        <div className="muted" style={{ fontSize: 12 }}>
                          <code>{k.prefix}…</code> · {k.branch_kode ? `cabang ${k.branch_kode}` : 'semua cabang'}
                        </div>
                      </td>
                      <td data-label="Dibuat" className="muted" style={{ fontSize: 13 }}>
                        {new Date(k.created_at).toLocaleDateString('id-ID')} · {k.created_by}
                      </td>
                      <td data-label="Dipakai" className="muted" style={{ fontSize: 13 }}>
                        {k.last_used_at ? `terakhir ${new Date(k.last_used_at).toLocaleString('id-ID')} · ${Number(k.request_count).toLocaleString('id-ID')} permintaan` : 'belum dipakai'}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {k.revoked_at ? (
                          <span className="muted">dicabut</span>
                        ) : (
                          <button
                            className="btn danger sm"
                            onClick={() => {
                              if (confirm(`Cabut kunci "${k.name}"? Sistem yang memakainya langsung berhenti bisa menarik data.`))
                                run(() => api(`/api/admin/api-keys/${k.id}/revoke`, { method: 'POST' }), 'Kunci dicabut');
                            }}
                          >
                            Cabut
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {crm?.enabled && (
          <div className="card" style={{ marginTop: 16 }}>
            <header>
              Cabang & CS dari CRM <small>RajaEmas CRM · sinkron otomatis tiap {crm.everyMinutes} menit</small>
            </header>
            <div className="body">
              <p style={{ marginTop: 0 }}>
                Outlet CRM cabang ini:{' '}
                <b>{crm.outlets.find((o) => o.id === crm.outletId)?.name ?? (crm.outletId != null ? `#${crm.outletId} (tidak ada lagi di CRM)` : 'belum tertaut')}</b>
              </p>
              <div className="row" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
                {me.staff.role === 'superadmin' && (
                  <>
                    <select className="in" style={{ maxWidth: 420 }} value={crmOutlet} onChange={(e) => setCrmOutlet(e.target.value)}>
                      {crm.outletId == null && <option value="">— pilih outlet CRM —</option>}
                      {crm.outlets.map((o) => (
                        <option key={o.id} value={o.id} disabled={!!o.linked_branch && o.id !== crm.outletId}>
                          {o.name}
                          {o.city ? ` · ${o.city}` : ''}
                          {o.linked_branch && o.id !== crm.outletId ? ` (cabang ${o.linked_branch})` : ''}
                        </option>
                      ))}
                    </select>
                    <button
                      className="btn"
                      disabled={!crmOutlet || crmOutlet === String(crm.outletId ?? '')}
                      onClick={() =>
                        run(async () => {
                          const r = await api<{ ok: boolean; error?: string }>('/api/admin/crm-staff/outlet', { method: 'PUT', body: { outletId: crmOutlet } });
                          if (!r.ok) throw new Error(`Tautan disimpan, tetapi sinkron gagal: ${r.error}`);
                        }, 'Outlet ditautkan, data disinkronkan')
                      }
                    >
                      Ganti tautan
                    </button>
                  </>
                )}
                <button
                  className="btn ghost"
                  onClick={() =>
                    run(async () => {
                      const r = await api<{ ok: boolean; error?: string }>('/api/admin/crm-staff/sync', { method: 'POST' });
                      if (!r.ok) throw new Error(`Sinkron gagal: ${r.error}`);
                    }, 'Cabang & CS disinkronkan dari CRM')
                  }
                >
                  Sinkronkan sekarang
                </button>
              </div>
              {crm.lastSync.held && (
                <div className="error" style={{ fontSize: 13, margin: '10px 0' }}>
                  <b>Sinkron ditahan.</b> CRM di {crm.url} akan menonaktifkan {crm.lastSync.held.deactivate} dari {crm.lastSync.held.active} CS aktif sekaligus. Ini
                  biasanya berarti CRM_API_URL / CRM_API_KEY menunjuk ke CRM yang salah (mis. CRM dev). Data petugas tidak diubah dan CS tetap bisa login.
                  {me.staff.role === 'superadmin' && (
                    <>
                      {' '}Bila CRM memang benar dan CS tersebut sudah tidak bekerja, paksa sinkron:{' '}
                      <button
                        className="btn danger"
                        onClick={() => {
                          if (!confirm(`Nonaktifkan ${crm.lastSync.held!.deactivate} CS sesuai data CRM ${crm.url}? Mereka tidak bisa login sampai muncul lagi di CRM.`)) return;
                          run(async () => {
                            const r = await api<{ ok: boolean; error?: string }>('/api/admin/crm-staff/sync', { method: 'POST', body: { force: true } });
                            if (!r.ok) throw new Error(`Sinkron gagal: ${r.error}`);
                          }, 'Sinkron paksa selesai');
                        }}
                      >
                        Paksa sinkron
                      </button>
                    </>
                  )}
                </div>
              )}
              <p className="muted" style={{ fontSize: 13 }}>
                {crm.lastSync.at
                  ? crm.lastSync.ok
                    ? `Sinkron terakhir ${new Date(crm.lastSync.at).toLocaleString('id-ID')}: ${crm.lastSync.outlets} outlet, ${crm.lastSync.cs} CS. `
                    : `Sinkron terakhir gagal (${new Date(crm.lastSync.at).toLocaleString('id-ID')}): ${crm.lastSync.error}. Data tidak diubah. `
                  : 'Belum pernah sinkron sejak server jalan. '}
                Setiap outlet CRM menjadi satu cabang: nama, alamat, telepon, dan kota cabang mengikuti CRM (kode cabang tetap), kecuali cabang yang sudah tertaut ke API-REI. Outlet baru ditautkan
                otomatis ke cabang yang namanya cocok, selain itu dibuat sebagai cabang baru dengan Counter 1. CS outlet menjadi petugas cabangnya — CS
                baru belum punya PIN, atur di daftar petugas di bawah. CS yang dihapus/pindah outlet di CRM dinonaktifkan; riwayat transaksinya tetap. Sinkron yang akan menonaktifkan lebih dari 10% CS sekaligus ditahan.
                {me.staff.role === 'superadmin' && ' Bila tautan otomatis keliru, pilih outlet yang benar lalu “Ganti tautan”.'}
              </p>
              {crm.lastSync.changes &&
                (crm.lastSync.changes.branches.linked.length > 0 || crm.lastSync.changes.branches.created.length > 0) && (
                  <details style={{ fontSize: 13 }}>
                    <summary>
                      Perubahan cabang terakhir: {crm.lastSync.changes.branches.linked.length} ditautkan, {crm.lastSync.changes.branches.created.length} dibuat
                    </summary>
                    <ul className="muted">
                      {crm.lastSync.changes.branches.linked.map((x) => (
                        <li key={'l' + x}>Ditautkan: {x}</li>
                      ))}
                      {crm.lastSync.changes.branches.created.map((x) => (
                        <li key={'c' + x}>Cabang baru: {x}</li>
                      ))}
                    </ul>
                  </details>
                )}
            </div>
          </div>
        )}

        {me.staff.role === 'superadmin' && <FinanceGrupCard key={finVer} toast={showToast} />}
        {me.staff.role === 'superadmin' && <PromoCard toast={showToast} />}
        {me.staff.role === 'superadmin' && <PromoCard toast={showToast} tempat="tunggu" />}
        {me.staff.role === 'superadmin' && <UlasanGoogleCard toast={showToast} />}
        {me.staff.role === 'superadmin' && <ReiCard toast={showToast} />}
        {me.staff.role === 'superadmin' && <KaryawanHeadStoreCard toast={showToast} />}

        <div className="card" style={{ marginTop: 16 }}>
          <header>Petugas cabang</header>
          <table className="items">
            <tbody>
              {ov?.staff.map((s) => (
                <tr key={s.id} style={s.active ? undefined : { opacity: 0.55 }}>
                  <td>
                    <b>{s.nama}</b>
                    <div style={{ marginTop: 2, display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                      {s.crm_cs_id != null && <span className="pill wait">CRM</span>}
                      {!s.active && <span className="pill bad">Nonaktif</span>}
                      {s.active && !s.has_pin && <span className="pill bad">PIN belum diatur</span>}
                    </div>
                  </td>
                  <td className="muted">
                    {s.username}
                    {s.email && <div style={{ fontSize: 12 }}>{s.email}</div>}
                  </td>
                  <td>{ROLE_NAMA[s.role] ?? 'Petugas CS'}</td>
                  <td style={{ color: 'var(--gold)' }}>
                    {s.rating_avg != null ? `★ ${s.rating_avg.toLocaleString('id-ID')}` : <span className="muted">belum ada rating</span>}
                    {s.rating_n > 0 && <span className="muted"> ({s.rating_n})</span>}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    {pinFor?.id === s.id ? (
                      <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                        <input
                          className="in"
                          style={{ maxWidth: 130, padding: '6px 8px' }}
                          placeholder="PIN 6 digit"
                          inputMode="numeric"
                          autoFocus
                          value={pinFor.pin}
                          onChange={(e) => setPinFor({ id: s.id, pin: e.target.value.replace(/\D/g, '').slice(0, 6) })}
                        />
                        <button
                          className="btn sm"
                          disabled={pinFor.pin.length !== 6}
                          onClick={() =>
                            run(async () => {
                              await api(`/api/admin/staff/${s.id}/pin`, { body: { pin: pinFor.pin } });
                              setPinFor(null);
                            }, `PIN ${s.nama} disimpan`)
                          }
                        >
                          Simpan
                        </button>
                        <button className="btn ghost sm" onClick={() => setPinFor(null)}>
                          Batal
                        </button>
                      </div>
                    ) : (
                      s.active && (
                        <button className="btn ghost sm" onClick={() => setPinFor({ id: s.id, pin: '' })}>
                          {s.has_pin ? 'Ganti PIN' : 'Atur PIN'}
                        </button>
                      )
                    )}
                    {me.staff.role === 'superadmin' && s.crm_cs_id == null && s.id !== me.staff.id && pinFor?.id !== s.id && (
                      <button
                        className="btn ghost sm"
                        style={{ marginLeft: 6 }}
                        onClick={() => {
                          if (s.active && !confirm(`Nonaktifkan ${s.nama}? Akun ini tidak bisa login lagi sampai diaktifkan.`)) return;
                          run(() => api(`/api/admin/staff/${s.id}/active`, { body: { active: !s.active } }), s.active ? `${s.nama} dinonaktifkan` : `${s.nama} aktif lagi`);
                        }}
                      >
                        {s.active ? 'Nonaktifkan' : 'Aktifkan'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {toast}
    </>
  );
}
