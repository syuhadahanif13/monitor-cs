// Regression: a shared (Head Store) edge serving several counters left ONE counter on the stale
// capability (kameraVideo kosong, "encoder belum diperiksa") while its siblings got the good report.
// Cause: the edge_capabilities handler only called terimaKemampuan when sharedRooms(ws)[0] ===
// counterId, but room order is not join order — the first handler to run for a message can be a
// different counter, and it read kemampuanEdge(ws) (the previous report) into its own room before
// the guarded handler recorded the new one. Seen live 2026-12-29: Petojo Counter 1 video={} while
// the other counters had h264, and a Cengkareng burst before the encoder probe finished.
// No database: the edge socket is a fake EventEmitter, counters are plain room ids.
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';

process.env.REDIS_URL = '';
process.env.H264_STREAM = 'on';
process.env.FRAME_WEBP = 'off';
process.env.DATABASE_URL ??= 'postgres://uji:uji@127.0.0.1:1/uji';

const { joinAgent, leaveAgent, markSharedAgent, room } = await import('./realtime.ts');
const { kameraVideo, setLogVideo } = await import('./video.ts');
const { setLogSumberDaya } = await import('./sumberdaya.ts');
const { pool } = await import('./db.ts');
// realtime.ts looks things up in the background: without this the pool keeps the process (and the whole suite) open
test.after(() => pool.end());

setLogVideo({ log() {}, warn() {} });

test('edge bersama: sharedRooms[0] bukan handler pertama — capability bagus sampai ke semua counter', () => {
  const sfx = randomUUID().slice(0, 8);
  const ids = [1, 2, 3, 4, 5].map(() => randomUUID());
  const ws = Object.assign(new EventEmitter(), {
    readyState: 1,
    OPEN: 1,
    send() {},
    close() {},
  }) as any;
  markSharedAgent(ws);

  // Force the mismatch: counter 1's room exists first, so sharedRooms(ws)[0] is counter 1, but the
  // edge joins counter 2 first, so counter 2's handler runs first for every message.
  room(ids[0]);
  for (const id of [ids[1], ids[2], ids[3], ids[4], ids[0]]) assert.equal(joinAgent(id, ws, true), true);

  const sumberDayaLog: string[] = [];
  setLogSumberDaya({ log: (s: string) => sumberDayaLog.push(s) });

  // Burst before the encoder probe finished: stale "belum diperiksa" report first…
  ws.emit('message', JSON.stringify({
    type: 'edge_capabilities', h264: false, encoder: null, version: '1.8.2', cams: [],
    alasan: 'encoder belum diperiksa',
  }));
  for (const id of ids) assert.deepEqual(kameraVideo(id, room(id).edgeVideo), [], `${id}: masih kosong sebelum probe selesai`);

  // …then the good report (Cengkareng 16:31:51 shape: h264=true, cams timbangan,air).
  ws.emit('message', JSON.stringify({
    type: 'edge_capabilities', h264: true, encoder: 'omxh264videoenc', version: '1.8.2',
    cams: ['timbangan', 'air'], alasan: null,
    edgeId: `opi-uji-${sfx}`,
    sumber_daya: { load1: 0.4, cpu_persen: 20, ram_pakai_persen: 30, suhu_c: 50 },
  }));

  for (const id of ids) {
    assert.equal(room(id).edgeVideo?.h264, true, `${id}: edgeVideo h264=true, bukan capability basi`);
    assert.deepEqual(kameraVideo(id, room(id).edgeVideo), ['timbangan', 'air'], `${id}: kameraVideo terisi`);
  }
  // Resource metrics stay once-per-socket: one edge, one log line, not one per counter served.
  assert.equal(sumberDayaLog.length, 1, 'terimaSumberDaya tetap sekali per socket');

  for (const id of ids) leaveAgent(id, ws);
});
