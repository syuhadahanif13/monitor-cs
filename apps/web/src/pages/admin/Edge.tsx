import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, getToken, useCounterLive } from '../../api';
import BranchSwitch from '../../components/BranchSwitch';
import { LiveImg, Qr, TopBar, useToast } from '../../components/ui';
import AdminLinks from './AdminLinks';
import { pollSaatTerlihat } from '../../poll';

const ROLES = [
  { key: 'baki', label: 'Baki' },
  { key: 'timbangan', label: 'Timbangan' },
  { key: 'xrf', label: 'XRF' },
  { key: 'air', label: 'Timbangan air' },
] as const;
type Role = (typeof ROLES)[number]['key'];

interface EdgeStatus {
  connected: boolean;
  active: boolean;
  testing: boolean;
  testLeftSec: number;
  cameras: { role: Role; status: string; lastSentSecAgo: number | null }[];
  xrf: { mode: string; ok: boolean; state: string; lastReading: number | null; sent?: number; host?: string };
  host: string;
  version: string;
  platform?: string;
  uptimeSec?: number;
  /** Edge Linux ≥ 1.7.8 installed from the .deb: the server can update it. */
  ota?: boolean;
  /** Edge Linux ≥ 1.8: hardware H.264 encoder of the board, or why there is none; the videos it sends now. */
  /** Edge Linux ≥ 1.8: pictures as WebP (alasan: why not); CPU of the board while it encodes. */
  webp?: { alasan: string | null; cpu: number | null; stream: { cam: string; kbps: number; fps: number }[] };
  h264?: { encoder: string | null; alasan: string | null; stream: { cam: string; kbps: number; fps: number }[] };
  h265?: { encoder: string | null; alasan: string | null; stream: { cam: string; kbps: number; fps: number }[] };
  config: { cameras: Record<Role, string>; fps: number; width: number; xrf: { mode: string; host: string }; scale?: ScaleCfg; airScale?: ScaleCfg & { alat?: string } };
  videoDevices: string[];
  /** Edge ≥ 1.5.6: label per webcam path (name · USB port), the path being /dev/v4l/by-path/…-video-index0. */
  videoNames?: Record<string, string>;
  serialPorts?: string[];
  scale?: { mode: string; ok: boolean; state: string; port: string | null; value: number | null; stable: boolean; note: string | null; at: string | null; lines: string[] };
  /** Edge ≥ 1.4: the scale LCD read from the camera on the edge (no AI). */
  lcd?: { roi: boolean; roiSource?: 'console' | 'otomatis' | null; decimals?: number | null; value: number | null; text: string | null; stable: boolean; note: string | null; ms: number | null; secAgo: number | null } | null;
  airScale?: { mode: string; ok: boolean; state: string; port: string | null; value: number | null; at: string | null; lines: string[] };
  /** Tablet edge Android: sumber "tablet" = kamera belakang tablet. */
  tabletCamera?: boolean;
  battery?: { percent: number; charging: boolean };
}
interface ScaleCfg {
  mode: string;
  port: string;
  baud: number;
  parity: string;
  poll: string;
}
const BAUDS = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200];

interface EdgeCounter {
  id: string;
  nama: string;
  /** null for Head Store: no device settings, status only */
  agentToken: string | null;
  melayani: boolean;
  online: boolean;
  browserCams: number;
  edge: EdgeStatus | null;
  edgeAt: string | null;
  /** Last remote update of this counter's edge (command of the server or report of the edge). */
  update?: { dari: string | null; ke: string; status: string; alasan: string | null; at: string } | null;
}

