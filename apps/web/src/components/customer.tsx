import { BATAS_TUNAI, lewatBatasTunai, XRF_POINTS, XRF_SETELAH_BONGKAR, xrfSebelumBongkar, xrfSetelahBongkar, tahapXrf, itemSelesai, kadarAcuan, karat, karatAcuan, persen, rupiah, type Item, type Phase, type TimelineEntry, NAMA_UNSUR, jenisAlur, xrfMin } from '@rajaemas/shared';
import { fmtTime, type FrameFeed } from '../api';
import { SedangDiperiksa, UjiProgress } from './ui';

export const ELEMENT_NAMES: Record<string, string> = NAMA_UNSUR;
export const ELEMENT_COLORS: Record<string, string> = { Au: '#D4AF37', Ag: '#a9b1bb', Cu: '#c46a3a', Zn: '#7f8fa6' };

/**
 * Customer view of the XRF test. The customer sees the machine at work and how many points are done; once CS settled
 * the result, every shot's reading and their average, then the final result (the average, or the one CS chose).
 */
export function XrfReveal({ item, phase, processing, since, cek, tahap = 1 }: { item: Item | null; phase: Phase; processing: boolean; /** when CS pressed Mulai uji XRF */ since?: string; cek?: boolean; /** jewellery: XRF 2 (after taking the piece apart) counts its own shots from 1 */ tahap?: 1 | 2 }) {
  // Each stage counts its own shots: XRF 2 starts again at point 1 (not 6), with its own average.
  const points = item ? (tahap === 2 ? xrfSetelahBongkar(item[phase]) : xrfSebelumBongkar(item[phase])) : [];
  const need = tahap === 2 ? XRF_SETELAH_BONGKAR : xrfMin(phase, item ? jenisAlur(item) : null);
  // Every point shows the moment CS links its reading, at the same time as on the CS console.
  const shown = points.length;
  const analysing = processing;
  const p = item?.[phase];
  // the final result: CS chose a measurement, or the item is done (the XRF average counts by itself)
  const final = !!item && !!p && !analysing && (p.acuan != null || itemSelesai(p, phase, jenisAlur(item) ?? undefined));
  const ka = final ? kadarAcuan(p!) : null;
  const sumberAir = p?.acuan?.sumber === 'air';
  const rataLangsung = shown ? Math.round((points.slice(0, shown).reduce((n, x) => n + x.au, 0) / shown) * 100) / 100 : null;

  return (
    <div className="xrf-reveal">
      {!sumberAir && (
        <div className="points" style={{ marginBottom: 14 }}>
          {Array.from({ length: Math.max(need, points.length) }).map((_, i) => (
            <span key={i} style={{ display: 'contents' }}>
              {i > 0 && <span className="bar" />}
              <span className={`pt ${i < shown ? 'done' : ''} ${analysing && i === shown ? 'pulse' : ''}`}>{i + 1}</span>
            </span>
          ))}
        </div>
      )}
      {processing ? (
        <UjiProgress
          tema="xrf"
          judul={`Uji XRF${tahap === 2 ? ' 2' : ''} titik ${points.length + 1}`}
          since={since}
          durasi={25}
          tahap={['Menyiapkan sinar-X', 'Menembak titik uji', 'Membaca spektrum logam', 'Menghitung kadar']}
          catatan="Hasil akhir tampil di sini setelah seluruh titik selesai diuji."
        />
      ) : (
        analysing && (
          <div className="analysing">
            <span className="dot" /> Mesin XRF sedang menganalisis kandungan logam…
          </div>
        )
      )}
      {!analysing && !points.length && <div className="muted-dark">Menunggu uji kadar dimulai. Petugas akan menembakkan XRF di beberapa titik.</div>}
      {/* each shot's reading appears the moment CS links it, before the final result is settled */}
      {!final && !sumberAir && shown > 0 && (
        <div className="xrf-titik">
          <ol>
            {points.slice(0, shown).map((x) => (
              <li key={x.id}>{persen(x.au)}</li>
            ))}
          </ol>
          {shown >= need && rataLangsung != null && (
            <div className="xrf-titik-rata">
              Rata-rata {shown} tembakan <b>{persen(rataLangsung)}</b>
            </div>
          )}
        </div>
      )}
      {!analysing && points.length > 0 && !final && <div className="muted-dark">{shown} titik sudah diuji. Hasil akhir tampil setelah petugas menetapkannya.</div>}
      {final &&
        tahapXrf(p!).map((t) => (
          <div className="xrf-titik" key={t.judul}>
            {tahapXrf(p!).length > 1 && <div className="xrf-titik-judul">{t.judul}</div>}
            <ol>
              {t.titik.map((x) => (
                <li key={x.id}>{persen(x.au)}</li>
              ))}
            </ol>
            <div className="xrf-titik-rata">
              Rata-rata {t.titik.length} tembakan <b>{persen(t.rata)}</b>
            </div>
          </div>
        ))}
      {final && (
        <div className="xrf-result">
          {sumberAir ? 'Kadar dari timbangan air' : 'Hasil uji kadar'} <b>{ka != null ? persen(ka) : '–'}</b>{' '}
          {ka != null && <span className="karat">{karatAcuan(p!)?.toLocaleString('id-ID')}K</span>} <small>dipakai untuk {cek ? 'hasil' : 'harga'}</small>
        </div>
      )}
    </div>
  );
}

