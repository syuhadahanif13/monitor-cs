// Customer tablet for a purchase (jenis 'beli'), Figma "Sistem Antrian Cabang" (Des 2026): the order fills
// live while CS records the bars, the customer picks how to pay and signs the purchase agreement, waits for
// CS to confirm the payment, then ticks every bar received and signs the handover.
import { useState, type ReactNode } from 'react';
import { METODE_BAYAR_LABEL, bolehSplitBill, gramasi, pernyataanPembelian, rincianBayar, rupiah, terbilang, totalTx, type BeliItem, type MetodeBayar, type Transaction } from '@rajaemas/shared';
import { BatasTunai, Timeline } from '../../components/customer';
import TidakJadi from '../../components/TidakJadi';
import { Baris, Centang } from './TabletKit';
import RekeningBeli from '../../components/RekeningBeli';

type Post = (p: string, b: unknown) => Promise<unknown> | void;
type Pad = (p: { onChange: (v: string | null) => void }) => ReactNode;

/** Bars with the same name and price grouped: "LM Raja Emas 5 gr · 2 × Rp11.760.000". */
function kelompok(beli: BeliItem[]) {
  const m = new Map<string, { nama: string; harga: number; n: number }>();
  for (const b of beli) {
    const nama = b.sku ? b.nama : `${b.jenis} ${gramasi(b.berat)}`;
    const k = `${nama}|${b.harga}`;
    const g = m.get(k);
    if (g) g.n++;
    else m.set(k, { nama, harga: b.harga, n: 1 });
  }
  return [...m.values()];
}

function namaKeping(b: BeliItem) {
  return b.sku ? b.nama : `${b.jenis} ${gramasi(b.berat)}`;
}

