// Chat Finance ↔ Head Store ↔ CS (meeting item 5). Two kinds of room: per transaction (about one transaction, e.g. a
// revision) and per branch (anything else). Finance and admin pusat reach every branch; Head Store, CS and branch admin
// only their own branch. Clients poll: the open room every few seconds, the unread badge less often.
import type { FastifyInstance } from 'fastify';
import { one, q } from '../db.ts';
import type { StaffSession } from '../auth.ts';
import { HttpError, bad, staffOf } from './bersama.ts';

const SEMUA = ['finance', 'superadmin'];
const CABANG = ['headstore', 'cs', 'admin'];
/** Unread counts look back this far, so an account that never opened chat does not drag every old message along. */
const HARI_BELUM = 30;

type Ruang = { jenis: 'tx' | 'cabang'; id: string; branchId: string; txId: string | null; judul: string; sub: string };

function chatOf(req: any): StaffSession {
  const s = staffOf(req);
  if (!SEMUA.includes(s.role) && !CABANG.includes(s.role)) throw new HttpError(403, 'Chat khusus finance, Head Store, dan CS');
  return s;
}
/** The branch a staff account is limited to; null = every branch. */
const batasCabang = (s: StaffSession) => (SEMUA.includes(s.role) ? null : s.branchId);

/** 'tx:<id>' or 'cabang:<id>' → the room, checked against what this account may reach. */
async function ruangOf(s: StaffSession, kunci: string): Promise<Ruang> {
  const m = /^(tx|cabang):([0-9a-f-]{36})$/.exec(String(kunci ?? ''));
  if (!m) throw bad('Ruang chat tidak dikenal');
  const [, jenis, id] = m as unknown as [string, 'tx' | 'cabang', string];
  const batas = batasCabang(s);
  if (jenis === 'cabang') {
    const b = await one('SELECT id, nama, kode FROM branches WHERE id = $1', [id]);
    if (!b || (batas && b.id !== batas)) throw new HttpError(404, 'Cabang tidak ditemukan');
    return { jenis, id, branchId: b.id, txId: null, judul: `Cabang ${b.nama}`, sub: 'Chat cabang' };
  }
  const t = await one(
    `SELECT t.id, t.no, t.branch_id, t.customer->>'nama' AS pelanggan, b.nama AS cabang
       FROM transactions t JOIN branches b ON b.id = t.branch_id WHERE t.id = $1`,
    [id],
  );
  if (!t || (batas && t.branch_id !== batas)) throw new HttpError(404, 'Transaksi tidak ditemukan');
  return { jenis, id, branchId: t.branch_id, txId: t.id, judul: `Transaksi ${t.no}`, sub: [t.pelanggan, t.cabang].filter(Boolean).join(' · ') };
}

const KUNCI_SQL = `CASE WHEN p.tx_id IS NULL THEN 'cabang:' || p.branch_id ELSE 'tx:' || p.tx_id END`;
const pesanJson = (r: any) => ({ id: r.id, nama: r.nama, role: r.role, teks: r.teks, at: r.created_at.toISOString(), saya: !!r.saya });

