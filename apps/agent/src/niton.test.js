// Niton XL2 reader: node --test apps/agent/src/niton.test.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { CMD, NitonPuller, Pemotong, bacaHasil, bacaInfo, bukaPort, pesan } from './niton.js';
import { nitonPorts } from './nitonport.js';

// Reading 135 exactly as an XL2 100G sent it (gzip + base64). Au 1.83, Zn 34.23 and Ti 20.50 were compared with its screen.
const ASLI = zlib.gunzipSync(Buffer.from([
  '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',
].join(''), 'base64'));

// Reading 137 as the XL2 pushed it by itself when a live test ended (2026-12-30); the values are those on its last screen.
const LANGSUNG = zlib.gunzipSync(Buffer.from([
  'H4sIAAAAAAAC/+1Ze4xcVRm/53HvndndbnfKDBCDsdJSEWNRXiLS3ZndmT5iC3Pp/QrRiGyhgFKpFtAoYo1oFXykQRNNkKQJ2BglQEmDKAipUtFEEkMUawIhUN5gt+xj5r7OOf7OzLa7',
  '20l0oOBfe5OZOfc8fuc7v+/7ft/J7k8uXeo4fEeI71scx1mEzyX47Mfn/OMdJ2KOs/NkZ+bxhLN0abvJnP/9LLtEfHSROGXxlVd+o/Lc114oN07tq9j+/a8+vvepDScOv/i3i4Z3vmes',
  '/JVHnh165A5/2PnmsseeWHv2yP47P7J35Ql3jPxg+Wkjv99+0bDjnDjsvOXnPudYn5WbR6+67r+MX7Bl8fpNo1svv/ptjq/asvmKxfXNo9dvWlzfumXj6MbNm+aMP/HXx/9gP0f3v3NP',
  'OXfYj/xtIqy/dvos+yrlbd+/fMiCzh6vnfqtcvXWe4a6xVszjffjPZeVd37srA68fX//Xvmmqfu7xhu5ov17w46HyzfduaQD7/bdrLJrU6NrvMpV7d/rN+ws3/jKSR14VH6m/IUdB7rG',
  'q0/bd/oDd5Q/8MGnB4/GW3jVRHnJvQe7xrtoOthyH8rKvU/EHXiviFMq5WZPuWu8G9q/1zz4xtDuX53fgffh3u+Wa3/Z3f15N07z/vqXhrYl1IH3089vGzxw4O7Brv0xbd/dE+cNXTd5',
  'TQfePTefO/jl8du6xqtfP9P+3YLPduBteHZ8xQ83X9s13pqtM+39n3i8A++hAz8f/OXOR7vGu3jxTHvLopvPOxqvvHrJIHvgrK79sWqWtLxxj1pxNN5dja8P/qu/e3+sGp1pX/rwSR3n',
  '/c7aGwfvu+nXXeN9aloPTtu4bLhR3N6Rb3t23VyZvOX0ruN5ZDpelj155tBzd27vsG/vM43BT192qGv7LvjcTPtH79/cgXfpkz1Dv3hdd403smWm/XG+tAPvHMEGH3v0hq7xVk77d33f',
  '/UMPid904J29bdfgZ67e1zXeumtnXQdeuqsD79yVj6zYnlvf/Xln5cdv967q8O/rL+9Z8cd967rGC6f98bPVeyqju/7ZgXfyS2cM3b57oOv8+OTo1lErCWu+euZg7dsbO/LjrT4XL1/e',
  'UYTf6aI+jzePN483jzePN483jzePN483jzePN4/3buDZvx9Wj3ecnQttO9fX7v3zsON8seI4fRX7t983bz1j+NgsNEVmiOlMUsYMC7RmxI3JAm50TShOmVCyKDOS2mhShkuKXROTJ5gp',
  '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',
  '9OBt/wGDy4AQXiQAAA==',
].join(''), 'base64'));

