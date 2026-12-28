// Entrypoint: CLUSTER_WORKERS > 1 forks that many server processes in this pod (like CRM);
// they share the port and stay in sync through the Redis backplane, with one leader running
// the background loops. Default 1 = the old single process, unchanged.
import cluster from 'node:cluster';
import fs from 'node:fs';
import util from 'node:util';

// Same .env rule as env.ts (fill only what is missing), so docker compose can set CLUSTER_WORKERS.
if (fs.existsSync('.env')) {
  for (const [k, v] of Object.entries(util.parseEnv(fs.readFileSync('.env', 'utf8'))))
    if (process.env[k] === undefined) process.env[k] = v;
}

const workers = Math.max(1, Math.min(16, Number(process.env.CLUSTER_WORKERS || 1) || 1));

if (workers > 1 && cluster.isPrimary) {
  console.log(`[cluster] ${workers} worker dalam pod ini`);
  // WORKER_SLOT: which part of the WebRTC port range a worker uses (video.ts); its replacement takes the same one
  const slot = new Map<number, number>();
  const mulai = (n: number) => slot.set(cluster.fork({ WORKER_SLOT: String(n) }).id, n);
  for (let i = 0; i < workers; i++) mulai(i);
  cluster.on('exit', (worker, code) => {
    console.warn(`[cluster] worker ${worker.process.pid} keluar (kode ${code}) — hidupkan lagi`);
    const n = slot.get(worker.id) ?? 0;
    slot.delete(worker.id);
    setTimeout(() => mulai(n), 1000);
  });
} else {
  await import('./server.ts');
}
