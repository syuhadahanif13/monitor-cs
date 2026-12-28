// CS console for a purchase (jenis 'beli'): the customer buys gold bars, LM Raja Emas or another brand.
// Prices come from the list frozen in the transaction, or are typed for a brand that is not on it; one row
// per bar, each with its serial number (unique per brand across all sales). Payment: cash or bank transfer.
import { useEffect, useRef, useState } from 'react';
import BuktiBagianList, { DaftarPembayaran } from '../../components/BuktiBagian';
import { BRAND_LAIN, LM_RAJA_EMAS, PO_TAHAP_LABEL, beliPerluFinance, poTahap, tanggalPanjang, METODE_BAYAR_LABEL, METODE_BELI_CS, cekRencanaSplit, SPLIT_BILL_MAKS, SPLIT_BILL_MIN, bolehSplitBill, STATUS_LABEL, buktiRekeningKurang, gramasi, kurangSerial, rincianBayar, rupiah, terbilang, totalTx, type BeliItem, type MetodeBayar, type ProdukLm, type RekeningBeli as Rek, type Transaction } from '@rajaemas/shared';
import { api } from '../../api';
import TidakJadi from '../../components/TidakJadi';
import { TtdCs } from '../../components/TtdCs';
import RekeningBeli from '../../components/RekeningBeli';

type Run = (fn: () => Promise<unknown>, ok?: string) => void;

const fileToDataUrl = (f: File) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = rej;
    r.readAsDataURL(f);
  });

const LAINNYA = '__lainnya';

/** "1.234.567" ← digits only */
const ribuan = (v: string) => (v ? Number(v).toLocaleString('id-ID') : '');

/**
 * Adds bars: jenis emas, gramasi, price. Products on the price list fill the price themselves;
 * for another brand (Antam, UBS, …) CS types gramasi and price per bar.
 */
function TambahKeping({ tx, run }: { tx: Transaction; run: Run }) {
  const produk = tx.hargaJual?.produk ?? [];
  const jenisOf = (p: ProdukLm) => p.jenis ?? LM_RAJA_EMAS;
  const daftar = [...new Set(produk.map(jenisOf))];
  const [jenis, setJenis] = useState(daftar[0] ?? BRAND_LAIN[0]);
  const [brand, setBrand] = useState('');
  const pilihan = produk.filter((p) => jenisOf(p) === jenis);
  const [sku, setSku] = useState(pilihan.find((p) => p.berat === 1)?.sku ?? pilihan[0]?.sku ?? '');
  const [berat, setBerat] = useState('');
  const [harga, setHarga] = useState('');
  const [jumlah, setJumlah] = useState('1');
  const [tanpaSerial, setTanpaSerial] = useState(false);

  const p = pilihan.find((x) => x.sku === sku);
  const manual = !pilihan.length;
  const g = manual ? Number(berat.replace(',', '.')) || 0 : (p?.berat ?? 0);
  const rp = manual ? Number(harga) || 0 : (p?.harga ?? 0);
  const n = Math.max(0, Math.min(50, Math.floor(Number(jumlah) || 0)));
  const namaJenis = jenis === LAINNYA ? brand.trim() : jenis;
  const siap = n > 0 && g > 0 && rp > 0 && namaJenis.length >= 2;

  const gantiJenis = (v: string) => {
    setJenis(v);
    const list = produk.filter((x) => jenisOf(x) === v);
    setSku(list.find((x) => x.berat === 1)?.sku ?? list[0]?.sku ?? '');
    if (list.length) setTanpaSerial(false);
  };
  const tambah = () =>
    run(
      async () => {
        await api(`/api/tx/${tx.id}/beli`, { body: manual ? { jenis: namaJenis, berat: g, harga: rp, jumlah: n, tanpaSerial } : { sku, jumlah: n } });
        setBerat('');
        setHarga('');
        setJumlah('1');
      },
      `${n} keping ditambahkan${tanpaSerial ? '' : ' — isi nomor serinya'}`,
    );

  return (
    <form
      className="body beli-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (siap) tambah();
      }}
    >
      <div>
        <label className="f" htmlFor="beli-jenis">Jenis emas</label>
        <select id="beli-jenis" className="in" value={jenis} onChange={(e) => gantiJenis(e.target.value)}>
          <optgroup label="Harga dari daftar">
            {daftar.map((j) => (
              <option key={j} value={j}>
                {j}
              </option>
            ))}
          </optgroup>
          <optgroup label="Brand lain (harga diketik)">
            {BRAND_LAIN.filter((b) => !daftar.includes(b)).map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
            <option value={LAINNYA}>Lainnya…</option>
          </optgroup>
        </select>
        {jenis === LAINNYA && (
          <input className="in" style={{ marginTop: 8 }} aria-label="Nama brand" placeholder="Nama brand / jenis emas" maxLength={40} value={brand} onChange={(e) => setBrand(e.target.value)} autoFocus />
        )}
      </div>
      <div>
        <label className="f" htmlFor="beli-gramasi">Gramasi{manual ? ' (gram)' : ''}</label>
        {manual ? (
          <input id="beli-gramasi" className="in" inputMode="decimal" placeholder="mis. 5 atau 0,5" value={berat} onChange={(e) => setBerat(e.target.value.replace(/[^\d.,]/g, ''))} />
        ) : (
          <select id="beli-gramasi" className="in" value={sku} onChange={(e) => setSku(e.target.value)}>
            {pilihan.map((x) => (
              <option key={x.sku} value={x.sku}>
                {/* design series: several products with the same weight */}
                {pilihan.some((y) => y !== x && y.berat === x.berat) ? x.nama.replace(`${jenis} `, '') : gramasi(x.berat)}
                {pilihan.some((y) => y !== x && y.nama === x.nama) ? ` · ${x.sku}` : ''}
              </option>
            ))}
          </select>
        )}
      </div>
      <div>
        <label className="f" htmlFor="beli-harga">Harga per keping (Rp)</label>
        <input
          id="beli-harga"
          className="in"
          inputMode="numeric"
          placeholder="mis. 12.500.000"
          readOnly={!manual}
          value={manual ? ribuan(harga) : rp.toLocaleString('id-ID')}
          onChange={(e) => setHarga(e.target.value.replace(/\D/g, '').slice(0, 13))}
        />
        <div className="muted hint">{g > 0 && rp > 0 ? `${rupiah(Math.round(rp / g))}/gram` : manual ? 'Harga jual sesuai brand' : ''}</div>
      </div>
      <div>
        <label className="f" htmlFor="beli-jumlah">Keping</label>
        <input id="beli-jumlah" className="in" inputMode="numeric" value={jumlah} onChange={(e) => setJumlah(e.target.value.replace(/\D/g, '').slice(0, 2))} />
      </div>
      <div className="aksi">
        {manual && (
          <label>
            <input type="checkbox" checked={tanpaSerial} onChange={(e) => setTanpaSerial(e.target.checked)} />
            Tidak ada nomor seri
          </label>
        )}
        <span>
          Jumlah: <b>{rupiah(rp * n)}</b>
        </span>
        <button className="btn gold" disabled={!siap}>
          + Tambah
        </button>
      </div>
    </form>
  );
}