/** A message as the analyzer sends it (status 0x90 first in the body). */
function dariAlat(cmd, isi, status = 0x90) {
  const b = Buffer.concat([Buffer.from([cmd, 0, 0, 0, 0, 1, status]), isi, Buffer.from([0, 0, 0x92])]);
  b.writeUInt32LE(b.length, 1);
  let s = 0x92;
  for (const x of b.subarray(0, -3)) s += x;
  b.writeUInt16LE(s & 0xffff, b.length - 3);
  return b;
}
const isiAsli = () => Buffer.from(ASLI.subarray(7, -3));
const hasil = (no, menit = 8) => {
  const isi = isiAsli();
  isi.writeUInt32LE(no, 4);
  isi[0x59] = menit;
  return dariAlat(CMD.HASIL, isi);
};
const info = (sn = 'XL2-116641') => {
  const isi = Buffer.alloc(0x14f);
  isi.writeUInt16LE(0x2211, 2);
  isi.write(sn, 4, 'latin1');
  return dariAlat(CMD.INFO, isi);
};
const tunggu = async (cek, ms = 3000) => {
  for (const t = Date.now(); Date.now() - t < ms; ) {
    if (cek()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail('batas waktu');
};

test('hanya pesan sambung/putus yang bisa dibuat; perintah lain (0xB4 menyalakan X-ray) ditolak', () => {
  assert.equal(pesan(0xa8, 0, 0x25).toString('hex'), 'a80e00000000' + '25' + 'e84e0000' + 'a302' + '92');
  assert.equal(pesan(0xa8, 1, 0x30)[6], 0x30);
  for (let c = 0; c < 256; c++) if (c !== 0xa8) assert.throws(() => pesan(c, 0, 0x25));
  assert.throws(() => pesan(0xa8, 0, 0x01));
});

test('hasil asli #135 terbaca sama dengan layar alat', () => {
  const [p, ...sisa] = new Pemotong().push(ASLI);
  assert.equal(sisa.length, 0);
  assert.equal(p.cmd, CMD.HASIL);
  assert.equal(p.status, 0x90);
  const r = bacaHasil(p.isi);
  const e = Object.fromEntries(r.elements.map((x) => [x.element, x]));
  assert.equal(r.readingNo, 135);
  assert.equal(r.time, '2025-12-31 02:08:36');
  assert.equal(e.Au.value, 1.828);
  assert.equal(e.Au.error, 0.566);
  assert.equal(e.Zn.value, 34.226);
  assert.equal(e.Ti.value, 20.497);
  assert.deepEqual({ value: e.Pt.value, lod: e.Pt.lod }, { value: null, lod: 0.379 });
  assert.equal(r.karat, 0.439);
  assert.equal(r.bestMatch, 'Gold Plate Probable');
  assert.ok(!e.Karat);
  assert.ok(Math.abs(r.elements.reduce((s, x) => s + (x.value ?? 0), 0) - 100) < 0.05);
});

test('format yang tidak dikenal ditolak, bukan ditebak', () => {
  const jenis = isiAsli();
  jenis.writeUInt32LE(0x13, 8);
  assert.throws(() => bacaHasil(jenis), /tidak dikenal/);
  assert.throws(() => bacaHasil(isiAsli().subarray(0, -1)), /panjang/);
  const au = isiAsli();
  au.writeFloatLE(NaN, 0x4bc + 8);
  assert.throws(() => bacaHasil(au), /nilai Au/);
  au.writeFloatLE(60, 0x4bc + 8); // total 158%
  assert.throws(() => bacaHasil(au), /jumlah/);
  assert.throws(() => bacaHasil(Buffer.alloc(20)), /panjang/);
  assert.equal(bacaInfo(Buffer.alloc(40)), null);
});

test('pemotong: pecahan kecil, teks SHELL, pesan rusak, dan pesan yang terputus', () => {
  const p = new Pemotong();
  const rusak = Buffer.from(ASLI);
  rusak[0x500] ^= 1;
  const aliran = Buffer.concat([Buffer.from('\r\nSHELL:\\>'), info(), rusak, ASLI]);
  const out = [];
  for (let i = 0; i < aliran.length; i += 61) out.push(...p.push(aliran.subarray(i, i + 61)));
  assert.deepEqual(out.map((x) => x.cmd), [CMD.INFO, CMD.HASIL]);
  assert.equal(bacaInfo(out[0].isi).serial, 'XL2-116641');
  // the live screen the XL2 sends while connected: 8569 bytes, no checksum; its pixels may look like a message
  const layar = Buffer.alloc(8569, 0x10);
  layar.set([0x81, 0x79, 0x21, 0, 0, 0xfe, 0xd0]);
  layar.set([0x94, 0x00, 0x20, 0x03, 0x00, 0x00, 0x90], 8000);
  assert.deepEqual(new Pemotong().push(Buffer.concat([layar, ASLI, layar, info()])).map((x) => x.cmd), [CMD.HASIL, CMD.INFO]);
  p.push(ASLI.subarray(0, 4000), 1000);
  assert.equal(p.push(ASLI, 5000).length, 1);
});

test('port Niton dikenali dari ID USB, adaptor timbangan tidak', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'niton-sys-'));
  for (const [tty, id] of [['ttyACM0', ['04D6', '4002']], ['ttyUSB0', ['1a86', '7523']]]) {
    const usb = path.join(d, 'usb', tty);
    fs.mkdirSync(path.join(usb, 'intf'), { recursive: true });
    fs.writeFileSync(path.join(usb, 'idVendor'), id[0] + '\n');
    fs.writeFileSync(path.join(usb, 'idProduct'), id[1] + '\n');
    fs.mkdirSync(path.join(d, 'tty', tty), { recursive: true });
    fs.symlinkSync(path.join(usb, 'intf'), path.join(d, 'tty', tty, 'device'));
  }
  assert.deepEqual(nitonPorts(path.join(d, 'tty')), ['/dev/ttyACM0']);
  assert.deepEqual(nitonPorts(path.join(d, 'tidak-ada')), []);
});

