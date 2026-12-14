// Dial by ACS (WhatsApp Business API v1.6): request format, answers, and the delivery status.
// The delivery-status test needs a disposable Postgres (TEST_DATABASE_URL, see cek.test.ts).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

let got: { url?: string; auth?: string; body?: any } = {};
let answer: { status: number; body: string } = { status: 200, body: '{"rc":"1","rm":"success"}' };
const srv = http.createServer((req, res) => {
  let s = '';
  req.on('data', (d) => (s += d));
  req.on('end', () => {
    got = { url: req.url, auth: req.headers.authorization, body: JSON.parse(s) };
    res.writeHead(answer.status, { 'content-type': 'application/json' }).end(answer.body);
  });
});
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
Object.assign(process.env, {
  WA_DIAL_URL: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/`,
  WA_DIAL_CLIENT_SID: 'klien',
  WA_DIAL_KEY: '1A2B3C',
  WA_DIAL_PASSWORD: 'rahasia',
  WA_DIAL_HASH: 'SHA-256',
  WA_DIAL_STATUS_TOKEN: 'tok',
  WA_TEMPLATE_HASIL_CEK: '',
  WA_TEMPLATE_LANG: 'id',
});
const { WA_TEMPLATES, waPesan } = await import('@rajaemas/shared');
const { dialStatus, dialStatusSah, sendWhatsApp, waEnabled } = await import('./wa.ts');
const { pool, one, q, applySchema } = await import('./db.ts');
test.after(async () => {
  srv.close();
  await pool.end();
});
const pesan = { kind: 'hasil_cek' as const, params: ['Siti', 'RE/1'], text: '' };

test('Dial: permintaan sesuai dokumentasi v1.6', async () => {
  assert.equal(waEnabled(), true);
  const r = await sendWhatsApp('6281234567890', pesan);
  assert.equal(r.ok, true);
  assert.match(r.refId!, /^[A-Za-z0-9]{1,30}$/);
  assert.equal(got.url, '/waba/v2/message');
  assert.equal(got.auth, crypto.createHash('sha256').update(`${r.refId}1A2B3Crahasia`).digest('hex'));
  assert.deepEqual(got.body, {
    clientSid: 'klien',
    refId: r.refId,
    key: '1A2B3C',
    to: '6281234567890',
    template: { name: 're_hasil_cek', language: 'id', body: { '{{1}}': 'Siti', '{{2}}': 'RE/1' } },
  });
  assert.notEqual((await sendWhatsApp('6281234567890', pesan)).refId, r.refId);
});

test('Dial: kelima template terkirim dengan variabel lengkap dan bersih', async () => {
  const item = { no: 1, nama: 'Cincin', reportUrl: '/laporan/x', awal: { berat: 5, batu: 0, xrf: [], air: [] }, validasi: { berat: 5, batu: 0, xrf: [], air: [] } };
  const tx: any = {
    no: 'RE/2026/00001', jenis: 'jual', status: 'lunas', hargaMurni: 2_000_000, items: [item], beli: [], notaUrl: '/nota/a', hasilUrl: '/hasil/a',
    customer: { nama: 'SITI  \n RAHAYU' }, branch: { nama: 'RAJA EMAS -\tPUSAT', googleReviewUrl: 'https://g.page/r/x/review' },
    bank: { bank: 'BCA', norek: '1234567890', atasNama: 'SITI RAHAYU' },
  };
  for (const kind of Object.keys(WA_TEMPLATES) as (keyof typeof WA_TEMPLATES)[]) {
    const jenis = kind === 'beli_selesai' ? 'beli' : kind === 'hasil_cek' ? 'cek' : 'jual';
    assert.equal((await sendWhatsApp('6281234567890', waPesan(kind, { ...tx, jenis }, 'https://contoh.id'))).ok, true, kind);
    const { name, contoh, body } = WA_TEMPLATES[kind];
    assert.equal(got.body.template.name, name);
    const nomor = [...new Set([...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])))];
    assert.deepEqual(nomor, contoh.map((_, i) => i + 1), `${kind}: variabel berurutan`);
    assert.deepEqual(Object.keys(got.body.template.body), contoh.map((_, i) => `{{${i + 1}}}`), `${kind}: jumlah variabel`);
    for (const v of Object.values<string>(got.body.template.body)) assert.ok(v && !/[\n\t]| {2,}|undefined|NaN/.test(v), `${kind}: "${v}"`);
    assert.doesNotMatch(body, /^\{\{|\}\}$/, `${kind}: tidak diawali atau diakhiri variabel`);
  }
});

test('pesan WhatsApp memuat link setiap dokumen, bukan hanya nota', async () => {
  const { waTautan } = await import('@rajaemas/shared');
  const item = (no: number) => ({ no, nama: 'Cincin', reportUrl: `/laporan/${no}`, awal: { berat: 5, batu: 0, xrf: [], air: [] }, validasi: { berat: 5, batu: 0, xrf: [], air: [] } });
  const tx: any = {
    no: 'RE/2026/00001', jenis: 'jual', status: 'lunas', hargaMurni: 2_000_000, items: [item(1), item(2)], beli: [], notaUrl: '/nota/a', hasilUrl: '/hasil/a',
    customer: { nama: 'SITI' }, branch: { nama: 'PUSAT' }, bank: null,
    documents: [
      { kind: 'kepemilikan', no: 'SKK/2026/00001', url: '/dokumen/k' },
      { kind: 'persetujuan', no: 'SPT/2026/00001', url: '/dokumen/p' },
    ],
  };
  const v = waPesan('dana_terkirim', tx, 'https://contoh.id').params[4];
  assert.equal(
    v,
    'Nota: https://contoh.id/nota/a · Laporan uji XRF item 1 (PDF): https://contoh.id/api/public/laporan/1/pdf · Laporan uji XRF item 2 (PDF): https://contoh.id/api/public/laporan/2/pdf · ' +
      'Surat kepemilikan SKK/2026/00001: https://contoh.id/dokumen/k · Surat persetujuan SPT/2026/00001: https://contoh.id/dokumen/p',
  );
  assert.match(waPesan('hasil_cek', { ...tx, jenis: 'cek', documents: [] }, 'https://contoh.id').params[4], /^Hasil lengkap: https:\/\/contoh\.id\/hasil\/a · Laporan uji XRF item 1/);
  // many items: stays short enough for the template, the nota link lists the rest
  const banyak = waTautan({ ...tx, items: Array.from({ length: 30 }, (_, i) => item(i + 1)) }, 'https://contoh.id');
  assert.ok(banyak.length <= 640, String(banyak.length));
  assert.match(banyak, /^Nota: .* · \d+ dokumen lain ada di link nota$/);
});

test('Dial: hanya rc 1 yang dianggap diterima', async () => {
  for (const a of [{ status: 200, body: '{"rc":"4","rm":"template not found"}' }, { status: 200, body: '{}' }, { status: 502, body: 'x' }]) {
    answer = a;
    const r = await sendWhatsApp('6281234567890', pesan);
    assert.equal(r.ok, false);
    if (a.body.includes('template')) assert.match(r.error!, /template not found/);
  }
});

test('Dial: token alamat status', () => {
  assert.equal(dialStatusSah('tok'), true);
  assert.equal(dialStatusSah('salah'), false);
});

test('Dial: gagal kirim membatalkan tanda terkirim', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async () => {
  await applySchema();
  const b = await one<any>(`INSERT INTO branches (kode, nama) VALUES ($1, 'WA') RETURNING id`, [crypto.randomUUID()]);
  const c = await one<any>(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'C', $2, $3) RETURNING id`, [b!.id, crypto.randomUUID(), crypto.randomUUID()]);
  const st = await one<any>(`INSERT INTO staff (branch_id, username, nama, pin_hash) VALUES ($1, $2, 'CS', 'x') RETURNING id`, [b!.id, crypto.randomUUID()]);
  const t = await one<any>(
    `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, wa_sent_at) VALUES ($1, $2, $3, $4, '{}', 1, now()) RETURNING id`,
    [`WA/${crypto.randomUUID()}`, b!.id, c!.id, st!.id],
  );
  const ref = () => `RE${crypto.randomBytes(13).toString('hex')}`;
  const kirim = (refId: string) => q(`INSERT INTO audit_log (tx_id, actor, action, data) VALUES ($1, 'x', 'tx.whatsapp', $2)`, [t!.id, JSON.stringify({ to: '62', kind: 'hasil_cek', refId })]);
  const sent = async () => (await one<any>('SELECT wa_sent_at FROM transactions WHERE id = $1', [t!.id]))!.wa_sent_at;
  const [lama, baru] = [ref(), ref()];
  await kirim(lama);
  await kirim(baru);
  assert.equal(await dialStatus({ status: '2', refId: baru }), null);
  assert.equal(await dialStatus({ status: '5', refId: ref() }), null);
  assert.equal(await dialStatus({ status: '5', refId: lama }), c!.id); // a newer one went out: still sent
  assert.ok(await sent());
  assert.equal(await dialStatus({ status: '5', refId: ` ${baru}` }), c!.id);
  assert.equal(await sent(), null);
  assert.equal(await dialStatus({ status: '5', refId: baru }), null); // repeated call: logged once
});