const UPDATE_LABEL: Record<string, string> = {
  dikirim: 'update dikirim',
  ditunda: 'update ditunda',
  ditolak: 'update ditolak',
  mulai: 'sedang update',
  sukses: 'update berhasil',
  gagal: 'update gagal',
  rollback: 'update gagal, kembali ke versi lama',
};
function versiLebihLama(a: string, b: string) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0);
  return false;
}
function UpdateInfo({ c, target }: { c: EdgeCounter; target: string | null }) {
  const u = c.update;
  const v = c.edge?.version;
  const lama = !!(target && v && versiLebihLama(v, target));
  if (!u && !lama) return null;
  const buruk = u && ['gagal', 'rollback', 'ditolak'].includes(u.status);
  return (
    <small className="muted" style={{ display: 'block', padding: '0 14px', color: buruk ? 'var(--bad, #c0392b)' : undefined }} title={u?.alasan ?? undefined}>
      {lama && `Versi target ${target}${c.edge?.ota === false ? ' — pasang 1.7.8 manual sekali agar bisa update otomatis' : ''}. `}
      {u && `${UPDATE_LABEL[u.status] ?? u.status} ${u.dari ?? '?'} → ${u.ke} · ${new Date(u.at).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}${u.alasan ? ` · ${u.alasan}` : ''}`}
    </small>
  );
}
interface EdgeList {
  branch: { id: string; kode: string; nama: string };
  role: string;
  counters: EdgeCounter[];
  /** Edge Linux version the server updates to (null = none found). */
  target?: string | null;
  otaMode?: 'off' | 'pilot' | 'on';
  /** Edges signed in with a Head Store account: each stays at the counter chosen here, for every CS there. */
  edgeHeadStore?: { id: string; akun: string; host: string | null; counterId: string | null; masuk: string; terakhir: string | null }[];
}
interface Me {
  staff: { nama: string; role: string };
  branch: { nama: string };
}

const INSTALL = 'wget -O rajaemas-edge_arm64.deb https://github.com/syuhadahanif13/monitor-cs/releases/latest/download/rajaemas-edge_arm64.deb && sudo apt install -y ./rajaemas-edge_arm64.deb';
const setupLink = (token: string) => `rajaemas-edge://setup?${new URLSearchParams({ server: location.origin, token }).toString()}`;
/** rtsp://akun:sandi@host/… → rtsp://akun:•••@host/… (tampilan saja) */
const maskUrl = (u: string) => u.replace(/(rtsp:\/\/[^:/@\s]+):[^@\s]*@/gi, '$1:•••@');
const dur = (s?: number) => (s == null ? '' : s < 3600 ? `${Math.floor(s / 60)} mnt` : s < 86400 ? `${Math.floor(s / 3600)} jam` : `${Math.floor(s / 86400)} hari`);

/**
 * Panel edge (domain/edge): status semua edge Orange Pi di cabang, pratinjau kamera, Uji kamera,
 * pengaturan kamera & alat XRF, jalankan ulang, dan cara memasang edge baru — semua dari website.
 * Admin cabang: cabangnya sendiri. Admin pusat: pilih cabang di app bar.
 */
