// Timbangan air in the CS console. CS presses Mulai (the customer tablet then shows only an animation); from then on
// the AI reads the water scale's display from its camera (edge camera "air") whenever it changes, and fills in the
// kadar (Au %) and karat. CS checks them against the picture and saves; typing overrides the AI. The camera stays
// visible the whole time, the last AI reading stays after saving, and a saved result also shows on the customer tablet.
// Each recorded result can be chosen as the kadar for the price (AcuanPicker).
import { useEffect, useRef, useState } from 'react';
import {
  ALASAN_LEWATI_AIR,
  bolehLewatiAir,
  kadar,
  kadarAcuan,
  karat,
  karatAcuan,
  labelAcuan,
  perluBongkar,
  perluPilihKadar,
  persen,
  turunSatuKarat,
  type AirReading,
  type Item,
  type Phase,
  type ScaleRoi,
  jenisAlur,
} from '@rajaemas/shared';
import { api, fmtTime, type CounterLive } from '../../api';
import { LiveImg, RunClock } from '../../components/ui';
import { tandaiDicatat, useBacaOtomatis } from './airAuto';

type Run = (fn: () => Promise<unknown>, ok?: string) => void;
type Baca = { id: string | null; kadar: number | null; karat: number | null; kadarDariKarat?: boolean; berat: number | null; note: string | null; foto: string };
const num = (v: string) => (v.trim() === '' ? null : Number(v.replace(',', '.')));
const teks = (n: number) => n.toLocaleString('id-ID', { maximumFractionDigits: 2 });
/** Karat of a water-scale result: as typed by CS, else from its kadar. */
export const karatAir = (a: Pick<AirReading, 'kadar' | 'karat'>) => a.karat ?? karat(a.kadar);

