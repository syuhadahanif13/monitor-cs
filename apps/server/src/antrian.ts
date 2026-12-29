// Service status for the queue machine (built by another team). Guide for them: docs/ANTRIAN-API.md.
//
// "Finished" = CS pressed "Tutup & pelanggan berikutnya": the counter is free. Not when the transaction is paid,
// because the customer is still sitting there.
//
//  - Push: every event goes to ANTRIAN_WEBHOOK_URL at once. Rows in antrian_event are the outbox, so a restart
//    or a short outage loses nothing.
//  - Pull: GET /api/antrian/v1/events and /counters, for a machine in a store that cannot be reached from here.
//
// No customer data in any of it. Demo accounts never send anything: training must not move a real queue.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import crypto from 'node:crypto';
import { SUBTIPE_JUAL, labelJenisTx, subtipeJual } from '@rajaemas/shared';
import { checkPin, loginFailed, loginLockedMin, loginOk } from './auth.ts';
import { audit, one, q, urutCounter } from './db.ts';
import { env } from './env.ts';

export type EventLayanan = 'service.started' | 'service.finished';

/** Older than this, calling the next customer would do more harm than good. */
export const BERLAKU = '15 minutes';
const SIMPAN = '30 days';
const TIMEOUT_MS = 8000;

export const antrianEnabled = () => !!env.antrianKey;
const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

function hasil(status: string) {
  if (status === 'batal') return 'cancelled';
  return status === 'lunas' || status === 'dicek' ? 'completed' : 'awaiting_payment';
}

const layanan = (t: any, selesai: Date | null) => ({
  id: t.id,
  no: t.no,
  type: t.jenis,
  /** jual only: jual_perhiasan | buyback_lm (null = not told apart) */
  subtype: subtipeJual(t.jenis, t.buyback_lm),
  type_label: labelJenisTx(t.jenis, t.buyback_lm),
  started_at: iso(t.created_at),
  finished_at: iso(selesai),
  result: selesai ? hasil(t.status) : null,
  ticket: t.ticket ?? null,
});

const cabangOut = (c: any) => ({ id: c.branch_id, crm_outlet_id: c.crm_outlet_id, code: c.branch_kode, name: c.branch_nama });

/** How the CS got to the counter: assigned by the Head Store, picked by the CS itself, or only its tablet stands there. */
const asalJaga = (c: any): 'headstore' | 'cs' | 'tablet' | null =>
  !c.jaga_id ? null : !c.tugas_oleh ? 'tablet' : / \(CS\)$/.test(c.tugas_oleh) ? 'cs' : 'headstore';

/** CS at the counter: who serves (or just served) the customer, else the CS assigned there (counter assignment by the Head
 *  Store or picked by the CS itself), else whose customer tablet stands there. crm_cs_id = id in the CRM, nip = employee
 *  number in the REI employee data (CS accounts follow it; new CS have no crm_cs_id). */
const petugasOut = (c: any, t?: any) =>
  t?.cs_id
    ? { id: t.cs_id, crm_cs_id: t.cs_crm, nip: t.cs_nip ?? null, name: t.cs_nama, assigned_by: t.cs_id === c.jaga_id ? asalJaga(c) : null }
    : c.jaga_id
      ? { id: c.jaga_id, crm_cs_id: c.jaga_crm, nip: c.jaga_nip ?? null, name: c.jaga_nama, assigned_by: asalJaga(c) }
      : null;

/** diganti = finished because the next customer is already being served at this counter: nobody may be called. */
const isi = (event: EventLayanan, c: any, staff: ReturnType<typeof petugasOut>, service: ReturnType<typeof layanan>, at: Date, { test = false, diganti = false } = {}) => ({
  event,
  occurred_at: iso(at),
  test,
  call_next: event === 'service.finished' && !diganti,
  branch: cabangOut(c),
  counter: { id: c.id, name: c.nama, status: event === 'service.finished' && !diganti ? 'available' : 'serving', staff },
  service,
});

