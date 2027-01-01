// Service status for the queue machine, against a fake receiver. Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const PIN = '123456';
const KUNCI = 'kunci-antrian-uji';

test('mesin antrian: webhook, urutan, coba lagi, dan API tarik', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const masuk: { auth?: string; eventId?: string; body: any }[] = [];
  let jawab = 200;
  const penerima = http.createServer((req, res) => {
    let s = '';
    req.on('data', (d) => (s += d));
    req.on('end', () => {
      masuk.push({ auth: req.headers.authorization, eventId: req.headers['x-event-id'] as string, body: JSON.parse(s) });
      res.writeHead(jawab).end('{}');
    });
  });
  await new Promise<void>((r) => penerima.listen(0, '127.0.0.1', r));

  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = 'test-secret';
  process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
  for (const k of ['WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'IDV_API_KEY', 'BANK_API_CO_ID_KEY', 'EZMETERAI_API_KEY']) process.env[k] = '';
  process.env.ANTRIAN_API_KEY = KUNCI;
  process.env.ANTRIAN_WEBHOOK_URL = `http://127.0.0.1:${(penerima.address() as AddressInfo).port}/layanan`;

  const { applySchema, one, q, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { catatLayanan, kirimAntrian, antrianRoutes } = await import('./antrian.ts');
  const { routes } = await import('./routes.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  await applySchema();
  await applySchema(); // runs on every start

  const suffix = randomUUID().slice(0, 8);
  const kode = `AN-${suffix}`;
  const outlet = Math.floor(Math.random() * 1e9) + 1;
  const branch = await one(`INSERT INTO branches (kode, nama, harga_murni, crm_outlet_id) VALUES ($1, 'Cabang Antrian', 2000000, $2) RETURNING id`, [kode, outlet]);
  const counter = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [branch.id, randomUUID(), randomUUID()]);
  const staff = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,'CS UJI',$2,$3,'cs') RETURNING id`, [branch.id, `cs-${suffix}`, hashPin(PIN)]);
  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    await pool.end();
    penerima.close();
  });
  await app.register(websocket);
  await app.register(routes);
  await app.register(antrianRoutes, { prefix: '/api/antrian/v1' });
  await app.ready();
  const token = (await app.inject({ method: 'POST', url: '/api/login', payload: { username: `cs-${suffix}`, pin: PIN } })).json().token;
  const tutup = () => app.inject({ method: 'POST', url: `/api/counters/${counter.id}/close`, headers: { authorization: `Bearer ${token}` }, payload: {} });
  const api = async (method: 'GET' | 'POST', url: string, payload?: object, key = KUNCI) => {
    const r = await app.inject({ method, url: `/api/antrian/v1${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() };
  };
  let n = 0;
  const mulai = async (status: string, demo = false) => {
    const r = await one(
      `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, status, demo)
       VALUES ($1,$2,$3,$4,$5,2000000,'jual',$6,$7) RETURNING id`,
      [`AN/${suffix}/${++n}`, branch.id, counter.id, staff.id, JSON.stringify({ nama: 'PELANGGAN RAHASIA', nik: '3201010101010009', hp: '081234567890' }), status, demo],
    );
    await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [r.id, counter.id]);
    return r.id as string;
  };
  const tunda = () => q(`UPDATE antrian_event SET next_at = now() WHERE branch_id = $1 AND status = 'antre'`, [branch.id]); // skip the wait between tries
  const baris = () => q('SELECT payload->>\'event\' AS event, status, percobaan FROM antrian_event WHERE branch_id = $1 ORDER BY id', [branch.id]);

  // ---- key ----
  assert.equal((await api('GET', '/counters', undefined, 'salah')).status, 401);
  assert.equal((await app.inject({ url: '/api/antrian/v1/events' })).statusCode, 401);

  // ---- still being served: cannot be closed, nothing sent ----
  const a = await mulai('aktif');
  assert.equal((await tutup()).statusCode, 400);
  await catatLayanan('service.started', a);
  await kirimAntrian();
  let c = (await api('GET', `/counters?branch=${kode.toLowerCase()}`)).body.data;
  assert.equal(c.length, 1);
  assert.equal(c[0].status, 'serving');
  assert.equal(c[0].service.id, a);
  assert.equal(c[0].service.result, null);

  // ---- finished: sent once, also when the button is pressed twice at the same moment ----
  await q(`UPDATE transactions SET status = 'lunas' WHERE id = $1`, [a]);
  const dua = await Promise.all([tutup(), tutup()]);
  assert.deepEqual(dua.map((r) => r.statusCode), [200, 200]);
  await kirimAntrian();
  assert.deepEqual(masuk.map((m) => m.body.event), ['service.started', 'service.finished']);
  const f = masuk[1];
  assert.equal(f.auth, `Bearer ${KUNCI}`);
  assert.equal(f.eventId, String(f.body.id));
  assert.equal(f.body.test, false);
  assert.deepEqual(masuk.map((m) => m.body.call_next), [false, true]);
  assert.deepEqual(f.body.branch, { id: branch.id, crm_outlet_id: outlet, code: kode, name: 'Cabang Antrian' });
  assert.deepEqual(f.body.counter, { id: counter.id, name: 'Counter 1', status: 'available', staff: { id: staff.id, crm_cs_id: null, nip: null, name: 'CS UJI', assigned_by: null } });
  assert.equal(f.body.service.result, 'completed');
  assert.ok(f.body.service.finished_at);
  assert.doesNotMatch(JSON.stringify(masuk), /RAHASIA|3201010101010009|081234567890/, 'tanpa data pelanggan');
  c = (await api('GET', `/counters?branch=${kode}`)).body.data;
  assert.deepEqual([c[0].status, c[0].service], ['available', null]);

  // ---- who is on duty: follows the customer tablet, also when another CS takes the counter ----
  const petugas = async () => (await api('GET', `/counters?branch=${kode}`)).body.data[0].staff;
  assert.equal(await petugas(), null, 'belum ada tablet di counter');
  const crmId = Math.floor(Math.random() * 1e9) + 1;
  const cs2 = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role, crm_cs_id) VALUES ($1,'CS DUA',$2,$3,'cs',$4) RETURNING id`, [branch.id, `cs2-${suffix}`, hashPin(PIN), crmId]);
  const demo = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role, demo) VALUES ($1,'CS DEMO',$2,$3,'cs',true) RETURNING id`, [branch.id, `demo-${suffix}`, hashPin(PIN)]);
  const jaga = async (username: string) => {
    const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username, pin: PIN } });
    const p = await app.inject({ method: 'POST', url: '/api/tablet/pair', headers: { authorization: `Bearer ${r.json().token}` }, payload: { counterId: counter.id } });
    assert.equal(p.statusCode, 200, p.body);
    return p.json().displayToken as string;
  };
  await jaga(`cs-${suffix}`);
  assert.deepEqual(await petugas(), { id: staff.id, crm_cs_id: null, nip: null, name: 'CS UJI', assigned_by: 'tablet' });
  await jaga(`cs2-${suffix}`);
  assert.deepEqual(await petugas(), { id: cs2.id, crm_cs_id: crmId, nip: null, name: 'CS DUA', assigned_by: 'tablet' });
  await q('UPDATE staff SET active = false WHERE id = $1', [cs2.id]);
  assert.equal(await petugas(), null, 'akun nonaktif');
  await q('UPDATE staff SET active = true WHERE id = $1', [cs2.id]);
  await jaga(`demo-${suffix}`);
  assert.equal(await petugas(), null, `akun demo ${demo.id}`);
  const tabletCs2 = await jaga(`cs2-${suffix}`);
  await mulai('aktif');
  assert.equal((await petugas()).name, 'CS UJI', 'yang sedang melayani lebih dulu');
  // ganti shift dari tablet: ditolak selama counter masih melayani
  const keluar = () => app.inject({ method: 'POST', url: `/api/display/${tabletCs2}/logout` });
  assert.equal((await keluar()).statusCode, 409);
  await q('UPDATE counters SET active_tx_id = NULL WHERE id = $1', [counter.id]);
  assert.equal((await keluar()).statusCode, 200);
  assert.equal(await petugas(), null, 'tablet sudah keluar');
  assert.equal((await app.inject({ method: 'GET', url: `/api/display/${tabletCs2}/info` })).statusCode, 404);
  assert.equal((await keluar()).statusCode, 404);
  await jaga(`cs2-${suffix}`);

  // ---- counter assignment comes first: by the Head Store, or picked by the CS itself in its console ----
  await q(`INSERT INTO counter_tugas (staff_id, counter_id, oleh) VALUES ($1,$2,'HEAD STORE UJI (Head Store)')`, [staff.id, counter.id]);
  assert.deepEqual(await petugas(), { id: staff.id, crm_cs_id: null, nip: null, name: 'CS UJI', assigned_by: 'headstore' }, 'penugasan di atas tablet CS lain');
  const tokCs2 = (await app.inject({ method: 'POST', url: '/api/login', payload: { username: `cs2-${suffix}`, pin: PIN } })).json().token;
  const pilih = await app.inject({ method: 'PUT', url: '/api/staff/counter', headers: { authorization: `Bearer ${tokCs2}` }, payload: { counterId: counter.id } });
  assert.equal(pilih.statusCode, 200, pilih.body);
  assert.deepEqual(await petugas(), { id: cs2.id, crm_cs_id: crmId, nip: null, name: 'CS DUA', assigned_by: 'cs' }, 'CS memilih counter sendiri');
  await q('DELETE FROM counter_tugas WHERE counter_id = $1', [counter.id]);
  assert.equal((await petugas()).assigned_by, 'tablet');

  // ---- demo account: the real queue does not move ----
  await mulai('batal', true);
  assert.equal((await api('GET', `/counters?branch=${kode}`)).body.data[0].status, 'available');
  await tutup();
  await kirimAntrian();
  assert.equal(masuk.length, 2);

  // ---- receiver down: tried again, delivered once it is back ----
  jawab = 500;
  await mulai('batal');
  await tutup();
  await kirimAntrian();
  assert.deepEqual((await baris()).at(-1), { event: 'service.finished', status: 'antre', percobaan: 1 });
  jawab = 200;
  await tunda();
  await kirimAntrian();
  assert.deepEqual((await baris()).at(-1), { event: 'service.finished', status: 'terkirim', percobaan: 2 });
  assert.equal(masuk.at(-1)!.body.service.result, 'cancelled');
  assert.equal(masuk.at(-1)!.body.id, masuk.at(-2)!.body.id, 'percobaan ulang memakai id yang sama');

  // ---- undelivered, then something newer happened at the counter: only the newer one is sent ----
  jawab = 500;
  await mulai('menunggu_pembayaran');
  await tutup();
  await kirimAntrian();
  jawab = 200;
  await catatLayanan('service.started', await mulai('aktif'));
  await kirimAntrian();
  assert.deepEqual((await baris()).slice(-2).map((r) => r.status), ['dilewati', 'terkirim']);

  // ---- too old: given up instead of calling someone much later ----
  jawab = 500;
  await catatLayanan('service.finished', a);
  await kirimAntrian();
  await q(`UPDATE antrian_event SET created_at = now() - interval '16 minutes', next_at = now() WHERE branch_id = $1 AND status = 'antre'`, [branch.id]);
  const sebelum = masuk.length;
  jawab = 200;
  await kirimAntrian();
  assert.equal(masuk.length, sebelum);
  assert.equal((await baris()).at(-1).status, 'gagal');

  // ---- pull ----
  await new Promise((r) => setTimeout(r, 600));
  const awal = (await api('GET', `/events?branch=${kode}`)).body;
  assert.deepEqual([awal.data, awal.has_more], [[], false]);
  const semua = (await api('GET', `/events?branch=${kode}&after=0`)).body;
  assert.equal(semua.data.length, (await baris()).length);
  assert.equal(semua.last_id, awal.last_id);
  assert.deepEqual(semua.data.map((e: any) => e.delivery.status), ['delivered', 'delivered', 'delivered', 'superseded', 'delivered', 'failed']);
  const hal = (await api('GET', `/events?branch=${kode}&after=0&limit=2`)).body;
  assert.deepEqual([hal.data.length, hal.has_more, hal.last_id], [2, true, semua.data[1].id]);
  assert.deepEqual((await api('GET', `/events?branch=${kode}&after=${awal.last_id}`)).body, { data: [], last_id: awal.last_id, has_more: false });
  assert.equal((await api('GET', '/events?after=abc')).status, 400);
  assert.equal((await api('GET', '/events?branch=tidak-ada')).status, 404);

  // ---- next customer opened while the finished one was never closed: the old ticket ends, nobody is called ----
  const { sign } = await import('./auth.ts');
  const lupa = await mulai('lunas');
  const awalan = masuk.length;
  const buka = () =>
    app.inject({
      method: 'POST',
      url: `/api/counters/${counter.id}/transactions`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        jenis: 'cek',
        ktpRef: `ktp/uji.jpg|${sign('ktp:ktp/uji.jpg')}`,
        customer: { nama: 'PELANGGAN DUA', nik: String(Math.random()).slice(2).padEnd(16, '1').slice(0, 16), hp: '081234567891', tglLahir: '01-02-1990', alamat: 'JL. UJI NO. 1 BANDUNG', agama: 'Islam', kota: 'BANDUNG' },
      },
    });
  const baru = await buka();
  assert.equal(baru.statusCode, 200, baru.body);
  await kirimAntrian();
  assert.deepEqual(
    masuk.slice(awalan).map((m) => [m.body.event, m.body.service.id, m.body.call_next, m.body.counter.status]),
    [
      ['service.finished', lupa, false, 'serving'],
      ['service.started', baru.json().id, false, 'serving'],
    ],
  );
  assert.equal((await buka()).statusCode, 400, 'masih ada transaksi aktif');
  await q(`UPDATE transactions SET status = 'dicek' WHERE id = $1`, [baru.json().id]);
  await tutup();
  await buka();
  await kirimAntrian();
  assert.deepEqual(masuk.slice(awalan + 2).map((m) => [m.body.event, m.body.call_next]), [['service.finished', true], ['service.started', false]], 'counter kosong: tidak ada finished tambahan');

  // ---- sample event for the queue team ----
  const uji = await api('POST', '/test', { counter_id: counter.id });
  assert.equal(uji.status, 200, JSON.stringify(uji.body));
  assert.deepEqual(uji.body.webhook, { configured: true, delivered: true, http_status: 200, error: null });
  assert.deepEqual([masuk.at(-1)!.body.test, masuk.at(-1)!.body.event], [true, 'service.finished']);
  assert.equal((await api('POST', '/test', { counter_id: 'x' })).status, 404);
  jawab = 302;
  assert.equal((await api('POST', '/test', { counter_id: counter.id })).body.webhook.error, 'HTTP 302');
  if (process.env.CETAK) console.log(JSON.stringify([f.body, uji.body, hal, c], null, 2));
});
