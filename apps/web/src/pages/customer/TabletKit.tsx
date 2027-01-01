// Customer tablet, Figma "Sistem Antrian Cabang" (Des 2026): numbered step bar under the header,
// the "Rincian pemeriksaan" table and the "Tahapan pemeriksaan" card with its camera panel.
import { useEffect, useState, type ReactNode } from 'react';
import {
  XRF_POINTS,
  XRF_SETELAH_BONGKAR,
  airSetelahBongkar,
  airDilewati,
  bongkarSetuju,
  perluBongkar,
  xrfSebelumBongkar,
  xrfSetelahBongkar,
  beratBersih,
  gram,
  hargaItem,
  itemSelesai,
  kodeLmItem,
  lmPakaiKode,
  LM_KADAR_KODE,
  itemBeres,
  kadarAcuan,
  karatAcuan,
  nilaiPhase,
  persen,
  phaseStarted,
  rupiah,
  wajibAir,
  type Item,
  type Phase,
  type TahapCek,
  type Transaction,
  kadarXrf1,
  komposisi,
  titikUtama,
  jenisAlur,
  LM_JENIS,
  tindakanLmRusak,
  xrfMin,
} from '@rajaemas/shared';
import type { useCounterLive } from '../../api';
import { CamPanel, rataXrf } from '../../components/ui';
import { AirReveal, ELEMENT_NAMES, XrfReveal } from '../../components/customer';

/** Labels of the numbered step bar per kind of transaction. */
export const LANGKAH = {
  jual: ['Pemeriksaan', 'Penawaran', 'Surat kepemilikan', 'Validasi', 'Surat persetujuan', 'Pembayaran', 'Selesai'],
  cek: ['Pemeriksaan', 'Hasil pemeriksaan'],
  beli: ['Pilih produk', 'Persetujuan', 'Pembayaran', 'Serah terima', 'Selesai'],
} as const;

/** Where the transaction is in the step bar (null: no bar, e.g. the welcome step). */
export function posisiLangkah(tx: Transaction, menandatangani: boolean): number | null {
  if (tx.status === 'batal' || tx.step === 'welcome') return null;
  if (tx.jenis === 'cek') return tx.status === 'dicek' ? 1 : 0;
  if (tx.jenis === 'beli') {
    const i = ['produk', 'persetujuan', 'pembayaran', 'tanda_terima', 'selesai'].indexOf(tx.step);
    return i < 0 ? null : tx.status === 'lunas' ? 4 : i;
  }
  if (tx.status === 'lunas' || tx.step === 'selesai') return 6;
  if (tx.step === 'headstore' || tx.step === 'pembayaran' || tx.status === 'menunggu_validasi' || tx.status === 'menunggu_pembayaran') return 5;
  if (tx.step === 'tinjau') return 4;
  if (tx.step === 'validasi') return 3;
  if (tx.step === 'persetujuan') return menandatangani || tx.approvedAt ? 2 : 1;
  return 0;
}