// The counter's CS: its assignment (counter_tugas) first, else the CS whose tablet stands there.
const COUNTER = `SELECT c.id, c.nama, c.branch_id, c.active_tx_id, b.kode AS branch_kode, b.nama AS branch_nama, b.crm_outlet_id,
                        j.id AS jaga_id, j.nama AS jaga_nama, j.crm_cs_id AS jaga_crm, j.nip AS jaga_nip,
                        CASE WHEN j.id = tj.id THEN tg.oleh END AS tugas_oleh
                   FROM counters c JOIN branches b ON b.id = c.branch_id
                   LEFT JOIN counter_tugas tg ON tg.counter_id = c.id
                   LEFT JOIN staff tj ON tj.id = tg.staff_id AND tj.active AND NOT tj.demo
                   LEFT JOIN tablets tb ON tb.counter_id = c.id
                   LEFT JOIN staff tbs ON tbs.id = tb.staff_id AND tbs.active AND NOT tbs.demo
                   LEFT JOIN LATERAL (SELECT COALESCE(tj.id, tbs.id) AS id) jj ON true
                   LEFT JOIN staff j ON j.id = jj.id`;

/** Records the event and sends it in the background. Never makes the counter itself fail. */
export async function catatLayanan(event: EventLayanan, txId: string, { diganti = false } = {}) {
  if (!antrianEnabled()) return;
  try {
    const t = await one(`SELECT t.id, t.no, t.jenis, t.buyback_lm, t.status, t.demo, t.created_at, t.counter_id, s.id AS cs_id, s.nama AS cs_nama, s.crm_cs_id AS cs_crm, s.nip AS cs_nip,
              (SELECT p.ticket FROM antrian_panggilan p WHERE p.tx_id = t.id ORDER BY p.called_at DESC LIMIT 1) AS ticket
         FROM transactions t JOIN staff s ON s.id = t.staff_id WHERE t.id = $1`, [txId]);
    if (!t || t.demo) return;
    const c = await one(`${COUNTER} WHERE c.id = $1`, [t.counter_id]);
    if (!c) return;
    const now = new Date();
    await q('INSERT INTO antrian_event (branch_id, counter_id, payload, status) VALUES ($1,$2,$3,$4)', [
      c.branch_id,
      c.id,
      JSON.stringify(isi(event, c, petugasOut(c, t), layanan(t, event === 'service.finished' ? now : null), now, { diganti })),
      env.antrianUrl ? 'antre' : 'tarik',
    ]);
    void kirimAntrian();
  } catch (e: any) {
    console.warn('[antrian]', e.message);
  }
}

