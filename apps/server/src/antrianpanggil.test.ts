// Queue machine calls a ticket to a counter; it shows on that counter's CS console. Needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const PIN = '123456';
const KUNCI = 'kunci-antrian-uji';
// env.ts is read once, at the first import: set everything before any test imports a module.
process.env.DATABASE_URL = TEST_DATABASE_URL ?? '';
process.env.APP_SECRET = 'test-secret';
process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
for (const k of ['WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'IDV_API_KEY', 'BANK_API_CO_ID_KEY', 'EZMETERAI_API_KEY', 'ANTRIAN_WEBHOOK_URL']) process.env[k] = '';
process.env.ANTRIAN_API_KEY = KUNCI;

// One pool for the whole file: closed once, after the last test.
test.after(async () => {
  if (TEST_DATABASE_URL) await (await import('./db.ts')).pool.end();
});

test('nomor antrian yang diketik dirapikan', async () => {
  const { rapikanTiket } = await import('./antrian.ts');
  for (const [dari, ke] of [
    [' a012 ', 'A012'],
    ['A-012', 'A-012'],
    ['a 012', 'A012'],
    ['PST/A012', 'PST/A012'],
    ['https://antrian.example/t?ticket=b007', null],
    ['', null],
    ['<script>', null],
    ['X'.repeat(40), null],
  ] as const)
    assert.equal(rapikanTiket(dari), ke, dari);
});

test('panggilan antrian ke counter: API, pindai, layani', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, q } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { antrianRoutes, catatLayanan, layaniPanggilan, onPanggilan, panggilanCounter } = await import('./antrian.ts');
  const { routes } = await import('./routes.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  await applySchema();

  const suffix = randomUUID().slice(0, 8);
  const kode = `AP-${suffix}`;
  const outlet = Math.floor(Math.random() * 1e9) + 1;
  const branch = await one(`INSERT INTO branches (kode, nama, harga_murni, crm_outlet_id) VALUES ($1, 'Cabang Panggil', 2000000, $2) RETURNING id`, [kode, outlet]);
  const counter = async (nama: string) => (await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, $2, $3, $4) RETURNING id`, [branch.id, nama, randomUUID(), randomUUID()])).id as string;
  const c2 = await counter('Counter 2');
  const c12 = await counter('Counter 12');
  const staff = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,'CS UJI',$2,$3,'cs') RETURNING id`, [branch.id, `cs-${suffix}`, hashPin(PIN)]);
  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
  });
  await app.register(websocket);
  await app.register(routes);
  await app.register(antrianRoutes, { prefix: '/api/antrian/v1' });
  await app.ready();

  // What the console receives (replaces the realtime hook).
  const layar: { counterId: string; call: any }[] = [];
  onPanggilan((counterId, call) => layar.push({ counterId, call }));
  const terakhir = (cid: string) => layar.filter((x) => x.counterId === cid).at(-1)?.call;

  const api = async (method: 'POST' | 'DELETE', url: string, payload?: object, key = KUNCI) => {
    const r = await app.inject({ method, url: `/api/antrian/v1${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() };
  };

  // ---- key and input ----
  assert.equal((await api('POST', '/calls', { branch: kode, counter: 2, ticket: 'A1' }, 'salah')).status, 401);
  assert.equal((await api('POST', '/calls', { branch: kode, counter: 2 })).body.error.code, 'bad_request');
  assert.equal((await api('POST', '/calls', { ticket: 'A1' })).status, 400);
  assert.equal((await api('POST', '/calls', { branch: 'TIDAK-ADA', counter: 2, ticket: 'A1' })).body.error.code, 'branch_not_found');
  const salah = await api('POST', '/calls', { branch: kode, counter: 9, ticket: 'A1' });
  assert.equal(salah.status, 404);
  assert.equal(salah.body.error.code, 'counter_not_found');
  assert.equal((await api('POST', '/calls', { branch: kode, counter: 2, ticket: 'A1', called_at: 'kemarin' })).status, 400);
  assert.equal(layar.length, 0);

  // ---- "loket 2" of a branch → Counter 2, not Counter 12 ----
  const r1 = await api('POST', '/calls', { branch: kode.toLowerCase(), counter: 2, ticket: 'a012', service: 'Jual emas' });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.deepEqual([r1.body.call.ticket, r1.body.call.status, r1.body.call.recalls, r1.body.call.service], ['A012', 'called', 0, 'Jual emas']);
  assert.deepEqual([r1.body.counter.id, r1.body.counter.name, r1.body.branch.code], [c2, 'Counter 2', kode]);
  assert.equal(terakhir(c2).ticket, 'A012');
  assert.equal(terakhir(c12), undefined);
  assert.equal((await api('POST', '/calls', { crm_outlet_id: outlet, counter: '12', ticket: 'A013' })).body.counter.id, c12);
  assert.equal((await api('POST', '/calls', { branch: kode, counter: 'counter 12', ticket: 'A013' })).body.counter.id, c12);
  assert.equal((await api('POST', '/calls', { counter_id: c12, ticket: 'A013' })).body.call.recalls, 2);

  // Called again: same call, newer time. Another ticket: the waiting one is superseded.
  const r2 = await api('POST', '/calls', { branch: kode, counter: '02', ticket: 'A012' });
  assert.equal(r2.body.call.id, r1.body.call.id);
  assert.equal(r2.body.call.recalls, 1);
  const r3 = await api('POST', '/calls', { counter_id: c2, ticket: 'A014' });
  assert.notEqual(r3.body.call.id, r1.body.call.id);
  assert.equal((await one('SELECT status FROM antrian_panggilan WHERE id = $1', [r1.body.call.id])).status, 'diganti');
  assert.equal((await panggilanCounter(c2))?.ticket, 'A014');

  // ---- cancelled by the queue machine ----
  const batal = await api('DELETE', `/calls/${r3.body.call.id}`);
  assert.equal(batal.body.call.status, 'cancelled');
  assert.equal(terakhir(c2), null, 'konsol tidak lagi menampilkan panggilan');
  assert.equal((await api('DELETE', `/calls/${r3.body.call.id}`)).status, 409);
  assert.equal((await api('DELETE', `/calls/${randomUUID()}`)).status, 404);

  // ---- CS types the number (queue machine not connected); dismisses it ----
  const token = (await app.inject({ method: 'POST', url: '/api/login', payload: { username: `cs-${suffix}`, pin: PIN } })).json().token;
  const cs = (url: string, payload: object) => app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload });
  assert.equal((await cs(`/api/counters/${c2}/antrian`, { ticket: '???' })).statusCode, 400);
  const ketik = (await cs(`/api/counters/${c2}/antrian`, { ticket: ' b 007 ' })).json();
  assert.deepEqual([ketik.call.ticket, ketik.call.source, ketik.call.status], ['B007', 'manual', 'dipanggil']);
  assert.equal((await cs(`/api/counters/${c2}/antrian/${ketik.call.id}/abaikan`, {})).statusCode, 200);
  assert.equal(await panggilanCounter(c2), null);
  assert.equal((await cs(`/api/counters/${c2}/antrian/${ketik.call.id}/abaikan`, {})).statusCode, 400);
  const lain = await one(`INSERT INTO branches (kode, nama) VALUES ($1, 'Cabang Lain') RETURNING id`, [`APX-${suffix}`]);
  const cLain = (await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 2', $2, $3) RETURNING id`, [lain.id, randomUUID(), randomUUID()])).id;
  assert.equal((await cs(`/api/counters/${cLain}/antrian`, { ticket: 'B008' })).statusCode, 404, 'counter cabang lain');

  // ---- the transaction serves the call; its ticket goes to the queue machine ----
  const call = (await api('POST', '/calls', { branch: kode, counter: 2, ticket: 'A020' })).body.call;
  const tx = await one(
    `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, status) VALUES ($1,$2,$3,$4,'{}',2000000,'jual','aktif') RETURNING id`,
    [`AP/${suffix}`, branch.id, c2, staff.id],
  );
  await q('UPDATE counters SET active_tx_id = $1 WHERE id = $2', [tx.id, c2]);
  await layaniPanggilan(c2, tx.id);
  await catatLayanan('service.started', tx.id);
  const now = await panggilanCounter(c2);
  assert.deepEqual([now?.ticket, now?.status, now?.txId], ['A020', 'dilayani', tx.id]);
  assert.equal(terakhir(c2).status, 'dilayani');
  const ev = await one(`SELECT payload FROM antrian_event WHERE counter_id = $1 ORDER BY id DESC LIMIT 1`, [c2]);
  assert.deepEqual([ev.payload.event, ev.payload.service.ticket], ['service.started', 'A020']);
  assert.equal((await api('DELETE', `/calls/${call.id}`)).body.error.code, 'call_closed');

  // A new call while serving waits for the next transaction; the counter's /counters entry carries the ticket.
  await api('POST', '/calls', { branch: kode, counter: 2, ticket: 'A021' });
  assert.equal((await panggilanCounter(c2))?.ticket, 'A021');
  const daftar = (await app.inject({ url: `/api/antrian/v1/counters?branch=${kode}`, headers: { authorization: `Bearer ${KUNCI}` } })).json();
  assert.equal(daftar.data.find((c: any) => c.id === c2).service.ticket, 'A020');

  // Counter freed: the served call is no longer shown, the waiting one still is.
  await q('UPDATE counters SET active_tx_id = NULL WHERE id = $1', [c2]);
  assert.equal((await panggilanCounter(c2))?.ticket, 'A021');
  await q(`UPDATE antrian_panggilan SET called_at = now() - interval '16 minutes' WHERE counter_id = $1`, [c2]);
  assert.equal(await panggilanCounter(c2), null, 'kedaluwarsa setelah 15 menit');
});

