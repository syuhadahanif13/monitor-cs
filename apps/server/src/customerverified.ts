// Customer verified Monitor-CS -> Rapig/antrian (keputusan Haruki 2026-12-23).
//
// Monitor-CS sumber kebenaran verifikasi KTP/IDV. Setiap customer yang
// terverifikasi (candidate standalone, transaksi verified, backfill customer
// lama) diterbitkan sebagai event ke rapig-system POST /customer-verified
// lewat outbox customer_verified_outbox (migrasi 0026): event tidak hilang
// bila rapig-system/RabbitMQ mati sesaat, publisher leader me-retry dengan
// backoff. Override tanpa IDV tidak pernah diterbitkan.
//
// Payload TIDAK membawa NIK, foto/path KTP, atau HP plaintext: hanya
// phone_hash (sha256 digit ternormalisasi 0… -> 62…) + phone_mask 08xx****xxxx.
// version = epoch ms yang stabil untuk keadaan yang sama (maksimum
// updated_at/verified_at/last_tx_at customer), updated_at = ISO version itu,
// sehingga enqueue/backfill ulang menghasilkan payload persis sama dan
// dedupe_key outbox menolak duplikatnya.
import crypto from 'node:crypto';
import { q } from './db.ts';
import { rapigCustomerVerified, rapigSystemConfigured } from './rapig.ts';

export type CustomerVerifiedEvent = 'customer.verified' | 'customer.deleted';

export interface CustomerVerifiedPayload {
  event: CustomerVerifiedEvent;
  /** ID candidate antrian; null untuk customer dari transaksi/backfill. */
  id: string | null;
  /** customers.public_id (uuid) — kunci utama customer verified. */
  monitor_customer_id: string;
  name: string;
  phone_hash: string;
  phone_mask: string;
  branch_code: string | null;
  branch_name: string | null;
  status: 'verified' | 'deleted';
  verified_at: string | null;
  last_visit_at: string | null;
  verified_by: string;
  version: number;
  updated_at: string;
}

/** Digit HP ternormalisasi "62…": 08… -> 628…, 8… -> 628…, +62… tetap. Null bila tidak masuk akal. */
export function normalizePhoneDigits(phone: string | null | undefined): string | null {
  const d = String(phone ?? '').replace(/\D/g, '');
  const n = d.startsWith('62') ? d : d.startsWith('0') ? `62${d.slice(1)}` : d.startsWith('8') ? `62${d}` : '';
  return /^62\d{8,13}$/.test(n) ? n : null;
}

/** sha256 digit ternormalisasi (0 -> 62), sama dengan hash candidate antrian/Rapig. */
export function phoneHash(phone: string | null | undefined): string | null {
  const d = normalizePhoneDigits(phone);
  return d ? crypto.createHash('sha256').update(d).digest('hex') : null;
}

/** 62812…3456 -> 0812****3456 */
export function phoneMask(phone: string | null | undefined): string | null {
  const d = normalizePhoneDigits(phone);
  if (!d) return null;
  const lokal = `0${d.slice(2)}`;
  return `${lokal.slice(0, 4)}****${lokal.slice(-4)}`;
}

const iso = (v: Date | string | null | undefined): string | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const ms = (v: Date | string | null | undefined): number => {
  const s = iso(v);
  return s ? Date.parse(s) : 0;
};

export interface CustomerVerifiedInput {
  event?: CustomerVerifiedEvent;
  candidateId?: string | null;
  monitorCustomerId: string;
  name: string;
  phone: string | null | undefined;
  branchCode?: string | null;
  branchName?: string | null;
  verifiedAt?: Date | string | null;
  lastVisitAt?: Date | string | null;
  verifiedBy: string;
  /** Epoch ms; stabil untuk keadaan yang sama. */
  version: number;
}

