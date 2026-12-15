// Rekonsiliasi bank: reading statement files of several banks, and matching movements to payments.
// The API part needs TEST_DATABASE_URL (see cek.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const PIN = '123456';
process.env.DATABASE_URL = TEST_DATABASE_URL ?? 'postgres://x@127.0.0.1:1/x';
process.env.APP_SECRET = 'test-secret';
process.env.STORAGE_DIR = `${tmpdir()}/rajaemas-test-${randomUUID()}`;
for (const k of ['WA_DIAL_URL', 'WA_DIAL_PASSWORD', 'WA_WEBHOOK_URL', 'AI_API_KEY', 'API_CO_ID_KEY', 'IDV_API_KEY', 'BANK_API_CO_ID_KEY', 'EZMETERAI_API_KEY', 'ANTRIAN_WEBHOOK_URL']) process.env[k] = '';

const dataUrl = (s: string | Buffer, mime = 'text/csv') => `data:${mime};base64,${Buffer.from(s).toString('base64')}`;

test('membaca file mutasi berbagai bank (tanpa database)', async () => {
  const { angka, tanggal, bacaMutasi, kunciMutasi, skor } = await import('./rekonsiliasi.ts');
  assert.deepEqual(angka('1.250.000,00'), { n: 1250000, tanda: null });
  assert.deepEqual(angka('1,250,000.00 DB'), { n: 1250000, tanda: 'keluar' });
  assert.deepEqual(angka('2,500,000.00 CR'), { n: 2500000, tanda: 'masuk' });
  assert.deepEqual(angka('-750.000'), { n: 750000, tanda: 'keluar' });
  assert.deepEqual(angka('(6.500)'), { n: 6500, tanda: 'keluar' });
  assert.deepEqual(angka('Rp 15.000'), { n: 15000, tanda: null });
  assert.equal(angka('PEND'), null);
  assert.equal(tanggal('15/12/2026', 2026), '2026-12-15');
  assert.equal(tanggal("15/12", 2026), '2026-12-15');
  assert.equal(tanggal('2026-12-01 10:22:01', 2026), '2026-12-01');
  assert.equal(tanggal('03-Des-26', 2026), '2026-12-03');
  assert.equal(tanggal('PEND', 2026), null);

  // KlikBCA Bisnis: title lines, one amount column with DB/CR, pending rows
  const bca = [
    'Informasi Rekening - Mutasi Rekening',
    'No. rekening : 1234567890',
    '',
    'Tanggal Transaksi,Keterangan,Cabang,Jumlah,Saldo',
    "'15/12,TRSF E-BANKING DB 1512/FTSCY/WS95051 2500000.00 SITI AMINAH,0000,\"2,500,000.00 DB\",\"97,500,000.00\"",
    "'15/12,BIAYA ADM,0000,\"6,500.00 DB\",\"97,493,500.00\"",
    "'16/12,TRSF E-BANKING CR 1612 BUDI SANTOSO,0000,\"4,000,000.00 CR\",\"101,493,500.00\"",
    'PEND,TRSF E-BANKING DB,0000,"1,000.00 DB",',
    'Saldo Awal,,,,"100,000,000.00"',
  ].join('\n');
  const a = await bacaMutasi(Buffer.from(bca), 2026);
  assert.equal(a.rows.length, 3);
  assert.equal(a.dilewati, 2);
  assert.deepEqual(a.rows[0], { tanggal: '2026-12-15', keterangan: 'TRSF E-BANKING DB 1512/FTSCY/WS95051 2500000.00 SITI AMINAH', arah: 'keluar', jumlah: 2500000, saldo: 97500000 });
  assert.equal(a.rows[2].arah, 'masuk');

  // separate debit / credit columns, semicolons, Indonesian numbers (Mandiri, BRI style)
  const mandiri = 'Tanggal;Keterangan;Debet;Kredit;Saldo\n15/12/2026;TRANSFER KE 0012345678 SITI AMINAH;2.500.000,00;0,00;97.500.000,00\n16/12/2026;SETORAN TUNAI;0,00;10.000.000,00;107.500.000,00\n';
  const b = await bacaMutasi(Buffer.from(mandiri), 2026);
  assert.deepEqual(b.rows.map((r) => [r.arah, r.jumlah]), [['keluar', 2500000], ['masuk', 10000000]]);

  // Excel export
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Mutasi');
  ws.addRow(['Laporan mutasi']);
  ws.addRow(['Tanggal', 'Uraian Transaksi', 'Debit', 'Kredit', 'Saldo']);
  ws.addRow([new Date(Date.UTC(2026, 11, 15)), 'TRF SITI AMINAH', 2500000, 0, 97500000]);
  const c = await bacaMutasi(Buffer.from(await wb.xlsx.writeBuffer()), 2026);
  assert.deepEqual(c.rows, [{ tanggal: '2026-12-15', keterangan: 'TRF SITI AMINAH', arah: 'keluar', jumlah: 2500000, saldo: 97500000 }]);

  await assert.rejects(bacaMutasi(Buffer.from('a,b,c\n1,2,3\n'), 2026), /Kolom tanggal/);

  // two equal transfers on one day stay two rows; importing again gives the same keys
  const dua = [a.rows[0], a.rows[0]];
  const k = kunciMutasi('BCA 123', dua);
  assert.notEqual(k[0], k[1]);
  assert.deepEqual(kunciMutasi('bca 123', dua), k);

  // name and account number in the description count; days apart count against
  assert.ok(skor('TRSF SITI AMINAH', { nama: 'SITI AMINAH', atasNama: null, norek: null, selisihHari: 0 }) > skor('TRSF BUDI', { nama: 'SITI AMINAH', atasNama: null, norek: null, selisihHari: 0 }));
  assert.equal(skor('TRANSFER KE 0012345678', { nama: null, atasNama: null, norek: '0012345678', selisihHari: 1 }), 24);
});

