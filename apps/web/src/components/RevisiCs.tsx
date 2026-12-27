// CS console: transactions of the branch handed back to the CS for revision (data uploaded earlier is locked for
// the CS otherwise). Polled; each opens the revision page.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { rupiah } from '@rajaemas/shared';
import { api } from '../api';
import { pollSaatTerlihat } from '../poll';

interface Baris {
  id: string;
  no: string;
  nama: string;
  total: number;
  revisi_dari: 'finance' | 'headstore';
  revisi_alasan: string;
  revisi_oleh: string | null;
}

export default function RevisiCs() {
  const nav = useNavigate();
  const [rows, setRows] = useState<Baris[]>([]);
  useEffect(() => {
    const muat = () => api<Baris[]>('/api/revisi').then(setRows, () => {});
    muat();
    return pollSaatTerlihat(muat, 30_000);
  }, []);
  if (!rows.length) return null;
  return (
    <div className="revisi-cs" role="status">
      <b>
        <span className="ms" aria-hidden>
          undo
        </span>{' '}
        {rows.length} transaksi dikembalikan untuk revisi
      </b>
      {rows.map((r) => (
        <button key={r.id} type="button" className="revisi-cs-item" onClick={() => nav(`/revisi/${r.id}`)}>
          <span>
            <b>{r.no}</b> · {r.nama} · {rupiah(r.total)}
            <br />
            <span className="muted">
              {r.revisi_dari === 'finance' ? 'Finance' : 'Head Store'}
              {r.revisi_oleh ? ` (${r.revisi_oleh})` : ''}: “{r.revisi_alasan}”
            </span>
          </span>
          <span className="btn sm">Revisi</span>
        </button>
      ))}
    </div>
  );
}