test('jenis layanan tiket dibaca dari service_type atau nama layanan', async () => {
  const { jenisLayanan, layananBuybackLm } = await import('./antrian.ts');
  assert.equal(jenisLayanan('beli', 'Jual emas'), 'beli', 'service_type menang');
  assert.equal(jenisLayanan(null, 'Jual emas'), 'jual');
  assert.equal(jenisLayanan('', 'Penjualan / Buyback'), 'jual');
  assert.equal(jenisLayanan(undefined, 'Beli Logam Mulia'), 'beli');
  assert.equal(jenisLayanan(undefined, 'Cek emas'), 'cek');
  assert.equal(jenisLayanan(undefined, 'Tanya harga'), null);
  assert.equal(jenisLayanan('tukar', null), null);
  assert.equal(jenisLayanan('buyback_lm', null), 'jual');
  assert.equal(jenisLayanan('jual_perhiasan', null), 'jual');
  // which jual
  assert.equal(layananBuybackLm('buyback_lm', 'Jual Perhiasan'), true, 'service_type menang');
  assert.equal(layananBuybackLm('jual_perhiasan', null), false);
  assert.equal(layananBuybackLm(null, 'Buyback LM'), true);
  assert.equal(layananBuybackLm('jual', 'Jual Logam Mulia'), true);
  assert.equal(layananBuybackLm(null, 'Jual Perhiasan'), false);
  assert.equal(layananBuybackLm(null, 'Jual Perhiasan / LM'), null, 'dua-duanya: CS yang memilih');
  assert.equal(layananBuybackLm(null, 'Jual emas'), null);
  assert.equal(layananBuybackLm(null, 'Beli Logam Mulia'), null, 'pelanggan membeli');
});

