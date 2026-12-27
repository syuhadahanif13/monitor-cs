import Anthropic from '@anthropic-ai/sdk';
import sharp from 'sharp';
import type { ScaleRoi } from '@rajaemas/shared';
import { env } from './env.ts';
import { one } from './db.ts';
import { broadcast, frameTerbaru, latestFrame, latestFrameInfo, onDeviceScale, room, scaleSource, setScale, setWeighing } from './realtime.ts';

/**
 * Reads the gold scale's LCD from the "timbangan" camera frame.
 * The scale has no data port, so the camera is the only automatic source.
 * The reading is a *proposal*: CS still presses "Tetapkan berat", and the frame the
 * reading came from is saved as proof for the customer.
 *
 * Built for an analytical gold balance (0.001 g, 7-segment LCD, glass draft shield) seen
 * by a camera at the side:
 *  - the LCD area set per counter (scale_roi) is cropped, enlarged and contrast-stretched
 *    first, so the small decimal point and the third decimal are big enough to read;
 *  - the model answers JSON with the unit and sign, so a scale left on ct/oz/pcs or
 *    showing a negative tare is never taken as grams;
 *  - "stable" allows the last digit to flicker by 0.002 g (draft, vibration).
 */

const hasVerifier = env.aiModelScaleVerify !== env.aiModelScale;
/** Digits after the decimal point the scale always shows (analytical gold balance: 3, i.e. 0.001 g). */
const DECIMALS = Math.min(4, Math.max(0, Number(process.env.SCALE_DECIMALS ?? 3) || 0));
const client = env.aiEnabled ? new Anthropic({ apiKey: env.aiApiKey, baseURL: env.aiBaseUrl }) : null;

const PROMPT = `Foto ini adalah layar LCD timbangan emas digital (angka 7-segmen, resolusi 0,001 gram).
Kamera berada di samping timbangan, jadi layar terlihat miring dan terdistorsi perspektif. Mungkin ada pantulan dari kotak kaca/akrilik pelindung angin — abaikan pantulan.

Baca HANYA angka besar utama di layar. Abaikan tulisan kecil, ikon, label tombol (TARE, PCS, CAL, ON/OFF), dan merek.
Hati-hati dengan:
- letak titik desimal: titik pada layar 7-segmen kecil. Timbangan ini SELALU menampilkan tepat ${DECIMALS} angka di belakang titik${DECIMALS === 3 ? ' (contoh 5.187, 0.958, 21.880)' : ''}, jadi pastikan jumlah angka di belakang titik = ${DECIMALS};
- angka 7-segmen yang mirip: 1 dan 7, 3 dan 8, 5 dan 6, 6 dan 8, 0 dan 8, 2 dan 7, 9 dan 8;
- tanda minus di depan angka;
- satuan kecil di samping angka (g, ct, oz, dwt, gn, tl, pcs).

Balas HANYA satu baris JSON tanpa penjelasan, contoh:
{"value":"5.187","unit":"g","negative":false,"readable":true}

- value: angka persis seperti di layar sebagai teks, dengan tepat ${DECIMALS} angka di belakang titik termasuk nol di belakang; null bila tidak terbaca.
- unit: satuan yang terlihat, atau null bila tidak terlihat.
- negative: true bila ada tanda minus.
- readable: false bila layar tertutup, terlalu silau, terpotong, mati, atau ada angka yang tidak yakin terbaca.`;

export interface ScaleRead {
  value: number | null;
  note?: string; // why there is no value
}

/** Crop the LCD area (with a margin), enlarge it and stretch the contrast. Without an area: the frame as is. */
export async function prepareFrame(jpeg: Buffer, roi: ScaleRoi | null): Promise<Buffer> {
  if (!roi) return jpeg;
  try {
    const img = sharp(jpeg);
    const { width = 0, height = 0 } = await img.metadata();
    if (!width || !height) return jpeg;
    const m = 0.06; // margin around the area: the camera or scale may shift a little
    const x0 = Math.max(0, Math.floor((roi.x - roi.w * m) * width));
    const y0 = Math.max(0, Math.floor((roi.y - roi.h * m) * height));
    const x1 = Math.min(width, Math.ceil((roi.x + roi.w * (1 + m)) * width));
    const y1 = Math.min(height, Math.ceil((roi.y + roi.h * (1 + m)) * height));
    if (x1 - x0 < 16 || y1 - y0 < 8) return jpeg;
    // Enlarge at most 2.5x: blowing a few pixels up further only adds blur and costs accuracy.
    const w = x1 - x0;
    const target = Math.round(Math.min(1024, w * 2.5));
    return await sharp(jpeg)
      .extract({ left: x0, top: y0, width: w, height: y1 - y0 })
      .resize({ width: Math.max(w, target), kernel: 'lanczos3' })
      .jpeg({ quality: 92 })
      .toBuffer();
  } catch (err) {
    console.warn('[scale] gagal memotong area layar, pakai frame utuh:', (err as Error).message);
    return jpeg;
  }
}

