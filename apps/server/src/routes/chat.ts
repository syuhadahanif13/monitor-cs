// Chat Finance ↔ Head Store ↔ CS (meeting item 5; layout from the Finance monitoring v2 prototype). A room is about one
// transaction or one branch, and each room holds two conversations: Finance ↔ CS ('cs') and Finance ↔ Head Store ('hs').
// Room keys: 'tx:<id>:cs', 'tx:<id>:hs', 'cabang:<id>:cs', 'cabang:<id>:hs'; a key without the party means the
// account's own party (CS → cs, Head Store → hs, everyone else → cs).
// Finance and admin pusat reach every branch and both parties; branch admin its own branch, both parties; Head Store
// and CS their own branch and their own party only. Clients poll: the open room every few seconds, the badge less often.
// A message carries text, an attachment (photo or PDF), a transaction card, or a mix.
import type { FastifyInstance } from 'fastify';
import { one, q } from '../db.ts';
import type { StaffSession } from '../auth.ts';
import { saveFile, fileUrl } from '../storage.ts';
import { HttpError, bad, decodeUpload, staffOf } from './bersama.ts';

const SEMUA = ['finance', 'superadmin'];
const CABANG = ['headstore', 'cs', 'admin'];
/** Unread counts look back this far, so an account that never opened chat does not drag every old message along. */
const HARI_BELUM = 30;

type Pihak = 'cs' | 'hs';
type Jenis = 'tx' | 'cabang';
type Ruang = { jenis: Jenis; id: string; pihak: Pihak; kunci: string; branchId: string; txId: string | null; cabang: string; tx: any | null };

function chatOf(req: any): StaffSession {
  const s = staffOf(req);
  if (!SEMUA.includes(s.role) && !CABANG.includes(s.role)) throw new HttpError(403, 'Chat khusus finance, Head Store, dan CS');
  return s;
}
/** The branch a staff account is limited to; null = every branch. */
const batasCabang = (s: StaffSession) => (SEMUA.includes(s.role) ? null : s.branchId);
/** The conversations an account takes part in. */
const pihakOf = (s: StaffSession): Pihak[] => (s.role === 'cs' ? ['cs'] : s.role === 'headstore' ? ['hs'] : ['cs', 'hs']);
const pihakSendiri = (s: StaffSession): Pihak => (s.role === 'headstore' ? 'hs' : 'cs');

/** Branch names without the 'RAJA EMAS - ' prefix every branch carries. */
const CABANG_SQL = (kolom: string) => `regexp_replace(${kolom}, '^RAJA EMAS\\s*-\\s*', '', 'i')`;
const TX_SQL = `SELECT t.id, t.no, t.branch_id, t.status, t.total, t.customer->>'nama' AS pelanggan, ${CABANG_SQL('b.nama')} AS cabang, st.nama AS cs
                  FROM transactions t JOIN branches b ON b.id = t.branch_id LEFT JOIN staff st ON st.id = t.staff_id`;
const kartuJson = (t: any) => (t ? { id: t.id, no: t.no, nama: t.pelanggan ?? '', cabang: t.cabang, total: t.total == null ? null : Number(t.total), status: t.status } : null);

/** 'tx:<id>[:cs|:hs]' or 'cabang:<id>[:cs|:hs]' → the room, checked against what this account may reach. */
async function ruangOf(s: StaffSession, kunci: string): Promise<Ruang> {
  const m = /^(tx|cabang):([0-9a-f-]{36})(?::(cs|hs))?$/.exec(String(kunci ?? ''));
  if (!m) throw bad('Ruang chat tidak dikenal');
  const jenis = m[1] as Jenis;
  const id = m[2];
  const pihak = (m[3] as Pihak | undefined) ?? pihakSendiri(s);
  if (!pihakOf(s).includes(pihak)) throw new HttpError(404, 'Percakapan tidak ditemukan');
  const batas = batasCabang(s);
  if (jenis === 'cabang') {
    const b = await one(`SELECT id, ${CABANG_SQL('nama')} AS nama FROM branches WHERE id = $1`, [id]);
    if (!b || (batas && b.id !== batas)) throw new HttpError(404, 'Cabang tidak ditemukan');
    return { jenis, id, pihak, kunci: `cabang:${id}:${pihak}`, branchId: b.id, txId: null, cabang: b.nama, tx: null };
  }
  const t = await one(`${TX_SQL} WHERE t.id = $1`, [id]);
  if (!t || (batas && t.branch_id !== batas)) throw new HttpError(404, 'Transaksi tidak ditemukan');
  return { jenis, id, pihak, kunci: `tx:${id}:${pihak}`, branchId: t.branch_id, txId: t.id, cabang: t.cabang, tx: t };
}

