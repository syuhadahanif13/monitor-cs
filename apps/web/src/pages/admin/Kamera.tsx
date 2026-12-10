import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, getToken } from '../../api';
import BranchSwitch from '../../components/BranchSwitch';
import { TopBar } from '../../components/ui';
import { DeviceVideo, captureJpeg, useVideoDevices } from '../../components/deviceCam';
import AdminLinks from './AdminLinks';

const ROLES = [
  { key: 'baki', label: 'Baki (foto emas)' },
  { key: 'timbangan', label: 'Timbangan' },
  { key: 'xrf', label: 'Mesin XRF' },
  { key: 'air', label: 'Timbangan air' },
] as const;
type Role = (typeof ROLES)[number]['key'];
type Mapping = Record<Role, string>; // deviceId or ''

interface Me {
  staff: { role: string; nama?: string };
  branch: { nama: string };
  counters: { id: string; nama: string }[];
}

/**
 * Turns this browser's cameras (laptop webcam, tablet camera, USB camera) into camera
 * sources for a counter — same as an edge device, no extra hardware or install needed.
 * Frames are only sent while the counter serves a customer (or CS asks for a preview).
 */
export default function Kamera() {
  const nav = useNavigate();
  const [me, setMe] = useState<Me | null>(null);
  const [counterId, setCounterId] = useState(localStorage.getItem('re_counter') ?? '');
  const { devices, error } = useVideoDevices(true);
  const [map, setMap] = useState<Mapping>({ baki: '', timbangan: '', xrf: '', air: '' });
  const [connected, setConnected] = useState(false);
  const [active, setActive] = useState(false);
  const [sent, setSent] = useState<Record<string, number>>({});
  const videos = useRef<Record<Role, HTMLVideoElement | null>>({ baki: null, timbangan: null, xrf: null, air: null });
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    if (!getToken()) {
      nav('/admin/login');
      return;
    }
    api<Me>('/api/me').then((m) => {
      setMe(m);
      if (!m.counters.some((c) => c.id === counterId)) setCounterId(m.counters[0]?.id ?? '');
    });
  }, []);

  // Remember the camera mapping per counter on this device.
  useEffect(() => {
    if (!counterId) return;
    const saved = localStorage.getItem(`re_devcam_${counterId}`);
    setMap({ baki: '', timbangan: '', xrf: '', air: '', ...(saved ? JSON.parse(saved) : {}) });
  }, [counterId]);
  const updateMap = (role: Role, deviceId: string) => {
    const next = { ...map, [role]: deviceId };
    setMap(next);
    localStorage.setItem(`re_devcam_${counterId}`, JSON.stringify(next));
  };

  // Connection to the server as an extra camera source — only once a camera is mapped,
  // so the console does not show "camera online" for a page without cameras.
  const anyMapped = Object.values(map).some(Boolean);
  useEffect(() => {
    if (!counterId || !getToken() || !anyMapped) return;
    let stop = false;
    let timer: number | undefined;
    const open = () => {
      const ws = new WebSocket(
        `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/devicecam?token=${encodeURIComponent(getToken()!)}&counter=${counterId}`,
      );
      wsRef.current = ws;
      ws.onopen = () => setConnected(true);
      ws.onclose = () => {
        setConnected(false);
        setActive(false);
        if (!stop) timer = window.setTimeout(open, 3000);
      };
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.type === 'active') setActive(!!m.on);
      };
    };
    open();
    return () => {
      stop = true;
      clearTimeout(timer);
      wsRef.current?.close();
    };
  }, [counterId, anyMapped]);

  // ±1 frame per second per mapped camera, only while active.
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 2_000_000) return;
      for (const { key } of ROLES) {
        if (!map[key]) continue;
        const img = captureJpeg(videos.current[key], 960, 0.7);
        if (!img) continue;
        ws.send(JSON.stringify({ type: 'frame', cam: key, data: img.split(',')[1] }));
        setSent((s) => ({ ...s, [key]: Date.now() }));
      }
    }, 1000);
    return () => clearInterval(t);
  }, [active, map]);

  return (
    <>
      <TopBar where={me ? <BranchSwitch role={me.staff.role} nama={me.branch.nama} /> : undefined} right={<AdminLinks role={me?.staff.role}  nama={me?.staff.nama} />} />
      <div className="page">
        <div className="page-head">
        <h1>Kamera perangkat</h1>
        <p className="muted">
          Pakai kamera laptop, tablet, atau kamera USB di perangkat ini sebagai kamera counter — tanpa perangkat edge tambahan. Biarkan halaman ini
          terbuka. Gambar hanya dikirim saat counter sedang melayani pelanggan. Bisa dipakai bersama edge (mis. Tapo untuk baki, kamera tablet
          untuk timbangan).
        </p>
        </div>

        <div className="row" style={{ alignItems: 'center', flexWrap: 'wrap', marginBottom: 14 }}>
          <label>
            Counter{' '}
            <select className="in" style={{ width: 200, display: 'inline-block' }} value={counterId} onChange={(e) => setCounterId(e.target.value)}>
              {me?.counters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nama}
                </option>
              ))}
            </select>
          </label>
          <span className={`pill ${connected ? 'ok' : 'bad'}`}>
            {!anyMapped ? 'Pilih minimal satu kamera' : connected ? 'Terhubung ke server' : 'Menyambung…'}
          </span>
          <span className={`pill ${active ? 'live' : 'wait'}`}>{active ? '● Mengirim gambar' : 'Standby'}</span>
        </div>

        {error && <div className="error">{error}</div>}

        <div className="grid3">
          {ROLES.map(({ key, label }) => (
            <div className="card" key={key}>
              <header>
                {label}
                <small>{map[key] ? (sent[key] ? `terkirim ${Math.max(0, Math.round((Date.now() - sent[key]) / 1000))} dtk lalu` : 'siap') : 'tidak dipakai'}</small>
              </header>
              <div className="body">
                {map[key] ? (
                  <DeviceVideo
                    deviceId={map[key]}
                    videoRef={{
                      get current() {
                        return videos.current[key];
                      },
                      set current(v) {
                        videos.current[key] = v;
                      },
                    }}
                  />
                ) : (
                  <div className="panel">
                    <div className="empty">Pilih kamera perangkat untuk peran ini</div>
                  </div>
                )}
                <select className="in" value={map[key]} onChange={(e) => updateMap(key, e.target.value)} style={{ marginTop: 10 }}>
                  <option value="">— Tidak dipakai (pakai edge/Tapo) —</option>
                  {devices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
