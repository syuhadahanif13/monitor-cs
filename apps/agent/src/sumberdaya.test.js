import assert from 'node:assert/strict';
import test from 'node:test';
import { bacaSumberDaya, bacaSuhu, parseStat, persenCpu } from './sumberdaya.js';

const STAT1 = 'cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 50 0 50 350 50 0 0 0 0 0\ncpu1 50 0 50 350 50 0 0 0 0 0\nintr 1\n';
// +200 busy (user/system), +200 idle/iowait over both cores
const STAT2 = 'cpu  250 0 150 850 150 0 0 0 0 0\ncpu0 150 0 50 400 50 0 0 0 0 0\ncpu1 100 0 100 450 100 0 0 0 0 0\n';
const FILES = {
  '/proc/loadavg': '0.42 0.35 0.28 1/123 4567\n',
  '/proc/meminfo': 'MemTotal:        4000000 kB\nMemFree:          500000 kB\nMemAvailable:    3000000 kB\nSwapTotal:             0 kB\nSwapFree:              0 kB\n',
  '/proc/uptime': '86400.55 300000.00\n',
  '/proc/self/status': 'Name:\tnode\nVmRSS:\t   85000 kB\n',
  '/sys/class/thermal/thermal_zone0/type': 'gpu_thermal\n',
  '/sys/class/thermal/thermal_zone0/temp': '48000\n',
  '/sys/class/thermal/thermal_zone1/type': 'cpul_thermal_zone\n',
  '/sys/class/thermal/thermal_zone1/temp': '52300\n',
};
const fsPalsu = (files) => ({
  baca: (p) => (p in files ? files[p] : null),
  isi: (dir) => [...new Set(Object.keys(files).filter((p) => p.startsWith(dir + '/')).map((p) => p.slice(dir.length + 1).split('/')[0]))],
});

test('CPU % dari selisih dua pembacaan /proc/stat (idle = idle + iowait)', () => {
  const a = parseStat(STAT1);
  const b = parseStat(STAT2);
  assert.deepEqual(a.cpu, { idle: 800, total: 1000 });
  assert.equal(persenCpu(a.cpu, b.cpu), 50); // Δtotal 400, Δidle 200
  assert.equal(persenCpu(a.cpu0, b.cpu0), 66.7);
  assert.equal(persenCpu(null, b.cpu), null);
  assert.equal(persenCpu(b.cpu, b.cpu), null);
});

test('pembacaan pertama tanpa cpu_persen, kedua terisi; semua field lain dari file', () => {
  const files = { ...FILES, '/proc/stat': STAT1 };
  const io = fsPalsu(files);
  const r1 = bacaSumberDaya(null, io);
  assert.equal(r1.sumber_daya.cpu_persen, null);
  assert.equal(r1.sumber_daya.cpu_per_core_persen, null);
  files['/proc/stat'] = STAT2;
  const r2 = bacaSumberDaya(r1.stat, io);
  assert.deepEqual(r2.sumber_daya, {
    load1: 0.42,
    load5: 0.35,
    load15: 0.28,
    cpu_persen: 50,
    cpu_per_core_persen: [66.7, 40],
    ram_total_kb: 4000000,
    ram_tersedia_kb: 3000000,
    ram_pakai_persen: 25,
    swap_total_kb: 0,
    swap_bebas_kb: 0,
    suhu_c: 52.3, // the cpu zone, not the first
    uptime_detik: 86400,
    proses_rss_kb: 85000,
  });
});

test('file tidak ada → field itu null, sisanya tetap', () => {
  const io = fsPalsu({ '/proc/loadavg': '1.5 1.0 0.5 1/1 1\n' });
  const r = bacaSumberDaya(null, io).sumber_daya;
  assert.equal(r.load1, 1.5);
  assert.equal(r.suhu_c, null);
  assert.equal(r.ram_total_kb, null);
  assert.equal(r.ram_pakai_persen, null);
  assert.equal(r.uptime_detik, null);
  assert.equal(r.proses_rss_kb, null);
});

test('suhu: tanpa zona cpu/soc → zona pertama; tanpa /sys/class/thermal → null', () => {
  const io = fsPalsu({ '/t/thermal_zone1/type': 'x\n', '/t/thermal_zone1/temp': '40000\n', '/t/thermal_zone0/type': 'gpu\n', '/t/thermal_zone0/temp': '45500\n' });
  assert.equal(bacaSuhu('/t', io.baca, io.isi), 45.5);
  assert.equal(bacaSuhu('/tidak-ada', io.baca, io.isi), null);
});
