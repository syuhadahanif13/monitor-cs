// Rapig: karyawan/cabang/customer dibaca dari worker Rapig-monitor; candidate
// customer dari antrian diverifikasi KTP/IDV standalone di Monitor-CS
// (tanpa transaksi palsu), lalu event customer.verified diterbitkan lewat
// outbox ke rapig-system (customerverified.ts). Semua wajib login staff;
// tanpa env RAPIG_* endpoint menjawab 503 dan perilaku lama utuh.
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { one, pool, q } from '../db.ts';
import { env } from '../env.ts';
import { IdvError, idvEnabled, verifyIdentity } from '../idv.ts';
import { cleanAgama, cleanDob, readKtp } from '../ktp.ts';
import { rapigCandidates, rapigList, rapigStats, rapigSystemConfigured, type RapigCandidate, type RapigEntity } from '../rapig.ts';
import { enqueueCustomerVerified, phoneHash, phoneMask } from '../customerverified.ts';
import { readStored, saveFile } from '../storage.ts';
import { HttpError, bad, decodeUpload, ktpRef, parseKtpRef, staffOf } from './bersama.ts';
import type { StaffSession } from '../auth.ts';

const limitOf = (req: FastifyRequest) => Number((req.query as { limit?: string }).limit) || 100;

// Yang boleh memverifikasi candidate: petugas cabang yang melayani customer.
const PERAN_VERIFIKASI = ['cs', 'admin', 'superadmin', 'headstore'];
function petugasVerifikasi(req: FastifyRequest): StaffSession {
  const s = staffOf(req);
  if (!PERAN_VERIFIKASI.includes(s.role)) throw new HttpError(403, 'Peran ini tidak memverifikasi candidate');
  return s;
}

async function candidatePending(id: string): Promise<RapigCandidate> {
  const rows = await rapigCandidates();
  const c = rows.find((x) => x.id === id);
  if (!c) throw new HttpError(404, 'Candidate tidak ditemukan / sudah tidak pending');
  return c;
}