/** Parses the model's answer. Exported for tests. */
export function parseScaleAnswer(text: string): ScaleRead {
  let o: any = null;
  const j = text.match(/\{[\s\S]*\}/);
  if (j) {
    try {
      o = JSON.parse(j[0]);
    } catch {
      o = null;
    }
  }
  if (!o) {
    // Older/plain answers: a bare number or NONE.
    if (/NONE/i.test(text)) return { value: null, note: 'Layar timbangan tidak terbaca' };
    const m = text.replace(',', '.').match(/-?\d+(\.\d+)?/);
    const v = m ? Number(m[0]) : NaN;
    return Number.isFinite(v) && v >= 0 && v < 5000 ? { value: Math.round(v * 1000) / 1000 } : { value: null, note: 'Layar timbangan tidak terbaca' };
  }
  if (o.readable === false || o.value == null) return { value: null, note: 'Layar timbangan tidak terbaca' };
  const unit = typeof o.unit === 'string' ? o.unit.trim().toLowerCase() : null;
  if (unit && unit !== 'g' && unit !== 'gr' && unit !== 'gram')
    return { value: null, note: `Satuan di timbangan "${o.unit}", bukan gram — ganti ke g` };
  let raw = String(o.value).replace(',', '.').trim();
  if (o.negative === true || raw.startsWith('-')) return { value: null, note: 'Timbangan menunjukkan angka minus — tekan TARE/ZERO' };
  if (!/^\d+(\.\d+)?$/.test(raw)) return { value: null, note: 'Layar timbangan tidak terbaca' };
  // The scale always shows DECIMALS digits after the point. A missed point ("3071") is put back
  // where the display has it (3.071); more decimals than the display has = a misread.
  const dec = raw.includes('.') ? raw.split('.')[1].length : 0;
  if (DECIMALS > 0 && !raw.includes('.') && raw.length > DECIMALS) raw = raw.slice(0, -DECIMALS) + '.' + raw.slice(-DECIMALS);
  else if (dec > DECIMALS) return { value: null, note: 'Layar timbangan tidak terbaca' };
  const v = Number(raw);
  if (!(v >= 0 && v < 5000)) return { value: null, note: 'Angka di luar jangkauan timbangan' };
  return { value: Math.round(v * 1000) / 1000 };
}

export async function readScaleFrame(jpeg: Buffer, model = env.aiModelScale, roi: ScaleRoi | null = null): Promise<ScaleRead> {
  if (!client) return { value: null };
  try {
    const crop = roi ? await prepareFrame(jpeg, roi) : null;
    const res = await client.beta.messages.create({
      model,
      max_tokens: 2000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg.toString('base64') } },
            ...(crop && crop !== jpeg
              ? [
                  { type: 'text' as const, text: 'Gambar kedua: potongan layar LCD dari foto yang sama, diperbesar.' },
                  { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data: crop.toString('base64') } },
                ]
              : []),
            { type: 'text', text: PROMPT },
          ],
        },
      ],
    });
    if (res.stop_reason === 'refusal') return { value: null };
    const text = res.content
      .map((b) => (b.type === 'text' ? b.text : ''))
      .join('')
      .trim();
    return parseScaleAnswer(text);
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) console.warn(`[scale] rate limited (${model})`);
    else if (err instanceof Anthropic.APIError) console.warn(`[scale] API error ${err.status} (${model}): ${err.message}`);
    else console.warn('[scale] error', err);
    return { value: null };
  }
}

/** Readings within this range count as the same weight (last digit flickering on a 0.001 g scale). */
const STABLE_TOLERANCE = 0.002;

const loops = new Map<string, NodeJS.Timeout>();
/** The frame each counter's current reading was taken from — saved as proof when CS confirms it. */
const readingFrames = new Map<string, { value: number; buf: Buffer }>();

/** Frame that showed `value` (the proposal CS is confirming), if it is the current reading. */
export function frameForReading(counterId: string, value: number): Buffer | null {
  const f = readingFrames.get(counterId);
  return f && f.value === value ? f.buf : null;
}