/** Numbered step bar. With onPilih (CS console), an earlier step that bisa() allows is a button back to it. */
export function StepBar({ labels, idx, bisa, onPilih }: { labels: readonly string[]; idx: number; bisa?: (i: number) => boolean; onPilih?: (i: number) => void }) {
  return (
    <ol className="tb-langkah" aria-label={`Langkah ${idx + 1} dari ${labels.length}: ${labels[idx]}`}>
      {labels.map((l, i) => {
        const isi = (
          <>
            <span className="tl-no">{i < idx ? <span className="ms" aria-hidden>check</span> : i + 1}</span>
            <span className="tl-label">{l}</span>
          </>
        );
        return (
          <li key={l} className={i < idx ? 'done' : i === idx ? 'now' : ''}>
            {onPilih && i < idx && bisa?.(i) ? (
              <button type="button" className="tl-kembali" title={`Kembali ke ${l}`} onClick={() => onPilih(i)}>
                {isi}
              </button>
            ) : (
              isi
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** Checkbox with the Figma look (purple square, label beside it). */
export function Centang({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="tb-centang">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

/** Label/value rows (Data Anda, Detail transaksi). */
export function Baris({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="tb-baris">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function statusItem(it: Item, phase: Phase, aktifId?: string | null) {
  const p = it[phase];
  if (itemBeres(it, phase)) return <span className="tb-st ok"><span className="ms" aria-hidden>check_circle</span>Selesai</span>;
  if (it.id === aktifId || phaseStarted(p)) return <span className="tb-st run"><span className="ms" aria-hidden>progress_activity</span>Diperiksa</span>;
  return <span className="tb-st wait"><span className="ms" aria-hidden>hourglass_top</span>Menunggu</span>;
}

/** "Rincian pemeriksaan": one row per item, total underneath (no prices for Cek Emas). */
export function RincianTabel({ tx, phase, aktifId }: { tx: Transaction; phase: Phase; aktifId?: string | null }) {
  const cek = tx.jenis === 'cek';
  if (!tx.items.length) return <p className="muted">Belum ada barang. Petugas sedang menyiapkan emas Anda.</p>;
  let berat = 0;
  let total = 0;
  const rows = tx.items.map((it) => {
    const p = phase === 'validasi' && phaseStarted(it.validasi) ? it.validasi : it.awal;
    const k = kadarAcuan(p);
    const h = k != null ? hargaItem(tx, it, p) : null;
    const nilai = nilaiPhase(tx, it, p);
    const bersih = p.berat != null ? beratBersih(p) : null;
    berat += bersih ?? 0;
    total += nilai ?? 0;
    // all elements of the measurement the kadar comes from, once the kadar is settled
    const unsur = k != null ? komposisi(titikUtama(p)?.elements) : [];
    const kolom = cek ? 10 : 12;
    return [
      <tr key={it.id} className={it.id === aktifId ? 'sel' : ''}>
        <td>{it.no}</td>
        <td className="tb-barang">
          <b>{it.nama || it.jenis}</b>
          <small>
            {it.jenis}
            {it.parts?.length ? ` · termasuk ${it.parts.map((pt) => pt.nama).join(', ')}` : ''}
          </small>
        </td>
        <td>{statusItem(it, phase, aktifId)}</td>
        <td className="num">{p.berat != null ? gram(p.berat) : '–'}</td>
        <td className="num">{p.berat != null ? gram(p.nonEmas ?? 0) : '–'}</td>
        <td className="num"><b>{bersih != null ? gram(bersih) : '–'}</b></td>
        <td className="num">{kadarXrf1(p) != null ? persen(kadarXrf1(p)) : '–'}</td>
        <td className="num">{rataXrf(xrfSetelahBongkar(p))}</td>
        <td className="num"><b>{k != null ? persen(k) : '–'}</b></td>
        <td>{h?.kelas ? <span className="karat">{h.kelas}</span> : '–'}</td>
        {!cek && <td className="num">{rupiah(h?.perGram)}</td>}
        {!cek && <td className="num"><b>{nilai != null ? rupiah(nilai) : '–'}</b></td>}
      </tr>,
      unsur.length > 0 && (
        <tr key={`${it.id}-unsur`} className={`tb-unsur ${it.id === aktifId ? 'sel' : ''}`}>
          <td />
          <td colSpan={kolom - 1}>
            <small>
              Kandungan:{' '}
              {unsur.map(([el, v], i) => (
                <span key={el}>
                  {i > 0 && ' · '}
                  {ELEMENT_NAMES[el] ?? el} ({el}) <b>{persen(v)}</b>
                </span>
              ))}
            </small>
          </td>
        </tr>
      ),
    ];
  });
  return (
    <div className="tb-rincian">
      <table className="items">
        <thead>
          <tr>
            <th>No</th>
            <th>Barang</th>
            <th>Status</th>
            <th className="num">Berat</th>
            <th className="num">Non-emas</th>
            <th className="num">Berat bersih</th>
            <th className="num">XRF 1</th>
            <th className="num">XRF 2</th>
            <th className="num">{cek ? 'Kadar' : 'Kadar harga'}</th>
            <th>Karat</th>
            {!cek && <th className="num">Harga/gr</th>}
            {!cek && <th className="num">Estimasi</th>}
          </tr>
        </thead>
        <tbody>{rows}</tbody>
        <tfoot>
          <tr>
            <td colSpan={5} className="num">Total</td>
            <td className="num"><b>{gram(berat)}</b></td>
            <td colSpan={cek ? 4 : 5} />
            {!cek && <td className="num"><b>{rupiah(total)}</b></td>}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

type Live = ReturnType<typeof useCounterLive>;

/** The scale's own number as it changes, for the customer (no officer instructions). */
function BeratLangsung({ live }: { live: Live }) {
  const r = live.weighing ? live.scale : live.scaleLive;
  return (
    <div className="badge">
      <small>{live.weighing ? (r?.stable ? '● STABIL' : '● MENIMBANG…') : r?.value != null ? '● TIMBANGAN' : 'Menunggu emas ditaruh'}</small>
      {r?.value != null && <b>{gram(r.value)}</b>}
    </div>
  );
}
type Tahap = 'foto' | 'timbang' | 'air' | 'xrf' | 'bongkar' | 'xrf2';
/** Console stage → stage on this tablet (LM checked by its code has its own screen; brand and condition have none). */
const DARI_KONSOL: Record<TahapCek, Tahap | null> = { merek: 'foto', foto: 'foto', berat: 'timbang', xrf: 'xrf', bongkar: 'bongkar', xrf2: 'xrf2', air: 'air', kode: null };

/**
 * "Tahapan pemeriksaan" of the item being checked. A logam mulia in a jual is checked by its code (serial number,
 * weight printed on the bar, photo of the code) instead of the scale, XRF and water scale.
 */
export function TahapanPemeriksaan(props: Parameters<typeof TahapanUji>[0]) {
  const { tx, item, phase } = props;
  if (phase === 'awal' ? lmPakaiKode(tx.jenis, item) || kodeLmItem(item) : kodeLmItem(item)) return <PeriksaKodeLm tx={tx} item={item} />;
  return <TahapanUji {...props} />;
}

/** Logam mulia in a jual: one stage, its code. */
function PeriksaKodeLm({ tx, item }: { tx: Transaction; item: Item }) {
  const p = item.awal;
  const a = p.acuan?.sumber === 'lm' ? p.acuan : null;
  return (
    <div className="tb-periksa">
      <section className="card tb-tahapan">
        <h2>
          Tahapan pemeriksaan
          {tx.items.length > 1 && <small>Barang {item.no} dari {tx.items.length}</small>}
        </h2>
        <ul>
          <li>
            <button type="button" className={`on ${a ? 'done' : ''}`}>
              <span className="tt-no">1</span>
              <span className="tt-label">Kode logam mulia</span>
              <span className={`tt-st ${a ? 'ok' : ''}`}>{a ? 'Selesai' : 'Berjalan'}</span>
              <span className="ms tt-cam" aria-hidden>photo_camera</span>
            </button>
          </li>
        </ul>
      </section>
      <section className="card tb-kamera">
        <div className="tb-kamera-isi">
          <div className="tb-bongkar">
            <h3>Logam mulia diperiksa lewat kodenya</h3>
            <p>Logam mulia tidak perlu diuji XRF atau ditimbang ulang: petugas mencatat nomor seri dan berat yang tertera, lalu memotret kodenya.</p>
            <div className="tb-tawar1">
              {a?.foto ? <img src={a.foto} alt="Foto kode logam mulia" /> : <div className="tb-tawar1-kosong">Foto kode belum ada</div>}
              <dl>
                <dt>Barang</dt>
                <dd>
                  {item.no}. {item.jenis}
                  {item.produkLm ? ` · ${item.produkLm}` : ''}
                </dd>
                <dt>Nomor seri</dt>
                <dd>{a ? <b>{a.serial}</b> : 'menunggu petugas'}</dd>
                <dt>Berat</dt>
                <dd>{a ? gram(p.berat) : '–'}</dd>
                <dt>Kadar</dt>
                <dd>{a ? <b>{persen(LM_KADAR_KODE)}</b> : '–'}</dd>
              </dl>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

/** "Tahapan pemeriksaan" (photo, scale, XRF, water scale) of the item being checked + the panel of one stage. */
function TahapanUji({
  tx,
  live,
  phase,
  item,
  onBongkar,
}: {
  tx: Transaction;
  live: Live;
  phase: Phase;
  item: Item;
  /** Jewellery after XRF 1: the customer's answer to taking the piece apart (false ends the transaction). */
  onBongkar?: (itemId: string, setuju: boolean) => void;
}) {
  const p = item[phase];
  const proc = live.xrfProcessing;
  const airJalan = live.airRun?.itemId === item.id && live.airRun.phase === phase;
  const wajib = wajibAir(jenisAlur(item));
  // jewellery, first check: XRF 1 → the customer agrees here to take it apart → XRF 2 → water scale
  const bongkar = perluBongkar(jenisAlur(item), phase);
  const xrfJalan = !!proc && proc.itemId === item.id;
  const xrfSelesai = (bongkar ? xrfSebelumBongkar(p).length : p.xrf.length) >= xrfMin(phase, jenisAlur(item));
  const airs = bongkar ? airSetelahBongkar(p) : (p.airs ?? []);
  // same order as before the redesign: the water scale always shows, after the XRF test
  const tahap: { key: Tahap; label: string; selesai: boolean; jalan: boolean; opsional?: boolean }[] = [
    { key: 'foto', label: 'Foto emas', selesai: !!p.foto, jalan: false },
    { key: 'timbang', label: 'Timbangan digital', selesai: p.berat != null && !live.weighing, jalan: live.weighing },
    { key: 'xrf', label: bongkar ? 'Uji XRF 1' : 'Uji kadar XRF', selesai: xrfSelesai && !(xrfJalan && !bongkarSetuju(p)), jalan: xrfJalan && !bongkarSetuju(p) },
    ...(bongkar
      ? [
          { key: 'bongkar' as const, label: item.jenis === LM_JENIS ? (item.lmMerek === 'tidak_dikenal' ? 'Persetujuan lepas kemasan & belah' : 'Persetujuan lepas kemasan') : 'Persetujuan bongkar', selesai: bongkarSetuju(p), jalan: false },
          { key: 'xrf2' as const, label: 'Uji XRF 2', selesai: xrfSetelahBongkar(p).length >= XRF_SETELAH_BONGKAR && !xrfJalan, jalan: xrfJalan && bongkarSetuju(p) },
        ]
      : []),
    { key: 'air', label: 'Timbangan air', selesai: (airs.length > 0 || airDilewati(p)) && !airJalan, jalan: airJalan, opsional: !wajib && !bongkar },
  ];
  const cari = (k: Tahap) => tahap.find((t) => t.key === k);
  // the stage running now, else the first one not finished (an optional water test does not hold it), else the last one
  // a water-scale result CS just saved shows right away
  const airBaru = !airJalan && airs.some((a) => Date.now() - new Date(a.at).getTime() < 120_000);
  // XRF 1 done and the customer has not answered yet: the question stays in front until they do
  const tanya = bongkar && xrfSelesai && !p.bongkar && !xrfJalan ? cari('bongkar') : undefined;
  // CS opened a stage: a finished stage stays here until CS opens the next one; only a test running now goes before it.
  const rekam = tx.tahapTablet?.itemId === item.id && tx.tahapTablet.phase === phase ? tx.tahapTablet.tahap : null;
  const dibuka = rekam ? cari(DARI_KONSOL[rekam] as Tahap) : undefined;
  const otomatis = ((dibuka && (tahap.find((t) => t.jalan) ?? dibuka)) ?? tanya ?? tahap.find((t) => t.jalan) ?? (airBaru ? cari('air') : undefined) ?? tahap.find((t) => !t.selesai && !t.opsional) ?? tahap.find((t) => t.selesai && t.key === 'air') ?? cari('xrf')!).key;
  const [pilih, setPilih] = useState<Tahap | null>(null);
  useEffect(() => setPilih(null), [otomatis, item.id]); // a new stage starts: follow it again
  const aktif = pilih ?? otomatis;
  const label = tahap.find((t) => t.key === aktif)?.label ?? '';
  // The one camera on screen now (none once a stored photo shows instead): the server sends only its pictures.
  const kamera =
    aktif === 'foto' ? (p.foto ? null : 'baki') : aktif === 'timbang' ? (p.berat != null && !live.weighing && p.beratFoto ? null : 'timbangan') : aktif === 'air' ? 'air' : null;
  const { lihat } = live;
  useEffect(() => {
    lihat(kamera ? [kamera] : []);
    return () => lihat([]);
  }, [lihat, kamera]);
  return (
    <div className="tb-periksa">
      <section className="card tb-tahapan">
        <h2>
          Tahapan pemeriksaan
          {tx.items.length > 1 && <small>Barang {item.no} dari {tx.items.length}</small>}
        </h2>
        <ul>
          {tahap.map((t, i) => (
            <li key={t.key}>
              <button type="button" className={`${t.key === aktif ? 'on' : ''} ${t.selesai ? 'done' : ''}`} onClick={() => setPilih(t.key)}>
                <span className="tt-no">{i + 1}</span>
                <span className="tt-label">{t.label}</span>
                <span className={`tt-st ${t.selesai ? 'ok' : ''}`}>{t.key === 'air' && t.selesai && !airs.length ? 'Dilewati' : t.selesai ? 'Selesai' : t.jalan || t.key === otomatis ? 'Berjalan' : t.opsional ? 'Bila diperlukan' : 'Belum dimulai'}</span>
                <span className="ms tt-cam" aria-hidden>photo_camera</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section className="card tb-kamera">
        <div className="tb-kamera-isi">
          {aktif !== 'bongkar' && (
            <span className="tb-langsung">
              <i />
              Langsung · {label}
            </span>
          )}
          {aktif === 'foto' && <CamPanel src={p.foto ?? live.frames.baki} live={p.foto ? undefined : { feed: live.feed, cam: 'baki' }} empty="Menunggu foto emas" />}
          {/* the scale is shown live from its camera, as on the CS console; only the water scale is an animation */}
          {aktif === 'timbang' &&
            (p.berat != null && !live.weighing ? (
              <CamPanel src={p.beratFoto ?? live.frames.timbangan} live={p.beratFoto ? undefined : { feed: live.feed, cam: 'timbangan' }} empty="Kamera timbangan">
                <div className="badge">
                  <b>{gram(p.berat)}</b>
                </div>
              </CamPanel>
            ) : (
              <CamPanel src={live.frames.timbangan} live={{ feed: live.feed, cam: 'timbangan' }} empty="Menunggu gambar kamera timbangan">
                <BeratLangsung live={live} />
              </CamPanel>
            ))}
          {aktif === 'air' && (
            <AirReveal cek={tx.jenis === 'cek'} item={item} phase={phase} live={live.airLive} feed={live.frames.air ? live.feed : undefined} running={airJalan} since={live.airRun?.startedAt} />
          )}
          {aktif === 'bongkar' && <TanyaBongkar tx={tx} item={item} siap={xrfSelesai && (!dibuka || tahap.indexOf(dibuka) >= tahap.findIndex((t) => t.key === 'bongkar'))} onJawab={onBongkar} />}
          {(aktif === 'xrf' || aktif === 'xrf2') && <XrfReveal cek={tx.jenis === 'cek'} item={item} phase={phase} tahap={aktif === 'xrf2' ? 2 : 1} processing={!!proc && proc.itemId === item.id} since={proc?.itemId === item.id ? proc.startedAt : undefined} />}
        </div>
      </section>
    </div>
  );
}

/**
 * Jewellery after XRF 1: may the piece be taken apart for the second XRF test and the water scale? "Tidak" ends the
 * transaction (it is recorded as tidak jadi), so the customer confirms that first.
 */
function TanyaBongkar({ tx, item, siap, onJawab }: { tx: Transaction; item: Item; siap: boolean; onJawab?: (itemId: string, setuju: boolean) => void }) {
  const [tanyaTolak, setTanyaTolak] = useState(false);
  const p = item.awal;
  const b = p.bongkar;
  // other items stay in the transaction: refusing gives back only this one
  const lain = tx.items.length - 1;
  // a damaged logam mulia follows the jewellery flow too
  // a damaged logam mulia is taken out of its packaging (an unknown brand is split open too) instead of taken apart
  const lm = item.jenis === LM_JENIS;
  const barang = lm ? 'logam mulia' : 'perhiasan';
  const aksi = lm ? tindakanLmRusak(item.lmMerek) : 'dibongkar';
  if (b?.status === 'setuju') return <div className="tb-bongkar"><p><b>✓ Anda menyetujui {barang} ini {aksi}.</b> Petugas melanjutkan uji XRF tahap 2 dan timbangan air.</p></div>;
  if (!siap) return <div className="tb-bongkar"><p>Setelah uji XRF tahap 1 selesai, kami tampilkan penawaran harga sementara dan meminta persetujuan Anda agar {barang} ini {aksi}.</p></div>;
  // XRF stage 1: a provisional offer from the photo, the weight and the kadar CS settled on (never each point's reading)
  const k = kadarAcuan(p);
  const kr = karatAcuan(p);
  const nilai = tx.jenis === 'cek' ? null : nilaiPhase(tx, item, p);
  return (
    <div className="tb-bongkar">
      <h3>Penawaran harga sementara · XRF tahap 1</h3>
      <div className="tb-tawar1">
        {p.foto ? <img src={p.foto} alt={`Foto ${item.nama || `barang ${item.no}`}`} /> : <div className="tb-tawar1-kosong">Foto belum ada</div>}
        <dl>
          <dt>Barang</dt>
          <dd>
            {item.no}. {item.jenis}
            {item.nama ? `, ${item.nama}` : ''}
          </dd>
          <dt>Berat</dt>
          <dd>
            {gram(p.berat)}
            {p.nonEmas > 0 ? ` · bersih ${gram(beratBersih(p))}` : ''}
          </dd>
          <dt>Kadar</dt>
          <dd>
            <b>{persen(k)}</b> {kr != null && <span className="karat">{kr}K</span>}
          </dd>
          {nilai != null && (
            <>
              <dt>Perkiraan harga</dt>
              <dd>
                <b className="tb-tawar1-harga">{rupiah(nilai)}</b>
              </dd>
            </>
          )}
        </dl>
      </div>
      <p>
        Jika Anda setuju, {barang} akan <b>{aksi}</b>{lm ? ' dan difoto oleh petugas,' : ''} untuk uji XRF tahap 2 lalu ditimbang dengan timbangan air agar kadarnya terukur akurat.
        Setelah {aksi}, <b>kadar mungkin akan turun dan harga akan menyesuaikan</b> hasil uji tahap 2.
      </p>
      {tanyaTolak ? (
        <>
          <p className="tb-bongkar-peringatan">
            {lain
              ? `Tanpa ${aksi}, barang ${item.no} tidak dapat diperiksa lebih lanjut dan dikembalikan kepada Anda. Pemeriksaan ${lain} barang lainnya tetap dilanjutkan. Yakin tidak bersedia?`
              : `Tanpa ${aksi}, pemeriksaan tidak dapat dilanjutkan dan transaksi ini dibatalkan (tidak jadi). Yakin tidak bersedia?`}
          </p>
          <div className="tb-bongkar-tombol">
            <button type="button" className="btn ghost" onClick={() => setTanyaTolak(false)}>Kembali</button>
            <button type="button" className="btn danger" onClick={() => onJawab?.(item.id, false)}>
              {lain ? `Ya, kembalikan barang ${item.no}` : 'Ya, batalkan transaksi'}
            </button>
          </div>
        </>
      ) : (
        <div className="tb-bongkar-tombol">
          <button type="button" className="btn ghost" onClick={() => setTanyaTolak(true)}>Tidak bersedia</button>
          <button type="button" className="btn gold" onClick={() => onJawab?.(item.id, true)}>Setuju, lanjut tahap 2</button>
        </div>
      )}
    </div>
  );
}
