// GET /metrics (Prometheus text format) for DevOps: camera-frame traffic of this process per counter, so the
// Redis pub/sub bytes and the per-pod network can be traced back to counters. Off unless METRICS_TOKEN is set.
// Each process (cluster worker) counts its own traffic: sum over the `proses` label for a pod's total.
import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { env } from './env.ts';
import { backplaneEnabled, frameStats, melangganFrame, originId, shardOf, shardStats, type FrameStat } from './backplane.ts';
import { statVideo, videoMetrik } from './video.ts';
import { metrikSumberDaya } from './sumberdaya.ts';

const METRICS: [keyof FrameStat, string, string][] = [
  ['published', 'mcs_frame_published_total', 'Frame kamera yang dikirim proses ini ke channel Redis counter'],
  ['publishedBytes', 'mcs_frame_published_bytes_total', 'Byte frame kamera yang dikirim ke Redis'],
  ['received', 'mcs_frame_received_total', 'Frame kamera dari proses lain yang diterima proses ini'],
  ['receivedBytes', 'mcs_frame_received_bytes_total', 'Byte frame kamera dari proses lain yang diterima'],
  ['skippedSepi', 'mcs_frame_skipped_no_viewer_total', 'Frame yang tidak dikirim ke Redis karena tidak ada layar lain yang menonton'],
  ['skippedFps', 'mcs_frame_skipped_fps_total', 'Frame yang dibuang karena melebihi FRAME_MAX_FPS'],
  ['webp', 'mcs_frame_webp_total', 'Gambar WebP yang diterima dari edge'],
  ['webpBytes', 'mcs_frame_webp_bytes_total', 'Byte gambar WebP yang diterima dari edge'],
  ['snapshotBytes', 'mcs_frame_snapshot_bytes_total', 'Byte gambar terakhir (snapshot) yang ditulis ke Redis'],
  ['snapshotMinta', 'mcs_frame_snapshot_requests_total', 'Snapshot yang diminta proses ini dari proses pemegang edge'],
  ['snapshotJawab', 'mcs_frame_snapshot_answered_total', 'Snapshot yang diminta proses lain dan ditulis proses ini (pemegang edge)'],
  ['snapshotGagal', 'mcs_frame_snapshot_timeouts_total', 'Snapshot yang diminta tetapi tidak dijawab dalam 1,5 detik'],
];