// ---------- Weight from the edge (Linux edge) ----------
// RS232: the scale's data cable, exact. "kamera": the edge reads the LCD in the scale camera itself
// (7-segment image processing, no AI, a few frames per second), so the screens follow the display
// in real time. Either one replaces the AI camera reading here while it keeps coming.
// The AI (when configured) is only the fallback: no edge weight for DEVICE_FRESH_MS, or the edge
// cannot read the display (value null) → the AI tick below reads the frames again.
const DEVICE_FRESH_MS = 3000;
const deviceFresh = (counterId: string) => {
  const d = room(counterId).deviceScale;
  return !!d && Date.now() - d.at < DEVICE_FRESH_MS && (d.source === 'rs232' || d.value != null);
};

/**
 * Safety check of the edge's camera reading: once per stable value, the AI reads the same frame in the
 * background. The weight is already on the screens; only when the AI clearly reads another number is
 * it held back (not stable) with a note, so CS looks at the display before setting the weight.
 */
const aiCheck = new Map<string, { value: number; ai: number | null | 'pending' }>();
async function checkWithAi(counterId: string, value: number, frame: Buffer) {
  aiCheck.set(counterId, { value, ai: 'pending' });
  const roi = (await one<{ scale_roi: ScaleRoi | null }>('SELECT scale_roi FROM counters WHERE id = $1', [counterId]).catch(() => null))?.scale_roi ?? null;
  const read = await readScaleFrame(frame, env.aiModelScale, roi);
  const cur = aiCheck.get(counterId);
  if (!cur || cur.value !== value) return;
  cur.ai = read.value;
  if (read.value != null && Math.abs(read.value - value) > STABLE_TOLERANCE + 1e-9) {
    console.warn(`[scale] kamera edge membaca ${value}, AI membaca ${read.value} — ditahan`);
    applyDeviceScale(counterId);
  }
}

/** Proof photo (and AI check) for an edge weight when the picture is not on this process. */
async function ambilFrameBukti(counterId: string, value: number, cekAi: boolean) {
  const buf = await frameTerbaru(counterId, 'timbangan', 5000).catch(() => null);
  if (!buf || room(counterId).deviceScale?.value !== value) return;
  readingFrames.set(counterId, { value, buf });
  if (cekAi && aiCheck.get(counterId)?.value !== value) void checkWithAi(counterId, value, buf);
}

function applyDeviceScale(counterId: string) {
  const r = room(counterId);
  const d = r.deviceScale;
  if (!r.weighing || !d) return;
  // The edge could not read the display: the AI reading (if any) carries on, unless the AI is off.
  if (d.source === 'kamera' && d.value == null && client) return;
  // Proof photo = the scale camera at the moment of this reading (the display shows the same weight). This process
  // has the picture when it holds the edge or a screen of the counter, else it comes from Redis (a moment later).
  const frame = latestFrame(counterId, 'timbangan', 5000);
  if (d.value != null && frame) readingFrames.set(counterId, { value: d.value, buf: frame });
  else if (d.value != null) void ambilFrameBukti(counterId, d.value, d.source === 'kamera' && d.stable && !!client);
  let stable = d.stable && d.value != null && d.value > 0;
  let note = d.value == null ? d.note : null;
  if (d.source === 'kamera' && stable && d.value != null && client) {
    const c = aiCheck.get(counterId);
    if (!c || c.value !== d.value) {
      if (frame) void checkWithAi(counterId, d.value, frame);
    } else if (typeof c.ai === 'number' && Math.abs(c.ai - d.value) > STABLE_TOLERANCE + 1e-9) {
      stable = false;
      note = `Periksa layar: kamera membaca ${d.value}, AI membaca ${c.ai}`;
    }
  }
  setScale(counterId, { value: d.value, stable, at: new Date(d.at).toISOString(), note, source: d.source });
}
onDeviceScale(applyDeviceScale);

/** With the edge on RS232 and no fresh weight: what the screens say instead (cable state / press PRINT). */
function rs232Waiting(counterId: string): { note: string; source: 'rs232' } | null {
  const src = scaleSource(counterId);
  if (src?.mode !== 'rs232') return null;
  return {
    source: 'rs232',
    note: src.ok ? 'Menunggu berat dari kabel RS232 — tekan PRINT di timbangan' : `Kabel timbangan belum terhubung${src.state ? `: ${src.state}` : ''}`,
  };
}