const ICON: Record<TimelineEntry['kind'], string> = { info: '•', timbang: '⚖', xrf: '◎', koreksi: '!', pelanggan: '✓' };

/** "Yang terjadi pada emas Anda" — every staff action, including corrections. */
export function Timeline({ entries, limit = 8 }: { entries: TimelineEntry[]; limit?: number }) {
  const list = [...entries].reverse().slice(0, limit);
  if (!list.length) return null;
  return (
    <div className="card">
      <header>
        Yang terjadi pada emas Anda <small>tercatat otomatis</small>
      </header>
      <ul className="timeline">
        {list.map((e, i) => (
          <li key={i} className={e.kind}>
            <span className="ic">{ICON[e.kind]}</span>
            <span className="t">{fmtTime(e.at).slice(0, 5)}</span>
            <span className="grow">
              {e.text}
              {e.foto && (
                <>
                  {' '}
                  <a href={e.foto} target="_blank">
                    lihat foto
                  </a>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Customer view of the water-scale test: an animation while it is being measured, then only "Selesai". The camera
 * picture and the numbers read from the display stay in the CS console; the customer sees the kadar chosen for the
 * price in the results.
 * feed: set while the water-scale camera (edge camera "air") sends pictures.
 */
export function AirReveal({ item, phase, live, feed, running, since }: { item: Item | null; phase: Phase; live: AirLive | null; feed?: FrameFeed; cek?: boolean; /** CS started the water-scale test of this item */ running?: boolean; since?: string }) {
  const p = item?.[phase];
  const airs = p?.airs ?? [];
  const chosen = p?.acuan?.sumber === 'air' ? p.acuan.id : null;
  // a device result from the last 2 minutes that is not recorded yet = still being measured
  const fresh = !!live && Date.now() - new Date(live.at).getTime() < 120_000 && !airs.some((a) => a.deviceAt === live.at);
  const shown = airs.find((a) => a.id === chosen) ?? airs.at(-1) ?? null;
  const measuring = fresh || (!shown && !!feed);
  if (running)
    return (
      <UjiProgress
        tema="air"
        judul="Uji timbangan air"
        since={since}
        durasi={60}
        tahap={['Menimbang di udara', 'Menimbang di dalam air', 'Menghitung kepadatan', 'Menentukan kadar']}
        catatan="Emas ditimbang di udara dan di dalam air untuk mengukur kepadatannya. Hasil tampil setelah petugas menyimpannya."
      />
    );
  // CS skipped the water scale: the customer sees that, and that the kadar comes from the XRF test
  if (p?.airLewat && !shown)
    return (
      <div className="xrf-reveal air-reveal">
        <div className="panel air-display has-overlay">
          <div className="empty">Timbangan air dilewati — {p.airLewat.alasan}. Kadar emas Anda memakai hasil uji XRF.</div>
          <div className="overlay">
            <div className="badge">
              <small>TIMBANGAN AIR</small>
              <b>Dilewati</b>
            </div>
          </div>
        </div>
      </div>
    );
  // CS saved a result: the customer sees it (kadar, karat and the photo of the device display, if any)
  if (shown && !fresh) {
    const no = airs.indexOf(shown) + 1;
    const kt = shown.karat ?? karat(shown.kadar);
    return (
      <div className="xrf-reveal air-reveal">
        <div className="panel air-display air-hasil has-overlay">
          {shown.foto ? <img src={shown.foto} alt="Layar timbangan air saat hasil disimpan" /> : <div className="empty">Pengukuran selesai</div>}
          <div className="overlay">
            <div className="badge">
              <small>✓ TIMBANGAN AIR{airs.length > 1 ? ` · PENGUKURAN ${no}` : ''}</small>
              <b>{persen(shown.kadar)}</b>
              {kt != null && <small>{kt.toLocaleString('id-ID', { maximumFractionDigits: 2 })}K{shown.densitas != null ? ` · ${shown.densitas.toLocaleString('id-ID', { maximumFractionDigits: 2 })} g/cm³` : ''}</small>}
            </div>
          </div>
        </div>
        {airs.length > 1 && (
          <ul className="air-hasil-daftar">
            {airs.map((a, i) => (
              <li key={a.id} className={a.id === shown.id ? 'on' : ''}>
                <span>Pengukuran {i + 1}</span>
                <b>{persen(a.kadar)}</b>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  return (
    <div className="xrf-reveal air-reveal">
      <div className="panel air-display has-overlay">
        <div className="empty">{measuring ? 'Emas sedang ditimbang di dalam air' : shown ? 'Pengukuran selesai' : 'Menunggu pengukuran timbangan air.'}</div>
        <div className="overlay">
          {measuring ? (
            <SedangDiperiksa />
          ) : (
            shown && (
              <div className="badge">
                <small>TIMBANGAN AIR</small>
                <b>✓ Selesai</b>
              </div>
            )
          )}
        </div>
      </div>
    </div>
  );
}

export type AirLive = { densitas: number | null; kadar: number | null; karat: number | null; at: string };

/** Shown to the customer before signing: the cash limit, louder when this transaction is above it and cash is chosen. */
export function BatasTunai({ total, tunai }: { total: number; tunai: boolean }) {
  const lewat = lewatBatasTunai(total);
  if (total < BATAS_TUNAI)
    return (
      <div className="batas-tunai" role="note">
        <span className="ms" aria-hidden>
          payments
        </span>
        <div>
          Penjualan di bawah <b>{rupiah(BATAS_TUNAI)}</b> dibayar <b>tunai</b> di counter ini.
        </div>
      </div>
    );
  return (
    <div className="batas-tunai" role="note">
      <span className="ms" aria-hidden>
        payments
      </span>
      <div>
        Pembayaran tunai maksimal <b>{rupiah(BATAS_TUNAI)}</b> per transaksi. Di atas jumlah itu, pembayaran melalui transfer bank.
        {lewat && !tunai && <> Karena itu pilihan Tunai tidak tersedia untuk transaksi ini.</>}
        {lewat && tunai && (
          <>
            {' '}
            <b>Total transaksi ini {rupiah(total)}: mohon pilih transfer.</b>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The XRF camera picture of one test point with the shot marked: the TrueX camera is aimed through the measuring
 * window, so the shot lands in the middle of the picture (crosshair and spot).
 */
export function TitikTembak({ src, label, kecil }: { src: string; label?: string; kecil?: boolean }) {
  return (
    <div className={`titik-tembak ${kecil ? 'kecil' : ''}`}>
      <img src={src} alt={label ?? 'Foto titik tembak XRF'} />
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        <line x1="50" y1="0" x2="50" y2="40" />
        <line x1="50" y1="60" x2="50" y2="100" />
        <line x1="0" y1="50" x2="40" y2="50" />
        <line x1="60" y1="50" x2="100" y2="50" />
      </svg>
      <span className="titik-tembak-spot" aria-hidden />
      {label && <span className="titik-tembak-label">{label}</span>}
    </div>
  );
}
