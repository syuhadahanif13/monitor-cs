// GET /metrics (Prometheus text format) for DevOps: camera-frame traffic of this process per counter, so the
// Redis pub/sub bytes and the per-pod network can be traced back to counters. Off unless METRICS_TOKEN is set.
// Each process (cluster worker) counts its own traffic: sum over the `proses` label for a pod's total.
import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { env } from './env.ts';
import { backplaneEnabled, frameStats, melangganFrame, originId, type FrameStat } from './backplane.ts';

const METRICS: [keyof FrameStat, string, string][] = [
  ['published', 'mcs_frame_published_total', 'Frame kamera yang dikirim proses ini ke channel Redis counter'],
  ['publishedBytes', 'mcs_frame_published_bytes_total', 'Byte frame kamera yang dikirim ke Redis'],
  ['received', 'mcs_frame_received_total', 'Frame kamera dari proses lain yang diterima proses ini'],
  ['receivedBytes', 'mcs_frame_received_bytes_total', 'Byte frame kamera dari proses lain yang diterima'],
  ['skippedSepi', 'mcs_frame_skipped_no_viewer_total', 'Frame yang tidak dikirim ke Redis karena tidak ada layar lain yang menonton'],
  ['skippedFps', 'mcs_frame_skipped_fps_total', 'Frame yang dibuang karena melebihi FRAME_MAX_FPS'],
  ['snapshotBytes', 'mcs_frame_snapshot_bytes_total', 'Byte gambar terakhir (snapshot) yang ditulis ke Redis'],
];

export function metricsText(): string {
  const proses = originId.slice(0, 8);
  const lines: string[] = [];
  for (const [key, name, help] of METRICS) {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} counter`);
    for (const [counterId, s] of frameStats()) lines.push(`${name}{proses="${proses}",counter="${counterId}"} ${s[key]}`);
  }
  lines.push('# HELP mcs_frame_subscribed Proses ini mendengarkan channel frame counter (ada layar counter di proses ini)', '# TYPE mcs_frame_subscribed gauge');
  for (const counterId of frameStats().keys()) lines.push(`mcs_frame_subscribed{proses="${proses}",counter="${counterId}"} ${melangganFrame(counterId) ? 1 : 0}`);
  lines.push('# HELP mcs_backplane_enabled Redis backplane aktif', '# TYPE mcs_backplane_enabled gauge', `mcs_backplane_enabled{proses="${proses}"} ${backplaneEnabled() ? 1 : 0}`);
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
