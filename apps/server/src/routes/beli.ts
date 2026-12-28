// Beli Emas: batangan yang dibeli pelanggan.
import type { FastifyInstance } from 'fastify';
import { normSerial, rupiah, type ProdukLm, LM_RAJA_EMAS, gramasi } from '@rajaemas/shared';
import { audit, one, q } from '../db.ts';
import { tglIso } from '../txview.ts';
import { type StaffSession } from '../auth.ts';
import { publishTx } from '../realtime.ts';
import { hargaWajar } from '../hargajual.ts';
import { HttpError, bad, cekEstimasi, staffOf, txForStaff } from './bersama.ts';

export async function beliRoutes(app: FastifyInstance) {
  // ---------- Beli Emas: bars the customer buys ----------
  // From the price list: {sku} — brand, gramasi and price come from the list frozen in the transaction.
  // Another brand: {jenis, berat, harga, tanpaSerial?} typed by CS. One row per bar, each with its serial number.
  app.post('/api/tx/:id/beli', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const t = await txForStaff(s, id);
    if (t.status !== 'aktif' || t.jenis !== 'beli') throw bad('Bukan transaksi beli yang aktif');
    if (t.step !== 'welcome' && t.step !== 'produk') throw bad('Produk hanya bisa ditambah sebelum persetujuan');
    const b = (req.body ?? {}) as { sku?: string; jumlah?: number; jenis?: string; berat?: number; harga?: number; tanpaSerial?: boolean };
    const { jumlah } = b;
    const daftar = (t.harga_jual?.produk ?? []) as ProdukLm[];
    let p: { sku: string | null; jenis: string; nama: string; berat: number; harga: number };
    if (b.sku) {
      const x = daftar.find((y) => y.sku === b.sku);
      if (!x) throw bad('Produk tidak ada di daftar harga transaksi ini');
      p = { ...x, jenis: x.jenis ?? LM_RAJA_EMAS };
    } else {
      const jenis = String(b.jenis ?? '').replace(/\s+/g, ' ').trim();
      if (jenis.length < 2 || jenis.length > 40) throw bad('Isi jenis emas / brand (2–40 huruf)');
      if (daftar.some((y) => (y.jenis ?? LM_RAJA_EMAS).toLowerCase() === jenis.toLowerCase())) throw bad(`${jenis} ada di daftar harga — pilih gramasinya dari daftar`);
      const berat = Math.round(Number(b.berat) * 1000) / 1000;
      if (!(berat >= 0.01 && berat <= 1000)) throw bad('Gramasi 0,01–1.000 gram');
      const harga = Math.round(Number(b.harga));
      if (!(harga > 0)) throw bad('Isi harga per keping');
      if (!hargaWajar(harga, berat)) throw bad(`Harga ${rupiah(harga)} untuk ${gramasi(berat)} tidak wajar (${rupiah(Math.round(harga / berat))}/g) — periksa lagi`);
      p = { sku: null, jenis, nama: `${jenis} ${gramasi(berat)}`, berat, harga };
    }
    const tanpaSerial = !p.sku && b.tanpaSerial === true;
    const n = Math.floor(Number(jumlah ?? 1));
    if (!(n >= 1 && n <= 50)) throw bad('Jumlah keping 1–50');
    const cur = await one('SELECT count(*)::int AS c, COALESCE(MAX(no),0) AS last FROM beli_items WHERE tx_id = $1', [id]);
    if (cur.c + n > 100) throw bad('Maksimal 100 keping per transaksi');
    const ids: string[] = [];
    for (let i = 1; i <= n; i++) {
      const r = await one('INSERT INTO beli_items (tx_id, no, sku, nama, berat, harga, jenis, tanpa_serial) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [
        id,
        cur.last + i,
        p.sku,
        p.nama,
        p.berat,
        p.harga,
        p.jenis,
        tanpaSerial,
      ]);
      ids.push(r.id);
    }
    if (t.step === 'welcome') await q(`UPDATE transactions SET step = 'produk' WHERE id = $1`, [id]);
    await audit(id, s.nama, 'beli.add', { sku: p.sku, jenis: p.jenis, nama: p.nama, berat: p.berat, jumlah: n, harga: p.harga, tanpaSerial });
    await publishTx(t.counter_id);
    return { ids };
  });

  // PO (pre-order): the bars are not in the store. Switched on / off, with the estimated arrival, before the customer
  // signs. Switching it on drops serial numbers typed so far (they are entered at pickup, when the bars are there).
  app.post('/api/tx/:id/po', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const t = await txForStaff(s, id);
    if (t.status !== 'aktif' || t.jenis !== 'beli') throw bad('Bukan transaksi beli yang aktif');
    if (t.step !== 'welcome' && t.step !== 'produk') throw bad('PO diatur sebelum persetujuan — kembali ke daftar produk dulu');
    const b = (req.body ?? {}) as { po?: boolean; estimasi?: string | null };
    const po = b.po === undefined ? !!t.po : b.po === true;
    // estimasi not sent: the one already saved stays
    const estimasi = !po ? null : b.estimasi === undefined ? (t.po_estimasi ? tglIso(t.po_estimasi) : null) : cekEstimasi(b.estimasi);
    await q('UPDATE transactions SET po = $2, po_estimasi = $3 WHERE id = $1', [id, po, estimasi]);
    let dihapus = 0;
    if (po && !t.po) dihapus = (await q('UPDATE beli_items SET serial = NULL WHERE tx_id = $1 AND serial IS NOT NULL RETURNING id', [id])).length;
    await audit(id, s.nama, 'tx.po', { po, estimasi, ...(dihapus ? { serialDihapus: dihapus } : {}) });
    await publishTx(t.counter_id);
    return { ok: true, po, estimasi };
  });

  async function beliForStaff(s: StaffSession, bid: string, serial = false) {
    const b = await one(
      `SELECT b.*, t.counter_id, t.status, t.step, t.po FROM beli_items b JOIN transactions t ON t.id = b.tx_id WHERE b.id = $1 AND t.branch_id = $2`,
      [bid, s.branchId],
    );
    if (!b) throw new HttpError(404, 'Keping tidak ditemukan');
    // PO picked up at the counter: the bars arrived, their serial numbers are entered before the handover is signed
    if (serial && b.po && b.status === 'dibayar' && b.step === 'tanda_terima') return b;
    if (b.status !== 'aktif') throw bad('Transaksi sudah tidak aktif');
    if (b.step !== 'welcome' && b.step !== 'produk') throw bad('Nomor seri dan produk terkunci setelah tahap persetujuan');
    return b;
  }

  app.patch('/api/beli/:id', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const b = await beliForStaff(s, id, true);
    if (b.tanpa_serial) throw bad('Keping ini dicatat tanpa nomor seri');
    if (b.po && b.status === 'aktif') throw bad('PO: nomor seri diisi saat barang diambil');
    const raw = String((req.body as any)?.serial ?? '');
    const serial = normSerial(raw) || null;
    if (serial && !/^[A-Z0-9][A-Z0-9 ./-]{2,39}$/.test(serial)) throw bad('Nomor seri 3–40 karakter: huruf, angka, spasi, titik, - atau /');
    if (serial) {
      const dup = await one(
        `SELECT t.no FROM beli_items b JOIN transactions t ON t.id = b.tx_id WHERE b.serial = $1 AND b.aktif AND b.id <> $2 AND lower(b.jenis) = lower($3)`,
        [serial, id, b.jenis],
      );
      if (dup) throw bad(`Nomor seri ${serial} sudah tercatat terjual di transaksi ${dup.no}`);
    }
    try {
      await q('UPDATE beli_items SET serial = $1 WHERE id = $2', [serial, id]);
    } catch (e: any) {
      if (e.code === '23505') throw bad(`Nomor seri ${serial} sudah tercatat terjual`);
      throw e;
    }
    await audit(b.tx_id, s.nama, 'beli.serial', { id, no: b.no, serial });
    await publishTx(b.counter_id);
    return { ok: true, serial };
  });

  app.delete('/api/beli/:id', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const b = await beliForStaff(s, id);
    await q('DELETE FROM beli_items WHERE id = $1', [id]);
    // keep the numbering 1..n
    await q(
      `UPDATE beli_items x SET no = r.n FROM (SELECT id, row_number() OVER (ORDER BY no) AS n FROM beli_items WHERE tx_id = $1) r
        WHERE x.id = r.id AND x.no <> r.n`,
      [b.tx_id],
    );
    await audit(b.tx_id, s.nama, 'beli.delete', { no: b.no, nama: b.nama, serial: b.serial });
    await publishTx(b.counter_id);
    return { ok: true };
  });
}
