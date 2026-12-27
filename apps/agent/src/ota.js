// Remote update (OTA), edge side (package install only; see apps/edge-linux-app/debian/ota-update.sh).
//
// The server sends {type: "edge_update", version, url, sha256} over this edge's authenticated socket when the
// counter is idle. The edge checks again that nothing is going on at the counter (second gate), then writes the
// request for the root updater (rajaemas-edge-ota.path), which downloads, checks the checksum, installs, restarts
// this service and rolls back by itself. Every step is reported to the server: {type: "edge_update_result",
// status: ditunda | ditolak | mulai | sukses | gagal | rollback, from, to, reason}.
import fs from 'node:fs';
import path from 'node:path';

const DIR = process.env.RAJAEMAS_EDGE_OTA_DIR || '/var/lib/rajaemas-edge/ota';
const UNIT = '/lib/systemd/system/rajaemas-edge-ota.path';
const VERSI = /^\d+\.\d+\.\d+$/;
const SHA = /^[0-9a-f]{64}$/i;

/** Installed from the .deb with the updater (a git install or a dev run cannot update itself). */
export function otaSupported() {
  if (process.env.RAJAEMAS_EDGE_OTA_DIR) return true;
  return fs.existsSync(UNIT) && fs.existsSync(DIR);
}

function lebihBaru(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i];
  return false;
}

/**
 * @param {{ version: string, log: any, send: (msg: object) => boolean, sibuk: () => string | null }} o
 *   send: false when not connected
 *   sibuk: why the counter is not idle now (null = idle)
 */
export function createOta({ version, log, send, sibuk }) {
  const req = path.join(DIR, 'request.json');
  const res = path.join(DIR, 'result.json');
  const lapor = (status, to, reason = null, from = version) => send({ type: 'edge_update_result', status, from, to, reason });

  const ota = {
    /** A command of the server. */
    handle(msg) {
      const to = String(msg.version ?? '');
      if (!otaSupported()) return lapor('ditolak', to, 'edge ini tidak dipasang dari paket .deb (update jarak jauh tidak tersedia)');
      if (!VERSI.test(to) || !SHA.test(String(msg.sha256 ?? '')) || !/^https?:\/\/\S+\.deb$/.test(String(msg.url ?? ''))) return lapor('ditolak', to, 'perintah update tidak lengkap');
      if (!lebihBaru(to, version)) return lapor('ditolak', to, `${to} tidak lebih baru dari ${version}`);
      const s = sibuk();
      if (s) {
        log.info(`Update ${to} ditunda: ${s}`);
        return lapor('ditunda', to, s);
      }
      if (fs.existsSync(req)) return lapor('ditunda', to, 'update sebelumnya belum diproses');
      try {
        const tmp = `${req}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ version: to, url: msg.url, sha256: String(msg.sha256).toLowerCase(), from: version, at: new Date().toISOString() }), { mode: 0o640 });
        fs.renameSync(tmp, req); // the updater only ever sees a whole file
      } catch (e) {
        return lapor('gagal', to, `permintaan tidak bisa ditulis: ${e.message}`);
      }
      log.info(`Update ${version} → ${to}: diserahkan ke pemasang (layanan akan dijalankan ulang)`);
      lapor('mulai', to);
    },

    /** Once connected: the outcome of the last update (written by the updater, possibly before this restart). */
    laporHasil() {
      let r;
      try {
        r = JSON.parse(fs.readFileSync(res, 'utf8'));
      } catch {
        return;
      }
      if (!send({ type: 'edge_update_result', status: r.status, from: r.from, to: r.to, reason: r.reason })) return; // next time
      (r.status === 'sukses' ? log.info : log.warn)(`Update ${r.from ?? '?'} → ${r.to ?? '?'}: ${r.status}${r.reason ? ` (${r.reason})` : ''}`);
      try {
        fs.renameSync(res, path.join(DIR, 'result.sent.json'));
      } catch {}
    },
  };
  // an outcome that did not restart this service (refused package, failed download) is reported too
  if (otaSupported()) setInterval(() => ota.laporHasil(), 10_000).unref();
  return ota;
}