export async function chatRoutes(app: FastifyInstance) {
  /** Unread messages for the badge, per kind of room. */
  app.get('/api/chat/belum', async (req) => {
    const s = chatOf(req);
    const rows = await q<{ tx: boolean; n: number }>(
      `SELECT (p.tx_id IS NOT NULL) AS tx, count(*)::int AS n
         FROM chat_pesan p LEFT JOIN chat_baca c ON c.staff_id = $1 AND c.ruang = ${KUNCI_SQL}
        WHERE p.created_at > now() - make_interval(days => ${HARI_BELUM}) AND ($2::uuid IS NULL OR p.branch_id = $2)
          AND p.staff_id IS DISTINCT FROM $1 AND p.created_at > coalesce(c.dibaca_at, '-infinity')
        GROUP BY 1`,
      [s.sid, batasCabang(s)],
    );
    const tx = rows.find((r) => r.tx)?.n ?? 0;
    const cabang = rows.find((r) => !r.tx)?.n ?? 0;
    return { tx, cabang, total: tx + cabang };
  });

  /** Rooms with messages, latest first: `jenis=tx|cabang`, `q` searches branch, transaction no. and customer. */
  app.get('/api/chat/ruang', async (req) => {
    const s = chatOf(req);
    const { jenis, q: cari } = (req.query ?? {}) as { jenis?: string; q?: string };
    const tx = jenis !== 'cabang';
    const batas = batasCabang(s);
    const rows = await q<any>(
      `WITH r AS (
         SELECT p.branch_id, p.tx_id, max(p.created_at) AS terakhir
           FROM chat_pesan p
          WHERE ($1::uuid IS NULL OR p.branch_id = $1) AND (p.tx_id IS NOT NULL) = $2
          GROUP BY 1, 2)
       SELECT r.branch_id, r.tx_id, r.terakhir, b.nama AS cabang, b.kode, t.no, t.customer->>'nama' AS pelanggan,
              (SELECT row_to_json(x) FROM (SELECT p.nama, p.role, p.teks FROM chat_pesan p
                 WHERE p.branch_id = r.branch_id AND p.tx_id IS NOT DISTINCT FROM r.tx_id ORDER BY p.created_at DESC LIMIT 1) x) AS akhir,
              (SELECT count(*)::int FROM chat_pesan p
                 LEFT JOIN chat_baca c ON c.staff_id = $3 AND c.ruang = ${KUNCI_SQL}
                WHERE p.branch_id = r.branch_id AND p.tx_id IS NOT DISTINCT FROM r.tx_id AND p.staff_id IS DISTINCT FROM $3
                  AND p.created_at > coalesce(c.dibaca_at, '-infinity')) AS belum
         FROM r JOIN branches b ON b.id = r.branch_id LEFT JOIN transactions t ON t.id = r.tx_id
        WHERE ($4 = '' OR b.nama ILIKE '%' || $4 || '%' OR b.kode ILIKE '%' || $4 || '%' OR t.no ILIKE '%' || $4 || '%'
               OR t.customer->>'nama' ILIKE '%' || $4 || '%')
        ORDER BY r.terakhir DESC LIMIT 100`,
      [batas, tx, s.sid, String(cari ?? '').trim().slice(0, 60)],
    );
    return rows.map((r) => ({
      kunci: r.tx_id ? `tx:${r.tx_id}` : `cabang:${r.branch_id}`,
      jenis: r.tx_id ? 'tx' : 'cabang',
      judul: r.tx_id ? `Transaksi ${r.no}` : `Cabang ${r.cabang}`,
      sub: r.tx_id ? [r.pelanggan, r.cabang].filter(Boolean).join(' · ') : r.kode,
      akhir: r.akhir,
      at: r.terakhir.toISOString(),
      belum: r.belum,
    }));
  });

  /** Messages of a room (the last 200, or those after `sejak`); opening it marks it read. */
  app.get('/api/chat/pesan', async (req) => {
    const s = chatOf(req);
    const { ruang, sejak } = (req.query ?? {}) as { ruang?: string; sejak?: string };
    const r = await ruangOf(s, String(ruang ?? ''));
    const dari = sejak && !Number.isNaN(Date.parse(sejak)) ? new Date(sejak) : null;
    const rows = await q<any>(
      `SELECT * FROM (
         SELECT id, nama, role, teks, created_at, staff_id = $4 AS saya FROM chat_pesan
          WHERE branch_id = $1 AND tx_id IS NOT DISTINCT FROM $2::uuid AND ($3::timestamptz IS NULL OR date_trunc('milliseconds', created_at) > $3)
          ORDER BY created_at DESC LIMIT 200) x ORDER BY created_at`,
      [r.branchId, r.txId, dari, s.sid],
    );
    await q(
      `INSERT INTO chat_baca (staff_id, ruang, dibaca_at) VALUES ($1, $2, now())
       ON CONFLICT (staff_id, ruang) DO UPDATE SET dibaca_at = now()`,
      [s.sid, `${r.jenis}:${r.id}`],
    );
    return { kunci: `${r.jenis}:${r.id}`, jenis: r.jenis, judul: r.judul, sub: r.sub, pesan: rows.map(pesanJson) };
  });

  app.post('/api/chat/pesan', async (req) => {
    const s = chatOf(req);
    const b = (req.body ?? {}) as { ruang?: string; teks?: string };
    const r = await ruangOf(s, String(b.ruang ?? ''));
    const teks = String(b.teks ?? '').replace(/\r/g, '').trim().slice(0, 2000);
    if (!teks) throw bad('Pesan kosong');
    const row = await one(
      `INSERT INTO chat_pesan (branch_id, tx_id, staff_id, nama, role, teks) VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, nama, role, teks, created_at, true AS saya`,
      [r.branchId, r.txId, s.sid, s.nama, s.role, teks],
    );
    await q(
      `INSERT INTO chat_baca (staff_id, ruang, dibaca_at) VALUES ($1, $2, now())
       ON CONFLICT (staff_id, ruang) DO UPDATE SET dibaca_at = now()`,
      [s.sid, `${r.jenis}:${r.id}`],
    );
    return pesanJson(row);
  });

  /** Branches this account can open a branch chat with (finance: all; branch staff: its own). */
  app.get('/api/chat/cabang', async (req) => {
    const s = chatOf(req);
    const batas = batasCabang(s);
    return q(`SELECT id, kode, nama FROM branches WHERE CASE WHEN $1::uuid IS NULL THEN kode <> 'PST' ELSE id = $1 END ORDER BY nama`, [batas]);
  });
}
