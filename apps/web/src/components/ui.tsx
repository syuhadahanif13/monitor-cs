import { Fragment, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import { LOGO_URL } from '../config';
import { DalamBerkas } from './berkas';
import { gayaUtama, peranTerakhir, type FrameFeed } from '../api';
import {
  XRF_POINTS,
  itemSelesai,
  stepsFor,
  beratBersih,
  gram,
  hargaItem,
  kadar,
  kadarAcuan,
  labelAcuan,
  subNo,
  karat,
  nilaiPhase,
  persen,
  rupiah,
  type BankValidasi,
  type Item,
  type Phase,
  type ScaleReading,
  type ScaleSource,
  type StepKey,
  type Transaction,
  type TxJenis,
  phaseStarted,
  xrfSebelumBongkar,
  xrfSetelahBongkar,
  kadarXrf1,
  jenisAlur,
} from '@rajaemas/shared';

/** Branch as in the CS / tablet header ("Jakarta Pusat – Petojo"): without the "RAJA EMAS - " prefix. */
export const namaCabang = (nama: string) => nama.replace(/^RAJA EMAS\s*-\s*/i, '');

/**
 * A photo shown large over the page, with a ✕ button; a click beside it or Esc closes it too.
 * Portal to <body>: an ancestor of a card can make position: fixed relative to the card instead of the screen.
 */
export function FotoBesar({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  return createPortal(
    <div className="lacak-latar" onClick={onClose}>
      <div className="foto-besar" onClick={(e) => e.stopPropagation()}>
        <img src={src} alt={alt} />
        <button type="button" className="foto-besar-tutup" aria-label="Tutup" onClick={onClose}>
          ✕
        </button>
      </div>
    </div>,
    document.body,
  );
}

/** Full logo (emblem + wordmark as one image) for the login pages, on a dark header. */
export function LogoLengkap() {
  return <img className="logo-lengkap" src={LOGO_URL} alt="Raja Emas Indonesia" />;
}

export function Brand() {
  return (
    // the full logo picture (mark + name), never the name as text; on brand purple, the name is light gold
    <div className="brand brand-logo">
      <img className="brand-lengkap" src={LOGO_URL} alt="Raja Emas Indonesia" />
      {/* CS pages (Figma "CS monitoring"): the gold logo straight on the light header; shown by CSS on body.cs-nav-bawah */}
      <img className="brand-cs" src="/figma-cs/logo-header.png" alt="Raja Emas Indonesia" width={221} height={44} loading="lazy" />
    </div>
  );
}

/** Staff pages (console, history, Head Store, finance, …), not their login page. */
const STAFF_PAGE = /^\/(admin(?!\/login)|headstore|finance|checker|edge)(\/|$)/;

/**
 * The staff layout (docked header, menu inside it) hangs on html/body.has-appnav. Set before the first paint —
 * also while the signed-in data is still loading — so the old floating bar never flashes.
 */
export function useStaffPage() {
  useLayoutEffect(() => {
    if (!STAFF_PAGE.test(window.location.pathname)) return;
    document.documentElement.classList.add('has-appnav');
    document.body.classList.add('has-appnav');
    // main header (Figma; CS, Head Store, Finance) from the role last seen here, until AdminLinks knows the role from /api/me
    const cs = gayaUtama(peranTerakhir());
    if (cs) document.body.classList.add('cs-nav-bawah');
    return () => {
      // the next staff page sets it again before it paints
      document.documentElement.classList.remove('has-appnav');
      document.body.classList.remove('has-appnav');
      if (cs) document.body.classList.remove('cs-nav-bawah');
    };
  }, []);
}

export function TopBar({
  step,
  jenis,
  where,
  right,
  compact,
}: {
  step?: StepKey;
  jenis?: TxJenis;
  where?: ReactNode;
  right?: ReactNode;
  /** Customer tablet: one pill "Cek emas · 02 / 08" in the bar instead of the full row of steps. */
  compact?: boolean;
}) {
  const STEPS = stepsFor(jenis);
  const idx = step ? STEPS.findIndex((s) => s.key === step) : -1;
  useStaffPage();
  // The app bar wraps to more lines on small screens; the navigation rail starts below it.
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const set = () => document.documentElement.style.setProperty('--topbar-h', `${el.getBoundingClientRect().height}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="topbar" ref={ref}>
      <Brand />
      {where && <div className="where">{where}</div>}
      {/* staff pages: AdminLinks puts the menu here (see AdminLinks.tsx) */}
      <div className="topnav-slot" />
      {step && compact && idx >= 0 && (
        <div className="step-pill" aria-label={`Langkah ${idx + 1} dari ${STEPS.length}: ${STEPS[idx].label}`}>
          <b>{STEPS[idx].label}</b>
          <span>
            {String(idx + 1).padStart(2, '0')} / {String(STEPS.length).padStart(2, '0')}
          </span>
        </div>
      )}
      {step && !compact && (
        <div className="stepper">
          {STEPS.map((s, i) => (
            <span key={s.key} className={i < idx ? 'done' : i === idx ? 'now' : ''}>
              {i < idx ? '✓ ' : `${i + 1} `}
              {s.label}
            </span>
          ))}
        </div>
      )}
      <div className="who">{right}</div>
      {step && !compact && idx >= 0 && (
        // Phones: one line + progress bar instead of the 8-step pill row.
        <div className="stepper-compact" aria-hidden>
          <span>
            Langkah {idx + 1} dari {STEPS.length} · <b>{STEPS[idx].label}</b>
          </span>
          <i style={{ width: `${((idx + 1) / STEPS.length) * 100}%` }} />
        </div>
      )}
    </div>
  );
}

/** Transaction steps as a row of chips in the page content (CS console; the tablet keeps them in the app bar). */
export function StepBar({ step, jenis }: { step: StepKey; jenis?: TxJenis }) {
  const STEPS = stepsFor(jenis);
  const idx = STEPS.findIndex((s) => s.key === step);
  return (
    <div className="stepbar">
      {STEPS.map((s, i) => (
        <span key={s.key} className={i < idx ? 'done' : i === idx ? 'now' : ''}>
          {i < idx ? '✓ ' : `${i + 1} `}
          {s.label}
        </span>
      ))}
    </div>
  );
}

export function Qr({ value, size = 140 }: { value: string; size?: number }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    QRCode.toDataURL(value, { margin: 1, width: size * 2, color: { dark: '#17083B' } }).then(setSrc);
  }, [value, size]);
  return src ? <img src={src} width={size} height={size} alt="QR" /> : null;
}

export function useToast(): [ReactNode, (msg: string) => void] {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 3500);
    return () => clearTimeout(t);
  }, [msg]);
  return [msg ? <div className="toast">{msg}</div> : null, setMsg];
}

function status(p: Item['awal'], phase: Phase, terkunci: boolean, jenis?: string) {
  // After the phase is closed the result stands, however it was chosen.
  if (terkunci ? p.berat != null && kadarAcuan(p) != null : itemSelesai(p, phase, jenis)) return <span className="pill ok">✓ Selesai</span>;
  if (p.berat != null || p.xrf.length || p.airs?.length) return <span className="pill live">● Diperiksa</span>;
  return <span className="pill wait">Menunggu</span>;
}

function Delta({ a, b, unit }: { a: number | null; b: number | null; unit: string }) {
  if (a == null || b == null) return null;
  const d = Math.round((b - a) * 1000) / 1000;
  if (d === 0) return <span className="arrow"> sama</span>;
  return (
    <span className={d > 0 ? 'delta-up' : 'delta-down'}>
      {' '}
      {d > 0 ? '+' : ''}
      {d.toLocaleString('id-ID')}
      {unit}
    </span>
  );
}

/** Item table shared by the CS console and the customer tablet. */
export function ItemTable({
  tx,
  phase,
  selectedId,
  onSelect,
  renderNonEmas,
  aksi,
  subBerat,
  subAksi,
  setelah,
  total,
}: {
  tx: Transaction;
  phase: Phase;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  renderNonEmas?: (it: Item) => ReactNode;
  /** first check: last column of an item row (+ Sub item, delete) */
  aksi?: (it: Item) => ReactNode;
  /** first check: the weight cell of a sub item (an input while it can still be changed) */
  subBerat?: (it: Item, pt: NonNullable<Item['parts']>[number]) => ReactNode;
  /** first check: last column of a sub item row (delete) */
  subAksi?: (it: Item, pt: NonNullable<Item['parts']>[number]) => ReactNode;
  /** a full-width row after an item and its sub items (e.g. the form for a new sub item) */
  setelah?: (it: Item) => ReactNode;
  /** first check: a total row (net weight and estimate) */
  total?: boolean;
}) {
  const cek = tx.jenis === 'cek'; // Cek Emas: no price columns
  const terkunci = phase === 'awal' ? tx.step !== 'welcome' && tx.step !== 'cek' : tx.step !== 'validasi';
  if (!tx.items.length) return <div className="body muted">Belum ada item. Petugas sedang menyiapkan emas Anda.</div>;
  return (
    <table className="items stackable">
      <thead>
        <tr>
          <th>No</th>
          {phase === 'awal' ? (
            <>
              <th>Barang</th>
              <th>Status</th>
              <th className="num">Berat</th>
              <th className="num">Non-emas</th>
              <th className="num">Berat bersih</th>
              <th className="num">XRF 1</th>
              <th className="num">XRF 2</th>
              <th className="num">{cek ? 'Kadar' : 'Kadar harga'}</th>
              <th>{cek ? 'Karat' : 'Kelas'}</th>
              {!cek && <th className="num">Harga/gr</th>}
              {!cek && <th className="num">Estimasi</th>}
              {aksi && <th aria-label="Aksi" />}
            </>
          ) : (
            <>
              <th>Jenis</th>
              <th>Barang</th>
              <th>Status</th>
              <th className="num">Berat bersih · awal → validasi</th>
              <th className="num">{cek ? 'Kadar' : 'Kadar harga'} · awal → validasi</th>
              <th>{cek ? 'Karat' : 'Kelas'}</th>
              {!cek && <th className="num">Harga/gr</th>}
              {!cek && <th className="num">Estimasi</th>}
              {aksi && <th aria-label="Aksi" />}
            </>
          )}
        </tr>
      </thead>
      <tbody>
        {tx.items.map((it) => {
          // Validasi without re-measuring: the first check stands (CS only confirms it).
          const pakaiAwal = phase === 'validasi' && !phaseStarted(it.validasi);
          const p = pakaiAwal ? it.awal : it[phase];
          const k = kadarAcuan(p);
          return (
            <Fragment key={it.id}>
            <tr
              key={it.id}
              className={selectedId === it.id ? 'sel' : ''}
              onClick={() => onSelect?.(it.id)}
              style={{ cursor: onSelect ? 'pointer' : undefined }}
            >
              <td data-label="No">{it.no}</td>
              {phase === 'awal' ? (
                <>
                  <td data-label="Barang" className="m-title it-barang">
                    <b>{it.nama}</b>
                    <small>{it.jenis}</small>
                  </td>
                  <td data-label="Status">{status(p, phase, terkunci, jenisAlur(it) ?? undefined)}</td>
                  <td className="num" data-label="Berat">{gram(p.berat)}</td>
                  <td className="num" data-label="Non-emas">{renderNonEmas ? renderNonEmas(it) : gram(p.nonEmas)}</td>
                  <td className="num" data-label="Berat bersih">
                    <b>{gram(beratBersih(p))}</b>
                  </td>
                  <td className="num" data-label="XRF 1">{kadarXrf1(p) != null ? persen(kadarXrf1(p)) : '–'}</td>
                  <td className="num" data-label="XRF 2">{rataXrf(xrfSetelahBongkar(p))}</td>
                  <td className="num" data-label={cek ? 'Kadar' : 'Kadar harga'}>
                    <b title={p.xrf.length || p.airs?.length ? labelAcuan(p) : `XRF 0/${XRF_POINTS.awal} titik`}>{k != null ? persen(k) : '–'}</b>
                  </td>
                  <td data-label={cek ? 'Karat' : 'Kelas'}>{k != null ? <span className="karat">{hargaItem(tx, it, p).kelas ?? '–'}</span> : '–'}</td>
                  {!cek && (
                    <>
                      <td className="num" data-label="Harga/gr">{k != null ? rupiah(hargaItem(tx, it, p).perGram) : '–'}</td>
                      <td className="num" data-label="Estimasi">
                        <b>{k != null ? rupiah(nilaiPhase(tx, it, p)) : '–'}</b>
                      </td>
                    </>
                  )}
                  {aksi && (
                    <td className="it-aksi" onClick={(e) => e.stopPropagation()}>
                      {aksi(it)}
                    </td>
                  )}
                </>
              ) : (
                <>
                  <td className="muted" data-label="Jenis">{it.jenis}</td>
                  <td data-label="Barang" className="m-title">
                    <b>{it.nama}</b>
                  </td>
                  <td data-label="Status">{pakaiAwal ? status(it.awal, 'awal', true, jenisAlur(it) ?? undefined) : status(p, phase, terkunci, jenisAlur(it) ?? undefined)}</td>
                  <td className="num" data-label="Berat bersih">
                    <span className="arrow">{gram(beratBersih(it.awal))} → </span>
                    <b>{gram(beratBersih(p))}</b>
                    <Delta a={beratBersih(it.awal)} b={beratBersih(p)} unit=" g" />
                    {renderNonEmas && <div style={{ marginTop: 4 }}>non-emas {renderNonEmas(it)}</div>}
                  </td>
                  <td className="num" data-label="Kadar">
                    <span className="arrow">{persen(kadarAcuan(it.awal))} → </span>
                    <b>{k != null ? persen(k) : `XRF ${p.xrf.length}/${XRF_POINTS.validasi}`}</b>
                    <Delta a={kadarAcuan(it.awal)} b={k} unit="%" />
                  </td>
                  <td data-label="Kelas harga">{k != null && <span className="karat">{hargaItem(tx, it, p).kelas ?? '–'}</span>}</td>
                  {!cek && <td className="num" data-label="Harga/gr">{k != null ? rupiah(hargaItem(tx, it, p).perGram) : '–'}</td>}
                  {!cek && (
                    <td className="num" data-label="Estimasi">
                      <b>{rupiah(nilaiPhase(tx, it, p))}</b>
                    </td>
                  )}
                  {aksi && (
                    <td className="it-aksi" onClick={(e) => e.stopPropagation()}>
                      {aksi(it)}
                    </td>
                  )}
                </>
              )}
            </tr>
            {(it.parts ?? []).map((pt, pi) =>
              phase === 'awal' ? (
                <tr key={pt.id} className="sub-item">
                  <td data-label="No">{subNo(it.no, pi)}</td>
                  <td data-label="Sub item" className="m-title it-sub" colSpan={2}>
                    <span className="muted">Sub item</span> <span aria-hidden>↳</span> <b>{pt.nama}</b>{' '}
                    <span className="ms it-info" title={`Termasuk dalam berat barang ${it.no}`} aria-label={`Termasuk dalam berat barang ${it.no}`}>
                      info
                    </span>
                  </td>
                  <td className="num" data-label="Berat">
                    {subBerat ? subBerat(it, pt) : gram(pt.berat)}
                  </td>
                  <td colSpan={cek ? 6 : 8} />
                  {aksi && (
                    <td className="it-aksi" onClick={(e) => e.stopPropagation()}>
                      {subAksi?.(it, pt)}
                    </td>
                  )}
                </tr>
              ) : (
                <tr key={pt.id} className="sub-item">
                  <td data-label="No">{subNo(it.no, pi)}</td>
                  <td className="muted" data-label="Jenis">
                    Sub item
                  </td>
                  <td data-label="Sub item" className="m-title">
                    {pt.nama}
                  </td>
                  <td>
                    <span className="ms it-info" title={`Termasuk dalam berat barang ${it.no}`} aria-label={`Termasuk dalam berat barang ${it.no}`}>
                      info
                    </span>
                  </td>
                  <td className="num">{pt.berat != null ? gram(pt.berat) : ''}</td>
                  <td colSpan={(cek ? 2 : 4) + (aksi ? 1 : 0)} />
                </tr>
              ),
            )}
            {setelah?.(it)}
            </Fragment>
          );
        })}
      </tbody>
      {total && phase === 'validasi' && (
        <tfoot>
          <tr className="it-total">
            <td colSpan={3} />
            <td className="num">Total</td>
            <td className="num">
              <b>{gram(tx.items.reduce((a, it) => a + (beratBersih(phaseStarted(it.validasi) ? it.validasi : it.awal) ?? 0), 0))}</b>
            </td>
            <td colSpan={cek ? 2 : 3} />
            {!cek && (
              <td className="num">
                <b>{rupiah(tx.items.reduce((a, it) => a + (nilaiPhase(tx, it, phaseStarted(it.validasi) ? it.validasi : it.awal) ?? 0), 0))}</b>
              </td>
            )}
            {aksi && <td />}
          </tr>
        </tfoot>
      )}
      {total && phase === 'awal' && (
        <tfoot>
          <tr className="it-total">
            <td colSpan={4} />
            <td className="num">Total</td>
            <td className="num">
              <b>{gram(tx.items.reduce((a, it) => a + (beratBersih(it.awal) ?? 0), 0))}</b>
            </td>
            <td colSpan={cek ? 4 : 5} />
            {!cek && (
              <td className="num">
                <b>{rupiah(tx.items.reduce((a, it) => a + (nilaiPhase(tx, it, it.awal) ?? 0), 0))}</b>
              </td>
            )}
            {aksi && <td />}
          </tr>
        </tfoot>
      )}
    </table>
  );
}

/** XRF average of a set of points, "–" when there are none. */
export function rataXrf(xs: { au: number }[]): string {
  if (!xs.length) return '–';
  return persen(Math.round((xs.reduce((a, x) => a + x.au, 0) / xs.length) * 100) / 100);
}

/** Live camera picture at the full rate of the edge, drawn without rendering React for every picture. */
export function LiveImg({ feed, cam, alt }: { feed: FrameFeed; cam: string; alt: string }) {
  const ref = useRef<HTMLImageElement>(null);
  const vref = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [webp, setWebp] = useState(false);
  // WebRTC while it plays, the pictures (JPEG or WebP) otherwise (both arrive through the feed)
  useEffect(() => feed.video.tonton(cam, setStream), [feed, cam]);
  useLayoutEffect(() => {
    const v = vref.current;
    if (!v || !stream) return;
    v.srcObject = stream;
    v.play().catch(() => {});
    return () => void (v.srcObject = null);
  }, [stream]);
  useLayoutEffect(() => {
    const img = ref.current!;
    let busy = false;
    let next: string | null = null;
    // wait until a picture is shown before giving the next one: replacing it earlier cancels it, and a
    // slow tablet would then never show anything
    const show = (src: string) => {
      if (busy) return void (next = src);
      busy = true;
      img.src = src;
      if (feed.tandai) setWebp(feed.webp(cam));
    };
    const done = (ok: boolean) => {
      img.style.visibility = ok ? '' : 'hidden';
      busy = false;
      const n = next;
      next = null;
      if (n) show(n);
    };
    img.onload = () => done(true);
    img.onerror = () => done(false);
    if (feed.latest[cam]) show(feed.latest[cam]);
    const off = feed.subscribe(cam, show);
    return () => {
      off();
      img.onload = img.onerror = null;
    };
  }, [feed, cam]);
  return (
    <>
      <img ref={ref} alt={alt} style={stream ? { display: 'none' } : undefined} />
      {stream && <video ref={vref} muted playsInline autoPlay aria-label={alt || undefined} />}
      {feed.tandai && <span className={`jalur ${stream ? 'rtc' : ''}`}>{stream ? 'WebRTC' : webp ? 'WebP' : 'JPEG'}</span>}
    </>
  );
}

/** src: a still photo, or the last picture of a camera; with `live` that camera's moving picture is drawn. */
export function CamPanel({ src, live, empty, children }: { src?: string; live?: { feed: FrameFeed; cam: string }; empty: string; children?: ReactNode }) {
  const [broken, setBroken] = useState<string | null>(null);
  return (
    // has-overlay: plain class, not :has() — the Huawei / older Android WebViews do not support :has()
    <div className={children ? 'panel has-overlay' : 'panel'}>
      {src && live ? <LiveImg feed={live.feed} cam={live.cam} alt="" /> : src && broken !== src ? <img src={src} alt="" onError={() => setBroken(src)} /> : <div className="empty">{empty}</div>}
      {children && <div className="overlay">{children}</div>}
    </div>
  );
}

/**
 * Weight on the scale camera frame. Source, in order: while weighing the server's reading (RS232
 * cable, or the camera read by AI when the cable sends nothing); otherwise the live RS232 weight
 * whenever the cable sends one. The source is always labelled.
 */
/** Where a weight comes from, for the badge: the scale's data cable or the camera on the scale's display. */
const srcLabel = (r: ScaleReading) => (r.source === 'kamera' ? 'kamera' : 'RS232');

/** Subtitle of the scale card: the weight source as set on the edge. */
export function scaleSourceText(source: ScaleSource | null | undefined, live: ScaleReading | null | undefined, aiReads: boolean): string {
  if (source?.mode === 'rs232') return source.ok ? 'kabel data RS232' : 'kabel data RS232 · belum terhubung';
  if (source?.mode === 'kamera' || live?.source === 'kamera') return 'layar dibaca langsung di edge';
  if (live) return 'kabel data RS232';
  return aiReads ? 'dibaca dari kamera' : 'input manual + foto bukti';
}

export function ScaleBadge({
  p,
  scale,
  weighing,
  live,
  source,
}: {
  p: Item['awal'] | null;
  scale: ScaleReading | null;
  weighing: boolean;
  /** Live weight from the edge: RS232 cable or the edge's own LCD reading (CounterLive.scaleLive). */
  live?: ScaleReading | null;
  /** Weight source set on the edge (CounterLive.scaleSource): with RS232 the badge never says "kamera". */
  source?: ScaleSource | null;
}) {
  const rs232 = source?.mode === 'rs232';
  if (p?.berat != null && !weighing)
    return (
      <div className="badge">
        <small>✓ BERAT DITETAPKAN</small>
        <b>{gram(p.berat)}</b>
        {live?.value != null && live.value !== p.berat && <small style={{ display: 'block', opacity: 0.8 }}>Timbangan sekarang: {gram(live.value)} · {srcLabel(live)}</small>}
      </div>
    );
  if (!weighing && live)
    return (
      <div className="badge">
        <small>{live.value == null ? '● TIMBANGAN' : live.stable ? '● STABIL' : '● BERUBAH…'} · {srcLabel(live)}</small>
        <b>{live.value != null ? gram(live.value) : '–'}</b>
        {live.value == null && live.note && <small style={{ display: 'block', color: '#ffb4a8' }}>{live.note}</small>}
      </div>
    );
  if (!weighing && rs232)
    return (
      <div className="badge">
        <small>● TIMBANGAN · RS232</small>
        <b>–</b>
        <small style={{ display: 'block', color: source!.ok ? undefined : '#ffb4a8' }}>
          {source!.ok ? 'Taruh emas, tunggu angka diam, lalu tekan PRINT' : `Kabel timbangan belum terhubung${source!.state ? `: ${source!.state}` : ''}`}
        </small>
      </div>
    );
  if (weighing)
    return (
      <div className="badge">
        <small>
          {scale?.stable ? '● STABIL' : '● MENIMBANG…'}
          {scale?.source ? ` · ${srcLabel(scale)}` : rs232 ? ' · RS232' : ''}
        </small>
        <b>{scale?.value != null ? gram(scale.value) : '–'}</b>
        {scale?.note && <small style={{ display: 'block', color: '#ffb4a8' }}>{scale.note}</small>}
      </div>
    );
  return (
    <div className="badge">
      <small>Menunggu emas ditaruh</small>
    </div>
  );
}

/** Corner box of a camera picture while the item on it is still being measured. */
/** Customer tablet while the gold is on the scale: an animated scale and a running read-out (no number until it is fixed). */
export function TimbangProses() {
  return (
    <div className="panel timbang-proses" role="status">
      <div className="tp-alat" aria-hidden>
        <span className="tp-gelombang" />
        <span className="tp-gelombang g2" />
        <span className="tp-piring">
          <span className="tp-emas" />
        </span>
        <span className="tp-tiang" />
        <span className="tp-dasar">
          <span className="tp-layar">
            <i>8</i>
            <i>.</i>
            <i>8</i>
            <i>8</i>
            <i>8</i>
          </span>
        </span>
      </div>
      <div className="tp-teks">
        <span className="tp-judul">
          <span className="dot" /> Timbangan digital sedang membaca berat…
        </span>
        <span className="tp-bar">
          <i />
        </span>
        <small>Berat tampil di sini setelah angka timbangan stabil dan ditetapkan petugas.</small>
      </div>
    </div>
  );
}

/**
 * Customer tablet while a test runs (XRF or water scale): a progress bar with the stages of the test.
 * The device gives no real progress, so the bar follows the time since CS pressed Mulai: fast at first,
 * then slower, and it stops at 95 % until the result arrives — it never shows "done" before it is.
 */
export function UjiProgress({ tema, judul, tahap, since, durasi, catatan }: { tema: 'xrf' | 'air'; judul: string; tahap: string[]; since?: string; /** usual length of the test, seconds */ durasi: number; catatan: string }) {
  const mulai = useRef(since ? new Date(since).getTime() : Date.now());
  if (since) mulai.current = new Date(since).getTime();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  const detik = Math.max(0, (now - mulai.current) / 1000);
  const p = 0.95 * (1 - Math.exp(-detik / (durasi / 2.3)));
  const pct = Math.round(p * 100);
  const aktif = Math.min(tahap.length - 1, Math.floor((p / 0.95) * tahap.length));
  return (
    <div className={`uji-progress up-${tema}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={judul}>
      <div className="up-head">
        <span className="up-judul">
          <span className="dot" /> {judul}
        </span>
        <b className="up-pct">{pct}%</b>
      </div>
      <div className="up-bar">
        <i style={{ width: `${Math.max(4, pct)}%` }} />
      </div>
      <ol className="up-tahap">
        {tahap.map((t, i) => (
          <li key={t} className={i < aktif ? 'done' : i === aktif ? 'now' : ''}>
            <span className="up-ic">{i < aktif ? '✓' : i + 1}</span>
            {t}
          </li>
        ))}
      </ol>
      <small className="up-catatan">{catatan}</small>
    </div>
  );
}

/** m:ss since a start time, ticking every second. */
export function RunClock({ since }: { since?: string }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  if (!since) return null;
  const sec = Math.max(0, Math.floor((Date.now() - new Date(since).getTime()) / 1000));
  return <small className="xrf-run-clock">{`${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`}</small>;
}

export function SedangDiperiksa() {
  return (
    <div className="badge periksa" role="status">
      <span className="periksa-ring" aria-hidden />
      <span>Sedang Diperiksa</span>
      <span className="periksa-dots" aria-hidden>
        <i />
        <i />
        <i />
      </span>
    </div>
  );
}

export function XrfPoints({ p, phase }: { p: Item['awal'] | null; phase: Phase }) {
  const need = XRF_POINTS[phase];
  const n = Math.max(need, p?.xrf.length ?? 0);
  return (
    <div style={{ textAlign: 'center' }}>
      <div className="points">
        {Array.from({ length: n }).map((_, i) => (
          <span key={i} style={{ display: 'contents' }}>
            {i > 0 && <span className="bar" />}
            <span className={`pt ${p && i < p.xrf.length ? 'done' : ''}`}>{i + 1}</span>
          </span>
        ))}
      </div>
      <div style={{ marginTop: 8, fontSize: 13 }}>
        {p && p.xrf.length
          ? p.xrf.map((x) => persen(x.au)).join(' · ')
          : 'Menunggu uji XRF dimulai'}
      </div>
    </div>
  );
}

/**
 * Print bar above a printable document (report, nota, letter). Opened with `?print=1` (from the CS
 * console "Cetak" buttons) it opens the print dialog by itself once the document is on screen.
 */
export function PrintBar({ label = 'Cetak / simpan PDF' }: { label?: string }) {
  const dalamBerkas = useContext(DalamBerkas); // the combined page has one print bar for all documents
  useEffect(() => {
    if (dalamBerkas || new URLSearchParams(location.search).get('print') !== '1') return;
    const t = setTimeout(() => window.print(), 600); // images (signatures, QR) load first
    return () => clearTimeout(t);
  }, []);
  if (dalamBerkas) return null;
  return (
    <div className="noprint printbar">
      <button className="btn gold" onClick={() => window.print()}>
        <span className="ms" aria-hidden>
          print
        </span>
        {label}
      </button>
    </div>
  );
}

/** Payout account check result (api.co.id): holder matched the KTP name, or not checked → verify by hand. */
/** Bank account check result. `compact` = short label for table cells (full text in the tooltip). */
export function RekeningBadge({ v, compact }: { v?: BankValidasi | null; compact?: boolean }) {
  if (!v) return null;
  if (compact)
    return v.status === 'cocok' ? (
      <span className="pill ok rek-badge" title={`Rekening cocok dengan KTP${v.namaBank ? ` · ${v.namaBank}` : ''}`}>✓ Cocok KTP</span>
    ) : (
      <span className="pill bad rek-badge" title={`Rekening belum dicek — pastikan nama pemilik sebelum transfer${v.alasan ? ` (${v.alasan})` : ''}`}>⚠ Belum dicek</span>
    );
  if (v.status === 'cocok')
    return (
      <span className="pill ok rek-badge" title={`Skor kecocokan nama ${v.score ?? '–'}/10`}>
        ✓ Rekening cocok dengan KTP{v.namaBank ? ` · ${v.namaBank}` : ''}
      </span>
    );
  return (
    <span className="pill bad rek-badge" title={v.alasan ?? ''}>
      ⚠ Rekening belum dicek — pastikan nama pemilik sebelum transfer
    </span>
  );
}

/**
 * The four check cards as one swipeable row, two cards per view: photo + scale first, then water
 * scale + XRF. Once the weight is set the row slides to cards 3–4 by itself (and back to 1–2 for the
 * next item); the customer / CS can always swipe or tap the dots. Used on the customer tablet and
 * the CS console, so both show the same two cards at a time.
 */
export function CheckSlider({ pageKey, weighed, children }: { pageKey: string; weighed: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const pages = 2;
  // page i starts at card i*2 (cards 1–2, cards 3–4), measured from the layout so 1-card phones work too
  const cardLeft = (el: HTMLDivElement, idx: number) => {
    const c = el.children[idx] as HTMLElement | undefined;
    const first = el.children[0] as HTMLElement | undefined;
    return c && first ? c.offsetLeft - first.offsetLeft : 0;
  };
  const goTo = (i: number, smooth = true) => {
    const el = ref.current;
    if (!el) return;
    el.scrollTo({ left: cardLeft(el, i * 2), behavior: smooth ? 'smooth' : 'auto' });
  };
  // auto-slide only when the step changes (new item, or weight just set) — never fights a manual swipe
  const target = weighed ? 1 : 0;
  const last = useRef<{ key: string; target: number } | null>(null);
  useEffect(() => {
    const prev = last.current;
    last.current = { key: pageKey, target };
    if (prev && prev.key === pageKey && prev.target === target) return;
    goTo(target, !!prev);
  }, [pageKey, target]);
  return (
    <div className="check-slider-wrap">
      <div
        ref={ref}
        className="grid3 grid4 check-slider"
        onScroll={(e) => {
          const el = e.currentTarget;
          setPage(el.scrollLeft >= cardLeft(el, 2) - el.clientWidth / 2 ? 1 : 0);
        }}
      >
        {children}
      </div>
      <div className="check-dots" role="tablist" aria-label="Kartu pemeriksaan">
        {Array.from({ length: pages }).map((_, i) => (
          <button key={i} type="button" role="tab" aria-selected={page === i} className={page === i ? 'on' : ''} onClick={() => goTo(i)}>
            {i === 0 ? 'Foto & timbangan' : 'XRF & timbangan air'}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Browser tab title while this page is open; back to the app name when leaving it (otherwise it stuck on the next page). */
export function useJudul(judul: string) {
  useEffect(() => {
    document.title = judul;
  }, [judul]);
  useEffect(
    () => () => {
      document.title = 'Raja Emas Indonesia';
    },
    [],
  );
}
