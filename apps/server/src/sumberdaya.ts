// Edge board resources (edge 1.8.2+, message `edge_sumber_daya` every 60 s): CPU, load, RAM, swap, temperature,
// uptime, the edge process's memory. Each field is checked on its own (unknown fields ignored, out-of-range values
// dropped to null), written as one structured log line per heartbeat, and exposed on /metrics per edge_id by the
// process holding that edge. Older edges never send it and are unaffected.

export interface SumberDaya {
  load1: number | null;
  load5: number | null;
  load15: number | null;
  cpu_persen: number | null;
  cpu_per_core_persen: number[] | null;
  ram_total_kb: number | null;
  ram_tersedia_kb: number | null;
  ram_pakai_persen: number | null;
  swap_total_kb: number | null;
  swap_bebas_kb: number | null;
  suhu_c: number | null;
  uptime_detik: number | null;
  proses_rss_kb: number | null;
}

const angka = (v: unknown, min: number, max: number) => {
  const n = typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};
const bulat = (v: unknown, min: number, max: number) => {
  const n = angka(v, min, max);
  return n == null ? null : Math.round(n);
};
const persen = (v: unknown) => angka(v, 0, 100);

export function bacaSumberDaya(x: any): SumberDaya | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const core = Array.isArray(x.cpu_per_core_persen) ? x.cpu_per_core_persen.slice(0, 64).map(persen) : null;
  return {
    load1: angka(x.load1, 0, 1000),
    load5: angka(x.load5, 0, 1000),
    load15: angka(x.load15, 0, 1000),
    cpu_persen: persen(x.cpu_persen),
    // one bad core value drops the list (a list with holes cannot be read per core)
    cpu_per_core_persen: core && core.length && core.every((c: number | null) => c != null) ? core : null,
    ram_total_kb: bulat(x.ram_total_kb, 1, 1e10),
    ram_tersedia_kb: bulat(x.ram_tersedia_kb, 0, 1e10),
    ram_pakai_persen: persen(x.ram_pakai_persen),
    swap_total_kb: bulat(x.swap_total_kb, 0, 1e10),
    swap_bebas_kb: bulat(x.swap_bebas_kb, 0, 1e10),
    suhu_c: angka(x.suhu_c, -40, 150),
    uptime_detik: bulat(x.uptime_detik, 0, 1e10),
    proses_rss_kb: bulat(x.proses_rss_kb, 0, 1e10),
  };
}

/** Edge id from the message (the board's hostname, e.g. opi-5e4864); the counter id when missing or odd. */
export const idEdge = (v: unknown, cadangan: string) => (typeof v === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(v) ? v : cadangan);

/** Last reading per edge held by this process; dropped after 3 missed heartbeats so /metrics shows no stale values. */
const terakhir = new Map<string, { data: SumberDaya; at: number }>();
const KEDALUWARSA_MS = 3 * 60_000;

type Log = Pick<typeof console, 'log'>;
let log: Log = console;
/** Tests: capture the log lines. */
export const setLogSumberDaya = (l: Log) => void (log = l);

export function terimaSumberDaya(msg: any, counterId: string): SumberDaya | null {
  const data = bacaSumberDaya(msg?.sumber_daya);
  if (!data) return null;
  const edgeId = idEdge(msg?.edgeId, counterId);
  terakhir.set(edgeId, { data, at: Date.now() });
  const versi = typeof msg?.version === 'string' ? msg.version.slice(0, 20) : null;
  log.log(`[edge] sumber_daya ${JSON.stringify({ edge_id: edgeId, counter: counterId, versi, ...data })}`);
  return data;
}

export function statSumberDaya(now = Date.now()) {
  for (const [id, v] of terakhir) if (now - v.at > KEDALUWARSA_MS) terakhir.delete(id);
  return [...terakhir].map(([edgeId, v]) => ({ edgeId, ...v.data }));
}

/** Prometheus lines (label edge_id only); temperature left out while the board reports none. */
export function metrikSumberDaya(): string[] {
  const st = statSumberDaya();
  const lines: string[] = [];
  const gauge = (name: string, help: string, v: (s: (typeof st)[number]) => number | null) => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`);
    for (const s of st) {
      const n = v(s);
      if (n != null) lines.push(`${name}{edge_id="${s.edgeId}"} ${n}`);
    }
  };
  gauge('monitor_cs_edge_cpu_persen', 'Pemakaian CPU papan edge (%), rata-rata 60 detik terakhir', (s) => s.cpu_persen);
  gauge('monitor_cs_edge_load1', 'Load average 1 menit papan edge', (s) => s.load1);
  gauge('monitor_cs_edge_ram_pakai_persen', 'RAM papan edge yang terpakai (%), dari MemAvailable', (s) => s.ram_pakai_persen);
  gauge('monitor_cs_edge_suhu_celsius', 'Suhu CPU/SoC papan edge (°C)', (s) => s.suhu_c);
  return lines;
}