/** Payload kanonik; null bila HP tidak valid (tanpa HP customer tidak bisa dicari di antrian). */
export function buildCustomerVerifiedPayload(input: CustomerVerifiedInput): CustomerVerifiedPayload | null {
  const hash = phoneHash(input.phone);
  const mask = phoneMask(input.phone);
  if (!hash || !mask || !input.monitorCustomerId || !input.name?.trim()) return null;
  const event = input.event ?? 'customer.verified';
  const version = Math.floor(input.version);
  return {
    event,
    id: input.candidateId ?? null,
    monitor_customer_id: input.monitorCustomerId,
    name: input.name.trim().toUpperCase(),
    phone_hash: hash,
    phone_mask: mask,
    branch_code: input.branchCode?.trim() || null,
    branch_name: input.branchName?.trim() || null,
    status: event === 'customer.deleted' ? 'deleted' : 'verified',
    verified_at: iso(input.verifiedAt),
    last_visit_at: iso(input.lastVisitAt),
    verified_by: input.verifiedBy,
    version,
    updated_at: new Date(version).toISOString(),
  };
}

export const dedupeKeyOf = (payload: CustomerVerifiedPayload): string =>
  crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');

type QueryFn = (sql: string, params?: unknown[]) => Promise<any[]>;

/**
 * Masukkan event ke outbox (dalam transaksi pemanggil bila qfn dari client).
 * Mengembalikan payload + id baris baru; id null = payload yang sama persis
 * sudah pernah di-enqueue (dedupe). Null = HP tidak valid, tidak di-enqueue.
 */
export async function enqueueCustomerVerified(
  qfn: QueryFn,
  input: CustomerVerifiedInput,
): Promise<{ payload: CustomerVerifiedPayload; outboxId: string | null } | null> {
  const payload = buildCustomerVerifiedPayload(input);
  if (!payload) return null;
  const rows = await qfn(
    `INSERT INTO customer_verified_outbox
       (dedupe_key, event_type, candidate_id, monitor_customer_id, payload, version)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING id`,
    [dedupeKeyOf(payload), payload.event, payload.id, payload.monitor_customer_id, JSON.stringify(payload), payload.version],
  );
  return { payload, outboxId: rows[0]?.id ?? null };
}

interface CustomerRow {
  public_id: string;
  nama: string;
  hp: string | null;
  verified_at: Date | string | null;
  last_tx_at: Date | string | null;
  updated_at: Date | string | null;
  branch_code: string | null;
  branch_name: string | null;
  candidate_id: string | null;
  candidate_branch_code: string | null;
  candidate_branch_name: string | null;
  candidate_verified_by: string | null;
  candidate_verified_at: Date | string | null;
  audit_actor: string | null;
}

// Customer + cabang transaksi terakhir + candidate terakhir + aktor audit
// idv.verified terakhir. Dipakai backfill dan enqueue sesudah transaksi,
// supaya keduanya menghasilkan payload yang sama persis (dedupe).
const CUSTOMER_SELECT = `
  SELECT c.public_id, c.nama, c.hp, c.verified_at, c.last_tx_at, c.updated_at,
         b.kode AS branch_code, b.nama AS branch_name,
         ck.candidate_id, ck.branch_code AS candidate_branch_code,
         ck.branch_name AS candidate_branch_name, ck.verified_by AS candidate_verified_by,
         ck.verified_at AS candidate_verified_at,
         (SELECT a.actor FROM audit_log a
           WHERE a.action = 'idv.verified'
             AND c.idv_reference IS NOT NULL
             AND a.data->>'referenceNumber' = c.idv_reference
           ORDER BY a.at DESC LIMIT 1) AS audit_actor
    FROM customers c
    LEFT JOIN LATERAL (
      SELECT t.branch_id FROM transactions t
       WHERE t.customer->>'nik' = c.nik
       ORDER BY t.created_at DESC LIMIT 1
    ) lt ON true
    LEFT JOIN branches b ON b.id = lt.branch_id
    LEFT JOIN LATERAL (
      SELECT candidate_id, branch_code, branch_name, verified_by, verified_at
        FROM candidate_ktp_verifications
       WHERE monitor_customer_id = c.public_id
       ORDER BY verified_at DESC LIMIT 1
    ) ck ON true`;

