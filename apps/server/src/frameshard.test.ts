// Camera frames over 2 Redis shards (FRAME_REDIS_URLS). The Redis part needs two throwaway servers:
//   TEST_FRAME_REDIS_URLS=redis://127.0.0.1:6391,redis://127.0.0.1:6392 TEST_REDIS_URL=redis://127.0.0.1:6390
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';

process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';
const URLS = process.env.TEST_FRAME_REDIS_URLS ?? '';
process.env.REDIS_URL = URLS ? (process.env.TEST_REDIS_URL ?? '') : '';
process.env.FRAME_REDIS_URLS = URLS;
process.env.FRAME_SNAPSHOT = 'berkala'; // snapshots written per picture, as the shard placement below expects

test('shard loket: tetap, dan terbagi rata', async () => {
  const { shardIndex } = await import('./backplane.ts');
  const id = '3f2b8a52-6c1e-4a53-9a55-0d6b1c9f0001';
  assert.equal(shardIndex(id, 2), 1); // pinned: another hash would send a counter to another shard after a deploy
  assert.equal(shardIndex('3f2b8a52-6c1e-4a53-9a55-0d6b1c9f0003', 2), 0);
  assert.equal(shardIndex(id, 1), 0);
  const n = Array.from({ length: 4000 }, () => shardIndex(randomUUID(), 2)).filter((x) => x === 1).length;
  assert.ok(n > 1800 && n < 2200, `shard 1 mendapat ${n} dari 4000`);
});

test('frame, snapshot, dan foto bukti di shard loketnya; satu shard mati tidak mengganggu yang lain', { skip: URLS ? false : 'TEST_FRAME_REDIS_URLS belum diatur' }, async (t) => {
  const { default: Redis } = await import('ioredis');
  const bp = await import('./backplane.ts');
  const { metricsText } = await import('./metrics.ts');
  const [r0, r1] = URLS.split(',').map((u) => new Redis(u));
  const utama = new Redis(process.env.REDIS_URL!);
  t.after(() => setTimeout(() => process.exit(process.exitCode ?? 0), 200));
  bp.startBackplane();
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  await wait(500);
  const cari = (s: number) => {
    for (;;) {
      const id = randomUUID();
      if (bp.shardOf(id) === s) return id;
    }
  };
  const [a, b] = [cari(0), cari(1)];
  const dapat: string[] = [];
  for (const [i, r] of [r0, r1, utama].entries()) {
    const s = r.duplicate();
    await s.subscribe(`mcs:frame:${a}`, `mcs:frame:${b}`);
    s.on('message', (ch) => dapat.push(`${i}:${ch === `mcs:frame:${a}` ? 'a' : 'b'}`));
  }
  const jpeg = Buffer.from([0xff, 0xd8, 1, 0xff, 0xd9]);
  for (const id of [a, b]) {
    bp.publishFrame(id, 'baki', Date.now(), () => jpeg);
    bp.simpanSnapshot(id, 'baki', Date.now(), () => jpeg);
    bp.simpanAirFoto(id, jpeg);
  }
  await wait(200);
  assert.deepEqual(dapat.sort(), ['0:a', '1:b'], 'channel mcs:frame:<counterId> hanya di shard loketnya');
  assert.deepEqual([await r0.exists(`mcs:snap:${a}:baki`), await r1.exists(`mcs:snap:${a}:baki`), await r1.exists(`mcs:snap:${b}:baki`)], [1, 0, 1]);
  assert.deepEqual((await bp.ambilSnapshot(b, 'baki'))?.buf, jpeg);
  assert.deepEqual(await bp.ambilAirFoto(a), jpeg);
  // a server without shards (rolling deploy) left the picture on the main Redis
  const head = Buffer.alloc(8);
  head.writeDoubleBE(5);
  await utama.set(`mcs:snap:${a}:air`, Buffer.concat([head, jpeg]), 'EX', 20);
  assert.deepEqual((await bp.ambilSnapshot(a, 'air'))?.buf, jpeg);
  assert.match(metricsText(), /mcs_frame_shard_out_bytes_total\{proses="\w+",shard="1"\} [1-9]/);
  assert.match(metricsText(), new RegExp(`mcs_frame_published_total\\{proses="\\w+",counter="${b}",shard="1"\\} 1`));

  // shard 0 stops answering
  void r0.client('PAUSE', 6000).catch(() => {});
  await wait(50);
  dapat.length = 0;
  for (let i = 0; i < 200; i++) bp.publishFrame(a, 'baki', Date.now(), () => jpeg);
  bp.publishFrame(b, 'baki', Date.now(), () => jpeg);
  const t0 = Date.now();
  assert.deepEqual((await bp.ambilSnapshot(b, 'baki'))?.buf, jpeg);
  assert.ok(Date.now() - t0 < 500, 'shard lain tidak ikut menunggu');
  await wait(100);
  assert.ok(dapat.includes('1:b'), 'frame loket shard 1 tetap jalan');
  assert.equal(await bp.ambilSnapshot(a, 'baki'), null, 'foto di shard yang macet: jawaban cepat, tidak menggantung');
  assert.ok(Date.now() - t0 < 3500);
});
