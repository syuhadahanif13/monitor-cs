// E-meterai on the Surat Keterangan Kepemilikan Emas, through ezMeterai (Peruri partner).
// API reference: https://ezmeterai.id/docs (needs an ezMeterai login).
//
// Signing on the tablet only adds a row to `meterai`; this queue does the rest in the background, so a sale
// never waits for ezMeterai:  PDF → upload → stamp → (webhook or poll) status → download → keep our own copy.
//
// Every stamp costs money. A letter keeps ONE external_id until ezMeterai itself says that stamping failed, and
// ezMeterai refuses a second request with the same external_id (409), so a timeout or a restart cannot pay twice.
// Demo transactions are never queued, nor transactions worth less than BATAS_METERAI (Rp5.000.000): those need no
// e-meterai. The value is looked at again with the final figures when the CS signs the nota.
import crypto from 'node:crypto';
import { nilaiEmasTx, perluMeterai, type Transaction } from '@rajaemas/shared';
import { audit, one, q } from './db.ts';
import { env } from './env.ts';
import { publishTx } from './realtime.ts';
import { saveFile, readStored } from './storage.ts';
import { suratKepemilikanPdf, type MeteraiBox } from './suratpdf.ts';
import { loadTx } from './txview.ts';

const EMETERAI = 1; // product_id

/** An ezMeterai account is set: letters already sent there are still finished, also while e-meterai is switched off. */
const adaAkun = () => !!env.ezMeteraiKey;
/** New letters get an e-meterai (EZMETERAI_AKTIF=1 and an account). */
export const meteraiEnabled = () => env.ezMeteraiAktif && adaAkun();

class EzError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The letter itself can never be stamped: no use trying again by itself. */
class SuratTidakLengkap extends Error {}

async function ez(method: string, url: string, body?: unknown, pdf?: Buffer): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(env.ezMeteraiUrl + url, {
      method,
      headers: {
        'x-api-key': env.ezMeteraiKey,
        ...(env.ezMeteraiClientId ? { 'x-client-id': env.ezMeteraiClientId } : {}),
        ...(pdf ? { 'content-type': 'application/pdf' } : body ? { 'content-type': 'application/json' } : {}),
      },
      body: pdf ? new Uint8Array(pdf) : body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60_000),
    });
  } catch (e: any) {
    throw new EzError(0, `ezMeterai tidak terjangkau: ${e.message}`);
  }
  if (res.ok) return res;
  const j: any = await res.json().catch(() => null);
  const msg = typeof j?.msg === 'string' ? j.msg : typeof j?.message === 'string' ? j.message : '';
  const ip = /IP address (\S+) not allowed/i.exec(msg)?.[1];
  if (ip || /whitelist/i.test(msg)) throw new EzError(res.status, `IP server${ip ? ` ${ip}` : ''} belum didaftarkan di ezMeterai (menu Integrasi → Whitelist IP)`);
  if (res.status === 402) throw new EzError(402, 'Kuota e-Meterai habis — isi ulang di ezMeterai, pembubuhan dilanjutkan otomatis');
  if (res.status === 401) throw new EzError(401, 'API Key ezMeterai ditolak');
  throw new EzError(res.status, `ezMeterai menjawab HTTP ${res.status}${msg ? `: ${msg}` : ''}`);
}

/** PDF coordinates: origin bottom-left, points. */
export const bboxOf = (b: MeteraiBox) => ({
  llx: Math.round(b.x),
  lly: Math.round(b.pageHeight - b.y - b.size),
  urx: Math.round(b.x + b.size),
  ury: Math.round(b.pageHeight - b.y),
});

const pdfOf = async (docId: string) => {
  const d = await one(
    `SELECT d.content, d.signature_path, d.signed_at, d.content_hash, t.cs_ttd_path, t.cs_ttd_nama
       FROM documents d JOIN transactions t ON t.id = d.tx_id WHERE d.id = $1`,
    [docId],
  );
  if (!d) throw new Error('Surat tidak ditemukan');
  if (!d.cs_ttd_path) throw new Error('CS belum menandatangani nota');
  const baca = (path: string, apa: string) =>
    readStored(path).catch((e) => {
      throw e.code === 'ENOENT' ? new SuratTidakLengkap(`Gambar ${apa} sudah tidak ada di penyimpanan, jadi e-meterai tidak bisa dibubuhkan`) : e;
    });
  const sig = await baca(d.signature_path, 'tanda tangan surat ini');
  const ttdCs = await baca(d.cs_ttd_path, 'tanda tangan petugas di nota');
  return suratKepemilikanPdf(d.content, sig, d.signed_at, d.content_hash, { ttd: ttdCs, nama: d.cs_ttd_nama ?? null });
};