test('rekonsiliasi bank lewat API', { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' }, async (t) => {
  const { applySchema, one, pool } = await import('./db.ts');
  const { hashPin } = await import('./auth.ts');
  const { routes } = await import('./routes.ts');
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
  await app.ready();

  const x = randomUUID().slice(0, 8);
  const b = await one(`INSERT INTO branches (kode, nama, harga_murni) VALUES ($1, $2, 2000000) RETURNING id`, [`RK-${x}`, `Cabang Rekon ${x}`]);
  const c = await one(`INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1, 'Counter 1', $2, $3) RETURNING id`, [b.id, randomUUID(), randomUUID()]);
  const cs = await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1, 'CS', $2, 'x', 'cs') RETURNING id`, [b.id, `cs-rk-${x}`]);
  const akun = async (u: string, role: string) => {
    await one(`INSERT INTO staff (branch_id, nama, username, pin_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [b.id, u.toUpperCase(), u, hashPin(PIN), role]);
    return (await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, pin: PIN } })).json().token as string;
  };
  const fin = await akun(`fin-rk-${x}`, 'finance');
  const hs = await akun(`hs-rk-${x}`, 'headstore');
  // unique amounts for this run, so other tests' payments never match
  const dasar = 7_000_000 + Math.floor(Math.random() * 900_000) * 10;
  const tx = async (no: string, jenis: 'jual' | 'beli', total: number, nama: string, metode = 'transfer', hariLalu = 0) =>
    (
      await one(
        `INSERT INTO transactions (no, branch_id, counter_id, staff_id, customer, harga_murni, jenis, step, status, total, bank, pembayaran, paid_at)
         VALUES ($1,$2,$3,$4,$5,2000000,$6,'selesai','lunas',$7,$8,$9, now() - ($10 || ' days')::interval) RETURNING id`,
        [
          `RK/${no}/${x}`, b.id, c.id, cs.id, JSON.stringify({ nama }), jenis, total,
          jenis === 'jual' ? JSON.stringify({ bank: 'BCA', norek: '0012345678', atasNama: nama }) : null,
          JSON.stringify({ metode }), String(hariLalu),
        ],
      )
    ).id as string;
  const siti = await tx('1', 'jual', dasar, 'SITI AMINAH');
  const dewi = await tx('2', 'jual', dasar + 10, 'DEWI LESTARI');
  const andi = await tx('3', 'jual', dasar + 10, 'ANDI WIJAYA'); // same amount as Dewi: told apart by name
  const tunai = await tx('4', 'jual', dasar + 20, 'TUNAI SAJA', 'tunai'); // cash never matches a bank movement
  const beli = await tx('5', 'beli', dasar + 30, 'BUDI SANTOSO');
  const tanpa = await tx('6', 'jual', dasar + 40, 'RINA WATI'); // paid, but not in the statement
  const ganda1 = await tx('7', 'jual', dasar + 50, 'JOKO');
  const ganda2 = await tx('8', 'jual', dasar + 50, 'JOKO'); // a tie: left for finance

  const hari = new Date().toLocaleDateString('en-GB', { timeZone: 'Asia/Jakarta' }); // dd/mm/yyyy
  const rp = (n: number) => n.toLocaleString('en-US') + '.00';
  const isi = [
    'Tanggal,Keterangan,Jumlah,Saldo',
    `${hari},TRSF E-BANKING DB SITI AMINAH,"${rp(dasar)} DB",`,
    `${hari},TRSF E-BANKING DB ANDI WIJAYA,"${rp(dasar + 10)} DB",`,
    `${hari},TRSF E-BANKING DB DEWI LESTARI,"${rp(dasar + 10)} DB",`,
    `${hari},TRSF E-BANKING DB TUNAI,"${rp(dasar + 20)} DB",`,
    `${hari},TRSF E-BANKING CR BUDI SANTOSO,"${rp(dasar + 30)} CR",`,
    `${hari},TRSF E-BANKING DB,"${rp(dasar + 50)} DB",`,
    `${hari},BIAYA ADM,"6,500.00 DB",`,
  ].join('\n');
  const post = (tok: string, url: string, payload: object = {}) => app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${tok}` }, payload });
  const get = (tok: string, url: string) => app.inject({ url, headers: { authorization: `Bearer ${tok}` } });
  const rekening = `BCA UJI ${x}`;

  assert.equal((await post(hs, '/api/finance/rekonsiliasi/impor', { rekening, file: dataUrl(isi) })).statusCode, 403, 'bukan finance');
  assert.equal((await post(fin, '/api/finance/rekonsiliasi/impor', { rekening, file: dataUrl('bukan,file\n1,2') })).statusCode, 400);
  const imp = await post(fin, '/api/finance/rekonsiliasi/impor', { rekening, file: dataUrl(isi), namaFile: 'mutasi.csv' });
  assert.equal(imp.statusCode, 200, imp.body);
  assert.equal(imp.json().baris, 7);
  assert.equal(imp.json().baru, 7);

  const daftar = async (qs = '') => (await get(fin, `/api/finance/rekonsiliasi?rekening=${encodeURIComponent(rekening)}${qs}`)).json();
  const d = await daftar();
  const dengan = (tid: string) => d.rows.find((r: any) => r.tx?.id === tid);
  assert.match(dengan(siti).keterangan, /SITI AMINAH/);
  assert.match(dengan(dewi).keterangan, /DEWI LESTARI/, 'jumlah sama, dibedakan nama');
  assert.match(dengan(andi).keterangan, /ANDI WIJAYA/);
  assert.match(dengan(beli).keterangan, /BUDI SANTOSO/, 'dana masuk ↔ pembeli logam mulia');
  assert.equal(dengan(tunai), undefined, 'tunai tidak dicocokkan');
  assert.equal(dengan(ganda1) ?? dengan(ganda2), undefined, 'seri: dibiarkan untuk finance');
  assert.equal(d.ringkasan.cocok, 4);
  assert.equal(d.ringkasan.belum, 3);
  const tanpaIds = d.tanpaMutasi.map((r: any) => r.id);
  assert.ok(tanpaIds.includes(tanpa) && tanpaIds.includes(ganda1) && !tanpaIds.includes(siti) && !tanpaIds.includes(tunai));

  // the same statement again: nothing new, nothing doubled
  assert.equal((await post(fin, '/api/finance/rekonsiliasi/impor', { rekening, file: dataUrl(isi) })).json().baru, 0);

  // finance picks the tie by hand; the candidates show the same amount first
  const joko = d.rows.find((r: any) => r.jumlah === dasar + 50);
  const kand = (await get(fin, `/api/finance/rekonsiliasi/${joko.id}/kandidat`)).json();
  assert.deepEqual(kand.slice(0, 2).map((k: any) => k.id).sort(), [ganda1, ganda2].sort());
  assert.ok(kand[0].sama);
  assert.equal((await post(fin, `/api/finance/rekonsiliasi/${joko.id}/cocok`, { txId: beli })).statusCode, 400, 'dana keluar bukan untuk pembeli');
  assert.equal((await post(fin, `/api/finance/rekonsiliasi/${joko.id}/cocok`, { txId: ganda2 })).statusCode, 200);
  assert.equal((await post(fin, `/api/finance/rekonsiliasi/${joko.id}/cocok`, { txId: ganda1 })).statusCode, 400, 'sudah dicocokkan');

  // a bank fee is not a payment
  const adm = d.rows.find((r: any) => r.jumlah === 6500);
  assert.equal((await post(fin, `/api/finance/rekonsiliasi/${adm.id}/abaikan`, { alasan: 'x' })).statusCode, 400);
  assert.equal((await post(fin, `/api/finance/rekonsiliasi/${adm.id}/abaikan`, { alasan: 'Biaya admin bank' })).statusCode, 200);

  // undo a match: it goes back to the open list
  const sitiRow = dengan(siti);
  assert.equal((await post(fin, `/api/finance/rekonsiliasi/${sitiRow.id}/lepas`)).statusCode, 200);
  const e = await daftar('&status=belum');
  assert.deepEqual(e.rows.map((r: any) => r.jumlah).sort(), [dasar, dasar + 20].sort());
  // and the automatic matching finds it again
  assert.equal((await post(fin, '/api/finance/rekonsiliasi/cocokkan')).json().cocok, 1);
  assert.equal((await daftar()).ringkasan.cocok, 5, 'Siti, Dewi, Andi, Budi, Joko');
  assert.equal((await daftar('&status=abaikan')).rows.length, 1);
});