export function AirScalePanel({
  item,
  phase,
  run,
  cek,
  live,
  counterId,
  ai,
  roi,
}: {
  item: Item;
  phase: Phase;
  run: Run;
  cek?: boolean;
  live: CounterLive;
  counterId: string;
  /** AI is configured on the server */
  ai?: boolean;
  /** display area in the camera picture */
  roi?: ScaleRoi | null;
}) {
  const airs = item[phase].airs ?? [];
  const chosen = item[phase].acuan;
  const [kadarIn, setKadarIn] = useState('');
  const [karatIn, setKaratIn] = useState('');
  const [simpan, setSimpan] = useState(false);
  // what the AI read: its picture is the proof of the numbers (until CS types over them)
  const [baca, setBaca] = useState<{ itemKey: string; r: Baca } | null>(null);
  const [diketik, setDiketik] = useState(false);
  // the AI reading that was just saved: it stays on screen (marked saved) until the AI reads the display again
  const [tersimpan, setTersimpan] = useState<string | null>(null);
  // the "Skip" form (skip the water test with a reason) is open
  const [skip, setSkip] = useState(false);
  const itemKey = `${item.id}:${phase}`;
  const keyRef = useRef(itemKey);
  keyRef.current = itemKey;
  const gen = useRef(0); // changes when the form is taken over: a reading still on its way is then dropped
  const kosongkan = () => {
    gen.current++;
    setKadarIn('');
    setKaratIn('');
    setBaca(null);
    setDiketik(false);
    setTersimpan(null);
  };
  // what is typed or read for one item is never saved on another one
  useEffect(kosongkan, [itemKey]);
  // a new item, or the skip was saved: the form closes
  useEffect(() => setSkip(false), [itemKey, !!item[phase].airLewat]);
  const ketik = (k: string, kt: string) => {
    gen.current++;
    setKadarIn(k);
    setKaratIn(kt);
    setDiketik(k.trim() !== '' || kt.trim() !== '');
  };

  const k = num(kadarIn);
  const kt = num(karatIn);
  const kadarOk = k != null && Number.isFinite(k) && k > 0 && k <= 100;
  const karatOk = kt != null && Number.isFinite(kt) && kt > 0 && kt <= 24;
  // karat on the display that does not belong to the kadar: probably a typo or a misread digit
  const beda = kadarOk && karatOk && Math.floor(kt! + 1e-9) !== karat(k!);
  const jalan = live.airRun;
  const running = !!jalan && jalan.itemId === item.id && jalan.phase === phase;
  const kamera = !!live.frames.air;
  const dariAi = !diketik && !!baca?.r.id && baca.itemKey === itemKey && baca.r.kadar === k;

  const bacaAi = async () => {
    const g = gen.current;
    let r: Baca;
    try {
      r = await api<Baca>(`/api/counters/${counterId}/air-baca`, { body: {} });
    } catch (e) {
      r = { id: null, kadar: null, karat: null, berat: null, note: (e as Error).message, foto: '' };
    }
    if (keyRef.current !== itemKey || gen.current !== g) return true;
    setBaca({ itemKey, r });
    setTersimpan(null);
    if (r.kadar == null) return false; // weight only, or unreadable: read again when the display changes
    setKadarIn(teks(r.kadar));
    setKaratIn(r.karat != null ? teks(r.karat) : String(karat(r.kadar)));
    return true;
  };
  const kartu = useRef<HTMLDivElement>(null);
  const otomatis = useBacaOtomatis({
    aktif: !!ai && kamera && running && !diketik,
    counterId,
    feed: live.feed,
    roi: roi ?? null,
    itemKey,
    terisi: kadarOk && baca?.itemKey === itemKey,
    kartu,
    baca: bacaAi,
  });

  const setUji = (on: boolean) =>
    run(() => api(`/api/items/${item.id}/air-run`, { body: { phase, on } }), on ? `Uji timbangan air item ${item.no} dimulai — tablet pelanggan menampilkan "Sedang Diuji"` : 'Uji timbangan air dibatalkan');
  const kirim = () => {
    if (beda && !confirm(`Kadar ${persen(k)} biasanya ${karat(k)}K, bukan ${teks(kt!)}K. Tetap simpan?`)) return;
    run(async () => {
      setSimpan(true);
      try {
        gen.current++;
        try {
          await api(`/api/items/${item.id}/air`, {
            body: { phase, from: dariAi ? 'kamera' : 'manual', bacaId: dariAi ? baca!.r.id : undefined, kadar: k, karat: kt },
          });
        } catch (e) {
          // the proof picture expired: empty the form, the display is read again
          if ((e as { status?: number }).status === 410) kosongkan();
          throw e;
        }
        if (dariAi) tandaiDicatat(counterId);
        // empty the form for the next measurement, but keep the AI picture and reading that were saved
        gen.current++;
        setKadarIn('');
        setKaratIn('');
        setDiketik(false);
        setTersimpan(dariAi ? baca!.r.id : null);
        if (!dariAi) setBaca(null);
      } finally {
        setSimpan(false);
      }
    }, `Timbangan air #${airs.length + 1} item ${item.no} disimpan. Pilih di "Kadar untuk ${cek ? 'hasil cek' : 'harga'}"`);
  };

  const status = !ai
    ? 'AI belum diatur di server: isi kadar dan karat sesuai layar alat.'
    : !kamera
      ? 'Kamera timbangan air tidak mengirim gambar: isi kadar dan karat sesuai layar alat.'
      : !running
        ? 'Tekan Mulai, lalu ukur di alat. AI membaca layar setiap angkanya berubah.'
        : diketik
          ? 'Baca otomatis berhenti karena angka diisi manual.'
          : otomatis.membaca
            ? '● AI membaca layar…'
            : otomatis.itemLain
              ? 'Angka di layar ini sudah dibaca untuk item lain. Ukur item ini di alat.'
              : 'AI membaca otomatis setiap angka di layar berubah.';
  const r = baca?.itemKey === itemKey ? baca.r : null;
  const lewat = item[phase].airLewat;
  const bisaSkip = bolehLewatiAir(item[phase], phase, item.jenis);
  if (lewat)
    return (
      <div className="air-panel">
        <div className="air-saved on" role="status">
          <span className="pill live">Dilewati</span> <b>Timbangan air item {item.no} dilewati</b>
          <div className="muted" style={{ fontSize: 13, width: '100%' }}>
            Alasan: {lewat.alasan} · {lewat.oleh} · {fmtTime(lewat.at)}. Kadar untuk {cek ? 'hasil' : 'harga'} memakai hasil XRF; tablet pelanggan menampilkan
            tahap ini sebagai "Dilewati".
          </div>
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => run(() => api(`/api/items/${item.id}/air-lewat`, { body: { phase, batal: true } }), `Timbangan air item ${item.no} tidak jadi dilewati — lakukan uji timbangan air`)}
          >
            Batalkan skip
          </button>
        </div>
      </div>
    );

  return (
    <div className="air-panel" ref={kartu}>
      {/* the camera stays visible during the test: CS compares the display with what the AI reads */}
      <div className="panel air-display air-cs">
        {kamera ? <LiveImg feed={live.feed} cam="air" alt="Kamera timbangan air" /> : <div className="empty">Kamera timbangan air belum mengirim gambar</div>}
        {running && (
          <span className="air-cs-uji">
            <span className="dot" /> Sedang diuji
          </span>
        )}
      </div>
      <div className={`xrf-run ${running ? 'on' : ''}`} style={{ marginTop: 10, marginBottom: 10 }}>
        {running ? (
          <>
            <span className="xrf-run-state">
              <span className="dot" /> Uji timbangan air berjalan <RunClock since={jalan!.startedAt} />
            </span>
            <button type="button" className="btn ghost sm" onClick={() => setUji(false)}>
              ■ Batal
            </button>
            {bisaSkip && (
              <button type="button" className="btn ghost sm" style={{ whiteSpace: 'nowrap' }} onClick={() => setSkip(true)}>
                ⏭ Skip
              </button>
            )}
          </>
        ) : (
          <>
            <button type="button" className="btn gold" onClick={() => setUji(true)}>
              ▶ {airs.length ? 'Uji timbangan air ulang' : 'Mulai uji timbangan air'}
              {jalan ? ` item ${item.no}` : ''}
            </button>
            {bisaSkip && (
              <button type="button" className="btn ghost" style={{ whiteSpace: 'nowrap', flex: 'none' }} onClick={() => setSkip(true)}>
                ⏭ Skip
              </button>
            )}
          </>
        )}
      </div>
      {skip && bisaSkip && <LewatiAir item={item} phase={phase} run={run} cek={cek} onTutup={() => setSkip(false)} />}
      <div className="air-cam-take" style={{ marginTop: 0 }}>
        <span className="muted" role="status" style={{ fontSize: 13 }}>
          {status}
        </span>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {ai && kamera && running && !otomatis.membaca && (
            <button type="button" className="btn ghost sm" onClick={() => void bacaAi()}>
              Baca layar sekarang
            </button>
          )}
          {diketik && ai && kamera && (
            <button type="button" className="btn ghost sm" onClick={kosongkan}>
              Kosongkan & baca otomatis lagi
            </button>
          )}
          {!diketik && otomatis.itemLain && (
            <button type="button" className="btn ghost sm" onClick={otomatis.bacaUntukItemIni}>
              Layar ini milik item {item.no}
            </button>
          )}
        </div>
        {r && (
          <>
            {r.foto && <img src={r.foto} alt="Gambar yang dibaca AI" style={{ width: '100%', borderRadius: 8 }} />}
            <span style={{ fontSize: 13 }}>
              {r.kadar != null ? (
                <>
                  AI membaca: <b>{persen(r.kadar)}</b>
                  {r.karat != null && <> · <b>{teks(r.karat)}K</b></>}
                  {r.kadarDariKarat && ' (% tidak terbaca, dihitung dari karat)'}
                  {tersimpan && tersimpan === r.id ? (
                    <>
                      {' '}
                      · <span className="pill ok">tersimpan</span> dan tampil di tablet pelanggan.
                    </>
                  ) : (
                    '. Cocokkan dengan gambar sebelum menyimpan.'
                  )}
                </>
              ) : r.berat != null ? (
                `Layar menunjukkan berat ${teks(r.berat)} g: menunggu hasil kadar di layar alat.`
              ) : (
                r.note ?? 'Layar timbangan air tidak terbaca'
              )}
            </span>
          </>
        )}
      </div>
      <div className="air-manual">
        <div className="row" style={{ gap: 8 }}>
          <label className="grow">
            <span className="f">Kadar Au (%)</span>
            <input className="in" inputMode="decimal" placeholder="mis. 75,2" value={kadarIn} onChange={(e) => ketik(e.target.value, karatIn)} />
          </label>
          <label className="grow">
            <span className="f">Karat (K)</span>
            <input
              className="in"
              inputMode="decimal"
              placeholder={kadarOk ? `${karat(k!)}` : 'mis. 18'}
              value={karatIn}
              onChange={(e) => ketik(kadarIn, e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && kadarOk && karatOk && !simpan && kirim()}
            />
          </label>
        </div>
        {kadarIn.trim() !== '' && !kadarOk && <span className="bad" style={{ fontSize: 13 }}>Kadar harus di antara 0 dan 100%.</span>}
        {karatIn.trim() !== '' && !karatOk && <span className="bad" style={{ fontSize: 13 }}>Karat harus di antara 0 dan 24K.</span>}
        {beda && <span className="bad" style={{ fontSize: 13 }}>Kadar {persen(k)} biasanya {karat(k)}K. Cek lagi layar alat.</span>}
      </div>
      <button className="btn gold air-ambil" disabled={simpan || !kadarOk || !karatOk || airs.length >= 10} onClick={kirim}>
        <span className="ms" aria-hidden>lock</span> {simpan ? 'Menyimpan…' : dariAi ? 'Simpan hasil bacaan AI' : 'Simpan hasil'}
      </button>
      {airs.map((a, i) => (
        <div key={a.id} className={`air-saved ${chosen?.sumber === 'air' && chosen.id === a.id ? 'on' : ''}`}>
          <span className="pill ok"><span className="ms" aria-hidden style={{ fontSize: 14 }}>lock</span> #{i + 1}</span> <b>{persen(a.kadar)}</b>
          {a.kadar != null && <span className="karat">{teks(karatAir(a)!)}K</span>}
          {chosen?.sumber === 'air' && chosen.id === a.id && <span className="pill live">dipakai untuk {cek ? 'hasil' : 'harga'}</span>}
          {a.foto && <img className="air-saved-foto" src={a.foto} alt={`Layar timbangan air saat hasil #${i + 1} disimpan`} />}
          <div className="muted" style={{ fontSize: 12, width: '100%' }}>
            {a.sumber === 'manual' ? 'diisi CS' : a.sumber === 'kamera' ? 'dibaca AI dari kamera' : 'RS232'} · {fmtTime(a.at)}
          </div>
          <button className="btn ghost sm" onClick={() => confirm(`Batalkan hasil timbangan air #${i + 1}?`) && run(() => api(`/api/items/${item.id}/air`, { body: { phase, hapus: a.id } }), 'Hasil timbangan air dibatalkan')}>
            Batalkan
          </button>
        </div>
      ))}
    </div>
  );
}

