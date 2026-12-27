import Anthropic from '@anthropic-ai/sdk';
import { env } from './env.ts';

/**
 * Reads XRF results from a PEDX (LANscientific) PDF export.
 *  1. Extract the PDF's text and parse it (free, deterministic).
 *  2. If no Au value is found and an API key is set, let Claude read the PDF.
 * The exact PEDX layout still needs real sample files to tune step 1.
 */

export interface XrfPointIn {
  au: number;
  elements: Record<string, number>;
  method?: string;
  measuredAt?: string;
}

export interface XrfPdfResult {
  points: XrfPointIn[];
  source: 'teks' | 'ai';
  warnings: string[];
  text: string;
}

const ELEMENTS = new Set(
  'Au Ag Cu Zn Ni Pd Pt Rh Ir Ru Os Cd Fe Co Sn Pb In Ga Ge Ti Cr Mn W Re Bi Sb Se Te Hg Al Si Mo Zr Nb Ta V'.split(' '),
);
const NAMES: Record<string, string> = { gold: 'Au', silver: 'Ag', copper: 'Cu', zinc: 'Zn', nickel: 'Ni', palladium: 'Pd', platinum: 'Pt', iridium: 'Ir', ruthenium: 'Ru', tungsten: 'W', rhenium: 'Re', cadmium: 'Cd' };
const SKIP_CONTEXT = /^(avg|average|mean|rata|rata-rata|std|sd|stdev|min|max|limit|range|error|±)/i;

function elementOf(tok: string): string | null {
  const m = /^\(?([A-Z][a-z]?)\)?(?:\(%\)|%|:|\(wt%\))?$/.exec(tok);
  if (m && ELEMENTS.has(m[1])) return m[1];
  return NAMES[tok.toLowerCase().replace(/[^a-z]/g, '')] ?? null;
}

function numOf(tok: string): number | null {
  const s = tok.replace(/%$/, '');
  if (!/^\d{1,3}([.,]\d+)?$/.test(s)) return null;
  const n = Number(s.replace(',', '.'));
  return n >= 0 && n <= 100 ? n : null;
}

const isFiller = (t: string) => /^(\(%\)|%|:|=|wt%|\(wt%\)|content|kadar)$/i.test(t);

function findDates(text: string): string[] {
  const out: string[] = [];
  const re = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?/g;
  for (const m of text.matchAll(re)) {
    const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
    if (!isNaN(+d)) out.push(d.toISOString());
  }
  return out;
}

export function parseXrfText(text: string): XrfPointIn[] {
  const toks = text.split(/\s+/).filter(Boolean);
  const method = /(Quick|Normal|Fine|Standard|Precise)\s*\(?\d*\)?/i.exec(text)?.[0];

  // A) table: header of >=2 element names, then rows of the same number of values
  for (let i = 0; i < toks.length; i++) {
    const header: string[] = [];
    let j = i;
    while (j < toks.length && (elementOf(toks[j]) || (header.length && isFiller(toks[j])))) {
      const el = elementOf(toks[j]);
      if (el) header.push(el);
      j++;
    }
    if (header.length < 2 || !header.includes('Au')) continue;
    const rows: XrfPointIn[] = [];
    let k = j;
    while (k < toks.length) {
      if (elementOf(toks[k]) && elementOf(toks[k + 1] ?? '')) break; // next header
      const run: number[] = [];
      let m = k;
      while (m < toks.length && numOf(toks[m]) != null) run.push(numOf(toks[m])!), m++;
      const n = header.length;
      if (run.length >= n) {
        // PDF text often merges table lines into one run of numbers. Split it
        // into rows; a leading integer per row is the row number, not a value.
        const withIndex = run.length % (n + 1) === 0 && run.every((v, x) => x % (n + 1) !== 0 || Number.isInteger(v));
        const width = withIndex ? n + 1 : n;
        const label = toks[k - 1] ?? '';
        if (!SKIP_CONTEXT.test(label)) {
          for (let r = 0; r + width <= run.length; r += width) {
            const vals = run.slice(r + (withIndex ? 1 : 0), r + width);
            const elements: Record<string, number> = {};
            header.forEach((el, x) => vals[x] > 0 && (elements[el] = vals[x]));
            if (elements.Au != null) rows.push({ au: elements.Au, elements, method });
          }
        }
        k = m;
      } else k++;
      if (k - j > 400) break;
    }
    if (rows.length) return withDates(rows, text);
  }

  // B) pairs: "Au 75.94" / "Au(%) : 75,94"
  const series: Record<string, number[]> = {};
  for (let i = 0; i < toks.length; i++) {
    const el = elementOf(toks[i]);
    if (!el) continue;
    if (SKIP_CONTEXT.test(toks[i - 1] ?? '') || SKIP_CONTEXT.test(toks[i - 2] ?? '')) continue;
    let k = i + 1;
    while (k < toks.length && k <= i + 3 && isFiller(toks[k])) k++;
    const v = numOf(toks[k] ?? '');
    if (v != null) (series[el] ??= []).push(v);
  }
  const n = series.Au?.length ?? 0;
  const points: XrfPointIn[] = [];
  for (let p = 0; p < n; p++) {
    const elements: Record<string, number> = {};
    for (const [el, vals] of Object.entries(series)) if (vals[p] != null && vals[p] > 0) elements[el] = vals[p];
    points.push({ au: series.Au[p], elements, method });
  }
  return withDates(points, text);
}

