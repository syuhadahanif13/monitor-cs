import Anthropic from '@anthropic-ai/sdk';
import { env } from './env.ts';

/**
 * Reads NIK, name and date of birth from a KTP photo so CS does not have to type them
 * (and number, name, date of birth from a SIM or passport: readIdDoc).
 *  1. api.co.id KTP OCR (POST {base}/ocr/ktp-extract, multipart "file", Rp 150 per successful scan)
 *  2. fallback: Claude vision (when OCR is not configured or could not read the card)
 * Only a suggestion: CS checks the values against the card before starting the transaction.
 */

export interface KtpData {
  nik: string | null;
  nama: string | null;
  tglLahir: string | null; // DD-MM-YYYY
  /** Address as on the card: street, RT/RW, kelurahan, kecamatan, kota/kabupaten, provinsi. */
  alamat: string | null;
  /** Religion as on the card, one of AGAMA_OPTIONS (null when unreadable or not one of them). */
  agama: string | null;
  /** Kota / kabupaten as on the card, e.g. "KOTA BANDUNG", "KABUPATEN BOGOR". */
  kota: string | null;
  source: 'api.co.id' | 'ai' | null;
  note?: string;
}

const EMPTY: KtpData = { nik: null, nama: null, tglLahir: null, alamat: null, agama: null, kota: null, source: null };

/** Letters an OCR often reads instead of the digit on a KTP (O for 0, B for 8, …). */
const MIRIP: Record<string, string> = { O: '0', D: '0', Q: '0', U: '0', I: '1', L: '1', '|': '1', '!': '1', Z: '2', S: '5', G: '6', T: '7', B: '8' };
/**
 * NIK from what an OCR or AI returned: "3171 0723 0369 0008", "NIK : 317107230369OOO8", "3171-07…" → 16 digits.
 * Lookalike letters become digits; null when there are not exactly 16 digits.
 */
export function cleanNik(v: unknown): string | null {
  const s = String(v ?? '')
    .toUpperCase()
    .replace(/^\s*N\s*I\s*K\s*[:.]?/, '');
  const d = s.replace(/[A-Z|!]/g, (c) => MIRIP[c] ?? c).replace(/\D/g, '');
  if (d.length === 16) return d;
  // a longer read (text around it): the first 16-digit run that looks like a NIK
  const runs = s.replace(/[\s.\-]/g, '').match(/\d{16}/g) ?? [];
  return runs.find((r) => nikWajar(r)) ?? null;
}
/** NIK layout: province code 11–94, then kab/kec, then date of birth DDMMYY (DD + 40 for women). */
export function nikWajar(nik: string): boolean {
  if (!/^\d{16}$/.test(nik)) return false;
  const prov = +nik.slice(0, 2);
  const hari = +nik.slice(6, 8);
  const bulan = +nik.slice(8, 10);
  return prov >= 11 && prov <= 94 && ((hari >= 1 && hari <= 31) || (hari >= 41 && hari <= 71)) && bulan >= 1 && bulan <= 12;
}
/** The date of birth in the NIK agrees with the one read from the card ("DD-MM-YYYY"). Unknown date = agrees. */
export function nikCocokTgl(nik: string, tglLahir: string | null): boolean {
  if (!tglLahir) return true;
  const [dd, mm, yyyy] = tglLahir.split('-');
  const hari = +nik.slice(6, 8);
  return (hari === +dd || hari === +dd + 40) && nik.slice(8, 10) === mm && nik.slice(10, 12) === yyyy?.slice(2);
}
const cleanName = (v: unknown) => (v ? String(v).trim().toUpperCase() || null : null);
const val = (v: unknown) => {
  const t = String(v ?? '').replace(/\s+/g, ' ').trim();
  return t && !/^(-|null|undefined)$/i.test(t) ? t : null;
};
/**
 * One address line from the card fields (api.co.id KTP / SIM OCR or AI): "JL. MAWAR NO. 5, RT 001/RW 002,
 * KEL. SUKAMAJU, KEC. CIBEUNYING, KOTA BANDUNG, JAWA BARAT". Field names vary between services.
 */
