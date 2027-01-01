// Dokumen publik: nota, surat, laporan, hasil (tautan bertanda tangan).
import type { FastifyInstance } from 'fastify';
import { finalPhase, hasNota, kadarAcuan, karatAcuan, komposisi, tahapXrf, titikTampil, type Item, type Phase, type PhaseData } from '@rajaemas/shared';
import { dialStatus, dialStatusSah } from '../wa.ts';
import { audit, one } from '../db.ts';
import { parseNotaSlug, parseReportSlug, reportSlug } from '../auth.ts';
import { loadTx } from '../txview.ts';
import { laporanXrfPdf } from '../laporanpdf.ts';
import { readStored } from '../storage.ts';
import { publishTx } from '../realtime.ts';
import { env } from '../env.ts';
import { kuotaMeterai, meteraiEnabled, pilihMeteraiKertas, ulangiMeterai, webhookMeterai, webhookSah } from '../meterai.ts';
import { loadDocument, parseDocSlug } from '../documents.ts';
import { eMeteraiDiubah, setEMeteraiAktif } from '../pengaturan.ts';
import { HttpError, bad, isAdmin, staffOf, txForStaff } from './bersama.ts';

export async function publikRoutes(app: FastifyInstance) {
  // ---------- Public documents ----------
  // XRF report of one item, for the customer: the final result, the reading of every shot with their average, and one
  // test point with its picture and composition (nothing before CS settled the kadar).
  const dataLaporan = async (slug: string) => {
    const itemId = parseReportSlug(slug);
    const it = itemId ? await one('SELECT tx_id FROM items WHERE id = $1', [itemId]) : null;
    if (!it) throw new HttpError(404, 'Laporan tidak ditemukan');
    const tx = (await loadTx(it.tx_id))!;
    const full = tx.items.find((x) => x.id === itemId)!;
    const p = finalPhase(full);
    const fase: Phase = p === full.validasi ? 'validasi' : 'awal';
    const titik = titikTampil(full);
    const hasil = { kadar: kadarAcuan(p), karat: karatAcuan(p), catatan: p.acuan?.sumber === 'ketik' ? p.acuan.alasan : null };
    const tanpaTitik = (x: PhaseData): PhaseData => ({ ...x, xrf: [], acuan: null });
    const item: Item = { ...full, awal: tanpaTitik(full.awal), validasi: tanpaTitik(full.validasi) };
    // the XRF device that measured the point shown (TrueX readings carry its serial number)
    const dev = titik ? await one('SELECT serial_number FROM xrf_device_readings WHERE measurement_id = $1 LIMIT 1', [titik.id]) : null;
    const tahap = titik ? tahapXrf(p).map((t) => ({ ...t, titik: t.titik.map((x) => ({ ...x, elements: {}, pdfUrl: null })) })) : [];
    // every item checked in this transaction with its full composition (all elements the device reported)
    const semua = tx.items.map((x) => {
      const fp = finalPhase(x);
      const t = titikTampil(x);
      return {
        id: x.id,
        no: x.no,
        jenis: x.jenis,
        nama: x.nama ?? null,
        kadar: t ? kadarAcuan(fp) : null,
        karat: t ? karatAcuan(fp) : null,
        unsur: t ? komposisi(t.elements) : [],
        slug: reportSlug(x.id),
      };
    });
    return { item, fase, hasil, titik, tahap, tx, semua, serial: (dev?.serial_number as string | undefined) ?? null };
  };

  app.get('/api/public/laporan/:slug', async (req) => {
    const d = await dataLaporan((req.params as { slug: string }).slug);
    return {
      item: d.item,
      fase: d.fase,
      hasil: d.hasil,
      titik: d.titik,
      tahap: d.tahap,
      semua: d.semua,
      tx: { no: d.tx.no, branch: d.tx.branch, staff: d.tx.staff, status: d.tx.status, createdAt: d.tx.createdAt },
      alat: { serial: d.serial },
    };
  });

  // The same report as a PDF file (A4): the link WhatsApp sends. Built on request from the stored data.
  app.get('/api/public/laporan/:slug/pdf', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const d = await dataLaporan(slug);
    const pdf = await laporanXrfPdf({
      item: d.item,
      p: d.item[d.fase],
      hasil: d.hasil,
      titik: d.titik,
      tahap: d.tahap,
      tx: { no: d.tx.no, branch: d.tx.branch, staff: d.tx.staff, createdAt: d.tx.createdAt },
      serial: d.serial,
      url: `${env.publicWebUrl}/laporan/${slug}`,
    });
    const nama = `Laporan-Uji-XRF-${d.item.reportCode}.pdf`.replace(/[^A-Za-z0-9._-]/g, '-');
    return reply
      .type('application/pdf')
      .header('content-disposition', `inline; filename="${nama}"`)
      .header('cache-control', 'private, no-store')
      .send(pdf);
  });

  app.get('/api/public/dokumen/:slug', async (req) => {
    const id = parseDocSlug((req.params as { slug: string }).slug);
    const d = id ? await loadDocument(id) : null;
    if (!d) throw new HttpError(404, 'Dokumen tidak ditemukan');
    return d;
  });

  // The letter with its e-meterai (PDF from ezMeterai, unchanged: the stamp is a digital signature over the file).
  app.get('/api/public/dokumen/:slug/pdf', async (req, reply) => {
    const id = parseDocSlug((req.params as { slug: string }).slug);
    const m = id ? await one('SELECT m.pdf_path, d.no FROM meterai m JOIN documents d ON d.id = m.doc_id WHERE m.doc_id = $1', [id]) : null;
    if (!m?.pdf_path) throw new HttpError(404, 'Surat bermeterai belum tersedia');
    const buf = await readStored(m.pdf_path);
    return reply
      .type('application/pdf')
      .header('cache-control', 'private, no-store')
      .header('content-disposition', `inline; filename="${m.no.replace(/[^A-Za-z0-9]+/g, '-')}.pdf"`)
      .send(buf);
  });

  // ezMeterai → us: a letter is finished (or failed). Token from ezMeterai's integration page.
  app.post('/api/webhooks/ezmeterai', async (req) => {
    if (!webhookSah(req.headers['webhook-token'])) throw new HttpError(401, 'Webhook token salah');
    await webhookMeterai((req.body as { external_id?: unknown } | null)?.external_id);
    return { ok: true };
  });

  // Dial by ACS → us: delivery status of a WhatsApp message.
  app.post('/api/webhooks/dial/:token', async (req) => {
    if (!dialStatusSah((req.params as { token: string }).token)) throw new HttpError(401, 'Token salah');
    const counterId = await dialStatus(req.body);
    if (counterId) await publishTx(counterId);
    return { ok: true };
  });

  app.post('/api/tx/:id/meterai', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    await txForStaff(s, id);
    const tx = await loadTx(id);
    if (!tx) throw new HttpError(404, 'Transaksi tidak ditemukan');
    await ulangiMeterai(tx).catch((e) => {
      throw bad(e.message);
    });
    await audit(id, s.nama, 'doc.meterai.ulang');
    return { ok: true };
  });

  // CS: e-meterai (default) or the letter signed on paper with a physical meterai, until the nota is signed.
  app.post('/api/tx/:id/meterai-kertas', async (req) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    await txForStaff(s, id);
    const tx = await loadTx(id);
    if (!tx) throw new HttpError(404, 'Transaksi tidak ditemukan');
    const b = (req.body ?? {}) as { kertas?: boolean; sendiri?: boolean };
    const sendiri = !!b.sendiri; // the customer's own materai: always on paper
    const kertas = sendiri || !!b.kertas;
    if (kertas === !!tx.meteraiKertas && sendiri === !!tx.meteraiSendiri) return { ok: true };
    await pilihMeteraiKertas(tx, kertas, sendiri).catch((e) => {
      throw bad(e.message);
    });
    await audit(id, s.nama, 'tx.meterai_kertas', { kertas, sendiri });
    await publishTx(tx.counter.id);
    return { ok: true };
  });

  app.get('/api/admin/meterai', async (req) => {
    const s = staffOf(req);
    if (!isAdmin(s.role)) throw new HttpError(403, 'Khusus admin');
    const n = await one<{ antre: number; gagal: number; selesai: number }>(
      `SELECT count(*) FILTER (WHERE status IN ('antre','proses'))::int AS antre, count(*) FILTER (WHERE status = 'gagal')::int AS gagal,
              count(*) FILTER (WHERE status = 'selesai')::int AS selesai FROM meterai`,
    );
    const base = { aktif: meteraiEnabled(), dimatikan: !env.ezMeteraiAktif, bisaUbah: s.role === 'superadmin', diubah: eMeteraiDiubah(), webhook: !!env.ezMeteraiWebhookToken, webhookUrl: env.publicWebUrl + '/api/webhooks/ezmeterai', ...n };
    if (!base.aktif) return { ...base, kuota: null, error: null };
    try {
      return { ...base, kuota: await kuotaMeterai(), error: null };
    } catch (e: any) {
      return { ...base, kuota: null, error: e.message as string };
    }
  });

  // Superadmin switches e-meterai on or off for every branch (no server restart). Off: new letters are signed on paper
  // with a physical meterai and jual is not charged the Rp12.000 materai fee (also running ones before the BAST signature).
  app.put('/api/admin/meterai/aktif', async (req) => {
    const s = staffOf(req);
    if (s.role !== 'superadmin') throw new HttpError(403, 'Khusus admin pusat');
    const aktif = (req.body as { aktif?: unknown } | null)?.aktif;
    if (typeof aktif !== 'boolean') throw bad('Pilih nyala atau mati');
    const { counters } = await setEMeteraiAktif(aktif, s.nama);
    await audit(null, s.nama, 'pengaturan.emeterai', { aktif, transaksiDiubah: counters.length });
    // the setting is saved already: one counter that cannot be refreshed never fails the switch
    for (const c of counters) await publishTx(c).catch((e) => req.log.warn(e, 'publish setelah sakelar e-meterai'));
    return { ok: true, aktif, transaksiDiubah: counters.length };
  });

  app.get('/api/public/nota/:slug', async (req) => {
    const { slug } = req.params as { slug: string };
    const id = parseNotaSlug(slug);
    const tx = id ? await loadTx(id) : null;
    if (!tx || !hasNota(tx.status)) throw new HttpError(404, 'Nota tidak ditemukan');
    // For the nota's notes 7 & 8 (ownership and origin of the gold) and its letterhead.
    const [own, br] = await Promise.all([
      one(`SELECT content->'kepemilikan' AS k FROM documents WHERE tx_id = $1 AND kind = 'kepemilikan'`, [tx.id]),
      one('SELECT telepon FROM branches WHERE id = $1', [tx.branch.id]),
    ]);
    // who uploaded which letter and the Head Store's LM confirmation are for staff only
    return { ...tx, berkasWajib: undefined, lmKonfirmasi: undefined, kepemilikan: own?.k ?? null, branchTelepon: br?.telepon ?? null };
  });

  // All documents of one transaction in one page (/berkas/<nota slug>): which parts exist, each by its own signed
  // slug, so the page shows the same nota, hasil cek, XRF reports and letters as their separate links.
  app.get('/api/public/berkas/:slug', async (req) => {
    const id = parseNotaSlug((req.params as { slug: string }).slug);
    const tx = id ? await loadTx(id) : null;
    const nota = tx && hasNota(tx.status);
    if (!tx || (!nota && !tx.hasilUrl)) throw new HttpError(404, 'Dokumen tidak ditemukan');
    const slugOf = (url: string) => url.split('/').pop()!;
    return {
      no: tx.no,
      jenis: tx.jenis,
      nota: nota ? slugOf(tx.notaUrl!) : null,
      hasil: tx.hasilUrl ? slugOf(tx.hasilUrl) : null,
      laporan: tx.items.filter((it) => it.reportUrl && (it.awal.xrf.length || it.validasi.xrf.length)).map((it) => ({ no: it.no, nama: it.nama, slug: slugOf(it.reportUrl!) })),
      dokumen: tx.documents.map((d) => ({ kind: d.kind, no: d.no, slug: slugOf(d.url) })),
    };
  });

  // Cek Emas result: only what the page shows (no identity number, phone or address).
  app.get('/api/public/hasil/:slug', async (req) => {
    const id = parseNotaSlug((req.params as { slug: string }).slug);
    const tx = id ? await loadTx(id) : null;
    if (!tx?.hasilUrl) throw new HttpError(404, 'Hasil cek tidak ditemukan');
    return { no: tx.no, nama: tx.customer.nama, branch: { nama: tx.branch.nama, alamat: tx.branch.alamat }, staff: tx.staff.nama, completedAt: tx.completedAt ?? tx.createdAt, items: tx.items };
  });
}
