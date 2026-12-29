// Board resources for the server (heartbeat `edge_sumber_daya`, every 60 s): CPU, load, RAM, swap, temperature, uptime
// and this process's memory, read from Linux files only (no external tools). A field that cannot be read is null; the
// heartbeat is sent anyway. CPU % is the difference between two readings, so the first one after start is null.
import fs from 'node:fs';
import path from 'node:path';

export const INTERVAL_SUMBER_DAYA = 60_000;

const bacaTeks = (p) => {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
};
const daftar = (dir) => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
};
const bulat = (n, d = 1) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);

/** "cpu" and "cpuN" lines of /proc/stat → { idle, total } each (idle = idle + iowait). */
export function parseStat(teks) {
  const hasil = {};
  for (const baris of String(teks ?? '').split('\n')) {
    const m = /^(cpu\d*)\s+(.+)$/.exec(baris.trim());
    if (!m) continue;
    const v = m[2].trim().split(/\s+/).map(Number);
    if (v.length < 4 || v.some((x) => !Number.isFinite(x))) continue;
    hasil[m[1]] = { idle: v[3] + (v[4] ?? 0), total: v.reduce((a, b) => a + b, 0) };
  }
  return hasil;
}

/** 100 × (1 − Δidle/Δtotal), or null without a usable earlier reading. */
export function persenCpu(lama, baru) {
  if (!lama || !baru) return null;
  const dt = baru.total - lama.total;
  if (!(dt > 0)) return null;
  return bulat(Math.min(100, Math.max(0, 100 * (1 - (baru.idle - lama.idle) / dt))));
}

/** /proc/meminfo → { Key: kB } */
export function parseMeminfo(teks) {
  const hasil = {};
  for (const baris of String(teks ?? '').split('\n')) {
    const m = /^(\w+):\s+(\d+)/.exec(baris);
    if (m) hasil[m[1]] = Number(m[2]);
  }
  return hasil;
}

/** Thermal zone: one whose type mentions cpu/soc if any, else the first; millidegrees → °C. */
export function bacaSuhu(dasar = '/sys/class/thermal', baca = bacaTeks, isi = daftar) {
  const zona = isi(dasar)
    .filter((d) => /^thermal_zone\d+$/.test(d))
    .sort((a, b) => Number(a.slice(12)) - Number(b.slice(12)));
  if (!zona.length) return null;
  const tipe = (z) => String(baca(path.join(dasar, z, 'type')) ?? '').trim().toLowerCase();
  const urut = [...zona.filter((z) => /cpu|soc/.test(tipe(z))), ...zona];
  for (const z of urut) {
    const t = String(baca(path.join(dasar, z, 'temp')) ?? '').trim();
    if (t !== '' && Number.isFinite(Number(t))) return bulat(Number(t) / 1000);
  }
  return null;
}

/**
 * One reading. `sebelum` is the previous /proc/stat (from the last call), returned as `stat` for the next one.
 * `baca` / `isi` read a file / list a folder (tests give their own).
 */
export function bacaSumberDaya(sebelum = null, { baca = bacaTeks, isi = daftar, thermal = '/sys/class/thermal' } = {}) {
  const coba = (fn) => {
    try {
      return fn();
    } catch {
      return null;
    }
  };
  const load = coba(() => {
    const t = baca('/proc/loadavg');
    if (t == null) return null;
    const v = t.trim().split(/\s+/).slice(0, 3).map(Number);
    return v.length === 3 && v.every(Number.isFinite) ? v : null;
  });
  const stat = coba(() => {
    const t = baca('/proc/stat');
    return t == null ? null : parseStat(t);
  });
  const mem = coba(() => {
    const t = baca('/proc/meminfo');
    return t == null ? null : parseMeminfo(t);
  });
  const diri = coba(() => {
    const t = baca('/proc/self/status');
    return t == null ? null : parseMeminfo(t);
  });
  const uptime = coba(() => {
    const t = baca('/proc/uptime');
    const n = t == null ? NaN : Number(t.trim().split(/\s+/)[0]);
    return Number.isFinite(n) ? Math.floor(n) : null;
  });
  const cores = stat
    ? Object.keys(stat)
        .filter((k) => k !== 'cpu')
        .sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)))
    : [];
  const perCore = sebelum && stat && cores.length ? cores.map((k) => persenCpu(sebelum[k], stat[k])) : null;
  const angka = (v) => (Number.isFinite(v) ? v : null);
  const total = angka(mem?.MemTotal);
  const tersedia = angka(mem?.MemAvailable);
  return {
    stat,
    sumber_daya: {
      load1: load ? load[0] : null,
      load5: load ? load[1] : null,
      load15: load ? load[2] : null,
      cpu_persen: sebelum && stat ? persenCpu(sebelum.cpu, stat.cpu) : null,
      cpu_per_core_persen: perCore && perCore.every((x) => x != null) ? perCore : null,
      ram_total_kb: total,
      ram_tersedia_kb: tersedia,
      ram_pakai_persen: total && tersedia != null ? bulat(100 * (1 - tersedia / total)) : null,
      swap_total_kb: angka(mem?.SwapTotal),
      swap_bebas_kb: angka(mem?.SwapFree),
      suhu_c: coba(() => bacaSuhu(thermal, baca, isi)),
      uptime_detik: uptime,
      proses_rss_kb: angka(diri?.VmRSS),
    },
  };
}