function withDates(points: XrfPointIn[], text: string): XrfPointIn[] {
  const dates = findDates(text);
  return points.map((p, i) => ({ ...p, measuredAt: dates.length === points.length ? dates[i] : dates[0] }));
}

const aiClient = env.aiEnabled ? new Anthropic({ apiKey: env.aiApiKey, baseURL: env.aiBaseUrl }) : null;

const AI_PROMPT = `Dokumen ini adalah laporan uji kadar emas dari mesin XRF (software PEDX).
Ambil setiap hasil pengukuran (titik uji). Abaikan baris rata-rata, standar deviasi, batas deteksi, dan data kalibrasi.
Balas HANYA JSON dengan bentuk:
{"points":[{"au":75.94,"elements":{"Au":75.94,"Ag":4.81,"Cu":19.24},"measuredAt":"2026-11-25T13:50:39","method":"Quick(30)"}]}
Angka dalam persen memakai titik desimal. Jika tidak ada hasil emas, balas {"points":[]}.`;

export async function readWithClaude(pdf: Buffer): Promise<XrfPointIn[]> {
  if (!aiClient) return [];
  try {
    const res = await aiClient.beta.messages.create({
      model: env.aiModelXrf,
      max_tokens: 4000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') } },
            { type: 'text', text: AI_PROMPT },
          ],
        },
      ],
    });
    if (res.stop_reason === 'refusal') return [];
    const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
    const parsed = JSON.parse(json) as { points?: XrfPointIn[] };
    return (parsed.points ?? [])
      .filter((p) => Number.isFinite(p.au) && p.au >= 0 && p.au <= 100)
      .map((p) => ({
        au: Number(p.au),
        elements: Object.fromEntries(Object.entries(p.elements ?? {}).filter(([, v]) => Number.isFinite(v)).map(([k, v]) => [k, Number(v)])),
        method: p.method || undefined,
        measuredAt: p.measuredAt && !isNaN(+new Date(p.measuredAt)) ? new Date(p.measuredAt).toISOString() : undefined,
      }));
  } catch (err) {
    if (err instanceof Anthropic.APIError) console.warn(`[xrf-pdf] API error ${err.status}: ${err.message}`);
    else console.warn('[xrf-pdf] gagal membaca dengan AI', err);
    return [];
  }
}

export async function readXrfPdf(pdf: Buffer): Promise<XrfPdfResult> {
  // Lazy: unpdf (pdf.js) loads on the first XRF PDF, not at startup.
  const { extractText, getDocumentProxy } = await import('unpdf');
  const doc = await getDocumentProxy(new Uint8Array(pdf));
  const { text } = await extractText(doc, { mergePages: true });
  const warnings: string[] = [];
  let points = parseXrfText(text);
  let source: XrfPdfResult['source'] = 'teks';
  if (!points.length) {
    points = await readWithClaude(pdf);
    source = 'ai';
    if (!points.length && !aiClient) warnings.push('Format PDF belum dikenali. Kirim contoh PDF PEDX ke tim IT agar pembacanya disesuaikan.');
  }
  for (const p of points) {
    const sum = Object.values(p.elements).reduce((a, b) => a + b, 0);
    if (sum < 90 || sum > 101) warnings.push(`Total unsur titik Au ${p.au}% = ${sum.toFixed(2)}%, mohon dicek dengan PDF.`);
  }
  return { points, source, warnings, text };
}