export function cleanAlamat(d: any): string | null {
  if (typeof d === 'string') return val(d)?.toUpperCase().slice(0, 300) ?? null;
  if (!d || typeof d !== 'object') return null;
  const get = (keys: string[]) => {
    for (const k of keys) {
      const v = val(d[k]);
      if (v) return v;
    }
    return null;
  };
  const jalan = get(['alamat', 'address', 'alamat_lengkap', 'jalan', 'street']);
  const rtrw = get(['rt_rw', 'rtrw', 'rt/rw']) ?? ([get(['rt']), get(['rw'])].every(Boolean) ? `${get(['rt'])}/${get(['rw'])}` : null);
  const kel = get(['kel_desa', 'kelurahan_desa', 'kelurahan', 'desa', 'kel/desa', 'village']);
  const kec = get(['kecamatan', 'district']);
  const kota = get(['kabupaten_kota', 'kota_kabupaten', 'kota', 'kabupaten', 'city', 'regency']);
  const prov = get(['provinsi', 'province']);
  const has = (part: string | null) => !!part && !!jalan && jalan.toUpperCase().includes(part.toUpperCase());
  const parts = [
    jalan,
    rtrw && !/RT/i.test(jalan ?? '') ? `RT/RW ${rtrw}` : null,
    kel && !has(kel) ? `KEL. ${kel.replace(/^(KEL(URAHAN)?|DESA)\.?\s*/i, '')}` : null,
    kec && !has(kec) ? `KEC. ${kec.replace(/^KEC(AMATAN)?\.?\s*/i, '')}` : null,
    kota && !has(kota) ? kota : null,
    prov && !has(prov) ? prov : null,
  ].filter(Boolean);
  return parts.length ? parts.join(', ').toUpperCase().slice(0, 300) : null;
}
/** Religion from the card: "ISLAM", "Kristen Protestan", "KATHOLIK" → one of AGAMA_OPTIONS. */
export function cleanAgama(v: unknown): string | null {
  const t = String(v ?? '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  if (/ISLAM|MUSLIM/.test(t)) return 'Islam';
  if (/KATH?OLIK/.test(t)) return 'Katolik';
  if (/KRISTEN|PROTESTAN/.test(t)) return 'Kristen';
  if (/HINDU/.test(t)) return 'Hindu';
  if (/BUDH?DHA|BUDHA|BUDDHA/.test(t)) return 'Buddha';
  if (/KONG ?HU ?CU|KHONGHUCU/.test(t)) return 'Konghucu';
  if (/KEPERCAYAAN|PENGHAYAT/.test(t)) return 'Kepercayaan terhadap Tuhan YME';
  return null;
}
/** Kota / kabupaten from the card fields (names vary between services). */
export function cleanKota(d: any): string | null {
  if (!d || typeof d !== 'object') return null;
  for (const k of ['kabupaten_kota', 'kota_kabupaten', 'kota', 'kabupaten', 'city', 'regency']) {
    const v = val(d[k]);
    if (v) return v.toUpperCase().slice(0, 80);
  }
  return null;
}
/** "01-01-1990", "01/01/1990", "1990-01-01" → "01-01-1990" */
export function cleanDob(v: unknown): string | null {
  const s = String(v ?? '').trim();
  let m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return `${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}-${m[3]}`;
  m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) return `${m[3].padStart(2, '0')}-${m[2].padStart(2, '0')}-${m[1]}`;
  return null;
}

