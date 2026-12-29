// API CRM (read-only) — tim CRM menarik data pelanggan yang datang ke toko beserta kunjungannya.
// Dokumentasi: docs/CRM-API.md · spesifikasi: apps/server/crm-api/openapi.yaml (disajikan di /api/crm/v1/openapi.yaml).
//
// Prinsip:
//  - Angka (berat, kadar, nilai) dihitung dengan fungsi yang sama dengan nota & laporan
//    (@rajaemas/shared), jadi hasil API selalu sama dengan dokumen yang diterima pelanggan.
//  - Sinkronisasi bertahap: ?updated_since=…, urutan stabil (updated_at, kunci), kursor halaman.
//  - Kunci API per tim/sistem, bisa dibatasi ke satu cabang, bisa dicabut; setiap akses dicatat.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  DOC_TITLE,
  GOOGLE_REVIEW_LABEL,
  JENIS_TX_LABEL,
  SUBTIPE_JUAL,
  labelJenisTx,
  subtipeJual,
  STATUS_LABEL,
  stepLabel,
  beratBersih,
  finalPhase,
  hargaItem,
  hasNota,
  kadar,
  kadarAcuan,
  labelAcuan,
  subNo,
  karatAcuan,
  nilaiPhase,
  nilaiEmasTx,
  potonganMeterai,
  potonganTransfer,
  totalTx,
  waNumber,
  teksPembatalan,
  type Item,
  type PhaseData,
  type Transaction,
} from '@rajaemas/shared';
import { one, q } from './db.ts';
import { loadTxMany } from './txview.ts';
import { randomToken } from './auth.ts';
import { fileUrl } from './storage.ts';
import { BERLAKU } from './antrian.ts';
import { env } from './env.ts';
import { AWAL_IONBIT, statusTarikIonbit } from './ionbitkunjungan.ts';

const besokWib = () => new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });

export const API_VERSION = '1.15.0';

class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

// ---------- API keys ----------
const hashKey = (key: string) => crypto.createHash('sha256').update(key).digest('hex');

/** New key: `re_crm_` + 43 random chars. Only the hash is stored. */
export function newApiKey() {
  const key = 're_crm_' + randomToken(32);
  return { key, prefix: key.slice(0, 12), hash: hashKey(key) };
}

interface ApiKey {
  id: string;
  name: string;
  branch_id: string | null;
}

const RATE_PER_MIN = 300;
const buckets = new Map<string, { n: number; reset: number }>();
function rateLimit(keyId: string, reply: FastifyReply) {
  const now = Date.now();
  let b = buckets.get(keyId);
  if (!b || b.reset <= now) buckets.set(keyId, (b = { n: 0, reset: now + 60_000 }));
  b.n++;
  reply.header('x-ratelimit-limit', RATE_PER_MIN);
  reply.header('x-ratelimit-remaining', Math.max(0, RATE_PER_MIN - b.n));
  reply.header('x-ratelimit-reset', Math.ceil(b.reset / 1000));
  if (b.n > RATE_PER_MIN) {
    reply.header('retry-after', Math.ceil((b.reset - now) / 1000));
    throw new ApiError(429, 'rate_limited', `Batas ${RATE_PER_MIN} permintaan per menit terlampaui`);
  }
}

async function keyOf(req: FastifyRequest): Promise<ApiKey> {
  const h = req.headers.authorization;
  const raw = (h?.startsWith('Bearer ') ? h.slice(7) : String(req.headers['x-api-key'] ?? '')).trim();
  if (!raw) throw new ApiError(401, 'unauthorized', 'Kunci API wajib: header "Authorization: Bearer <kunci>"');
  const k = await one<ApiKey & { revoked_at: Date | null }>('SELECT id, name, branch_id, revoked_at FROM api_keys WHERE key_hash = $1', [hashKey(raw)]);
  if (!k) throw new ApiError(401, 'unauthorized', 'Kunci API tidak dikenal');
  if (k.revoked_at) throw new ApiError(401, 'key_revoked', 'Kunci API sudah dicabut');
  return k;
}

// ---------- helpers ----------
const abs = (u: string | null | undefined) => (u ? (/^https?:/.test(u) ? u : env.publicWebUrl + u) : null);
const r2 = (n: number | null) => (n == null ? null : Math.round(n * 100) / 100);
const r3 = (n: number | null) => (n == null ? null : Math.round(n * 1000) / 1000);
/** Customer key as typed by the caller: a NIK (digits), or SIM-… / PASPOR-…. */
const normNik = (v: string) => (/^(SIM|PASPOR)-[A-Z0-9]{6,16}$/i.test(v) ? v.toUpperCase() : v.replace(/\D/g, ''));
/** DD-MM-YYYY (KTP) → YYYY-MM-DD. */
function isoDate(dob: string | null | undefined) {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(dob ?? '');
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}
const e164 = (hp: string | null | undefined) => {
  const n = waNumber(hp ?? '');
  return n ? '+' + n : null;
};
const iso = (d: Date | string | null | undefined) => (d == null ? null : new Date(d).toISOString());