function inputFromRow(r: CustomerRow, opts: { candidateId?: string | null; verifiedBy?: string; branchCode?: string | null; branchName?: string | null } = {}): CustomerVerifiedInput {
  const version = Math.max(ms(r.updated_at), ms(r.verified_at), ms(r.last_tx_at));
  const lastVisit = Math.max(ms(r.last_tx_at), ms(r.verified_at), ms(r.candidate_verified_at));
  return {
    candidateId: opts.candidateId ?? r.candidate_id,
    monitorCustomerId: r.public_id,
    name: r.nama,
    phone: r.hp,
    branchCode: opts.branchCode ?? r.branch_code ?? r.candidate_branch_code,
    branchName: opts.branchName ?? r.branch_name ?? r.candidate_branch_name,
    verifiedAt: r.verified_at,
    lastVisitAt: lastVisit ? new Date(lastVisit) : null,
    verifiedBy: opts.verifiedBy ?? r.audit_actor ?? r.candidate_verified_by ?? 'monitor-cs',
    version,
  };
}

/**
 * Enqueue customer verified yang sudah ada di tabel customers (sesudah
 * transaksi verified). Cabang = cabang transaksi terakhir (baru dibuat),
 * verified_by = petugas transaksi. Null bila customer belum verified,
 * referensi IDV-UJI (dummy), atau HP tidak valid.
 */
export async function enqueueVerifiedCustomerByNik(
  nik: string,
  opts: { verifiedBy: string },
): Promise<{ payload: CustomerVerifiedPayload; outboxId: string | null } | null> {
  const rows = await q<CustomerRow>(
    `${CUSTOMER_SELECT}
      WHERE c.nik = $1 AND c.verified_at IS NOT NULL
        AND COALESCE(c.idv_reference, '') NOT LIKE 'IDV-UJI%'`,
    [nik],
  );
  if (!rows[0]) return null;
  return enqueueCustomerVerified(q, inputFromRow(rows[0], { verifiedBy: opts.verifiedBy }));
}

/** Nama watermark backfill di tabel job_watermark (migrasi 0031). */
export const BACKFILL_WATERMARK = 'customer_verified_backfill';
// Transaksi yang lama berjalan bisa commit dengan updated_at sedikit di belakang watermark: baca ulang
// 5 menit ke belakang. Yang sudah ada ditolak dedupe_key, jadi tumpang-tindih ini tidak menggandakan event.
const TUMPANG_TINDIH = "interval '5 minutes'";

/**
 * Backfill customer verified (verified_at terisi, referensi bukan IDV-UJI, NIK 16 digit) ke outbox.
 * Pakai watermark: hanya customer yang baru atau berubah (customers.updated_at, yang juga bergeser setiap
 * transaksinya berubah) sejak putaran sebelumnya. Putaran pertama (belum ada watermark) atau full=true
 * membaca semua. Idempoten lewat dedupe_key. Mengembalikan jumlah baris outbox baru.
 */
export async function backfillCustomerVerified(log: (m: string) => void = () => {}, opts: { full?: boolean } = {}): Promise<number> {
  const wm = opts.full ? null : ((await q<{ value: Date }>('SELECT value FROM job_watermark WHERE name = $1', [BACKFILL_WATERMARK]))[0]?.value ?? null);
  const rows = await q<CustomerRow>(
    `${CUSTOMER_SELECT}
      WHERE c.verified_at IS NOT NULL
        AND COALESCE(c.idv_reference, '') NOT LIKE 'IDV-UJI%'
        AND c.nik ~ '^[0-9]{16}$'
        ${wm ? `AND c.updated_at > $1::timestamptz - ${TUMPANG_TINDIH}` : ''}
      ORDER BY c.updated_at`,
    wm ? [wm] : [],
  );
  let baru = 0;
  let tanpaHp = 0;
  let tertinggi = 0;
  for (const r of rows) {
    const hasil = await enqueueCustomerVerified(q, inputFromRow(r));
    if (!hasil) tanpaHp++;
    else if (hasil.outboxId) baru++;
    tertinggi = Math.max(tertinggi, ms(r.updated_at));
  }
  // Maju hanya sesudah semua baris putaran ini masuk outbox; gagal di tengah = putaran berikutnya mengulang.
  if (tertinggi)
    await q(
      `INSERT INTO job_watermark (name, value) VALUES ($1, $2)
       ON CONFLICT (name) DO UPDATE SET value = GREATEST(job_watermark.value, EXCLUDED.value), updated_at = now()`,
      [BACKFILL_WATERMARK, new Date(tertinggi)],
    );
  if (baru || tanpaHp)
    log(`[customer-verified] backfill${wm ? '' : ' penuh'}: ${rows.length} customer verified, ${baru} event baru, ${tanpaHp} tanpa HP valid (dilewati)`);
  return baru;
}

