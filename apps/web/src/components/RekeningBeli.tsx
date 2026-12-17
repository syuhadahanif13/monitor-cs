// Beli emas: the company account(s) the buyer transfers to — LM Raja Emas bars to the LM REI account, other brands to
// the account of the branch's finance group, each with its amount when the purchase is mixed.
import { rupiah, type RekeningBeli as Rek } from '@rajaemas/shared';

export default function RekeningBeli({ rekening, judul = 'Rekening pembayaran (transfer)' }: { rekening?: Rek[]; judul?: string }) {
  if (!rekening?.length) return null;
  const campur = rekening.length > 1;
  return (
    <div className="rek-beli">
      <div className="rek-beli-judul">{judul}</div>
      {rekening.map((r) => (
        <div key={r.norek + r.untuk} className="rek-beli-baris">
          <div>
            <b>
              {r.bank} {r.norek}
            </b>
            <div>a.n. {r.atasNama}</div>
          </div>
          {campur && (
            <div className="rek-beli-jumlah">
              <span>{r.untuk === 'lm_rei' ? 'LM Raja Emas' : 'LM brand lain'}</span>
              <b>{rupiah(r.jumlah)}</b>
            </div>
          )}
        </div>
      ))}
      {campur && <div className="rek-beli-catatan">Transfer sesuai jumlah ke masing-masing rekening.</div>}
    </div>
  );
}
