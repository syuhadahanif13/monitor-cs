import { useContext, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { DOC_SHORT, LM_KONDISI_LABEL, LM_MEREK_LABEL, laporanPdfUrl, METODE_BAYAR_LABEL, STATUS_LABEL, finalPhase, subNo, gram, gramasi, hargaItem, kadar, kadarAcuan, nilaiPhase, persen, rincianBayar, meteraiMilikPribadi, nilaiEmasTx, potonganTx, rupiah, teksSni, terbilang, totalTx, tahapXrf, itemSelesai, karatAcuan, type Item, type Phase, type PhaseData, jumlahSplit, type Ownership, type Transaction, identitas, tanggalPanjang, potonganMeterai, potonganTransfer, jenisAlur } from '@rajaemas/shared';
import { api, fmtDate } from '../../api';
import { Brand, PrintBar, Qr } from '../../components/ui';
import { COMPANY } from '../../config';
import { TitikTembak } from '../../components/customer';
import RekeningBeli from '../../components/RekeningBeli';
import { DalamBerkas } from '../../components/berkas';

export default function Nota({ slug: slugProp }: { slug?: string }) {
  const params = useParams();
  const slug = slugProp ?? params.slug ?? '';
  const [tx, setTx] = useState<NotaTx | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    api<NotaTx>(`/api/public/nota/${slug}`, { auth: false }).then(setTx, (e) => setErr(e.message));
  }, [slug]);
  if (err) return <div className="doc">{err}</div>;
  if (!tx) return <div className="doc muted">Memuat…</div>;
  if (tx.jenis === 'beli') return <NotaBeli tx={tx} />;
  return <NotaJual tx={tx} />;
}

type NotaTx = Transaction & { kepemilikan?: Ownership | null; branchTelepon?: string | null };

const kotak = (on: boolean) => <span className="nota-cek">{on ? '☑' : '☐'}</span>;

/** Voided after payment: a stamp over the nota and the reason at the top. */
function TidakBerlaku({ tx }: { tx: Transaction }) {
  if (!tx.invalid) return null;
  return (
    <>
      <div className="nota-void-cap" aria-hidden>
        TIDAK BERLAKU
      </div>
      <div className="nota-void">
        <b>⛔ Nota ini TIDAK BERLAKU</b> sejak {new Date(tx.invalid.at).toLocaleString('id-ID')}
        {tx.invalid.oleh ? ` (dibatalkan oleh ${tx.invalid.oleh})` : ''}. Alasan: {tx.invalid.alasan}
      </div>
    </>
  );
}

/** One signature box at the foot of the nota: title, signature (or empty), name under the line. */
function KotakTtd({ judul, ttd, nama, peran, tanpaNama = false, kosong = 'belum ditandatangani' }: { judul: string; ttd?: string | null; nama?: string | null; /** omitted: no role line under the name */ peran?: string; /** staff boxes print no name (MOM 29-12-2026 poin 9) */ tanpaNama?: boolean; kosong?: string }) {
  return (
    <div className="nota-ttd-kotak">
      <div className="nota-ttd-judul">{judul}</div>
      <div className="nota-ttd-img">{ttd ? <img src={ttd} alt={`Tanda tangan ${peran ?? judul}`} /> : <span className="muted">{kosong}</span>}</div>
      <div className="nota-ttd-nama">
        {tanpaNama ? <b>&nbsp;</b> : <b>{nama || '…………………'}</b>}
        {peran && <small>{peran}</small>}
      </div>
    </div>
  );
}

/**
 * Nota pembelian (we buy the customer's gold), laid out like the branch's paper nota: letterhead, customer and
 * nota number, items, totals and payment, the notes the seller agrees to, and three signatures in order:
 * customer (Disetujui) → CS (Dibayar, role only) → Head Store (Penanggung Jawab, no name or role): staff names are not printed. Kept to one page when printed.
 */