async function ocrApiCoId(image: Buffer, mime: string): Promise<KtpData | { error: string }> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(image)], { type: mime }), mime === 'image/png' ? 'ktp.png' : 'ktp.jpg');
  try {
    const res = await fetch(`${env.idvBaseUrl}/ocr/ktp-extract`, {
      method: 'POST',
      headers: { 'x-api-co-id': env.idvApiKey },
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json().catch(() => ({}))) as any;
    if (!res.ok || body?.is_success === false) {
      const raw = String(body?.message ?? '');
      const msg = /card pattern/i.test(raw)
        ? 'KTP tidak terdeteksi di foto — pastikan seluruh kartu terlihat jelas'
        : res.status === 422
          ? 'KTP kurang jelas, ambil ulang foto dengan cahaya lebih baik'
          : res.status === 402
            ? 'saldo points api.co.id habis'
            : raw || `HTTP ${res.status}`;
      return { error: msg };
    }
    const d = body?.data ?? {};
    return { nik: cleanNik(d.nik), nama: cleanName(d.nama), tglLahir: cleanDob(d.tanggal_lahir), alamat: cleanAlamat(d), agama: cleanAgama(d.agama ?? d.religion), kota: cleanKota(d), source: 'api.co.id' };
  } catch (e: any) {
    return { error: `layanan OCR tidak terjangkau (${e.message})` };
  }
}

const ai = env.aiEnabled ? new Anthropic({ apiKey: env.aiApiKey, baseURL: env.aiBaseUrl }) : null;

const PROMPT = `Foto ini seharusnya KTP (Kartu Tanda Penduduk) Indonesia.
Baca NIK (16 digit), nama, tanggal lahir, agama, dan alamat sesuai KTP (alamat, RT/RW, kel/desa, kecamatan, kota/kabupaten, provinsi).
Balas HANYA JSON: {"nik":"3201010101010001","nama":"NAMA LENGKAP","tanggal_lahir":"DD-MM-YYYY","agama":"ISLAM","alamat":"JL. ...","rt_rw":"001/002","kel_desa":"...","kecamatan":"...","kabupaten_kota":"...","provinsi":"..."}
Jika bukan KTP atau tidak terbaca, isi nilainya null.`;

async function readWithAi(image: Buffer, mime: string): Promise<KtpData | null> {
  if (!ai) return null;
  try {
    const res = await ai.beta.messages.create({
      model: env.aiModelKtp,
      max_tokens: 2000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mime as 'image/jpeg' | 'image/png', data: image.toString('base64') } },
            { type: 'text', text: PROMPT },
          ],
        },
      ],
    });
    if (res.stop_reason === 'refusal') return null;
    const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    const p = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Record<string, unknown>;
    return { nik: cleanNik(p.nik), nama: cleanName(p.nama), tglLahir: cleanDob(p.tanggal_lahir), alamat: cleanAlamat(p), agama: cleanAgama(p.agama), kota: cleanKota(p), source: 'ai' };
  } catch (err) {
    if (err instanceof Anthropic.APIError) console.warn(`[ktp] AI error ${err.status}: ${err.message}`);
    else console.warn('[ktp] gagal membaca KTP dengan AI', err);
    return null;
  }
}

const PROMPT_NIK = `Foto ini KTP Indonesia. Baca HANYA NIK: 16 digit angka di baris paling atas yang diawali tulisan "NIK".
Baca angka satu per satu dengan teliti (bedakan 0/8, 1/7, 3/8, 5/6). Hitung: harus tepat 16 digit.
Balas HANYA JSON: {"nik":"3201010101010001"}. Jika tidak terbaca, {"nik":null}.`;

/**
 * Second try for the NIK only: the photo enlarged, sharpened and in grey (small digits on a light-blue, patterned card),
 * and the AI asked for nothing else.
 */