export async function rapigRoutes(app: FastifyInstance) {
  // Fitur yang aktif di server ini: menu Candidate hanya tampil bila intake rapig-system dikonfigurasi.
  app.get('/api/rapig/fitur', async (req) => {
    staffOf(req);
    return { candidate: rapigSystemConfigured() };
  });

  app.get('/api/rapig/stats', async (req) => {
    staffOf(req);
    return rapigStats();
  });

  const list = (entity: RapigEntity) => async (req: FastifyRequest) => {
    staffOf(req);
    return rapigList(entity, limitOf(req));
  };
  app.get('/api/rapig/employees', list('karyawan'));
  app.get('/api/rapig/branches', list('cabang'));
  app.get('/api/rapig/customers', list('customer'));

  // Candidate pending dari antrian. phone_hash tidak diteruskan ke browser:
  // validasi HP candidate dilakukan server saat verify-ktp.
  app.get('/api/rapig/candidates', async (req) => {
    staffOf(req);
    const cari = String((req.query as { q?: string }).q ?? '').trim().toLowerCase();
    const rows = await rapigCandidates();
    const candidates = rows
      .filter(
        (c) =>
          !cari ||
          [c.id, c.name, c.phone_mask, c.branch_code, c.branch_name].some((v) => v?.toLowerCase().includes(cari)),
      )
      .map(({ phone_hash: _hash, ...c }) => c);
    return { candidates, total: candidates.length };
  });

  // Foto KTP candidate: disimpan privat seperti KTP transaksi, dibaca OCR/AI
  // sebagai saran isian (CS memeriksa dan boleh mengubah sebelum verifikasi).
  app.post('/api/rapig/candidates/:id/ktp', { bodyLimit: 20 * 1024 * 1024 }, async (req) => {
    petugasVerifikasi(req);
    const { id } = req.params as { id: string };
    await candidatePending(id);
    const b = (req.body ?? {}) as { image?: string };
    const img = decodeUpload(b.image ?? '', false);
    // IDV_MOCK (staging/dev saja): KTP dummy tidak dibaca OCR/AI — CS
    // mengisi manual dan verify-ktp mock yang memutuskan. Tanpa ini
    // upload dummy menggantung di OCR/AI eksternal.
    if (env.idvMock) {
      const path = await saveFile('ktp', img.buf, img.ext);
      return { ref: ktpRef(path), nik: null, nama: null, tglLahir: null, alamat: null, agama: null, kota: null, source: null, note: 'IDV_MOCK: OCR dilewati, isi manual' };
    }
    const [path, read] = await Promise.all([saveFile('ktp', img.buf, img.ext), readKtp(img.buf, img.mime as 'image/jpeg' | 'image/png')]);
    return { ref: ktpRef(path), ...read };
  });

  // Verifikasi KTP candidate standalone: HP harus cocok phone_hash candidate,
  // identitas dicek cache customer verified / IDV Dukcapil (mock hanya
  // staging/dev), lalu customers + candidate_ktp_verifications + audit +
  // outbox customer.verified ditulis dalam SATU transaksi.
  app.post('/api/rapig/candidates/:id/verify-ktp', async (req, reply) => {
    const s = petugasVerifikasi(req);
    const { id } = req.params as { id: string };
    const b = (req.body ?? {}) as {
      phone?: string;
      nik?: string;
      nama?: string;
      tglLahir?: string;
      ktpRef?: string;
      alamat?: string;
      agama?: string;
      kota?: string;
    };
    const nik = String(b.nik ?? '').replace(/\D/g, '');
    const nama = String(b.nama ?? '').trim().toUpperCase();
    const dob = cleanDob(b.tglLahir);
    const hash = phoneHash(b.phone);
    if (!hash) throw bad('No. HP candidate wajib diisi dengan benar');
    if (nik.length !== 16) throw bad('NIK harus 16 digit');
    if (!nama) throw bad('Nama wajib diisi');
    if (!dob) throw bad('Tanggal lahir wajib diisi');
    const ktpPath = parseKtpRef(b.ktpRef ?? '');
    if (!ktpPath) throw bad('Unggah foto KTP dulu');

    // Idempoten: candidate yang sama sudah pernah diverifikasi (klik ganda /
    // jaringan putus sesudah commit) tidak dikenai IDV lagi.
    const sudah = await one('SELECT * FROM candidate_ktp_verifications WHERE candidate_id = $1', [id]);
    if (sudah) {
      if (sudah.phone_hash !== hash) throw bad('No. HP tidak cocok dengan candidate antrian');
      return {
        ok: true,
        result: 'verified',
        alreadyVerified: true,
        candidate_id: id,
        monitor_customer_id: sudah.monitor_customer_id,
        phone_mask: phoneMask(b.phone),
      };
    }

    const candidate = await candidatePending(id);
    if (!candidate.phone_hash)
      throw new HttpError(503, 'Rapig belum mengirim phone_hash candidate — rapig-system perlu diperbarui dulu');
    if (candidate.phone_hash !== hash) throw bad('No. HP tidak cocok dengan candidate antrian');

    // Cache: customer lama yang sudah verified dengan data sama tidak
    // dikenai biaya IDV lagi; candidate langsung ditutup verified.
    const known = await one('SELECT * FROM customers WHERE nik = $1 AND verified_at IS NOT NULL', [nik]);
    const cached =
      !!known && known.nama === nama && known.tgl_lahir === dob && !!known.idv_reference && !String(known.idv_reference).startsWith('IDV-UJI');
    let reference: string | null = cached ? known.idv_reference : null;
    let checkId: string | null = cached ? known.idv_check_id : null;
    let verifiedAt: Date = cached ? new Date(known.verified_at) : new Date();
    const mock = !cached && env.idvMock;
    if (!cached) {
      if (mock) {
        // Dummy staging/dev saja (env.idvMock mati di production): referensi
        // IDV-UJI membuat backfill tidak pernah menerbitkannya ulang.
        reference = `IDV-UJI-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
        const row = await one(
          `INSERT INTO idv_checks (nik, name, dob, result, reference_number, message, raw, staff_id)
           VALUES ($1,$2,$3,'verified',$4,'IDV mock staging/dev',$5,$6) RETURNING id`,
          [nik, nama, dob, reference, JSON.stringify({ mock: true, app_env: env.appEnv }), s.sid],
        );
        checkId = row.id;
      } else {
        if (!idvEnabled()) throw bad('Verifikasi KTP belum diaktifkan');
        const buf = await readStored(ktpPath);
        let r;
        try {
          r = await verifyIdentity({ nik, name: nama, dob, image: buf, mime: ktpPath.endsWith('.png') ? 'image/png' : 'image/jpeg' });
        } catch (e) {
          if (e instanceof IdvError)
            return reply.status(e.providerDown ? 503 : e.status >= 400 && e.status < 500 ? 400 : 502).send({ error: e.message, providerDown: e.providerDown });
          throw e;
        }
        const row = await one(
          `INSERT INTO idv_checks (nik, name, dob, result, reference_number, message, reject_code, reject_reason, raw, staff_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
          [nik, nama, dob, r.result, r.referenceNumber, r.message, r.rejectCode, r.rejectReason, JSON.stringify(r.raw), s.sid],
        );
        await q('INSERT INTO audit_log (tx_id, actor, action, data) VALUES (NULL,$1,$2,$3)', [
          s.nama,
          'idv.check',
          JSON.stringify({ nik: nik.slice(0, 4) + '…' + nik.slice(-4), result: r.result, ref: r.referenceNumber, candidate_id: id }),
        ]);
        if (r.result !== 'verified')
          return { ok: false, result: 'rejected', rejectReason: r.rejectReason, rejectCode: r.rejectCode, referenceNumber: r.referenceNumber };
        reference = r.referenceNumber;
        checkId = row.id;
      }
      verifiedAt = new Date();
    }

    const cabangPetugas = await one('SELECT kode, nama FROM branches WHERE id = $1', [s.branchId]);
    const branchCode = candidate.branch_code || cabangPetugas?.kode || null;
    const cabangKode = branchCode ? await one('SELECT nama FROM branches WHERE kode = $1', [branchCode]) : null;
    const branchName = cabangKode?.nama || candidate.branch_name || cabangPetugas?.nama || null;
    const now = new Date();
    const alamat = String(b.alamat ?? '').replace(/\s+/g, ' ').trim().toUpperCase().slice(0, 300) || null;
    const agama = cleanAgama(b.agama);
    const kota = String(b.kota ?? '').replace(/\s+/g, ' ').trim().toUpperCase().slice(0, 80) || null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Satu candidate satu verifikasi walau dua CS menekan bersamaan.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`candidate-ktp:${id}`]);
      const lagi = (await client.query('SELECT * FROM candidate_ktp_verifications WHERE candidate_id = $1', [id])).rows[0];
      if (lagi) {
        await client.query('ROLLBACK');
        return {
          ok: true,
          result: 'verified',
          alreadyVerified: true,
          candidate_id: id,
          monitor_customer_id: lagi.monitor_customer_id,
          phone_mask: phoneMask(b.phone),
        };
      }
      const cust = (
        await client.query(
          `INSERT INTO customers (nik, nama, tgl_lahir, hp, verified_at, idv_reference, idv_check_id, alamat, agama, kota, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (nik) DO UPDATE SET
             nama = EXCLUDED.nama, tgl_lahir = EXCLUDED.tgl_lahir, hp = EXCLUDED.hp,
             verified_at = EXCLUDED.verified_at, idv_reference = EXCLUDED.idv_reference,
             idv_check_id = EXCLUDED.idv_check_id,
             alamat = COALESCE(EXCLUDED.alamat, customers.alamat),
             agama = COALESCE(EXCLUDED.agama, customers.agama),
             kota = COALESCE(EXCLUDED.kota, customers.kota),
             updated_at = EXCLUDED.updated_at
           RETURNING public_id, last_tx_at`,
          [nik, nama, dob, String(b.phone).replace(/[^\d+]/g, ''), verifiedAt, reference, checkId, alamat, agama, kota, now],
        )
      ).rows[0];
      await client.query(
        `INSERT INTO candidate_ktp_verifications
           (candidate_id, monitor_customer_id, nik_sha256, phone_hash, branch_code, branch_name,
            verified_by, verified_by_staff_id, idv_reference, idv_mock, ktp_path, verified_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12)`,
        [
          id,
          cust.public_id,
          crypto.createHash('sha256').update(nik).digest('hex'),
          hash,
          branchCode,
          branchName,
          s.nama,
          s.sid,
          reference,
          mock,
          ktpPath,
          now,
        ],
      );
      await client.query('INSERT INTO audit_log (tx_id, actor, action, data) VALUES (NULL,$1,$2,$3)', [
        s.nama,
        'idv.verified',
        JSON.stringify({
          result: 'verified',
          referenceNumber: reference,
          candidate_id: id,
          monitor_customer_id: cust.public_id,
          cached,
          mock,
        }),
      ]);
      const enq = await enqueueCustomerVerified(
        async (sql, params) => (await client.query(sql, params)).rows,
        {
          candidateId: id,
          monitorCustomerId: cust.public_id,
          name: nama,
          phone: b.phone,
          branchCode,
          branchName,
          verifiedAt,
          lastVisitAt: now,
          verifiedBy: s.nama,
          version: now.getTime(),
        },
      );
      await client.query('COMMIT');
      return {
        ok: true,
        result: 'verified',
        candidate_id: id,
        monitor_customer_id: cust.public_id,
        phone_mask: phoneMask(b.phone),
        branch_code: branchCode,
        branch_name: branchName,
        cached,
        mock,
        version: enq?.payload.version ?? now.getTime(),
      };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  });

  // Customer verified Monitor-CS (untuk admin; tanpa NIK/HP plaintext).
  app.get('/api/rapig/customers/verified', async (req) => {
    staffOf(req);
    const rows = await q(
      `SELECT c.public_id, c.nama, c.hp, c.verified_at, c.last_tx_at,
              b.kode AS branch_code, b.nama AS branch_name,
              ck.candidate_id, ck.branch_code AS candidate_branch_code, ck.branch_name AS candidate_branch_name
         FROM customers c
         LEFT JOIN LATERAL (
           SELECT t.branch_id FROM transactions t WHERE t.customer->>'nik' = c.nik
            ORDER BY t.created_at DESC LIMIT 1
         ) lt ON true
         LEFT JOIN branches b ON b.id = lt.branch_id
         LEFT JOIN LATERAL (
           SELECT candidate_id, branch_code, branch_name FROM candidate_ktp_verifications
            WHERE monitor_customer_id = c.public_id ORDER BY verified_at DESC LIMIT 1
         ) ck ON true
        WHERE c.verified_at IS NOT NULL
        ORDER BY c.verified_at DESC LIMIT 200`,
    );
    return {
      customers: rows.map((r) => ({
        monitor_customer_id: r.public_id,
        name: r.nama,
        phone_mask: phoneMask(r.hp),
        branch_code: r.branch_code ?? r.candidate_branch_code,
        branch_name: r.branch_name ?? r.candidate_branch_name,
        candidate_id: r.candidate_id,
        verified_at: r.verified_at,
        last_visit_at: r.last_tx_at,
      })),
    };
  });

  // Batalkan verifikasi (superadmin saja): verified_at dikosongkan dan event
  // customer.deleted masuk outbox dalam satu transaksi, supaya antrian/Rapig
  // menghapus salinannya. Riwayat candidate_ktp_verifications tetap disimpan.
  app.post('/api/rapig/customers/:publicId/unverify', async (req) => {
    const s = staffOf(req);
    if (s.role !== 'superadmin') throw new HttpError(403, 'Khusus admin pusat');
    const { publicId } = req.params as { publicId: string };
    if (!/^[0-9a-f-]{36}$/i.test(publicId)) throw bad('ID customer tidak valid');
    const alasan = String((req.body as { alasan?: string } | null)?.alasan ?? '').trim().slice(0, 300) || null;
    const now = new Date();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const cust = (await client.query('SELECT * FROM customers WHERE public_id = $1 FOR UPDATE', [publicId])).rows[0];
      if (!cust) throw new HttpError(404, 'Customer tidak ditemukan');
      if (!cust.verified_at) {
        await client.query('ROLLBACK');
        return { ok: true, alreadyUnverified: true, monitor_customer_id: publicId };
      }
      const cabang = (
        await client.query(
          `SELECT b.kode AS branch_code, b.nama AS branch_name, ck.candidate_id,
                  ck.branch_code AS candidate_branch_code, ck.branch_name AS candidate_branch_name
             FROM customers c
             LEFT JOIN LATERAL (
               SELECT t.branch_id FROM transactions t WHERE t.customer->>'nik' = c.nik
                ORDER BY t.created_at DESC LIMIT 1
             ) lt ON true
             LEFT JOIN branches b ON b.id = lt.branch_id
             LEFT JOIN LATERAL (
               SELECT candidate_id, branch_code, branch_name FROM candidate_ktp_verifications
                WHERE monitor_customer_id = c.public_id ORDER BY verified_at DESC LIMIT 1
             ) ck ON true
            WHERE c.public_id = $1`,
          [publicId],
        )
      ).rows[0];
      await client.query(
        `UPDATE customers SET verified_at = NULL, idv_reference = NULL, idv_check_id = NULL, updated_at = $2
          WHERE public_id = $1`,
        [publicId, now],
      );
      await client.query('INSERT INTO audit_log (tx_id, actor, action, data) VALUES (NULL,$1,$2,$3)', [
        s.nama,
        'idv.unverified',
        JSON.stringify({ monitor_customer_id: publicId, candidate_id: cabang?.candidate_id ?? null, alasan }),
      ]);
      const enq = await enqueueCustomerVerified(async (sql, params) => (await client.query(sql, params)).rows, {
        event: 'customer.deleted',
        candidateId: cabang?.candidate_id ?? null,
        monitorCustomerId: publicId,
        name: cust.nama,
        phone: cust.hp,
        branchCode: cabang?.branch_code ?? cabang?.candidate_branch_code ?? null,
        branchName: cabang?.branch_name ?? cabang?.candidate_branch_name ?? null,
        verifiedAt: cust.verified_at,
        lastVisitAt: cust.last_tx_at,
        verifiedBy: s.nama,
        version: now.getTime(),
      });
      await client.query('COMMIT');
      return {
        ok: true,
        monitor_customer_id: publicId,
        deletedEventQueued: !!enq,
        ...(enq ? {} : { warning: 'HP customer tidak valid — event deleted tidak bisa dikirim, hapus salinan di antrian manual' }),
      };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  });
}
