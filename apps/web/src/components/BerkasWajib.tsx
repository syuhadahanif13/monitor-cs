// Jual: what must be in order before the customer signs. Parent's consent (under 21), Surat Kuasa and the owner's KTP
// (gold that is not the customer's own), and the Head Store's confirmation of a damaged logam mulia's price.
import { useRef, useState } from 'react';
import {
  BERKAS_LABEL,
  LM_RUSAK_KONFIRMASI,
  MAKS_BERKAS,
  USIA_JUAL,
  hargaItem,
  itemBeres,
  lmKonfirmasiKini,
  lmPerluKonfirmasi,
  perluIzinOrtu,
  perluSuratKuasa,
  rupiah,
  tglLahirKurang,
  umur,
  type JenisBerkas,
  type Transaction,
} from '@rajaemas/shared';
import { api, fmtTime, tautanFile } from '../api';
import { kecilkanGambar } from './deviceCam';

type Run = (fn: () => Promise<unknown>, ok?: string) => unknown;

/** Opens a private letter: the server checks access, records it, and gives a short-lived link. */
export async function bukaBerkas(txId: string, jenis: JenisBerkas) {
  const w = window.open('', '_blank');
  try {
    const url = await tautanFile(`/api/tx/${txId}/berkas/${jenis}`);
    if (w) w.location.href = url;
    else window.location.href = url;
  } catch {
    w?.close();
    alert(`${BERKAS_LABEL[jenis]} tidak bisa dibuka`);
  }
}

const baca = (f: File) =>
  new Promise<string>((ok, gagal) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => gagal(new Error('File tidak bisa dibaca'));
    r.readAsDataURL(f);
  });

function BarisBerkas({ tx, jenis, run }: { tx: Transaction; jenis: JenisBerkas; run: Run }) {
  const ada = tx.berkasWajib?.[jenis];
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const unggah = async (f: File) => {
    setBusy(true);
    await run(async () => {
      if (!/^(image\/(jpeg|png)|application\/pdf)$/.test(f.type)) throw new Error('File harus JPG, PNG, atau PDF');
      let isi = await baca(f);
      if (f.type !== 'application/pdf') isi = await kecilkanGambar(isi, 2400);
      else if (f.size > MAKS_BERKAS) throw new Error('Ukuran berkas maksimal 10 MB');
      await api(`/api/tx/${tx.id}/berkas/${jenis}`, { body: { file: isi } });
    }, `${BERKAS_LABEL[jenis]} diunggah`);
    setBusy(false);
  };
  return (
    <div className="syarat-baris">
      <span className={`ms ${ada ? 'ok' : ''}`} aria-hidden>
        {ada ? 'check_circle' : 'upload'}
      </span>
      <span className="grow">
        <b>{BERKAS_LABEL[jenis]}</b>
        <small>{ada ? `Diunggah ${fmtTime(ada.at)}${ada.oleh ? ` oleh ${ada.oleh}` : ''}` : 'Belum diunggah · foto atau PDF, maksimal 10 MB'}</small>
      </span>
      {ada && (
        <button type="button" className="btn ghost sm" onClick={() => void bukaBerkas(tx.id, jenis)}>
          Lihat
        </button>
      )}
      <button type="button" className={`btn sm ${ada ? 'ghost' : ''}`} disabled={busy} onClick={() => input.current?.click()}>
        {busy ? 'Mengunggah…' : ada ? 'Ganti' : 'Unggah'}
      </button>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,application/pdf"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void unggah(f);
        }}
      />
    </div>
  );
}

function TglLahir({ tx, run }: { tx: Transaction; run: Run }) {
  const [v, setV] = useState('');
  return (
    <div className="syarat-baris">
      <span className="ms" aria-hidden>
        edit_square
      </span>
      <label className="grow">
        <b>Tanggal lahir pelanggan</b>
        <input className="in sm" type="date" value={v} onChange={(e) => setV(e.target.value)} />
      </label>
      <button
        type="button"
        className="btn sm"
        disabled={!v}
        onClick={() => void run(() => api(`/api/tx/${tx.id}/tgl-lahir`, { body: { tglLahir: v.split('-').reverse().join('-') } }), 'Tanggal lahir disimpan')}
      >
        Simpan
      </button>
    </div>
  );
}