/** "Skip": CS skips a required water test (with a reason); the kadar then comes from the XRF result. */
function LewatiAir({ item, phase, run, cek, onTutup }: { item: Item; phase: Phase; run: Run; cek?: boolean; onTutup: () => void }) {
  const [alasan, setAlasan] = useState('');
  const ok = alasan.trim().length > 0;
  const kirim = () =>
    ok && run(() => api(`/api/items/${item.id}/air-lewat`, { body: { phase, alasan: alasan.trim() } }), `Timbangan air item ${item.no} di-skip — kadar memakai hasil XRF`);
  return (
    <div className="air-saved" style={{ marginTop: 0, marginBottom: 10 }}>
      <b style={{ width: '100%' }}>Skip timbangan air item {item.no}?</b>
      <span className="muted" style={{ fontSize: 13, width: '100%' }}>
        Kadar untuk {cek ? 'hasil' : 'harga'} memakai hasil XRF. Alasan tercatat di riwayat dan tampil di tablet pelanggan.
      </span>
      {ALASAN_LEWATI_AIR.map((a) => (
        <button key={a} type="button" className={`btn sm ${alasan === a ? 'gold' : 'ghost'}`} onClick={() => setAlasan(a)}>
          {a}
        </button>
      ))}
      <input
        className="in"
        style={{ width: '100%' }}
        maxLength={120}
        placeholder="Alasan lain…"
        value={alasan}
        onChange={(e) => setAlasan(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && kirim()}
      />
      <div className="row" style={{ gap: 6 }}>
        <button type="button" className="btn gold sm" disabled={!ok} onClick={kirim}>
          ⏭ Skip timbangan air
        </button>
        <button type="button" className="btn ghost sm" onClick={onTutup}>
          Batal
        </button>
      </div>
    </div>
  );
}

/**
 * CS chooses which single measurement sets the kadar for the price of this item in this phase:
 * one of the XRF points, one of the water-scale readings, or the XRF average (default).
 */
export function AcuanPicker({ item, phase, run, locked, cek, judul }: { item: Item; phase: Phase; run: Run; locked: boolean; cek?: boolean; /** other heading, e.g. the XRF 1 choice for the customer */ judul?: string }) {
  const p = item[phase];
  const a = p.acuan ?? null;
  const pick = (body: object) => run(() => api(`/api/items/${item.id}/acuan`, { body: { phase, ...body } }), `Pengukuran untuk ${cek ? 'hasil' : 'harga'} dipilih`);
  const k = kadarAcuan(p);
  const perlu = !locked && perluPilihKadar(p);
  // Jewellery is tested twice: XRF 1 on the whole piece, XRF 2 after it was taken apart. Each stage gets its own
  // heading and numbering, so CS sees which reading comes from where.
  const bongkar = perluBongkar(jenisAlur(item), phase) || p.xrf.some((x) => x.setelahBongkar) || !!p.airs?.some((x) => x.setelahBongkar);
  const jam = (iso: string) => new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  type Opt = { key: string; label: string; sub: string; value: number | null; karat?: number | null; on: boolean; body: object; foto?: string | null; tahap?: 2 };
  const xrfOpt = (x: Item['awal']['xrf'][number], i: number, tahap: 1 | 2): Opt => ({
    key: x.id,
    label: bongkar ? `XRF ${tahap} · titik ${i + 1}` : `XRF titik ${i + 1}`,
    sub: bongkar ? `${tahap === 2 ? 'setelah' : 'sebelum'} dibongkar · ${jam(x.measuredAt)}` : jam(x.measuredAt),
    value: x.au,
    on: a?.sumber === 'xrf' && a.id === x.id,
    body: { sumber: 'xrf', id: x.id },
    foto: x.fotoUrl,
    ...(tahap === 2 ? { tahap: 2 as const } : {}),
  });
  const tahap1 = p.xrf.filter((x) => !x.setelahBongkar);
  const tahap2 = p.xrf.filter((x) => x.setelahBongkar);
  const rata: Opt = {
    key: 'rata',
    label: bongkar && tahap2.length ? 'Rata-rata XRF 2' : 'Rata-rata XRF',
    sub: bongkar ? `${(tahap2.length ? tahap2 : tahap1).length} titik ${tahap2.length ? 'setelah' : 'sebelum'} dibongkar` : `${p.xrf.length} titik`,
    value: kadar(p),
    on: a ? a.sumber === 'rata' : !perlu,
    body: { sumber: 'rata' },
  };
  const air: Opt[] = (p.airs ?? []).map((x, i) => ({
    key: x.id,
    label: `Timbangan air #${i + 1}`,
    sub: (x.sumber === 'manual' ? 'diisi CS' : x.sumber === 'kamera' ? 'dibaca AI' : 'RS232') + (bongkar && x.setelahBongkar ? ' · setelah dibongkar' : ''),
    value: x.kadar,
    karat: karatAir(x),
    on: a?.sumber === 'air' && a.id === x.id,
    body: { sumber: 'air', id: x.id },
  }));
  const grup: { judul?: string; opts: Opt[] }[] = bongkar
    ? [
        { opts: [rata] },
        { judul: 'XRF 1 · sebelum dibongkar', opts: tahap1.map((x, i) => xrfOpt(x, i, 1)) },
        { judul: 'XRF 2 · setelah dibongkar', opts: tahap2.map((x, i) => xrfOpt(x, i, 2)) },
        { judul: 'Timbangan air', opts: air },
      ].filter((g) => g.opts.length)
    : [{ opts: [rata, ...tahap1.map((x, i) => xrfOpt(x, i, 1)), ...air] }];
  return (
    <div className={`card acuan-card ${perlu ? 'perlu' : ''}`}>
      <header>
        {judul ?? `Kadar untuk ${cek ? 'hasil cek' : 'harga'}`} · item {item.no}
        <small>
          {perlu ? (
            <b className="acuan-perlu">Pilih kadar yang dipakai{p.berat != null ? ' — setelah itu item ini selesai' : ''}</b>
          ) : k != null ? (
            <>
              dipakai: <b>{labelAcuan(p)}</b> {persen(k)} ({teks(karatAcuan(p)!)}K)
            </>
          ) : (
            <b style={{ color: 'var(--bad, #c0392b)' }}>{labelAcuan(p)}</b>
          )}
        </small>
      </header>
      <div className="body acuan-opts">
        {grup.map((g, gi) => (
          <div key={gi} style={{ display: 'contents' }}>
            {g.judul && <div className="acuan-grup">{g.judul}</div>}
            {g.opts.map((o) => (
              <button
                key={o.key}
                type="button"
                className={`acuan-opt ${o.on ? 'on' : ''} ${o.tahap === 2 ? 'tahap2' : ''}`}
                disabled={locked || o.value == null}
                onClick={() => !o.on && pick(o.body)}
              >
                <span className="acuan-radio" aria-hidden />
                <span>
                  <b>{o.label}</b>
                  <small>{o.sub}</small>
                </span>
                {o.foto !== undefined &&
                  (o.foto ? (
                    <a className="acuan-foto" href={o.foto} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title="Gambar tembakan XRF">
                      <img src={o.foto} alt="Gambar tembakan XRF" loading="lazy" />
                    </a>
                  ) : (
                    <span className="acuan-foto kosong" title="Gambar tembakan belum diterima dari alat">
                      tanpa foto
                    </span>
                  ))}
                <b className="acuan-val">
                  {o.value != null ? persen(o.value) : '–'}
                  {o.value != null && <small>{teks(o.karat ?? karat(o.value)!)}K</small>}
                </b>
              </button>
            ))}
          </div>
        ))}
        {bongkar && <div className="acuan-grup">Hasil diketik petugas</div>}
        <KetikHasil p={p} locked={locked} pick={pick} />
        {locked && <div className="muted" style={{ fontSize: 12 }}>Terkunci — fase ini sudah disetujui pelanggan.</div>}
      </div>
    </div>
  );
}

const ALASAN_PERAK = 'Kadar perak tinggi, turun 1 karat';

/**
 * Last option of the row: CS types the test result (kadar %), e.g. one karat lower than the XRF reading when the
 * silver content is high. The customer only sees this final result.
 */
function KetikHasil({ p, locked, pick }: { p: Item['awal']; locked: boolean; pick: (body: object) => void }) {
  const a = p.acuan;
  const on = a?.sumber === 'ketik';
  const [buka, setBuka] = useState(false);
  const [nilai, setNilai] = useState(on ? teks(a.kadar) : '');
  const [alasan, setAlasan] = useState(on ? (a.alasan ?? '') : '');
  const ada = p.xrf.length > 0 || !!p.airs?.length;
  // one karat below the measured result (the chosen point/reading, else the XRF average)
  const dasar = on ? (a.alasan === ALASAN_PERAK ? null : a.kadar) : (kadarAcuan(p) ?? kadar(p));
  const turun = turunSatuKarat(dasar);
  const v = num(nilai);
  const valid = v != null && Number.isFinite(v) && v > 0 && v <= 100;
  if (!buka)
    return (
      <button type="button" className={`acuan-opt ${on ? 'on' : ''}`} disabled={locked || !ada} onClick={() => setBuka(true)}>
        <span className="acuan-radio" aria-hidden />
        <span>
          <b>Ketik hasil uji</b>
          <small>{on ? (a.alasan ?? 'diketik petugas') : 'mis. turun 1 karat (perak tinggi)'}</small>
        </span>
        <b className="acuan-val">
          {on ? persen(a.kadar) : '✎'}
          {on && <small>{teks(karat(a.kadar)!)}K</small>}
        </b>
      </button>
    );
  return (
    <div className={`acuan-opt acuan-ketik ${on ? 'on' : ''}`}>
      <span className="acuan-radio" aria-hidden />
      <span>
        <b>Ketik hasil uji</b>
        <span className="acuan-ketik-isi">
          <input inputMode="decimal" placeholder="Kadar %" value={nilai} onChange={(e) => setNilai(e.target.value)} aria-label="Kadar hasil uji (%)" />
          <small>{valid ? `${teks(karat(v)!)}K` : ''}</small>
        </span>
        {turun != null && (
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => {
              setNilai(teks(turun));
              setAlasan(ALASAN_PERAK);
            }}
          >
            Turun 1 karat → {teks(karat(turun)!)}K ({persen(turun)})
          </button>
        )}
        <input placeholder="Alasan (opsional)" value={alasan} maxLength={120} onChange={(e) => setAlasan(e.target.value)} aria-label="Alasan" />
        <span className="acuan-ketik-tombol">
          <button type="button" className="btn ghost sm" onClick={() => setBuka(false)}>
            Batal
          </button>
          <button
            type="button"
            className="btn sm"
            disabled={locked || !valid}
            onClick={() => {
              pick({ sumber: 'ketik', kadar: v, alasan: alasan.trim() || null });
              setBuka(false);
            }}
          >
            Pakai
          </button>
        </span>
      </span>
    </div>
  );
}
