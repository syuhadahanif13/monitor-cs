import { rupiah, type BagianBayar, type BuktiBagian, type Transaction } from '@rajaemas/shared';

/** Split (beli): every payment with its proof (transfer proof or cash photo). */
export default function BuktiBagianList({ bagian, no }: { bagian: BuktiBagian[]; no?: string }) {
  return (
    <div className="bukti-bagian">
      {bagian.map((b, i) => {
        const label = `Pembayaran ${i + 1} · ${b.cara === 'tunai' ? 'Tunai' : 'Transfer'}`;
        return (
          <div key={i} className="um-bukti-rek">
            <div className="um-bukti-label">
              {label} · <b>{rupiah(b.jumlah)}</b>
            </div>
            {b.url ? (
              <a href={b.url} target="_blank" rel="noreferrer" title={`Buka bukti ${label}`}>
                {/\.pdf(\?|$)/i.test(b.url) ? (
                  <span className="um-pdf">
                    <span className="ms" aria-hidden>
                      picture_as_pdf
                    </span>
                    Bukti transfer (PDF)
                  </span>
                ) : (
                  <img src={b.url} alt={`${b.cara === 'tunai' ? 'Foto uang tunai' : 'Bukti transfer'} ${i + 1}${no ? ` ${no}` : ''}`} />
                )}
              </a>
            ) : (
              <span className="um-pdf">{b.cara === 'tunai' ? 'Tanpa foto (demo)' : 'Tanpa bukti transfer'}</span>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The company account a split payment goes to: its own (untuk), else the order's only account. */
export function rekeningBagian(tx: Pick<Transaction, 'rekeningBeli'>, b: Pick<BagianBayar, 'untuk'>) {
  const rek = tx.rekeningBeli ?? [];
  return rek.find((r) => r.untuk === b.untuk) ?? (rek.length === 1 ? rek[0] : null);
}

const rek0 = (tx: Pick<Transaction, 'rekeningBeli'>, b: Pick<BagianBayar, 'untuk'>) => {
  const r = rekeningBagian(tx, b);
  return r ? (r.untuk === 'lm_rei' ? 'LM Raja Emas' : 'LM brand lain') : '';
};

/**
 * Figma "Split Payment": one row per payment — "Pembayaran n", Tunai / Transfer bank, who received the cash or the
 * account it went to, the amount, and the proof link once there is one.
 */
export function DaftarPembayaran({ tx, bagian, rencana = false }: { tx: Transaction; bagian: (BagianBayar & { url?: string | null })[]; rencana?: boolean }) {
  return (
    <ul className="bayar-daftar">
      {bagian.map((b, i) => {
        const rek = b.cara === 'transfer' ? rekeningBagian(tx, b) : null;
        return (
          <li key={i}>
            <div>
              <small>Pembayaran {i + 1}</small>
              <b>{b.cara === 'tunai' ? 'Tunai' : 'Transfer bank'}</b>
              <span>
                {b.cara === 'tunai' ? (rencana ? `Dibayar di counter${(tx.rekeningBeli?.length ?? 0) > 1 && rek0(tx, b) ? ` · ${rek0(tx, b)}` : ''}` : `Diterima CS ${tx.staff.nama}`) : rek ? `${rek.bank} · ${rek.norek} · ${rek.atasNama}` : ''}
                {!rencana && b.url && (
                  <a href={b.url} target="_blank" rel="noreferrer">
                    Lihat bukti pembayaran
                  </a>
                )}
              </span>
            </div>
            <span className="bayar-nominal">{rupiah(b.jumlah)}</span>
          </li>
        );
      })}
    </ul>
  );
}