const KUNCI_SQL = `CASE WHEN p.tx_id IS NULL THEN 'cabang:' || p.branch_id ELSE 'tx:' || p.tx_id END || ':' || p.pihak`;
const BELUM_SQL = `p.staff_id IS DISTINCT FROM $1 AND p.created_at > coalesce(c.dibaca_at, '-infinity')`;
const cuplik = (r: { teks: string; lampiran_nama: string | null; kartu: boolean }) =>
  r.teks || (r.lampiran_nama ? `Foto: ${r.lampiran_nama}` : r.kartu ? 'Kartu transaksi' : '');
const pesanJson = (r: any, kartu: any = null) => ({
  id: r.id,
  nama: r.nama,
  role: r.role,
  teks: r.teks,
  at: r.created_at.toISOString(),
  saya: !!r.saya,
  lampiran: r.lampiran_path ? { url: fileUrl(r.lampiran_path), nama: r.lampiran_nama ?? 'lampiran' } : null,
  kartu: kartuJson(kartu),
});

/** Who is on the other side of a conversation, for the line under the title. */
async function lawanOf(s: StaffSession, r: Ruang): Promise<string> {
  if (!SEMUA.includes(s.role)) return 'Terhubung: Finance pusat';
  if (r.pihak === 'hs') {
    const hs = await one(`SELECT nama FROM staff WHERE branch_id = $1 AND role = 'headstore' AND active ORDER BY nama LIMIT 1`, [r.branchId]);
    return `Terhubung: ${hs?.nama ?? 'Head store'} (Head store ${r.cabang})`;
  }
  return r.tx?.cs ? `Terhubung: ${r.tx.cs} (CS ${r.cabang})` : `Terhubung: semua CS (${r.cabang})`;
}

