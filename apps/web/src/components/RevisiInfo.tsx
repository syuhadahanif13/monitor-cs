// What was sent back for revision, by whom, and what changed: Finance, Head Store and the revision page show it.
import type { Revisi } from '@rajaemas/shared';
import { fmtDate } from '../api';

export default function RevisiInfo({ r, ringkas }: { r: Revisi; ringkas?: boolean }) {
  const sedang = r.ke !== null;
  return (
    <div className={`revisi-info ${sedang ? 'aktif' : ''}`}>
      <div>
        <span className="ms" aria-hidden>
          {sedang ? 'undo' : 'history'}
        </span>{' '}
        <b>
          {sedang ? (r.ke === 'cs' ? 'Sedang direvisi CS' : 'Sedang direvisi Head Store') : `Pernah direvisi${r.n > 1 ? ` ${r.n}×` : ''}`}
        </b>{' '}
        <span className="muted">
          · dikembalikan {r.dari === 'finance' ? 'Finance' : 'Head Store'}
          {r.oleh ? ` (${r.oleh})` : ''} · {fmtDate(r.at)}
        </span>
      </div>
      <div className="revisi-alasan">“{r.alasan}”</div>
      {!ringkas && r.ubah.length > 0 && (
        <ul className="revisi-ubah">
          {r.ubah.map((u, i) => (
            <li key={i}>
              <b>{u.apa}</b>
              {u.ket ? ` — ${u.ket}` : ''} <span className="muted">· {u.oleh} · {fmtDate(u.at)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
