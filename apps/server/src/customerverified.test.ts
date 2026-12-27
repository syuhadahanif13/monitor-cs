// Customer verified Monitor-CS -> Rapig/antrian: payload tanpa NIK/HP
// plaintext, hash/mask HP, version stabil + dedupe outbox, IDV mock hanya
// staging/dev. Bagian database butuh TEST_DATABASE_URL (lihat cek.test.ts).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

process.env.DATABASE_URL ??= 'postgres://uji:uji@localhost:5433/uji';
process.env.APP_SECRET ??= 'test-secret';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

test('HP dinormalisasi 0 -> 62 untuk hash dan mask 08xx****xxxx', async () => {
  const { normalizePhoneDigits, phoneHash, phoneMask } = await import('./customerverified.ts');
  assert.equal(normalizePhoneDigits('0812-3456-7890'), '6281234567890');
  assert.equal(normalizePhoneDigits('+62 812 3456 7890'), '6281234567890');
  assert.equal(normalizePhoneDigits('81234567890'), '6281234567890');
  assert.equal(phoneHash('081234567890'), crypto.createHash('sha256').update('6281234567890').digest('hex'));
  assert.equal(phoneHash('081234567890'), phoneHash('+6281234567890'));
  assert.equal(phoneMask('081234567890'), '0812****7890');
  assert.equal(normalizePhoneDigits('12345'), null);
  assert.equal(phoneHash(''), null);
  assert.equal(phoneMask(null), null);
});

test('payload customer.verified sesuai kontrak, tanpa NIK/HP plaintext', async () => {
  const { buildCustomerVerifiedPayload, dedupeKeyOf } = await import('./customerverified.ts');
  const p = buildCustomerVerifiedPayload({
    candidateId: 'cand-123',
    monitorCustomerId: '11111111-1111-4111-8111-111111111111',
    name: 'budi santoso',
    phone: '081234567890',
    branchCode: 'PETOJO',
    branchName: 'RAJA EMAS - PETOJO',
    verifiedAt: '2026-12-23T03:00:00.000Z',
    lastVisitAt: '2026-12-23T03:00:00.000Z',
    verifiedBy: 'CS Satu',
    version: 1_767_000_000_000,
  })!;
  assert.deepEqual(Object.keys(p), [
    'event',
    'id',
    'monitor_customer_id',
    'name',
    'phone_hash',
    'phone_mask',
    'branch_code',
    'branch_name',
    'status',
    'verified_at',
    'last_visit_at',
    'verified_by',
    'version',
    'updated_at',
  ]);
  assert.equal(p.event, 'customer.verified');
  assert.equal(p.id, 'cand-123');
  assert.equal(p.status, 'verified');
  assert.equal(p.name, 'BUDI SANTOSO');
  assert.equal(p.phone_mask, '0812****7890');
  assert.equal(p.updated_at, new Date(p.version).toISOString());
  const json = JSON.stringify(p);
  assert.ok(!json.includes('081234567890') && !json.includes('6281234567890'), 'HP plaintext tidak boleh ikut');
  assert.ok(!/nik|ktp/i.test(json), 'NIK/KTP tidak boleh ikut');
  // Keadaan sama -> payload + dedupe key sama persis (backfill idempoten).
  const lagi = buildCustomerVerifiedPayload({
    candidateId: 'cand-123',
    monitorCustomerId: '11111111-1111-4111-8111-111111111111',
    name: 'BUDI SANTOSO',
    phone: '+6281234567890',
    branchCode: 'PETOJO',
    branchName: 'RAJA EMAS - PETOJO',
    verifiedAt: '2026-12-23T03:00:00.000Z',
    lastVisitAt: '2026-12-23T03:00:00.000Z',
    verifiedBy: 'CS Satu',
    version: 1_767_000_000_000,
  })!;
  assert.equal(dedupeKeyOf(lagi), dedupeKeyOf(p));
  // Tanpa HP valid tidak ada event.
  assert.equal(
    buildCustomerVerifiedPayload({ monitorCustomerId: p.monitor_customer_id, name: 'X', phone: '123', verifiedBy: 'CS', version: 1 }),
    null,
  );
  // Deleted: event + status deleted, id candidate boleh null.
  const del = buildCustomerVerifiedPayload({
    event: 'customer.deleted',
    monitorCustomerId: p.monitor_customer_id,
    name: 'BUDI SANTOSO',
    phone: '081234567890',
    verifiedAt: p.verified_at,
    verifiedBy: 'Admin Pusat',
    version: p.version + 1000,
  })!;
  assert.equal(del.event, 'customer.deleted');
  assert.equal(del.status, 'deleted');
  assert.equal(del.id, null);
});

test('IDV_MOCK hanya staging/dev, production selalu mati', async () => {
  const { parseAppEnv, idvMockAllowed } = await import('./env.ts');
  assert.equal(parseAppEnv(undefined), 'production');
  assert.equal(parseAppEnv(''), 'production');
  assert.equal(parseAppEnv('aneh'), 'production');
  assert.equal(parseAppEnv('staging'), 'staging');
  assert.equal(parseAppEnv('DEV'), 'dev');
  assert.equal(idvMockAllowed('production', '1'), false);
  assert.equal(idvMockAllowed(undefined, '1'), false);
  assert.equal(idvMockAllowed('staging', '1'), true);
  assert.equal(idvMockAllowed('dev', 'true'), true);
  assert.equal(idvMockAllowed('staging', '0'), false);
  assert.equal(idvMockAllowed('staging', undefined), false);
});