export async function chatRoutes(app: FastifyInstance) {
  /** Unread messages for the badge (per kind of room and per party), with the latest unread one for the pop-up. */
  app.get('/api/chat/belum', async (req) => {
    const s = chatOf(req);
    const args = [s.sid, batasCabang(s), pihakOf(s)];
    const where = `p.created_at > now() - make_interval(days => ${HARI_BELUM}) AND ($2::uuid IS NULL OR p.branch_id = $2)
                   AND p.pihak = ANY($3::text[]) AND ${BELUM_SQL}`;
    const rows = await q<{ tx: boolean; pihak: Pihak; n: number }>(
      `SELECT (p.tx_id IS NOT NULL) AS tx, p.pihak, count(*)::int AS n
         FROM chat_pesan p LEFT JOIN chat_baca c ON c.staff_id = $1 AND c.ruang = ${KUNCI_SQL}
        WHERE ${where} GROUP BY 1, 2`,
      args,
    );
    const jumlah = (f: (r: (typeof rows)[number]) => boolean) => rows.filter(f).reduce((a, r) => a + r.n, 0);
    const akhir = await one(
      `SELECT p.id, p.nama, p.role, p.teks, p.lampiran_nama, p.kartu_tx IS NOT NULL AS kartu, p.pihak, ${KUNCI_SQL} AS kunci, p.created_at,
              ${CABANG_SQL('b.nama')} AS cabang, t.no, t.customer->>'nama' AS pelanggan
         FROM chat_pesan p LEFT JOIN chat_baca c ON c.staff_id = $1 AND c.ruang = ${KUNCI_SQL}
         JOIN branches b ON b.id = p.branch_id LEFT JOIN transactions t ON t.id = p.tx_id
        WHERE ${where} ORDER BY p.created_at DESC LIMIT 1`,
      args,
    );
    return {
      tx: jumlah((r) => r.tx),
      cabang: jumlah((r) => !r.tx),
      cs: jumlah((r) => r.pihak === 'cs'),
      hs: jumlah((r) => r.pihak === 'hs'),
      total: jumlah(() => true),
      terbaru: akhir
        ? { id: akhir.id, at: akhir.created_at.toISOString(), kunci: akhir.kunci, nama: akhir.nama, role: akhir.role, teks: cuplik(akhir), judul: akhir.no ? `${akhir.no} · ${akhir.pelanggan ?? ''}` : akhir.cabang }
        : null,
    };
  });

  /**
   * Conversations with messages, latest first. Filters: `jenis=tx|cabang`, `pihak=cs|hs`, `tx=<id>` (one transaction),
   * `q` (branch, transaction no., customer, CS).
   */
  app.get('/api/chat/ruang', async (req) => {
    const s = chatOf(req);
    const { jenis, pihak, tx, q: cari } = (req.query ?? {}) as { jenis?: string; pihak?: string; tx?: string; q?: string };
    const boleh = pihakOf(s).filter((p) => !pihak || p === pihak);
    const txId = tx && /^[0-9a-f-]{36}$/.test(tx) ? tx : null;
    const rows = await q<any>(
      `WITH r AS (
         SELECT p.branch_id, p.tx_id, p.pihak, max(p.created_at) AS terakhir
           FROM chat_pesan p
          WHERE ($1::uuid IS NULL OR p.branch_id = $1) AND p.pihak = ANY($2::text[])
            AND ($5::text IS NULL OR (p.tx_id IS NOT NULL) = ($5 = 'tx')) AND ($6::uuid IS NULL OR p.tx_id = $6)
          GROUP BY 1, 2, 3)
       SELECT r.branch_id, r.tx_id, r.pihak, r.terakhir, ${CABANG_SQL('b.nama')} AS cabang, t.no, t.customer->>'nama' AS pelanggan, st.nama AS cs,
              (SELECT row_to_json(x) FROM (SELECT p.nama, p.role, p.teks, p.lampiran_nama, p.kartu_tx IS NOT NULL AS kartu, p.staff_id = $3 AS saya
                 FROM chat_pesan p WHERE p.branch_id = r.branch_id AND p.tx_id IS NOT DISTINCT FROM r.tx_id AND p.pihak = r.pihak
                ORDER BY p.created_at DESC LIMIT 1) x) AS akhir,
              (SELECT count(*)::int FROM chat_pesan p
                 LEFT JOIN chat_baca c ON c.staff_id = $3 AND c.ruang = ${KUNCI_SQL}
                WHERE p.branch_id = r.branch_id AND p.tx_id IS NOT DISTINCT FROM r.tx_id AND p.pihak = r.pihak
                  AND ${BELUM_SQL.replace('$1', '$3')}) AS belum
         FROM r JOIN branches b ON b.id = r.branch_id LEFT JOIN transactions t ON t.id = r.tx_id LEFT JOIN staff st ON st.id = t.staff_id
        WHERE ($4 = '' OR b.nama ILIKE '%' || $4 || '%' OR b.kode ILIKE '%' || $4 || '%' OR t.no ILIKE '%' || $4 || '%'
               OR t.customer->>'nama' ILIKE '%' || $4 || '%' OR st.nama ILIKE '%' || $4 || '%')
        ORDER BY r.terakhir DESC LIMIT 150`,
      [batasCabang(s), boleh, s.sid, String(cari ?? '').trim().slice(0, 60), jenis === 'tx' || jenis === 'cabang' ? jenis : null, txId],
    );
    return rows.map((r) => ({
      kunci: `${r.tx_id ? `tx:${r.tx_id}` : `cabang:${r.branch_id}`}:${r.pihak}`,
      jenis: r.tx_id ? 'tx' : 'cabang',
      pihak: r.pihak,
      judul: r.tx_id ? `${r.no} · ${r.pelanggan ?? ''}` : r.cabang,
      sub: r.tx_id ? r.cabang : r.pihak === 'hs' ? 'Head store' : 'Semua CS',
      akhir: r.akhir ? { nama: r.akhir.nama, role: r.akhir.role, saya: r.akhir.saya, teks: cuplik(r.akhir) } : null,
      at: r.terakhir.toISOString(),
      belum: r.belum,
    }));
  });

  /** Transactions and branches to start a conversation about ("Pesan baru"). */
  app.get('/api/chat/cari', async (req) => {
    const s = chatOf(req);
    const cari = String((req.query as any)?.q ?? '').trim().slice(0, 60);
    const batas = batasCabang(s);
    const tx = await q<any>(
      `${TX_SQL} WHERE ($1::uuid IS NULL OR t.branch_id = $1) AND t.status <> 'batal'
          AND ($2 = '' OR t.no ILIKE '%' || $2 || '%' OR t.customer->>'nama' ILIKE '%' || $2 || '%')
        ORDER BY t.created_at DESC LIMIT 8`,
      [batas, cari],
    );
    const cabang = await q(
      `SELECT id, ${CABANG_SQL('nama')} AS nama FROM branches WHERE CASE WHEN $1::uuid IS NULL THEN kode <> 'PST' ELSE id = $1 END
          AND ($2 = '' OR nama ILIKE '%' || $2 || '%' OR kode ILIKE '%' || $2 || '%') ORDER BY nama LIMIT 8`,
      [batas, cari],
    );
    return { tx: tx.map(kartuJson), cabang };
  });

  /** Messages of a conversation (the last 200, or those after `sejak`); opening it marks it read. */
  app.get('/api/chat/pesan', async (req) => {
    const s = chatOf(req);
    const { ruang, sejak } = (req.query ?? {}) as { ruang?: string; sejak?: string };
    const r = await ruangOf(s, String(ruang ?? ''));
    const dari = sejak && !Number.isNaN(Date.parse(sejak)) ? new Date(sejak) : null;
    const rows = await q<any>(
      `SELECT * FROM (
         SELECT id, nama, role, teks, lampiran_path, lampiran_nama, kartu_tx, created_at, staff_id = $4 AS saya FROM chat_pesan
          WHERE branch_id = $1 AND tx_id IS NOT DISTINCT FROM $2::uuid AND pihak = $5
            AND ($3::timestamptz IS NULL OR date_trunc('milliseconds', created_at) > $3)
          ORDER BY created_at DESC LIMIT 200) x ORDER BY created_at`,
      [r.branchId, r.txId, dari, s.sid, r.pihak],
    );
    const idKartu = [...new Set(rows.map((p) => p.kartu_tx).filter(Boolean))];
    const kartu = idKartu.length ? await q<any>(`${TX_SQL} WHERE t.id = ANY($1::uuid[])`, [idKartu]) : [];
    await q(
      `INSERT INTO chat_baca (staff_id, ruang, dibaca_at) VALUES ($1, $2, now())
       ON CONFLICT (staff_id, ruang) DO UPDATE SET dibaca_at = now()`,
      [s.sid, r.kunci],
    );
    return {
      kunci: r.kunci,
      jenis: r.jenis,
      pihak: r.pihak,
      judul: r.tx ? `${r.tx.no} · ${r.tx.pelanggan ?? ''}` : r.cabang,
      sub: dari ? '' : await lawanOf(s, r),
      tx: kartuJson(r.tx),
      pesan: rows.map((p) => pesanJson(p, kartu.find((k) => k.id === p.kartu_tx))),
    };
  });

  app.post('/api/chat/pesan', { bodyLimit: 12 * 1024 * 1024 }, async (req) => {
    const s = chatOf(req);
    const b = (req.body ?? {}) as { ruang?: string; teks?: string; lampiran?: string; lampiranNama?: string; kartu?: string };
    const r = await ruangOf(s, String(b.ruang ?? ''));
    const teks = String(b.teks ?? '').replace(/\r/g, '').trim().slice(0, 2000);
    let kartu: any = null;
    if (b.kartu) {
      kartu = await one(`${TX_SQL} WHERE t.id = $1`, [String(b.kartu)]).catch(() => null);
      if (!kartu || kartu.branch_id !== r.branchId) throw bad('Transaksi untuk kartu tidak ditemukan di cabang ini');
    }
    let lampiran: string | null = null;
    let lampiranNama: string | null = null;
    if (b.lampiran) {
      const f = decodeUpload(b.lampiran, true);
      lampiran = await saveFile('chat', f.buf, f.ext);
      lampiranNama = String(b.lampiranNama ?? '').replace(/[\\/\r\n]/g, ' ').trim().slice(0, 120) || `lampiran.${f.ext}`;
    }
    if (!teks && !lampiran && !kartu) throw bad('Pesan kosong');
    const row = await one(
      `INSERT INTO chat_pesan (branch_id, tx_id, pihak, staff_id, nama, role, teks, lampiran_path, lampiran_nama, kartu_tx)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, nama, role, teks, lampiran_path, lampiran_nama, created_at, true AS saya`,
      [r.branchId, r.txId, r.pihak, s.sid, s.nama, s.role, teks, lampiran, lampiranNama, kartu?.id ?? null],
    );
    await q(
      `INSERT INTO chat_baca (staff_id, ruang, dibaca_at) VALUES ($1, $2, now())
       ON CONFLICT (staff_id, ruang) DO UPDATE SET dibaca_at = now()`,
      [s.sid, r.kunci],
    );
    return { ...pesanJson(row, kartu), kunci: r.kunci };
  });

  /** Branches this account can open a branch chat with (finance: all; branch staff: its own). */
  app.get('/api/chat/cabang', async (req) => {
    const s = chatOf(req);
    const batas = batasCabang(s);
    return q(`SELECT id, kode, nama FROM branches WHERE CASE WHEN $1::uuid IS NULL THEN kode <> 'PST' ELSE id = $1 END ORDER BY nama`, [batas]);
  });
}