// ---------- Push ----------
async function post(id: string | number, payload: object): Promise<{ status: number | null; error: string | null }> {
  try {
    const r = await fetch(env.antrianUrl, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.antrianKey}`, 'x-event-id': String(id) },
      body: JSON.stringify({ id: Number(id), ...payload }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await r.body?.cancel().catch(() => {});
    return { status: r.status, error: r.ok ? null : `HTTP ${r.status}` };
  } catch (e: any) {
    return { status: null, error: e.name === 'TimeoutError' ? `Tidak menjawab dalam ${TIMEOUT_MS / 1000} detik` : String(e.cause?.code ?? e.message) };
  }
}

let jalan: Promise<void> | null = null;
let lagi = false;
/** Sends everything that is due. One run at a time, so events of one counter never overtake each other. */
export function kirimAntrian(): Promise<void> {
  if (!antrianEnabled() || !env.antrianUrl) return Promise.resolve();
  lagi = true;
  jalan ??= (async () => {
    try {
      while (lagi) {
        lagi = false;
        while (await satuPutaran());
      }
    } catch (e: any) {
      console.warn('[antrian]', e.message);
    } finally {
      jalan = null;
    }
  })();
  return jalan;
}

async function satuPutaran(): Promise<boolean> {
  // A newer event of the same counter replaces one that could not be delivered: only the latest state counts.
  await q(
    `UPDATE antrian_event e SET status = 'dilewati' WHERE status = 'antre' AND percobaan > 0
        AND EXISTS (SELECT 1 FROM antrian_event n WHERE n.counter_id = e.counter_id AND n.id > e.id AND n.status <> 'uji')`,
  );
  await q(`UPDATE antrian_event SET status = 'gagal' WHERE status = 'antre' AND created_at < now() - $1::interval`, [BERLAKU]);
  // Oldest waiting event of each counter. Claimed for 30 seconds: longer than one request can take.
  const rows = await q(
    `UPDATE antrian_event SET percobaan = percobaan + 1, next_at = now() + interval '30 seconds'
      WHERE id IN (SELECT e.id FROM antrian_event e
                    WHERE e.status = 'antre' AND e.next_at <= now()
                      AND NOT EXISTS (SELECT 1 FROM antrian_event o WHERE o.counter_id = e.counter_id AND o.id < e.id AND o.status = 'antre')
                    ORDER BY e.id LIMIT 20 FOR UPDATE SKIP LOCKED) RETURNING *`,
  );
  await Promise.all(
    rows.map(async (e) => {
      const r = await post(e.id, e.payload);
      if (!r.error) return q(`UPDATE antrian_event SET status = 'terkirim', terkirim_at = now(), error = NULL WHERE id = $1`, [e.id]);
      // 5, 10, 20, 40 seconds, then every minute until it is too old to be useful.
      const detik = Math.min(60, 5 * 2 ** Math.min(e.percobaan - 1, 4));
      console.warn(`[antrian] event ${e.id}: ${r.error}`);
      return q('UPDATE antrian_event SET error = $2, next_at = now() + make_interval(secs => $3) WHERE id = $1', [e.id, r.error, detik]);
    }),
  );
  return rows.length > 0;
}

export function startAntrian() {
  if (!antrianEnabled()) {
    if (env.antrianUrl) console.warn('[antrian] ANTRIAN_WEBHOOK_URL terisi tetapi ANTRIAN_API_KEY kosong: status layanan tidak dikirim');
    return;
  }
  const bersih = () => void q('DELETE FROM antrian_event WHERE created_at < now() - $1::interval', [SIMPAN]).catch(() => {});
  void kirimAntrian();
  bersih();
  setInterval(() => void kirimAntrian(), 5000).unref();
  setInterval(bersih, 6 * 3600_000).unref();
}

// ---------- Calls: the queue machine calls a ticket to a counter ----------
// "A012 ke Counter 2" (from the queue machine, or typed by CS) shows on the console of Counter 2 until CS starts the transaction (the call is then served
// and its ticket goes with service.started/finished), another ticket is called there, or 15 minutes pass.

const CALL_COLS = 'p.id, p.counter_id, p.ticket, p.service, p.jenis, p.buyback_lm, p.source, p.status, p.tx_id, p.panggil_ke, p.called_at, p.mulai_at';
const callOut = (p: any) =>
  p && {
    id: p.id,
    ticket: p.ticket,
    service: p.service,
    /** jual | beli | cek: the transaction type the customer chose for this ticket */
    jenis: p.jenis ?? null,
    /** jual only: true = Buyback LM, false = Jual Perhiasan, null = the ticket does not say */
    buybackLm: p.buyback_lm ?? null,
    source: p.source,
    status: p.status,
    txId: p.tx_id,
    recalls: p.panggil_ke - 1,
    calledAt: iso(p.called_at),
    startedAt: iso(p.mulai_at),
    // The customer is called but CS has not pressed "Mulai layanan" at the queue machine yet. Only in a branch whose
    // queue machine sends that (any start in 30 days), so counters keep working while it does not.
    // ANTRIAN_TUNGGU_MULAI (staging) forces the lock from the first call: the queue app there does send start,
    // so a branch with no start history yet must still show "sedang dipanggil" before the identity form.
    menungguMulai: p.status === 'dipanggil' && p.source === 'api' && !p.mulai_at && (env.antrianTungguMulai || !!p.cabang_mulai),
  };

/** Ticket type: service_type from the queue machine, else read from the service name ("Jual emas"). */
export function jenisLayanan(type: unknown, nama: unknown): 'jual' | 'beli' | 'cek' | null {
  const t = String(type ?? '').trim().toLowerCase();
  if (t === 'jual' || t === 'beli' || t === 'cek') return t;
  if ((SUBTIPE_JUAL as readonly string[]).includes(t)) return 'jual';
  const s = String(nama ?? '').toLowerCase();
  if (/cek|periksa|uji/.test(s)) return 'cek';
  if (/buy\s*back|jual/.test(s)) return 'jual';
  if (/beli/.test(s)) return 'beli';
  return null;
}

/** Which jual the ticket is: from service_type (jual_perhiasan / buyback_lm), else from the service name. null = not said. */
export function layananBuybackLm(type: unknown, nama: unknown): boolean | null {
  if (jenisLayanan(type, nama) !== 'jual') return null;
  const t = String(type ?? '').trim().toLowerCase();
  if (t === 'buyback_lm') return true;
  if (t === 'jual_perhiasan') return false;
  const s = String(nama ?? '').toLowerCase();
  const lm = /logam\s*mulia|\blm\b/.test(s), perhiasan = /perhiasan/.test(s);
  return lm === perhiasan ? null : lm;
}

/** What the console shows: a call still waiting, or the one whose customer is being served now. */
export async function panggilanCounter(counterId: string) {
  const p = await one(
    `SELECT ${CALL_COLS},
            EXISTS (SELECT 1 FROM antrian_panggilan m WHERE m.branch_id = p.branch_id AND m.mulai_at > now() - interval '30 days') AS cabang_mulai
       FROM antrian_panggilan p JOIN counters c ON c.id = p.counter_id
      WHERE p.counter_id = $1 AND ((p.status = 'dipanggil' AND p.called_at > now() - $2::interval) OR (p.tx_id IS NOT NULL AND p.tx_id = c.active_tx_id))
      ORDER BY p.called_at DESC LIMIT 1`,
    [counterId, BERLAKU],
  );
  return callOut(p);
}

/** Ticket called to this counter whose service has not been started at the queue machine: the identity form waits. */
export async function tiketBelumDimulai(counterId: string): Promise<string | null> {
  const c = await panggilanCounter(counterId);
  return c?.menungguMulai ? c.ticket : null;
}

let siar: ((counterId: string, call: ReturnType<typeof callOut>) => void) | null = null;
/** Set by realtime.ts (no import cycle): sends the call to the counter's console. */
export const onPanggilan = (fn: typeof siar) => void (siar = fn);
const umumkan = async (counterId: string) => siar?.(counterId, await panggilanCounter(counterId));

/** Ticket number as sent by the queue machine or typed by CS: "a 012" → "A012". */
export function rapikanTiket(raw: unknown): string | null {
  const s = String(raw ?? '').replace(/\s+/g, '').toUpperCase();
  return /^[A-Z0-9][A-Z0-9\-_/.]{0,31}$/.test(s) ? s : null;
}

/** A call to a counter. The same ticket called again only moves called_at; an older waiting call is superseded. */
export async function panggil(
  counterId: string,
  ticket: string,
  { source, service = null, jenis = null, buybackLm = null, mulai = false, at = null }: { source: 'api' | 'manual'; service?: string | null; jenis?: string | null; buybackLm?: boolean | null; mulai?: boolean; at?: Date | null },
) {
  const c = await one('SELECT id, branch_id FROM counters WHERE id = $1', [counterId]);
  if (!c) throw new Error('counter tidak ada');
  // Called again with started=true is the start, not a recall: the customer is not called once more.
  const ulang = await one(
    `UPDATE antrian_panggilan p
        SET called_at = CASE WHEN $7::boolean THEN called_at ELSE COALESCE($3, now()) END,
            panggil_ke = CASE WHEN $7::boolean THEN panggil_ke ELSE panggil_ke + 1 END,
            service = COALESCE($4, service), jenis = COALESCE($6, jenis),
            buyback_lm = CASE WHEN COALESCE($6, jenis) = 'jual' THEN COALESCE($8::boolean, buyback_lm) END, mulai_at = CASE WHEN $7::boolean THEN COALESCE(mulai_at, now()) ELSE mulai_at END
      WHERE counter_id = $1 AND ticket = $2 AND status = 'dipanggil' AND called_at > now() - $5::interval RETURNING ${CALL_COLS}`,
    [counterId, ticket, at, service, BERLAKU, jenis, mulai, buybackLm],
  );
  const p =
    ulang ??
    (await one(
      `WITH lama AS (UPDATE antrian_panggilan SET status = 'diganti' WHERE counter_id = $1 AND status = 'dipanggil')
       INSERT INTO antrian_panggilan AS p (branch_id, counter_id, ticket, service, jenis, source, called_at, mulai_at, buyback_lm)
       VALUES ($2,$1,$3,$4,$7,$5,COALESCE($6, now()),CASE WHEN $8::boolean THEN now() END,$9) RETURNING ${CALL_COLS}`,
      [counterId, c.branch_id, ticket, service, source, at, jenis, mulai, buybackLm],
    ));
  await umumkan(counterId);
  return callOut(p);
}

/** CS pressed "Mulai layanan" at the queue machine: the customer is at the counter, the identity form opens. */
export async function mulaiPanggilan(id: string) {
  const p = await one(`UPDATE antrian_panggilan p SET mulai_at = COALESCE(mulai_at, now()) WHERE id = $1 AND status = 'dipanggil' RETURNING ${CALL_COLS}`, [id]);
  if (p) await umumkan(p.counter_id);
  return callOut(p);
}

/** Cancelled by the queue machine or dismissed by CS. Only a call still waiting. */
export async function batalPanggil(id: string, counterId?: string) {
  const p = await one(
    `UPDATE antrian_panggilan p SET status = 'batal' WHERE id = $1 AND status = 'dipanggil' AND ($2::uuid IS NULL OR counter_id = $2) RETURNING ${CALL_COLS}`,
    [id, counterId ?? null],
  );
  if (p) await umumkan(p.counter_id);
  return callOut(p);
}

/** A transaction started at the counter: it serves the waiting call, if any. Before service.started, which carries the ticket. */
export async function layaniPanggilan(counterId: string, txId: string) {
  try {
    await q(
      `UPDATE antrian_panggilan SET status = 'dilayani', tx_id = $2
        WHERE id = (SELECT id FROM antrian_panggilan WHERE counter_id = $1 AND status = 'dipanggil' AND called_at > now() - $3::interval ORDER BY called_at DESC LIMIT 1)`,
      [counterId, txId, BERLAKU],
    );
    await umumkan(counterId);
  } catch (e: any) {
    console.warn('[antrian]', e.message);
  }
}

// ---------- Pull ----------
class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}
const sha = (s: string) => crypto.createHash('sha256').update(s).digest();

export async function antrianRoutes(app: FastifyInstance) {
  app.setErrorHandler((err: any, _req, reply) => {
    const status = err instanceof ApiError ? err.status : (err.statusCode ?? 500);
    if (status >= 500) app.log.error(err);
    const code = err instanceof ApiError ? err.code : status >= 500 ? 'server_error' : 'bad_request';
    reply.status(status).send({ error: { code, message: status >= 500 ? 'Terjadi kesalahan server' : err.message } });
  });
  app.addHook('onRequest', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    if (!antrianEnabled()) throw new ApiError(503, 'not_configured', 'API antrian belum diaktifkan di server (ANTRIAN_API_KEY)');
    const key = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '';
    if (!crypto.timingSafeEqual(sha(key), sha(env.antrianKey))) throw new ApiError(401, 'unauthorized', 'Kunci API salah atau tidak dikirim');
  });

  const cabang = async (req: FastifyRequest) => {
    const kode = (req.query as { branch?: unknown }).branch;
    if (kode == null || kode === '') return null;
    const b = await one('SELECT id FROM branches WHERE lower(kode) = lower($1)', [String(kode)]);
    if (!b) throw new ApiError(404, 'branch_not_found', `Cabang "${kode}" tidak ada`);
    return b.id as string;
  };

  app.get('/counters', async (req) => {
    const rows = await q(
      `SELECT c.*, t.id AS tx_id, t.no, t.jenis, t.buyback_lm, t.status, t.created_at, s.id AS cs_id, s.nama AS cs_nama, s.crm_cs_id AS cs_crm, s.nip AS cs_nip,
              (SELECT p.ticket FROM antrian_panggilan p WHERE p.tx_id = t.id ORDER BY p.called_at DESC LIMIT 1) AS ticket FROM (${COUNTER}) c
         LEFT JOIN transactions t ON t.id = c.active_tx_id AND NOT t.demo
         LEFT JOIN staff s ON s.id = t.staff_id
        WHERE ($1::uuid IS NULL OR c.branch_id = $1) ORDER BY c.branch_kode, ${urutCounter('c.nama')}`,
      [await cabang(req)],
    );
    return {
      server_time: iso(new Date()),
      data: rows.map((c) => ({
        id: c.id,
        name: c.nama,
        branch: cabangOut(c),
        status: c.tx_id ? 'serving' : 'available',
        staff: petugasOut(c, c),
        service: c.tx_id ? layanan({ ...c, id: c.tx_id }, null) : null,
      })),
    };
  });

  app.get('/events', async (req) => {
    const f = req.query as { after?: string; limit?: string };
    const branch = await cabang(req);
    if (f.after != null && !/^\d{1,15}$/.test(f.after)) throw new ApiError(400, 'bad_request', 'after harus angka (id event terakhir)');
    const limit = Math.min(200, Math.max(1, Number(f.limit) || 50));
    // Half a second old: ids are handed out before commit, so a lower id could still be on its way.
    const siap = `($1::uuid IS NULL OR branch_id = $1) AND created_at < now() - interval '500 milliseconds'`;
    const rows = f.after == null ? [] : await q(`SELECT * FROM antrian_event WHERE ${siap} AND id > $2 ORDER BY id LIMIT $3`, [branch, f.after, limit + 1]);
    const more = rows.length > limit;
    const data = rows.slice(0, limit);
    // Without "after": no history, only where to start from.
    const last = f.after == null ? Number((await one(`SELECT max(id) AS id FROM antrian_event WHERE ${siap}`, [branch]))?.id ?? 0) : Number(data.at(-1)?.id ?? f.after);
    return {
      data: data.map((e) => ({
        id: Number(e.id),
        ...e.payload,
        delivery: { status: STATUS_KIRIM[e.status] ?? e.status, attempts: e.percobaan, error: e.error, delivered_at: iso(e.terkirim_at) },
      })),
      last_id: last,
      has_more: more,
    };
  });

  // The queue machine calls a ticket to a counter: it shows on that counter's CS console.
  app.post('/calls', async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const ticket = rapikanTiket(b.ticket);
    if (!ticket) throw new ApiError(400, 'bad_request', 'ticket wajib: 1–32 huruf/angka, contoh "A012"');
    const counterId = await counterDari(b);
    let at: Date | null = null;
    if (b.called_at != null) {
      at = new Date(String(b.called_at));
      if (isNaN(at.getTime()) || Math.abs(at.getTime() - Date.now()) > 3600_000) throw new ApiError(400, 'bad_request', 'called_at harus waktu ISO 8601 dalam satu jam terakhir');
    }
    const service = b.service == null || b.service === '' ? null : String(b.service).slice(0, 60);
    if (b.service_type != null && b.service_type !== '' && !['jual', 'beli', 'cek', ...SUBTIPE_JUAL].includes(String(b.service_type)))
      throw new ApiError(400, 'bad_request', 'service_type harus jual, jual_perhiasan, buyback_lm, beli, atau cek');
    if (b.started != null && typeof b.started !== 'boolean') throw new ApiError(400, 'bad_request', 'started harus true atau false');
    const call = await panggil(counterId, ticket, { source: 'api', service, jenis: jenisLayanan(b.service_type, service), buybackLm: layananBuybackLm(b.service_type, service), mulai: b.started === true, at });
    const c = await one(`${COUNTER} WHERE c.id = $1`, [counterId]);
    return { call: callApi(call), counter: { id: c.id, name: c.nama, status: c.active_tx_id ? 'serving' : 'available' }, branch: cabangOut(c) };
  });

  // CS pressed "Mulai layanan" at the queue machine: the customer is at the counter, the identity form opens.
  app.post('/calls/:id/start', async (req) => {
    const { id } = req.params as { id: string };
    const p = UUID.test(id) ? await one('SELECT status FROM antrian_panggilan WHERE id = $1', [id]) : null;
    if (!p) throw new ApiError(404, 'call_not_found', 'Panggilan tidak ada');
    if (p.status !== 'dipanggil') throw new ApiError(409, 'call_closed', `Panggilan sudah ${STATUS_CALL[p.status] ?? p.status}`);
    return { call: callApi(await mulaiPanggilan(id)) };
  });

  app.delete('/calls/:id', async (req) => {
    const { id } = req.params as { id: string };
    const p = UUID.test(id) ? await one('SELECT status FROM antrian_panggilan WHERE id = $1', [id]) : null;
    if (!p) throw new ApiError(404, 'call_not_found', 'Panggilan tidak ada');
    if (p.status !== 'dipanggil') throw new ApiError(409, 'call_closed', `Panggilan sudah ${STATUS_CALL[p.status] ?? p.status}`);
    return { call: callApi(await batalPanggil(id)) };
  });

  /** counter_id, or branch (code) / crm_outlet_id with counter: a number (2 = "Counter 2" or "Loket 2") or the exact name. */
  async function counterDari(b: Record<string, unknown>): Promise<string> {
    if (b.counter_id != null) {
      const id = String(b.counter_id);
      const c = UUID.test(id) ? await one('SELECT id FROM counters WHERE id = $1', [id]) : null;
      if (!c) throw new ApiError(404, 'counter_not_found', 'counter_id tidak ada; ambil dari GET /counters');
      return c.id;
    }
    const br =
      b.branch != null && b.branch !== ''
        ? await one('SELECT id, kode FROM branches WHERE lower(kode) = lower($1)', [String(b.branch)])
        : b.crm_outlet_id != null && /^\d{1,10}$/.test(String(b.crm_outlet_id))
          ? await one('SELECT id, kode FROM branches WHERE crm_outlet_id = $1', [Number(b.crm_outlet_id)])
          : undefined;
    if (br === undefined) throw new ApiError(400, 'bad_request', 'Kirim counter_id, atau branch (kode cabang) / crm_outlet_id bersama counter');
    if (!br) throw new ApiError(404, 'branch_not_found', `Cabang "${b.branch ?? b.crm_outlet_id}" tidak ada`);
    const n = String(b.counter ?? '').trim();
    if (!n) throw new ApiError(400, 'bad_request', 'counter wajib: nomor (2) atau nama counter ("Counter 2")');
    const rows = await q(
      `SELECT id FROM counters WHERE branch_id = $1 AND (lower(nama) = lower($2) OR ($2 ~ '^\\d{1,3}$' AND nama ~* ('^\\s*(counter|loket)?\\s*0*' || ltrim($2, '0') || '\\s*$')))`,
      [br.id, n],
    );
    if (rows.length !== 1) throw new ApiError(404, 'counter_not_found', rows.length ? `Nama counter "${n}" ganda di cabang ${br.kode}; pakai counter_id` : `Counter "${n}" tidak ada di cabang ${br.kode}; lihat GET /counters?branch=${br.kode}`);
    return rows[0].id;
  }

  // Sign-in on the queue machine with a Monitoring CS account: is this username + PIN right? The PIN is only
  // checked here and never stored or returned (the server keeps only its hash). Same lockout as the staff login.
  app.post('/staff/verify', async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const login = String(b.username ?? '').trim().toLowerCase();
    const pin = String(b.pin ?? '');
    if (!login || !pin) throw new ApiError(400, 'bad_request', 'username dan pin wajib');
    if (login.length > 120 || pin.length > 64) throw new ApiError(400, 'bad_request', 'username atau pin terlalu panjang');
    const kunci = loginLockedMin(login);
    if (kunci) throw new ApiError(429, 'too_many_attempts', `Terlalu banyak PIN salah — coba lagi dalam ${kunci} menit`);
    // Optional: the branch the queue machine stands in; the account must belong to it.
    const br =
      b.branch != null && b.branch !== ''
        ? await one('SELECT id, kode FROM branches WHERE lower(kode) = lower($1)', [String(b.branch)])
        : b.crm_outlet_id != null && b.crm_outlet_id !== ''
          ? /^\d{1,10}$/.test(String(b.crm_outlet_id))
            ? await one('SELECT id, kode FROM branches WHERE crm_outlet_id = $1', [Number(b.crm_outlet_id)])
            : null
          : undefined;
    if (br === null) throw new ApiError(404, 'branch_not_found', `Cabang "${b.branch ?? b.crm_outlet_id}" tidak ada`);
    const s = await one(
      `SELECT s.id, s.username, s.nama, s.role, s.active, s.demo, s.pin_hash, s.crm_cs_id, s.nip, s.branch_id, b.kode AS branch_kode, b.nama AS branch_nama, b.crm_outlet_id
         FROM staff s JOIN branches b ON b.id = s.branch_id
        WHERE s.username = $1 OR (s.email IS NOT NULL AND lower(s.email) = $1) ORDER BY s.username = $1 DESC LIMIT 1`,
      [login],
    );
    if (!s || !s.pin_hash || !checkPin(pin, s.pin_hash)) {
      loginFailed(login);
      throw new ApiError(401, 'invalid_credentials', 'Username atau PIN salah');
    }
    loginOk(login);
    if (!s.active) throw new ApiError(403, 'account_inactive', 'Akun nonaktif — hubungi admin');
    // Roving checkers and admin pusat work in every branch.
    if (br && br.id !== s.branch_id && !['checker', 'superadmin'].includes(s.role))
      throw new ApiError(403, 'wrong_branch', `Akun ${s.username} bukan petugas cabang ${br.kode}`);
    await audit(null, s.nama, 'antrian.staff_verify', { username: s.username, branch: br?.kode ?? null });
    return {
      valid: true,
      staff: { id: s.id, crm_cs_id: s.crm_cs_id ?? null, nip: s.nip ?? null, username: s.username, name: s.nama, role: s.role, demo: !!s.demo },
      branch: cabangOut(s),
    };
  });

  // For the queue team: a sample event for one counter, through the webhook and in /events.
  app.post('/test', async (req) => {
    const b = (req.body ?? {}) as { counter_id?: unknown; event?: unknown };
    const event = (b.event ?? 'service.finished') as EventLayanan;
    if (event !== 'service.finished' && event !== 'service.started') throw new ApiError(400, 'bad_request', 'event harus service.started atau service.finished');
    const id = String(b.counter_id ?? '');
    const c = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? await one(`${COUNTER} WHERE c.id = $1`, [id]) : null;
    if (!c) throw new ApiError(404, 'counter_not_found', 'counter_id tidak ada; ambil dari GET /counters');
    const now = new Date();
    const contoh = { id: '00000000-0000-0000-0000-000000000000', no: 'UJI', ticket: 'A001', jenis: 'jual', status: 'lunas', created_at: new Date(now.getTime() - 600_000) };
    const payload = isi(event, c, petugasOut(c), layanan(contoh, event === 'service.finished' ? now : null), now, { test: true });
    const row = await one(`INSERT INTO antrian_event (branch_id, counter_id, payload, status) VALUES ($1,$2,$3,'uji') RETURNING id`, [c.branch_id, c.id, JSON.stringify(payload)]);
    const r = env.antrianUrl ? await post(row.id, payload) : null;
    if (r) await q('UPDATE antrian_event SET percobaan = 1, error = $2, terkirim_at = CASE WHEN $2::text IS NULL THEN now() END WHERE id = $1', [row.id, r.error]);
    return {
      sent: { id: Number(row.id), ...payload },
      webhook: r ? { configured: true, delivered: !r.error, http_status: r.status, error: r.error } : { configured: false, delivered: false, http_status: null, error: 'Alamat webhook belum diatur' },
    };
  });
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const STATUS_CALL: Record<string, string> = { dipanggil: 'called', dilayani: 'served', diganti: 'superseded', batal: 'cancelled' };
/** A call as the queue machine sees it (English names, like the events). */
const callApi = (p: any) =>
  p && {
    id: p.id,
    ticket: p.ticket,
    service: p.service,
    service_type: p.jenis,
    service_subtype: subtipeJual(p.jenis, p.buybackLm),
    source: p.source,
    status: STATUS_CALL[p.status] ?? p.status,
    recalls: p.recalls,
    called_at: p.calledAt,
    started_at: p.startedAt,
    transaction_id: p.txId,
  };
const STATUS_KIRIM: Record<string, string> = { antre: 'pending', terkirim: 'delivered', gagal: 'failed', dilewati: 'superseded', tarik: 'pull_only', uji: 'test' };
