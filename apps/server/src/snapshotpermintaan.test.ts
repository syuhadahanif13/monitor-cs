// Camera snapshots on request (FRAME_SNAPSHOT=permintaan): the process holding the edge writes a picture to Redis only
// when another process asks for it, and photo proof taken on another process is still saved. Needs a throwaway Redis
// (TEST_REDIS_URL=redis://127.0.0.1:6390); the photo-proof part also TEST_DATABASE_URL.
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const REDIS = process.env.TEST_REDIS_URL ?? '';
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.DATABASE_URL = TEST_DATABASE_URL || 'postgres://x@127.0.0.1:1/x';
process.env.REDIS_URL = REDIS;
process.env.FRAME_REDIS_URLS = '';
process.env.FRAME_SNAPSHOT = '';
process.env.FRAME_SNAPSHOT_PERALIHAN_DETIK = '0';
process.env.APP_SECRET = 'test-secret';
process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
for (const k of ['WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'IDV_API_KEY', 'BANK_API_CO_ID_KEY', 'EZMETERAI_API_KEY', 'ANTRIAN_WEBHOOK_URL', 'S3_BUCKET'])
  process.env[k] = '';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jpeg = (n: number) => Buffer.from([0xff, 0xd8, n, n, 0xff, 0xd9]);
const kepala = (at: number, buf: Buffer) => {
  const h = Buffer.alloc(8);
  h.writeDoubleBE(at);
  return Buffer.concat([h, buf]);
};

test('snapshot hanya saat diminta; pemegang edge menjawab; foto bukti tetap tersimpan', { skip: REDIS ? false : 'TEST_REDIS_URL belum diatur' }, async (t) => {
  const { default: Redis } = await import('ioredis');
  const bp = await import('./backplane.ts');
  const { metricsText } = await import('./metrics.ts');
  const redis = new Redis(REDIS);
  const dengar = redis.duplicate();
  t.after(() => setTimeout(() => process.exit(process.exitCode ?? 0), 300));
  bp.startBackplane();
  await wait(400);

  // Another process, played by this test: it sees the room events and can answer requests.
  const acara: any[] = [];
  let jawabSebagaiPemegang: ((ev: any) => Promise<void>) | null = null;
  await dengar.subscribe('mcs:room');
  dengar.on('message', (_ch, m) => {
    const ev = JSON.parse(m);
    acara.push(ev);
    if (ev.t === 'snap_req' && jawabSebagaiPemegang) void jawabSebagaiPemegang(ev);
  });
  const lain = (ev: object) => redis.publish('mcs:room', JSON.stringify({ ...ev, o: 'proses-lain' }));

  // ---- this process holds the edge: nothing goes to Redis until someone asks ----
  const a = randomUUID();
  for (let i = 0; i < 5; i++) {
    bp.simpanSnapshot(a, 'baki', Date.now(), () => jpeg(1));
    await wait(250);
  }
  assert.equal(await redis.exists(`mcs:snap:${a}:baki`), 0, 'tidak ada snapshot berkala');
  const id = randomUUID();
  await lain({ t: 'snap_req', id, counterId: a, cam: 'baki', maxAgeMs: 10_000 });
  await wait(300);
  assert.ok(acara.some((e) => e.t === 'snap_ok' && e.id === id), 'pemegang edge menjawab snap_ok');
  assert.deepEqual((await bp.ambilSnapshot(a, 'baki'))?.buf, jpeg(1), 'gambar yang diminta ada di Redis');
  // asked again for the same picture: answered without a second write
  const tulis = bp.frameStat(a).snapshotBytes;
  await lain({ t: 'snap_req', id: randomUUID(), counterId: a, cam: 'baki', maxAgeMs: 10_000 });
  await wait(300);
  assert.equal(bp.frameStat(a).snapshotBytes, tulis);
  assert.equal(bp.frameStat(a).snapshotJawab, 2);
  // no camera picture, or the edge moved to another process: no answer
  const sebelum = acara.filter((e) => e.t === 'snap_ok').length;
  await lain({ t: 'snap_req', id: randomUUID(), counterId: a, cam: 'timbangan', maxAgeMs: 10_000 });
  bp.aturPemegang(() => false);
  await lain({ t: 'snap_req', id: randomUUID(), counterId: a, cam: 'baki', maxAgeMs: 10_000 });
  await wait(300);
  assert.equal(acara.filter((e) => e.t === 'snap_ok').length, sebelum);
  bp.aturPemegang(() => true);

  // ---- the edge is on another process: ask it, it writes the current picture ----
  const b = randomUUID();
  jawabSebagaiPemegang = async (ev) => {
    if (ev.counterId !== b) return;
    await redis.set(`mcs:snap:${b}:${ev.cam}`, kepala(Date.now(), jpeg(2)), 'PX', 20_000);
    await lain({ t: 'snap_ok', id: ev.id, counterId: b, cam: ev.cam });
  };
  const [x1, x2] = await Promise.all([bp.ambilSnapshotSegar(b, 'timbangan'), bp.ambilSnapshotSegar(b, 'timbangan')]);
  assert.deepEqual(x1?.buf, jpeg(2));
  assert.deepEqual(x2?.buf, jpeg(2));
  assert.equal(acara.filter((e) => e.t === 'snap_req' && e.counterId === b).length, 1, 'dua pemanggil sekaligus: satu permintaan');
  // a moment later: the fresh one in Redis is used as it is
  assert.deepEqual((await bp.ambilSnapshotSegar(b, 'timbangan'))?.buf, jpeg(2));
  assert.equal(bp.frameStat(b).snapshotMinta, 1);

  // ---- a server of the previous version holds the edge: it writes every second and does not answer ----
  const c = randomUUID();
  await redis.set(`mcs:snap:${c}:air`, kepala(Date.now(), jpeg(3)), 'PX', 20_000);
  assert.deepEqual((await bp.ambilSnapshotSegar(c, 'air'))?.buf, jpeg(3));
  assert.equal(bp.frameStat(c).snapshotMinta, 0, 'snapshot segar: tanpa permintaan');

  // ---- nobody holds the edge: null after the wait, not hanging ----
  const d = randomUUID();
  const mulai = Date.now();
  assert.equal(await bp.ambilSnapshotSegar(d, 'baki'), null);
  assert.ok(Date.now() - mulai < 2500, `menunggu ${Date.now() - mulai} ms`);
  assert.equal(bp.frameStat(d).snapshotGagal, 1);
  assert.match(metricsText(), /mcs_frame_snapshot_timeouts_total\{[^}]*\} 1/);

  // ---- photo proof on a process without the edge is saved to the database ----
  if (!TEST_DATABASE_URL) return;
  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { routes } = await import('./routes.ts');
  const { fileRoutes } = await import('./storage.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  await applySchema();
  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  await app.register(websocket);
  await app.register(routes);
  await app.register(fileRoutes);
  await app.ready();
  const x = randomUUID().slice(0, 8);
  const cabang = (await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1,$2,2000000) RETURNING id`, [`SP${x}`, `Cabang ${x}`])).id;
  await q(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,'CS',$2,$3,'cs')`, [cabang, `sp-${x}`, hashPin('123456')]);
  const token = (await app.inject({ method: 'POST', url: '/api/login', payload: { username: `sp-${x}`, pin: '123456' } })).json().token;
  const counter = (await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1,'Counter 1',$2,$3) RETURNING id`, [cabang, randomUUID(), randomUUID()])).id;
  const staff = (await one(`SELECT id FROM staff WHERE username = $1`, [`sp-${x}`])).id;
  const tx = (
    await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status)
       VALUES ($1,$2,$3,$4,'{"nama":"UJI","nik":"3171010101010001"}',2000000,'jual','welcome','aktif') RETURNING id`,
      [`SP/1/${x}`, cabang, counter, staff],
    )
  ).id;
  await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx, counter]);
  const item = (await one(`INSERT INTO items (tx_id, no, report_code) VALUES ($1, 1, $2) RETURNING id`, [tx, `SP-${x}`])).id;
  const fotoBaki = Buffer.concat([jpeg(9), Buffer.from('foto-baki-dari-pemegang-edge')]);
  jawabSebagaiPemegang = async (ev) => {
    if (ev.counterId !== counter) return;
    await redis.set(`mcs:snap:${counter}:${ev.cam}`, kepala(Date.now(), fotoBaki), 'PX', 20_000);
    await lain({ t: 'snap_ok', id: ev.id, counterId: counter, cam: ev.cam });
  };
  const r = await app.inject({ method: 'POST', url: `/api/items/${item}/photo`, headers: { authorization: `Bearer ${token}` }, payload: { phase: 'awal' } });
  assert.equal(r.statusCode, 200, r.body);
  const path = (await one('SELECT awal_foto FROM items WHERE id = $1', [item])).awal_foto as string;
  assert.ok(path, 'foto bukti tercatat di database');
  const { readFile } = await import('node:fs/promises');
  assert.deepEqual(await readFile(`${process.env.STORAGE_DIR}/${path}`), fotoBaki, 'berkas foto = gambar dari pemegang edge');
});