export default function Edge() {
  const nav = useNavigate();
  const [me, setMe] = useState<Me | null>(null);
  const [data, setData] = useState<EdgeList | null>(null);
  const [err, setErr] = useState('');
  const [toast, showToast] = useToast();

  const load = () =>
    api<EdgeList>('/api/edge')
      .then((d) => {
        setData(d);
        setErr('');
      })
      .catch((e) => setErr(e.message));

  useEffect(() => {
    if (!getToken()) {
      nav('/admin/login?next=/edge');
      return;
    }
    api<Me>('/api/me').then(setMe).catch(() => {});
    load();
    return pollSaatTerlihat(load, 5000);
  }, []);

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      if (ok) showToast(ok);
      setTimeout(load, 800);
    } catch (e: any) {
      showToast(e.message);
    }
  };

  const online = data?.counters.filter((c) => c.online).length ?? 0;

  return (
    <>
      <TopBar where={me ? <BranchSwitch role={me.staff.role} nama={me.branch.nama} /> : undefined} right={<AdminLinks role={me?.staff.role} nama={me?.staff.nama} />} />
      <div className="page edge-page">
        <div className="row" style={{ alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
          <h2 style={{ margin: 0 }}>Edge counter</h2>
          {data && (
            <span className="muted">
              {online} dari {data.counters.length} counter online
            </span>
          )}
        </div>
        {err && <div className="error">{err === 'Khusus admin' ? 'Halaman ini khusus Head Store, admin cabang, dan admin pusat.' : err}</div>}

        {data && <EdgeHeadStore data={data} run={run} />}

        <div className="edge-grid">
          {data?.counters.map((c) => <EdgeCard key={c.id} c={c} run={run} target={data?.target ?? null} />)}
        </div>

        <details className="card edge-help">
          <summary>
            <b>Memasang edge baru (Orange Pi / mini PC Linux)</b>
          </summary>
          <div className="body">
            <ol>
              <li>
                Di Orange Pi (Armbian/Ubuntu/Debian, arm64), pasang paket aplikasi Raja Emas Edge sekali (mini PC x86-64: ganti <code>arm64</code> dengan{' '}
                <code>amd64</code>):
                <CopyBox text={INSTALL} onCopy={() => showToast('Perintah install disalin')} />
              </li>
              <li>
                Pasangkan ke counter: di kartu counter di atas tekan <b>Pasang edge</b>, lalu tempel linknya di aplikasi <b>Raja Emas Edge</b> (⚙
                Pengaturan → Pasang dari link) atau jalankan perintah Linux yang ditampilkan.
              </li>
              <li>Setelah online, kamera dan alat XRF diatur dari halaman ini (tombol Atur).</li>
            </ol>
            <div className="muted">
              Unduhan: <a href="https://github.com/syuhadahanif13/monitor-cs/releases/latest">rilis terbaru di GitHub</a> · tablet edge Android memakai link
              yang sama (pindai QR).
            </div>
          </div>
        </details>
      </div>
      {toast}
    </>
  );
}

function CopyBox({ text, onCopy }: { text: string; onCopy: () => void }) {
  return (
    <div className="copybox">
      <code>{text}</code>
      <button className="btn ghost sm" type="button" onClick={() => navigator.clipboard.writeText(text).then(onCopy)}>
        Salin
      </button>
    </div>
  );
}

function EdgeCard({ c, run, target }: { c: EdgeCounter; run: (fn: () => Promise<unknown>, ok?: string) => void; target: string | null }) {
  const [panel, setPanel] = useState<'' | 'preview' | 'config' | 'pair'>('');
  const e = c.edge;
  const toggle = (p: typeof panel) => setPanel(panel === p ? '' : p);
  const [copied, setCopied] = useState('');

  return (
    <div className="card edge-card">
      <header>
        <span>
          {c.nama}{' '}
          <span className={`pill ${c.online ? 'ok' : 'bad'}`}>{c.online ? 'Edge online' : 'Edge offline'}</span>{' '}
          {c.melayani && <span className="pill live">Melayani</span>}{' '}
          {e?.testing && <span className="pill live">Uji kamera</span>}
        </span>
        <small>{e ? `${e.host} · v${e.version}` : c.online ? 'Edge Android / versi lama' : ''}</small>
      </header>
      <UpdateInfo c={c} target={target} />
      <div className="body">
        {e ? (
          <>
            <div className="edge-cams">
              {e.cameras.length ? (
                e.cameras.map((cam) => (
                  <div key={cam.role} className="edge-cam">
                    <b>{ROLES.find((r) => r.key === cam.role)?.label ?? cam.role}</b>
                    <span className={cam.status === 'Live' ? 'ok' : cam.status.startsWith('Putus') ? 'bad' : 'muted'}>{maskUrl(cam.status)}</span>
                    <small className="muted">{maskUrl(e.config.cameras[cam.role] ?? '')}</small>
                  </div>
                ))
              ) : (
                <div className="muted">Belum ada kamera diatur.</div>
              )}
            </div>
            {e.h265 && (
              <div className="edge-xrf">
                <b>Video H.265</b>{' '}
                {!e.h265.encoder ? (
                  <span className="muted">tidak tersedia ({e.h265.alasan ?? 'encoder tidak ada'}), dipakai H.264/JPEG</span>
                ) : e.h265.stream.length ? (
                  <span className="ok">
                    {e.h265.encoder} · {e.h265.stream.map((v) => `${v.cam} ${v.kbps} kbps ${v.fps} gbr/dtk`).join(' · ')}
                  </span>
                ) : (
                  <span className="ok">{e.h265.encoder} · tidak ada yang menonton, encoder berhenti</span>
                )}
              </div>
            )}
            {e.h264 && (
              <div className="edge-xrf">
                <b>Video H.264</b>{' '}
                {!e.h264.encoder ? (
                  <span className="muted">tidak tersedia, kamera dikirim sebagai JPEG ({e.h264.alasan ?? 'encoder tidak ada'})</span>
                ) : e.h264.stream.length ? (
                  <span className="ok">
                    {e.h264.encoder} · {e.h264.stream.map((v) => `${v.cam} ${v.kbps} kbps ${v.fps} gbr/dtk`).join(' · ')}
                  </span>
                ) : (
                  <span className="ok">{e.h264.encoder} · tidak ada yang menonton, encoder berhenti</span>
                )}
              </div>
            )}
            {e.webp && (e.webp.alasan || e.webp.stream.length > 0) && (
              <div className="edge-xrf">
                <b>Gambar WebP</b>{' '}
                {e.webp.alasan ? (
                  <span className="muted">tidak dipakai ({e.webp.alasan})</span>
                ) : (
                  <span className="ok">
                    {e.webp.stream.map((v) => `${v.cam} ${v.kbps} kbps ${v.fps} gbr/dtk`).join(' · ')}
                    {e.webp.cpu != null && ` · CPU ${e.webp.cpu}%`}
                  </span>
                )}
              </div>
            )}
            <div className="edge-xrf">
              <b>Alat XRF</b>{' '}
              {e.xrf.mode === 'off' ? (
                <span className="muted">tidak dipakai</span>
              ) : (
                <span className={e.xrf.ok ? 'ok' : 'bad'}>
                  {e.xrf.ok ? 'terhubung' : e.xrf.state}
                  {e.xrf.lastReading != null ? ` · pembacaan terakhir #${e.xrf.lastReading}` : ''} ({e.xrf.mode === 'niton' ? 'Niton, kabel USB' : e.xrf.mode === 'usb' ? 'kabel USB' : `Wi-Fi ${e.config.xrf.host}`})
                </span>
              )}
            </div>
            {e.lcd && (
              <div className="edge-xrf">
                <b>Layar timbangan (dibaca di edge)</b>{' '}
                {!e.lcd.roi ? (
                  <span className="muted">mencari angka di gambar kamera (otomatis)…</span>
                ) : (
                  <span className={e.lcd.value != null ? 'ok' : 'muted'}>
                    {e.lcd.secAgo == null || e.lcd.secAgo > 5
                      ? 'menunggu kamera timbangan (menyala saat transaksi / uji kamera)'
                      : e.lcd.value != null
                        ? `${e.lcd.text ?? e.lcd.value} g${e.lcd.stable ? ' (stabil)' : ''}`
                        : (e.lcd.note ?? 'tidak terbaca')}
                    {e.lcd.ms ? ` · ${e.lcd.ms} ms/gambar` : ''}
                    {e.lcd.roiSource ? ` · area ${e.lcd.roiSource === 'console' ? 'dari Console' : 'otomatis'}` : ''}
                  </span>
                )}
              </div>
            )}
            {e.scale && e.scale.mode === 'rs232' && (
              <div className="edge-xrf">
                <b>Timbangan RS232</b>{' '}
                <span className={e.scale.ok ? 'ok' : 'bad'}>
                  {e.scale.ok ? 'terhubung' : e.scale.state}
                  {e.scale.port ? ` · ${e.scale.port}` : ''}
                  {e.scale.ok && e.scale.value != null ? ` · ${e.scale.value} g${e.scale.stable ? ' (stabil)' : ''}` : ''}
                </span>
                {e.scale.lines?.length > 0 && (
                  <details>
                    <summary className="muted" style={{ fontSize: 12, cursor: 'pointer' }}>
                      Data mentah dari timbangan
                    </summary>
                    <pre className="edge-raw">{e.scale.lines.join('\n')}</pre>
                  </details>
                )}
              </div>
            )}
            {e.airScale && e.airScale.mode === 'rs232' && (
              <div className="edge-xrf">
                <b>Timbangan air RS232</b>{' '}
                <span className={e.airScale.ok ? 'ok' : 'bad'}>
                  {e.airScale.ok ? 'terhubung' : e.airScale.state}
                  {e.airScale.port ? ` · ${e.airScale.port}` : ''}
                  {e.airScale.ok && e.airScale.value != null ? ` · hasil terakhir ${e.airScale.value}` : ''}
                </span>
                {e.airScale.lines?.length > 0 && (
                  <details>
                    <summary className="muted" style={{ fontSize: 12, cursor: 'pointer' }}>
                      Data mentah dari timbangan air
                    </summary>
                    <pre className="edge-raw">{e.airScale.lines.join('\n')}</pre>
                  </details>
                )}
              </div>
            )}
            <div className="muted" style={{ fontSize: 12 }}>
              {e.platform} · menyala {dur(e.uptimeSec)} · {e.config.fps} gbr/dtk · lebar {e.config.width}px
              {e.battery && e.battery.percent >= 0 ? ` · baterai ${e.battery.percent}%${e.battery.charging ? ' (dicas)' : ''}` : ''}
            </div>
          </>
        ) : c.online ? (
          <div className="muted">Edge tersambung. Status rinci dan pengaturan dari website hanya untuk aplikasi edge Linux versi 1.1 ke atas.</div>
        ) : (
          <div className="muted">
            Belum ada edge yang tersambung untuk counter ini{c.edgeAt ? ` (terakhir ${new Date(c.edgeAt).toLocaleString('id-ID')})` : ''}.
            {c.browserCams > 0 && ` ${c.browserCams} kamera browser aktif.`}
          </div>
        )}

        {c.agentToken && (
        <div className="row edge-actions">
          <button className="btn ghost sm" disabled={!c.online} onClick={() => toggle('preview')}>
            {panel === 'preview' ? 'Tutup pratinjau' : 'Pratinjau'}
          </button>
          {e && (
            <button
              className="btn ghost sm"
              disabled={c.melayani}
              onClick={() => run(() => api(`/api/edge/${c.id}/test`, { body: { on: !e.testing } }), e.testing ? 'Uji kamera dihentikan' : 'Uji kamera 5 menit dimulai')}
            >
              {e.testing ? '■ Hentikan uji' : '▶ Uji kamera'}
            </button>
          )}
          {e && (
            <button className="btn ghost sm" onClick={() => toggle('config')}>
              Atur
            </button>
          )}
          {e && (
            <button
              className="btn ghost sm"
              onClick={() => window.confirm(`Jalankan ulang edge ${c.nama}?`) && run(() => api(`/api/edge/${c.id}/restart`, { body: {} }), 'Edge dijalankan ulang')}
            >
              Jalankan ulang
            </button>
          )}
          <button className="btn ghost sm" onClick={() => toggle('pair')}>
            Pasang edge
          </button>
        </div>
        )}

        {panel === 'preview' && <EdgePreview cid={c.id} />}
        {panel === 'config' && e && <EdgeConfig c={c} e={e} run={run} done={() => setPanel('')} />}
        {panel === 'pair' && c.agentToken && (
          <div className="edge-pair">
            <Qr value={setupLink(c.agentToken!)} size={150} />
            <div className="grow" style={{ minWidth: 240 }}>
              <div className="muted" style={{ fontSize: 13 }}>
                Aplikasi Raja Emas Edge (Linux): ⚙ Pengaturan → tempel link ini → <b>Pasang dari link</b>. Tablet edge Android: pindai QR.
              </div>
              <div className="copybox">
                <code>{setupLink(c.agentToken!)}</code>
                <button className="btn ghost sm" onClick={() => navigator.clipboard.writeText(setupLink(c.agentToken!)).then(() => setCopied('link'))}>
                  {copied === 'link' ? 'Tersalin' : 'Salin link'}
                </button>
              </div>
              <div className="muted" style={{ fontSize: 13, marginTop: 8 }}>
                Atau di terminal Orange Pi:
              </div>
              <div className="copybox">
                <code>sudo rajaemas-edge setup '{setupLink(c.agentToken!)}'</code>
                <button className="btn ghost sm" onClick={() => navigator.clipboard.writeText(`sudo rajaemas-edge setup '${setupLink(c.agentToken!)}'`).then(() => setCopied('cmd'))}>
                  {copied === 'cmd' ? 'Tersalin' : 'Salin perintah'}
                </button>
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                Link ini berisi token counter: bagikan hanya ke petugas yang memasang.
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Gambar kamera edge lewat /ws/staff; kamera dinyalakan ±90 dtk dan diperpanjang selama pratinjau terbuka. */
function EdgePreview({ cid }: { cid: string }) {
  const live = useCounterLive(`/ws/staff?token=${encodeURIComponent(getToken() ?? '')}&counter=${cid}`);
  useEffect(() => {
    const on = () => api(`/api/edge/${cid}/preview`, { body: { on: true } }).catch(() => {});
    on();
    const t = window.setInterval(on, 60_000);
    return () => {
      clearInterval(t);
      api(`/api/edge/${cid}/preview`, { body: { on: false } }).catch(() => {});
    };
  }, [cid]);
  return (
    <div className="edge-preview">
      {ROLES.map((r) => (
        <figure key={r.key}>
          {live.frames[r.key] ? <LiveImg feed={live.feed} cam={r.key} alt={r.label} /> : <div className="empty">Menunggu gambar…</div>}
          <figcaption>{r.label}</figcaption>
        </figure>
      ))}
    </div>
  );
}

function EdgeConfig({ c, e, run, done }: { c: EdgeCounter; e: EdgeStatus; run: (fn: () => Promise<unknown>, ok?: string) => void; done: () => void }) {
  const kind = (v: string) => (!v ? '' : /^rtsp:/i.test(v) ? 'rtsp' : v);
  const [sel, setSel] = useState<Record<Role, string>>({
    baki: kind(e.config.cameras.baki ?? ''),
    timbangan: kind(e.config.cameras.timbangan ?? ''),
    xrf: kind(e.config.cameras.xrf ?? ''),
    air: kind(e.config.cameras.air ?? ''),
  });
  const [rtsp, setRtsp] = useState<Record<Role, string>>({
    baki: /^rtsp:/i.test(e.config.cameras.baki ?? '') ? e.config.cameras.baki : '',
    timbangan: /^rtsp:/i.test(e.config.cameras.timbangan ?? '') ? e.config.cameras.timbangan : '',
    xrf: /^rtsp:/i.test(e.config.cameras.xrf ?? '') ? e.config.cameras.xrf : '',
    air: /^rtsp:/i.test(e.config.cameras.air ?? '') ? e.config.cameras.air : '',
  });
  // preview: at most 5 pictures a second and 1280 px (the server takes no more)
  const [fps, setFps] = useState(Math.min(5, e.config.fps));
  const [width, setWidth] = useState(Math.min(1280, e.config.width));
  const [xrfMode, setXrfMode] = useState(e.config.xrf.mode);
  const [xrfHost, setXrfHost] = useState(e.config.xrf.host ?? '');
  const [scale, setScale] = useState<ScaleCfg>({ mode: 'off', port: 'auto', baud: 9600, parity: 'none', poll: '', ...(e.config.scale ?? {}) });
  const [airScale, setAirScale] = useState<ScaleCfg & { alat: string }>({ mode: 'off', port: 'auto', baud: 9600, parity: 'none', poll: '', alat: 'auto', ...(e.config.airScale ?? {}) } as ScaleCfg & { alat: string });
  const canScale = !e.tabletCamera; // RS232 only on the Linux edge
  const [major = 0, minor = 0] = e.version.split('.').map(Number);
  const fast = !e.tabletCamera && (major > 1 || (major === 1 && minor >= 6)); // edge Linux ≥ 1.6: 3 too
  const [, , patch = 0] = e.version.split('.').map(Number);
  // edge Linux ≥ 1.7.9 can show the TrueX analyzer's own screen (over ADB) as the XRF camera
  const layarXrf = !e.tabletCamera && (major > 1 || (major === 1 && (minor > 7 || (minor === 7 && patch >= 9))));
  // edge Linux ≥ 1.8.4 reads the Niton XL2 over its USB cable
  const niton = !e.tabletCamera && (major > 1 || (major === 1 && (minor > 8 || (minor === 8 && patch >= 4))));
  // Edge Linux: webcam USB yang terdeteksi; tablet edge Android: kamera belakang tablet.
  const devices = e.tabletCamera ? [] : e.videoDevices.length ? e.videoDevices : ['/dev/video0'];

  const save = () => {
    const cameras = Object.fromEntries(ROLES.map((r) => [r.key, sel[r.key] === 'rtsp' ? rtsp[r.key].trim() : sel[r.key]]));
    run(
      () => api(`/api/edge/${c.id}/config`, { body: { cameras, fps, width, xrf: { mode: xrfMode, host: xrfHost }, scale: canScale ? scale : undefined, airScale: canScale ? airScale : undefined } }).then(done),
      'Pengaturan dikirim — edge menjalankan ulang (±5 detik)',
    );
  };

  return (
    <div className="edge-config">
      {ROLES.map((r) => (
        <div key={r.key} className="edge-config-row">
          <b>{r.label}</b>
          <select className="in" value={sel[r.key]} onChange={(ev) => setSel({ ...sel, [r.key]: ev.target.value })}>
            <option value="">Mati</option>
            <option value="rtsp">Kamera Tapo (RTSP)</option>
            {e.tabletCamera && <option value="tablet">Kamera tablet ini</option>}
            {r.key === 'xrf' && (layarXrf || sel[r.key] === 'adb:layar') && <option value="adb:layar">Layar alat XRF (lewat ADB)</option>}
            {/* the node set now, even if it is not offered any more (e.g. a webcam's metadata node) */}
            {sel[r.key].startsWith('v4l2:') && !devices.includes(sel[r.key].slice(5)) && <option value={sel[r.key]}>{sel[r.key].slice(5)} (tidak terdeteksi sekarang)</option>}
            {devices.map((d) => (
              <option key={d} value={`v4l2:${d}`}>
                {e.videoNames?.[d] ? `Webcam ${e.videoNames[d]}` : `Webcam USB ${d}`}
              </option>
            ))}
            {sel[r.key] && sel[r.key] !== 'rtsp' && sel[r.key] !== 'tablet' && sel[r.key] !== 'adb:layar' && !devices.some((d) => `v4l2:${d}` === sel[r.key]) && <option value={sel[r.key]}>{sel[r.key]}</option>}
          </select>
          {sel[r.key] === 'rtsp' && (
            <input
              className="in"
              placeholder="rtsp://akun:sandi@192.168.1.21:554/stream1"
              value={rtsp[r.key]}
              onChange={(ev) => setRtsp({ ...rtsp, [r.key]: ev.target.value })}
            />
          )}
        </div>
      ))}
      <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
        <label className="grow">
          <span className="f">Gambar per detik</span>
          <select className="in" value={fps} onChange={(ev) => setFps(Number(ev.target.value))}>
            {[...new Set([...(e.tabletCamera ? [1, 2, 3, 4, 5] : fast ? [0.5, 1, 2, 3, 5] : [0.5, 1, 2, 5]), fps])]
              .sort((a, b) => a - b)
              .map((n) => (
                <option key={n} value={n}>
                  {n.toLocaleString('id-ID')}
                </option>
              ))}
          </select>
        </label>
        <label className="grow">
          <span className="f">Lebar gambar (px)</span>
          <input className="in" type="number" min={320} max={1280} step={10} value={width} onChange={(ev) => setWidth(Number(ev.target.value))} />
        </label>
        <label className="grow">
          <span className="f">Alat XRF</span>
          <select className="in" value={xrfMode} onChange={(ev) => setXrfMode(ev.target.value)}>
            <option value="usb">TrueX · kabel USB</option>
            <option value="wifi">TrueX · Wi-Fi ADB</option>
            {(niton || xrfMode === 'niton') && <option value="niton">Niton XL2 · kabel USB</option>}
            <option value="off">Tidak dipakai</option>
          </select>
        </label>
        {xrfMode === 'wifi' && (
          <label className="grow">
            <span className="f">IP alat XRF</span>
            <input className="in" placeholder="192.168.1.50:5555" value={xrfHost} onChange={(ev) => setXrfHost(ev.target.value)} />
          </label>
        )}
      </div>
      {canScale && (
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <label className="grow">
            <span className="f">Timbangan</span>
            <select className="in" value={scale.mode} onChange={(ev) => setScale({ ...scale, mode: ev.target.value })}>
              <option value="off">Layar dibaca kamera (di edge)</option>
              <option value="rs232">Kabel data RS232</option>
            </select>
          </label>
          {scale.mode === 'rs232' && (
            <>
              <label className="grow">
                <span className="f">Port</span>
                <select className="in" value={scale.port} onChange={(ev) => setScale({ ...scale, port: ev.target.value })}>
                  <option value="auto">Otomatis{e.serialPorts?.[0] ? ` (${e.serialPorts[0]})` : ''}</option>
                  {(e.serialPorts ?? []).map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span className="f">Baud</span>
                <select className="in" value={scale.baud} onChange={(ev) => setScale({ ...scale, baud: Number(ev.target.value) })}>
                  {BAUDS.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span className="f">Paritas</span>
                <select className="in" value={scale.parity} onChange={(ev) => setScale({ ...scale, parity: ev.target.value })}>
                  <option value="none">8N1</option>
                  <option value="even">Genap</option>
                  <option value="odd">Ganjil</option>
                </select>
              </label>
              <label className="grow">
                <span className="f">Perintah minta berat</span>
                <input className="in" placeholder="kosong = otomatis" value={scale.poll} onChange={(ev) => setScale({ ...scale, poll: ev.target.value })} />
              </label>
            </>
          )}
        </div>
      )}
      {canScale && (
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <label className="grow">
            <span className="f">Timbangan air</span>
            <select className="in" value={airScale.mode} onChange={(ev) => setAirScale({ ...airScale, mode: ev.target.value })}>
              <option value="off">Tidak dipakai / input manual</option>
              <option value="rs232">Kabel data RS232</option>
            </select>
          </label>
          {airScale.mode === 'rs232' && (
            <>
              <label className="grow">
                <span className="f">Alat</span>
                <select className="in" value={airScale.alat} onChange={(ev) => setAirScale({ ...airScale, alat: ev.target.value })}>
                  <option value="auto">Deteksi otomatis</option>
                  <option value="alfa-mirage">Alfa Mirage</option>
                  <option value="tws-153">Matsuhaku TWS-153</option>
                </select>
              </label>
              <label className="grow">
                <span className="f">Port</span>
                <select className="in" value={airScale.port} onChange={(ev) => setAirScale({ ...airScale, port: ev.target.value })}>
                  <option value="auto">Otomatis{e.serialPorts?.[1] ? ` (${e.serialPorts[1]})` : ' (adaptor kedua)'}</option>
                  {(e.serialPorts ?? []).map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span className="f">Baud</span>
                <select className="in" value={airScale.baud} onChange={(ev) => setAirScale({ ...airScale, baud: Number(ev.target.value) })}>
                  {BAUDS.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span className="f">Paritas</span>
                <select className="in" value={airScale.parity} onChange={(ev) => setAirScale({ ...airScale, parity: ev.target.value })}>
                  <option value="none">8N1</option>
                  <option value="even">Genap</option>
                  <option value="odd">Ganjil</option>
                </select>
              </label>
            </>
          )}
        </div>
      )}
      <div className="row" style={{ gap: 8 }}>
        <button className="btn sm" onClick={save}>
          Simpan ke edge
        </button>
        <button className="btn ghost sm" onClick={done}>
          Batal
        </button>
      </div>
      <div className="muted" style={{ fontSize: 12 }}>
        Alamat server dan token counter tidak bisa diubah dari sini (agar edge tidak terputus); ubah lewat aplikasi di Orange Pi atau Pasang edge.
      </div>
    </div>
  );
}

/**
 * Edges signed in with a Head Store account: they serve every counter of the branch, so every CS uses them without
 * signing in on the edge. Head Store (or admin) may pick the counter each one sits at: that counter is always its own,
 * the others are shared unless they have an edge of their own.
 */
function EdgeHeadStore({ data, run }: { data: EdgeList; run: (fn: () => Promise<unknown>, ok?: string) => void }) {
  const list = data.edgeHeadStore ?? [];
  if (!list.length)
    return data.role === 'headstore' ? (
      <div className="card edge-hs">
        <div className="body muted">
          Belum ada edge yang login dengan akun Head Store di cabang ini. Login di aplikasi edge dengan akun Head Store Anda: semua CS di
          cabang ini, di counter mana pun, langsung memakai edge tersebut.
        </div>
      </div>
    ) : null;
  const dipakai = new Map(list.filter((e) => e.counterId).map((e) => [e.counterId!, e.id]));
  return (
    <div className="card edge-hs">
      <header>Edge akun Head Store</header>
      <div className="body">
        <p className="muted" style={{ marginTop: 0 }}>
          Edge akun Head Store dipakai semua CS di cabang ini, di counter mana pun, tanpa login sendiri di edge. Counter utama (boleh
          dikosongkan) selalu memakai edge ini; counter lain memakainya bila tidak punya edge sendiri.
        </p>
        <table className="edge-hs-tabel">
          <tbody>
            {list.map((e) => {
              const online = !!e.terakhir && !!e.counterId && !!data.counters.find((c) => c.id === e.counterId)?.online;
              return (
                <tr key={e.id}>
                  <td>
                    <b>{e.host || 'Edge'}</b>
                    <div className="muted" style={{ fontSize: 12 }}>
                      akun {e.akun} · login {new Date(e.masuk).toLocaleDateString('id-ID')}
                    </div>
                  </td>
                  <td>
                    <select
                      className="in"
                      value={e.counterId ?? ''}
                      onChange={(ev) =>
                        run(() => api(`/api/edge/headstore/${e.id}/counter`, { body: { counterId: ev.target.value || null } }), ev.target.value ? 'Counter edge disimpan' : 'Edge dilepas dari counter')
                      }
                    >
                      <option value="">— Tanpa counter utama —</option>
                      {data.counters.map((c) => (
                        <option key={c.id} value={c.id} disabled={dipakai.has(c.id) && dipakai.get(c.id) !== e.id}>
                          {c.nama}
                          {dipakai.has(c.id) && dipakai.get(c.id) !== e.id ? ' (dipakai edge lain)' : ''}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>{e.counterId ? <span className={`pill ${online ? 'ok' : 'bad'}`}>{online ? 'Online' : 'Offline'}</span> : <span className="pill ok">Semua counter</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
