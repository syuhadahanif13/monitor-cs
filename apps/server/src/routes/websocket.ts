// WebSocket: konsol, tablet, layar, dan edge.
import type { FastifyInstance } from 'fastify';
import { audit, one, q, urutCounter } from '../db.ts';
import { checkPin, loginFailed, loginOk, randomToken, readStaffToken } from '../auth.ts';
import { checkReading, saveReading, type TruexReading } from '../xrfdevice.ts';
import { publishUnassigned, joinAgent, leaveAgent, servesCounter, edgeOnline, markSharedAgent, joinClient, joinDeviceCam, parseCams, touchXrfRun, xrfReadingCounter, xrfTerakhir } from '../realtime.ts';
import { HttpError, bad, counterForDisplay, edgeSockets, edgeTarget, isEdgeLogin, loginCheck } from './bersama.ts';

export async function websocketRoutes(app: FastifyInstance) {
  // ---------- WebSockets ----------
  app.get('/ws/staff', { websocket: true }, async (ws, req) => {
    const { token, counter } = req.query as { token: string; counter: string };
    const s = readStaffToken(token);
    const c = s && (await one('SELECT id FROM counters WHERE id = $1 AND branch_id = $2', [counter, s.branchId]));
    if (!c) return ws.close(4001, 'unauthorized');
    await joinClient(c.id, ws, 'staff', { staff: { sid: s.sid, role: s.role } });
  });

  app.get('/ws/display', { websocket: true }, async (ws, req) => {
    const { token, lihat, biner, webp } = req.query as { token: string; lihat?: string; biner?: string; webp?: string };
    const c = await counterForDisplay(String(token ?? ''));
    if (!c) return ws.close(4001, 'unauthorized');
    // lihat: the cameras the tablet shows (none = no pictures until it says so); biner=1: pictures as binary; webp=1: it can show WebP
    await joinClient(c.id, ws, 'display', { cams: parseCams(lihat), biner: biner === '1', webp: webp === '1' });
  });

  // Browser device camera (laptop/tablet webcam) as frame source; staff login required.
  app.get('/ws/devicecam', { websocket: true }, async (ws, req) => {
    const { token, counter } = req.query as { token: string; counter: string };
    const s = readStaffToken(token);
    const c = s && (await one('SELECT id FROM counters WHERE id = $1 AND branch_id = $2', [counter, s.branchId]));
    if (!c) return ws.close(4001, 'unauthorized');
    if (ws.readyState !== ws.OPEN) return;
    joinDeviceCam(c.id, ws);
  });

  // Edge sign-in with a staff account → its own token (edl_…). Called by the edge app on the device.
  app.post('/api/edge/login', async (req) => {
    const b = (req.body ?? {}) as { username?: string; pin?: string; host?: string };
    const login = String(b.username ?? '').trim().toLowerCase();
    loginCheck(login); // same lockout as the staff login (shared counter per account)
    const s = await one('SELECT * FROM staff WHERE username = $1 OR (email IS NOT NULL AND lower(email) = $1) ORDER BY username = $1 DESC LIMIT 1', [login]);
    if (!s || !s.pin_hash || !checkPin(String(b.pin ?? ''), s.pin_hash)) {
      loginFailed(login);
      throw new HttpError(401, 'Username atau PIN/password salah');
    }
    loginOk(login);
    if (!s.active) throw new HttpError(401, 'Akun nonaktif — hubungi admin');
    const token = 'edl_' + randomToken(24);
    const host = String(b.host ?? '').slice(0, 80) || null;
    // Head Store: the edge serves every counter of the branch, for every CS there (see joinHeadStoreEdge). A branch with
    // one counter gets it as its main counter at once; otherwise Head Store may pick one on the Edge page.
    const headStore = s.role === 'headstore';
    const t = headStore
      ? await one(
          `INSERT INTO edge_logins (token, staff_id, host, counter_id)
           SELECT $1, $2, $3, (SELECT CASE WHEN count(*) = 1 THEN (array_agg(id))[1] END FROM counters WHERE branch_id = $4)
           RETURNING (SELECT c.nama FROM counters c WHERE c.id = edge_logins.counter_id) AS nama,
                     (SELECT b.nama FROM branches b WHERE b.id = $4) AS branch, counter_id`,
          [token, s.id, host, s.branch_id],
        ).then((r) => (r?.counter_id ? r : null))
      : await q('INSERT INTO edge_logins (token, staff_id, host) VALUES ($1,$2,$3)', [token, s.id, host]).then(() =>
          one(
            'SELECT c.nama, b.nama AS branch FROM tablets t JOIN counters c ON c.id = t.counter_id JOIN branches b ON b.id = c.branch_id WHERE t.staff_id = $1',
            [s.id],
          ),
        );
    await audit(null, s.nama, 'edge.login', { host });
    return { token, staff: { nama: s.nama, username: s.username }, counter: t ? { nama: t.nama, branch: t.branch } : null };
  });

  app.post('/api/edge/logout', async (req) => {
    const token = String(req.headers['x-agent-token'] ?? '');
    if (!isEdgeLogin(token)) return { ok: true };
    const r = await one('DELETE FROM edge_logins WHERE token = $1 RETURNING staff_id', [token]);
    if (r) {
      const st = await one('SELECT nama FROM staff WHERE id = $1', [r.staff_id]);
      await audit(null, st?.nama ?? 'edge', 'edge.logout', {});
    }
    return { ok: true };
  });

  // Tablet edge → hasil ukur alat XRF TrueX (satu pembacaan per kiriman, foto opsional).
  // Satu-satunya jalur data alat ke server; otentikasi = token agent counter (header).
  /**
   * No XRF test runs in the branch (CS shot before pressing "Mulai uji XRF", or the test stopped by itself): the reading
   * belongs to the counter checking gold now — a running transaction at the Cek emas or Validasi step. Several: the one
   * whose XRF test ended last, then the edge's own counter, then the one that moved most recently.
   */
  async function counterSedangCek(branchId: string, milik: string | null): Promise<string | null> {
    const list = await q<{ id: string }>(
      `SELECT c.id FROM counters c JOIN transactions t ON t.id = c.active_tx_id
        WHERE c.branch_id = $1 AND t.status = 'aktif' AND t.step IN ('cek', 'validasi')
        ORDER BY COALESCE(t.updated_at, t.created_at) DESC`,
      [branchId],
    );
    if (list.length <= 1) return list[0]?.id ?? null;
    const ada = (id: string | null) => !!id && list.some((c) => c.id === id);
    const terakhir = xrfTerakhir(branchId);
    return ada(terakhir) ? terakhir : ada(milik) ? milik : list[0].id;
  }

  app.post('/api/agent/xrf-readings', { bodyLimit: 8 * 1024 * 1024 }, async (req) => {
    const tgt = await edgeTarget(String(req.headers['x-agent-token'] ?? ''));
    if (!tgt) throw new HttpError(401, 'Token agent tidak valid');
    // The branch shares the analyzer: a reading belongs to the counter whose XRF test runs now, wherever the edge sits.
    // A Head Store edge serves the whole branch, so it needs no counter of its own for that.
    // A Head Store edge serves its account's branch; others the branch of their counter (a CS account without a tablet:
    // the account's branch).
    const branchId =
      (tgt.headStore && tgt.branchId) ||
      (tgt.counterId && (await one<{ branch_id: string }>('SELECT branch_id FROM counters WHERE id = $1', [tgt.counterId]))?.branch_id) ||
      tgt.branchId;
    const id =
      (branchId && xrfReadingCounter(branchId)) ||
      (branchId && (await counterSedangCek(branchId, tgt.counterId))) ||
      tgt.counterId ||
      (branchId && (await one<{ id: string }>(`SELECT id FROM counters WHERE branch_id = $1 ORDER BY ${urutCounter()} LIMIT 1`, [branchId]))?.id);
    if (!id) throw new HttpError(409, 'Akun edge ini belum memasang tablet pelanggan di counter mana pun');
    const c = { id };
    const b = (req.body ?? {}) as { reading?: unknown; photo?: string; photoType?: string };
    const why = checkReading(b.reading);
    if (why) throw bad(`Pembacaan XRF ditolak: ${why}`);
    let photo: { buf: Buffer; ext: string } | undefined;
    if (typeof b.photo === 'string' && b.photo.length) {
      const buf = Buffer.from(b.photo, 'base64');
      const png = buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      const jpg = buf[0] === 0xff && buf[1] === 0xd8;
      if (!png && !jpg) throw bad('Foto XRF harus PNG atau JPEG');
      photo = { buf, ext: png ? 'png' : 'jpg' };
    }
    const r = await saveReading(b.reading as TruexReading, c.id, photo);
    if (r.created) await audit(null, 'tablet-edge', 'xrf_device.received', { readingNo: (b.reading as TruexReading).readingNo });
    if (r.created) touchXrfRun(c.id);
    await publishUnassigned(c.id);
    return { ok: true, id: r.id, created: r.created };
  });

  app.get('/ws/agent', { websocket: true }, async (ws, req) => {
    const token = String(req.headers['x-agent-token'] ?? '');
    const tgt = await edgeTarget(token);
    if (!tgt) return ws.close(4001, 'unauthorized');
    // The token lookup is async: a socket that closed meanwhile must not replace a newer one.
    if (ws.readyState !== ws.OPEN) return;
    if (tgt.staff) {
      // Signed-in edge: remember it per account so it can follow the account's tablet.
      const set = edgeSockets.get(tgt.staff.id) ?? new Set();
      set.add(ws);
      edgeSockets.set(tgt.staff.id, set);
      ws.on('close', () => {
        set.delete(ws);
        if (!set.size) edgeSockets.delete(tgt.staff!.id);
      });
      void q('UPDATE edge_logins SET last_seen_at = now() WHERE token = $1', [token]);
    }
    if (tgt.headStore && tgt.branchId) return joinHeadStoreEdge(ws, tgt.counterId, tgt.branchId, tgt.staff!.nama);
    if (tgt.staff && tgt.branchId) return joinCsEdge(ws, tgt.counterId, tgt.branchId, tgt.staff.nama);
    const c = tgt.counterId
      ? await one('SELECT c.id, c.nama, b.nama AS branch FROM counters c JOIN branches b ON b.id = c.branch_id WHERE c.id = $1', [tgt.counterId])
      : null;
    ws.send(
      JSON.stringify({
        type: 'edge_assign',
        account: tgt.staff ? { nama: tgt.staff.nama } : null,
        counter: c ? { id: c.id, nama: c.nama, branch: c.branch } : null,
        reason: c ? null : 'Akun ini belum memasang tablet pelanggan. Pasang tablet (QR atau login) — edge langsung tersambung ke counter yang sama.',
        // this server takes camera pictures as binary messages (Linux edge 1.7.7+ then sends them that way)
        frameBiner: true,
      }),
    );
    if (!c) return; // waits; reconnected as soon as the account pairs a tablet
    app.log.info(`agent online: ${c.nama}${tgt.staff ? ` (akun ${tgt.staff.nama})` : ''}`);
    joinAgent(c.id, ws);
  });

  /**
   * Edge signed in with a CS account: its cameras, scale, water scale and XRF analyzer are shared by every CS of the
   * branch, one transaction at a time. It stays with the counter whose transaction it serves until that transaction
   * ends (paid, cancelled), then moves to the counter of the branch whose transaction has waited longest; with no
   * transaction running anywhere it goes back to the counter of the account's own tablet. Counters that have an edge
   * of their own (or a Head Store edge) are left alone.
   */
  async function joinCsEdge(ws: any, milik: string | null, branchId: string, akun: string) {
    markSharedAgent(ws);
    let pegang: string | null = null;
    let dikabari = '';
    let sibuk = false;
    const putar = async () => {
      if (sibuk) return;
      sibuk = true;
      try {
        const list = await q<{ id: string; nama: string; branch: string; mulai: string | null }>(
          `SELECT c.id, c.nama, b.nama AS branch, t.created_at AS mulai
             FROM counters c JOIN branches b ON b.id = c.branch_id
             LEFT JOIN transactions t ON t.id = c.active_tx_id AND t.status = 'aktif'
            WHERE c.branch_id = $1`,
          [branchId],
        );
        if (ws.readyState !== ws.OPEN) return;
        // the counter's own edge came back and took it over
        if (pegang && !servesCounter(pegang, ws)) pegang = null;
        const aktif = (id: string | null) => !!id && !!list.find((c) => c.id === id)?.mulai;
        let tujuan = pegang;
        if (!aktif(pegang)) {
          // the next transaction in line: the longest-waiting one at a counter without an edge of its own
          const antre = list
            .filter((c) => c.mulai && (c.id === pegang || !edgeOnline(c.id)))
            .sort((a, b) => new Date(a.mulai!).getTime() - new Date(b.mulai!).getTime());
          tujuan = antre[0]?.id ?? (milik && list.some((c) => c.id === milik) && (milik === pegang || !edgeOnline(milik)) ? milik : pegang);
        }
        if (tujuan !== pegang) {
          if (pegang) leaveAgent(pegang, ws);
          pegang = tujuan && joinAgent(tujuan, ws) ? tujuan : null;
        }
        const c = list.find((x) => x.id === pegang);
        const kabar = JSON.stringify({
          type: 'edge_assign',
          account: { nama: akun },
          counter: c ? { id: c.id, nama: c.nama, branch: c.branch } : null,
          reason: c ? null : 'Menunggu transaksi CS di cabang ini — perangkat dipakai bergantian per transaksi.',
          frameBiner: true,
        });
        if (kabar !== dikabari) {
          dikabari = kabar;
          ws.send(kabar);
          if (c) app.log.info(`agent online: ${c.nama} (akun CS ${akun}, bergantian)`);
        }
      } finally {
        sibuk = false;
      }
    };
    await putar();
    // a few seconds after a transaction ends, the next CS in line gets the devices
    const t = setInterval(() => void putar().catch(() => {}), Number(process.env.EDGE_CS_PUTAR_MS) || 3_000);
    ws.on('close', () => clearInterval(t));
  }

  /**
   * Edge signed in with a Head Store account: one edge for the whole branch. It joins its chosen counter (taking it
   * over), and every other counter of the branch that has no edge of its own, so CS at any counter use its scale,
   * cameras and analyzer. Every 30 s it picks up counters that became free or were added.
   */
  async function joinHeadStoreEdge(ws: any, utama: string | null, branchId: string, akun: string) {
    markSharedAgent(ws);
    let dikabari = '';
    // Only the first round takes the chosen counter over from another edge; later rounds just fill free counters.
    const gabung = async (awal: boolean) => {
      const list = await q<{ id: string; nama: string; branch: string }>(
        `SELECT c.id, c.nama, b.nama AS branch FROM counters c JOIN branches b ON b.id = c.branch_id WHERE c.branch_id = $1 ORDER BY ${urutCounter('c.nama')}`,
        [branchId],
      );
      if (ws.readyState !== ws.OPEN) return;
      const ikut = list.filter((c) => joinAgent(c.id, ws, !(awal && c.id === utama)));
      const pertama = ikut.find((c) => c.id === utama) ?? ikut[0];
      const nama = !pertama ? null : ikut.length === 1 ? pertama.nama : `${pertama.nama} + ${ikut.length - 1} counter lain`;
      const kabar = JSON.stringify({
        type: 'edge_assign',
        account: { nama: akun },
        counter: pertama ? { id: pertama.id, nama, branch: pertama.branch } : null,
        counters: ikut.map((c) => c.nama),
        reason: pertama ? null : list.length ? 'Semua counter cabang sudah memakai edge masing-masing.' : 'Cabang ini belum punya counter.',
        frameBiner: true,
      });
      if (kabar !== dikabari) {
        dikabari = kabar;
        ws.send(kabar);
        if (pertama) app.log.info(`agent online: ${nama} (akun Head Store ${akun})`);
      }
    };
    await gabung(true);
    const t = setInterval(() => void gabung(false).catch(() => {}), 30_000);
    ws.on('close', () => clearInterval(t));
  }
}