/** "Pesanan" list: one row per kind of bar, line total on the right. */
function Pesanan({ tx }: { tx: Transaction }) {
  return (
    <ul className="tb-pesanan">
      {kelompok(tx.beli).map((g) => (
        <li key={`${g.nama}|${g.harga}`}>
          <div>
            <b>{g.nama}</b>
            <small>
              {g.n} × {rupiah(g.harga)}
            </small>
          </div>
          <span>{rupiah(g.n * g.harga)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Step "produk": the order fills live while CS adds bars and serial numbers. */
export function BeliProduk({ tx }: { tx: Transaction }) {
  const total = totalTx(tx, 'final');
  return (
    <>
      <h1 className="tb-judul">Rincian pesanan</h1>
      <section className="card tb-tengah">
        <h2 className="tb-judul-baris">
          Pesanan
          <span className="tb-memuat">
            <span className="tb-putar kecil" aria-hidden />
            {tx.beli.length ? `${tx.beli.length} keping` : 'Memuat pesanan'}
          </span>
        </h2>
        {tx.beli.length ? <Pesanan tx={tx} /> : <p className="tb-catatan">Petugas sedang menyiapkan emas pilihan Anda…</p>}
        <div className="tb-total">
          <span>Total sementara</span>
          <b>{rupiah(total)}</b>
        </div>
        <p className="tb-catatan">Petugas mencatat setiap keping beserta nomor serinya. Setelah pesanan lengkap, surat persetujuan pembelian tampil di layar ini.</p>
      </section>
      <div className="tb-tengah tb-riwayat">
        <Timeline entries={tx.timeline} />
      </div>
    </>
  );
}

/** Step "persetujuan": order + agreement on the left, payment method and signature on the right. */
export function BeliApproval({ tx, post, SignaturePad }: { tx: Transaction; post: Post; SignaturePad: Pad }) {
  const [metode, setMetode] = useState<MetodeBayar | null>(null);
  const [sig, setSig] = useState<string | null>(null);
  const [setuju, setSetuju] = useState(false);
  const [busy, setBusy] = useState(false);
  const [batal, setBatal] = useState(false);
  const total = totalTx(tx, 'final');
  return (
    <>
      <h1 className="tb-judul">Surat persetujuan pembelian</h1>
      <div className="tb-grid sama">
        <section className="card">
          <h2>Pesanan Anda</h2>
          <Pesanan tx={tx} />
          <div className="tb-total kecil">
            <span>Total</span>
            <b>{rupiah(total)}</b>
          </div>
          <p className="tb-catatan">{terbilang(total)} rupiah</p>
          <ol className="tb-daftar">
            {pernyataanPembelian(metode ?? 'tunai').map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ol>
          <Centang checked={setuju} onChange={setSetuju}>
            Saya menyetujui pesanan dan harga di atas
          </Centang>
        </section>
        <section className="card tb-rekening">
          <label className="tb-label">Metode pembayaran</label>
          <div className="tb-metode tumpuk">
            <button type="button" className={metode === 'transfer' ? 'on' : ''} onClick={() => setMetode('transfer')}>
              <span className="ms" aria-hidden>account_balance</span> Transfer bank
            </button>
            <button type="button" className={metode === 'tunai' ? 'on' : ''} onClick={() => setMetode('tunai')}>
              <span className="ms" aria-hidden>payments</span> Tunai
            </button>
            <button type="button" className={metode === 'campuran' ? 'on' : ''} onClick={() => setMetode('campuran')}>
              <span className="ms" aria-hidden>call_split</span> Transfer + tunai
            </button>
            {bolehSplitBill(tx.beli) && (
              <button type="button" className={metode === 'bagi' ? 'on' : ''} onClick={() => setMetode('bagi')}>
                <span className="ms" aria-hidden>receipt_long</span> Split bill (beberapa pembayaran)
              </button>
            )}
          </div>
          {metode && (
            <p className="tb-info">
              <span className="ms" aria-hidden>info</span>
              <span>
                {metode === 'transfer'
                  ? 'Transfer ke rekening resmi Raja Emas yang ditunjukkan petugas. Logam mulia diserahkan setelah dana diterima.'
                  : metode === 'campuran'
                    ? 'Bayar sebagian tunai kepada petugas, sisanya transfer ke rekening resmi Raja Emas. Petugas mencatat jumlah masing-masing.'
                    : metode === 'bagi'
                      ? 'Bayar dalam beberapa kali pembayaran, misalnya dua transfer dari bank berbeda atau transfer dan tunai. Petugas mencatat setiap pembayaran dengan buktinya; jumlahnya harus sama dengan total.'
                      : 'Bayar tunai kepada petugas di counter ini.'}
              </span>
            </p>
          )}
          <BatasTunai total={total} tunai={metode === 'tunai'} beli />
          <hr />
          <div className="sapa-isian">
            <label>Tanda tangan Anda</label>
            <SignaturePad onChange={setSig} />
          </div>
          <button
            className="btn block"
            disabled={busy || !metode || !sig || !setuju}
            onClick={async () => {
              setBusy(true);
              await post('approve', { setuju: true, metode, signature: sig, pernyataan: setuju });
              setBusy(false);
            }}
          >
            Selanjutnya
          </button>
          <button type="button" className="btn ghost block" onClick={() => setBatal(true)}>
            Tidak jadi
          </button>
          {batal && <TidakJadi jenis="beli" onClose={() => setBatal(false)} onSubmit={(b) => post('approve', { setuju: false, ...b })} />}
        </section>
      </div>
    </>
  );
}

/** Step "pembayaran": waiting for CS to record the payment, then for Finance to confirm the money came in. */
export function BeliPayment({ tx, rating }: { tx: Transaction; rating: ReactNode }) {
  const m = tx.pembayaran?.metode ?? 'tunai';
  const total = totalTx(tx, 'final');
  const rinci = rincianBayar(tx.pembayaran, total);
  return (
    <>
      <h1 className="tb-judul">Konfirmasi pembayaran</h1>
      <div className="tb-tengah tb-kolom">
        <section className="card">
          <h2>Detail pembayaran</h2>
          <div className="tb-dibayar">
            <span>Total yang dibayar</span>
            <b>{rupiah(totalTx(tx, 'final'))}</b>
          </div>
          <Baris
            rows={[
              ['Metode pembayaran', METODE_BAYAR_LABEL[m]],
              ...(m === 'campuran' && tx.pembayaran?.tunai != null
                ? ([
                    ['Tunai', rupiah(rinci.tunai)],
                    ['Transfer', rupiah(rinci.transfer)],
                  ] as [string, string][])
                : []),
              ...(m === 'bagi' && tx.pembayaran?.bagian?.length
                ? tx.pembayaran.bagian.map((b, i): [string, string] => [`Pembayaran ${i + 1} (${b.cara})`, rupiah(b.jumlah)])
                : []),
              ['Penerima', `${tx.staff.nama}, ${tx.counter.nama}`],
            ]}
          />
          {m !== 'tunai' && <RekeningBeli rekening={tx.rekeningBeli} judul="Transfer ke rekening" />}
          <div className="tb-menunggu">
            <span className="tb-putar kecil" aria-hidden />
            {tx.masuk?.diajukanAt ? (
              <div>
                <b>Pembayaran sedang diverifikasi</b>
                <span>Finance Raja Emas sedang memastikan pembayaran Anda sudah masuk. Logam mulia diserahkan setelah terverifikasi — mohon tunggu sebentar.</span>
              </div>
            ) : (
              <div>
                <b>Menunggu konfirmasi petugas</b>
                <span>
                  {m === 'tunai'
                    ? 'Petugas menghitung uang dan mencatat pembayaran Anda.'
                    : m === 'campuran'
                      ? 'Serahkan bagian tunai kepada petugas dan tunjukkan bukti transfer sisanya. Petugas sedang mencatat pembayaran Anda.'
                      : m === 'bagi'
                        ? 'Tunjukkan setiap bukti transfer dan serahkan bagian tunai (bila ada) kepada petugas. Petugas sedang mencatat setiap pembayaran Anda.'
                      : 'Tunjukkan bukti transfer kepada petugas. Petugas sedang mengecek pembayaran Anda.'}
                </span>
              </div>
            )}
          </div>
        </section>
        {rating}
        <Timeline entries={tx.timeline} limit={5} />
      </div>
    </>
  );
}

/** Step "tanda_terima": the customer ticks every bar received (serial on the pack) and signs the handover. */
export function BeliReceipt({ tx, post, SignaturePad, rating }: { tx: Transaction; post: Post; SignaturePad: Pad; rating: ReactNode }) {
  const [sig, setSig] = useState<string | null>(null);
  const [diterima, setDiterima] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const semua = tx.beli.length > 0 && tx.beli.every((b) => diterima.has(b.id));
  const total = totalTx(tx, 'final');
  const rinci = rincianBayar(tx.pembayaran, total);
  const kembali = tx.pembayaran?.diterima && tx.pembayaran.diterima > rinci.tunai && rinci.tunai > 0 ? tx.pembayaran.diterima - rinci.tunai : 0;
  return (
    <>
      <h1 className="tb-judul">Tanda terima emas</h1>
      <div className="tb-grid sama">
        <div className="tb-kolom">
          <section className="card">
            <h2 className="tb-judul-baris">
              Emas yang diserahkan
              <small>{tx.beli.length} keping</small>
            </h2>
            <ul className="tb-keping">
              {tx.beli.map((b) => (
                <li key={b.id}>
                  <Centang
                    checked={diterima.has(b.id)}
                    onChange={(v) =>
                      setDiterima((s) => {
                        const n = new Set(s);
                        if (v) n.add(b.id);
                        else n.delete(b.id);
                        return n;
                      })
                    }
                  >
                    <b>{namaKeping(b)}</b>
                    <small>{b.serial ? `No. seri ${b.serial}` : 'Tanpa nomor seri'}</small>
                  </Centang>
                </li>
              ))}
            </ul>
            <p className="tb-catatan">
              {tx.pembayaran?.metode === 'bagi' && tx.pembayaran.bagian?.length
                ? `Pembayaran ${rupiah(total)} sudah diterima dalam ${tx.pembayaran.bagian.length} pembayaran: ${tx.pembayaran.bagian.map((b) => `${b.cara} ${rupiah(b.jumlah)}`).join(', ')}`
                : tx.pembayaran?.metode === 'campuran'
                ? `Pembayaran ${rupiah(total)} sudah diterima: tunai ${rupiah(rinci.tunai)} dan transfer ${rupiah(rinci.transfer)}`
                : `Pembayaran ${tx.pembayaran?.metode === 'transfer' ? 'transfer' : 'tunai'} ${rupiah(total)} sudah diterima`}
              {kembali ? ` · kembalian ${rupiah(kembali)}` : ''}.
            </p>
          </section>
          {rating}
        </div>
        <section className="card">
          <h2>Tanda terima</h2>
          <p className="tb-catatan">Dengan tanda tangan, Anda menyatakan sudah menerima semua emas dalam keadaan baik, nomor seri sesuai daftar, dan kemasan utuh.</p>
          <div className="sapa-isian">
            <label>Tanda tangan Anda</label>
            <SignaturePad onChange={setSig} />
          </div>
          <button
            className="btn block"
            disabled={busy || !semua || !sig}
            onClick={async () => {
              setBusy(true);
              await post('receipt', { signature: sig, konfirmasi: semua });
              setBusy(false);
            }}
          >
            Selesai
          </button>
          {!semua && <p className="tb-catatan center">Centang setiap keping yang sudah Anda terima.</p>}
        </section>
      </div>
    </>
  );
}