export function startWeighing(counterId: string) {
  stopWeighing(counterId);
  const r = room(counterId);
  setWeighing(counterId, true);
  setScale(counterId, { value: null, stable: false, at: new Date().toISOString(), ...rs232Waiting(counterId) });
  if (deviceFresh(counterId)) applyDeviceScale(counterId);

  const recent: (number | null)[] = [];
  let lastFrameAt = 0;
  let busy = false;
  const startedAt = Date.now();
  let nulls = 0; // consecutive frames the main model could not read
  let lastRescueAt = 0;
  let verified: number | null = null; // value the stronger model confirmed
  let roi: ScaleRoi | null = null;
  let roiLoadedAt = 0;

  const tick = async () => {
    if (busy) return;
    if (client && Date.now() - startedAt > 5 * 60_000) return stopWeighing(counterId); // AI reading only (cost); without AI weighing stays on as before
    if (deviceFresh(counterId)) return; // the edge sends weights (RS232 or its own LCD reading): no AI needed
    // The edge is set to the RS232 cable: the weight comes from the cable only, never from the camera
    // (a PRINT-mode scale is quiet until PRINT is pressed — that is not a reason to read the camera).
    const wait = rs232Waiting(counterId);
    if (wait) {
      if (r.scale?.value != null || r.scale?.note !== wait.note) setScale(counterId, { value: null, stable: false, at: new Date().toISOString(), ...wait });
      return;
    }
    if (!client) return; // no AI: edge weights (edge LCD reading) still arrive, else CS types the weight
    // the edge may be on another process: its newest picture then comes from Redis (at most one a second)
    busy = true;
    const f = await latestFrameInfo(counterId, 'timbangan', 15_000).catch(() => null);
    if (!f || f.at === lastFrameAt || !r.weighing) {
      busy = false;
      return;
    }
    lastFrameAt = f.at;
    const frame = f.buf;
    try {
      // The LCD area can be changed while weighing: reload it every 10 s.
      if (Date.now() - roiLoadedAt > 10_000) {
        roiLoadedAt = Date.now();
        roi = (await one<{ scale_roi: ScaleRoi | null }>('SELECT scale_roi FROM counters WHERE id = $1', [counterId]))?.scale_roi ?? null;
      }
      let read = await readScaleFrame(frame, env.aiModelScale, roi);
      if (!r.weighing) return;

      // Main model cannot read the display: let the stronger one try, at most every 10 s,
      // so a camera that points away does not run up the bill. A unit/minus note is a real
      // answer, not a failed read.
      nulls = read.value == null && !read.note?.startsWith('Satuan') ? nulls + 1 : 0;
      if (read.value == null && nulls >= 3 && Date.now() - lastRescueAt > 10_000 && hasVerifier) {
        lastRescueAt = Date.now();
        read = await readScaleFrame(frame, env.aiModelScaleVerify, roi);
        if (!r.weighing) return;
      }

      let value = read.value;
      recent.push(value);
      if (recent.length > 3) recent.shift();
      if (value !== verified) verified = null;
      const vals = recent.filter((v): v is number => v != null);
      let stable =
        recent.length === 3 &&
        vals.length === 3 &&
        value != null &&
        value > 0 &&
        Math.max(...vals) - Math.min(...vals) <= STABLE_TOLERANCE + 1e-9;

      // Before the weight is shown as stable (the value CS records), the stronger model reads the
      // same frame once. It disagrees -> its value wins and stability starts over.
      if (stable && hasVerifier && verified !== value) {
        const check = (await readScaleFrame(frame, env.aiModelScaleVerify, roi)).value;
        if (!r.weighing) return;
        if (check != null && check !== value) {
          console.warn(`[scale] ${env.aiModelScale} membaca ${value}, ${env.aiModelScaleVerify} membaca ${check} — pakai ${check}`);
          value = check;
          recent.length = 0;
          recent.push(check);
          stable = false;
        } else verified = value; // agrees, or verifier unavailable -> keep the reading, check once only
      }
      if (value != null) readingFrames.set(counterId, { value, buf: frame });
      if (deviceFresh(counterId)) return; // an edge weight arrived while the AI was reading
      setScale(counterId, { value, stable, at: new Date().toISOString(), note: value == null ? (read.note ?? null) : null, source: 'kamera' });
    } finally {
      busy = false;
    }
  };
  loops.set(counterId, setInterval(tick, 1200));
}

export function stopWeighing(counterId: string) {
  const t = loops.get(counterId);
  if (t) clearInterval(t);
  loops.delete(counterId);
  const r = room(counterId);
  if (r.weighing) {
    setWeighing(counterId, false);
    broadcast(counterId, { type: 'scale', reading: r.scale, weighing: false });
  }
}
