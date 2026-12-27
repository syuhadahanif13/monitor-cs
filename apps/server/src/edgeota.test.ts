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