function parseLimit(v: unknown, def = 100, max = 200) {
  if (v == null || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new ApiError(400, 'invalid_parameter', `limit harus bilangan 1–${max}`);
  return n;
}
function parseTime(v: unknown, name: string): string | null {
  if (v == null || v === '') return null;
  const d = new Date(String(v));
  if (isNaN(d.getTime())) throw new ApiError(400, 'invalid_parameter', `${name} harus waktu ISO 8601, mis. 2026-11-01T00:00:00+07:00`);
  return String(v);
}
/** Cursor = position after the last row of the previous page: (updated_at with µs, key). */
const encCursor = (ts: string, key: string) => Buffer.from(JSON.stringify([ts, key])).toString('base64url');
function decCursor(v: unknown): [string, string] | null {
  if (v == null || v === '') return null;
  try {
    const [ts, key] = JSON.parse(Buffer.from(String(v), 'base64url').toString());
    if (typeof ts === 'string' && typeof key === 'string' && !isNaN(new Date(ts).getTime())) return [ts, key];
  } catch {
    /* fallthrough */
  }
  throw new ApiError(400, 'invalid_cursor', 'cursor tidak valid — pakai nilai next_cursor apa adanya');
}
// updated_at with microseconds, UTC — exact for keyset paging (JS Date only keeps ms).
const TS_US = `to_char(%s AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** Safe point to resume from next time: start of this request minus 60 s (late commits), never before the request's own updated_since. */
function nextSince(startedAt: number, since: string | null) {
  const t = new Date(startedAt - 60_000);
  if (since && new Date(since) > t) return new Date(since).toISOString();
  return t.toISOString();
}

// queue calls (antrian_panggilan): status names in the API, as in the queue machine's own API (antrian.ts)
const CALL_STATUS_DB: Record<string, string> = { called: 'dipanggil', served: 'dilayani', superseded: 'diganti', cancelled: 'batal' };
const CALL_STATUS_API = Object.fromEntries(Object.entries(CALL_STATUS_DB).map(([a, d]) => [d, a])) as Record<string, string>;
const CALL_STATUS_LABEL: Record<string, string> = {
  called: 'Dipanggil, belum dilayani',
  served: 'Dilayani',
  superseded: 'Diganti panggilan lain',
  cancelled: 'Dibatalkan',
};

// ---------- serializers ----------
function phaseOut(tx: Transaction, it: Item, p: PhaseData) {
  const k = kadarAcuan(p);
  const h = hargaItem(tx, it, p);
  return {
    gross_weight_g: p.berat,
    weight_source: p.beratSumber, // rs232 | kamera | manual
    non_gold_weight_g: p.nonEmas ?? 0,
    net_weight_g: beratBersih(p),
    purity_au_pct: k,
    // which measurement set the purity for the price (chosen by CS): "Rata-rata XRF (3 titik)", "XRF titik 2", "Timbangan air #1"
    purity_source: labelAcuan(p),
    karat: karatAcuan(p),
    fine_gold_g: r3(beratBersih(p) != null && k != null ? (beratBersih(p)! * k) / 100 : null),
    price_class: h.kelas,
    price_per_gram: h.perGram,
    value: nilaiPhase(tx, it, p),
    xrf_points: p.xrf.map((x) => ({ au_pct: x.au, elements: x.elements, measured_at: x.measuredAt })),
    water_scale: (p.airs ?? []).map((a) => ({
      au_pct: a.kadar,
      density_g_cm3: a.densitas,
      weight_in_air_g: a.beratUdara,
      weight_in_water_g: a.beratAir,
      purity_from: a.kadarDari === 'alat' ? 'device' : 'density',
      source: a.sumber === 'rs232' || a.sumber === 'kamera' ? a.sumber : 'manual',
      device: a.alat,
      measured_at: a.at,
    })),
    tray_photo_url: abs(p.foto),
    scale_photo_url: abs(p.beratFoto),
  };
}

function itemOut(it: Item, tx: Transaction) {
  const f = finalPhase(it);
  return {
    id: it.id,
    no: it.no,
    type: it.jenis,
    bar_product: it.produkLm ?? null,
    name: it.nama,
    condition: it.kondisi,
    // sub items: named parts whose weight is included in this item (no own test or price)
    sub_items: (it.parts ?? []).map((pt, i) => ({ no: subNo(it.no, i), name: pt.nama, weight_g: pt.berat })),
    report_code: it.reportCode,
    report_url: abs(it.reportUrl),
    final_phase: f === it.validasi ? 'validasi' : 'awal',
    final: phaseOut(tx, it, f),
    initial: phaseOut(tx, it, it.awal),
    validation: phaseOut(tx, it, it.validasi),
  };
}

type Meta = Map<
  string,
  { signedAt?: Date; ownership?: any; docs?: { kind: string; hash: string }[] }
>;
async function txMeta(ids: string[]): Promise<Meta> {
  const m: Meta = new Map();
  if (!ids.length) return m;
  const rows = await q(
    `SELECT tx_id, at FROM audit_log WHERE tx_id = ANY($1::uuid[]) AND action = 'tx.finalize' ORDER BY at, id`,
    [ids],
  );
  const docs = await q(
    `SELECT tx_id, kind, content_hash, content->'kepemilikan' AS ownership FROM documents WHERE tx_id = ANY($1::uuid[])`,
    [ids],
  );
  for (const d of docs) {
    const e = m.get(d.tx_id) ?? {};
    e.docs = [...(e.docs ?? []), { kind: d.kind, hash: d.content_hash }];
    if (d.kind === 'kepemilikan') e.ownership = d.ownership;
    m.set(d.tx_id, e);
  }
  for (const r of rows) {
    const e = m.get(r.tx_id) ?? {};
    e.signedAt = r.at;
    m.set(r.tx_id, e);
  }
  return m;
}

/** Each outcome, as SQL on transactions t — outcome() below must say the same. */
const OUTCOME_SQL = {
  sold: `t.status IN ('menunggu_validasi','menunggu_pembayaran','dibayar','lunas')`,
  checked: `t.status = 'dicek'`,
  cancelled_by_customer: `(t.status = 'batal' AND t.batal_oleh IS NOT DISTINCT FROM 'pelanggan')`,
  cancelled: `(t.status = 'batal' AND t.batal_oleh IS DISTINCT FROM 'pelanggan')`,
  in_progress: `t.status = 'aktif'`,
} as const;
type Outcome = keyof typeof OUTCOME_SQL;
function outcome(tx: Transaction): Outcome {
  if (hasNota(tx.status)) return 'sold';
  if (tx.status === 'dicek') return 'checked';
  if (tx.status === 'batal') return tx.batal?.oleh === 'pelanggan' ? 'cancelled_by_customer' : 'cancelled';
  return 'in_progress';
}
/** Did the customer go through with it? null = not decided yet, or a Cek Emas (nothing to decide). */
const DEAL: Record<Outcome, boolean | null> = { sold: true, checked: null, cancelled_by_customer: false, cancelled: false, in_progress: null };
const BATAL_OLEH = { pelanggan: 'customer', petugas: 'staff', head_store: 'head_store' } as const;

/** What the visit queries add to a transaction. The crm_* ids are the ones of the RajaEmas CRM (crmsource.ts); null = not linked. */
interface VisitRow {
  id: string;
  updated_at: Date;
  branch_kode: string;
  crm_outlet_id: number | null;
  crm_cs_id: number | null;
  nip: string | null;
}
const VISIT_COLS = 't.id, t.updated_at, b.kode AS branch_kode, b.crm_outlet_id, s.crm_cs_id, s.nip';
const VISIT_FROM = 'transactions t JOIN branches b ON b.id = t.branch_id JOIN staff s ON s.id = t.staff_id';

function visitOut(tx: Transaction, row: VisitRow, meta: Meta) {
  const m = meta.get(tx.id) ?? {};
  const items = tx.items.map((it) => itemOut(it, tx));
  const sum = (f: (i: (typeof items)[number]) => number | null) => r3(items.reduce((a, i) => a + (f(i) ?? 0), 0));
  const finalValue = totalTx(tx, 'final');
  const hasil = outcome(tx);
  return {
    id: tx.id,
    number: tx.no,
    customer_nik: tx.customer.nik,
    customer_snapshot: {
      // identity document: ktp (customer_nik = NIK) or sim / paspor (customer_nik = SIM-<no> / PASPOR-<no>)
      id_type: tx.customer.idJenis ?? 'ktp',
      id_number: tx.customer.idJenis ? (tx.customer.idNomor ?? null) : tx.customer.nik,
      nationality: tx.customer.kewarganegaraan ?? 'INDONESIA',
      name: tx.customer.nama,
      phone: tx.customer.hp || null,
      phone_e164: e164(tx.customer.hp),
      birth_date: isoDate(tx.customer.tglLahir),
      address: tx.customer.alamat ?? null,
    },
    branch: { id: tx.branch.id, crm_outlet_id: row.crm_outlet_id, code: row.branch_kode, name: tx.branch.nama },
    counter: { id: tx.counter.id, name: tx.counter.nama },
    // nip = employee number (REI employee data): CS accounts follow it since 2026-12-10, new CS have no crm_cs_id.
    staff: { id: tx.staff.id, crm_cs_id: row.crm_cs_id, nip: row.nip ?? null, name: tx.staff.nama },
    transaction_type: tx.jenis,
    transaction_subtype: subtipeJual(tx.jenis, tx.buybackLm),
    transaction_type_label: labelJenisTx(tx.jenis, tx.buybackLm),
    status: tx.status,
    status_label: STATUS_LABEL[tx.status],
    step: tx.step,
    step_label: stepLabel(tx.step, tx.jenis),
    outcome: hasil,
    deal: DEAL[hasil],
    cancel_reason: teksPembatalan(tx.batal),
    // Paid, then declared void by the Head Store / admin: the deal stays in the books, its nota is no longer valid.
    invalidation: tx.invalid ? { reason: tx.invalid.alasan, by_name: tx.invalid.oleh, at: tx.invalid.at } : null,
    // Not a deal: why (fixed code + label, optional note), who recorded it and at which step.
    cancellation: tx.batal
      ? {
          reason_code: tx.batal.kode,
          reason: tx.batal.alasan,
          note: tx.batal.catatan,
          by: tx.batal.oleh ? BATAL_OLEH[tx.batal.oleh] : null,
          by_name: tx.batal.nama,
          at: tx.completedAt,
        }
      : null,
    is_demo: tx.demo, // made by a demo account: not a real transaction
    gold_price_per_gram: tx.jenis === 'cek' ? null : tx.hargaMurni,
    price_list: tx.hargaTabel
      ? {
          source: tx.hargaTabel.sumber,
          updated_at: tx.hargaTabel.diperbarui,
          region_karat: tx.hargaTabel.wilayahKarat,
          region_bars: tx.hargaTabel.wilayahBeli,
          karat: tx.hargaTabel.karat,
          bars: tx.hargaTabel.lm,
        }
      : null,
    survey: tx.survey
      ? { source: tx.survey.sumber ?? null, ownership: tx.survey.kepemilikan ?? null, declared_item_count: tx.survey.jumlah ?? null }
      : null,
    identity_check: tx.idv
      ? {
          result: tx.idv.result,
          reference: tx.idv.referenceNumber ?? null,
          checked_at: iso(tx.idv.checkedAt),
          reused_from_previous_visit: tx.idv.source === 'pelanggan_terdaftar',
          override_reason: tx.idv.alasan ?? null,
        }
      : null,
    ownership: m.ownership
      ? {
          status: m.ownership.status,
          owner_name: m.ownership.pemilik ?? null,
          relationship: m.ownership.hubungan ?? null,
          acquired_from: m.ownership.asal,
        }
      : null,
    documents: tx.documents.map((d) => ({
      kind: d.kind,
      title: DOC_TITLE[d.kind],
      number: d.no,
      url: abs(d.url),
      signed_at: d.signedAt,
      content_hash: m.docs?.find((x) => x.kind === d.kind)?.hash ?? null,
    })),
    items,
    // Beli: bars the customer buys (one entry per bar). Also filled when the purchase was cancelled: what they wanted.
    purchased_bars: tx.beli.map((b) => ({
      no: b.no,
      gold_type: b.jenis,
      sku: b.sku,
      name: b.nama,
      weight_g: b.berat,
      serial_number: b.serial,
      price: b.harga,
      price_per_gram: Math.round(b.harga / b.berat),
      price_source: b.sku ? 'price_list' : 'manual',
    })),
    payment: {
      // split bill (bagi) goes out as campuran with its sums, so the CRM's method list stays the same; parts = each payment
      method: tx.pembayaran?.metode === 'bagi' ? 'campuran' : (tx.pembayaran?.metode ?? (tx.bank ? 'transfer' : null)),
      cash_received: tx.pembayaran?.diterima ?? null,
      // split payment (beli, method campuran / split bill): cash part and transfer part of the total; null otherwise
      cash_amount: tx.pembayaran?.metode === 'campuran' || tx.pembayaran?.metode === 'bagi' ? (tx.pembayaran.tunai ?? null) : null,
      transfer_amount: tx.pembayaran?.metode === 'campuran' || tx.pembayaran?.metode === 'bagi' ? (tx.pembayaran.transfer ?? null) : null,
      ...(tx.pembayaran?.metode === 'bagi' ? { parts: (tx.pembayaran.bagian ?? []).map((b) => ({ method: b.cara, amount: b.jumlah })) } : {}),
      // staff who recorded the payment: the finance account that transferred, or the CS for cash
      paid_by: tx.paidBy ?? null,
    },
    totals: {
      item_count: items.length,
      net_weight_g: sum((i) => i.final.net_weight_g),
      fine_gold_g: sum((i) => i.final.fine_gold_g),
      estimate_value: nilaiEmasTx(tx, 'awal'),
      final_value: nilaiEmasTx(tx, 'final'),
      // jual: e-meterai fee taken off the nota total (0 for older transactions and other types)
      stamp_duty: potonganMeterai(tx),
      // jual: bank admin fee for a payout to a non-BCA account under Rp20 juta (0 otherwise)
      bank_fee: potonganTransfer(tx),
      // Amount on the nota (fixed when the customer signs the BAST); null before that.
      nota_total: hasNota(tx.status) ? ((tx as any).total ?? finalValue) : null,
    },
    payout: tx.bank ? { bank: tx.bank.bank, account_last4: tx.bank.norek.slice(-4), account_holder: tx.bank.atasNama } : null,
    rating: tx.rating,
    rating_comment: tx.ratingComment,
    google_review: {
      status: tx.googleReview.status,
      status_label: GOOGLE_REVIEW_LABEL[tx.googleReview.status],
      requested_at: tx.googleReview.requestedAt,
      reviewed_at: tx.googleReview.reviewedAt,
      // photo of the posted review, taken by CS when marking "sudah" (null for older marks and history from IONBIT)
      proof_url: abs(tx.googleReview.buktiUrl),
    },
    nota_url: abs(tx.notaUrl),
    check_result_url: abs(tx.hasilUrl), // Cek Emas only
    created_at: tx.createdAt,
    approved_at: tx.approvedAt,
    signed_at: iso(m.signedAt),
    paid_at: tx.paidAt,
    received_at: tx.receivedAt,
    completed_at: tx.completedAt,
    cancelled_at: tx.status === 'batal' ? tx.completedAt : null,
    whatsapp_sent_at: tx.waSentAt,
    updated_at: iso(row.updated_at),
  };
}

type VisitOut = ReturnType<typeof visitOut>;

/** Loads transactions (by id) and serializes them as visits, keeping the given order. */
async function visits(rows: VisitRow[]): Promise<VisitOut[]> {
  const ids = rows.map((r) => r.id);
  const [txs, meta] = await Promise.all([loadTxMany(ids), txMeta(ids)]);
  // nota total stored on the row (what the customer was paid) — loadTx does not carry it.
  const totals = new Map((await q('SELECT id, total FROM transactions WHERE id = ANY($1::uuid[])', [ids])).map((r) => [r.id, r.total]));
  const byId = new Map(txs.map((t) => [t.id, Object.assign(t, { total: totals.get(t.id) })]));
  return rows.filter((r) => byId.has(r.id)).map((r) => visitOut(byId.get(r.id)!, r, meta));
}

function customerOut(c: any, vs: VisitOut[], updatedAt: Date) {
  const sorted = [...vs].sort((a, b) => a.created_at.localeCompare(b.created_at));
  // Two directions of money: sold_* = the customer sold gold to the store, bought_* = the customer bought gold.
  const deals = sorted.filter((v) => v.outcome === 'sold');
  const sold = deals.filter((v) => v.transaction_type !== 'beli');
  const bought = deals.filter((v) => v.transaction_type === 'beli');
  const paid = (list: VisitOut[]) => list.filter((v) => v.status === 'dibayar' || v.status === 'lunas');
  const rated = sorted.filter((v) => v.rating != null);
  const first = sorted[0];
  const last = sorted.at(-1);
  const sumOf = (list: VisitOut[], f: (v: VisitOut) => number | null) => list.reduce((a, v) => a + (f(v) ?? 0), 0);
  // Latest visit that did not go through, with its reason (wrong entries by staff are not a customer's reason).
  const batal = sorted.filter((v) => v.deal === false && v.cancellation?.reason_code !== 'salah_input').at(-1);
  const withSurvey = sorted.find((v) => v.survey?.source);
  return {
    nik: c.nik,
    // ktp: nik is the NIK; sim / paspor: nik is SIM-<no> / PASPOR-<no> (no NIK, not checked at Dukcapil)
    id_type: c.id_jenis ?? 'ktp',
    id_number: (c.id_jenis ?? 'ktp') === 'ktp' ? c.nik : String(c.nik).replace(/^(SIM|PASPOR)-/, ''),
    nationality: c.kewarganegaraan ?? 'INDONESIA',
    name: c.nama,
    birth_date: isoDate(c.tgl_lahir),
    address: c.alamat ?? null,
    phone: c.hp || null,
    phone_e164: e164(c.hp),
    identity: {
      verified: !!c.verified_at,
      verified_at: iso(c.verified_at),
      reference: c.idv_reference ?? null,
    },
    first_visit_at: first?.created_at ?? iso(c.created_at),
    last_visit_at: last?.created_at ?? null,
    first_branch: first?.branch ?? null,
    last_branch: last?.branch ?? null,
    branches_visited: [...new Map(sorted.map((v) => [v.branch.code, v.branch])).values()],
    last_staff: last?.staff ?? null,
    acquisition_source: withSurvey?.survey?.source ?? null,
    last_cancellation: batal
      ? {
          visit_id: batal.id,
          visit_number: batal.number,
          transaction_type: batal.transaction_type,
          branch: batal.branch,
          cancel_reason: batal.cancel_reason,
          ...batal.cancellation!,
        }
      : null,
    stats: {
      visit_count: sorted.length,
      sold_count: sold.length,
      checked_count: sorted.filter((v) => v.outcome === 'checked').length,
      cancelled_by_customer_count: sorted.filter((v) => v.outcome === 'cancelled_by_customer').length,
      cancelled_count: sorted.filter((v) => v.outcome === 'cancelled').length,
      in_progress_count: sorted.filter((v) => v.outcome === 'in_progress').length,
      sold_item_count: sumOf(sold, (v) => v.totals.item_count),
      sold_net_weight_g: r3(sumOf(sold, (v) => v.totals.net_weight_g)),
      sold_fine_gold_g: r3(sumOf(sold, (v) => v.totals.fine_gold_g)),
      sold_value: sumOf(sold, (v) => v.totals.nota_total),
      paid_value: sumOf(paid(sold), (v) => v.totals.nota_total),
      bought_count: bought.length,
      bought_bar_count: sumOf(bought, (v) => v.purchased_bars.length),
      bought_value: sumOf(bought, (v) => v.totals.nota_total),
      bought_paid_value: sumOf(paid(bought), (v) => v.totals.nota_total),
      average_rating: rated.length ? r2(sumOf(rated, (v) => v.rating) / rated.length) : null,
      rating_count: rated.length,
      last_sold_at: sold.at(-1)?.created_at ?? null,
      last_bought_at: bought.at(-1)?.created_at ?? null,
      visit_count_by_type: {
        jual: sorted.filter((v) => v.transaction_type === 'jual').length,
        cek: sorted.filter((v) => v.transaction_type === 'cek').length,
        beli: sorted.filter((v) => v.transaction_type === 'beli').length,
        tukar: sorted.filter((v) => v.transaction_type === 'tukar').length,
      },
    },
    review: {
      rated_on_tablet: rated.length > 0,
      // also known reviewers (CRM IONBIT / an earlier visit), same as /google-reviews
      google_reviewed: !!c.google_review_sudah || sorted.some((v) => v.google_review.status === 'sudah'),
      google_review_requested: sorted.some((v) => v.google_review.status !== 'belum'),
      last_google_reviewed_at:
        sorted
          .map((v) => v.google_review.reviewed_at)
          .filter(Boolean)
          .sort()
          .at(-1) ?? null,
    },
    created_at: iso(c.created_at),
    updated_at: iso(updatedAt),
  };
}

/** Real visits (no demo accounts) of these customers, respecting the key's branch, grouped by NIK. */
async function visitsByNik(niks: string[], branchId: string | null) {
  const rows = await q(
    `SELECT ${VISIT_COLS} FROM ${VISIT_FROM}
      WHERE t.customer->>'nik' = ANY($1::text[]) AND NOT t.demo AND ($2::uuid IS NULL OR t.branch_id = $2)
      ORDER BY t.created_at`,
    [niks, branchId],
  );
  const vs = await visits(rows);
  const out = new Map<string, VisitOut[]>();
  for (const v of vs) out.set(v.customer_nik, [...(out.get(v.customer_nik) ?? []), v]);
  return out;
}

// ---------- routes ----------
export async function crmRoutes(app: FastifyInstance) {
  app.setErrorHandler((err: any, _req, reply) => {
    const status = err instanceof ApiError ? err.status : (err.statusCode ?? 500);
    if (status >= 500) app.log.error(err);
    const code = err instanceof ApiError ? err.code : status === 404 ? 'not_found' : status >= 500 ? 'server_error' : 'bad_request';
    reply.status(status).send({ error: { code, message: status >= 500 ? 'Terjadi kesalahan server' : err.message } });
  });

  // Every request: key check, rate limit, access log (who pulled personal data, when).
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/api/crm/v1/openapi.yaml')) return;
    const key = await keyOf(req);
    rateLimit(key.id, reply);
    (req as any).apiKey = key;
    reply.header('x-api-version', API_VERSION);
    reply.header('cache-control', 'no-store');
  });
  app.addHook('onResponse', async (req, reply) => {
    const key = (req as any).apiKey as ApiKey | undefined;
    if (!key) return;
    const rows = (reply as any).rowCount ?? null;
    q('INSERT INTO api_access_log (key_id, method, path, status, rows, ip) VALUES ($1,$2,$3,$4,$5,$6)', [
      key.id,
      req.method,
      req.url.slice(0, 500),
      reply.statusCode,
      rows,
      req.ip,
    ]).catch(() => {});
    q('UPDATE api_keys SET last_used_at = now(), request_count = request_count + 1 WHERE id = $1', [key.id]).catch(() => {});
  });
  const keyFor = (req: FastifyRequest) => (req as any).apiKey as ApiKey;
  const count = (reply: FastifyReply, n: number) => ((reply as any).rowCount = n);

  const spec = new URL('../crm-api/openapi.yaml', import.meta.url);
  app.get('/openapi.yaml', async (_req, reply) => reply.type('application/yaml; charset=utf-8').send(fs.readFileSync(spec)));

  app.get('/me', async (req) => {
    const k = keyFor(req);
    const b = k.branch_id ? await one('SELECT id, kode, nama, crm_outlet_id FROM branches WHERE id = $1', [k.branch_id]) : null;
    return {
      key: { id: k.id, name: k.name },
      scope: b ? { branch: { id: b.id, crm_outlet_id: b.crm_outlet_id, code: b.kode, name: b.nama } } : { branch: null, all_branches: true },
      api_version: API_VERSION,
      server_time: new Date().toISOString(),
      rate_limit_per_minute: RATE_PER_MIN,
    };
  });

  app.get('/branches', async (req, reply) => {
    const k = keyFor(req);
    const rows = await q(
      `SELECT b.id, b.crm_outlet_id, b.rei_branch_id, b.kode, b.nama, b.alamat, b.kota, b.telepon, b.jam_buka, b.catatan_buka, b.maps_url,
              b.harga_murni, b.harga_updated_at,
              (SELECT count(*)::int FROM counters c WHERE c.branch_id = b.id) AS counter_count
         FROM branches b WHERE ($1::uuid IS NULL OR b.id = $1) AND NOT b.gudang ORDER BY b.kode`,
      [k.branch_id],
    );
    count(reply, rows.length);
    return {
      data: rows.map((b) => ({
        id: b.id,
        crm_outlet_id: b.crm_outlet_id,
        rei_branch_id: b.rei_branch_id,
        code: b.kode,
        name: b.nama,
        address: b.alamat,
        city: b.kota,
        phone: b.telepon,
        opening_hours: b.jam_buka,
        opening_note: b.catatan_buka,
        maps_url: b.maps_url,
        gold_price_per_gram: b.harga_murni,
        gold_price_updated_at: iso(b.harga_updated_at),
        counter_count: b.counter_count,
      })),
    };
  });

  // ----- customers -----
  app.get('/customers', async (req, reply) => {
    const started = Date.now();
    const k = keyFor(req);
    const qs = req.query as Record<string, string | undefined>;
    const limit = parseLimit(qs.limit);
    const since = parseTime(qs.updated_since, 'updated_since');
    const cur = decCursor(qs.cursor);
    const nik = qs.nik ? normNik(qs.nik) : null;
    const phone = qs.phone ? waNumber(qs.phone) : null;
    if (qs.phone && !phone) throw new ApiError(400, 'invalid_parameter', 'phone tidak valid, mis. 081234567890 atau +6281234567890');
    const rows = await q(
      `SELECT c.*, ${TS_US.replace('%s', 'c.updated_at')} AS cur_ts
         FROM customers c
        WHERE ($1::timestamptz IS NULL OR c.updated_at >= $1)
          AND ($2::timestamptz IS NULL OR (c.updated_at, c.nik) > ($2::timestamptz, $3::text))
          AND ($4::text IS NULL OR c.nik = $4)
          AND ($5::text IS NULL OR regexp_replace(regexp_replace(regexp_replace(COALESCE(c.hp,''), '\\D', '', 'g'), '^0', '62'), '^8', '628') = $5)
          AND (EXISTS (SELECT 1 FROM transactions t WHERE t.customer->>'nik' = c.nik AND NOT t.demo AND ($6::uuid IS NULL OR t.branch_id = $6))
               -- verified at the counter but never served; someone with demo transactions only is not a customer
               OR ($6::uuid IS NULL AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.customer->>'nik' = c.nik)))
        ORDER BY c.updated_at, c.nik
        LIMIT $7`,
      [since, cur?.[0] ?? null, cur?.[1] ?? '', nik, phone, k.branch_id, limit + 1],
    );
    const page = rows.slice(0, limit);
    const vs = await visitsByNik(
      page.map((c) => c.nik),
      k.branch_id,
    );
    const last = page.at(-1);
    const hasMore = rows.length > limit;
    count(reply, page.length);
    return {
      data: page.map((c) => customerOut(c, vs.get(c.nik) ?? [], c.updated_at)),
      has_more: hasMore,
      next_cursor: hasMore && last ? encCursor(last.cur_ts, last.nik) : null,
      next_updated_since: hasMore ? null : nextSince(started, since),
    };
  });

  app.get('/customers/:nik', async (req, reply) => {
    const k = keyFor(req);
    const nik = normNik(String((req.params as any).nik));
    const c = await one('SELECT * FROM customers WHERE nik = $1', [nik]);
    const vs = c ? ((await visitsByNik([nik], k.branch_id)).get(nik) ?? []) : [];
    const ada = c && (vs.length > 0 || (!k.branch_id && !(await one(`SELECT 1 FROM transactions WHERE customer->>'nik' = $1 LIMIT 1`, [nik]))));
    if (!ada) throw new ApiError(404, 'not_found', 'Pelanggan tidak ditemukan');
    const include = String((req.query as any).include ?? '').split(',');
    count(reply, 1);
    return {
      data: {
        ...customerOut(c, vs, c.updated_at),
        ...(include.includes('visits') ? { visits: vs } : {}),
      },
    };
  });

  // ----- Google Maps reviews: per customer, whether they already reviewed us (for review campaigns) -----
  // reviewed = CS marked a visit "sudah mengulas" (with a photo of the review), or the customer was already known as a
  // reviewer (CRM IONBIT, or an earlier visit): customers.google_review_sudah. The latest marked visit tells where/when.
  app.get('/google-reviews', async (req, reply) => {
    const started = Date.now();
    const k = keyFor(req);
    const qs = req.query as Record<string, string | undefined>;
    const limit = parseLimit(qs.limit);
    const since = parseTime(qs.updated_since, 'updated_since');
    const cur = decCursor(qs.cursor);
    const nik = qs.nik ? normNik(qs.nik) : null;
    const phone = qs.phone ? waNumber(qs.phone) : null;
    if (qs.phone && !phone) throw new ApiError(400, 'invalid_parameter', 'phone tidak valid, mis. 081234567890 atau +6281234567890');
    if (qs.reviewed != null && !['true', 'false'].includes(qs.reviewed)) throw new ApiError(400, 'invalid_parameter', 'reviewed harus true atau false');
    const reviewed = qs.reviewed == null ? null : qs.reviewed === 'true';
    let branch: string | null = k.branch_id;
    if (qs.branch) {
      const b = await one('SELECT id FROM branches WHERE upper(kode) = upper($1) OR id::text = $1', [qs.branch]);
      if (!b || (k.branch_id && b.id !== k.branch_id)) throw new ApiError(404, 'not_found', `Cabang ${qs.branch} tidak ditemukan`);
      branch = b.id;
    }
    // visits that count: real ones (no demo accounts), in the key's / requested branch
    const tx = `FROM transactions t JOIN branches b ON b.id = t.branch_id
                WHERE t.customer->>'nik' = c.nik AND NOT t.demo AND ($6::uuid IS NULL OR t.branch_id = $6)`;
    const rows = await q(
      `SELECT c.nik, c.id_jenis, c.nama, c.hp, c.ionbit_id, c.google_review_sudah, c.updated_at,
              ${TS_US.replace('%s', 'c.updated_at')} AS cur_ts,
              r.id AS r_id, r.no AS r_no, r.google_reviewed_at AS r_at, r.google_review_bukti_path AS r_bukti,
              r.b_kode AS r_kode, r.b_nama AS r_nama, r.b_outlet AS r_outlet,
              (SELECT max(t.google_review_requested_at) ${tx}) AS requested_at,
              v.n AS visit_count, v.last_at AS last_visit_at, lv.b_kode AS lv_kode, lv.b_nama AS lv_nama, lv.b_outlet AS lv_outlet
         FROM customers c
         LEFT JOIN LATERAL (SELECT t.id, t.no, t.google_reviewed_at, t.google_review_bukti_path, b.kode AS b_kode, b.nama AS b_nama, b.crm_outlet_id AS b_outlet
                              ${tx} AND t.google_review = 'sudah'
                             ORDER BY t.google_reviewed_at DESC NULLS LAST, t.created_at DESC LIMIT 1) r ON true
         LEFT JOIN LATERAL (SELECT count(*)::int AS n, max(t.created_at) AS last_at ${tx}) v ON true
         LEFT JOIN LATERAL (SELECT b.kode AS b_kode, b.nama AS b_nama, b.crm_outlet_id AS b_outlet ${tx} ORDER BY t.created_at DESC LIMIT 1) lv ON true
        WHERE ($1::timestamptz IS NULL OR c.updated_at >= $1)
          AND ($2::timestamptz IS NULL OR (c.updated_at, c.nik) > ($2::timestamptz, $3::text))
          AND ($4::text IS NULL OR c.nik = $4)
          AND ($5::text IS NULL OR regexp_replace(regexp_replace(regexp_replace(COALESCE(c.hp,''), '\\D', '', 'g'), '^0', '62'), '^8', '628') = $5)
          AND v.n > 0
          AND ($7::boolean IS NULL OR (c.google_review_sudah OR r.id IS NOT NULL) = $7)
        ORDER BY c.updated_at, c.nik
        LIMIT $8`,
      [since, cur?.[0] ?? null, cur?.[1] ?? '', nik, phone, branch, reviewed, limit + 1],
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const hasMore = rows.length > limit;
    const cabang = (kode: string | null, nama: string | null, outlet: number | null) => (kode ? { crm_outlet_id: outlet, code: kode, name: nama } : null);
    count(reply, page.length);
    return {
      data: page.map((c) => {
        const sudah = !!c.google_review_sudah || !!c.r_id;
        return {
          nik: c.nik,
          id_type: c.id_jenis ?? 'ktp',
          name: c.nama,
          phone: c.hp || null,
          phone_e164: e164(c.hp),
          ionbit_customer_id: c.ionbit_id ?? null,
          google_reviewed: sudah,
          status: sudah ? 'sudah' : c.requested_at ? 'diminta' : 'belum',
          status_label: GOOGLE_REVIEW_LABEL[sudah ? 'sudah' : c.requested_at ? 'diminta' : 'belum'],
          // monitoring_cs: a CS marked it at a visit (proof photo when marked since Dec 2026);
          // history: known before (CRM IONBIT or an earlier record), no visit marked it here
          known_from: !sudah ? null : c.r_at || c.r_bukti ? 'monitoring_cs' : 'history',
          reviewed_at: iso(c.r_at),
          reviewed_visit: c.r_id ? { id: c.r_id, number: c.r_no, branch: cabang(c.r_kode, c.r_nama, c.r_outlet) } : null,
          proof_url: abs(fileUrl(c.r_bukti)),
          last_requested_at: iso(c.requested_at),
          visit_count: c.visit_count,
          last_visit_at: iso(c.last_visit_at),
          last_branch: cabang(c.lv_kode, c.lv_nama, c.lv_outlet),
          updated_at: iso(c.updated_at),
        };
      }),
      has_more: hasMore,
      next_cursor: hasMore && last ? encCursor(last.cur_ts, last.nik) : null,
      next_updated_since: hasMore ? null : nextSince(started, since),
    };
  });

  // ----- queue calls: tickets the queue machine called to a counter, and the visit that served each -----
  // Pulled incrementally like /visits. A call moves again when it is recalled, started, served, superseded or
  // cancelled, and when the visit that served it changes customer, CS, type or status (trigger crm_tx_panggilan).
  app.get('/queue-calls', async (req, reply) => {
    const started = Date.now();
    const k = keyFor(req);
    const qs = req.query as Record<string, string | undefined>;
    const limit = parseLimit(qs.limit);
    const since = parseTime(qs.updated_since, 'updated_since');
    const from = parseTime(qs.called_from, 'called_from');
    const to = parseTime(qs.called_to, 'called_to');
    const cur = decCursor(qs.cursor);
    const statuses = qs.status ? qs.status.split(',').map((x) => x.trim()) : null;
    const bad = statuses?.find((x) => !Object.hasOwn(CALL_STATUS_DB, x));
    if (bad) throw new ApiError(400, 'invalid_parameter', `status "${bad}" tidak dikenal (${Object.keys(CALL_STATUS_DB).join(', ')})`);
    let branch: string | null = k.branch_id;
    if (qs.branch) {
      const b = await one('SELECT id FROM branches WHERE upper(kode) = upper($1) OR id::text = $1', [qs.branch]);
      if (!b || (k.branch_id && b.id !== k.branch_id)) throw new ApiError(404, 'not_found', `Cabang ${qs.branch} tidak ditemukan`);
      branch = b.id;
    }
    const rows = await q(
      `SELECT p.*, ${TS_US.replace('%s', 'p.updated_at')} AS cur_ts, p.called_at + $11::interval AS expires_at,
              b.kode AS b_kode, b.nama AS b_nama, b.crm_outlet_id AS b_outlet, c.nama AS c_nama,
              t.no AS t_no, t.jenis AS t_jenis, t.buyback_lm AS t_buyback_lm, t.status AS t_status, t.created_at AS t_created, t.customer->>'nik' AS t_nik, t.customer->>'nama' AS t_nama,
              s.id AS s_id, s.nama AS s_nama, s.crm_cs_id AS s_crm, s.nip AS s_nip
         FROM antrian_panggilan p
         JOIN branches b ON b.id = p.branch_id
         LEFT JOIN counters c ON c.id = p.counter_id
         LEFT JOIN transactions t ON t.id = p.tx_id
         LEFT JOIN staff s ON s.id = t.staff_id
        WHERE ($1::timestamptz IS NULL OR p.updated_at >= $1)
          AND ($2::timestamptz IS NULL OR (p.updated_at, p.id) > ($2::timestamptz, $3::uuid))
          AND ($4::uuid IS NULL OR p.branch_id = $4)
          AND ($5::text[] IS NULL OR p.status = ANY($5))
          AND ($6::timestamptz IS NULL OR p.called_at >= $6)
          AND ($7::timestamptz IS NULL OR p.called_at < $7)
          AND ($8::text IS NULL OR t.customer->>'nik' = $8)
          AND ($9::text IS NULL OR p.ticket = $9)
          AND NOT COALESCE(t.demo, false)
        ORDER BY p.updated_at, p.id
        LIMIT $10`,
      [
        since,
        cur?.[0] ?? null,
        cur?.[1] ?? '00000000-0000-0000-0000-000000000000',
        branch,
        statuses?.map((x) => CALL_STATUS_DB[x]) ?? null,
        from,
        to,
        qs.customer_nik ? normNik(qs.customer_nik) : null,
        qs.ticket ? qs.ticket.replace(/\s+/g, '').toUpperCase() : null,
        limit + 1,
        BERLAKU, // after this a waiting call no longer opens a visit
      ],
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const hasMore = rows.length > limit;
    const secs = (a: Date | null, b: Date | null) => (a && b ? Math.max(0, Math.round((+new Date(b) - +new Date(a)) / 1000)) : null);
    count(reply, page.length);
    return {
      data: page.map((p) => {
        const status = CALL_STATUS_API[p.status] ?? p.status;
        return {
          id: p.id,
          ticket: p.ticket,
          service: p.service ?? null,
          service_type: p.jenis ?? null,
          service_subtype: subtipeJual(p.jenis, p.buyback_lm),
          service_type_label: p.jenis ? labelJenisTx(p.jenis, p.buyback_lm) : null,
          source: p.source === 'manual' ? 'manual' : 'queue_machine',
          status,
          status_label: CALL_STATUS_LABEL[status] ?? status,
          recalls: Math.max(0, p.panggil_ke - 1),
          called_at: iso(p.called_at),
          started_at: iso(p.mulai_at),
          // a call nobody served within this time no longer opens a visit at the counter
          expires_at: status === 'called' ? iso(p.expires_at) : null,
          served_at: iso(p.t_created),
          call_to_service_seconds: secs(p.called_at, p.t_created),
          branch: { id: p.branch_id, crm_outlet_id: p.b_outlet, code: p.b_kode, name: p.b_nama },
          counter: { id: p.counter_id, name: p.c_nama ?? null },
          staff: p.s_id ? { id: p.s_id, crm_cs_id: p.s_crm, nip: p.s_nip ?? null, name: p.s_nama } : null,
          visit: p.tx_id
            ? {
                id: p.tx_id,
                number: p.t_no,
                type: p.t_jenis,
                subtype: subtipeJual(p.t_jenis, p.t_buyback_lm),
                status: p.t_status,
                status_label: (STATUS_LABEL as Record<string, string>)[p.t_status] ?? p.t_status,
                customer: p.t_nik ? { nik: p.t_nik, name: p.t_nama ?? null } : null,
              }
            : null,
          updated_at: iso(p.updated_at),
        };
      }),
      has_more: hasMore,
      next_cursor: hasMore && last ? encCursor(last.cur_ts, last.id) : null,
      next_updated_since: hasMore ? null : nextSince(started, since),
    };
  });

  // ----- visits recorded in the old CRM IONBIT: who came to which branch on which day -----
  // From IONBIT's transactions (its API has no queue data), one row per customer + outlet + day with every IONBIT
  // transaction of it. Pulled incrementally like /visits; a visit whose transactions all disappeared from IONBIT comes
  // back once with deleted = true.
  app.get('/ionbit-visits', async (req, reply) => {
    const started = Date.now();
    const k = keyFor(req);
    const qs = req.query as Record<string, string | undefined>;
    const limit = parseLimit(qs.limit);
    const since = parseTime(qs.updated_since, 'updated_since');
    const cur = decCursor(qs.cursor);
    const tgl = (v: string | undefined, name: string) => {
      if (!v) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v))) throw new ApiError(400, 'invalid_parameter', `${name} harus tanggal YYYY-MM-DD`);
      return v;
    };
    const dateFrom = tgl(qs.date_from, 'date_from');
    const dateTo = tgl(qs.date_to, 'date_to');
    const angka = (v: string | undefined, name: string) => {
      if (!v) return null;
      if (!/^\d{1,10}$/.test(v)) throw new ApiError(400, 'invalid_parameter', `${name} harus angka`);
      return Number(v);
    };
    let outlet = angka(qs.ionbit_outlet_id, 'ionbit_outlet_id');
    if (qs.branch || k.branch_id) {
      const b = qs.branch
        ? await one('SELECT id, crm_outlet_id FROM branches WHERE upper(kode) = upper($1) OR id::text = $1', [qs.branch])
        : await one('SELECT id, crm_outlet_id FROM branches WHERE id = $1', [k.branch_id]);
      if (!b || (k.branch_id && b.id !== k.branch_id)) throw new ApiError(404, 'not_found', `Cabang ${qs.branch} tidak ditemukan`);
      if (b.crm_outlet_id == null) throw new ApiError(404, 'not_found', 'Cabang ini tidak tertaut ke outlet CRM IONBIT');
      if (outlet != null && outlet !== b.crm_outlet_id) throw new ApiError(400, 'invalid_parameter', 'branch dan ionbit_outlet_id tidak cocok');
      outlet = b.crm_outlet_id;
    }
    const hp = qs.phone ? qs.phone.replace(/\D/g, '').replace(/^62/, '').replace(/^0/, '') : null;
    const rows = await q(
      `SELECT v.*, v.tanggal::text AS tgl, ${TS_US.replace('%s', 'v.updated_at')} AS cur_ts,
              b.id AS b_id, b.kode AS b_kode, b.nama AS b_nama,
              (SELECT c.nik FROM customers c WHERE c.ionbit_id = v.customer_id ORDER BY c.updated_at DESC LIMIT 1) AS nik
         FROM ionbit_kunjungan v
         LEFT JOIN branches b ON b.crm_outlet_id = v.outlet_id
        WHERE ($1::timestamptz IS NULL OR v.updated_at >= $1)
          AND ($2::timestamptz IS NULL OR (v.updated_at, v.kunci) > ($2::timestamptz, $3::text))
          AND ($4::int IS NULL OR v.outlet_id = $4)
          AND ($5::date IS NULL OR v.tanggal >= $5)
          AND ($6::date IS NULL OR v.tanggal <= $6)
          AND ($7::int IS NULL OR v.customer_id = $7)
          AND ($8::text IS NULL OR regexp_replace(regexp_replace(regexp_replace(COALESCE(v.customer_hp, ''), '\\D', '', 'g'), '^62', ''), '^0', '') = $8)
        ORDER BY v.updated_at, v.kunci
        LIMIT $9`,
      [since, cur?.[0] ?? null, cur?.[1] ?? '', outlet, dateFrom, dateTo, angka(qs.ionbit_customer_id, 'ionbit_customer_id'), hp, limit + 1],
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const hasMore = rows.length > limit;
    count(reply, page.length);
    return {
      data: page.map((v) => ({
        id: v.kunci,
        source: 'ionbit',
        date: v.tgl,
        // the date as typed in IONBIT: some are clearly wrong (before IONBIT's data starts, or in the future)
        date_suspect: v.tgl < AWAL_IONBIT || v.tgl > besokWib(),
        recorded_at: iso(v.pertama_at),
        customer: v.customer_id
          ? { ionbit_customer_id: v.customer_id, name: v.customer_nama, phone: v.customer_hp, phone_e164: e164(v.customer_hp), nik: v.nik ?? null }
          : null,
        outlet: { ionbit_outlet_id: v.outlet_id, name: v.outlet_nama },
        branch: v.b_id ? { id: v.b_id, crm_outlet_id: v.outlet_id, code: v.b_kode, name: v.b_nama } : null,
        staff: v.cs.map((c: { id: number; name: string }) => ({ crm_cs_id: c.id, name: c.name })),
        transaction_count: v.jumlah_transaksi,
        total: Number(v.total),
        grand_total: Number(v.grand_total),
        transactions: v.transaksi,
        deleted: v.dihapus,
        updated_at: iso(v.updated_at),
      })),
      has_more: hasMore,
      next_cursor: hasMore && last ? encCursor(last.cur_ts, last.kunci) : null,
      next_updated_since: hasMore ? null : nextSince(started, since),
      sync: await statusTarikIonbit(),
    };
  });

  // ----- visits (one transaction = one visit to a counter) -----
  app.get('/visits', async (req, reply) => {
    const started = Date.now();
    const k = keyFor(req);
    const qs = req.query as Record<string, string | undefined>;
    const limit = parseLimit(qs.limit, 50, 100);
    const since = parseTime(qs.updated_since, 'updated_since');
    const from = parseTime(qs.created_from, 'created_from');
    const to = parseTime(qs.created_to, 'created_to');
    const cur = decCursor(qs.cursor);
    const statuses = qs.status ? qs.status.split(',').map((s) => s.trim()) : null;
    const bad = statuses?.find((s) => !(s in STATUS_LABEL));
    if (bad) throw new ApiError(400, 'invalid_parameter', `status "${bad}" tidak dikenal (${Object.keys(STATUS_LABEL).join(', ')})`);
    const outcomes = qs.outcome ? qs.outcome.split(',').map((s) => s.trim()) : [];
    const badOutcome = outcomes.find((s) => !Object.hasOwn(OUTCOME_SQL, s));
    if (badOutcome) throw new ApiError(400, 'invalid_parameter', `outcome "${badOutcome}" tidak dikenal (${Object.keys(OUTCOME_SQL).join(', ')})`);
    const type = qs.type || null;
    if (type && !(type in JENIS_TX_LABEL)) throw new ApiError(400, 'invalid_parameter', `type "${type}" tidak dikenal (${Object.keys(JENIS_TX_LABEL).join(', ')})`);
    const subtype = qs.subtype || null;
    if (subtype && !(SUBTIPE_JUAL as readonly string[]).includes(subtype))
      throw new ApiError(400, 'invalid_parameter', `subtype "${subtype}" tidak dikenal (${SUBTIPE_JUAL.join(', ')})`);
    let branch: string | null = k.branch_id;
    if (qs.branch) {
      const b = await one('SELECT id FROM branches WHERE upper(kode) = upper($1) OR id::text = $1', [qs.branch]);
      if (!b || (k.branch_id && b.id !== k.branch_id)) throw new ApiError(404, 'not_found', `Cabang ${qs.branch} tidak ditemukan`);
      branch = b.id;
    }
    const rows = await q(
      `SELECT ${VISIT_COLS}, ${TS_US.replace('%s', 't.updated_at')} AS cur_ts
         FROM ${VISIT_FROM}
        WHERE ($1::timestamptz IS NULL OR t.updated_at >= $1)
          AND ($2::timestamptz IS NULL OR (t.updated_at, t.id) > ($2::timestamptz, $3::uuid))
          AND ($4::uuid IS NULL OR t.branch_id = $4)
          AND ($5::text[] IS NULL OR t.status = ANY($5))
          AND ($6::text IS NULL OR t.customer->>'nik' = $6)
          AND ($7::timestamptz IS NULL OR t.created_at >= $7)
          AND ($8::timestamptz IS NULL OR t.created_at < $8)
          AND ($10::text IS NULL OR t.jenis = $10)
          AND ($13::boolean IS NULL OR (t.jenis = 'jual' AND t.buyback_lm = $13))
          AND ($11::text IS NULL OR t.batal_kode = $11)
          AND ($12 OR NOT t.demo)
          ${outcomes.length ? `AND (${outcomes.map((o) => OUTCOME_SQL[o as Outcome]).join(' OR ')})` : ''}
        ORDER BY t.updated_at, t.id
        LIMIT $9`,
      [
        since,
        cur?.[0] ?? null,
        cur?.[1] ?? '00000000-0000-0000-0000-000000000000',
        branch,
        statuses,
        qs.customer_nik ? normNik(qs.customer_nik) : null,
        from,
        to,
        limit + 1,
        type,
        qs.reason_code || null,
        qs.exclude_demo !== 'true',
        subtype && subtype === 'buyback_lm',
      ],
    );
    const page = rows.slice(0, limit);
    const data = await visits(page);
    const last = page.at(-1);
    const hasMore = rows.length > limit;
    count(reply, data.length);
    return {
      data,
      has_more: hasMore,
      next_cursor: hasMore && last ? encCursor(last.cur_ts, last.id) : null,
      next_updated_since: hasMore ? null : nextSince(started, since),
    };
  });

  // :id = UUID, or the nota number with "/" written as "-" (RE-2026-00012) or URL-encoded.
  app.get('/visits/:id', async (req, reply) => {
    const k = keyFor(req);
    const raw = decodeURIComponent(String((req.params as any).id));
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw);
    const row = await one(
      `SELECT ${VISIT_COLS} FROM ${VISIT_FROM}
        WHERE ${isUuid ? 't.id = $1::uuid' : 't.no = $1'} AND ($2::uuid IS NULL OR t.branch_id = $2)`,
      [isUuid ? raw : raw.toUpperCase().replace(/^RE-(\d{4})-/, 'RE/$1/'), k.branch_id],
    );
    if (!row) throw new ApiError(404, 'not_found', 'Kunjungan/transaksi tidak ditemukan');
    count(reply, 1);
    return { data: (await visits([row]))[0] };
  });
}