/** Bars the customer buys, with serial numbers (steps welcome / produk). */
export function BeliItems({ tx, run }: { tx: Transaction; run: Run }) {
  const editable = tx.status === 'aktif' && (tx.step === 'welcome' || tx.step === 'produk');
  const kurang = tx.beli.filter(kurangSerial).length;

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <header>
        Emas dibeli · {tx.beli.length} keping
        <small>
          daftar harga dikunci{' '}
          {tx.hargaJual && new Date(tx.hargaJual.diambil).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}
        </small>
      </header>
      {editable && <PoSetel tx={tx} run={run} />}
      {editable && <TambahKeping tx={tx} run={run} />}
      {!tx.beli.length ? (
        <div className="body muted">Belum ada emas. Pilih jenis emas, gramasi, dan jumlah keping, lalu isi nomor seri tiap keping.</div>
      ) : (
        <table className="items stackable">
          <thead>
            <tr>
              <th>No</th>
              <th>Jenis emas</th>
              <th className="num">Gramasi</th>
              <th>Nomor seri</th>
              <th className="num">Harga</th>
              {editable && <th />}
            </tr>
          </thead>
          <tbody>
            {tx.beli.map((b) => (
              <tr key={b.id}>
                <td data-label="No">{b.no}</td>
                <td data-label="Jenis emas" className="m-title">
                  <b>{b.jenis}</b>
                  <div className="muted" style={{ fontSize: 12 }}>{b.sku ? `${b.nama} · ${b.sku}` : 'harga diketik CS'}</div>
                </td>
                <td className="num" data-label="Gramasi">
                  {gramasi(b.berat)}
                </td>
                <td data-label="Nomor seri">
                  {b.tanpaSerial ? (
                    <span className="muted">tanpa nomor seri</span>
                  ) : tx.po && !b.serial ? (
                    <span className="muted">diisi saat barang diambil</span>
                  ) : editable ? (
                    <SerialInput b={b} run={run} />
                  ) : (
                    <b style={{ letterSpacing: 1 }}>{b.serial}</b>
                  )}
                </td>
                <td className="num" data-label="Harga">
                  <b>{rupiah(b.harga)}</b>
                </td>
                {editable && (
                  <td>
                    <button className="btn ghost sm" title="Hapus keping" onClick={() => run(() => api(`/api/beli/${b.id}`, { method: 'DELETE' }))}>
                      Hapus
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="body row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        {tx.po ? (
          <span className={tx.po.estimasi ? 'pill live' : 'pill bad'}>
            PO · {tx.po.estimasi ? `perkiraan tiba ${tanggalPanjang(tx.po.estimasi)}` : 'isi perkiraan tiba'} · nomor seri diisi saat diambil
          </span>
        ) : (
          <span className={kurang ? 'pill bad' : tx.beli.length ? 'pill ok' : 'pill wait'}>
            {kurang ? `${kurang} keping belum ada nomor seri` : tx.beli.length ? '✓ Nomor seri lengkap' : 'Belum ada keping'}
          </span>
        )}
        <span>
          Total: <b style={{ fontSize: 20 }}>{rupiah(totalTx(tx, 'final'))}</b>
        </span>
      </div>
    </div>
  );
}

/** Today (device clock, WIB counters) as YYYY-MM-DD, for the date field's minimum. */
const hariIni = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * PO (pre-order): the bars the customer wants are not in the store. Paid in full now at today's locked price, picked up
 * at this store when the Head Store marks them arrived; serial numbers are entered then. Set before the customer signs.
 */
function PoSetel({ tx, run }: { tx: Transaction; run: Run }) {
  const po = !!tx.po;
  const [tgl, setTgl] = useState(tx.po?.estimasi ?? '');
  useEffect(() => setTgl(tx.po?.estimasi ?? ''), [tx.po?.estimasi]);
  const ubah = (aktif: boolean) => {
    if (aktif && tx.beli.some((b) => b.serial) && !confirm('Nomor seri yang sudah diisi akan dihapus — nomor seri PO diisi saat barang diambil. Lanjutkan?')) return;
    run(() => api(`/api/tx/${tx.id}/po`, { body: { po: aktif } }), aktif ? 'Dicatat sebagai PO (pre-order)' : 'Bukan PO lagi');
  };
  return (
    <div className={`body po-setel${po ? ' aktif' : ''}`}>
      <label className="po-setel-cek">
        <input type="checkbox" checked={po} onChange={(e) => ubah(e.target.checked)} />
        <span>
          <b>PO (pre-order)</b> — barang belum ada di store. Pelanggan melunasi sekarang (harga dikunci, tidak bisa dibatalkan) dan mengambilnya di store ini
          setelah barang tiba.
        </span>
      </label>
      {po && (
        <label className="po-setel-tgl">
          Perkiraan tiba
          <input
            type="date"
            className="in"
            min={hariIni()}
            value={tgl}
            onChange={(e) => {
              setTgl(e.target.value);
              if (e.target.value) run(() => api(`/api/tx/${tx.id}/po`, { body: { po: true, estimasi: e.target.value } }), 'Perkiraan tiba disimpan');
            }}
          />
        </label>
      )}
    </div>
  );
}

type PoBaris = { id: string; no: string; nama: string; hp: string; total: number; estimasi: string | null; tahap: string; di_counter: string | null; keping: { nama: string }[] };

/** Idle counter: orders of this store whose bars arrived — the customer came back, the pickup starts here. */
export function AmbilPo({ counterId, run }: { counterId: string; run: Run }) {
  const [rows, setRows] = useState<PoBaris[] | null>(null);
  const [buka, setBuka] = useState(false);
  const [cari, setCari] = useState('');
  useEffect(() => {
    let hidup = true;
    const muat = () => api<{ rows: PoBaris[] }>('/api/po?tahap=tiba').then((r) => hidup && setRows(r.rows)).catch(() => {});
    void muat();
    const t = setInterval(muat, 30_000);
    return () => {
      hidup = false;
      clearInterval(t);
    };
  }, []);
  if (!rows?.length) return null;
  const c = cari.trim().toLowerCase();
  const tampil = rows.filter((r) => !c || r.no.toLowerCase().includes(c) || r.nama.toLowerCase().includes(c) || r.hp.includes(c));
  return (
    <div className="card po-ambil" style={{ marginBottom: 16 }}>
      <header>
        <span>
          <span className="ms" aria-hidden>
            inventory_2
          </span>{' '}
          PO siap diambil · {rows.length}
        </span>
        <button className="btn ghost sm" onClick={() => setBuka((v) => !v)}>
          {buka ? 'Tutup' : 'Ambil PO'}
        </button>
      </header>
      {buka && (
        <div className="body">
          <input className="in" placeholder="Cari no. transaksi / nama / HP" value={cari} onChange={(e) => setCari(e.target.value)} style={{ marginBottom: 8, width: '100%' }} />
          <ul className="po-ambil-list">
            {tampil.map((r) => (
              <li key={r.id}>
                <div>
                  <b>{r.nama}</b> · {r.no}
                  <small className="muted">
                    {r.keping.length} keping · {rupiah(r.total)}
                    {r.di_counter ? ` · sedang di ${r.di_counter}` : ''}
                  </small>
                </div>
                <button
                  className="btn gold sm"
                  onClick={() => {
                    if (!confirm(`Mulai pengambilan PO ${r.no} atas nama ${r.nama} di counter ini? Pastikan identitas pengambil sama dengan pemesan.`)) return;
                    run(() => api(`/api/counters/${counterId}/po-ambil`, { body: { id: r.id } }), 'Pengambilan PO dimulai — isi nomor seri setiap keping');
                  }}
                >
                  Ambil di sini
                </button>
              </li>
            ))}
            {!tampil.length && <li className="muted">Tidak ada PO yang cocok.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Serial number field: saved on blur / Enter; the server rejects a serial already sold. */
function SerialInput({ b, run }: { b: BeliItem; run: Run }) {
  const [v, setV] = useState(b.serial ?? '');
  useEffect(() => setV(b.serial ?? ''), [b.serial]);
  const save = () => {
    if (v.trim().toUpperCase() === (b.serial ?? '')) return;
    run(() => api(`/api/beli/${b.id}`, { method: 'PATCH', body: { serial: v } }), 'Nomor seri disimpan');
  };
  return (
    <input
      className="in"
      style={{ minWidth: 170, textTransform: 'uppercase', letterSpacing: 1, borderColor: b.serial ? undefined : 'var(--bad, #c0392b)' }}
      placeholder="Ketik / scan nomor seri"
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          save();
          // next serial field (barcode scanners end with Enter)
          const all = [...document.querySelectorAll<HTMLInputElement>('input[placeholder="Ketik / scan nomor seri"]')];
          all[all.indexOf(e.currentTarget) + 1]?.focus();
        }
      }}
    />
  );
}

/** After the customer signed: record the payment (cash / transfer), then wait for the handover signature. */
export function BeliDone({ tx, run, close }: { tx: Transaction; run: Run; close: () => void }) {
  const total = totalTx(tx, 'final');
  const menungguFinance = tx.status === 'menunggu_pembayaran' && !!tx.masuk?.diajukanAt;
  // PO paid, the bars not in the store yet (picked up later); and paid in cash: no Finance, the Head Store only
  const poMenunggu = !!tx.po && tx.status === 'dibayar' && tx.step === 'selesai';
  const tanpaFinance = !beliPerluFinance(tx.pembayaran);
  const [batal, setBatal] = useState(false);
  const [metode, setMetode] = useState<MetodeBayar>(tx.pembayaran?.metode ?? 'tunai');
  const [diterima, setDiterima] = useState('');
  const [bukti, setBukti] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // LM Raja Emas and other brands in one nota: the buyer transfers to two company accounts, one proof each
  const [buktiRek, setBuktiRek] = useState<Partial<Record<Rek['untuk'], string>>>({});
  const perRekening = (tx.rekeningBeli?.length ?? 0) > 1 && metode !== 'tunai';
  const kurangRek = buktiRekeningKurang(tx.rekeningBeli ?? [], metode, buktiRek);
  const [foto, setFoto] = useState<string | null>(null);
  const fotoRef = useRef<HTMLInputElement>(null);
  const uang = Number(diterima.replace(/\D/g, '')) || 0;
  // split payment: the cash part typed by the CS; the transfer is the rest
  const [tunaiBagian, setTunaiBagian] = useState('');
  const bagianTunai = Number(tunaiBagian) || 0;
  const transferBagian = bagianTunai > 0 && bagianTunai < total ? total - bagianTunai : 0;
  const harusTunai = metode === 'tunai' ? total : metode === 'campuran' ? bagianTunai : 0;
  const rinci = rincianBayar(tx.pembayaran, total);
  const kembalian = tx.pembayaran?.diterima && rinci.tunai > 0 && tx.pembayaran.diterima > rinci.tunai ? tx.pembayaran.diterima - rinci.tunai : 0;
  const rincianTeks =
    tx.pembayaran?.metode === 'bagi' && tx.pembayaran.bagian?.length
      ? ` (${tx.pembayaran.bagian.map((b) => `${b.cara} ${rupiah(b.jumlah)}`).join(' + ')})`
      : tx.pembayaran?.metode === 'campuran' && tx.pembayaran.tunai != null
        ? ` (tunai ${rupiah(rinci.tunai)} + transfer ${rupiah(rinci.transfer)})`
        : '';
  // Split recorded here (older transactions without a plan from Persetujuan): each payment with its own proof
  const splitBill = bolehSplitBill(tx.beli);
  const [bagian, setBagian] = useState<Bagian[]>([
    { cara: 'transfer', jumlah: '', bukti: null },
    { cara: 'transfer', jumlah: '', bukti: null },
  ]);
  const jumlahBagian = bagian.reduce((s, b) => s + (Number(b.jumlah) || 0), 0);
  const tunaiBagianSplit = bagian.filter((b) => b.cara === 'tunai').reduce((s, b) => s + (Number(b.jumlah) || 0), 0);
  const bagianLengkap =
    bagian.length >= 2 &&
    jumlahBagian === total &&
    bagian.every((b) => (Number(b.jumlah) || 0) >= SPLIT_BILL_MIN && (b.bukti || (b.cara === 'tunai' && tx.demo)));
  const tidakJadi = batal && (
    <TidakJadi
      jenis={tx.jenis}
      petugas
      onClose={() => setBatal(false)}
      onSubmit={(body) => {
        setBatal(false);
        run(() => api(`/api/tx/${tx.id}/cancel`, { body }), 'Transaksi dibatalkan');
      }}
    />
  );

  // Split planned by CS at Persetujuan: the proofs per payment (Figma "Terima pembayaran dari pelanggan")
  if (tx.status === 'menunggu_pembayaran' && tx.pembayaran?.metode === 'bagi' && tx.pembayaran.bagian?.length)
    return (
      <>
        <BayarSplit tx={tx} run={run} onBatal={() => setBatal(true)} />
        {tidakJadi}
      </>
    );

  return (
    <div className="row" style={{ flexWrap: 'wrap' }}>
      <div className="total-card grow" style={{ minWidth: 300 }}>
        <div className="eyebrow">Dibayar oleh {tx.customer.nama}</div>
        <div className="big">{rupiah(total)}</div>
        <div style={{ fontSize: 13, opacity: 0.85 }}>{terbilang(total)} rupiah</div>
        <div style={{ marginTop: 12, fontSize: 13, opacity: 0.85 }}>
          {tx.beli.length} keping · {tx.no}
          {tx.pembayaran && ` · ${METODE_BAYAR_LABEL[tx.pembayaran.metode]}`}
        </div>
        <ol style={{ margin: '10px 0 0', paddingLeft: 18, fontSize: 13 }}>
          {tx.beli.map((b) => (
            <li key={b.id}>
              {b.nama} · <b>{b.serial ?? (tx.po && !b.tanpaSerial ? 'nomor seri saat diambil' : 'tanpa nomor seri')}</b>
            </li>
          ))}
        </ol>
      </div>

      <div className="card grow" style={{ minWidth: 320 }}>
        <header>
          {tx.status === 'menunggu_pembayaran' && (tx.po ? 'Pembayaran PO' : 'Pembayaran')}
          {tx.status === 'dibayar' && (poMenunggu ? 'PO tercatat' : tx.po ? 'Pengambilan PO' : 'Serah terima')}
          {tx.status === 'lunas' && 'Selesai'}
          <span className={`pill ${tx.status === 'lunas' ? 'ok' : 'live'}`}>
            {poMenunggu
              ? PO_TAHAP_LABEL[poTahap(tx)]
              : tx.status === 'dibayar'
                ? 'Menunggu serah terima'
                : menungguFinance
                  ? tx.headStore
                    ? 'Menunggu verifikasi Finance'
                    : 'Menunggu validasi Head Store'
                  : STATUS_LABEL[tx.status]}
          </span>
        </header>
        <div className="body">
          {menungguFinance && (
            <div className="beli-finance" role="status">
              <span className="ms" aria-hidden>
                hourglass_top
              </span>
              <div>
                <b>
                  {tanpaFinance
                    ? 'Menunggu Head Store memvalidasi pembayaran tunai'
                    : tx.headStore
                      ? 'Menunggu Finance memastikan uang sudah masuk'
                      : 'Menunggu Head Store memvalidasi, lalu Finance memastikan uang masuk'}
                </b>
                <p>
                  Pembayaran {tx.pembayaran ? METODE_BAYAR_LABEL[tx.pembayaran.metode].toLowerCase() : ''} {rupiah(total)}
                  {rincianTeks} dicatat
                  {tx.masuk?.diajukanOleh ? ` oleh ${tx.masuk.diajukanOleh}` : ''} pukul{' '}
                  {new Date(tx.masuk!.diajukanAt!).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}
                  {kembalian ? ` · kembalian ${rupiah(kembalian)}` : ''}.{' '}
                  {tx.po ? (
                    <>PO tercatat lunas begitu {tanpaFinance ? 'Head Store memvalidasinya' : 'Head Store dan Finance memverifikasinya'}; bukti pemesanan tampil di tablet pembeli dan dikirim ke WhatsApp.</>
                  ) : (
                    <>
                      <b>Jangan serahkan logam mulia dulu</b> — halaman ini dan tablet pembeli berlanjut ke serah terima begitu{' '}
                      {tanpaFinance ? 'Head Store memvalidasinya' : 'Head Store dan Finance memverifikasinya'}.
                    </>
                  )}
                </p>
                {tx.buktiBagian?.length ? (
                  <BuktiBagianList bagian={tx.buktiBagian} no={tx.no} />
                ) : tx.buktiRekening?.length ? (
                  tx.buktiRekening.map((r, i) => (
                    <span key={r.untuk}>
                      {i > 0 && ' · '}
                      {r.url && (
                        <a href={r.url} target="_blank" rel="noreferrer">
                          Bukti transfer {r.untuk === 'lm_rei' ? 'LM Raja Emas' : 'LM brand lain'} ({r.bank} {r.norek})
                        </a>
                      )}
                    </span>
                  ))
                ) : (
                  tx.paidProofUrl && (
                    <a href={tx.paidProofUrl} target="_blank" rel="noreferrer">
                      {tx.pembayaran?.metode === 'tunai' ? 'Lihat foto uang tunai' : 'Lihat bukti transfer'}
                    </a>
                  )
                )}
                {tx.pembayaran?.metode === 'campuran' && tx.paidProof2Url && (
                  <>
                    {' · '}
                    <a href={tx.paidProof2Url} target="_blank" rel="noreferrer">
                      Lihat foto uang tunai
                    </a>
                  </>
                )}
              </div>
            </div>
          )}
          {tx.status === 'menunggu_pembayaran' && !menungguFinance && (
            <>
              {tx.masuk?.ditolak && (
                <div className="beli-ditolak" role="alert">
                  <span className="ms" aria-hidden>
                    error
                  </span>
                  <div>
                    <b>Finance: pembayaran belum masuk</b>
                    <p>
                      “{tx.masuk.ditolak.alasan}”{tx.masuk.ditolak.oleh ? ` — ${tx.masuk.ditolak.oleh}` : ''}. Pastikan pembayarannya, lalu catat lagi; atau batalkan bila
                      pembeli tidak jadi.
                    </p>
                  </div>
                </div>
              )}
              <p style={{ marginTop: 0 }}>
                Metode pembayaran: <b>{tx.pembayaran ? METODE_BAYAR_LABEL[tx.pembayaran.metode] : '–'}</b>. Terima pembayaran <b>{rupiah(total)}</b>, lalu catat
                di sini. {tanpaFinance ? 'Head Store memvalidasi pembayaran tunai' : 'Head Store dan Finance memastikan uangnya sudah masuk'}; setelah itu serahkan emasnya — pembeli
                menandatangani serah terima di tablet.
              </p>
              {/* chosen by CS at Persetujuan and signed by the buyer; older transactions without one still choose here */}
              {!tx.pembayaran?.metode && <div className="chips">
                {(Object.keys(METODE_BAYAR_LABEL) as MetodeBayar[]).filter((m) => m !== 'bagi' || splitBill).map((m) => (
                  <button key={m} type="button" className={`chip ${metode === m ? 'on' : ''}`} onClick={() => setMetode(m)}>
                    {METODE_BAYAR_LABEL[m]}
                  </button>
                ))}
              </div>}
              {metode === 'campuran' && (
                <>
                  <label className="f">Dibayar tunai</label>
                  <input
                    className="in"
                    inputMode="numeric"
                    placeholder="mis. 10.000.000"
                    value={bagianTunai ? bagianTunai.toLocaleString('id-ID') : ''}
                    onChange={(e) => setTunaiBagian(e.target.value.replace(/\D/g, ''))}
                  />
                  {bagianTunai > 0 && (
                    <div style={{ marginTop: 6 }} className={bagianTunai >= total ? 'pill bad' : 'pill ok'}>
                      {bagianTunai >= total ? 'Tunai harus kurang dari total — sisanya transfer' : `Transfer ${rupiah(total - bagianTunai)}`}
                    </div>
                  )}
                </>
              )}
              {metode === 'bagi' && (
                <SplitBill bagian={bagian} setBagian={setBagian} total={total} jumlah={jumlahBagian} tunai={tunaiBagianSplit} demo={!!tx.demo} rekening={tx.rekeningBeli} />
              )}
              {metode !== 'tunai' && metode !== 'bagi' && (
                <>
                  <RekeningBeli rekening={tx.rekeningBeli} judul={metode === 'campuran' && transferBagian > 0 ? `Pembeli transfer ${rupiah(transferBagian)} ke` : 'Pembeli transfer ke'} />
                  {perRekening ? (
                    <>
                      <p className="muted" style={{ margin: '10px 0 0' }}>
                        {metode === 'campuran'
                          ? 'Unggah bukti transfer ke setiap rekening yang menerima transfer (minimal satu).'
                          : 'Unggah bukti transfer untuk masing-masing rekening.'}
                      </p>
                      {(tx.rekeningBeli ?? []).map((r) => (
                        <UnggahBuktiRekening
                          key={r.untuk}
                          rek={r}
                          value={buktiRek[r.untuk] ?? null}
                          onChange={(v) => setBuktiRek((b) => ({ ...b, [r.untuk]: v ?? undefined }))}
                        />
                      ))}
                    </>
                  ) : (
                  <>
                  <div
                    className="panel"
                    style={{ minHeight: 110, marginTop: 10, cursor: 'pointer', background: '#fffaf0', color: 'var(--ink)', border: '2px dashed var(--gold)' }}
                    onClick={() => fileRef.current?.click()}
                  >
                    {bukti && bukti.startsWith('data:image') ? (
                      <img src={bukti} alt="Bukti transfer" style={{ objectFit: 'contain' }} />
                    ) : (
                      <div style={{ textAlign: 'center' }}>
                        <div style={{ fontSize: 26 }}>🧾</div>
                        <b>{bukti ? 'PDF bukti transfer dipilih' : 'Pilih bukti transfer dari pembeli (JPG, PNG, PDF)'}</b>
                      </div>
                    )}
                  </div>
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/jpeg,image/png,application/pdf"
                    hidden
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (f) setBukti(await fileToDataUrl(f));
                      e.target.value = '';
                    }}
                  />
                  </>
                  )}
                </>
              )}
              {metode !== 'transfer' && metode !== 'bagi' && (
                <>
                  <label className="f">Uang tunai diterima (opsional, untuk kembalian)</label>
                  <input
                    className="in"
                    inputMode="numeric"
                    placeholder={String(harusTunai || '')}
                    value={diterima ? Number(diterima.replace(/\D/g, '')).toLocaleString('id-ID') : ''}
                    onChange={(e) => setDiterima(e.target.value.replace(/\D/g, ''))}
                  />
                  {uang > 0 && harusTunai > 0 && (
                    <div style={{ marginTop: 6 }} className={uang < harusTunai ? 'pill bad' : 'pill ok'}>
                      {uang < harusTunai ? `Kurang ${rupiah(harusTunai - uang)}` : `Kembalian ${rupiah(uang - harusTunai)}`}
                    </div>
                  )}
                  <label className="f">Foto uang tunai yang diterima{tx.demo ? ' (opsional di demo)' : ' (wajib)'}</label>
                  <div
                    className="panel"
                    style={{ minHeight: 110, cursor: 'pointer', background: '#fffaf0', color: 'var(--ink)', border: '2px dashed var(--gold)' }}
                    onClick={() => fotoRef.current?.click()}
                  >
                    {foto ? (
                      <img src={foto} alt="Foto uang tunai" style={{ objectFit: 'contain' }} />
                    ) : (
                      <div style={{ textAlign: 'center' }}>
                        <span className="ms" aria-hidden style={{ fontSize: 30 }}>
                          photo_camera
                        </span>
                        <div>
                          <b>Foto uang tunai di meja counter</b>
                        </div>
                        <div className="muted" style={{ fontSize: 12 }}>
                          Lembaran tersusun dan terlihat jelas · tampil di Head Store dan Finance
                        </div>
                      </div>
                    )}
                  </div>
                  <input
                    ref={fotoRef}
                    type="file"
                    accept="image/jpeg,image/png"
                    capture="environment"
                    hidden
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (f) setFoto(await fileToDataUrl(f));
                      e.target.value = '';
                    }}
                  />
                </>
              )}
              <button
                className="btn gold"
                style={{ marginTop: 12 }}
                disabled={
                  metode === 'bagi' ? !bagianLengkap :
                  (metode !== 'tunai' && (perRekening ? kurangRek.length > 0 : !bukti)) ||
                  (metode !== 'transfer' && ((uang > 0 && uang < harusTunai) || (!foto && !tx.demo))) ||
                  (metode === 'campuran' && (bagianTunai <= 0 || bagianTunai >= total))
                }
                onClick={() =>
                  run(
                    () =>
                      api(`/api/tx/${tx.id}/paid`, {
                        body: metode === 'bagi' ? { metode, bagian: bagian.map((b) => ({ cara: b.cara, jumlah: Number(b.jumlah), bukti: b.bukti ?? undefined })) } : {
                          metode,
                          // tunai: the cash photo; transfer and split: the transfer proof (split sends the cash photo as bukti2)
                          bukti: (metode === 'tunai' ? foto : perRekening ? null : bukti) ?? undefined,
                          buktiRekening: perRekening ? buktiRek : undefined,
                          bukti2: metode === 'campuran' ? (foto ?? undefined) : undefined,
                          tunai: metode === 'campuran' ? bagianTunai : undefined,
                          diterima: metode !== 'transfer' && uang ? uang : undefined,
                        },
                      }),
                    metode === 'tunai' ? 'Pembayaran dicatat — menunggu validasi Head Store' : 'Pembayaran dicatat — menunggu validasi Head Store dan Finance',
                  )
                }
              >
                {metode === 'bagi' ? `Simpan ${bagian.length} pembayaran` : metode === 'tunai' ? 'Uang tunai sudah diterima' : metode === 'campuran' ? 'Simpan tunai + bukti transfer' : 'Simpan bukti transfer'}
              </button>
              <button className="btn ghost" style={{ marginTop: 12, marginLeft: 8 }} onClick={() => setBatal(true)}>
                Pembeli tidak jadi
              </button>
              {tidakJadi}
            </>
          )}

          {poMenunggu && (
            <div className="beli-finance po-tercatat" role="status">
              <span className="ms" aria-hidden>
                inventory_2
              </span>
              <div>
                <b>{tx.po!.tibaAt ? 'Barang PO sudah tiba — siap diambil' : 'Pesanan lunas — menunggu barang tiba'}</b>
                <p>
                  Perkiraan tiba <b>{tanggalPanjang(tx.po!.estimasi)}</b>. Head Store menandai barang tiba di menu PO, lalu pelanggan dikabari lewat WhatsApp dan
                  mengambilnya di store ini (tombol <b>Ambil PO</b> di konsol saat counter kosong). Nomor seri diisi saat diambil.
                </p>
                {tx.notaUrl && (
                  <a href={tx.notaUrl} target="_blank" rel="noreferrer">
                    Bukti pemesanan
                  </a>
                )}
              </div>
            </div>
          )}
          {tx.po && tx.status === 'dibayar' && tx.step === 'tanda_terima' && <SerialPengambilan tx={tx} run={run} />}
          {(tx.status === 'dibayar' || tx.status === 'lunas') && !poMenunggu && <TtdCs tx={tx} run={run} />}
          {tx.status === 'dibayar' && !poMenunggu && (
            <p style={{ marginTop: 0 }}>
              ✓ Pembayaran {tx.pembayaran ? METODE_BAYAR_LABEL[tx.pembayaran.metode].toLowerCase() : ''} tercatat{rincianTeks}
              {kembalian ? ` · kembalian ${rupiah(kembalian)}` : ''}. Serahkan{' '}
              {tx.beli.length} keping logam mulia; pembeli mencocokkan nomor seri lalu menandatangani <b>serah terima</b> di tablet.
            </p>
          )}

          {tx.status === 'lunas' && (
            <p style={{ marginTop: 0 }}>
              ✓ Pembeli sudah menerima logam mulia dan menandatangani serah terima
              {tx.receivedAt && ` pukul ${new Date(tx.receivedAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`}.
              {tx.waSentAt && ' Nota sudah dikirim ke WhatsApp.'}
            </p>
          )}

          <p className="muted" style={{ fontSize: 13 }}>
            {tx.notaUrl && (
              <a href={tx.notaUrl} target="_blank">
                Nota
              </a>
            )}
            {tx.paidProofUrl && (
              <>
                {' · '}
                <a href={tx.paidProofUrl} target="_blank">
                  Bukti transfer
                </a>
              </>
            )}
          </p>
          <button
            className={tx.status === 'lunas' || poMenunggu ? 'btn' : 'btn ghost'}
            onClick={() => {
              if (tx.status !== 'lunas' && !poMenunggu && !confirm(tx.po && tx.status === 'dibayar' ? 'Serah terima PO belum ditandatangani pembeli. Tutup counter? PO tetap bisa diambil lagi dari Ambil PO.' : 'Serah terima belum ditandatangani pembeli. Tetap tutup counter?')) return;
              close();
            }}
          >
            Tutup & pelanggan berikutnya
          </button>
        </div>
      </div>
    </div>
  );
}

/** PO pickup: the bars arrived — CS enters / scans every serial number before the customer signs the handover. */
function SerialPengambilan({ tx, run }: { tx: Transaction; run: Run }) {
  const kurang = tx.beli.filter(kurangSerial).length;
  return (
    <div className="po-serial">
      <p style={{ marginTop: 0 }}>
        Pengambilan PO{tx.po?.ambilOleh ? ` oleh ${tx.po.ambilOleh}` : ''}. Cocokkan identitas pengambil dengan pemesan ({tx.customer.nama}), lalu isi nomor seri setiap keping
        dari kemasannya. Tablet pembeli menampilkan serah terima setelah semua nomor seri terisi.
      </p>
      <table className="items stackable">
        <thead>
          <tr>
            <th>No</th>
            <th>Keping</th>
            <th>Nomor seri</th>
          </tr>
        </thead>
        <tbody>
          {tx.beli.map((b) => (
            <tr key={b.id}>
              <td data-label="No">{b.no}</td>
              <td data-label="Keping">
                <b>{b.nama}</b>
              </td>
              <td data-label="Nomor seri">{b.tanpaSerial ? <span className="muted">tanpa nomor seri</span> : <SerialInput b={b} run={run} />}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <span className={kurang ? 'pill bad' : 'pill ok'}>{kurang ? `${kurang} keping belum ada nomor seri` : '✓ Nomor seri lengkap — menunggu tanda tangan pembeli'}</span>
    </div>
  );
}

/** Transfer proof for one company account (beli of LM Raja Emas together with other brands). */
function UnggahBuktiRekening({ rek, value, onChange }: { rek: Rek; value: string | null; onChange: (v: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const label = rek.untuk === 'lm_rei' ? 'LM Raja Emas' : 'LM brand lain';
  return (
    <div style={{ marginTop: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 14 }}>
        <span>
          <b>{label}</b> · {rek.bank} {rek.norek} a.n. {rek.atasNama}
        </span>
        <b>{rupiah(rek.jumlah)}</b>
      </div>
      <div
        className="panel"
        style={{ minHeight: 90, marginTop: 6, cursor: 'pointer', background: '#fffaf0', color: 'var(--ink)', border: `2px dashed ${value ? 'var(--gold)' : 'var(--line, #d9cfa8)'}` }}
        onClick={() => ref.current?.click()}
      >
        {value && value.startsWith('data:image') ? (
          <img src={value} alt={`Bukti transfer ${label}`} style={{ objectFit: 'contain' }} />
        ) : (
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 22 }}>🧾</div>
            <b>{value ? `PDF bukti transfer ${label} dipilih` : `Pilih bukti transfer ke rekening ${label} (JPG, PNG, PDF)`}</b>
          </div>
        )}
      </div>
      <input
        ref={ref}
        type="file"
        accept="image/jpeg,image/png,application/pdf"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (f) onChange(await fileToDataUrl(f));
          e.target.value = '';
        }}
      />
    </div>
  );
}

type Bagian = { cara: 'tunai' | 'transfer'; jumlah: string; bukti: string | null };

/** Split bill editor: every payment (transfer or cash), its amount and its proof; together they make the total. */
function SplitBill({ bagian, setBagian, total, jumlah, tunai, demo, rekening }: {
  bagian: Bagian[];
  setBagian: (f: (b: Bagian[]) => Bagian[]) => void;
  total: number;
  jumlah: number;
  tunai: number;
  demo: boolean;
  rekening: Transaction['rekeningBeli'];
}) {
  const ubah = (i: number, v: Partial<Bagian>) => setBagian((b) => b.map((x, j) => (j === i ? { ...x, ...v } : x)));
  const sisa = total - jumlah;
  return (
    <div className="split-bill">
      <p className="muted" style={{ margin: '8px 0' }}>
        Pembeli membayar dalam beberapa kali pembayaran (mis. dua transfer dari bank berbeda, atau transfer + tunai). Catat setiap pembayaran dengan buktinya;
        jumlah semuanya harus sama dengan total {rupiah(total)}.
      </p>
      {bagian.some((b) => b.cara === 'transfer') && <RekeningBeli rekening={rekening} judul="Transfer ke" />}
      {bagian.map((b, i) => (
        <div key={i} className="split-bill-baris">
          <div className="split-bill-kepala">
            <b>Pembayaran {i + 1}</b>
            <div className="chips">
              {(['transfer', 'tunai'] as const).map((c) => (
                <button key={c} type="button" className={`chip ${b.cara === c ? 'on' : ''}`} onClick={() => ubah(i, { cara: c, bukti: null })}>
                  {c === 'transfer' ? 'Transfer' : 'Tunai'}
                </button>
              ))}
            </div>
            {bagian.length > 2 && (
              <button type="button" className="btn ghost sm" onClick={() => setBagian((x) => x.filter((_, j) => j !== i))}>
                Hapus
              </button>
            )}
          </div>
          <input
            className="in"
            inputMode="numeric"
            placeholder={sisa > 0 && !b.jumlah ? `mis. ${sisa.toLocaleString('id-ID')}` : 'Jumlah'}
            value={b.jumlah ? Number(b.jumlah).toLocaleString('id-ID') : ''}
            onChange={(e) => ubah(i, { jumlah: e.target.value.replace(/\D/g, '') })}
          />
          {b.jumlah && Number(b.jumlah) < SPLIT_BILL_MIN && <div className="pill bad" style={{ marginTop: 6 }}>Minimal {rupiah(SPLIT_BILL_MIN)}</div>}
          <label className="split-bill-bukti">
            {b.bukti ? (
              b.bukti.startsWith('data:image') ? <img src={b.bukti} alt={`Bukti pembayaran ${i + 1}`} /> : <b>PDF bukti transfer dipilih</b>
            ) : (
              <span>
                <span className="ms" aria-hidden>
                  {b.cara === 'tunai' ? 'photo_camera' : 'upload'}
                </span>{' '}
                {b.cara === 'tunai' ? `Foto uang tunai${demo ? ' (opsional di demo)' : ''}` : 'Bukti transfer (JPG, PNG, PDF)'}
              </span>
            )}
            <input
              type="file"
              hidden
              accept={b.cara === 'tunai' ? 'image/jpeg,image/png' : 'image/jpeg,image/png,application/pdf'}
              {...(b.cara === 'tunai' ? { capture: 'environment' as const } : {})}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) ubah(i, { bukti: await fileToDataUrl(f) });
                e.target.value = '';
              }}
            />
          </label>
        </div>
      ))}
      <div className="split-bill-kaki">
        {bagian.length < SPLIT_BILL_MAKS && (
          <button type="button" className="btn ghost sm" onClick={() => setBagian((x) => [...x, { cara: 'transfer', jumlah: sisa > 0 ? String(sisa) : '', bukti: null }])}>
            + Tambah pembayaran
          </button>
        )}
        <span className={`pill ${sisa === 0 ? 'ok' : 'bad'}`}>
          {sisa === 0 ? `Pas ${rupiah(total)}` : sisa > 0 ? `Kurang ${rupiah(sisa)}` : `Lebih ${rupiah(-sisa)}`}
        </span>
      </div>
    </div>
  );
}