test('Mulai layanan di antrian membuka formulir KTP; jenis tiket ikut', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { antrianRoutes, panggilanCounter } = await import('./antrian.ts');
  const { routes } = await import('./routes.ts');
  const Fastify = (await import('fastify')).default;
  const websocket = (await import('@fastify/websocket')).default;
  await applySchema();

  const suffix = randomUUID().slice(0, 8);
  const kode = `AM-${suffix}`;
  const branch = await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1, 'Cabang Mulai', 2000000) RETURNING id`, [kode]);
  const c1 = (await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [branch.id, randomUUID(), randomUUID()])).id;
  await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,'CS MULAI',$2,$3,'cs') RETURNING id`, [branch.id, `csm-${suffix}`, hashPin(PIN)]);
  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
  });
  await app.register(websocket);
  await app.register(routes);
  await app.register(antrianRoutes, { prefix: '/api/antrian/v1' });
  await app.ready();
  const api = async (url: string, payload: object = {}) => {
    const r = await app.inject({ method: 'POST', url: `/api/antrian/v1${url}`, headers: { authorization: `Bearer ${KUNCI}` }, payload });
    return { status: r.statusCode, body: r.json() };
  };
  const token = (await app.inject({ method: 'POST', url: '/api/login', payload: { username: `csm-${suffix}`, pin: PIN } })).json().token;
  const cs = (url: string, payload: object) => app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload });
  const terkunci = async () => {
    const ktp = (await cs(`/api/counters/${c1}/ktp`, {})).json().error ?? '';
    const tx = (await cs(`/api/counters/${c1}/transactions`, { customer: { nama: 'X', nik: '', hp: '' }, jenis: 'jual' })).json().error ?? '';
    return [/belum dimulai/.test(ktp), /belum dimulai/.test(tx)];
  };

  // Branch whose queue machine never sent a start: a call does not lock anything (rollout).
  const a = (await api('/calls', { branch: kode, counter: 1, ticket: 'A001', service: 'Beli emas' })).body.call;
  assert.deepEqual([a.service_type, a.started_at], ['beli', null]);
  const p = await panggilanCounter(c1);
  assert.deepEqual([p?.jenis, p?.menungguMulai], ['beli', false]);
  assert.deepEqual(await terkunci(), [false, false]);

  // Started: started_at filled, twice is fine, a closed call is 409.
  const s1 = await api(`/calls/${a.id}/start`);
  assert.equal(s1.status, 200);
  assert.ok(s1.body.call.started_at);
  assert.equal((await api(`/calls/${a.id}/start`)).body.call.started_at, s1.body.call.started_at);
  assert.equal((await api(`/calls/${randomUUID()}/start`)).status, 404);

  // From now on this branch uses "Mulai layanan": the next call locks the form until it is started.
  const b = (await api('/calls', { counter_id: c1, ticket: 'A002', service_type: 'cek' })).body.call;
  assert.equal(b.service_type, 'cek');
  assert.equal((await panggilanCounter(c1))?.menungguMulai, true);
  assert.deepEqual(await terkunci(), [true, true]);
  assert.equal((await api('/calls', { counter_id: c1, ticket: 'A002', service_type: 'emas' })).status, 400);
  // started=true on the same ticket is the start, not a recall
  const b2 = (await api('/calls', { counter_id: c1, ticket: 'A002', started: true })).body.call;
  assert.deepEqual([b2.id, b2.recalls, b2.service_type, !!b2.started_at], [b.id, 0, 'cek', true]);
  assert.deepEqual(await terkunci(), [false, false]);
  // jual_perhiasan / buyback_lm: service_type stays jual, service_subtype tells them apart; a recall keeps it
  const lm = (await api('/calls', { counter_id: c1, ticket: 'A010', service_type: 'buyback_lm' })).body.call;
  assert.deepEqual([lm.service_type, lm.service_subtype, (await panggilanCounter(c1))?.buybackLm], ['jual', 'buyback_lm', true]);
  assert.equal((await api('/calls', { counter_id: c1, ticket: 'A010' })).body.call.service_subtype, 'buyback_lm');
  assert.equal((await api('/calls', { counter_id: c1, ticket: 'A010', service_type: 'jual_perhiasan' })).body.call.service_subtype, 'jual_perhiasan');
  const ganti = (await api('/calls', { counter_id: c1, ticket: 'A010', service_type: 'beli' })).body.call;
  assert.deepEqual([ganti.service_type, ganti.service_subtype], ['beli', null]);

  // A number typed by CS never locks; nor does a dismissed call.
  const c = (await api('/calls', { counter_id: c1, ticket: 'A003' })).body.call;
  assert.deepEqual(await terkunci(), [true, true]);
  assert.equal((await cs(`/api/counters/${c1}/antrian/${c.id}/abaikan`, {})).statusCode, 200);
  assert.deepEqual(await terkunci(), [false, false]);
  await cs(`/api/counters/${c1}/antrian`, { ticket: 'B001' });
  assert.deepEqual(await terkunci(), [false, false]);
  assert.equal((await api(`/calls/${c.id}/start`)).body.error.code, 'call_closed');
});