export function metricsText(): string {
  const proses = originId.slice(0, 8);
  const lines: string[] = [];
  for (const [key, name, help] of METRICS) {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} counter`);
    for (const [counterId, s] of frameStats()) lines.push(`${name}{proses="${proses}",counter="${counterId}",shard="${shardOf(counterId)}"} ${s[key]}`);
  }
  lines.push('# HELP mcs_frame_subscribed Proses ini mendengarkan channel frame counter (ada layar counter di proses ini)', '# TYPE mcs_frame_subscribed gauge');
  for (const counterId of frameStats().keys()) lines.push(`mcs_frame_subscribed{proses="${proses}",counter="${counterId}",shard="${shardOf(counterId)}"} ${melangganFrame(counterId) ? 1 : 0}`);
  lines.push('# HELP mcs_backplane_enabled Redis backplane aktif', '# TYPE mcs_backplane_enabled gauge', `mcs_backplane_enabled{proses="${proses}"} ${backplaneEnabled() ? 1 : 0}`);
  // per frame shard (label shard = position in FRAME_REDIS_URLS; one shard "0" when frames go through REDIS_URL)
  const st = shardStats();
  const perShard = (name: string, type: string, help: string, v: (s: (typeof st)[number]) => number) => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
    for (const s of st) lines.push(`${name}{proses="${proses}",shard="${s.shard}"} ${v(s)}`);
  };
  perShard('mcs_frame_shard_out_bytes_total', 'counter', 'Byte frame yang dikirim Redis shard ini ke pelanggan (ukuran pesan x penerima)', (s) => s.outBytes);
  perShard('mcs_frame_shard_publish_total', 'counter', 'Frame yang diterima Redis shard ini dari proses ini', (s) => s.publishes);
  perShard('mcs_frame_shard_receivers_total', 'counter', 'Jumlah penerima semua frame itu; fan-out = rate(receivers) / rate(publish)', (s) => s.receivers);
  perShard('mcs_frame_shard_lost_total', 'counter', 'Frame yang tidak terkirim karena shard mati atau tersendat', (s) => s.lost);
  perShard('mcs_frame_backplane_down', 'gauge', '1 = koneksi proses ini ke Redis frame shard itu mati', (s) => (s.up ? 0 : 1));
  // H.264 from the edges this process holds, and the WebRTC screens it serves (video.ts)
  const video = statVideo();
  const satu = (name: string, type: string, help: string, v: number) => lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, `${name}{proses="${proses}"} ${v}`);
  const perKamera = (name: string, type: string, help: string, v: (s: (typeof video)[number]) => number) => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
    for (const s of video) lines.push(`${name}{proses="${proses}",counter="${s.counterId}",cam="${s.cam}"} ${v(s)}`);
  };
  satu('mcs_h264_streams_active', 'gauge', 'Stream H.264 yang sedang diterima dari edge', video.filter((v) => v.aktif).length);
  lines.push('# HELP mcs_video_streams_active Stream video yang sedang diterima dari edge, per codec', '# TYPE mcs_video_streams_active gauge');
  for (const codec of ['h265', 'h264']) lines.push(`mcs_video_streams_active{proses="${proses}",codec="${codec}"} ${video.filter((v) => v.aktif && v.codec === codec).length}`);
  lines.push('# HELP mcs_video_received_bytes_total Byte video yang diterima dari edge, per codec', '# TYPE mcs_video_received_bytes_total counter');
  for (const s of video) lines.push(`mcs_video_received_bytes_total{proses="${proses}",counter="${s.counterId}",cam="${s.cam}",codec="${s.codec}"} ${s.bytes}`);
  perKamera('mcs_h264_bitrate_bps', 'gauge', 'Bitrate H.264 per loket dan kamera (bit per detik)', (s) => s.bitrate);
  perKamera('mcs_h264_received_bytes_total', 'counter', 'Byte H.264 yang diterima dari edge', (s) => s.bytes);
  perKamera('mcs_webrtc_viewers', 'gauge', 'Layar yang menonton lewat WebRTC', (s) => s.penonton);
  satu('mcs_webrtc_signaling_failures_total', 'counter', 'Offer WebRTC yang gagal dijawab', videoMetrik.sinyalGagal);
  lines.push('# HELP mcs_webrtc_offer_rejected_total Offer WebRTC yang ditolak server, per kategori', '# TYPE mcs_webrtc_offer_rejected_total counter');
  for (const [kategori, n] of videoMetrik.offerDitolak) lines.push(`mcs_webrtc_offer_rejected_total{proses="${proses}",kategori="${kategori}"} ${n}`);
  if (!videoMetrik.offerDitolak.size) lines.push(`mcs_webrtc_offer_rejected_total{proses="${proses}",kategori="tanpa_h264"} 0`);
  satu('mcs_webrtc_ice_failures_total', 'counter', 'Koneksi WebRTC yang tidak tersambung atau terputus', videoMetrik.iceGagal);
  lines.push('# HELP mcs_webrtc_fallback_jpeg_total Layar yang kembali ke JPEG setelah mencoba WebRTC', '# TYPE mcs_webrtc_fallback_jpeg_total counter');
  for (const [alasan, n] of videoMetrik.fallback) lines.push(`mcs_webrtc_fallback_jpeg_total{proses="${proses}",alasan="${alasan}"} ${n}`);
  if (!videoMetrik.fallback.size) lines.push(`mcs_webrtc_fallback_jpeg_total{proses="${proses}",alasan="ice"} 0`);
  // board resources of the edges this process holds (edge 1.8.2+)
  lines.push(...metrikSumberDaya());
  return lines.join('\n') + '\n';
}

export async function metricsRoutes(app: FastifyInstance) {
  app.get('/metrics', async (req, reply) => {
    if (!env.metricsToken) return reply.code(404).send({ error: 'Not found' });
    const got = Buffer.from(String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, ''));
    const want = Buffer.from(env.metricsToken);
    if (got.length !== want.length || !timingSafeEqual(got, want)) return reply.code(401).send({ error: 'Unauthorized' });
    return reply.type('text/plain; version=0.0.4').header('cache-control', 'no-store').send(metricsText());
  });
}