/** CS console, every screen of a running jual: only shows what this transaction needs, nothing for most of them. */
export function SyaratJual({ tx, run }: { tx: Transaction; run: Run }) {
  if (tx.jenis !== 'jual' || tx.status !== 'aktif') return null;
  const ortu = perluIzinOrtu(tx);
  const kuasa = tx.milikPribadi === false || (tx.milikPribadi === true && perluSuratKuasa(tx));
  // the welcome survey already said so: the letter can be asked for while the gold is being tested
  const kuasaAwal = tx.milikPribadi == null && !tx.approvedAt && !!tx.survey?.kepemilikan && tx.survey.kepemilikan !== 'Milik sendiri';
  const fase = tx.step === 'validasi' ? 'validasi' : 'awal';
  const lm = tx.step === 'cek' || tx.step === 'validasi' ? tx.items.filter((it) => itemBeres(it, fase) && lmPerluKonfirmasi(tx, it, it[fase])) : [];
  const tgl = tglLahirKurang(tx) && !tx.approvedAt;
  return (
    <>
      {tgl && (
        <section className="card syarat">
          <h3>Tanggal lahir belum diisi</h3>
          <p>Wajib untuk transaksi jual, untuk memeriksa batas usia {USIA_JUAL} tahun.</p>
          <TglLahir tx={tx} run={run} />
        </section>
      )}
      {ortu && (
        <section className="card syarat">
          <h3>Pelanggan berusia {umur(tx.customer.tglLahir, new Date(tx.createdAt))} tahun</h3>
          <p>Di bawah {USIA_JUAL} tahun wajib ada surat izin orang tua sebelum tahap Persetujuan.</p>
          <BarisBerkas tx={tx} jenis="izin_ortu" run={run} />
        </section>
      )}
      {(kuasa || kuasaAwal) && (
        <section className="card syarat">
          <h3>Emas bukan milik pribadi</h3>
          <p>
            {kuasaAwal ? 'Dari survei pelanggan. Unggah Surat Kuasa bermeterai dan KTP pemilik sebelum tahap Persetujuan.' : 'Pelanggan baru bisa menandatangani surat setelah keduanya diunggah.'} Tidak ada? Batalkan transaksi dengan alasan “Tidak ada
            Surat Kuasa”.
          </p>
          <BarisBerkas tx={tx} jenis="surat_kuasa" run={run} />
          <BarisBerkas tx={tx} jenis="ktp_pemilik" run={run} />
        </section>
      )}
      {lm.length > 0 && (
        <section className="card syarat">
          <h3>Konfirmasi harga LM rusak</h3>
          <p>LM rusak kelas {LM_RUSAK_KONFIRMASI.join(', ')} dikonfirmasi Head Store. Mengukur ulang membatalkan konfirmasi sebelumnya.</p>
          {lm.map((it) => {
            const k = lmKonfirmasiKini(tx, it, it[fase]);
            const h = hargaItem(tx, it, it[fase]);
            return (
              <div className="syarat-baris" key={it.id}>
                <span className={`ms ${k?.status === 'disetujui' ? 'ok' : k?.status === 'ditolak' ? 'bad' : ''}`} aria-hidden>
                  {k?.status === 'disetujui' ? 'check_circle' : k?.status === 'ditolak' ? 'error' : 'hourglass_top'}
                </span>
                <span className="grow">
                  <b>
                    Item {it.no} · {it.nama}
                  </b>
                  <small>
                    {h.kelas} · {rupiah(h.perGram)}/g
                    {k?.status === 'diajukan' && ` · menunggu Head Store sejak ${fmtTime(k.diajukanAt)}`}
                    {k?.status === 'disetujui' && ` · disetujui ${k.putusanOleh ?? 'Head Store'}`}
                    {k?.status === 'ditolak' && ` · ditolak ${k.putusanOleh ?? 'Head Store'}: ${k.alasan ?? ''}`}
                  </small>
                </span>
                {(!k || k.status === 'ditolak') && (
                  <button type="button" className="btn sm" onClick={() => void run(() => api(`/api/items/${it.id}/lm-konfirmasi`, { body: {} }), 'Diajukan ke Head Store')}>
                    {k ? 'Ajukan lagi' : 'Ajukan konfirmasi'}
                  </button>
                )}
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}