async function readNikWithAi(image: Buffer, signal?: AbortSignal): Promise<string | null> {
  if (!ai) return null;
  try {
    const sharp = (await import('sharp')).default;
    const meta = await sharp(image).metadata();
    const lebar = Math.min(2400, Math.max(meta.width ?? 0, 1600));
    const jelas = await sharp(image).autoOrient().resize({ width: lebar, withoutEnlargement: false }).grayscale().normalize().sharpen().jpeg({ quality: 92 }).toBuffer();
    const res = await ai.beta.messages.create({
      model: env.aiModelKtp,
      max_tokens: 2000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jelas.toString('base64') } },
            { type: 'text', text: PROMPT_NIK },
          ],
        },
      ],
    }, { signal });
    if (res.stop_reason === 'refusal') return null;
    const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    return cleanNik((JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as { nik?: unknown }).nik);
  } catch (err) {
    if (!signal?.aborted) console.warn('[ktp] gagal membaca ulang NIK dengan AI', err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * Combines the OCR and AI reads: each field from whichever read it, the NIK preferring one that has a NIK's layout
 * and agrees with the date of birth on the card.
 */
export function gabungKtp(reads: (KtpData | null)[], nikLain: (string | null)[] = []): KtpData {
  const ada = reads.filter((r): r is KtpData => !!r);
  const ambil = <K extends keyof KtpData>(k: K) => ada.map((r) => r[k]).find((v) => v != null) ?? null;
  const tglLahir = ambil('tglLahir') as string | null;
  const kandidat = [...ada.map((r) => ({ nik: r.nik, source: r.source })), ...nikLain.map((nik) => ({ nik, source: 'ai' as const }))].filter(
    (c): c is { nik: string; source: KtpData['source'] } => !!c.nik,
  );
  const pilih =
    kandidat.find((c) => nikWajar(c.nik) && nikCocokTgl(c.nik, tglLahir)) ?? kandidat.find((c) => nikWajar(c.nik)) ?? kandidat[0] ?? null;
  const note =
    pilih && tglLahir && !nikCocokTgl(pilih.nik, tglLahir)
      ? 'NIK tidak cocok dengan tanggal lahir di KTP — cek ulang angkanya'
      : pilih && !nikWajar(pilih.nik)
        ? 'NIK terbaca tetapi formatnya tidak wajar — cek ulang angkanya'
        : undefined;
  return {
    nik: pilih?.nik ?? null,
    nama: ambil('nama') as string | null,
    tglLahir,
    alamat: ambil('alamat') as string | null,
    agama: ambil('agama') as string | null,
    kota: ambil('kota') as string | null,
    source: pilih?.source ?? (ada[0]?.source ?? null),
    ...(note ? { note } : {}),
  };
}

// ---------- SIM & passport (identity without Dukcapil) ----------

export interface IdDocData {
  nomor: string | null;
  nama: string | null;
  tglLahir: string | null; // DD-MM-YYYY
  kewarganegaraan: string | null;
  berlakuHingga: string | null; // DD-MM-YYYY
  /** SIM only (a passport has no address). */
  alamat: string | null;
  source: 'api.co.id' | 'ai' | null;
  note?: string;
}

const pick = (d: any, keys: string[]) => {
  for (const k of keys) if (d?.[k] != null && String(d[k]).trim()) return String(d[k]).trim();
  return null;
};
const cleanNomor = (v: unknown, re: RegExp) => {
  const s = String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return re.test(s) ? s : null;
};
/** SIM: 12 digits (14 on older cards); passport: a letter or two + digits (Indonesia: A1234567 / X1234567). */
const NOMOR_RE = { sim: /^\d{10,16}$/, paspor: /^[A-Z0-9]{6,12}$/ };

/**
 * api.co.id OCR (same key and header as the KTP OCR).
 *  SIM: POST {base}/ocr/sim-extract, multipart "file" (JPG/PNG ≤ 5 MB) → data.nomor_sim, nama,
 *       tanggal_lahir, tanggal_berlaku, … (documented in the api.co.id "SIM Extractor API" collection).
 *  Passport: POST {base}{PASSPORT_OCR_PATH} (default /ocr/passport-extract). Its response fields are not
 *       published; the usual names are tried, and the AI reads the photo when nothing comes back.
 */
async function ocrIdDoc(jenis: 'sim' | 'paspor', image: Buffer, mime: string): Promise<IdDocData | { error: string }> {
  const path = jenis === 'sim' ? '/ocr/sim-extract' : process.env.PASSPORT_OCR_PATH || '/ocr/passport-extract';
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(image)], { type: mime }), mime === 'image/png' ? `${jenis}.png` : `${jenis}.jpg`);
  try {
    const res = await fetch(`${env.idvBaseUrl}${path}`, { method: 'POST', headers: { 'x-api-co-id': env.idvApiKey }, body: form, signal: AbortSignal.timeout(30_000) });
    const body = (await res.json().catch(() => ({}))) as any;
    if (!res.ok || body?.is_success === false) {
      const raw = String(body?.message ?? '');
      return { error: res.status === 402 ? 'saldo points api.co.id habis' : res.status === 404 ? 'layanan OCR paspor tidak ditemukan' : raw || `HTTP ${res.status}` };
    }
    const d = body?.data ?? {};
    const doc = jenis === 'sim' ? 'SIM' : 'paspor';
    const nama =
      pick(d, ['nama', 'name', 'full_name', 'nama_lengkap']) ??
      ([pick(d, ['given_names', 'given_name', 'nama_depan']), pick(d, ['surname', 'nama_belakang'])].filter(Boolean).join(' ') || null);
    return {
      nomor: cleanNomor(pick(d, jenis === 'sim' ? ['nomor_sim', 'no_sim', 'sim_number'] : ['nomor_paspor', 'no_paspor', 'passport_number', 'passport_no', 'document_number', 'nomor']), NOMOR_RE[jenis]),
      nama: cleanName(nama),
      tglLahir: cleanDob(pick(d, ['tanggal_lahir', 'date_of_birth', 'dob', 'birth_date'])),
      kewarganegaraan: jenis === 'sim' ? 'INDONESIA' : cleanName(pick(d, ['kewarganegaraan', 'nationality', 'country'])),
      berlakuHingga: cleanDob(pick(d, ['tanggal_berlaku', 'berlaku_hingga', 'date_of_expiry', 'expiry_date', 'expiration_date'])),
      alamat: jenis === 'sim' ? cleanAlamat(d) : null,
      source: 'api.co.id',
      ...(!d || !Object.keys(d).length ? { note: `OCR ${doc} tidak mengembalikan data` } : {}),
    };
  } catch (e: any) {
    return { error: `layanan OCR tidak terjangkau (${e.message})` };
  }
}

