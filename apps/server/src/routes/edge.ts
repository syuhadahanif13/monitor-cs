// Panel edge (/edge): status dan pengaturan edge Orange Pi.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { audit, one, q, urutCounter } from '../db.ts';
import { edgeOnline, room, sendToAgent, setPreview } from '../realtime.ts';
import { HttpError, adminOf, bad, isAdmin, reconnectEdges, staffOf } from './bersama.ts';
import { targetEdge, updateTerakhir, versiLebihBaru } from '../edgeota.ts';
import { env } from '../env.ts';

export async function edgeRoutes(app: FastifyInstance) {
  // ---------- Panel edge (/edge): status & pengaturan edge Orange Pi dari website ----------
  // Admin cabang melihat cabangnya; admin pusat memilih cabang lewat /api/admin/branch.
  // Head Store sees it too (status, and which counter each edge signed in with a Head Store account is at), without
  // the counters' agent tokens or the device settings.
  app.get('/api/edge', async (req) => {
    const s = staffOf(req);
    const admin = isAdmin(s.role);
    if (!admin && s.role !== 'headstore') throw new HttpError(403, 'Khusus admin');
    const [branch, counters, akun] = await Promise.all([
      one('SELECT id, kode, nama FROM branches WHERE id = $1', [s.branchId]),
      q(`SELECT id, nama, agent_token, active_tx_id FROM counters WHERE branch_id = $1 ORDER BY ${urutCounter()}`, [s.branchId]),
      q(
        `SELECT e.id, e.host, e.counter_id, e.created_at, e.last_seen_at, st.nama FROM edge_logins e JOIN staff st ON st.id = e.staff_id
          WHERE st.branch_id = $1 AND st.role = 'headstore' AND st.active ORDER BY e.created_at`,
        [s.branchId],
      ),
    ]);
    const akhirUpdate = await updateTerakhir(counters.map((c: any) => c.id));
    return {
      branch,
      role: s.role,
      edgeHeadStore: akun.map((e) => ({
        id: e.id,
        akun: e.nama,
        host: e.host,
        counterId: e.counter_id,
        masuk: e.created_at,
        terakhir: e.last_seen_at,
      })),
      target: (await targetEdge().catch(() => null))?.version ?? null,
      otaMode: env.edgeOta,
      counters: counters.map((c) => {
        const r = room(c.id);
        return {
          id: c.id,
          nama: c.nama,
          agentToken: admin ? c.agent_token : null,
          melayani: !!c.active_tx_id,
          online: edgeOnline(c.id),
          browserCams: r.deviceCams.size,
          // Linux edge ≥ 1.1 reports its status; the Android edge and older versions only show online/offline.
          edge: r.edgeStatus && Date.now() - r.edgeAt < 30_000 ? r.edgeStatus : null,
          edgeAt: r.edgeAt ? new Date(r.edgeAt).toISOString() : null,
          // remote update: last command / report (edge Linux 1.7.8+)
          update: akhirUpdate.get(c.id) ?? null,
        };
      }),
    };
  });

  // Main counter of an edge signed in with a Head Store account: always its own; it serves the branch's other counters too.
  app.post('/api/edge/headstore/:id/counter', async (req) => {
    const s = staffOf(req);
    if (!isAdmin(s.role) && s.role !== 'headstore') throw new HttpError(403, 'Khusus Head Store atau admin');
    const { id } = req.params as { id: string };
    const counterId = String((req.body as any)?.counterId ?? '') || null;
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, 'Edge tidak ditemukan');
    const e = await one(
      `SELECT e.id, e.staff_id, e.host FROM edge_logins e JOIN staff st ON st.id = e.staff_id
        WHERE e.id = $1 AND st.branch_id = $2 AND st.role = 'headstore'`,
      [id, s.branchId],
    );
    if (!e) throw new HttpError(404, 'Edge tidak ditemukan di cabang ini');
    let nama: string | null = null;
    if (counterId) {
      const c = /^[0-9a-f-]{36}$/i.test(counterId) ? await one('SELECT id, nama FROM counters WHERE id = $1 AND branch_id = $2', [counterId, s.branchId]) : null;
      if (!c) throw bad('Counter tidak ditemukan di cabang ini');
      const lain = await one(
        `SELECT e.host FROM edge_logins e JOIN staff st ON st.id = e.staff_id WHERE e.counter_id = $1 AND e.id <> $2 AND st.role = 'headstore' AND st.active`,
        [c.id, id],
      );
      if (lain) throw bad(`${c.nama} sudah dipakai edge lain${lain.host ? ` (${lain.host})` : ''} — lepaskan dulu dari counter itu`);
      nama = c.nama;
    }
    await q('UPDATE edge_logins SET counter_id = $1 WHERE id = $2', [counterId, id]);
    await audit(null, s.nama, 'edge.counter', { host: e.host, counter: nama });
    reconnectEdges(e.staff_id, 'counter edge diubah'); // they reconnect and get their counter
    return { ok: true };
  });

  const edgeCounter = async (req: FastifyRequest) => {
    const s = adminOf(req);
    const { cid } = req.params as { cid: string };
    const c = await one('SELECT id, nama FROM counters WHERE id = $1 AND branch_id = $2', [cid, s.branchId]);
    if (!c) throw new HttpError(404, 'Counter tidak ditemukan di cabang ini');
    return { s, c };
  };
  const toEdge = (cid: string, msg: unknown) => {
    if (!sendToAgent(cid, msg)) throw new HttpError(409, 'Edge counter ini sedang offline');
  };

  app.post('/api/edge/:cid/config', async (req) => {
    const { s, c } = await edgeCounter(req);
    if (!room(c.id).edgeStatus) throw new HttpError(409, 'Edge ini belum mendukung pengaturan dari website (perbarui aplikasi edge Linux)');
    const b = (req.body ?? {}) as any;
    const cam = (v: unknown) => {
      const t = String(v ?? '').trim();
      // "tablet" = kamera belakang tablet edge Android; v4l2: = webcam USB di edge Linux;
      // adb:layar = layar alat XRF TrueX lewat ADB (edge Linux 1.7.9+).
      if (t && t !== 'tablet' && t !== 'adb:layar' && !/^(rtsp:\/\/|v4l2:)/i.test(t)) throw bad('Sumber kamera: rtsp://…, v4l2:/dev/videoN, layar alat XRF, atau kamera tablet');
      return t.slice(0, 500);
    };
    const mode = ['usb', 'wifi', 'niton', 'off'].includes(b.xrf?.mode) ? b.xrf.mode : 'off';
    const config = {
      cameras: { baki: cam(b.cameras?.baki), timbangan: cam(b.cameras?.timbangan), xrf: cam(b.cameras?.xrf), air: cam(b.cameras?.air) },
      // Preview at the counter: at most 5 pictures a second (the server drops more, see FRAME_MAX_FPS) and 1280 px
      // wide (photos are stored at most 1280 px anyway), so a branch's cameras do not load the servers for nothing.
      fps: Math.min(5, Math.max(0.2, Number(b.fps) || 1)),
      width: Math.min(1280, Math.max(320, Math.round(Number(b.width) || 960))),
      xrf: { mode, host: String(b.xrf?.host ?? '').trim().slice(0, 100) },
    };
    if (mode === 'niton' && versiLebihBaru('1.8.4', String(room(c.id).edgeStatus?.version ?? '0')))
      throw bad('Alat XRF Niton perlu aplikasi edge Linux 1.8.4 atau lebih baru — perbarui edge dulu');
    if (mode === 'wifi' && !config.xrf.host) throw bad('Isi IP alat XRF untuk mode Wi-Fi');
    // Timbangan RS232 (edge Linux): port, kecepatan, paritas, perintah minta-berat.
    const serial = (sc: any) =>
      sc
        ? {
            mode: sc.mode === 'rs232' ? 'rs232' : 'off',
            port: /^(auto|\/dev\/tty[A-Za-z0-9]+)$/.test(String(sc.port ?? 'auto')) ? String(sc.port ?? 'auto') : 'auto',
            baud: [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200].includes(Number(sc.baud)) ? Number(sc.baud) : 9600,
            parity: ['none', 'even', 'odd'].includes(sc.parity) ? sc.parity : 'none',
            poll: String(sc.poll ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, 20),
          }
        : undefined;
    const scale = serial(b.scale);
    // Timbangan air (Alfa Mirage / Matsuhaku TWS-153) on its own RS232 adapter.
    const airScale = b.airScale ? { ...serial(b.airScale)!, alat: ['auto', 'alfa-mirage', 'tws-153'].includes(b.airScale.alat) ? b.airScale.alat : 'auto' } : undefined;
    if (scale?.mode === 'rs232' && airScale?.mode === 'rs232' && scale.port === airScale.port && scale.port !== 'auto')
      throw bad('Timbangan dan timbangan air tidak boleh memakai port yang sama');
    toEdge(c.id, { type: 'edge_config', config: { ...config, scale, airScale } });
    await audit(null, s.nama, 'edge.config', { counterId: c.id, counter: c.nama, cameras: Object.fromEntries(Object.entries(config.cameras).map(([k, v]) => [k, v ? v.split(':')[0] : ''])), xrf: mode });
    return { ok: true };
  });

  app.post('/api/edge/:cid/test', async (req) => {
    const { s, c } = await edgeCounter(req);
    const on = !!(req.body as any)?.on;
    if (on && (await one('SELECT active_tx_id FROM counters WHERE id = $1', [c.id]))?.active_tx_id)
      throw new HttpError(409, 'Counter sedang melayani pelanggan — kamera sudah menyala, uji tidak diperlukan');
    toEdge(c.id, { type: 'edge_test', on });
    await audit(null, s.nama, 'edge.test', { counterId: c.id, on });
    return { ok: true };
  });

  app.post('/api/edge/:cid/restart', async (req) => {
    const { s, c } = await edgeCounter(req);
    toEdge(c.id, { type: 'edge_restart' });
    await audit(null, s.nama, 'edge.restart', { counterId: c.id });
    return { ok: true };
  });

  // Pratinjau di panel: kamera edge menyala ±90 detik tanpa transaksi; gambar lewat /ws/staff.
  app.post('/api/edge/:cid/preview', async (req) => {
    const { c } = await edgeCounter(req);
    setPreview(c.id, (req.body as any)?.on ? 90 : 0);
    return { ok: true };
  });
}
