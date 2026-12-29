// Item transaksi, sub item, dan pengisian demo.
import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import { barangDitolak, jenisAlur, perluBongkar, type ItemPart, subNo, xrfMin } from '@rajaemas/shared';
import { audit, one, q } from '../db.ts';
import { type StaffSession } from '../auth.ts';
import { publishTx } from '../realtime.ts';
import { HttpError, bad, itemForStaff, parsePhase, phaseCols, staffOf, txForStaff } from './bersama.ts';

export async function itemRoutes(app: FastifyInstance) {
  // ---------- Items ----------
  app.post('/api/tx/:id/items', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const t = await txForStaff(s, id);
    if (t.status !== 'aktif') throw bad('Transaksi tidak aktif');
    if (t.jenis === 'beli') throw bad('Transaksi beli memakai daftar logam mulia, bukan item emas');
    const { jenis, nama } = (req.body ?? {}) as { jenis?: string; nama?: string };
    const tolak = barangDitolak(t.buyback_lm, jenis || 'Perhiasan');
    if (tolak) throw bad(tolak);
    const n = await one('SELECT COALESCE(MAX(no),0)+1 AS no FROM items WHERE tx_id = $1', [id]);
    const code = crypto.randomBytes(3).toString('hex').toUpperCase();
    const it = await one(
      `INSERT INTO items (tx_id, no, jenis, nama, report_code) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [id, n.no, jenis || 'Perhiasan', nama || 'Perhiasan', code],
    );
    await audit(id, s.nama, 'item.add', { itemId: it.id, no: n.no });
    await publishTx(t.counter_id);
    return { id: it.id };
  });

  app.patch('/api/items/:id', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    const b = req.body as Record<string, unknown>;
    const allowed: Record<string, string> = {
      jenis: 'jenis',
      nama: 'nama',
      kondisi: 'kondisi',
      awalNonEmas: 'awal_non_emas',
      validasiNonEmas: 'val_non_emas',
      produkLm: 'produk_lm',
    };
    if ('jenis' in b) {
      const tolak = barangDitolak((await one('SELECT buyback_lm FROM transactions WHERE id = $1', [it.tx_id]))?.buyback_lm, String(b.jenis));
      if (tolak) throw bad(tolak);
    }
    const sets: string[] = [];
    const vals: unknown[] = [];
    for (const [k, col] of Object.entries(allowed)) {
      if (k in b) {
        let v = b[k];
        if (col.endsWith('non_emas')) {
          v = Number(v);
          if (!Number.isFinite(v as number) || (v as number) < 0) throw bad('Berat non-emas tidak valid');
          v = Math.round((v as number) * 1000) / 1000;
        }
        if (col === 'produk_lm') {
          const t = await one('SELECT harga_tabel FROM transactions WHERE id = $1', [it.tx_id]);
          if (v != null && v !== '' && !(t?.harga_tabel?.lm && String(v) in t.harga_tabel.lm)) throw bad('Produk logam mulia tidak ada di daftar harga');
          v = v || null;
        }
        vals.push(v);
        sets.push(`${col} = $${vals.length}`);
      }
    }
    if (!sets.length) return { ok: true };
    vals.push(id);
    await q(`UPDATE items SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
    await audit(it.tx_id, s.nama, 'item.update', { itemId: id, ...b });
    await publishTx(it.counter_id);
    return { ok: true };
  });

  app.delete('/api/items/:id', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    if (it.step !== 'welcome' && it.step !== 'cek') throw bad('Item hanya bisa dihapus sebelum persetujuan');
    await q('DELETE FROM items WHERE id = $1', [id]);
    await audit(it.tx_id, s.nama, 'item.delete', { itemId: id, no: it.no });
    await publishTx(it.counter_id);
    return { ok: true };
  });

  // ---------- Sub items: named parts of an item, weight included in the item (detail only) ----------
  async function partsFor(s: StaffSession, id: string) {
    const it = await itemForStaff(s, id);
    if (it.step !== 'welcome' && it.step !== 'cek') throw bad('Sub item hanya bisa diubah sebelum pelanggan menyetujui estimasi');
    return { it, parts: (Array.isArray(it.parts) ? it.parts : []) as ItemPart[] };
  }
  function cleanPart(b: any, parentBerat: number | null, others: ItemPart[]) {
    const nama = String(b?.nama ?? '').trim().slice(0, 60);
    if (!nama) throw bad('Nama sub item wajib');
    let berat: number | null = null;
    if (b?.berat != null && b.berat !== '') {
      berat = Number(b.berat);
      if (!Number.isFinite(berat) || berat <= 0 || berat > 5000) throw bad('Berat sub item tidak valid');
      berat = Math.round(berat * 1000) / 1000;
      const sum = others.reduce((a, p) => a + (p.berat ?? 0), 0) + berat;
      if (parentBerat != null && sum > parentBerat + 1e-9) throw bad(`Total berat sub item (${sum.toLocaleString('id-ID')} g) melebihi berat item (${parentBerat.toLocaleString('id-ID')} g)`);
    }
    return { nama, berat };
  }
  const partLabel = (no: number, parts: ItemPart[], id: string) => subNo(no, Math.max(0, parts.findIndex((p) => p.id === id)));

  app.post('/api/items/:id/parts', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const { it, parts } = await partsFor(s, id);
    if (parts.length >= 26) throw bad('Maksimal 26 sub item per item');
    const p: ItemPart = { id: crypto.randomUUID(), ...cleanPart(req.body, it.awal_berat != null ? Number(it.awal_berat) : null, parts) };
    const next = [...parts, p];
    await q('UPDATE items SET parts = $1 WHERE id = $2', [JSON.stringify(next), id]);
    await audit(it.tx_id, s.nama, 'item.part', { itemId: id, label: partLabel(it.no, next, p.id), nama: p.nama, berat: p.berat });
    await publishTx(it.counter_id);
    return { ok: true, id: p.id };
  });

  app.patch('/api/items/:id/parts/:pid', async (req) => {
    const s = staffOf(req);
    const { id, pid } = req.params as { id: string; pid: string };
    const { it, parts } = await partsFor(s, id);
    const cur = parts.find((p) => p.id === pid);
    if (!cur) throw new HttpError(404, 'Sub item tidak ditemukan');
    const upd = cleanPart({ nama: cur.nama, berat: cur.berat, ...(req.body as object) }, it.awal_berat != null ? Number(it.awal_berat) : null, parts.filter((p) => p.id !== pid));
    const next = parts.map((p) => (p.id === pid ? { ...p, ...upd } : p));
    await q('UPDATE items SET parts = $1 WHERE id = $2', [JSON.stringify(next), id]);
    await audit(it.tx_id, s.nama, 'item.part', { itemId: id, label: partLabel(it.no, next, pid), nama: upd.nama, berat: upd.berat });
    await publishTx(it.counter_id);
    return { ok: true };
  });

  app.delete('/api/items/:id/parts/:pid', async (req) => {
    const s = staffOf(req);
    const { id, pid } = req.params as { id: string; pid: string };
    const { it, parts } = await partsFor(s, id);
    if (!parts.some((p) => p.id === pid)) throw new HttpError(404, 'Sub item tidak ditemukan');
    const label = partLabel(it.no, parts, pid);
    await q('UPDATE items SET parts = $1 WHERE id = $2', [JSON.stringify(parts.filter((p) => p.id !== pid)), id]);
    await audit(it.tx_id, s.nama, 'item.part', { itemId: id, label, hapus: true });
    await publishTx(it.counter_id);
    return { ok: true };
  });

  // ---------- Demo: fill weight + XRF without real gold (demo accounts, demo transactions only) ----------
  app.post('/api/items/:id/demo-fill', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const it = await itemForStaff(s, id);
    const st = await one('SELECT demo FROM staff WHERE id = $1', [s.sid]);
    const t = await one('SELECT demo, harga_tabel FROM transactions WHERE id = $1', [it.tx_id]);
    if (!st?.demo || !t?.demo) throw new HttpError(403, 'Hanya untuk akun demo');
    const phase = parsePhase((req.body as any)?.phase);
    const col = phaseCols(phase);
    const lm = it.jenis === 'Logam mulia';
    const rnd = (a: number, b: number) => a + Math.random() * (b - a);
    // validasi stays close to the first check, as with real gold
    const base = it[`awal_berat`] != null && phase === 'validasi' ? Number(it.awal_berat) : Math.round(rnd(2, 12) * 1000) / 1000;
    const berat = phase === 'validasi' ? Math.round((base - rnd(0, 0.004)) * 1000) / 1000 : base;
    if (it[`${col}_berat`] == null) {
      await q(`UPDATE items SET ${col}_berat = $1, ${col}_berat_src = 'manual' WHERE id = $2`, [berat, id]);
      await audit(it.tx_id, s.nama, 'item.weight', { itemId: id, phase, value: berat, source: 'manual', demo: true });
    }
    if (lm && !it.produk_lm && t.harga_tabel?.lm) {
      const first = Object.keys(t.harga_tabel.lm)[0];
      if (first) await q('UPDATE items SET produk_lm = $1 WHERE id = $2', [first, id]);
    }
    const have = await one('SELECT count(*)::int AS n FROM xrf_measurements WHERE item_id = $1 AND phase = $2 AND NOT excluded', [id, phase]);
    const need = Math.max(0, xrfMin(phase, jenisAlur({ jenis: it.jenis, lmKondisi: it.lm_kondisi })) - have.n);
    const center = lm ? 99.95 : 75.4;
    const points: number[] = [];
    for (let i = 0; i < need; i++) {
      const au = Math.min(99.99, Math.round(rnd(center - 0.35, center + 0.35) * 100) / 100);
      const ag = lm ? 0.02 : Math.round(rnd(3, 6) * 100) / 100;
      const elements = { Au: au, Ag: ag, Cu: Math.round((100 - au - ag) * 100) / 100 };
      await q(
        `INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, method, measured_at, row_hash)
         VALUES ($1,$2,$3,$4,$5,'DEMO',now(),$6)`,
        [it.counter_id, id, phase, au, JSON.stringify(elements), 'demo:' + crypto.randomUUID()],
      );
      points.push(au);
    }
    if (points.length) await audit(it.tx_id, s.nama, 'xrf.upload', { itemId: id, phase, source: 'demo', points });
    // Demo jewellery: the customer agrees to take it apart, XRF 2 and the water scale are filled in too
    if (perluBongkar(jenisAlur({ jenis: it.jenis, lmKondisi: it.lm_kondisi }), phase) && !it.awal_bongkar) {
      const au = Math.round(rnd(center - 0.2, center + 0.2) * 100) / 100;
      const kadar = Math.round(rnd(center - 0.3, center + 0.3) * 100) / 100;
      await q(
        `WITH b AS (UPDATE items SET awal_bongkar = $3,
                       awal_air = COALESCE(awal_air, '[]'::jsonb) || $4::jsonb,
                       awal_acuan = COALESCE(awal_acuan, '{"sumber":"rata"}'::jsonb)
                     WHERE id = $2)
         INSERT INTO xrf_measurements (counter_id, item_id, phase, au, elements, method, measured_at, row_hash, setelah_bongkar)
         VALUES ($1, $2, 'awal', $5, $6, 'DEMO', now(), $7, true)`,
        [
          it.counter_id,
          id,
          JSON.stringify({ status: 'setuju', at: new Date().toISOString() }),
          JSON.stringify([{ id: crypto.randomUUID(), beratUdara: berat, beratAir: null, densitas: null, kadar, karat: null, kadarDari: 'alat', sumber: 'manual', alat: null, at: new Date().toISOString(), setelahBongkar: true }]),
          au,
          JSON.stringify({ Au: au, Ag: 4.5, Cu: Math.round((100 - au - 4.5) * 100) / 100 }),
          'demo:' + crypto.randomUUID(),
        ],
      );
      await audit(it.tx_id, s.nama, 'item.bongkar', { itemId: id, status: 'setuju', demo: true });
    }
    await publishTx(it.counter_id);
    return { ok: true, berat, points };
  });
}