test('sambung → hasil terkirim sekali; server mati ditahan; nomor mulai lagi = putaran baru', async (t) => {
  const terima = [];
  let mati = false;
  const server = http.createServer((req, res) => {
    let s = '';
    req.on('data', (x) => (s += x));
    req.on('end', () => {
      if (mati) return res.writeHead(503).end('{"error":"mati"}');
      terima.push({ token: req.headers['x-agent-token'], ...JSON.parse(s).reading });
      res.end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'niton-'));
  const ditulis = [];
  let kirim;
  const opts = {
    log: { info() {}, warn() {} },
    statePath: path.join(dir, 'state.json'),
    cariPort: () => '/dev/ttyACM0',
    buka: async (_p, { onData }) => {
      kirim = onData;
      return { write: (b) => { ditulis.push(b); if (b[6] === 0x25) setImmediate(() => onData(dariAlat(0xa8, Buffer.alloc(4)))); }, close() {} };
    },
  };
  const cfg = { serverUrl: `http://127.0.0.1:${server.address().port}`, agentToken: 'tok', xrf: { mode: 'niton' } };
  let x = new NitonPuller(cfg, opts);
  t.after(async () => { await x.stop(); server.close(); });
  x.start();
  await tunggu(() => x.tersambung);
  kirim(hasil(136)); // before the serial number: held
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(terima.length, 0);
  kirim(info());
  await tunggu(() => terima.length === 1);
  assert.equal(terima[0].serialNumber, 'XL2-116641');
  assert.equal(terima[0].readingNo, 136);
  assert.equal(terima[0].token, 'tok');
  assert.ok(Math.abs(terima[0].timestamp - Date.now()) < 5000); // the edge's clock, not the analyzer's
  kirim(hasil(136)); // the same one again
  mati = true;
  kirim(hasil(137));
  await tunggu(() => !x.status.ok);
  await x.stop();
  assert.equal(x.loadState().niton_antre.length, 1);

  mati = false; // edge restarted, server back
  x = new NitonPuller(cfg, opts);
  x.start();
  await tunggu(() => terima.length === 2);
  assert.equal(terima[1].readingNo, 137);
  kirim(info());
  kirim(hasil(1, 30)); // readings erased on the analyzer: numbers start over
  await tunggu(() => terima.length === 3);
  assert.equal(terima[2].serialNumber, 'XL2-116641 (2)');
  await x.stop();
  assert.ok(ditulis.every((b) => b[0] === 0xa8));
  assert.equal(ditulis.at(-1)[6], 0x30);
});

test('port serial sungguhan (pty): byte utuh, edge tidak macet, cabut kabel terlapor', { timeout: 10_000 }, async (t) => {
  // the other end of a virtual serial port: prints the port name, answers 14 bytes with 1024 bytes, then unplugs
  const py = "import os,pty,time\nm,s=pty.openpty();print(os.ttyname(s),flush=True)\ng=b''\nwhile len(g)<14:g+=os.read(m,99)\nos.write(m,bytes(range(256))*4)\ntime.sleep(.3)\nprint(g.hex(),flush=True)\nos.close(s);os.close(m)";
  const p = spawn('python3', ['-I', '-c', py], { stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  let ada = true;
  p.on('error', () => (ada = false));
  p.stdout.on('data', (d) => (out += d));
  await tunggu(() => !ada || out.includes('\n'), 5000);
  if (!ada) return t.skip('python3 tidak ada');
  let b = Buffer.alloc(0);
  let tutup = null;
  let detak = 0;
  const iv = setInterval(() => detak++, 10);
  const l = await bukaPort(out.trim(), { onData: (x) => (b = Buffer.concat([b, x])), onTutup: (w) => (tutup = w) });
  await new Promise((r) => setTimeout(r, 100)); // nothing to read yet: the event loop must keep running
  assert.ok(detak >= 5);
  l.write(pesan(0xa8, 0, 0x25));
  await tunggu(() => b.length >= 1024 && tutup);
  clearInterval(iv);
  assert.ok(b.equals(Buffer.concat(Array(4).fill(Buffer.from([...Array(256).keys()])))));
  assert.match(tutup, /Niton/);
  assert.equal(out.trim().split('\n')[1], pesan(0xa8, 0, 0x25).toString('hex'));
});

test('hasil langsung #137 (dikirim alat saat uji selesai) sama dengan layar terakhir alat', () => {
  const [p] = new Pemotong().push(LANGSUNG);
  assert.equal(p.cmd, CMD.HASIL);
  const r = bacaHasil(p.isi);
  const e = Object.fromEntries(r.elements.map((x) => [x.element, [x.value, x.error]]));
  assert.equal(r.readingNo, 137);
  assert.equal(r.totalTestTime, 15.9);
  assert.equal(r.bestMatch, 'Gold Plate Probable');
  const layar = { Au: [0.73, 0.23], Ag: [5.01, 0.61], Pd: [4.93, 0.43], Rh: [7.88, 0.49], Ru: [1.85, 0.18], Cd: [5.89, 0.64], Fe: [1.39, 0.36] };
  for (const [k, v] of Object.entries(layar)) assert.deepEqual(e[k].map((x) => Math.round(x * 100) / 100), v, k);
});
