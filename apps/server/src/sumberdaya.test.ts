// Edge board resources (edge_sumber_daya): per-field validation, one log line per heartbeat, /metrics per edge_id.
import assert from 'node:assert/strict';
import test from 'node:test';
import { bacaSumberDaya, idEdge, metrikSumberDaya, setLogSumberDaya, statSumberDaya, terimaSumberDaya } from './sumberdaya.ts';

const CONTOH = {
  load1: 0.42, load5: 0.35, load15: 0.28,
  cpu_persen: 18.5,
  cpu_per_core_persen: [22, 15, 19, 18],
  ram_total_kb: 3900000, ram_tersedia_kb: 3100000, ram_pakai_persen: 20.5,
  swap_total_kb: 0, swap_bebas_kb: 0,
  suhu_c: 52.3,
  uptime_detik: 86400,
  proses_rss_kb: 85000,
};

test('validasi per field: tidak dikenal diabaikan, di luar rentang jadi null', () => {
  assert.deepEqual(bacaSumberDaya({ ...CONTOH, asing: 'x' }), CONTOH);
  const r = bacaSumberDaya({ ...CONTOH, cpu_persen: 120, ram_pakai_persen: -1, suhu_c: 'panas', cpu_per_core_persen: [10, 101], load1: null });
  assert.equal(r!.cpu_persen, null);
  assert.equal(r!.ram_pakai_persen, null);
  assert.equal(r!.suhu_c, null);
  assert.equal(r!.cpu_per_core_persen, null);
  assert.equal(r!.load1, null);
  assert.equal(r!.load5, 0.35); // the rest stays
  assert.equal(bacaSumberDaya(null), null);
  assert.equal(bacaSumberDaya([1, 2]), null);
  assert.equal(idEdge('opi-5e4864', 'c1'), 'opi-5e4864');
  assert.equal(idEdge('a"b', 'c1'), 'c1');
});

test('log satu baris per heartbeat dan metrik per edge_id; suhu null tidak diekspos', () => {
  const baris: string[] = [];
  setLogSumberDaya({ log: (s: string) => baris.push(s) });
  terimaSumberDaya({ type: 'edge_sumber_daya', edgeId: 'opi-5e4864', version: '1.8.2', sumber_daya: CONTOH }, 'counter-1');
  terimaSumberDaya({ type: 'edge_sumber_daya', edgeId: 'opi-tanpa-suhu', sumber_daya: { ...CONTOH, suhu_c: null, cpu_persen: null } }, 'counter-2');
  assert.equal(baris.length, 2);
  assert.match(baris[0], /^\[edge\] sumber_daya \{"edge_id":"opi-5e4864","counter":"counter-1","versi":"1.8.2","load1":0.42/);
  assert.equal(JSON.parse(baris[0].slice('[edge] sumber_daya '.length)).suhu_c, 52.3);
  // old edge: no sumber_daya → nothing stored, no error
  assert.equal(terimaSumberDaya({ type: 'edge_capabilities', h264: true }, 'counter-3'), null);

  const m = metrikSumberDaya().join('\n');
  assert.match(m, /^monitor_cs_edge_cpu_persen\{edge_id="opi-5e4864"\} 18\.5$/m);
  assert.match(m, /^monitor_cs_edge_load1\{edge_id="opi-5e4864"\} 0\.42$/m);
  assert.match(m, /^monitor_cs_edge_ram_pakai_persen\{edge_id="opi-5e4864"\} 20\.5$/m);
  assert.match(m, /^monitor_cs_edge_suhu_celsius\{edge_id="opi-5e4864"\} 52\.3$/m);
  assert.doesNotMatch(m, /suhu_celsius\{edge_id="opi-tanpa-suhu"\}/);
  assert.doesNotMatch(m, /cpu_persen\{edge_id="opi-tanpa-suhu"\}/);
  assert.match(m, /^monitor_cs_edge_load1\{edge_id="opi-tanpa-suhu"\} 0\.42$/m);
  // after 3 missed heartbeats the edge leaves /metrics
  assert.equal(statSumberDaya(Date.now() + 4 * 60_000).length, 0);
});
