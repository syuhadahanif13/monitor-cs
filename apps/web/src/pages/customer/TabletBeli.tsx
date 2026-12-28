// Customer tablet for a purchase (jenis 'beli'), Figma "Sistem Antrian Cabang" (Des 2026): the order fills
// live while CS records the bars, the customer picks how to pay and signs the purchase agreement, waits for
// CS to confirm the payment, then ticks every bar received and signs the handover.
import { useState, type ReactNode } from 'react';
import { METODE_BAYAR_LABEL, beliPerluFinance, gramasi, kurangSerial, pernyataanPembelian, pernyataanPemesanan, tanggalPanjang, rincianBayar, rupiah, terbilang, totalTx, type BeliItem, type MetodeBayar, type Transaction } from '@rajaemas/shared';
import { Timeline } from '../../components/customer';
import TidakJadi from '../../components/TidakJadi';
import { Baris, Centang } from './TabletKit';
import RekeningBeli from '../../components/RekeningBeli';
import { DaftarPembayaran } from '../../components/BuktiBagian';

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
      <h1 className="tb-judul">{tx.po ? 'Rincian pesanan (PO)' : 'Rincian pesanan'}</h1>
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
        <p className="tb-catatan">
          {tx.po
            ? `Pre-order: logam mulia belum tersedia di store${tx.po.estimasi ? ` dan diperkirakan tiba ${tanggalPanjang(tx.po.estimasi)}` : ''}. Anda melunasi sekarang dengan harga hari ini, lalu mengambilnya di store ini; nomor seri dicatat saat diambil. Setelah pesanan lengkap, surat pemesanan tampil di layar ini.`
            : 'Petugas mencatat setiap keping beserta nomor serinya. Setelah pesanan lengkap, surat persetujuan pembelian tampil di layar ini.'}
        </p>
      </section>
      <div className="tb-tengah tb-riwayat">
        <Timeline entries={tx.timeline} />
      </div>
    </>
  );
}

/** One row per payment, read-only (Figma "Surat persetujuan pembelian"): Tunai / Transfer bank, account, amount. */
function MetodeBaca({ tx }: { tx: Transaction }) {
  const p = tx.pembayaran!;
  const total = totalTx(tx, 'final');
  const rek = tx.rekeningBeli ?? [];
  const label = (untuk?: string) => (untuk === 'lm_rei' ? 'LM Raja Emas' : untuk === 'lain' ? 'LM brand lain' : '');
  const rows: { cara: 'tunai' | 'transfer'; jumlah: number; untuk?: 'lm_rei' | 'lain' }[] =
    p.metode === 'bagi' && p.bagian?.length
      ? p.bagian
      : p.metode === 'tunai' || !rek.length
        ? [{ cara: p.metode === 'tunai' ? 'tunai' : 'transfer', jumlah: total }]
        : rek.map((r) => ({ cara: 'transfer' as const, jumlah: r.jumlah, untuk: r.untuk }));
  const tunai = rows.filter((r) => r.cara === 'tunai').reduce((s, r) => s + r.jumlah, 0);
  return (
    <>
      <ul className="tb-bayar-baca">
        {rows.map((r, i) => {
          const rk = r.cara === 'transfer' ? (rek.find((x) => x.untuk === r.untuk) ?? (rek.length === 1 ? rek[0] : null)) : null;
          const sub = [rk && `${rk.bank} · ${rk.norek}`, rek.length > 1 && label(r.untuk)].filter(Boolean).join(' · ');
          return (
            <li key={i}>
              <span className="ms" aria-hidden>
                {r.cara === 'tunai' ? 'payments' : 'account_balance'}
              </span>
              <div>
                <b>{r.cara === 'tunai' ? 'Tunai' : 'Transfer bank'}</b>
                {sub && <small>{sub}</small>}
              </div>
              <span>{rupiah(r.jumlah)}</span>
            </li>
          );
        })}
      </ul>
      <p className="tb-info">
        <span className="ms" aria-hidden>info</span>
        <span>
          {tunai > 0
            ? `Serahkan uang tunai ${rupiah(tunai)} kepada petugas di counter.${tunai < total ? ' Transfer sisanya ke rekening di atas.' : ''}`
            : 'Transfer ke rekening resmi Raja Emas di atas. Logam mulia diserahkan setelah dana diterima.'}
        </span>
      </p>
    </>
  );
}