const ID_PROMPT = {
  sim: `Foto ini seharusnya SIM (Surat Izin Mengemudi) Indonesia.
Baca nomor SIM, nama, tanggal lahir, alamat, dan tanggal berlaku sesuai kartu.
Balas HANYA JSON: {"nomor":"123456789012","nama":"NAMA LENGKAP","tanggal_lahir":"DD-MM-YYYY","alamat":"JL. ... KOTA ...","berlaku_hingga":"DD-MM-YYYY"}
Jika bukan SIM atau tidak terbaca, isi nilainya null.`,
  paspor: `Foto ini seharusnya halaman data paspor (Indonesia atau negara lain).
Baca nomor paspor, nama lengkap (nama depan + nama keluarga), tanggal lahir, kewarganegaraan, dan tanggal habis berlaku. Gunakan juga baris MRZ di bawah bila terlihat.
Balas HANYA JSON: {"nomor":"A1234567","nama":"NAMA LENGKAP","tanggal_lahir":"DD-MM-YYYY","kewarganegaraan":"INDONESIA","berlaku_hingga":"DD-MM-YYYY"}
Kewarganegaraan ditulis nama negara dalam bahasa Indonesia, huruf besar. Jika bukan paspor atau tidak terbaca, isi nilainya null.`,
};

async function readIdDocWithAi(jenis: 'sim' | 'paspor', image: Buffer, mime: string): Promise<IdDocData | null> {
  if (!ai) return null;
  try {
    const res = await ai.beta.messages.create({
      model: env.aiModelKtp,
      max_tokens: 2000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mime as 'image/jpeg' | 'image/png', data: image.toString('base64') } },
            { type: 'text', text: ID_PROMPT[jenis] },
          ],
        },
      ],
    });
    if (res.stop_reason === 'refusal') return null;
    const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    const p = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Record<string, unknown>;
    return {
      nomor: cleanNomor(p.nomor, NOMOR_RE[jenis]),
      nama: cleanName(p.nama),
      tglLahir: cleanDob(p.tanggal_lahir),
      kewarganegaraan: jenis === 'sim' ? 'INDONESIA' : cleanName(p.kewarganegaraan),
      berlakuHingga: cleanDob(p.berlaku_hingga),
      alamat: jenis === 'sim' ? cleanAlamat(p.alamat) : null,
      source: 'ai',
    };
  } catch (err) {
    if (err instanceof Anthropic.APIError) console.warn(`[${jenis}] AI error ${err.status}: ${err.message}`);
    else console.warn(`[${jenis}] gagal membaca dengan AI`, err);
    return null;
  }
}

