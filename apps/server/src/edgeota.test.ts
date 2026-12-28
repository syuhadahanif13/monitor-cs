// Remote update (OTA) of the Linux edge: version order and package architecture (pure functions of edgeota.ts).
// The whole flow (update, refused package, rollback, power cut) was tested on a Debian container with systemd;
// see README section "Update jarak jauh edge Linux".
import assert from 'node:assert/strict';
import test from 'node:test';

process.env.DATABASE_URL ??= 'postgres://x@127.0.0.1:1/x';

test('versiLebihBaru membandingkan angka, bukan teks', async () => {
  const { versiLebihBaru } = await import('./edgeota.ts');
  assert.equal(versiLebihBaru('1.7.10', '1.7.9'), true);
  assert.equal(versiLebihBaru('1.7.9', '1.7.10'), false);
  assert.equal(versiLebihBaru('1.8.0', '1.7.99'), true);
  assert.equal(versiLebihBaru('1.7.8', '1.7.8'), false);
  assert.equal(versiLebihBaru('2.0.0', '1.9.9'), true);
});

test('archDari: paket sesuai platform edge, edge Android tidak', async () => {
  const { archDari } = await import('./edgeota.ts');
  assert.equal(archDari('linux arm64'), 'arm64');
  assert.equal(archDari('linux x64'), 'amd64');
  assert.equal(archDari('android arm64'), null);
  assert.equal(archDari(undefined), null);
});

test('protokol OTA: nama field baru dan nama lama untuk edge 1.7.8/1.7.9', async () => {
  const { perintahUpdate, bacaHasilUpdate } = await import('./edgeota.ts');
  const p = perintahUpdate('1.8.0', { url: 'https://x.test/a.deb', sha256: 'f'.repeat(64) }, 'arm64');
  assert.deepEqual([p.targetVersion, p.packageUrl, p.version, p.url], ['1.8.0', 'https://x.test/a.deb', '1.8.0', 'https://x.test/a.deb']);
  const t = 'edge_update_result';
  assert.deepEqual(bacaHasilUpdate({ type: t, fromVersion: '1.7.9', toVersion: '1.8.0', status: 'success', error: null }), { status: 'sukses', dari: '1.7.9', ke: '1.8.0', alasan: undefined });
  assert.deepEqual(bacaHasilUpdate({ type: t, status: 'rollback', from: '1.7.8', to: '1.7.9', reason: 'x' }), { status: 'rollback', dari: '1.7.8', ke: '1.7.9', alasan: 'x' });
  assert.equal(bacaHasilUpdate({ type: t, status: 'aneh' }), null);
});
