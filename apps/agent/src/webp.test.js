import assert from 'node:assert/strict';
import test from 'node:test';
import { PemotongWebp, PenjagaCpu, pesanWebp } from './webp.js';

const gambar = (isi) => {
  const b = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP'), Buffer.from(isi)]);
  b.writeUInt32LE(b.length - 8, 4);
  return b;
};

test('aliran WebP dipotong per gambar, juga bila terbagi di mana saja atau diawali sampah', () => {
  const a = gambar('satuRIFF!'); // "RIFF" inside a picture is not a new one
  const b = gambar('dua');
  const semua = Buffer.concat([Buffer.from('sampahRI'), a, b, a]);
  for (const potongan of [1, 3, 7, 1000]) {
    const dapat = [];
    const p = new PemotongWebp((g) => dapat.push(g));
    for (let i = 0; i < semua.length; i += potongan) p.push(semua.subarray(i, i + potongan));
    assert.deepEqual(dapat, [a, b, a], `potongan ${potongan}`);
  }
});

test('pesan WebP: panjang tag, tag, gambar', () => {
  const g = gambar('x');
  assert.deepEqual(pesanWebp('baki', g), Buffer.concat([Buffer.from([9]), Buffer.from('webp:baki'), g]));
});

test('CPU penuh tiga kali berturut-turut menghentikan WebP; lonjakan sesaat tidak', () => {
  const pakai = [90, 95, 20, 90, 90, 90, 90];
  let t = { idle: 0, total: 0 };
  let i = 0;
  const penuh = [];
  const p = new PenjagaCpu((x) => penuh.push([i, x]), { ukur: () => t });
  p.mulai();
  for (const x of pakai) {
    i++;
    t = { idle: t.idle + 100 - x, total: t.total + 100 };
    p.periksa();
  }
  assert.deepEqual(penuh, [[6, 90]]);
});