test('mesin antrian memeriksa username + PIN petugas', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { antrianRoutes } = await import('./antrian.ts');
  const Fastify = (await import('fastify')).default;
  await applySchema();

  const suffix = randomUUID().slice(0, 8);
  const kode = `AV-${suffix}`;
  const outlet = Math.floor(Math.random() * 1e9) + 1;
  const cabang = async (k: string, o: number | null) => (await one(`INSERT INTO branches (kode, nama, harga_murni, crm_outlet_id) VALUES ($1, 'Cabang Verifikasi', 2000000, $2) RETURNING id`, [k, o])).id;
  const b1 = await cabang(kode, outlet);
  await cabang(`AW-${suffix}`, null);
  const akun = (u: string, role: string, active = true) =>
    one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role, active) VALUES ($1,'PETUGAS UJI',$2,$3,$4,$5) RETURNING id`, [b1, u, hashPin(PIN), role, active]);
  const cs = await akun(`csv-${suffix}`, 'cs');
  await akun(`off-${suffix}`, 'cs', false);
  await akun(`kunci-${suffix}`, 'cs');

  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
  });
  await app.register(antrianRoutes, { prefix: '/api/antrian/v1' });
  const verify = (payload: object, key = KUNCI) =>
    app.inject({ method: 'POST', url: '/api/antrian/v1/staff/verify', headers: { authorization: `Bearer ${key}` }, payload });

  assert.equal((await verify({ username: `csv-${suffix}`, pin: PIN }, 'salah')).statusCode, 401, 'tanpa kunci API');
  const ok = await verify({ username: `CSV-${suffix} `, pin: PIN, branch: kode });
  assert.equal(ok.statusCode, 200);
  const j = ok.json();
  assert.equal(j.valid, true);
  assert.equal(j.staff.id, cs.id);
  assert.equal(j.staff.role, 'cs');
  assert.equal(j.branch.code, kode);
  assert.equal(j.branch.crm_outlet_id, outlet);
  assert.ok(!JSON.stringify(j).includes('pin'), 'PIN / hash tidak pernah dikirim');
  assert.equal((await verify({ username: `csv-${suffix}`, pin: PIN, crm_outlet_id: outlet })).statusCode, 200);

  const salah = await verify({ username: `csv-${suffix}`, pin: '000000' });
  assert.equal(salah.statusCode, 401);
  assert.equal(salah.json().error.code, 'invalid_credentials');
  assert.equal((await verify({ username: `tidakada-${suffix}`, pin: PIN })).json().error.code, 'invalid_credentials', 'akun tak dikenal = jawaban yang sama');
  assert.equal((await verify({ username: `off-${suffix}`, pin: PIN })).json().error.code, 'account_inactive');
  assert.equal((await verify({ username: `csv-${suffix}`, pin: PIN, branch: `AW-${suffix}` })).json().error.code, 'wrong_branch');
  assert.equal((await verify({ username: `csv-${suffix}`, pin: PIN, branch: 'TIDAK-ADA' })).json().error.code, 'branch_not_found');
  assert.equal((await verify({ username: '', pin: '' })).statusCode, 400);

  // 8 wrong PINs lock the account, even for the right PIN afterwards
  for (let i = 0; i < 8; i++) await verify({ username: `kunci-${suffix}`, pin: '999999' });
  const terkunci = await verify({ username: `kunci-${suffix}`, pin: PIN });
  assert.equal(terkunci.statusCode, 429);
  assert.equal(terkunci.json().error.code, 'too_many_attempts');
});

test('tiket yang dibatalkan hilang dari konsol CS walau pesan Redis-nya hilang', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async () => {
  const { applySchema, one, q } = await import('./db.ts');
  const { panggil } = await import('./antrian.ts');
  const { room, selaraskanPanggilan } = await import('./realtime.ts');
  const { EventEmitter } = await import('node:events');
  await applySchema();
  const sfx = randomUUID().slice(0, 8);
  const b = await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1, 'Cabang Selaras', 2000000) RETURNING id`, [`SL-${sfx}`]);
  const cid = (await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [b.id, randomUUID(), randomUUID()])).id as string;
  // a CS console on this process (fake socket)
  const ws: any = new EventEmitter();
  ws.OPEN = 1;
  ws.readyState = 1;
  ws.sent = [] as any[];
  ws.send = (m: string) => ws.sent.push(JSON.parse(m));
  const klien = { ws, kind: 'staff', sending: new Map(), cams: null, biner: false } as any;
  room(cid).clients.add(klien);
  const panggilan = () => ws.sent.filter((m: any) => m.type === 'antrian_call');

  const p = await panggil(cid, 'A7', { source: 'api' });
  ws.sent.length = 0;
  await selaraskanPanggilan();
  assert.equal(panggilan().at(-1)?.call?.ticket, 'A7', 'tiket tampil');
  // cancelled on another process whose Redis message never arrived: only the database knows
  await q(`UPDATE antrian_panggilan SET status = 'batal' WHERE id = $1`, [p!.id]);
  await selaraskanPanggilan();
  assert.equal(panggilan().at(-1)?.call, null, 'tiket batal hilang dari konsol');
  const n = panggilan().length;
  await selaraskanPanggilan();
  assert.equal(panggilan().length, n, 'tidak dikirim ulang bila tidak berubah');
  room(cid).clients.delete(klien);
});