test(
  'outbox: enqueue dedupe, backfill idempoten (IDV-UJI dilewati), publisher retry lalu terkirim',
  { skip: TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL belum diatur' },
  async (t) => {
    process.env.DATABASE_URL = TEST_DATABASE_URL!;
    const { applySchema, one, pool, q } = await import('./db.ts');
    const { backfillCustomerVerified, drainCustomerVerifiedOutbox, enqueueCustomerVerified } = await import('./customerverified.ts');
    await applySchema();
    const x = crypto.randomUUID().slice(0, 8);
    const nik = `320101120390${String(Math.floor(1000 + Math.random() * 9000))}`;
    const cust = await one(
      `INSERT INTO customers (nik, nama, tgl_lahir, hp, verified_at, idv_reference)
       VALUES ($1,$2,'12-03-1990','081234567890',now(),'REF-UJI-DB') RETURNING public_id`,
      [nik, `UJI VERIFIED ${x}`],
    );
    const dummy = await one(
      `INSERT INTO customers (nik, nama, hp, verified_at, idv_reference)
       VALUES ($1,$2,'081298765432',now(),'IDV-UJI-XXXX') RETURNING public_id`,
      [`320101120390${String(Math.floor(1000 + Math.random() * 9000))}`, `UJI DUMMY ${x}`],
    );
    // Customer lama: updated_at jauh sebelum watermark, jadi hanya terbaca backfill penuh.
    const lama = await one(
      `INSERT INTO customers (nik, nama, hp, verified_at, idv_reference, updated_at)
       VALUES ($1,$2,'081211112222',now() - interval '3 hours','REF-UJI-LAMA',now() - interval '3 hours') RETURNING public_id`,
      [`320101120391${String(Math.floor(1000 + Math.random() * 9000))}`, `UJI LAMA ${x}`],
    );
    const semua = [cust.public_id, dummy.public_id, lama.public_id];
    t.after(async () => {
      await q('DELETE FROM customer_verified_outbox WHERE monitor_customer_id = ANY($1)', [semua]);
      await q('DELETE FROM customers WHERE public_id = ANY($1)', [semua]);
      await pool.end();
    });

    // Backfill membuat event customer ini (dummy IDV-UJI dilewati); jalan
    // kedua tidak menggandakannya.
    await backfillCustomerVerified();
    await backfillCustomerVerified();
    assert.equal((await q('SELECT id FROM customer_verified_outbox WHERE monitor_customer_id = $1', [dummy.public_id])).length, 0);
    const rows = await q('SELECT * FROM customer_verified_outbox WHERE monitor_customer_id = $1', [cust.public_id]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].payload.phone_mask, '0812****7890');
    assert.ok(!JSON.stringify(rows[0].payload).includes(nik));
    // Putaran pertama (tanpa watermark) juga membaca customer lama: buang event-nya, diuji lagi di bawah.
    await q('DELETE FROM customer_verified_outbox WHERE monitor_customer_id = $1', [lama.public_id]);

    // Enqueue payload sama persis -> dedupe, tidak ada baris baru.
    const lagi = await enqueueCustomerVerified(q, {
      candidateId: rows[0].payload.id,
      monitorCustomerId: cust.public_id,
      name: rows[0].payload.name,
      phone: '081234567890',
      branchCode: rows[0].payload.branch_code,
      branchName: rows[0].payload.branch_name,
      verifiedAt: rows[0].payload.verified_at,
      lastVisitAt: rows[0].payload.last_visit_at,
      verifiedBy: rows[0].payload.verified_by,
      version: Number(rows[0].payload.version),
    });
    assert.equal(lagi?.outboxId, null);

    // Publisher: gagal dulu (retry terjadwal), lalu terkirim.
    let gagal = true;
    const post = async () => {
      if (gagal) throw new Error('rapig-system 503');
      return { ok: true };
    };
    const pertama = await drainCustomerVerifiedOutbox(post, () => {});
    assert.equal(pertama.failed, 1);
    let row = await one('SELECT * FROM customer_verified_outbox WHERE id = $1', [rows[0].id]);
    assert.equal(row.published_at, null);
    assert.ok(row.attempts >= 1 && row.last_error.includes('503'));
    await q('UPDATE customer_verified_outbox SET available_at = now() WHERE id = $1', [rows[0].id]);
    gagal = false;
    const kedua = await drainCustomerVerifiedOutbox(post, () => {});
    assert.equal(kedua.sent, 1);
    row = await one('SELECT * FROM customer_verified_outbox WHERE id = $1', [rows[0].id]);
    assert.ok(row.published_at);

    // Watermark: putaran biasa tidak memindai ulang customer yang tidak berubah sejak putaran sebelumnya.
    const { BACKFILL_WATERMARK } = await import('./customerverified.ts');
    // Putaran pertama (tanpa watermark) sudah membaca semua dan menyimpan watermark.
    assert.ok((await q('SELECT 1 FROM job_watermark WHERE name = $1', [BACKFILL_WATERMARK])).length, 'watermark tersimpan');
    await q(`UPDATE job_watermark SET value = now() WHERE name = $1`, [BACKFILL_WATERMARK]);
    const outboxLama = () => q('SELECT payload FROM customer_verified_outbox WHERE monitor_customer_id = $1 ORDER BY created_at', [lama.public_id]);
    await backfillCustomerVerified();
    assert.equal((await outboxLama()).length, 0, 'customer di belakang watermark tidak dibaca putaran biasa');
    await backfillCustomerVerified(() => {}, { full: true });
    assert.equal((await outboxLama()).length, 1, 'backfill penuh tetap membaca semua');
    // Berubah (trigger menggeser updated_at) -> terbaca lagi di putaran biasa, dengan versi baru.
    await q(`UPDATE customers SET hp = '081233334444' WHERE public_id = $1`, [lama.public_id]);
    await backfillCustomerVerified();
    const dua = await outboxLama();
    assert.equal(dua.length, 2);
    assert.equal(dua[1].payload.phone_mask, '0812****4444');
  },
);
