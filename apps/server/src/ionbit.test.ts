// Returning customers from the old CRM (IONBIT), against a stand-in CRM server: matched by NIK (searched by name)
// or by the exact phone number, never by name alone.
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const ORANG = [
  { id: 1, name: 'Siti Aminah', phone: '6281234567890', is_google_maps_reviewed: true, nik: '3201010101010001', transactions_summary: { count: 4, last_date: '2025-06-01' } },
  { id: 2, name: 'SITI AMINAH', phone: '081299998888', is_google_maps_reviewed: false, nik: '3201010101010002', transactions_summary: { count: 1, last_date: null } },
  { id: 3, name: 'Budi', phone: '081377776666', is_google_maps_reviewed: false, nik: '3201010101010003', transactions_summary: { count: 2, last_date: null } },
];

test('pelanggan lama IONBIT: cocok lewat NIK atau No. HP persis', async (t) => {
  let permintaan = 0;
  const srv = http.createServer((req, res) => {
    permintaan++;
    const u = new URL(req.url!, 'http://x');
    res.setHeader('content-type', 'application/json');
    if (req.headers['x-api-key'] !== 'kunci') return res.end(JSON.stringify({ success: false, message: 'no' }));
    const m = /^\/api\/v1\/customers\/(\d+)$/.exec(u.pathname);
    if (m) return res.end(JSON.stringify({ success: true, data: ORANG.find((o) => o.id === Number(m[1])) }));
    const s = (u.searchParams.get('search') ?? '').toLowerCase();
    const data = ORANG.filter((o) => o.name.toLowerCase().includes(s) || o.phone.includes(s)).map(({ nik, transactions_summary, ...r }) => r);
    res.end(JSON.stringify({ success: true, data, meta: { current_page: 1, last_page: 1, total: data.length } }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  process.env.CRM_API_URL = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  process.env.CRM_API_KEY = 'kunci';
  const { cariPelangganIonbit, hpNasional } = await import('./ionbitpelanggan.ts');

  assert.equal(hpNasional('+62 812-3456'), '8123456');
  // same name, the NIK decides
  const a = await cariPelangganIonbit({ nik: '3201010101010002', nama: 'Siti  Aminah' });
  assert.deepEqual(a && { id: a.id, hp: a.hp, ulasan: a.sudahUlasan, cocok: a.cocok }, { id: 2, hp: '081299998888', ulasan: false, cocok: 'nik' });
  // name alone is not enough
  assert.equal(await cariPelangganIonbit({ nik: '3201010101019999', nama: 'Siti Aminah' }), null);
  // a typed number in another form (0812… vs 62812…)
  const b = await cariPelangganIonbit({ hp: '0812-3456-7890' });
  assert.deepEqual(b && { id: b.id, ulasan: b.sudahUlasan, transaksi: b.transaksi, cocok: b.cocok }, { id: 1, ulasan: true, transaksi: 4, cocok: 'hp' });
  // the number belongs to someone with another NIK (family phone): not this person
  assert.equal(await cariPelangganIonbit({ nik: '3201010101010009', nama: 'Rina', hp: '081377776666' }), null);
  // asked again: from memory
  const n = permintaan;
  await cariPelangganIonbit({ hp: '0812-3456-7890' });
  assert.equal(permintaan, n);
});