/** Bars with the same name and price as one line: "LM Antam 5 gr · 2 × Rp11.760.000". */
function kelompokBeli(beli: BeliItem[]) {
  const m = new Map<string, { nama: string; harga: number; n: number }>();
  for (const b of beli) {
    const nama = b.sku ? b.nama : `${b.jenis} ${gramasi(b.berat)}`;
    const g = m.get(`${nama}|${b.harga}`);
    if (g) g.n++;
    else m.set(`${nama}|${b.harga}`, { nama, harga: b.harga, n: 1 });
  }
  return [...m.values()];
}

const labelRek = (r: Rek) => (r.untuk === 'lm_rei' ? 'LM Raja Emas' : 'LM brand lain');

type Rencana = { untuk: Rek['untuk']; cara: 'tunai' | 'transfer'; jumlah: string };

/** Starting plan: two payments of the only account, or one per account (each takes its whole amount). */
function rencanaAwal(rek: Rek[]): Rencana[] {
  if (rek.length === 1) return [
    { untuk: rek[0].untuk, cara: 'tunai', jumlah: '' },
    { untuk: rek[0].untuk, cara: 'transfer', jumlah: '' },
  ];
  return rek.map((r) => ({ untuk: r.untuk, cara: 'transfer' as const, jumlah: '' }));
}

