// Edge side of the remote update: node --test apps/agent/src/*.test.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-ota-'));
process.env.RAJAEMAS_EDGE_OTA_DIR = DIR;
const { createOta } = await import('./ota.js');
const log = { info() {}, warn() {} };
const sha = 'a'.repeat(64);
const perintah = { type: 'edge_update', targetVersion: '1.8.1', packageUrl: 'https://contoh.test/rajaemas-edge_1.8.1_arm64.deb', sha256: sha };
const REQ = path.join(DIR, 'request.json');

function edge({ sibuk = null } = {}) {
  const kirim = [];
  return { kirim, ota: createOta({ version: '1.8.0', log, sibuk: () => sibuk, send: (m) => kirim.push(m) > 0 }) };
}

test('transaksi aktif: update tidak dijalankan', () => {
  const { ota, kirim } = edge({ sibuk: 'counter sedang melayani transaksi' });
  ota.handle(perintah);
  assert.equal(fs.existsSync(REQ), false);
  assert.deepEqual(kirim, [{ type: 'edge_update_result', fromVersion: '1.8.0', toVersion: '1.8.1', status: 'ditunda', error: 'counter sedang melayani transaksi' }]);
});

test('perintah cacat atau versi lama ditolak', () => {
  const { ota, kirim } = edge();
  ota.handle({ ...perintah, sha256: 'x' });
  ota.handle({ ...perintah, packageUrl: 'file:///etc/passwd' });
  ota.handle({ ...perintah, targetVersion: '1.7.9' });
  assert.deepEqual(kirim.map((m) => m.status), ['ditolak', 'ditolak', 'ditolak']);
  assert.equal(fs.existsSync(REQ), false);
});

test('loket idle: diserahkan ke pemasang, versi dan alamat dari server', () => {
  const { ota, kirim } = edge();
  ota.handle(perintah);
  const r = JSON.parse(fs.readFileSync(REQ, 'utf8'));
  assert.deepEqual([r.version, r.url, r.sha256, r.from], ['1.8.1', perintah.packageUrl, sha, '1.8.0']);
  assert.equal(kirim[0].status, 'mulai');
  fs.rmSync(REQ);
  // names used by servers before 1.8.0
  ota.handle({ type: 'edge_update', version: '1.8.1', url: perintah.packageUrl, sha256: sha });
  assert.equal(fs.existsSync(REQ), true);
  fs.rmSync(REQ);
});

test('hasil pemasang dilaporkan sekali, sesuai protokol', () => {
  const { ota, kirim } = edge();
  const tulis = (o) => fs.writeFileSync(path.join(DIR, 'result.json'), JSON.stringify(o));
  tulis({ status: 'sukses', from: '1.7.9', to: '1.8.0', reason: null });
  ota.laporHasil();
  ota.laporHasil();
  assert.deepEqual(kirim, [{ type: 'edge_update_result', fromVersion: '1.7.9', toVersion: '1.8.0', status: 'success', error: null }]);
  tulis({ status: 'rollback', from: '1.8.0', to: '1.8.1', reason: 'tidak tersambung' });
  ota.laporHasil();
  assert.deepEqual(kirim[1], { type: 'edge_update_result', fromVersion: '1.8.0', toVersion: '1.8.1', status: 'rollback', error: 'tidak tersambung' });
});