/**
 * Called right after the customer signed. Does nothing for demo transactions or without an API key. The letter is
 * stamped once the CS has signed the nota too (the officer's signature is part of the stamped PDF): see `kerjakan`
 * and `notaDitandatangani`.
 */
export async function antreMeterai(tx: Pick<Transaction, 'demo'>, doc: { id: string; no: string }) {
  if (!meteraiEnabled() || tx.demo) return;
  await q('INSERT INTO meterai (doc_id, external_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [doc.id, externalId(doc)]);
  void kerjakan();
}
const externalId = (doc: { id: string; no: string }, n = 1) =>
  `${doc.no}-${doc.id.slice(0, 8)}${n > 1 ? `-${n}` : ''}`.replace(/[^A-Za-z0-9_-]+/g, '-');

/** Staff pressed "Bubuhkan" / "Coba lagi". */
export async function ulangiMeterai(tx: Transaction): Promise<void> {
  if (!env.ezMeteraiAktif) throw new Error('E-meterai sedang dimatikan: surat memakai meterai tempel di kertas');
  if (!adaAkun()) throw new Error('E-meterai belum diaktifkan (EZMETERAI_API_KEY)');
  if (tx.demo) throw new Error('Transaksi demo tidak dibubuhi e-meterai');
  if (tx.meteraiKertas) throw new Error('Surat transaksi ini ditandatangani di kertas dengan meterai tempel');
  const d = await one(`SELECT id, no FROM documents WHERE tx_id = $1 AND kind = 'kepemilikan'`, [tx.id]);
  if (!d) throw new Error('Surat kepemilikan belum ditandatangani');
  const m = await one('SELECT * FROM meterai WHERE doc_id = $1', [d.id]);
  if (m?.status === 'selesai') throw new Error('Surat sudah bermeterai');
  if (!(await one('SELECT 1 FROM transactions WHERE id = $1 AND cs_ttd_path IS NOT NULL', [tx.id])))
    throw new Error('CS belum menandatangani nota: e-meterai dibubuhkan otomatis setelah nota ditandatangani');
  if (!m && !perluMeterai(nilaiEmasTx(tx, 'final'))) throw new Error('Transaksi di bawah Rp5.000.000 tidak memerlukan e-meterai');
  if (!m) return antreMeterai(tx, { id: d.id, no: d.no });
  if (m.status === 'proses') {
    await q('UPDATE meterai SET next_at = now() WHERE doc_id = $1', [d.id]);
  } else {
    const n = Number(/-(\d+)$/.exec(m.external_id.slice(externalId(d).length))?.[1] ?? 1) + 1;
    await q(
      `UPDATE meterai SET status = 'antre', next_at = now(), percobaan = 0, error = NULL, proses_at = NULL, ditolak = false,
              external_id = $2, file_key = CASE WHEN ditolak THEN NULL ELSE file_key END
        WHERE doc_id = $1 AND status IN ('antre', 'gagal')`,
      [d.id, m.ditolak ? externalId(d, n) : m.external_id],
    );
  }
  void kerjakan();
}

/** The CS signed the nota: the ownership letter waiting for that signature can be stamped now. */
export async function notaDitandatangani(txId: string) {
  if (!env.ezMeteraiAktif) {
    // Switched off: this letter is a paper one for good, also when e-meterai is switched on again later.
    const kirim = await one(
      `SELECT 1 FROM meterai m JOIN documents d ON d.id = m.doc_id WHERE d.tx_id = $1 AND (m.status IN ('proses', 'selesai') OR m.file_key IS NOT NULL)`,
      [txId],
    );
    if (kirim) return;
    await q(`UPDATE transactions SET meterai_kertas = true WHERE id = $1 AND jenis = 'jual'`, [txId]);
    await q(`DELETE FROM meterai WHERE status = 'antre' AND doc_id IN (SELECT id FROM documents WHERE tx_id = $1)`, [txId]);
    return;
  }
  if (!meteraiEnabled()) return;
  // The final value decides: a letter not stamped yet is dropped below BATAS_METERAI, and queued when the
  // value rose to it during validation.
  const tx = await loadTx(txId);
  if (!tx) return;
  if (!perluMeterai(nilaiEmasTx(tx, 'final')) || tx.meteraiKertas) {
    await q(`DELETE FROM meterai WHERE status = 'antre' AND file_key IS NULL AND doc_id IN (SELECT id FROM documents WHERE tx_id = $1)`, [txId]);
    return;
  }
  const d = await one(`SELECT id, no FROM documents WHERE tx_id = $1 AND kind = 'kepemilikan'`, [txId]);
  if (d) await antreMeterai(tx, d);
  await q(`UPDATE meterai SET next_at = now() WHERE status = 'antre' AND doc_id IN (SELECT id FROM documents WHERE tx_id = $1)`, [txId]);
  void kerjakan();
}

/**
 * CS picks e-meterai (default) or a paper letter with a physical meterai, until the nota is signed (nothing is sent to
 * ezMeterai before that). `sendiri` = paper with the customer's own materai: no fee, so only until the customer signs the
 * BAST (the total is fixed then; the transaction is no longer 'aktif'). Paper drops the letter from the queue; back to e-meterai queues it again when it needs one.
 */
export async function pilihMeteraiKertas(tx: Transaction, kertas: boolean, sendiri = false): Promise<void> {
  if (tx.jenis !== 'jual') throw new Error('Hanya transaksi jual yang memakai meterai');
  if (tx.status !== 'aktif') throw new Error('Transaksi sudah tidak berjalan');
  if (!kertas && !env.ezMeteraiAktif) throw new Error('E-meterai sedang dimatikan: surat memakai meterai tempel di kertas');
  if (sendiri && !kertas) throw new Error('Materai milik pribadi hanya untuk surat kertas');
  if (sendiri && !perluMeterai(nilaiEmasTx(tx, 'final'))) throw new Error('Nilai emas di bawah Rp5 juta tidak memakai materai');
  if (tx.ttdCs) throw new Error('Nota sudah ditandatangani CS: pilihan meterai terkunci');
  const m = await one(
    `SELECT m.status FROM meterai m JOIN documents d ON d.id = m.doc_id WHERE d.tx_id = $1 AND (m.status IN ('proses', 'selesai') OR m.file_key IS NOT NULL)`,
    [tx.id],
  );
  if (m) throw new Error('Surat sudah dikirim untuk e-meterai');
  await q('UPDATE transactions SET meterai_kertas = $2, meterai_sendiri = $3 WHERE id = $1', [tx.id, kertas, sendiri]);
  if (kertas) {
    await q(`DELETE FROM meterai WHERE file_key IS NULL AND doc_id IN (SELECT id FROM documents WHERE tx_id = $1)`, [tx.id]);
    return;
  }
  const d = await one(`SELECT id, no FROM documents WHERE tx_id = $1 AND kind = 'kepemilikan'`, [tx.id]);
  if (d && perluMeterai(nilaiEmasTx(tx, 'final'))) await antreMeterai(tx, d);
}

/** ezMeterai calls our webhook when a document is finished. Only a hint: the result is read from the API itself. */
export function webhookSah(token: unknown): boolean {
  if (!env.ezMeteraiWebhookToken || typeof token !== 'string') return false;
  const h = (s: string) => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(h(token), h(env.ezMeteraiWebhookToken));
}
export async function webhookMeterai(extId: unknown) {
  if (typeof extId !== 'string') return;
  await q(`UPDATE meterai SET next_at = now() WHERE external_id = $1 AND status IN ('antre', 'proses')`, [extId]);
  void kerjakan();
}

export async function kuotaMeterai(): Promise<number | null> {
  const list: any = await (await ez('GET', '/v1/quotation')).json();
  const rows: any[] = Array.isArray(list) ? list : (list?.data ?? []);
  const r = rows.find((x) => x.product_id === EMETERAI || (x.product_name ?? x.product) === 'emeterai');
  return r ? Number(r.quotation) : null;
}

// ---- Queue -----------------------------------------------------------------------------------------------

let jalan = false;
let lagi = false;
/** Works through everything that is due. One run at a time in this process; rows are claimed, so two servers are safe too. */
export async function kerjakan(): Promise<void> {
  if (!adaAkun()) return;
  if (jalan) {
    lagi = true;
    return;
  }
  jalan = true;
  try {
    do {
      lagi = false;
      for (;;) {
        // Claim for 5 minutes: longer than one step can take, so nobody else works on the same letter.
        // A letter not sent yet waits for the CS signature on the nota (it goes into the stamped PDF), and is never sent
        // when the CS chose a paper letter with a physical meterai or while e-meterai is switched off.
        const row = await one(
          `UPDATE meterai SET next_at = now() + interval '5 minutes', percobaan = percobaan + 1
            WHERE doc_id = (SELECT m.doc_id FROM meterai m
                             WHERE m.next_at <= now()
                               AND (m.status = 'proses'
                                    OR m.status = 'antre' AND $1 AND EXISTS (SELECT 1 FROM documents d JOIN transactions t ON t.id = d.tx_id
                                                                      WHERE d.id = m.doc_id AND t.cs_ttd_path IS NOT NULL AND NOT t.meterai_kertas))
                             ORDER BY m.next_at LIMIT 1 FOR UPDATE OF m SKIP LOCKED) RETURNING *`,
          [env.ezMeteraiAktif],
        );
        if (!row) break;
        await satu(row);
      }
    } while (lagi);
  } catch (e: any) {
    console.warn('[meterai]', e.message);
  } finally {
    jalan = false;
  }
}

async function satu(m: any) {
  try {
    // Not sent yet: a letter whose final value is below BATAS_METERAI never gets an e-meterai (also when the value fell
    // during validation after the letter was queued).
    if (m.status === 'antre' && !m.file_key) {
      const d = await one('SELECT tx_id FROM documents WHERE id = $1', [m.doc_id]);
      const tx = d && (await loadTx(d.tx_id));
      if (tx && !perluMeterai(nilaiEmasTx(tx, 'final'))) {
        await q(`DELETE FROM meterai WHERE doc_id = $1 AND status = 'antre' AND file_key IS NULL`, [m.doc_id]);
        return;
      }
    }
    if (m.status === 'antre') await bubuhkan(m);
    else await cekHasil(m);
  } catch (e: any) {
    const s = e instanceof EzError ? e.status : -1;
    if ((s === 400 && m.status === 'antre') || e instanceof SuratTidakLengkap) {
      // The request itself is refused: trying again changes nothing.
      await q(`UPDATE meterai SET status = 'gagal', error = $2 WHERE doc_id = $1`, [m.doc_id, e.message]);
    } else {
      // Account problem (quota, key, IP): every 15 minutes. Anything else: 30 s, 1, 2, 4 … 30 minutes.
      const detik = [401, 402, 403].includes(s) ? 900 : Math.min(1800, 30 * 2 ** Math.min(m.percobaan - 1, 6));
      await q(
        `UPDATE meterai SET error = $2, next_at = now() + make_interval(secs => $3), file_key = CASE WHEN $4 THEN NULL ELSE file_key END WHERE doc_id = $1`,
        [m.doc_id, e.message, detik, s === 422], // 422: uploaded file no longer there → upload again
      );
    }
    console.warn(`[meterai] ${m.external_id}: ${e.message}`);
  }
  const c = await one('SELECT t.counter_id, t.id AS tx_id FROM documents d JOIN transactions t ON t.id = d.tx_id WHERE d.id = $1', [m.doc_id]);
  const aktif = c && (await one('SELECT 1 FROM counters WHERE id = $1 AND active_tx_id = $2', [c.counter_id, c.tx_id]));
  if (aktif) await publishTx(c.counter_id).catch(() => {});
}

const terima = (docId: string, ref: string | null) =>
  q(
    `UPDATE meterai SET status = 'proses', percobaan = 0, error = NULL, proses_at = now(), reference_id = COALESCE($2, reference_id),
            next_at = now() + interval '15 seconds' WHERE doc_id = $1`,
    [docId, ref],
  );

async function bubuhkan(m: any) {
  if (m.percobaan > 1 && m.file_key) {
    // An earlier try may have reached them although we got no answer: ask before sending anything again.
    const r = await ez('GET', `/v1/doc/${encodeURIComponent(m.external_id)}/status`).catch((e) => {
      if (e instanceof EzError && e.status === 404) return null;
      throw e;
    });
    if (r) return void (await terima(m.doc_id, ((await r.json()) as any)?.data?.reference ?? null));
  }
  const { pdf, box } = await pdfOf(m.doc_id);
  let key = m.file_key as string | null;
  if (!key) {
    // Their reference shows POST in one place and PUT in another.
    const up = await ez('POST', '/v2/doc/upload', undefined, pdf).catch((e) => {
      if (e instanceof EzError && [404, 405].includes(e.status)) return ez('PUT', '/v2/doc/upload', undefined, pdf);
      throw e;
    });
    key = ((await up.json()) as any).file_key;
    if (!key) throw new Error('ezMeterai tidak mengembalikan file_key');
    await q('UPDATE meterai SET file_key = $2, saksi_di_pdf = true WHERE doc_id = $1', [m.doc_id, key]);
  }
  let ref: string | null = null;
  try {
    const r: any = await (
      await ez('POST', '/v1/doc/stamp', {
        file: key,
        external_id: m.external_id,
        items: [{ product_id: EMETERAI, page: box.page, bbox: bboxOf(box) }],
      })
    ).json();
    ref = r?.data?.reference_id ?? null;
  } catch (e) {
    // 409: this external_id was already accepted (our earlier request got through) → just wait for its result.
    if (!(e instanceof EzError && e.status === 409)) throw e;
  }
  await terima(m.doc_id, ref);
}

async function cekHasil(m: any) {
  const r: any = await (await ez('GET', `/v1/doc/${encodeURIComponent(m.external_id)}/status`)).json();
  const status = String(r?.data?.status ?? '').toLowerCase();
  if (status === 'success') {
    const pdf = await unduh(m.external_id);
    const rel = await saveFile('meterai', pdf, 'pdf');
    const done = await one(
      `UPDATE meterai SET status = 'selesai', pdf_path = $2, selesai_at = now(), error = NULL WHERE doc_id = $1 AND status = 'proses' RETURNING doc_id`,
      [m.doc_id, rel],
    );
    const d = await one('SELECT tx_id, no FROM documents WHERE id = $1', [m.doc_id]);
    if (done && d) await audit(d.tx_id, 'sistem', 'doc.meterai', { no: d.no, external_id: m.external_id, reference_id: m.reference_id });
    return;
  }
  if (/fail|error|reject|cancel|expired/.test(status)) {
    await q(`UPDATE meterai SET status = 'gagal', ditolak = true, error = $2 WHERE doc_id = $1`, [
      m.doc_id,
      `Pembubuhan gagal di ezMeterai (status ${status}) — kuota dikembalikan ezMeterai`,
    ]);
    return;
  }
  // Still in their queue: every 15 s for the first minutes, then every 5 minutes.
  await q(
    `UPDATE meterai SET error = NULL, next_at = now() + CASE WHEN proses_at > now() - interval '5 minutes' THEN interval '15 seconds' ELSE interval '5 minutes' END
      WHERE doc_id = $1`,
    [m.doc_id],
  );
}

/** Stamped PDF. v1 answers with a temporary link (their reference also shows the file itself) — accept both. */
async function unduh(extId: string): Promise<Buffer> {
  const res = await ez('GET', `/v1/doc/${encodeURIComponent(extId)}/download`);
  let buf: Buffer;
  if ((res.headers.get('content-type') ?? '').includes('json')) {
    const j: any = await res.json();
    const url = j?.url ?? j?.data?.url;
    if (typeof url !== 'string') throw new Error('ezMeterai tidak memberi link unduhan');
    const f = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!f.ok) throw new Error(`Unduhan surat bermeterai gagal (HTTP ${f.status})`);
    buf = Buffer.from(await f.arrayBuffer());
  } else buf = Buffer.from(await res.arrayBuffer());
  if (buf.subarray(0, 5).toString() !== '%PDF-') throw new Error('File dari ezMeterai bukan PDF');
  return buf;
}

export function startMeterai() {
  if (!adaAkun()) return;
  void kerjakan();
  setInterval(() => void kerjakan(), 10_000).unref();
}