/** Step "persetujuan": order + agreement on the left; the payment method set by CS (read-only) and signature on the right. */
export function BeliApproval({ tx, post, SignaturePad }: { tx: Transaction; post: Post; SignaturePad: Pad }) {
  const metode: MetodeBayar | null = tx.pembayaran?.metode ?? null;
  const [sig, setSig] = useState<string | null>(null);
  const [setuju, setSetuju] = useState(false);
  const [busy, setBusy] = useState(false);
  const [batal, setBatal] = useState(false);
  const total = totalTx(tx, 'final');
  return (
    <>
      <h1 className="tb-judul">{tx.po ? 'Surat pemesanan logam mulia (PO)' : 'Surat persetujuan pembelian'}</h1>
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
            {(tx.po ? pernyataanPemesanan(metode ?? 'tunai', tx.po.estimasi) : pernyataanPembelian(metode ?? 'tunai')).map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ol>
          <Centang checked={setuju} onChange={setSetuju}>
            {tx.po ? 'Saya menyetujui pesanan, harga, dan ketentuan pre-order di atas' : 'Saya menyetujui pesanan dan harga di atas'}
          </Centang>
        </section>
        <section className="card tb-rekening">
          <label className="tb-label">Metode pembayaran</label>
          {metode ? (
            <MetodeBaca tx={tx} />
          ) : (
            <div className="tb-menunggu">
              <span className="tb-putar kecil" aria-hidden />
              <div>
                <b>Petugas sedang memilih metode pembayaran</b>
                <span>Metode pembayaran tampil di sini sebentar lagi.</span>
              </div>
            </div>
          )}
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
              await post('approve', { setuju: true, signature: sig, pernyataan: setuju });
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

/**
 * Step "pembayaran" (Figma "Konfirmasi pembayaran"): the payment details on the left; on the right the status —
 * CS still recording it, then Head Store and Finance validating it.
 */
export function BeliPayment({ tx, rating }: { tx: Transaction; rating: ReactNode }) {
  const m = tx.pembayaran?.metode ?? 'tunai';
  const total = totalTx(tx, 'final');
  const rinci = rincianBayar(tx.pembayaran, total);
  const rek = tx.rekeningBeli ?? [];
  const diajukan = !!tx.masuk?.diajukanAt;
  // one row per payment: a split, cash + transfer, or a transfer to two company accounts
  const bagian =
    m === 'bagi' && tx.pembayaran?.bagian?.length
      ? diajukan && tx.buktiBagian?.length
        ? tx.buktiBagian
        : tx.pembayaran.bagian
      : m === 'campuran' && tx.pembayaran?.tunai != null
        ? [
            { cara: 'tunai' as const, jumlah: rinci.tunai },
            { cara: 'transfer' as const, jumlah: rinci.transfer },
          ]
        : m === 'transfer' && rek.length > 1
          ? rek.map((r) => ({ cara: 'transfer' as const, jumlah: r.jumlah, untuk: r.untuk }))
          : null;
  const satu = m === 'transfer' && rek.length === 1 ? rek[0] : null;
  return (
    <>
      <h1 className="tb-judul">Konfirmasi pembayaran</h1>
      <div className="tb-grid sama">
        <section className="card tb-bayar-detail">
          <h2>Detail pembayaran</h2>
          <div className="tb-bayar-total">
            <span>Total yang dibayar</span>
            <b>{rupiah(total)}</b>
          </div>
          {bagian ? (
            <DaftarPembayaran tx={tx} bagian={bagian.map(({ cara, jumlah, untuk }: { cara: 'tunai' | 'transfer'; jumlah: number; untuk?: 'lm_rei' | 'lain' }) => ({ cara, jumlah, untuk }))} rencana={!diajukan} />
          ) : (
            <Baris
              rows={[
                ['Metode pembayaran', METODE_BAYAR_LABEL[m]],
                ...(satu
                  ? ([
                      ['Bank tujuan', satu.bank],
                      ['Nomor rekening', satu.norek],
                      ['Rekening penerima', satu.atasNama],
                    ] as [string, string][])
                  : ([['Penerima', `${tx.staff.nama}, ${tx.counter.nama}`]] as [string, string][])),
              ]}
            />
          )}
        </section>
        <div className="tb-kolom">
          <section className="card tb-bayar-status">
            <h2>Status pembayaran</h2>
            <div className="tb-bayar-tunggu">
              <span className="tb-putar" aria-hidden />
              {diajukan ? (
                <>
                  <b>Menunggu validasi pembayaran</b>
                  <span>Pembayaran sedang divalidasi oleh head store{beliPerluFinance(tx.pembayaran) ? ' dan finance' : ''}.</span>
                </>
              ) : (
                <>
                  <b>Menunggu konfirmasi petugas</b>
                  <span>
                    {m === 'tunai'
                      ? 'Serahkan uang tunai kepada petugas. Petugas menghitung dan mencatat pembayaran Anda.'
                      : m === 'transfer'
                        ? 'Tunjukkan bukti transfer kepada petugas. Petugas sedang mengecek pembayaran Anda.'
                        : 'Serahkan bagian tunai (bila ada) dan tunjukkan setiap bukti transfer kepada petugas. Petugas sedang mengunggah bukti setiap pembayaran Anda.'}
                  </span>
                </>
              )}
            </div>
          </section>
          {rating}
        </div>
      </div>
    </>
  );
}

/** Step "tanda_terima": the customer ticks every bar received (serial on the pack) and signs the handover. */
export function BeliReceipt({ tx, post, SignaturePad, rating }: { tx: Transaction; post: Post; SignaturePad: Pad; rating: ReactNode }) {
  const [sig, setSig] = useState<string | null>(null);
  const [diterima, setDiterima] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  // PO pickup: the CS is still entering the serial numbers from the packs
  const menungguSerial = tx.beli.some(kurangSerial);
  const semua = !menungguSerial && tx.beli.length > 0 && tx.beli.every((b) => diterima.has(b.id));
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
                    checked={diterima.has(b.id) && !kurangSerial(b)}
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
                    <small>{b.serial ? `No. seri ${b.serial}` : kurangSerial(b) ? 'Petugas sedang mencatat nomor seri…' : 'Tanpa nomor seri'}</small>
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
          {!semua && <p className="tb-catatan center">{menungguSerial ? 'Menunggu petugas mencatat nomor seri setiap keping…' : 'Centang setiap keping yang sudah Anda terima.'}</p>}
        </section>
      </div>
    </>
  );
}
