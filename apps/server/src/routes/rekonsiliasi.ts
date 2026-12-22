// Rekonsiliasi bank (finance pusat and admin pusat): import the company account's statement, match each movement to
// the payment it belongs to (automatically, or by hand), mark the rest as not a payment (bank fees, deposits), and
// list transfers recorded as paid that no bank movement confirms yet.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { audit, one, q } from '../db.ts';
import { HttpError, bad, staffOf } from './bersama.ts';
import { FileMutasiError, JUMLAH_TRANSFER, bacaMutasi, cocokkanOtomatis, kunciMutasi, skor } from '../rekonsiliasi.ts';

const UUID = /^[0-9a-f-]{36}$/;
const tglOk = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);

export async function rekonsiliasiRoutes(app: FastifyInstance) {
  /** Every finance account (all access) and admin pusat. */
  const pusatOf = async (req: FastifyRequest) => {
    const s = staffOf(req);
    if (s.role !== 'finance' && s.role !== 'superadmin') throw new HttpError(403, 'Khusus finance');
    return s;
  };
  const mutasiOf = async (id: string) => {
    const m = UUID.test(id) ? await one('SELECT id, rekening, tanggal::text AS tanggal, keterangan, arah, jumlah, tx_id, cocok_oleh, abaikan_alasan FROM bank_mutasi WHERE id = $1', [id]) : null;
    if (!m) throw new HttpError(404, 'Mutasi tidak ditemukan');
    return m;
  };
  // A split payment (part cash) is on the bank statement with its transfer part only: that is the amount matched here.
  const TX = `t.id, t.no, t.jenis, ${JUMLAH_TRANSFER} AS total, t.paid_at, t.paid_by_nama, t.customer->>'nama' AS nama, t.bank, b.nama AS cabang`;

  app.get('/api/finance/rekonsiliasi', async (req) => {
    await pusatOf(req);
    const f = req.query as { rekening?: string; status?: string; dari?: string; sampai?: string; q?: string };
    const dari = tglOk(f.dari);
    const sampai = tglOk(f.sampai);
    const rekening = f.rekening?.trim() || null;
    const status = ['belum', 'cocok', 'abaikan'].includes(f.status ?? '') ? f.status! : null;
    const cari = f.q?.trim() || null;
    const where = `($1::text IS NULL OR m.rekening = $1) AND ($2::date IS NULL OR m.tanggal >= $2) AND ($3::date IS NULL OR m.tanggal <= $3)`;
    const rows = await q(
      `SELECT m.id, m.rekening, m.tanggal::text AS tanggal, m.keterangan, m.arah, m.jumlah, m.saldo, m.cocok_oleh, m.cocok_at, m.abaikan_alasan, m.abaikan_nama,
              CASE WHEN t.id IS NULL THEN NULL ELSE json_build_object('id', t.id, 'no', t.no, 'jenis', t.jenis, 'total', ${JUMLAH_TRANSFER}, 'paid_at', t.paid_at,
                     'paid_by_nama', t.paid_by_nama, 'nama', t.customer->>'nama', 'bank', t.bank, 'cabang', b.nama) END AS tx
         FROM bank_mutasi m LEFT JOIN transactions t ON t.id = m.tx_id LEFT JOIN branches b ON b.id = t.branch_id
        WHERE ${where}
          AND ($4::text IS NULL OR ($4 = 'belum' AND m.tx_id IS NULL AND m.abaikan_alasan IS NULL) OR ($4 = 'cocok' AND m.tx_id IS NOT NULL) OR ($4 = 'abaikan' AND m.abaikan_alasan IS NOT NULL))
          AND ($5::text IS NULL OR m.keterangan ILIKE '%' || $5 || '%' OR t.no ILIKE '%' || $5 || '%' OR m.jumlah::text = regexp_replace($5, '\\D', '', 'g'))
        ORDER BY m.tanggal DESC, m.created_at DESC LIMIT 1000`,
      [rekening, dari, sampai, status, cari],
    );
    const ringkasan = await one(
      `SELECT count(*)::int AS n,
              count(*) FILTER (WHERE m.tx_id IS NOT NULL)::int AS cocok,
              count(*) FILTER (WHERE m.abaikan_alasan IS NOT NULL)::int AS abaikan,
              count(*) FILTER (WHERE m.tx_id IS NULL AND m.abaikan_alasan IS NULL)::int AS belum,
              COALESCE(sum(m.jumlah) FILTER (WHERE m.arah = 'keluar'), 0)::bigint AS keluar,
              COALESCE(sum(m.jumlah) FILTER (WHERE m.arah = 'masuk'), 0)::bigint AS masuk,
              min(m.tanggal)::text AS pertama, max(m.tanggal)::text AS terakhir
         FROM bank_mutasi m WHERE ${where}`,
      [rekening, dari, sampai],
    );
    // Transfers recorded as paid that no bank movement confirms (only from the first imported day: before that there
    // is no statement to compare with).
    const mulai = dari && ringkasan.pertama ? (dari > ringkasan.pertama ? dari : ringkasan.pertama) : (dari ?? ringkasan.pertama);
    const tanpaMutasi = mulai
      ? await q(
          `SELECT ${TX} FROM transactions t JOIN branches b ON b.id = t.branch_id
            WHERE NOT t.demo AND t.paid_at IS NOT NULL AND t.status IN ('dibayar','lunas') AND t.pembayaran->>'metode' IS DISTINCT FROM 'tunai'
              AND t.jenis IN ('jual','beli') AND t.invalid_at IS NULL
              AND (t.paid_at AT TIME ZONE 'Asia/Jakarta')::date >= $1::date
              AND ($2::date IS NULL OR (t.paid_at AT TIME ZONE 'Asia/Jakarta')::date <= $2::date)
              AND NOT EXISTS (SELECT 1 FROM bank_mutasi m WHERE m.tx_id = t.id)
            ORDER BY t.paid_at DESC LIMIT 500`,
          [mulai, sampai ?? ringkasan.terakhir],
        )
      : [];
    const daftarRekening = (await q(`SELECT rekening, count(*)::int AS n, max(tanggal)::text AS terakhir FROM bank_mutasi GROUP BY rekening ORDER BY max(created_at) DESC`)).map((r) => ({
      ...r,
    }));
    const impor = await q(`SELECT id, rekening, nama_file, n_baris, n_baru, n_cocok, oleh, created_at FROM bank_impor ORDER BY created_at DESC LIMIT 10`);
    const num = <T extends Record<string, unknown>>(r: T) => ({ ...r, total: Number(r.total) });
    return {
      rekening: daftarRekening,
      impor,
      ringkasan: { ...ringkasan, keluar: Number(ringkasan.keluar), masuk: Number(ringkasan.masuk) },
      sejak: mulai,
      rows: rows.map((r) => ({ ...r, jumlah: Number(r.jumlah), saldo: r.saldo == null ? null : Number(r.saldo), tx: r.tx ? num(r.tx) : null })),
      tanpaMutasi: tanpaMutasi.map(num),
    };
  });

  // Import a statement file (CSV / XLSX as a data URL). Rows already imported (same account, date, amount,
  // description) are skipped, so the same or an overlapping statement can be imported again.
  app.post('/api/finance/rekonsiliasi/impor', { bodyLimit: 15 * 1024 * 1024 }, async (req) => {
    const s = await pusatOf(req);
    const b = (req.body ?? {}) as { rekening?: string; file?: string; namaFile?: string; tahun?: number };
    const rekening = String(b.rekening ?? '').trim().slice(0, 80);
    if (!rekening) throw bad('Isi nama rekening perusahaan, mis. "BCA 123-456-7890"');
    const m = /^data:[^;]*;base64,(.+)$/.exec(String(b.file ?? ''));
    if (!m) throw bad('Pilih file mutasi (CSV atau Excel)');
    const buf = Buffer.from(m[1], 'base64');
    let hasil;
    try {
      hasil = await bacaMutasi(buf, Number(b.tahun) || new Date().getFullYear());
    } catch (e) {
      if (e instanceof FileMutasiError) throw bad(e.message);
      throw bad('File tidak bisa dibaca sebagai CSV atau Excel');
    }
    const kunci = kunciMutasi(rekening, hasil.rows);
    const imp = await one(`INSERT INTO bank_impor (rekening, nama_file, n_baris, n_baru, oleh) VALUES ($1,$2,$3,0,$4) RETURNING id`, [
      rekening,
      String(b.namaFile ?? '').slice(0, 200) || null,
      hasil.rows.length,
      s.nama,
    ]);
    let baru = 0;
    for (let i = 0; i < hasil.rows.length; i++) {
      const r = hasil.rows[i];
      const x = await q(
        `INSERT INTO bank_mutasi (impor_id, rekening, tanggal, keterangan, arah, jumlah, saldo, kunci) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (kunci) DO NOTHING RETURNING id`,
        [imp.id, rekening, r.tanggal, r.keterangan.slice(0, 500), r.arah, r.jumlah, r.saldo, kunci[i]],
      );
      baru += x.length;
    }
    const cocok = await cocokkanOtomatis();
    await q('UPDATE bank_impor SET n_baru = $2, n_cocok = $3 WHERE id = $1', [imp.id, baru, cocok]);
    await audit(null, `${s.nama} (${s.role})`, 'rekon.impor', { rekening, file: b.namaFile ?? null, baris: hasil.rows.length, baru, cocok, dilewati: hasil.dilewati });
    return { baris: hasil.rows.length, baru, cocok, dilewati: hasil.dilewati, kolom: hasil.kolom };
  });

  // Run the automatic matching again (payouts recorded after the statement was imported).
  app.post('/api/finance/rekonsiliasi/cocokkan', async (req) => {
    const s = await pusatOf(req);
    const cocok = await cocokkanOtomatis();
    if (cocok) await audit(null, `${s.nama} (${s.role})`, 'rekon.otomatis', { cocok });
    return { cocok };
  });

  // Payments a movement could belong to, best fit first: same kind, unmatched; same amount first, then nearest amount.
  app.get('/api/finance/rekonsiliasi/:id/kandidat', async (req) => {
    await pusatOf(req);
    const m = await mutasiOf((req.params as { id: string }).id);
    const cari = String((req.query as { q?: string }).q ?? '').trim() || null;
    const rows = await q(
      `SELECT ${TX}, ((t.paid_at AT TIME ZONE 'Asia/Jakarta')::date - $2::date) AS selisih
         FROM transactions t JOIN branches b ON b.id = t.branch_id
        WHERE NOT t.demo AND t.paid_at IS NOT NULL AND t.status IN ('dibayar','lunas') AND t.pembayaran->>'metode' IS DISTINCT FROM 'tunai'
          AND t.jenis = $3 AND NOT EXISTS (SELECT 1 FROM bank_mutasi x WHERE x.tx_id = t.id)
          AND ($4::text IS NOT NULL OR (t.paid_at AT TIME ZONE 'Asia/Jakarta')::date BETWEEN $2::date - 14 AND $2::date + 14)
          AND ($4::text IS NULL OR t.no ILIKE '%' || $4 || '%' OR t.customer->>'nama' ILIKE '%' || $4 || '%')
        ORDER BY (${JUMLAH_TRANSFER} = $1) DESC, abs(${JUMLAH_TRANSFER} - $1), t.paid_at DESC LIMIT 30`,
      [m.jumlah, m.tanggal, m.arah === 'keluar' ? 'jual' : 'beli', cari],
    );
    return rows.map((r) => ({
      ...r,
      total: Number(r.total),
      sama: Number(r.total) === Number(m.jumlah),
      skor: skor(m.keterangan, { nama: r.nama, atasNama: r.bank?.atasNama ?? null, norek: r.bank?.norek ?? null, selisihHari: r.selisih }),
    }));
  });

  app.post('/api/finance/rekonsiliasi/:id/cocok', async (req) => {
    const s = await pusatOf(req);
    const m = await mutasiOf((req.params as { id: string }).id);
    const txId = String((req.body as { txId?: string })?.txId ?? '');
    const t = UUID.test(txId) ? await one(`SELECT t.id, t.no, t.jenis, ${JUMLAH_TRANSFER} AS total, t.paid_at, t.status, t.pembayaran FROM transactions t WHERE t.id = $1`, [txId]) : null;
    if (!t) throw bad('Transaksi tidak ditemukan');
    if (t.jenis !== (m.arah === 'keluar' ? 'jual' : 'beli')) throw bad(m.arah === 'keluar' ? 'Dana keluar hanya untuk pembayaran ke penjual' : 'Dana masuk hanya untuk pembayaran pembeli logam mulia');
    if (!t.paid_at || !['dibayar', 'lunas'].includes(t.status)) throw bad('Transaksi ini belum dicatat dibayar');
    if (m.abaikan_alasan) throw bad('Mutasi ini ditandai bukan pembayaran; batalkan dulu');
    const r = await q(
      `UPDATE bank_mutasi SET tx_id = $2, cocok_oleh = $3, cocok_at = now() WHERE id = $1 AND tx_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM bank_mutasi x WHERE x.tx_id = $2) RETURNING id`,
      [m.id, t.id, s.nama],
    );
    if (!r.length) throw bad('Mutasi atau transaksi ini sudah dicocokkan');
    await audit(t.id, `${s.nama} (${s.role})`, 'rekon.cocok', { mutasi: m.id, rekening: m.rekening, tanggal: m.tanggal, jumlah: Number(m.jumlah), selisih: Number(t.total) - Number(m.jumlah) });
    return { ok: true };
  });

  app.post('/api/finance/rekonsiliasi/:id/lepas', async (req) => {
    const s = await pusatOf(req);
    const m = await mutasiOf((req.params as { id: string }).id);
    if (!m.tx_id) throw bad('Mutasi ini belum dicocokkan');
    await q(`UPDATE bank_mutasi SET tx_id = NULL, cocok_oleh = NULL, cocok_at = NULL WHERE id = $1`, [m.id]);
    await audit(m.tx_id, `${s.nama} (${s.role})`, 'rekon.lepas', { mutasi: m.id, sebelumnya: m.cocok_oleh });
    return { ok: true };
  });

  // Not a payment of a transaction (bank fee, cash deposit, transfer between own accounts): nothing to match.
  app.post('/api/finance/rekonsiliasi/:id/abaikan', async (req) => {
    const s = await pusatOf(req);
    const m = await mutasiOf((req.params as { id: string }).id);
    const alasan = (req.body as { alasan?: string | null })?.alasan;
    if (alasan == null) {
      await q(`UPDATE bank_mutasi SET abaikan_alasan = NULL, abaikan_nama = NULL WHERE id = $1`, [m.id]);
      await audit(null, `${s.nama} (${s.role})`, 'rekon.abaikan_batal', { mutasi: m.id });
      return { ok: true };
    }
    const a = String(alasan).trim().slice(0, 200);
    if (a.length < 3) throw bad('Tulis alasannya, mis. "biaya admin bank"');
    if (m.tx_id) throw bad('Mutasi ini sudah dicocokkan dengan transaksi');
    await q(`UPDATE bank_mutasi SET abaikan_alasan = $2, abaikan_nama = $3 WHERE id = $1`, [m.id, a, s.nama]);
    await audit(null, `${s.nama} (${s.role})`, 'rekon.abaikan', { mutasi: m.id, alasan: a });
    return { ok: true };
  });
}