/** SIM / passport photo → number, name, date of birth (api.co.id OCR, AI as fallback). A suggestion for CS. */
export async function readIdDoc(jenis: 'sim' | 'paspor', image: Buffer, mime: string): Promise<IdDocData> {
  let note: string | undefined;
  const doc = jenis === 'sim' ? 'SIM' : 'paspor';
  if (env.idvApiKey) {
    const r = await ocrIdDoc(jenis, image, mime);
    if (!('error' in r) && r.nomor) return r;
    note = 'error' in r ? `OCR ${doc}: ${r.error}` : r.note ?? `OCR ${doc} tidak menemukan nomor`;
  }
  const viaAi = await readIdDocWithAi(jenis, image, mime);
  if (viaAi && (viaAi.nomor || viaAi.nama)) return { ...viaAi, note };
  return { nomor: null, nama: null, tglLahir: null, kewarganegaraan: null, berlakuHingga: null, alamat: null, source: null, note };
}

/**
 * KTP photo → NIK, name, date of birth, address. api.co.id OCR first; when it has no NIK that fits the card,
 * the AI reads the whole card and, at the same time, the NIK alone from an enlarged, sharpened copy (the
 * NIK-only read is stopped when the whole-card read already has a NIK that fits). Fields are combined from
 * every read. A suggestion: CS checks the values against the card.
 */
export async function readKtp(image: Buffer, mime: string): Promise<KtpData> {
  const mulai = performance.now();
  const ms: Record<string, number> = {};
  const catat = (hasil: KtpData, jalur: string) => {
    ms.total = Math.round(performance.now() - mulai);
    console.info(`[ktp] dibaca dalam ${ms.total} ms (${jalur})`, JSON.stringify({ ms, nik: !!hasil.nik, sumber: hasil.source }));
    return hasil;
  };
  let note: string | undefined;
  let ocr: KtpData | null = null;
  if (env.idvApiKey) {
    const t = performance.now();
    const r = await ocrApiCoId(image, mime);
    ms.ocr = Math.round(performance.now() - t);
    if ('error' in r) note = `OCR KTP: ${r.error}`;
    else {
      ocr = r;
      if (r.nik && nikWajar(r.nik) && nikCocokTgl(r.nik, r.tglLahir)) return catat(r, 'OCR');
      if (!r.nik) note = 'OCR KTP tidak menemukan NIK';
    }
  }
  const t = performance.now();
  const henti = new AbortController();
  const nikPas = (r: KtpData | null) => !!r?.nik && nikWajar(r.nik) && nikCocokTgl(r.nik, r.tglLahir ?? ocr?.tglLahir ?? null);
  const [viaAi, ulang] = await Promise.all([
    readWithAi(image, mime).then((r) => {
      ms.ai = Math.round(performance.now() - t);
      // the whole-card read already has a NIK that fits: the NIK-only read is not needed
      if (nikPas(r)) henti.abort();
      return r;
    }),
    readNikWithAi(image, henti.signal).then((r) => ((ms.aiNik = Math.round(performance.now() - t)), r)),
  ]);
  const hasil = gabungKtp([ocr, viaAi], ulang ? [ulang] : []);
  if (!hasil.nik && !hasil.nama) return catat({ ...EMPTY, note }, 'tidak terbaca');
  return catat({ ...hasil, note: hasil.note ?? (hasil.nik ? undefined : note ?? 'NIK tidak terbaca — ketik dari kartu') }, 'AI');
}
