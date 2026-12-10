# Alur pengujian lebih dari satu item

Panduan CS untuk transaksi **Jual** dan **Cek Emas** dengan dua item atau lebih.

## Kapan pindah ke item berikutnya

Konsol pindah sendiri ke item berikutnya **begitu dua hal ini terisi** pada item yang sedang diperiksa:

1. **Berat** sudah ditetapkan (tombol **Tetapkan**), **dan**
2. **Kadar** sudah pasti:
   - **XRF saja:** lengkap 3 titik. Rata-ratanya langsung dipakai.
   - **Ada hasil timbangan air** (tombol **Ambil Data**): CS sudah memilih satu kadar di **Kadar untuk harga**.

Urutannya bebas. Yang terisi terakhir memicu perpindahan. Foto emas **tidak** ditunggu.

```mermaid
flowchart TD
  A[Tambah semua item] --> B["Foto emas, lalu Tetapkan berat"]
  B --> C["Uji kadar: XRF atau Timbangan air"]
  C --> D{"Berat terisi DAN kadar pasti?<br/>XRF saja: 3 titik<br/>Ada timbangan air: kadar sudah dipilih"}
  D -- belum --> C
  D -- ya, item selesai --> E{Masih ada item<br/>yang belum selesai?}
  E -- ada --> F[Pindah otomatis ke item berikutnya]
  F --> B
  E -- tidak ada --> G[Periksa kadar dan harga semua item]
  G --> H["Lanjut: Persetujuan"]
```

## Langkah di counter

1. Tambahkan semua item di tabel **Item emas**. Item juga masih bisa ditambah di tengah pemeriksaan.
2. Taruh **satu item saja** di baki. Pastikan nomor item yang terpilih di tabel sama dengan emas di baki.
3. Ambil foto, timbang, lalu tekan **Tetapkan**. Layar bergeser ke *Timbangan air & XRF*.
4. Uji kadarnya dengan XRF, timbangan air, atau keduanya. Bila memakai timbangan air, pilih kadar yang dipakai di
   **Kadar untuk harga** setelah semua pengujian item itu selesai.
5. Setelah muncul *"✓ Item 1 (…) selesai — otomatis lanjut ke Item 2 (…)"*, angkat item 1 dan taruh item 2.
6. Ulangi sampai muncul *"semua … item sudah diperiksa"*.
7. Periksa kadar dan harga tiap item di tabel, lalu tekan **Lanjut: Persetujuan** (Cek Emas: **Selesai & kirim hasil**).

Item berikutnya adalah item belum selesai yang terdekat di bawahnya. Bila tidak ada, konsol mencari lagi dari atas.

## Contoh dengan 3 item

| Item | Yang dilakukan CS | Konsol |
|---|---|---|
| 1 Cincin | Tetapkan berat, XRF titik 1 dan 2 | Tetap di item 1 |
| 1 Cincin | XRF titik 3 | Pindah ke item 2 |
| 2 Gelang | Tetapkan berat, lalu Ambil Data di timbangan air | Tetap di item 2, meminta kadar dipilih |
| 2 Gelang | Pilih *Timbangan air #1* | Pindah ke item 3 |
| 3 Kalung | Tetapkan berat, Ambil Data, lalu XRF 3 titik | Tetap di item 3, meminta kadar dipilih |
| 3 Kalung | Pilih *Rata-rata XRF* | Semua item sudah diperiksa |

## Yang perlu diperhatikan

- **Memakai timbangan air dan XRF sekaligus?** Mulai dari **timbangan air**, lalu XRF, lalu pilih kadarnya. Bila XRF 3 titik
  selesai lebih dulu dan berat sudah ada, layar langsung pindah. Klik baris item itu lagi untuk menambah timbangan air.
- **Jangan memilih kadar sebelum semua pengujian item itu selesai**, karena pilihan itu yang memindahkan layar.
- **XRF saja?** Rata-rata langsung dipakai. CS boleh menggantinya dengan satu titik XRF.
- **Ingin memperbaiki item sebelumnya?** Klik barisnya. Item yang sudah selesai tidak membuat layar pindah lagi.
- **Angka lama di layar timbangan air** tidak diisikan ke item berikutnya. Ukur item baru di alat.
- **Berat ditolak?** Kamera timbangan harus mengirim gambar, karena fotonya menjadi bukti.
- **Sub item (1.a, 1.b)** tidak diuji sendiri. Beratnya sudah termasuk di item utama.

## Syarat lanjut ke Persetujuan

Pelanggan menyetujui **semua item sekaligus**, bukan satu per satu. Tombol lanjut ditolak bila ada item yang belum punya:

| Syarat | Pesan bila kurang |
|---|---|
| Berat | `Item 2: berat belum ditetapkan` |
| Minimal 1 titik XRF atau 1 hasil timbangan air | `Item 2: belum ada hasil XRF / timbangan air` |
| Kadar yang dipakai | `Item 2: pilih pengukuran yang dipakai untuk harga` |
| Harga (tidak berlaku di Cek Emas) | `Item 2: belum ada harga` (logam mulia: pilih dulu produknya) |

Syarat ini lebih longgar daripada pindah otomatis. Bila XRF hanya 1–2 titik, CS pindah item sendiri dengan mengklik barisnya.
Bila ada XRF dan timbangan air tetapi kadarnya belum dipilih, harga memakai rata-rata XRF.

## Di tahap Validasi

Pengukuran ulang bersifat opsional. Bila dilakukan, aturannya sama, tetapi XRF cukup **2 titik**. Item yang sudah mulai
diukur ulang harus dilengkapi berat dan kadarnya. Item yang tidak diukur ulang memakai hasil cek awal.

---
Aturan di kode: `itemSelesai` dan `XRF_POINTS` di `packages/shared/src/index.ts` (dipakai konsol, label status, dan tablet),
`stepGuard` di `apps/server/src/routes/bersama.ts`.