const workerId = `${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
let started = false;
let draining = false;
let lastBackfill = 0;
let warnedUnconfigured = false;

/** Satu putaran kirim outbox -> rapig-system. Diekspor untuk tes. */
export async function drainCustomerVerifiedOutbox(
  post: (payload: CustomerVerifiedPayload) => Promise<unknown> = rapigCustomerVerified,
  log: (m: string) => void = console.log,
): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  for (;;) {
    const rows = await q<{ id: string; payload: CustomerVerifiedPayload; attempts: number }>(
      `UPDATE customer_verified_outbox
          SET locked_at = now(), locked_by = $1, attempts = attempts + 1, updated_at = now()
        WHERE id IN (
          SELECT id FROM customer_verified_outbox
           WHERE published_at IS NULL AND available_at <= now()
             AND (locked_at IS NULL OR locked_at < now() - interval '2 minutes')
           ORDER BY created_at LIMIT 50 FOR UPDATE SKIP LOCKED)
        RETURNING id, payload, attempts`,
      [workerId],
    );
    if (!rows.length) break;
    for (const row of rows) {
      try {
        await post(row.payload);
        await q(
          `UPDATE customer_verified_outbox
              SET published_at = now(), locked_at = NULL, locked_by = NULL, last_error = NULL, updated_at = now()
            WHERE id = $1`,
          [row.id],
        );
        sent++;
      } catch (e: any) {
        failed++;
        const backoffSec = Math.min(300, 2 ** Math.min(row.attempts, 8));
        await q(
          `UPDATE customer_verified_outbox
              SET locked_at = NULL, locked_by = NULL, last_error = $2,
                  available_at = now() + ($3 || ' seconds')::interval, updated_at = now()
            WHERE id = $1`,
          [row.id, String(e?.message ?? e).slice(0, 500), String(backoffSec)],
        ).catch(() => {});
        log(`[customer-verified] kirim gagal (${e?.message ?? e}) — retry dari outbox ${backoffSec}s lagi`);
      }
    }
    if (rows.length < 50) break;
  }
  return { sent, failed };
}

/**
 * Publisher leader: backfill saat start (lalu berkala 15 menit, hanya yang berubah sejak watermark) + drain
 * outbox tiap 5 detik. Tanpa RAPIG_SYSTEM_* event tetap terkumpul di outbox
 * dan terkirim begitu env terisi; tidak ada yang hilang.
 */
export function startCustomerVerifiedPublisher(log: (m: string) => void = console.log) {
  if (started) return;
  started = true;
  const tick = async () => {
    if (draining) return;
    draining = true;
    try {
      if (Date.now() - lastBackfill >= 15 * 60_000) {
        lastBackfill = Date.now();
        await backfillCustomerVerified(log).catch((e: any) => log(`[customer-verified] backfill gagal: ${e.message}`));
      }
      if (!rapigSystemConfigured()) {
        if (!warnedUnconfigured) {
          warnedUnconfigured = true;
          log('[customer-verified] RAPIG_SYSTEM_URL/TOKEN kosong — event customer verified menunggu di outbox');
        }
        return;
      }
      await drainCustomerVerifiedOutbox(rapigCustomerVerified, log);
    } catch (e: any) {
      log(`[customer-verified] publisher gagal: ${e.message}`);
    } finally {
      draining = false;
    }
  };
  log('[customer-verified] publisher aktif (outbox -> rapig-system /customer-verified)');
  void tick();
  setInterval(() => void tick(), 5_000).unref?.();
}