function NotaJual({ tx }: { tx: NotaTx }) {
  const total = totalTx(tx, 'final');
  const transfer = !!tx.bank;
  const idn = identitas(tx.customer);
  const own = tx.kepemilikan ?? null;
  const asal = own?.asal ?? '';
  const tanggal = new Date(tx.completedAt ?? tx.createdAt).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
  return (
    <>
      <PrintBar />
      <DokumenAnda tx={tx} />
      <div className={`doc nota-rei ${tx.items.length > 16 ? 'padat sangat-padat' : tx.items.length > 8 ? 'padat' : ''} ${tx.invalid ? 'void' : ''}`}>
        <TidakBerlaku tx={tx} />
        <div className="nota-kop">
          <div>
            <h1>{tx.branch.nama.toUpperCase()}</h1>
            <div>{tx.branch.alamat}</div>
            {tx.branchTelepon && <div>{tx.branchTelepon}</div>}
            <div>www.rajaemasindonesia.co.id</div>
          </div>
          <div className="nota-logo">
            <Brand />
          </div>
        </div>

        <div className="nota-atas">
          <div className="nota-customer">
            <div className="nota-sub">Customer</div>
            <dl>
              <dt>Nama</dt>
              <dd>{tx.customer.nama}</dd>
              <dt>KTP/SIM/Passport</dt>
              <dd>
                {idn.nomor} <small className="muted">({idn.dokumen})</small>
              </dd>
              <dt>Alamat</dt>
              <dd>{tx.customer.alamat ?? '–'}</dd>
              <dt>No. Hp</dt>
              <dd>{tx.customer.hp || '–'}</dd>
            </dl>
          </div>
          <div className="nota-judul">
            <h2>Nota Pembelian</h2>
            <dl>
              <dt>Nomor</dt>
              <dd>{tx.no}</dd>
              <dt>Tanggal</dt>
              <dd>{tanggal}</dd>
              <dt>Status</dt>
              <dd>
                <b style={{ color: tx.status === 'lunas' ? 'var(--ok)' : 'var(--gold)' }}>{tx.status === 'lunas' ? 'LUNAS' : STATUS_LABEL[tx.status].toUpperCase()}</b>
              </dd>
            </dl>
          </div>
        </div>

        <table className="nota-item">
          <thead>
            <tr>
              <th>No</th>
              <th>Tipe Material</th>
              <th className="num">Berat</th>
              <th className="num">@Harga</th>
              <th className="num">Total Harga</th>
            </tr>
          </thead>
          <tbody>
            {tx.items.map((it) => {
              const p = finalPhase(it);
              const h = hargaItem(tx, it, p);
              return (
                <tr key={it.id}>
                  <td>{it.no}</td>
                  <td>
                    {it.reportUrl ? (
                      <a href={laporanPdfUrl(it.reportUrl)} target="_blank" rel="noreferrer" className="nota-item-link" title="Buka laporan uji XRF">
                        {it.jenis} {it.nama}
                      </a>
                    ) : (
                      <>
                        {it.jenis} {it.nama}
                      </>
                    )}{' '}
                    {h.kelas && <b>{h.kelas}</b>}
                    <span className="nota-kadar-singkat"> · {persen(kadarAcuan(p))} · SNI {teksSni(kadarAcuan(p))}</span>
                    <small className="muted">
                      {' '}
                      {it.lmMerek && it.lmKondisi ? ` · ${LM_MEREK_LABEL[it.lmMerek]} (${LM_KONDISI_LABEL[it.lmKondisi].toLowerCase()})` : ''}
                      {it.lmMerek === 'rei' && it.lmSerial ? ` · no. seri ${it.lmSerial}` : ''}
                      {it.awal.acuan?.sumber === 'lm' ? ` · no. seri ${it.awal.acuan.serial} · tanpa uji XRF` : ''}
                      · kadar {persen(kadarAcuan(p))} · kode SNI {teksSni(kadarAcuan(p))} · berat {it.awal.acuan?.sumber === 'lm' ? 'tertera' : 'kotor'} {gram(p.berat)}
                      {p.nonEmas > 0 ? ` · non-emas ${gram(p.nonEmas)}` : ''}
                      {(it.parts ?? []).length > 0 ? ` · termasuk ${(it.parts ?? []).map((pt, i) => `${subNo(it.no, i)} ${pt.nama}`).join(', ')}` : ''}
                    </small>
                  </td>
                  <td className="num">{gram(Math.max(0, (p.berat ?? 0) - p.nonEmas))}</td>
                  <td className="num">{rupiah(h.perGram)}</td>
                  <td className="num">{rupiah(nilaiPhase(tx, it, p))}</td>
                </tr>
              );
            })}
          </tbody>
        </table>

        <NotaXrf tx={tx} />

        <div className="nota-bawah">
          <div className="nota-bayar">
            <div className="nota-metode">
              <span>{kotak(!transfer)} Cash</span>
              <span>{kotak(transfer)} Transfer</span>
              <span>{kotak(false)} Lainnya</span>
            </div>
            {tx.bank && tx.bank2 && jumlahSplit(total, tx.split) ? (
              ([tx.bank, tx.bank2] as const).map((b, i) => (
                <div className="nota-rek" key={b.norek + i}>
                  <span>
                    Rek {i + 1} : <b>{b.norek}</b>
                  </span>
                  <span>
                    Bank : <b>{b.bank}</b>
                  </span>
                  <span>
                    A.N : <b>{b.atasNama}</b>
                    {b.hubungan && <> ({b.hubungan.toLowerCase()} penjual)</>}
                  </span>
                  <span>
                    Jumlah : <b>{rupiah(jumlahSplit(total, tx.split)![i])}</b>
                  </span>
                </div>
              ))
            ) : (
              <div className="nota-rek">
                <span>
                  No Rek : <b>{tx.bank?.norek ?? '……………'}</b>
                </span>
                <span>
                  Bank : <b>{tx.bank?.bank ?? '……………'}</b>
                </span>
                <span>
                  A.N : <b>{tx.bank?.atasNama ?? '……………'}</b>
                </span>
              </div>
            )}
            <div className="muted nota-terbilang">Terbilang: {terbilang(total)} rupiah</div>
          </div>
          <table className="nota-total">
            <tbody>
              <tr>
                <td>Sub Total</td>
                <td className="num">{rupiah(nilaiEmasTx(tx, 'final'))}</td>
              </tr>
              {/* only the fees this sale has: no materai below Rp5 juta, no bank fee for cash/BCA */}
              {(potonganTx(tx) > 0 || meteraiMilikPribadi(tx)) && (
                <tr>
                  <td>{[potonganTransfer(tx) > 0 && 'Biaya Adm Bank', (potonganMeterai(tx) > 0 || meteraiMilikPribadi(tx)) && 'Materai'].filter(Boolean).join(' & ')}</td>
                  <td className="num">
                    {potonganTx(tx) ? `− ${rupiah(potonganTx(tx))}` : rupiah(0)}
                    {meteraiMilikPribadi(tx) && <div style={{ fontSize: '.85em' }}>Materai milik pribadi</div>}
                  </td>
                </tr>
              )}
              <tr className="grand">
                <td>Grand Total</td>
                <td className="num">{rupiah(total)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="nota-note">
          <b>Note :</b>
          <ol>
            <li>Barang yang dimaksud di dalam nota ini adalah berupa Perhiasan, Logam Mulia, dan/atau Jenis Logam Lainnya.</li>
            <li>Barang yang telah dibeli/dijual tidak dapat dikembalikan.</li>
            <li>Barang yang kami beli/jual harus disertai data pribadi penjual/pembeli seperti KTP/SIM/Passport.</li>
            <li>
              Kami tidak bertanggung jawab baik secara hukum pidana maupun hukum perdata apabila di kemudian hari diketahui dan/atau terbukti barang
              tersebut merupakan hasil tindak pidana (barang hasil pencurian/penipuan/hasil tambang ilegal/lainnya) atau dalam sengketa.
            </li>
            <li>
              Kami berhak menerima ganti kerugian apabila di kemudian hari barang tersebut menimbulkan permasalahan dan/atau diperoleh dengan cara yang
              bertentangan dengan ketentuan hukum yang berlaku.
            </li>
            <li>Penjual telah menyetujui barang yang akan dijual untuk dicek, dipatahkan, dirusak, ataupun dibongkar.</li>
            <li>
              Barang yang dijual atau dibeli tersebut merupakan barang milik: {kotak(own?.status === 'Milik sendiri')} Pribadi{' '}
              {kotak(!!own && own.status !== 'Milik sendiri')} Lainnya{own?.pemilik ? ` (${own.pemilik}${own.hubungan ? `, ${own.hubungan}` : ''})` : ''} (wajib
              disertai kuasa jual bermeterai dari pemilik asli).
            </li>
            <li>
              Asal usul perolehan barang: {kotak(/beli/i.test(asal))} Beli {kotak(/warisan/i.test(asal))} Warisan{' '}
              {kotak(!!asal && !/beli|warisan/i.test(asal))} Lainnya{asal && !/beli|warisan/i.test(asal) ? ` (${asal})` : ''}
            </li>
            <li>
              Pembayaran transaksi hanya dilakukan melalui rekening resmi atas nama PT Raja Emas Indonesia / PT Emas Murni Asli. Perusahaan tidak
              bertanggung jawab atas transaksi atau pembayaran yang dilakukan oleh rekening pribadi.
            </li>
          </ol>
          <div className="nota-note-bawah">
            <div className="nota-note-ttd">
              {tx.signatureUrl && <img src={tx.signatureUrl} alt="Tanda tangan penjual" />}
              <div>{tx.customer.nama}</div>
            </div>
          </div>
        </div>

        <div className="nota-ttd">
          <KotakTtd judul="Dibayar Oleh" ttd={tx.ttdCs?.url} tanpaNama peran="Customer Service" />
          <KotakTtd judul="Disetujui Oleh" ttd={tx.signatureUrl} nama={tx.customer.nama} peran="Penjual" />
          <KotakTtd judul="Penanggung Jawab" ttd={tx.headStore?.ttdUrl} tanpaNama />
        </div>
        {tx.documents.length > 0 && (
          <div className="nota-dokumen">
            Dokumen bertanda tangan elektronik:{' '}
            {tx.documents.map((d, i) => (
              <span key={d.no}>
                {i > 0 && ' · '}
                <a href={d.url} target="_blank" rel="noreferrer">
                  {d.no}
                </a>
              </span>
            ))}{' '}
            — buka untuk memeriksa keasliannya.
          </div>
        )}

        <div className="nota-kaki">
          <Qr value={tx.notaUrl ? location.origin + tx.notaUrl : location.href} size={70} />
          <span>Pindai untuk memeriksa keaslian nota ini di sistem Raja Emas. Dokumen terbit otomatis dan sah tanpa tanda tangan basah.</span>
          <span className="grow" />
          <span>Halaman 1 dari 1</span>
        </div>
      </div>
      {!tx.invalid && <FotoPengecekan tx={tx} />}
      <div className="noprint" style={{ textAlign: 'center', marginBottom: 30 }}>
        <button className="btn" onClick={() => print()}>
          Simpan / cetak PDF
        </button>
      </div>
    </>
  );
}

/** Nota for a purchase: gold bars sold to the customer (LM Raja Emas or another brand), serial numbers, payment and handover. */
function NotaBeli({ tx }: { tx: Transaction }) {
  const total = totalTx(tx, 'final');
  const m = tx.pembayaran?.metode;
  const rinci = rincianBayar(tx.pembayaran, total);
  const kembalian = tx.pembayaran?.diterima && rinci.tunai > 0 && tx.pembayaran.diterima > rinci.tunai ? tx.pembayaran.diterima - rinci.tunai : 0;
  // PO paid, bars not handed over yet: this page is the order receipt (bukti pemesanan)
  const pesanan = !!tx.po && tx.status !== 'lunas';
  return (
    <>
      <PrintBar />
      <DokumenAnda tx={tx} />
      <div className={`doc nota-rei-beli ${tx.invalid ? 'void' : ''}`}>
        <TidakBerlaku tx={tx} />
        <div className="head">
          <div style={{ background: 'var(--maroon)', color: '#fff', padding: '10px 14px', borderRadius: 10 }}>
            <Brand />
          </div>
          <div style={{ textAlign: 'right', fontSize: 12 }}>
            <div className="muted" style={{ maxWidth: 320 }}>
              {COMPANY.alamat}
            </div>
          </div>
        </div>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ letterSpacing: '.12em' }}>{pesanan ? 'BUKTI PEMESANAN LOGAM MULIA (PO)' : 'NOTA PENJUALAN LOGAM MULIA'}</h2>
          <b style={{ color: tx.status === 'lunas' ? 'var(--ok)' : 'var(--gold)' }}>
            {tx.status === 'lunas'
              ? 'LUNAS · BARANG DITERIMA'
              : pesanan && tx.status === 'dibayar'
                ? tx.po!.tibaAt
                  ? 'LUNAS · BARANG SIAP DIAMBIL'
                  : 'LUNAS · MENUNGGU BARANG'
                : tx.status === 'dibayar'
                  ? 'LUNAS · MENUNGGU SERAH TERIMA'
                  : STATUS_LABEL[tx.status].toUpperCase()}
          </b>
        </div>
        <div className="row" style={{ fontSize: 14, margin: '12px 0 24px' }}>
          <div className="grow">
            <div className="eyebrow">Pembeli</div>
            <b>{tx.customer.nama}</b>
            <div>{tx.customer.hp}</div>
            <div>
              {identitas(tx.customer).label} {identitas(tx.customer).nomor}
            </div>
          </div>
          <div className="grow">
            <div className="eyebrow">Dokumen</div>
            No. <b>{tx.no}</b>
            <div>{fmtDate(tx.completedAt ?? tx.createdAt)}</div>
            <div>Pembayaran: {m ? METODE_BAYAR_LABEL[m] : '–'}</div>
            {tx.po && (
              <div>
                Pre-order · perkiraan tiba <b>{tanggalPanjang(tx.po.estimasi)}</b>
              </div>
            )}
            {m === 'bagi' &&
              tx.pembayaran?.bagian?.map((b, i) => (
                <div key={i} className="muted">
                  {i + 1}. {b.cara === 'tunai' ? 'Tunai' : 'Transfer'} {rupiah(b.jumlah)}
                </div>
              ))}
          </div>
          <div className="grow">
            <div className="eyebrow">Gerai</div>
            <b>{tx.branch.nama}</b>
            <div className="muted">{tx.branch.alamat}</div>
            <div>Petugas: {tx.staff.nama}</div>
          </div>
        </div>
        <table>
          <thead>
            <tr>
              <th>No</th>
              <th>Uraian barang</th>
              <th>Nomor seri</th>
              <th style={{ textAlign: 'right' }}>Harga</th>
            </tr>
          </thead>
          <tbody>
            {tx.beli.map((b) => (
              <tr key={b.id}>
                <td>{b.no}</td>
                <td>
                  {b.nama}
                  <div className="muted" style={{ fontSize: 12 }}>
                    {[b.sku, b.sku && 'emas 24 karat (99,99%)', gramasi(b.berat)].filter(Boolean).join(' · ')}
                  </div>
                </td>
                <td>
                  {b.serial ? <b style={{ letterSpacing: 1 }}>{b.serial}</b> : b.tanpaSerial ? 'tanpa nomor seri' : 'dicatat saat diambil'}
                </td>
                <td style={{ textAlign: 'right' }}>{rupiah(b.harga)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row" style={{ justifyContent: 'space-between', borderTop: '2px solid var(--ink)', marginTop: 20, paddingTop: 12 }}>
          <b>Total dibayar pembeli</b>
          <b style={{ fontSize: 20 }}>{rupiah(total)}</b>
        </div>
        <div className="muted" style={{ textAlign: 'right', fontStyle: 'italic', fontSize: 13 }}>
          {terbilang(total)} rupiah
        </div>
        <RekeningBeli rekening={tx.rekeningBeli} judul="Rekening perusahaan untuk pembayaran transfer" />
        <p style={{ fontSize: 14 }}>
          {tx.paidAt
            ? `Pembayaran ${m ? METODE_BAYAR_LABEL[m].toLowerCase() : ''} diterima ${new Date(tx.paidAt).toLocaleString('id-ID')}${
                m === 'campuran' && tx.pembayaran?.tunai != null ? ` (tunai ${rupiah(rinci.tunai)}, transfer ${rupiah(rinci.transfer)})` : ''
              }${kembalian ? ` (uang tunai diterima ${rupiah(tx.pembayaran!.diterima!)}, kembalian ${rupiah(kembalian)})` : ''}.`
            : 'Pembayaran belum diterima — dokumen ini bukan bukti pembayaran.'}
          {tx.status === 'lunas' && tx.receivedAt
            ? ` Pembeli telah menerima logam mulia dengan nomor seri di atas dan menandatangani serah terima pada ${new Date(tx.receivedAt).toLocaleString('id-ID')}.`
            : ''}
        </p>
        {tx.paidProofUrl && tx.pembayaran?.metode !== 'tunai' && (
          <div style={{ margin: '16px 0' }}>
            <div className="eyebrow">Bukti transfer</div>
            {tx.paidProofUrl.endsWith('.pdf') ? (
              <a href={tx.paidProofUrl} target="_blank">
                Buka bukti transfer (PDF)
              </a>
            ) : (
              <img src={tx.paidProofUrl} alt="Bukti transfer" style={{ maxWidth: 260, maxHeight: 320, border: '1px solid var(--line)', borderRadius: 8, marginTop: 6 }} />
            )}
          </div>
        )}
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-end', marginTop: 30 }}>
          <div>
            <Qr value={tx.notaUrl ? location.origin + tx.notaUrl : location.href} size={90} />
          </div>
          <div style={{ textAlign: 'center' }}>
            <div>Pembeli (persetujuan),</div>
            {tx.signatureUrl && <img src={tx.signatureUrl} style={{ height: 70, maxWidth: 170, objectFit: 'contain' }} alt="Tanda tangan persetujuan" />}
            <div style={{ borderTop: '1px solid var(--ink)', paddingTop: 4, minWidth: 150 }}>
              <b>{tx.customer.nama}</b>
            </div>
          </div>
          <div style={{ textAlign: 'center' }}>
            <div>Barang diterima,</div>
            {tx.receiptSignatureUrl ? (
              <img src={tx.receiptSignatureUrl} style={{ height: 70, maxWidth: 170, objectFit: 'contain' }} alt="Tanda tangan serah terima" />
            ) : (
              <div style={{ height: 70, display: 'grid', placeItems: 'center' }} className="muted">
                belum
              </div>
            )}
            <div style={{ borderTop: '1px solid var(--ink)', paddingTop: 4, minWidth: 150 }}>
              <b>{tx.customer.nama}</b>
            </div>
          </div>
          <div style={{ textAlign: 'center' }}>
            <div>Diterbitkan oleh,</div>
            {tx.ttdCs ? (
              <img src={tx.ttdCs.url} style={{ height: 70, maxWidth: 170, objectFit: 'contain' }} alt="Tanda tangan CS" />
            ) : (
              <div style={{ height: 70 }} />
            )}
            <div style={{ borderTop: '1px solid var(--ink)', paddingTop: 4, minWidth: 150 }}>
              <b>{tx.ttdCs?.nama ?? tx.staff.nama}</b>
            </div>
          </div>
        </div>
        {pesanan && (
          <p style={{ fontSize: 14 }}>
            Logam mulia di atas dipesan (pre-order) dengan harga terkunci dan dibayar lunas; pesanan yang sudah dibayar tidak dapat dibatalkan. Barang diambil di{' '}
            {tx.branch.nama} setelah Raja Emas mengabari bahwa barang sudah tiba, dengan menunjukkan identitas yang sama dan bukti pemesanan ini. Nomor seri dicatat
            dan dicocokkan saat serah terima.
          </p>
        )}
        <p className="muted" style={{ fontSize: 11, marginTop: 30 }}>
          {pesanan
            ? 'Dokumen ini terbit otomatis dari sistem Raja Emas dan sah tanpa tanda tangan basah. Simpan sebagai bukti pemesanan dan pembayaran; nota dengan nomor seri berlaku setelah barang diserahkan.'
            : 'Dokumen ini terbit otomatis dari sistem Raja Emas dan sah tanpa tanda tangan basah. Simpan sebagai bukti pembelian dan bukti kepemilikan logam mulia dengan nomor seri di atas.'}
        </p>
      </div>
      <div className="noprint" style={{ textAlign: 'center', marginBottom: 30 }}>
        <button className="btn" onClick={() => print()}>
          Simpan / cetak PDF
        </button>
      </div>
    </>
  );
}

/** The phase whose results the customer sees, once CS settled the kadar or the item is done (null before that). */
function fasePelanggan(it: Item): PhaseData | null {
  const p = finalPhase(it);
  const phase: Phase = p === it.validasi ? 'validasi' : 'awal';
  return p.acuan != null || itemSelesai(p, phase, jenisAlur(it) ?? undefined) ? p : null;
}

/** Every XRF shot of each item and their average, inside the nota (printed with it). */
function NotaXrf({ tx }: { tx: Transaction }) {
  const baris = tx.items.flatMap((it) => {
    const p = fasePelanggan(it);
    return p ? tahapXrf(p).map((t) => ({ it, t })) : [];
  });
  if (!baris.length) return null;
  const kolom = Math.max(...baris.map((b) => b.t.titik.length));
  return (
    <>
      <div className="nota-xrf-judul">Hasil uji XRF (kadar emas per tembakan)</div>
      <table className="nota-xrf-tabel">
        <thead>
          <tr>
            <th>Item</th>
            {Array.from({ length: kolom }, (_, i) => (
              <th key={i} className="num">
                {i + 1}
              </th>
            ))}
            <th className="num">Rata-rata</th>
          </tr>
        </thead>
        <tbody>
          {baris.map(({ it, t }) => (
            <tr key={it.id + t.judul}>
              <td>
                {it.no}. {it.nama}
                {t.judul !== 'Uji XRF' && <small> · {t.judul}</small>}
              </td>
              {Array.from({ length: kolom }, (_, i) => (
                <td key={i} className="num">
                  {t.titik[i] ? persen(t.titik[i].au) : ''}
                </td>
              ))}
              <td className="num">
                <b>{persen(t.rata)}</b>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

/**
 * The pictures of the check, under the nota on the same page (one link for the customer): per item the tray photo,
 * the scale, every XRF shot with its reading and the water scale. Printed on a page of its own.
 */
function FotoPengecekan({ tx }: { tx: Transaction }) {
  const items = tx.items.flatMap((it) => {
    const p = fasePelanggan(it);
    return p ? [{ it, p }] : [];
  });
  if (!items.length) return null;
  return (
    <div className="doc foto-cek">
      <h3>Hasil pengecekan · {tx.no}</h3>
      {items.map(({ it, p }) => {
        const tahap = tahapXrf(p);
        const ka = kadarAcuan(p);
        return (
          <section key={it.id} className="foto-cek-item">
            <div className="foto-cek-kepala">
              <b>
                Item {it.no} · {it.nama}
              </b>
              <span>
                {gram(p.berat)} · kadar {persen(ka)}
                {karatAcuan(p) != null ? ` (${karatAcuan(p)}K)` : ''}
              </span>
            </div>
            <div className="foto-cek-grid">
              {p.foto && <Foto src={p.foto} label="Foto barang" />}
              {p.beratFoto && <Foto src={p.beratFoto} label={`Timbangan · ${gram(p.berat)}`} />}
            </div>
            {tahap.map((t) => (
              <div key={t.judul}>
                <div className="foto-cek-sub">
                  {t.judul} · rata-rata <b>{persen(t.rata)}</b> dari {t.titik.length} tembakan
                </div>
                <div className="foto-cek-grid">
                  {t.titik.map((x, i) =>
                    x.fotoUrl ? (
                      <figure key={x.id}>
                        <TitikTembak src={x.fotoUrl} kecil />
                        <figcaption>
                          Tembakan {i + 1} · <b>{persen(x.au)}</b>
                        </figcaption>
                      </figure>
                    ) : (
                      <figure key={x.id} className="tanpa-foto">
                        <div>{persen(x.au)}</div>
                        <figcaption>Tembakan {i + 1}</figcaption>
                      </figure>
                    ),
                  )}
                </div>
              </div>
            ))}
            {(p.airs ?? []).some((a) => a.foto) && (
              <div className="foto-cek-grid">
                {(p.airs ?? []).map((a, i) => a.foto && <Foto key={a.id} src={a.foto} label={`Timbangan air #${i + 1} · ${persen(a.kadar)}`} />)}
              </div>
            )}
            {it.reportUrl && (
              <a className="noprint foto-cek-laporan" href={laporanPdfUrl(it.reportUrl)} target="_blank" rel="noreferrer">
                <span className="ms" aria-hidden>
                  science
                </span>{' '}
                Laporan uji XRF item {it.no} (PDF)
              </a>
            )}
          </section>
        );
      })}
    </div>
  );
}

function Foto({ src, label }: { src: string; label: string }) {
  return (
    <figure>
      <a href={src} target="_blank" rel="noreferrer">
        <img src={src} alt={label} loading="lazy" />
      </a>
      <figcaption>{label}</figcaption>
    </figure>
  );
}

/**
 * Every document of the transaction, at the top of the nota page (not printed). The WhatsApp message carries one
 * link (an approved template has a fixed number of variables): this page, and from here the XRF reports and the
 * signed letters the customer should keep.
 */
function DokumenAnda({ tx }: { tx: Transaction }) {
  const dalamBerkas = useContext(DalamBerkas);
  const xrf = tx.items.filter((it) => it.reportUrl);
  if (dalamBerkas || (!xrf.length && !tx.documents.length)) return null;
  const berkas = tx.notaUrl?.replace(/^\/nota\//, '/berkas/');
  return (
    <div className="noprint dokumen-anda">
      <b>Dokumen transaksi {tx.no}</b>
      <ul>
        {berkas && (
          <li>
            <a href={berkas} target="_blank" rel="noreferrer">
              <span className="ms" aria-hidden>library_books</span> Semua dokumen dalam satu file
            </a>
          </li>
        )}
        <li>
          <span className="ms" aria-hidden>receipt_long</span> Nota (halaman ini)
        </li>
        {xrf.map((it) => (
          <li key={it.id}>
            <a href={laporanPdfUrl(it.reportUrl!)} target="_blank" rel="noreferrer">
              <span className="ms" aria-hidden>science</span> Laporan uji XRF item {it.no}
              {it.nama ? ` · ${it.nama}` : ''}
            </a>
          </li>
        ))}
        {tx.documents.map((d) => (
          <li key={d.no}>
            <a href={d.url} target="_blank" rel="noreferrer">
              <span className="ms" aria-hidden>description</span> {DOC_SHORT[d.kind]} · {d.no}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
