import { rupiah, type BuktiBagian } from '@rajaemas/shared';

/** Split bill (beli, LM Non-REI): every payment with its proof (transfer proof or cash photo). */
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
