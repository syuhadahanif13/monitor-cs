// CS console for a purchase (jenis 'beli'): the customer buys gold bars, LM Raja Emas or another brand.
// Prices come from the list frozen in the transaction, or are typed for a brand that is not on it; one row
// per bar, each with its serial number (unique per brand across all sales). Payment: cash or bank transfer.
import { useEffect, useRef, useState } from 'react';
import BuktiBagianList from '../../components/BuktiBagian';
import { BRAND_LAIN, LM_RAJA_EMAS, METODE_BAYAR_LABEL, SPLIT_BILL_MAKS, SPLIT_BILL_MIN, bolehSplitBill, STATUS_LABEL, buktiRekeningKurang, gramasi, kurangSerial, rincianBayar, rupiah, terbilang, totalTx, type BeliItem, type MetodeBayar, type ProdukLm, type RekeningBeli as Rek, type Transaction } from '@rajaemas/shared';
import { api } from '../../api';
import TidakJadi from '../../components/TidakJadi';
import { TtdCs } from '../../components/TtdCs';
import RekeningBeli from '../../components/RekeningBeli';
import { BATAS_TUNAI } from '../../components/customer';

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
                <td data-label="Nomor seri">{b.tanpaSerial ? <span className="muted">tanpa nomor seri</span> : editable ? <SerialInput b={b} run={run} /> : <b style={{ letterSpacing: 1 }}>{b.serial}</b>}</td>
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
        <span className={kurang ? 'pill bad' : tx.beli.length ? 'pill ok' : 'pill wait'}>
          {kurang ? `${kurang} keping belum ada nomor seri` : tx.beli.length ? '✓ Nomor seri lengkap' : 'Belum ada keping'}
        </span>
        <span>
          Total: <b style={{ fontSize: 20 }}>{rupiah(totalTx(tx, 'final'))}</b>
        </span>
      </div>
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
  // Split bill (LM Non-REI only): several payments, each a transfer or cash with its own proof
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
              {b.nama} · <b>{b.serial ?? 'tanpa nomor seri'}</b>
            </li>
          ))}
        </ol>
      </div>

      <div className="card grow" style={{ minWidth: 320 }}>
        <header>
          {tx.status === 'menunggu_pembayaran' && 'Pembayaran'}
          {tx.status === 'dibayar' && 'Serah terima'}
          {tx.status === 'lunas' && 'Selesai'}
          <span className={`pill ${tx.status === 'lunas' ? 'ok' : 'live'}`}>
            {tx.status === 'dibayar' ? 'Menunggu serah terima' : menungguFinance ? (tx.headStore ? 'Menunggu verifikasi Finance' : 'Menunggu validasi Head Store') : STATUS_LABEL[tx.status]}
          </span>
        </header>
        <div className="body">
          {menungguFinance && (
            <div className="beli-finance" role="status">
              <span className="ms" aria-hidden>
                hourglass_top
              </span>
              <div>
                <b>{tx.headStore ? 'Menunggu Finance memastikan uang sudah masuk' : 'Menunggu Head Store memvalidasi, lalu Finance memastikan uang masuk'}</b>
                <p>
                  Pembayaran {tx.pembayaran ? METODE_BAYAR_LABEL[tx.pembayaran.metode].toLowerCase() : ''} {rupiah(total)}
                  {rincianTeks} dicatat
                  {tx.masuk?.diajukanOleh ? ` oleh ${tx.masuk.diajukanOleh}` : ''} pukul{' '}
                  {new Date(tx.masuk!.diajukanAt!).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}
                  {kembalian ? ` · kembalian ${rupiah(kembalian)}` : ''}.{' '}
                  <b>Jangan serahkan logam mulia dulu</b> — halaman ini dan tablet pembeli berlanjut ke serah terima begitu Head Store dan Finance memverifikasinya.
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
                Pembeli memilih <b>{tx.pembayaran ? METODE_BAYAR_LABEL[tx.pembayaran.metode] : '–'}</b>. Terima pembayaran <b>{rupiah(total)}</b>, lalu catat
                di sini. Finance memastikan uangnya sudah masuk; setelah itu serahkan emasnya — pembeli menandatangani serah terima di tablet.
              </p>
              <div className="chips">
                {(Object.keys(METODE_BAYAR_LABEL) as MetodeBayar[]).filter((m) => m !== 'bagi' || splitBill).map((m) => (
                  <button key={m} type="button" className={`chip ${metode === m ? 'on' : ''}`} onClick={() => setMetode(m)}>
                    {METODE_BAYAR_LABEL[m]}
                  </button>
                ))}
              </div>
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
                  {bagianTunai > BATAS_TUNAI && (
                    <div style={{ marginTop: 6 }} className="pill bad">
                      Tunai melebihi batas {rupiah(BATAS_TUNAI)} per transaksi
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
                    'Pembayaran dicatat — menunggu validasi Head Store dan Finance',
                  )
                }
              >
                {metode === 'bagi' ? `Simpan ${bagian.length} pembayaran` : metode === 'tunai' ? 'Uang tunai sudah diterima' : metode === 'campuran' ? 'Simpan tunai + bukti transfer' : 'Simpan bukti transfer'}
              </button>
              <button className="btn ghost" style={{ marginTop: 12, marginLeft: 8 }} onClick={() => setBatal(true)}>
                Pembeli tidak jadi
              </button>
              {batal && (
                <TidakJadi
                  jenis={tx.jenis}
                  petugas
                  onClose={() => setBatal(false)}
                  onSubmit={(body) => {
                    setBatal(false);
                    run(() => api(`/api/tx/${tx.id}/cancel`, { body }), 'Transaksi dibatalkan');
                  }}
                />
              )}
            </>
          )}

          {(tx.status === 'dibayar' || tx.status === 'lunas') && <TtdCs tx={tx} run={run} />}
          {tx.status === 'dibayar' && (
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
            className={tx.status === 'lunas' ? 'btn' : 'btn ghost'}
            onClick={() => {
              if (tx.status !== 'lunas' && !confirm('Serah terima belum ditandatangani pembeli. Tetap tutup counter?')) return;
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
        {tunai > BATAS_TUNAI && <span className="pill bad">Tunai melebihi batas {rupiah(BATAS_TUNAI)}</span>}
      </div>
    </div>
  );
}