/** The last payment of every account takes what is left of that account (shown read-only). */
function hitungRencana(rows: Rencana[], rek: Rek[]) {
  return rows.map((r, i) => {
    const grup = rows.map((x, j) => ({ x, j })).filter(({ x }) => x.untuk === r.untuk);
    const terakhir = grup[grup.length - 1].j === i;
    if (!terakhir) return { ...r, nilai: Number(r.jumlah) || 0, otomatis: false };
    const jumlahRek = rek.find((x) => x.untuk === r.untuk)?.jumlah ?? 0;
    const lain = grup.filter(({ j }) => j !== i).reduce((s, { x }) => s + (Number(x.jumlah) || 0), 0);
    return { ...r, nilai: jumlahRek - lain, otomatis: true };
  });
}

/**
 * Beli, Persetujuan (Figma "Persetujuan pesanan"): CS chooses Transfer, Tunai or Split; Split plans the payments per
 * company account. The tablet then shows the chosen method and the buyer signs.
 */
export function MetodeBeli({ tx, run }: { tx: Transaction; run: Run }) {
  const total = totalTx(tx, 'final');
  const rek = tx.rekeningBeli ?? [];
  const [pilih, setPilih] = useState<MetodeBayar>(tx.pembayaran?.metode ?? 'transfer');
  const [split, setSplit] = useState(false);
  const [rows, setRows] = useState<Rencana[]>(() => rencanaAwal(rek));
  const terhitung = hitungRencana(rows, rek);
  const bagian = terhitung.map((r) => ({ cara: r.cara, jumlah: r.nilai, untuk: r.untuk }));
  const salah = cekRencanaSplit(bagian, rek);
  const kirim = (body: object, ok: string) => run(() => api(`/api/tx/${tx.id}/metode-beli`, { body }), ok);

  if (tx.pembayaran?.metode) {
    const p = tx.pembayaran;
    return (
      <div className="bl-metode">
        <div className="card bl-metode-kartu">
          <h2>Metode pembayaran</h2>
          <div className="bl-metode-total">
            <span>Total</span>
            <b>{rupiah(total)}</b>
          </div>
          {p.metode === 'bagi' && p.bagian?.length ? (
            <DaftarPembayaran tx={tx} bagian={p.bagian} rencana />
          ) : (
            <p className="bl-metode-pilihan">
              <span className="ms" aria-hidden>
                {p.metode === 'tunai' ? 'payments' : 'account_balance'}
              </span>
              {METODE_BAYAR_LABEL[p.metode]}
            </p>
          )}
          <button type="button" className="btn ghost" onClick={() => kirim({ metode: null }, 'Pilih lagi metode pembayaran')}>
            Ubah metode pembayaran
          </button>
        </div>
      </div>
    );
  }

  if (split) {
    const ubah = (i: number, v: Partial<Rencana>) => setRows((x) => x.map((r, j) => (j === i ? { ...r, ...v } : r)));
    return (
      <div className="bl-metode">
        <div className="card bl-split">
          <div className="bl-split-total">
            <span>Total</span>
            <b>{rupiah(total)}</b>
          </div>
          <div className="bl-split-kepala" aria-hidden>
            <span>Pembayaran</span>
            <span>Metode</span>
            <span>Nominal</span>
          </div>
          {rek.map((r) => {
            const grup = terhitung.map((x, i) => ({ x, i })).filter(({ x }) => x.untuk === r.untuk);
            const adaTunai = (i: number) => grup.some(({ x, i: j }) => j !== i && x.cara === 'tunai');
            return (
              <section key={r.untuk} className="bl-split-grup">
                <div className="bl-split-rek">
                  <div>
                    <b>
                      {r.bank} · {r.norek}
                    </b>
                    <small>{labelRek(r)}</small>
                  </div>
                  <span>{rupiah(r.jumlah)}</span>
                </div>
                {grup.map(({ x, i }) => (
                  <div key={i} className="bl-split-baris">
                    <b>Pembayaran {i + 1}</b>
                    <select className="in" value={x.cara} aria-label={`Metode pembayaran ${i + 1}`} onChange={(e) => ubah(i, { cara: e.target.value as Rencana['cara'] })}>
                      <option value="transfer">Transfer bank</option>
                      <option value="tunai" disabled={adaTunai(i)}>
                        Tunai
                      </option>
                    </select>
                    <label className={`bl-split-rp${x.otomatis ? ' otomatis' : ''}${x.nilai < SPLIT_BILL_MIN && (x.otomatis || x.jumlah) ? ' salah' : ''}`}>
                      <span>Rp</span>
                      <input
                        inputMode="numeric"
                        aria-label={`Nominal pembayaran ${i + 1}`}
                        readOnly={x.otomatis}
                        placeholder="0"
                        value={x.otomatis ? (x.nilai > 0 ? x.nilai.toLocaleString('id-ID') : '') : ribuan(x.jumlah)}
                        onChange={(e) => ubah(i, { jumlah: e.target.value.replace(/\D/g, '') })}
                      />
                    </label>
                    {grup.length > 1 && rows.length > 2 && grup[0].i !== i ? (
                      <button type="button" className="bl-split-hapus" aria-label={`Hapus pembayaran ${i + 1}`} onClick={() => setRows((y) => y.filter((_, j) => j !== i))}>
                        <span className="ms" aria-hidden>
                          delete
                        </span>
                      </button>
                    ) : (
                      <span />
                    )}
                  </div>
                ))}
                {rows.length < SPLIT_BILL_MAKS && (
                  <button
                    type="button"
                    className="bl-split-tambah"
                    onClick={() =>
                      setRows((y) => {
                        // the new payment goes before the account's last one, which keeps taking the rest
                        const akhir = y.map((z, j) => (z.untuk === r.untuk ? j : -1)).filter((j) => j >= 0).pop()!;
                        return [...y.slice(0, akhir), { untuk: r.untuk, cara: 'transfer', jumlah: '' }, ...y.slice(akhir)];
                      })
                    }
                  >
                    <span className="ms" aria-hidden>
                      add
                    </span>
                    Tambah pembayaran
                  </button>
                )}
              </section>
            );
          })}
          {salah && (
            <p className="bl-split-salah" role="alert">
              {salah}
            </p>
          )}
          <div className="bl-split-aksi">
            <button type="button" className="btn ghost" onClick={() => setSplit(false)}>
              Ubah metode pembayaran
            </button>
            <button
              type="button"
              className="btn"
              disabled={!!salah}
              onClick={() => kirim({ metode: 'bagi', bagian }, 'Metode pembayaran tampil di tablet pembeli')}
            >
              Selanjutnya
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="bl-metode">
      <div className="card bl-metode-kartu">
        <h2 className="tengah">Rincian Pembelian</h2>
        <ul className="bl-rincian">
          {kelompokBeli(tx.beli).map((g) => (
            <li key={`${g.nama}|${g.harga}`}>
              <div>
                <span>{g.nama}</span>
                <small>
                  {g.n} × {rupiah(g.harga)}
                </small>
              </div>
              <span>{rupiah(g.n * g.harga)}</span>
            </li>
          ))}
        </ul>
        <div className="bl-metode-total">
          <span>Total</span>
          <b>{rupiah(total)}</b>
        </div>
        <div className="bl-metode-pilih">
          <span>Metode pembayaran</span>
          <div className="chips">
            {METODE_BELI_CS.map((m) => (
              <button key={m} type="button" className={`chip ${pilih === m ? 'on' : ''}`} onClick={() => setPilih(m)}>
                {m === 'transfer' ? 'Transfer' : METODE_BAYAR_LABEL[m]}
              </button>
            ))}
          </div>
        </div>
        <button
          type="button"
          className="btn"
          onClick={() => (pilih === 'bagi' ? setSplit(true) : kirim({ metode: pilih }, 'Metode pembayaran tampil di tablet pembeli'))}
        >
          Selanjutnya
        </button>
      </div>
    </div>
  );
}

/**
 * Beli, Pembayaran with a planned Split (Figma "Terima pembayaran dari pelanggan"): the payments on the left, their
 * proofs on the right. The proofs go to Head Store and Finance as soon as every payment has one — no confirm button.
 */
function BayarSplit({ tx, run, onBatal }: { tx: Transaction; run: Run; onBatal: () => void }) {
  const total = totalTx(tx, 'final');
  const rencana = tx.pembayaran?.bagian ?? [];
  const diajukan = !!tx.masuk?.diajukanAt;
  // every payment in cash: the Head Store's validation is enough (no Finance)
  const tanpaFinance = !beliPerluFinance(tx.pembayaran);
  const [bukti, setBukti] = useState<(string | null)[]>(() => rencana.map(() => null));
  // the proofs last sent: a failed send is retried once a proof is replaced, never twice with the same proofs
  const [terkirim, setTerkirim] = useState('');
  const kunci = bukti.map((b) => (b ? `${b.length}:${b.slice(-16)}` : '-')).join('|');
  useEffect(() => {
    if (diajukan || terkirim === kunci || !rencana.length) return;
    if (!rencana.every((b, i) => bukti[i] || (b.cara === 'tunai' && tx.demo))) return;
    setTerkirim(kunci);
    run(
      () => api(`/api/tx/${tx.id}/paid`, { body: { metode: 'bagi', bagian: rencana.map((b, i) => ({ cara: b.cara, jumlah: b.jumlah, bukti: bukti[i] ?? undefined })) } }),
      tanpaFinance ? 'Bukti pembayaran terkirim — menunggu validasi Head Store' : 'Bukti pembayaran terkirim — menunggu validasi Head Store dan Finance',
    );
  }, [kunci, diajukan]); // eslint-disable-line react-hooks/exhaustive-deps
  // Finance sent it back: start again with new proofs
  useEffect(() => {
    if (!diajukan) {
      setTerkirim('');
      setBukti(rencana.map(() => null));
    }
  }, [diajukan]); // eslint-disable-line react-hooks/exhaustive-deps
  const tahap: [string, boolean][] = [
    ['Pembayaran diajukan ke head store', diajukan],
    ['Pembayaran disetujui oleh head store', diajukan && !!tx.headStore],
    ['Transfer dikonfirmasi oleh finance', tx.status === 'dibayar' || tx.status === 'lunas'],
  ];
  return (
    <div className="bl-bayar">
      {tx.masuk?.ditolak && !diajukan && (
        <div className="beli-ditolak" role="alert">
          <span className="ms" aria-hidden>
            error
          </span>
          <div>
            <b>Finance: pembayaran belum masuk</b>
            <p>
              “{tx.masuk.ditolak.alasan}”{tx.masuk.ditolak.oleh ? ` — ${tx.masuk.ditolak.oleh}` : ''}. Pastikan pembayarannya, lalu unggah lagi buktinya; atau batalkan
              bila pembeli tidak jadi.
            </p>
          </div>
        </div>
      )}
      <section className="card bl-bayar-detail">
        <h2>Detail pembayaran</h2>
        <div className="bl-bayar-total">
          <small>Total yang dibayar</small>
          <b>{rupiah(total)}</b>
        </div>
        <DaftarPembayaran tx={tx} bagian={diajukan && tx.buktiBagian?.length ? tx.buktiBagian : rencana} />
      </section>
      <section className="card bl-bayar-status">
        <h2>Status pembayaran</h2>
        <ol className="bl-status">
          <li className={diajukan ? 'selesai' : 'aktif'}>
            <span className="bl-status-titik" aria-hidden />
            <div>
              <span>Terima pembayaran dari pelanggan</span>
              {!diajukan &&
                rencana.map((b, i) => (
                  <div key={i} className="bl-unggah">
                    <b>
                      Pembayaran {i + 1}
                      {!(b.cara === 'tunai' && tx.demo) && <i aria-hidden>*</i>}
                    </b>
                    <label className={`bl-unggah-kotak${bukti[i] ? ' ada' : ''}`}>
                      {bukti[i] ? (
                        bukti[i]!.startsWith('data:image') ? (
                          <img src={bukti[i]!} alt={`Bukti pembayaran ${i + 1}`} />
                        ) : (
                          <span className="bl-unggah-teks">
                            <span className="ms" aria-hidden>
                              picture_as_pdf
                            </span>
                            PDF dipilih · ganti
                          </span>
                        )
                      ) : (
                        <span className="bl-unggah-teks">
                          <span className="ms" aria-hidden>
                            {b.cara === 'tunai' ? 'photo_camera' : 'upload'}
                          </span>
                          <span>
                            <b>{b.cara === 'tunai' ? 'Foto uang tunai' : 'Unggah bukti pembayaran'}</b>
                            <small>{b.cara === 'tunai' ? `JPG atau PNG${tx.demo ? ' · opsional di demo' : ''}` : 'JPG, PNG, atau PDF'}</small>
                          </span>
                        </span>
                      )}
                      <input
                        type="file"
                        hidden
                        accept={b.cara === 'tunai' ? 'image/jpeg,image/png' : 'image/jpeg,image/png,application/pdf'}
                        {...(b.cara === 'tunai' ? { capture: 'environment' as const } : {})}
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          e.target.value = '';
                          if (!f) return;
                          const d = await fileToDataUrl(f);
                          setBukti((x) => x.map((v, j) => (j === i ? d : v)));
                        }}
                      />
                    </label>
                  </div>
                ))}
            </div>
          </li>
          {tahap.map(([t, ok], i) => (
            <li key={t} className={ok ? 'selesai' : diajukan && (i === 0 || tahap[i - 1][1]) ? 'aktif' : ''}>
              <span className="bl-status-titik" aria-hidden />
              <div>
                <span>{t}</span>
              </div>
            </li>
          ))}
        </ol>
        {diajukan && (
          <p className="bl-bayar-catatan">
            <b>Jangan serahkan logam mulia dulu.</b> Halaman ini dan tablet pembeli berlanjut ke serah terima begitu{' '}
            {tanpaFinance ? 'Head Store memvalidasi pembayaran tunai' : 'Head Store dan Finance memverifikasi pembayaran'}.
          </p>
        )}
        {!diajukan && (
          <button type="button" className="btn ghost" onClick={onBatal}>
            Pembeli tidak jadi
          </button>
        )}
      </section>
    </div>
  );
}
