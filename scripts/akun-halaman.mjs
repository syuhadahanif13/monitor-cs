// Password-locked account page shared by akun-html.mjs (from CSV files) and akun-monitor-cs.mjs (from the database).
// Data is encrypted with AES-256-GCM; the key comes from the password via PBKDF2-SHA256 (600k iterations).
import fs from 'node:fs';
import { webcrypto as crypto } from 'node:crypto';

const enc = new TextEncoder();
const buf = (s) => Buffer.from(s, 'base64');

/** The data inside an existing page: { dibuat, sheets }, null when the file is missing, false when the password is wrong. */
export async function bukaHalaman(out, password) {
  if (!fs.existsSync(out)) return null;
  const lama = JSON.parse(/<script id="data" type="application\/json">(.*?)<\/script>/s.exec(fs.readFileSync(out, 'utf8'))[1]);
  const b = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  const k = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: buf(lama.salt), iterations: lama.iter, hash: 'SHA-256' }, b, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf(lama.iv) }, k, buf(lama.ct)).then((pt) => JSON.parse(new TextDecoder().decode(pt)), () => false);
}

/** Writes the page. sheets: [{ file, title, head: [...], rows: [[...]] }]. Returns its size in bytes. */
export async function tulisHalaman(out, password, sheets, { judul = 'Akun petugas Raja Emas' } = {}) {
  const payload = JSON.stringify({ dibuat: new Date().toISOString(), sheets });
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ITER = 600000;
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(payload)));
  const b64 = (u) => Buffer.from(u).toString('base64');
  const blob = JSON.stringify({ v: 1, kdf: 'PBKDF2-SHA256', iter: ITER, salt: b64(salt), iv: b64(iv), ct: b64(ct) });

  const html = `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>Akun Raja Emas — terkunci</title>
<style>
  :root { --p: #604587; --pd: #392c4b; --t: #2d2635; --t2: #61596c; --b: #e3ddeb; --bg: #f6f4f8; --c: #f0edf4; --pc: #eee8f4; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Nunito, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif; color: var(--t); background: var(--bg); min-height: 100vh; }
  .lock { min-height: 100vh; display: grid; place-items: center; padding: 16px; }
  .lock { background: var(--pd); }
  .box { width: min(400px, 100%); background: #fff; border-radius: 20px; box-shadow: 0 12px 32px -4px rgba(0,0,0,.25); padding: 28px; }
  .brand { display: inline-block; background: var(--pd); color: #f5d77a; font-weight: 800; letter-spacing: .5px; padding: 8px 14px; border-radius: 12px; margin-bottom: 16px; }
  h1 { font-size: 22px; margin: 0 0 6px; } p.m { color: var(--t2); margin: 0 0 16px; font-size: 14px; }
  input { width: 100%; font: inherit; font-size: 16px; padding: 12px 14px; border: 1px solid var(--b); border-radius: 12px; background: #fff; }
  button { font: inherit; font-weight: 600; border: 0; border-radius: 999px; padding: 12px 20px; cursor: pointer; color: #fff; background: var(--p); }
  button.ghost { background: #fff; color: var(--p); border: 1px solid #a39aae; padding: 8px 14px; }
  .err { color: #be3550; font-size: 14px; min-height: 20px; margin: 8px 0; }
  .app { display: none; max-width: 1376px; margin: 0 auto; padding: 24px 16px 48px; }
  .bar { position: sticky; top: 12px; z-index: 5; display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; padding: 12px 18px; border-radius: 20px; color: #fff;
    background: var(--pd); box-shadow: 0 6px 12px rgba(57,44,75,.06); }
  .bar b { font-size: 16px; } .bar small { opacity: .8; }
  .tabs { display: flex; flex-wrap: wrap; gap: 8px; margin: 20px 0 12px; }
  .tab { background: #fff; color: var(--t); border: 1px solid var(--b); padding: 8px 16px; }
  .tab.on { background: var(--pc); color: var(--p); border-color: var(--p); }
  .tools { display: flex; gap: 8px; margin-bottom: 12px; } .tools input { max-width: 360px; }
  .card { background: #fff; border-radius: 20px; box-shadow: 0 12px 32px -4px rgba(57,44,75,.06); overflow: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; }
  th { position: sticky; top: 0; background: var(--c); color: var(--t2); font-size: 11px; letter-spacing: 1px; text-transform: uppercase; text-align: left; padding: 10px 14px; }
  td { padding: 10px 14px; border-top: 1px solid var(--b); vertical-align: top; }
  td.pin { font-family: ui-monospace, Menlo, monospace; font-weight: 700; letter-spacing: 1px; white-space: nowrap; }
  td.user { font-family: ui-monospace, Menlo, monospace; white-space: nowrap; }
  .count { color: var(--t2); font-size: 13px; margin: 8px 4px; }
  @media print { body { background: #fff; } .bar, .tabs, .tools { display: none !important; } .card { box-shadow: none; } }
</style>
</head>
<body>
<div class="lock" id="lock">
  <form class="box" id="form">
    <div class="brand">RAJA EMAS INDONESIA</div>
    <h1>Daftar akun petugas</h1>
    <p class="m">Berisi username &amp; PIN. Masukkan kata sandi untuk membuka.</p>
    <input id="pw" type="password" autocomplete="off" placeholder="Kata sandi" autofocus />
    <div class="err" id="err"></div>
    <button id="go" style="width:100%">Buka</button>
  </form>
</div>
<div class="app" id="app">
  <div class="bar"><div><b>${esc(judul)}</b><br /><small id="made"></small></div>
    <div style="display:flex;gap:8px"><button class="ghost" onclick="print()">Cetak</button><button class="ghost" onclick="location.reload()">Kunci</button></div></div>
  <div class="tabs" id="tabs"></div>
  <div class="tools"><input id="q" placeholder="Cari cabang, username, nama…" /></div>
  <div class="count" id="count"></div>
  <div class="card"><table><thead id="th"></thead><tbody id="tb"></tbody></table></div>
</div>
<script id="data" type="application/json">${blob}</script>
<script>
  (function () {
  var D = JSON.parse(document.getElementById('data').textContent);
  var u8 = function (b) { return Uint8Array.from(atob(b), function (c) { return c.charCodeAt(0); }); };
  var $ = function (id) { return document.getElementById(id); };
  var data = null, cur = 0;
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function render() {
    var s = data.sheets[cur], q = $('q').value.trim().toLowerCase();
    $('tabs').innerHTML = data.sheets.map(function (x, i) { return '<button class="tab' + (i === cur ? ' on' : '') + '" data-i="' + i + '">' + esc(x.title) + ' (' + x.rows.length + ')</button>'; }).join('');
    $('th').innerHTML = '<tr>' + s.head.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') + '</tr>';
    var rows = q ? s.rows.filter(function (r) { return r.join(' ').toLowerCase().indexOf(q) >= 0; }) : s.rows;
    var pi = s.head.indexOf('pin'), ui = s.head.indexOf('username');
    $('tb').innerHTML = rows.map(function (r) { return '<tr>' + r.map(function (c, i) { return '<td' + (i === pi ? ' class="pin"' : i === ui ? ' class="user"' : '') + '>' + esc(c) + '</td>'; }).join('') + '</tr>'; }).join('');
    $('count').textContent = rows.length + ' dari ' + s.rows.length + ' akun · ' + s.file;
  }
  $('tabs').addEventListener('click', function (e) { var i = e.target.getAttribute('data-i'); if (i != null) { cur = +i; render(); } });
  $('q').addEventListener('input', render);
  $('form').addEventListener('submit', async function (e) {
    e.preventDefault();
    $('err').textContent = ''; $('go').disabled = true; $('go').textContent = 'Membuka…';
    try {
      var enc = new TextEncoder();
      var base = await crypto.subtle.importKey('raw', enc.encode($('pw').value), 'PBKDF2', false, ['deriveKey']);
      var key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: u8(D.salt), iterations: D.iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
      var pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u8(D.iv) }, key, u8(D.ct));
      data = JSON.parse(new TextDecoder().decode(pt));
      $('pw').value = '';
      $('lock').style.display = 'none'; $('app').style.display = 'block';
      $('made').textContent = 'Dibuat ' + new Date(data.dibuat).toLocaleString('id-ID');
      document.title = 'Akun Raja Emas';
      render();
    } catch (x) {
      $('err').textContent = 'Kata sandi salah.';
      $('go').disabled = false; $('go').textContent = 'Buka';
    }
  });
})();
</script>
</body>
</html>
`;
  fs.writeFileSync(out, html, { mode: 0o600 });
  return html.length;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
