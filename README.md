# Raja Emas — Cek Emas Transparan

Sistem transaksi emas di counter **Raja Emas Indonesia** yang memperlihatkan seluruh proses kepada
pelanggan secara langsung:

- **Jual Perhiasan** dan **Buyback LM** (khusus logam mulia) — penimbangan, uji kadar XRF dan/atau timbangan air, perhitungan harga,
  persetujuan, tanda tangan BAST, pembayaran (transfer oleh Finance pusat atau tunai), sampai nota dan
  laporan uji kadar yang bisa diverifikasi.
- **Beli Emas** — pelanggan membeli emas batangan: LM Raja Emas dan produk lain di daftar harga jual, atau
  brand lain (Antam, UBS, …) dengan gramasi dan harga yang diketik CS; nomor seri tiap keping dicatat dan unik, bayar tunai/transfer, serah terima bertanda tangan.

Dirancang untuk 135 cabang, dengan perangkat yang sudah ada: kamera **TP-Link Tapo C200C**,
timbangan digital (kamera, atau kabel data **RS232** mis. Fujitsu FSR-B1200), timbangan air **Alfa Mirage / Matsuhaku TWS-153**, dan XRF **LANscientific** dengan software **PEDX**
(tanpa transfer data real-time, hanya export PDF/Excel).

---

## Yang baru (Desember 2026)

| Fitur | Ringkas | Bagian |
|---|---|---|
| Jual Perhiasan & Buyback LM | Jual dipisah menjadi dua jenis transaksi: **Jual Perhiasan** (tanpa logam mulia) dan **Buyback LM** (hanya logam mulia), dengan label dan filter sendiri di konsol, Riwayat, Checker, dan surat persetujuan. Tiket antrian, API CRM, dan API antrian ikut membedakannya. Migrasi `0042_buyback_lm.sql`, `0043_antrian_buyback_lm.sql` | [5.5b](#55b-jual-logam-mulia-merek-kondisi-dan-cek-kode-lm) |
| CPU, RAM, suhu edge | Edge Linux 1.8.2 mengirim `edge_sumber_daya` tiap 60 detik (load, CPU % total dan per core, RAM, swap, suhu CPU/SoC, uptime, RSS proses edge) dibaca dari `/proc` dan `/sys/class/thermal`; server mencatat satu baris log per heartbeat (`[edge] sumber_daya {…}`) dan mengekspos `monitor_cs_edge_cpu_persen`, `monitor_cs_edge_load1`, `monitor_cs_edge_ram_pakai_persen`, `monitor_cs_edge_suhu_celsius` per `edge_id` di `/metrics` | [16.2](#162-video-h265h264-webrtc) |
| Jual di bawah Rp10 juta tunai | Jual dengan total di bawah Rp10.000.000 (`BATAS_TUNAI`, `jualHanyaTunai`) hanya dibayar tunai: tablet tidak menampilkan pilihan transfer saat TTD BAST, server menolak `metode: transfer` | [5.6](#56-persetujuan-validasi-bast) |
| Di bawah Rp5 juta tanpa catatan materai | Nota tidak menampilkan baris materai bila tidak ada potongan; Head Store tidak melihat label e-meterai; antrean e-meterai untuk transaksi di bawah Rp5.000.000 dibuang, tidak dikirim | [5.9a](#59a-e-meterai-surat-kepemilikan-ezmeterai) |
| Timbangan air wajib | Tombol *Skip* dihapus; `POST /api/items/:id/air-lewat` hanya menerima `{phase, batal: true}` untuk membatalkan skip lama, selain itu ditolak "Timbangan air wajib dan tidak bisa dilewati" | [5.4b](#54b-timbangan-air-alfa-mirage--matsuhaku-tws-153) |
| Karat dan Penanggung Jawab | Kolom *Kelas* di tampilan pelanggan menjadi **Karat**; kotak tanda tangan nota *Diperiksa Oleh* menjadi **Penanggung Jawab** tanpa baris peran | [7](#7-aturan-bisnis-berat-kadar-karat-harga) |
| Semua unsur hasil uji | Laporan hasil pelanggan (`/laporan/:slug`) dan tablet menampilkan semua unsur XRF tiap barang (`komposisi`, `NAMA_UNSUR`), bukan hanya Au/Ag/Cu; laporan juga memuat tabel *Semua barang yang diperiksa* | [5.5](#55-uji-kadar-xrf-pedx--pdf--server) |
| Hasil pemeriksaan ke WhatsApp | Jual: begitu pemeriksaan pertama selesai (lewat tahap *cek*), atau transaksi dibatalkan karena emas tidak memenuhi, pelanggan otomatis menerima kandungan emas tiap barang dan tautan laporan (`hasil_periksa`, sekali per transaksi) | [5.11](#511-template-whatsapp) |
| Surat pembelian dan surat kuasa | Tablet menanyakan *Apakah ada surat pembelian emas ini?* (Ada / Tidak ada), tercatat di transaksi dan surat kepemilikan. Emas **bukan milik sendiri** (Jual/Tukar): CS wajib mengunggah **Surat Kuasa dan KTP** pemilik (foto/PDF, privat) sebelum pindah ke Persetujuan dan sebelum pelanggan menandatangani. Migrasi `0044_surat_kuasa.sql`, disatukan ke `berkas_wajib` oleh `0046_berkas_wajib.sql` | [5.6](#56-persetujuan-validasi-bast) |
| Konfirmasi harga oleh Finance | Harga cabang berubah saat Jual berjalan (belum TTD BAST): konsol CS menampilkannya, CS menekan *Minta konfirmasi Finance*, Finance memilih **harga awal** atau **harga terbaru** di menu **Harga** (`/finance/harga`). Tidak dijawab dalam 30 menit → harga terbaru otomatis. Selama menunggu pelanggan tidak bisa TTD. Migrasi `0045_konfirmasi_harga.sql` | [7](#7-aturan-bisnis-berat-kadar-karat-harga) |
| PO (pre-order) beli LM | LM yang belum ada di store dipesan dan **dibayar lunas** sekarang (harga dikunci, tanpa DP, tidak bisa dibatalkan setelah dibayar). Tunai cukup divalidasi Head Store; ada transfer → Finance memverifikasi. Head Store menandai **Barang tiba** di menu **PO** (`/po`), pelanggan dikabari WhatsApp, lalu CS memulai pengambilan dengan **Ambil PO** di konsol (store yang sama), mengisi nomor seri, pelanggan TTD serah terima. Migrasi `0036_po_beli.sql` | [6a](#6a-alur-beli-emas) |
| Biaya admin transfer selain BCA | Jual di bawah Rp20.000.000 yang ditransfer ke rekening selain BCA dipotong biaya admin bank Rp6.500, ke blu dan BCA Syariah Rp2.500 (tunai, BCA, dan Rp20 juta ke atas tidak); tablet menampilkannya saat bank dipilih, nota menulisnya di *Biaya Adm Bank & Materai*, Finance membayar total setelah potongan. Migrasi `0037_biaya_transfer.sql` | [5.7](#57-pembayaran-tahap-akhir--tanpa-tanda-terima) |
| E-meterai atau TTD kertas | **E-meterai dinyalakan/dimatikan admin pusat di Pengaturan; selama mati semua surat TTD kertas dan Jual tidak dipotong biaya materai.** Bila menyala: CS memilih surat kepemilikan dibubuhi e-meterai (bawaan) atau ditandatangani di kertas dengan meterai tempel, sampai CS menandatangani nota. Migrasi `0038_meterai_kertas.sql` | [5.9a](#59a-e-meterai-surat-kepemilikan-ezmeterai) |
| Edge akun CS bergantian | Edge yang login dengan akun CS dipakai semua CS cabang, satu transaksi bergantian: tetap di counter yang transaksinya berjalan, pindah ke transaksi yang paling lama menunggu begitu selesai, kembali ke counter tablet akun bila tidak ada transaksi. Hanya di server, edge tidak perlu diperbarui | [8](#edge-linux-orange-pi--mini-pc--laptop) |
| Harga per store oleh CS / Head Store | Menu **Harga** (`/harga`): CS, Head Store, dan admin cabang mengubah harga Jual (Harga per Karat, Harga Kami Beli LM) dan harga jual LM untuk Beli khusus store-nya, 0,5×–2× harga pusat, berlaku sampai harga pusat produk itu berubah; tercatat di audit. Migrasi `0034_harga_manual.sql` | [7](#7-aturan-bisnis-berat-kadar-karat-harga) |
| Skip timbangan air (dihapus) | Dulu: CS bisa melewati timbangan air yang wajib (⏭ *Skip* + alasan); item selesai dengan hasil XRF, tablet menampilkan *Dilewati*, bisa dibatalkan selama fase masih terbuka. Migrasi `0035_air_lewat.sql` | [5.4b](#54b-timbangan-air-alfa-mirage--matsuhaku-tws-153) |
| Hasil XRF per titik langsung di tablet | Kadar Au tiap titik tampil di tablet pelanggan begitu CS menautkannya (bersamaan dengan konsol), rata-rata begitu semua titik masuk | [5.5a](#55a-alat-xrf-truex-lanscientific--tablet-edge--xrf_device_readings) |
| Layar alat XRF live | Sumber kamera `adb:layar` (edge Linux 1.7.9): layar alat TrueX tampil live di konsol, tablet, dan `/edge` lewat sambungan ADB yang sama dengan pengambilan hasil XRF | [5.5a](#55a-alat-xrf-truex-lanscientific--tablet-edge--xrf_device_readings) |
| Lampiran di dokumen gabungan | `/berkas/<slug>` menambah halaman *Lampiran* (foto identitas, foto uang tunai) khusus petugas yang masuk dan berhak; link pelanggan tetap tanpa lampiran | [5.9](#59-dokumen-dan-arsip) |
| Foto uang tunai di Riwayat | Kolom Total di Riwayat menampilkan thumbnail foto uang tunai (Beli tunai, tunai + transfer, split, Jual tunai) | [5.7](#57-pembayaran-tahap-akhir--tanpa-tanda-terima) |
| E-meterai mulai Rp5 juta | Di bawah Rp5.000.000 surat kepemilikan tidak dibubuhi e-meterai dan Jual tidak dipotong biaya materai | [5.9a](#59a-e-meterai-surat-kepemilikan-ezmeterai) |
| Jual LM per merek dan kondisi | Sesuai cheatsheet pelatihan REI: CS memilih merek (LM Raja Emas / ANTAM / brand lain) dan kondisi (bagus / rusak) tiap logam mulia di Jual. Sejak 29 Desember 2026: LM **bagus** (semua merek) cukup diuji **XRF 3 titik** tanpa timbangan air, dihargai produk LM (brand lain K24\* + Rp10.000/g); LM **rusak** mengikuti alur **Jual Perhiasan** (XRF 1, persetujuan di tablet, dilepas dari kemasan — LM tidak dikenal juga dibelah — dan difoto, XRF 2, timbangan air) dan dihargai per gram menurut kelas karat. LM rusak kelas K24\*, K24 (99.5%), dan K23 menunggu konfirmasi Head Store. LM Raja Emas: nomor seri dicocokkan dengan invoice. Migrasi `0039_lm_merek.sql` | [5.5b](#55b-jual-logam-mulia-merek-kondisi-dan-cek-kode-lm) |
| Kode SNI 8880:2025 | Pita karat dan cap kode mengikuti tabel *Standard Cap Kode* SNI 8880:2025 (cheatsheet pelatihan): 916 = K21, 875 = K20, 833 = K19, 750 = K17, 700 = K16, 420 = K9, 375 = K8, 300 = K6; 99,00–99,89% = K23, 99,90% ke atas K24, 99,99% emas murni | [7](#7-aturan-bisnis-berat-kadar-karat-harga) |
| Beli LM tunai tanpa Finance | Beli yang dibayar tunai saja (tunai, atau split yang semua bagiannya tunai) cukup divalidasi Head Store: begitu divalidasi transaksi `dibayar` dan langsung ke serah terima, tidak masuk *Uang masuk* Finance. Ada transfer → tetap Head Store lalu Finance | [6a](#6a-alur-beli-emas) |
| Beli LM tanpa batas tunai | Tunai berapa pun untuk Beli (juga bagian tunai di split / tunai + transfer); batas tunai Rp10 juta tetap untuk Jual | [6a](#6a-alur-beli-emas) |
| Update jarak jauh edge Linux (OTA) | Server mengirim perintah update (versi target, alamat paket, SHA-256) ke edge Linux lewat koneksinya sendiri saat loket idle; edge mengecek lagi, pemasang root mengunduh hanya dari rilis edge, mencocokkan checksum, memasang, dan kembali ke versi lama sendiri bila versi baru tidak jalan atau tidak tersambung dalam 150 detik (juga setelah listrik mati di tengah update). Hasil tercatat di `edge_updates`, tampil di panel `/edge`, dan dibaca watcher DevOps lewat `/api/ops/edge-versions`. `EDGE_OTA` bawaan mati. Butuh edge Linux 1.7.8 yang dipasang manual sekali | [Update jarak jauh](#update-jarak-jauh-edge-linux-ota) |
| Index trigram pencarian | Migrasi `0032_pg_trgm.sql` memasang `pg_trgm` dan 5 index GIN untuk pencarian `ILIKE '%kata%'` (nomor dan nama pelanggan transaksi, kode dan nama barang, keterangan mutasi bank). Di staging dan produksi index ini sudah dipasang DevOps pada 27 Des 2026, jadi migrasinya tidak mengubah apa pun di sana; database baru atau hasil restore ikut mendapatnya | [14](#14-database) |
| Frame kamera hemat server | Gambar kamera hanya ke proses yang memegang layar counter itu (channel Redis per counter, binary), tidak disiarkan bila tidak ada yang menonton, paling banyak 5 gambar/detik per kamera dan lebar 1280 px; foto bukti dan AI meminta snapshot ke proses pemegang edge hanya saat dibutuhkan (`FRAME_SNAPSHOT`); `/metrics` untuk DevOps dan skrip uji beban. Butuh edge Linux 1.7.7 untuk upload binary | [16.1](#161-frame-kamera-di-antara-proses-server-redis) |
| Penugasan counter & antrian sinkron | Head Store menugaskan CS ke counter (*Head Store → Counter*); CS juga bisa memilih counter sendiri di konsol atau dengan memasang tablet, dan pilihannya menimpa penugasan Head Store. Satu counter satu CS. `GET /counters` di API antrian mengikuti penugasan ini (`staff.assigned_by`), jadi CS di layar antrian sama dengan Monitoring CS | [Tablet pelanggan](#tablet-pelanggan) · [12](#12-referensi-api) · [panduan antrian](docs/ANTRIAN-API.md#52-get-counters) |
| Split pembayaran ke dua rekening | CS membagi dana Jual ke dua rekening di tahap Surat persetujuan; rekening 2 boleh atas nama orang lain (suami/istri, anak, …) dengan KTP kedua dan pernyataan hubungan dari penjual; tablet meminta dan mengecek kedua rekening; Finance wajib mengunggah bukti untuk tiap transfer | [5.6](#56-persetujuan-validasi-bast) · [5.7](#57-pembayaran-tahap-akhir--tanpa-tanda-terima) |
| Finance v2 & tampilan HP | Tab Proses / Selesai / Semua, saringan grup · cabang · petugas · periode di panel *Filter*, tombol *Revisi* / *Konfirmasi*; di HP daftar saja, detail layar penuh dengan tombol tetap di bawah, *Pesan* di menu bawah | [5.7](#57-pembayaran-tahap-akhir--tanpa-tanda-terima) |
| Konsol CS & tablet Jual V2 | Rincian barang dengan kolom XRF 1, XRF 2, Kadar harga, Kelas, Estimasi; Validasi sebagai tabel awal → validasi dengan *Cek ulang* per barang; layar Pembayaran CS dengan detail transfer, status 5 tahap, dan *Chat finance* | [6](#6-alur-kerja-di-counter-8-tahap) |
| Chat Finance ↔ Head Store ↔ CS | Ruang **per transaksi** dan **per cabang**, masing-masing dua percakapan (Finance ↔ CS, Finance ↔ Head Store); lampiran foto/PDF dan kartu transaksi; panel kanan dengan tab, cari, pesan baru, notifikasi | [5.7b](#57b-chat-finance--head-store--cs) |
| Revisi & rollback transaksi | Finance mengembalikan transaksi yang belum dibayar ke cabang (Head Store / CS) bila data tidak sesuai; Head Store merevisi sendiri atau meminta CS; CS hanya bisa mengubah data yang sudah diunggah selama revisi | [5.7a](#57a-revisi-transaksi-rollback) |
| Grup finance & semua akses | Semua akun finance melihat dan membayar semua cabang; grup A (EMA) sampai I (tabel Mba Beti, 132 cabang) menjadi saringan di daftar dan unduhan | [5.7](#57-pembayaran-tahap-akhir--tanpa-tanda-terima) |
| Transaksi dipegang satu finance | Transaksi yang dibuka finance A terkunci untuk finance lain (tampil *dipegang A*), lepas otomatis 15 menit tanpa kegiatan | [5.7](#57-pembayaran-tahap-akhir--tanpa-tanda-terima) |
| Ekspor finance | Daftar pembayaran ke Excel dan PDF sesuai saringan (status, grup, cabang, periode, petugas); tercatat di audit | [5.7](#57-pembayaran-tahap-akhir--tanpa-tanda-terima) |
| Rekonsiliasi bank (`/finance/rekonsiliasi`, admin pusat) | Impor mutasi rekening perusahaan (CSV/Excel), dicocokkan otomatis dengan pembayaran, cocok manual, tandai bukan pembayaran | [5.7](#57-pembayaran-tahap-akhir--tanpa-tanda-terima) |
| API CRM kunjungan IONBIT | `GET /api/crm/v1/ionbit-visits`: nasabah mana datang ke outlet mana di tanggal berapa menurut CRM IONBIT (riwayat sejak Juli 2024) | [12](#12-referensi-api) · [panduan](docs/CRM-API.md) |
| API CRM antrian | `GET /api/crm/v1/queue-calls`: data antrian yang diterima dari mesin antrian, ditautkan ke kunjungan dan pelanggan yang dilayani | [12](#12-referensi-api) · [panduan](docs/CRM-API.md) |
| API CRM ulasan Google | `GET /api/crm/v1/google-reviews`: siapa yang sudah / belum mengulas di Google Maps, cabang, waktu, dan foto bukti dari CS | [12](#12-referensi-api) · [panduan](docs/CRM-API.md) |
| WhatsApp semua dokumen | Pesan akhir memuat link setiap dokumen (nota, laporan XRF per item, surat-surat), bukan satu link nota | [5.11](#511-template-whatsapp) |
| E-meterai dengan TTD petugas | Surat kepemilikan dibubuhi setelah CS menandatangani nota; PDF bermeterai memuat TTD petugas di samping TTD pelanggan | [5.9a](#59a-e-meterai-surat-kepemilikan-ezmeterai) |
| SIM ber-NIK | SIM yang nomornya NIK diverifikasi ke Dukcapil seperti KTP; SIM lama tanpa Dukcapil | [5.8](#58-identitas-pelanggan-ktp--verifikasi-dukcapil-atau-sim--paspor) |
| XRF satu alat per cabang | Selama satu counter menguji, counter lain menunggu; hasil alat masuk ke counter yang sedang menguji | [5.5a](#55a-alat-xrf-truex-lanscientific--tablet-edge--xrf_device_readings) |
| Timbangan edge Head Store bergantian | Counter yang dilayani satu edge Head Store berbagi timbangannya: satu counter menimbang pada satu waktu, dari *Mulai uji timbangan* sampai berat ditetapkan atau dibatalkan; counter lain mendapat *Timbangan sedang dipakai Counter N*. Seperti XRF yang sudah bergantian | [8](#edge-linux-orange-pi--mini-pc--laptop) |
| Edge akun Head Store | Edge yang login dengan akun Head Store terpasang di satu counter dan melayani semua CS di sana | [8](#edge-linux-orange-pi--mini-pc--laptop) |
| Tablet mengikuti tahap CS | Tahap cek yang selesai tetap tampil di tablet pelanggan (dan di konsol) sampai CS menekan **Selanjutnya** atau membuka tahap lain; begitu juga barang yang selesai, sampai CS membuka barang berikutnya. Uji yang sedang berjalan selalu tampil. Migrasi `0040_tahap_tablet.sql` | [6](#6-alur-kerja-di-counter-8-tahap) |
| Bongkar perhiasan | Setelah XRF 1, pelanggan menyetujui pembongkaran di tablet, lalu XRF 2 dan timbangan air. Ditanya ulang untuk setiap item perhiasan: tolak di satu item = item itu dikembalikan dan item lain lanjut; tolak di item terakhir = tidak jadi. Hasil 5K setelah dibongkar (XRF 2) tetap diterima; batas normal 6K. Selama XRF 1, kartu XRF di konsol CS menampilkan *Estimasi harga dari XRF 1*: kadar, karat, harga per gram, dan estimasi (berat bersih × harga per gram) | [6](#6-alur-kerja-di-counter-8-tahap) |
| Pelanggan lama IONBIT | Pelanggan dari CRM IONBIT dikenali; No. HP dan status ulasan Google terisi | [5.8](#58-identitas-pelanggan-ktp--verifikasi-dukcapil-atau-sim--paspor) |
| Bukti tunai & ulasan | Foto serah terima uang tunai wajib dan tampil di Finance; ulasan Google ditandai dengan foto bukti | [5.7](#57-pembayaran-tahap-akhir--tanpa-tanda-terima) |
| E-meterai | Surat Keterangan Kepemilikan dibubuhi e-meterai lewat ezMeterai setelah pelanggan tanda tangan | [5.9a](#59a-e-meterai-surat-kepemilikan-ezmeterai) |
| Mesin antrian | Status layanan per counter dikirim ke mesin antrian saat CS menutup counter; nomor yang dipanggil ke loket tampil di konsol CS (API, atau diketik CS) | [12](#12-referensi-api) · [panduan](docs/ANTRIAN-API.md) |
| Cek Emas | Pemeriksaan berat & kadar seperti Jual tanpa harga; hasil dikirim ke WhatsApp | [6b](#6b-alur-cek-emas) |
| WhatsApp Dial by ACS | Menggantikan api.co.id untuk WhatsApp (KTP, Dukcapil, cek rekening tetap api.co.id) | [5.11](#511-template-whatsapp) |
| Beli Emas | Jenis emas, gramasi, harga (daftar Google Sheet atau diketik untuk brand lain), nomor seri unik, surat pembelian, serah terima | [6a](#6a-alur-beli-emas) |
| Alasan tidak jadi | Jual / beli yang tidak jadi: alasan dipilih pelanggan atau CS, tersimpan di database dan API CRM | [6c](#6c-alasan-tidak-jadi) |
| Timbangan air | Alfa Mirage / Matsuhaku TWS-153 lewat RS232 kedua di Orange Pi, atau input manual | [5.4b](#54b-timbangan-air-alfa-mirage--matsuhaku-tws-153) |
| Pilihan pengukuran untuk harga | CS memilih satu titik XRF, rata-rata XRF, atau satu hasil timbangan air per item | [7](#7-aturan-bisnis-berat-kadar-karat-harga) |
| Finance pusat (`/finance`) | Pembayaran ke penjual semua cabang, unggah bukti, batalkan, **tercatat siapa yang membayar** | [5.7](#57-pembayaran-tahap-akhir--tanpa-tanda-terima) |
| Head Store (`/headstore`) | Validasi tiap transaksi jual setelah BAST sebelum naik ke Finance; pelanggan tidak lagi TTD tanda terima, cukup notifikasi WhatsApp | [5.6](#56-persetujuan-validasi-bast) |
| Checker emas (`/checker`) | Label termal 58 mm per item (jenis, gramasi, kadar, karat, QR laporan) | [5.10](#510-checker-emas--label-termal) |
| Bayar tunai ke penjual | Pilihan *Tunai* di tahap Tinjau, tanpa rekening | [5.6](#56-persetujuan-validasi-bast) |
| Akun demo | Tanpa KTP/Dukcapil, berat & XRF diisi otomatis, transaksi ditandai DEMO | [2](#2-peran--akses) |
| Dokumen | Cetak laporan XRF/nota/surat; semua dokumen bisa dibuka langsung di tablet setelah selesai; HP & umur di surat kepemilikan | [5.9](#59-dokumen-dan-arsip) |
| Tampilan | Tablet & konsol mengikuti desain Figma: latar gradasi, app bar kaca dengan pil tahap, kartu kaca, menu bawah mengambang | [6](#6-alur-kerja-di-counter-8-tahap) |

## Daftar isi

1. [Ringkasan](#1-ringkasan)
2. [Peran & akses](#2-peran--akses)
3. [Arsitektur](#3-arsitektur)
4. [Teknologi yang dipakai](#4-teknologi-yang-dipakai)
5. [Alur teknologi dari kamera sampai transaksi selesai](#5-alur-teknologi-dari-kamera-sampai-transaksi-selesai)
6. [Alur kerja di counter (8 tahap)](#6-alur-kerja-di-counter-8-tahap)
7. [Aturan bisnis: berat, kadar, karat, harga](#7-aturan-bisnis-berat-kadar-karat-harga)
8. [Perangkat edge: pilihan & pemasangan](#8-perangkat-edge-pilihan--pemasangan)
9. [Tablet edge Android (multi-kamera)](#9-tablet-edge-android-multi-kamera)
10. [Menjalankan untuk development](#10-menjalankan-untuk-development)
11. [Konfigurasi (variabel lingkungan)](#11-konfigurasi-variabel-lingkungan)
12. [Referensi API](#12-referensi-api)
13. [Protokol WebSocket](#13-protokol-websocket)
14. [Database](#14-database)
15. [Struktur folder](#15-struktur-folder)
16. [Jaringan & bandwidth](#16-jaringan--bandwidth)
17. [Keamanan & privasi](#17-keamanan--privasi)
18. [Deploy ke produksi](#18-deploy-ke-produksi)
19. [Pengujian](#19-pengujian)
20. [Pemecahan masalah](#20-pemecahan-masalah)
21. [Keterbatasan & rencana berikutnya](#21-keterbatasan--rencana-berikutnya)

---

## 1. Ringkasan

| Bagian | Fungsi | Teknologi |
|---|---|---|
| **Konsol CS / admin** (`/admin`) | Membuat transaksi, menimbang, upload PDF XRF, mengatur harga, counter & petugas | Vite + React (TypeScript) |
| **Tablet pelanggan** (`/tablet`, `/tablet/<token>`) | Milik akun CS: dipasang lewat login CS (pilih cabang lalu counter), lalu tampilan pengujian real-time untuk penjual, persetujuan, rekening, tanda tangan | Vite + React, WebSocket |
| **Raja Emas Tablet Pelanggan** (`apps/customer-android`, `rajaemas-tablet-pelanggan.apk`) | APK tablet pelanggan: mode kios (layar menyala, layar penuh, Back mati, aplikasi Home). Dipasang dengan **memindai QR** dari aplikasi CS | Capacitor 8 (Android) |
| **Raja Emas CS** (`apps/cs-android`, `rajaemas-monitoring-cs.apk`) | APK untuk CS/admin: membuka konsol `/admin`; menampilkan **QR Pasang tablet** untuk tablet pelanggan | Capacitor 8 (Android) |
| **Finance pusat** (`/finance`) | Pembayaran ke penjual semua cabang: daftar, unggah bukti transfer, batalkan status dibayar, rekap per petugas finance | Vite + React |
| **Checker emas** (`/checker`) | Emas yang dibeli cabang per item + cetak label termal 58 mm | Vite + React |
| **Head Store** (`/headstore`) | Validasi transaksi jual cabang setelah BAST, sebelum dibayar Finance | Vite + React |
| **Laporan XRF & nota** (`/laporan/…`, `/nota/…`, `/dokumen/…`) | Dokumen publik yang dibuka dari QR atau tombol *Lihat* di tablet; tombol cetak/PDF (`?print=1` langsung membuka dialog cetak) | Vite + React |
| **Server** | API, realtime, penyimpanan foto/PDF, pembaca PDF XRF, pembaca layar timbangan cadangan (AI) | Node.js, Fastify, PostgreSQL |
| **Edge** (per counter) | Mengambil gambar dari kamera dan mengirim ke server | Node.js + ffmpeg **atau** aplikasi Android (Kotlin) |

## 2. Peran & akses

| Peran | Login | Bisa apa |
|---|---|---|
| **Admin pusat** (`superadmin`) | Ya (`/admin/login`) | Semua fitur admin di **cabang mana pun**: pilih cabang di app bar (konsol, Pengaturan, `/edge`). Hanya admin pusat yang bisa mengubah password akun admin pusat |
| **Admin cabang** | Ya (`/admin/login`, username + PIN 6 digit) | Semua fitur CS + ubah harga emas, tambah counter & petugas, lihat token edge & QR pemasangan |
| **CS / petugas** | Ya | Konsol transaksi (jual & beli LM), timbang, foto, XRF, timbangan air, pilih pengukuran untuk harga, bayar tunai, riwayat. Data transaksi yang sudah dikirim tidak bisa diubah CS, kecuali saat transaksi dikembalikan kepadanya untuk revisi ([5.7a](#57a-revisi-transaksi-rollback)) |
| **Finance** (`finance`) | Ya → langsung ke `/finance` | **Semua akun finance melihat dan membayar semua cabang** (grup hanya saringan). Pembayaran transfer ke penjual: unggah bukti, batalkan status dibayar (dengan alasan), kembalikan ke cabang untuk revisi, tanda tangan Pusat di nota, ekspor Excel/PDF, chat dengan CS dan Head Store. Setiap pembayaran mencatat petugas finance yang melakukannya. Hanya admin pusat yang bisa membuat akun finance dan mengatur grupnya |
| **Checker emas** (`checker`) | Ya → langsung ke `/checker` | Melihat emas yang dibeli cabangnya dan mencetak label termal |
| **Head Store** (`headstore`) | Ya → langsung ke `/headstore` | Kepala toko cabang. Memeriksa setiap transaksi jual cabangnya setelah pelanggan menandatangani BAST (hasil timbang & kadar awal → final, foto, identitas, rekening tujuan), lalu **Validasi** (naik ke Finance / CS tunai) atau **Tolak** dengan alasan (transaksi batal). Bisa **merevisi** data transaksi yang menunggu validasinya, meminta CS merevisi, atau menarik transaksi yang sudah divalidasi tetapi belum dibayar ([5.7a](#57a-revisi-transaksi-rollback)). Akun pribadi tiap Head Store / Vice Head dari data karyawan REI (username = NIP, mis. `ema.0223004`; lihat bagian *Head Store dari data karyawan REI*). Cabang tanpa akun pribadi memakai akun umum `headstore.<kode>`. Admin pusat membuat PIN-nya sekaligus (*Buat akun / PIN Head Store*, CSV diunduh sekali) |
| **Akun demo** (`staff.demo = true`) | Ya | Seperti CS, tetapi tanpa foto KTP & verifikasi Dukcapil, dan bisa **mengisi berat + XRF otomatis**. Transaksinya ditandai `demo` dan disembunyikan dari Finance secara bawaan. Untuk peragaan saja |
| **Pelanggan / penjual** | **Tidak pernah login** | Hanya tablet di meja CS (dikenali dari token counter di URL), lalu nota & laporan dari QR (link bertanda tangan) |
| **Edge** (laptop/mini PC/tablet) | Token agent per counter | Mengirim gambar kamera ke server |

Sesi petugas berlaku 12 jam. Data dibatasi per cabang: petugas hanya melihat counter dan
transaksi cabangnya sendiri (kecuali admin pusat dan finance pusat).

Menu bawah mengambang hanya menampilkan halaman yang boleh dibuka peran itu: CS → Konsol, Riwayat,
Kamera; admin cabang → + Checker, Edge, Pengaturan; admin pusat → + Finance; finance → Finance;
checker → Checker.

### Daftar akun (file CSV, tidak ikut git)

| File | Isi |
|---|---|
| `akun-admin-cabang.csv` | Admin tiap cabang `admin.<kode>` (dari `seed:cabang`) |
| `akun-finance.csv` | 5 akun finance pusat `finance1` … `finance5` (nama FINANCE 1–5; ubah ke nama orangnya di Pengaturan) |
| `akun-superadmin.csv` | Superadmin (admin pusat): semua cabang dan semua menu. Pakai password, bukan PIN |
| `akun-cs.csv` | CS tiap cabang dari CRM, dengan PIN awal acak |
| `akun-checker.csv` | Checker tiap cabang `checker.<kode>` (135 cabang, termasuk PUSAT) |
| `akun-demo.csv` | Akun demo `demo.cengkareng` |
| `akun-headstore.csv` | Head Store / Vice Head (username = NIP) dan akun umum `headstore.<kode>` yang masih aktif (diunduh admin pusat dari Pengaturan) |

Semua file `akun-*.csv` diabaikan git dan berisi PIN; simpan di tempat aman. Akun checker baru bisa
dibuat admin cabang di *Pengaturan → Tambah petugas* (peran *Checker emas*), akun finance oleh admin pusat.

### Cabang Raja Emas (impor massal)

Daftar 132 outlet dari [rajaemasindonesia.co.id](https://rajaemasindonesia.co.id/#lokasi) ada di
`apps/server/data/cabang-rajaemas.json`. Isinya: kode singkatan, nama, alamat, HP, jam buka, dan
wilayah harga. Wilayah harga ditentukan dari kota di nama outlet (Jawa / Sumatera-Bali / Lombok /
Kalimantan-Sulawesi-Timur / Batam).

```bash
npm -w apps/server run seed:cabang -- --out=../../akun-admin-cabang.csv            # 3 counter per cabang
npm -w apps/server run seed:cabang -- --dry-run                                     # uji tanpa menyimpan
```

Untuk setiap cabang yang **belum ada** (dicocokkan dari kodenya), skrip membuat:
- data cabang beserta wilayah harganya
- **Counter 1–3** (ubah dengan `--counters=N`, paling banyak 10). Jumlah counter per cabang tidak
  dibatasi: admin menambahnya di *Pengaturan*, sampai 10 sekaligus
- akun admin cabang `admin.<kode>` (mis. `admin.kelapa-gading`) dengan PIN 6 digit acak

Cabang yang sudah ada dilewati, jadi skrip aman dijalankan ulang, misalnya setelah outlet baru
ditambahkan ke JSON. PIN akun baru hanya ditulis ke file CSV. File itu tidak pernah ditimpa dan
diabaikan git (`akun-*.csv`). Bagikan PIN ke admin cabang masing-masing, lalu hapus atau simpan file
itu di tempat aman. Akun CS dibuat admin cabang di *Pengaturan*, atau masuk otomatis dari sinkron
CRM setelah cabang ditautkan ke outlet CRM.

## 3. Arsitektur

```mermaid
flowchart LR
  subgraph Counter["Meja counter (LAN / Wi-Fi cabang)"]
    T1["Tapo C200C<br/>baki"] -- RTSP/H.264 --> E
    T2["Tapo C200C<br/>timbangan"] -- RTSP/H.264 --> E
    T3["Tapo C200C<br/>XRF"] -- RTSP/H.264 --> E
    E["Edge<br/>(agent Node + ffmpeg<br/>atau tablet Android)"]
    PEDX["PC XRF + PEDX"] -. export PDF .-> CS
    CS["Laptop CS<br/>konsol /admin"]
    TAB["Tablet pelanggan<br/>aplikasi Raja Emas Pelanggan<br/>/tablet/&lt;token&gt;"]
  end
  E -- "WebSocket /ws/agent<br/>JPEG 1–20 fps per kamera" --> S
  CS -- "HTTPS REST + WS /ws/staff" --> S
  TAB -- "HTTPS REST + WS /ws/display" --> S
  subgraph Cloud["Server"]
    S["Fastify API<br/>+ realtime per counter"]
    DB[("PostgreSQL<br/>Layerbase")]
    FS[("Penyimpanan file<br/>foto, PDF, tanda tangan")]
    AI["AI (Claude, lewat<br/>router kompatibel Anthropic)"]
    S --- DB
    S --- FS
    S -. "cadangan: layar timbangan<br/>& PDF tak dikenal" .-> AI
  end
  P["HP pelanggan"] -- "QR → /laporan, /nota" --> S
```

Prinsip desain:

- **Server adalah satu-satunya sumber kebenaran.** Konsol CS dan tablet pelanggan menampilkan
  data yang sama dari server lewat WebSocket, sehingga pelanggan melihat persis apa yang
  dicatat petugas.
- **Edge tidak menyimpan apa pun.** Edge hanya meneruskan gambar. Bukti (foto timbangan, foto
  emas, PDF XRF, tanda tangan) disimpan di server saat petugas menetapkannya.
- **Semua koreksi tercatat** di `audit_log` dan ditampilkan ke pelanggan sebagai linimasa.

Kode server (`apps/server/src`): `routes.ts` hanya mendaftarkan modul endpoint di `routes/`, satu berkas per area:

| Berkas | Isi |
|---|---|
| `routes/bersama.ts` | Helper bersama: sesi petugas dan cek akses (`staffOf`, `adminOf`, `pusatOf`), unggahan, nomor transaksi, harga cabang, `stepGuard`, cek rekening, pembayaran (`payout`) |
| `routes/auth.ts` | Login, sesi, profil, PIN |
| `routes/admin-pusat.ts` | Ulasan Google, grup Finance, promo, daftar akun, data cabang REI, data karyawan, pilih cabang, bahan latih timbangan air |
| `routes/admin-cabang.ts` | Counter dan petugas cabang, CS dari CRM, kunci API |
| `routes/transaksi.ts` | Transaksi di konsol CS |
| `routes/finance.ts` · `headstore.ts` · `checker.ts` | Halaman Finance, Head Store, Checker |
| `routes/items.ts` · `pengukuran.ts` · `beli.ts` | Item dan sub item, timbangan air/kamera dan XRF, Beli Emas |
| `routes/edge.ts` · `tablet.ts` · `publik.ts` · `websocket.ts` | Panel edge, tablet pelanggan, dokumen publik, WebSocket |

Endpoint baru masuk ke modul areanya; helper yang dipakai lebih dari satu modul masuk ke `routes/bersama.ts`.

## 4. Teknologi yang dipakai

| Lapisan | Teknologi | Kegunaan |
|---|---|---|
| Kamera | TP-Link Tapo C200C, **RTSP** port 554, video **H.264** (`stream1` 1080p, `stream2` resolusi rendah) | Sumber video baki, timbangan, XRF |
| Transport kamera → edge | **RTP lewat TCP** (RTSP interleaved) | Lebih stabil dari UDP di Wi-Fi cabang yang padat |
| Edge (opsi 1) | **Node.js 22+**, **ffmpeg** (`ffmpeg-static`), `ws` | Decode RTSP → JPEG 1–20 fps → WebSocket |
| Edge (opsi 2) | **Android (Kotlin)**, **Jetpack Compose**, **Media3 ExoPlayer** (RTSP), **CameraX**, **OkHttp** WebSocket | Tablet edge khusus, bisa memakai kamera tablet sendiri |
| Transport edge → server | **WebSocket** (`/ws/agent`), JSON, gambar JPEG base64, token di header `x-agent-token` | Satu koneksi tetap per counter, sambung ulang otomatis |
| Server | **Node.js**, **Fastify 5**, `@fastify/websocket`, `@fastify/static`, `pg` | REST API, realtime per counter, file statis |
| Database | **PostgreSQL** (dihosting di **Layerbase**), SSL `verify-full` | Transaksi, item, hasil XRF, audit |
| Pembaca PDF XRF | **unpdf** (PDF.js) + parser sendiri; cadangan **Claude** (input dokumen PDF) | Mengambil Au/Ag/Cu per titik uji dari PDF PEDX |
| Pembaca timbangan | **Claude vision** (gambar JPEG dari kamera timbangan) | Mengusulkan angka berat; CS tetap yang menetapkan |
| AI gateway | SDK `@anthropic-ai/sdk` ke endpoint kompatibel Anthropic (mis. `router.classai.id`) | Satu konfigurasi untuk semua panggilan AI |
| Web | **Vite 7**, **React 19**, **React Router 7**, TypeScript, CSS sendiri, `qrcode` | Konsol admin, tablet pelanggan, dokumen |
| Rumus bersama | `packages/shared` (TypeScript) | Rumus berat bersih, kadar, karat, harga, terbilang — dipakai server & web |
| Keamanan | **HMAC-SHA256** (token sesi & link publik), **scrypt** (PIN) | Tanpa library auth pihak ketiga |

## 5. Alur teknologi dari kamera sampai transaksi selesai

Gambaran satu transaksi dari sisi teknologi:

```mermaid
sequenceDiagram
  autonumber
  participant Cam as Kamera Tapo
  participant Edge as Edge (Node / Android)
  participant Srv as Server (Fastify)
  participant DB as PostgreSQL
  participant AI as AI (router)
  participant CS as Konsol CS
  participant Tab as Tablet pelanggan

  CS->>Srv: POST /counters/:cid/transactions (nama, NIK, HP)
  Srv->>DB: INSERT transactions + audit_log
  Srv-->>Edge: WS {type:"active", on:true}
  Srv-->>CS: WS {type:"tx"}
  Srv-->>Tab: WS {type:"tx"} (NIK disamarkan)
  Edge->>Cam: RTSP DESCRIBE/SETUP/PLAY (RTP lewat TCP)
  Cam-->>Edge: video H.264
  loop setiap ±1 detik per kamera
    Edge->>Srv: WS {type:"frame", cam, data: JPEG base64}
    Srv-->>CS: frame
    Srv-->>Tab: frame
  end
  CS->>Srv: POST /counters/:cid/weighing {on:true}
  loop ±1,2 detik
    Srv->>AI: gambar kamera timbangan
    AI-->>Srv: angka berat
    Srv-->>CS: WS {type:"scale", value, stable}
    Srv-->>Tab: WS {type:"scale", value, stable}
  end
  CS->>Srv: POST /items/:id/weight (angka) → simpan foto layar timbangan
  CS->>Srv: POST /items/:id/xrf-pdf (PDF dari PEDX)
  Srv-->>Tab: WS {type:"xrf_processing", on:true}
  Srv->>Srv: unpdf → parser tabel/pasangan
  Srv->>AI: (hanya jika format tak dikenal) PDF sebagai dokumen
  Srv->>DB: INSERT xrf_measurements + audit_log
  Srv-->>Tab: WS {type:"tx"} → titik XRF muncul satu per satu
  Tab->>Srv: POST /display/:token/approve {setuju:true}
  Tab->>Srv: POST /display/:token/finalize (bank, rekening, tanda tangan)
  Srv->>DB: total dikunci, status menunggu_pembayaran
  Srv-->>Edge: WS {type:"active", on:false}
  Tab-->>Tab: QR nota & laporan XRF (link HMAC)
```

### 5.1 Kamera → edge (video)

1. Setiap Tapo C200C mengeluarkan video H.264 lewat RTSP:
   `rtsp://<akun-kamera>:<password>@<IP>:554/stream1` (1080p) atau `/stream2` (resolusi rendah).
   Akun kamera dibuat di app Tapo (*Pengaturan Lanjutan → Akun Kamera*).
2. Edge membuka sesi RTSP (`DESCRIBE`, `SETUP`, `PLAY`) dan meminta RTP **lewat TCP**
   (interleaved di koneksi RTSP yang sama), sehingga tahan paket hilang di Wi-Fi.
3. Edge men-decode H.264:
   - **Agent Node**: `ffmpeg -rtsp_transport tcp -i <url> -vf fps=1,scale=960:-2 -q:v 6 -f image2pipe -vcodec mjpeg pipe:1`.
     Output berupa deretan JPEG; agent memotongnya di penanda JPEG `FFD8 … FFD9`.
     Jika ffmpeg berhenti (kamera reboot, Wi-Fi putus), agent menjalankannya lagi setelah 3 detik.
   - **Tablet Android**: Media3 ExoPlayer (`RtspMediaSource`, `setForceUseRtpTcp(true)`) memutar
     ke `TextureView` dengan decoder hardware. Jika sebuah kamera tidak tampil dalam 12 detik,
     aplikasi memutar ulang dengan **decoder software** (ada tablet yang membatasi jumlah decoder
     hardware sekaligus). Tiap detik, gambar diambil dengan `TextureView.getBitmap()` lalu
     dikompres JPEG kualitas 70.
   - **Kamera tablet** (khusus Android): CameraX `Preview` ke `PreviewView`, diambil dengan
     `PreviewView.getBitmap()`.
4. **Kamera hanya menyala saat ada pelanggan.** Server mengirim `{"type":"active","on":true}`
   ketika counter punya transaksi aktif dan `on:false` ketika selesai. Di luar itu edge tidak
   men-decode video (hemat CPU, panas, dan bandwidth).

### 5.2 Edge → server (gambar)

1. Edge membuka WebSocket ke `wss://<server>/ws/agent` dengan header
   `x-agent-token: <token counter>`. Token tidak pernah ada di URL, sehingga tidak tercatat di log.
2. Setiap gambar dikirim sebagai pesan JSON:
   `{"type":"frame","cam":"baki|timbangan|xrf","data":"<JPEG base64>"}`.
   Ukuran umum 15–35 KB per gambar pada lebar 960 px.
3. **Backpressure**: jika antrean kirim di edge lebih dari 2 MB (uplink cabang lambat), gambar
   baru dibuang, bukan ditumpuk — tampilan tidak tertinggal jauh dari kenyataan.
4. Satu counter hanya punya **satu edge aktif**. Koneksi baru menggantikan yang lama (kode
   tutup `4000 replaced`). Edge yang terputus menyambung ulang setiap 3 detik.

### 5.3 Server → konsol CS & tablet pelanggan (realtime)

1. Server menyimpan **gambar terakhir per kamera** di memori, per counter ("room").
2. Setiap gambar langsung diteruskan ke semua klien di room counter itu: konsol CS
   (`/ws/staff`) dan tablet pelanggan (`/ws/display`).
3. Setiap perubahan transaksi (item ditambah, berat ditetapkan, PDF XRF dibaca, tahap berganti,
   persetujuan, tanda tangan) membuat server memuat ulang transaksi dari database (4 query
   paralel) dan mengirim `{"type":"tx", "tx": …}` ke semua klien. Tablet menerima versi dengan
   **NIK disamarkan**.
4. Klien yang baru tersambung langsung menerima status transaksi, lalu gambar terakhir tiap kamera.

### 5.4a Timbangan dengan kabel data RS232 (mis. Fujitsu FSR-B1200)

Timbangan yang punya port **RS232** disambungkan ke **edge Linux (Orange Pi)** lewat adaptor
USB-serial. Berat dari kabel dipakai **lebih dulu**, dan kamera menjadi cadangan.

1. Pasang kabel: timbangan RS232 → adaptor USB-serial → Orange Pi (muncul sebagai `/dev/ttyUSB0`).
2. Di aplikasi Raja Emas Edge (⚙ Pengaturan → Timbangan) atau panel **/edge → Atur** pilih
   **Kabel data RS232**, port (otomatis), kecepatan, dan paritas — samakan dengan menu komunikasi
   timbangan (umumnya 9600, 8N1). Timbangan yang hanya mengirim saat diminta: isi **Perintah minta
   berat** (dikirim 2× per detik).
3. Cek di layar utama aplikasi → **Timbangan (RS232)**: berat langsung + **Uji timbangan** (data
   mentah dari kabel). Data mentah juga terlihat di kartu counter panel `/edge`.

Format data Fujitsu FSR-B tidak dipublikasikan, jadi edge mengenali format timbangan yang umum:
`ST,GS,+ 123.45 g`, `US,GS,…`, `+ 0123.45 g`, `S S 123.45 g`, angka polos, dst. Penanda stabil
dari timbangan (`ST`/`S` = stabil, `US`/`D`/`?` = bergerak) dipakai bila ada; bila tidak ada, berat
yang sama ±1,5 detik dianggap stabil. kg dan ct diubah ke gram; oz/lb, berat minus, dan
`OL`/error ditolak dengan alasan di konsol.

**Angka di frame timbangan (real-time):** selama kabel mengirim berat, angkanya tampil di atas gambar
kamera timbangan di konsol CS **dan** tablet pelanggan, berubah langsung (hingga 5×/detik) tanpa
menekan apa pun — "● Berubah… · RS232" lalu "● Stabil · RS232". Kolom berat di konsol terisi otomatis
saat stabil, jadi CS bisa langsung **Tetapkan berat**. Setelah berat ditetapkan, angka timbangan saat
itu tetap terlihat ("Timbangan sekarang: … · RS232") bila berbeda dari yang ditetapkan.

**Tanpa data dari kabel** (kabel dicabut, timbangan tidak dalam mode kirim terus): angka RS232 hilang
dari layar setelah ±3,5 detik, dan layar timbangan dibaca dari kamera oleh edge (atau AI sebagai
cadangan, 5.4). Foto bukti selalu gambar kamera timbangan, dan sumber berat dicatat `rs232`
(diperiksa terhadap angka yang benar-benar dikirim kabel), `kamera`, atau `manual`.

**Mode kirim terus:** angka hanya bergerak real-time bila timbangan mengirim data terus-menerus. Di menu
komunikasi timbangan (sering *COM*/*Prt*/*rS232*) pilih mode *CONT*/*Continuous*, bukan *KEY*/*Print*
atau *Stb*. Bila tidak ada mode kontinu, isi **Perintah minta berat** di pengaturan edge.

**Fujitsu FSR-B1200 (diuji dengan timbangan asli, adaptor Prolific PL2303 `067b:23a3`).** Dengan pengaturan cetak
**PRT R120** dan baud **96** (9600 8N1), timbangan mengirim satu rekaman lengkap ±2,5×/detik tanpa menekan PRINT,
satu kolom per baris: `TYPE:12002`, `ID:1`, `DATE:26-12-01`, `TIME:16-44-17`, `TEMP:24.5C`, `BAT:6.6V(EXT)`,
`MODE:COUNT`, `REF:500.00g`, `STATUS:STEADY`, `STEP:NONE`, `TARE:NO`, `ZERO:NO`, `CT:50000pcs`,
`UW:0.01000g`, `WT:500.00g`. Edge (1.5.3+) hanya mengambil **`WT:`** sebagai berat dan **`STATUS:`** sebagai tanda
stabil (`STEADY` = stabil, nilai lain = berubah); kolom lain diabaikan — angkanya (tipe, ID, suhu, jumlah pcs,
berat satuan, referensi) tidak pernah dianggap berat. Di Orange Pi adaptor ini memakai driver bawaan kernel
(`pl2303`); di macOS perlu aplikasi **PL2303 Serial** dari Prolific (App Store) dan izin Driver Extension.

**Mode PRINT (edge 1.5.2+)** — timbangan hanya mengirim satu baris saat tombol PRINT ditekan (mis. Fujitsu
FSR-B1200 dengan pengaturan cetak per tombol). Baris yang datang sendirian (tidak ada baris berat lain 2 detik
sebelumnya dan 0,4 detik sesudahnya) dianggap berat hasil PRINT: **stabil** (kecuali timbangan menandainya
bergerak) dan **ditahan 60 detik** — edge mengirimnya ulang tiap detik, jadi konsol & tablet tetap
menampilkan "● Stabil · RS232" dan tidak kembali ke pembacaan kamera. Cara pakai: taruh emas, tunggu angka
diam, tekan **PRINT**, lalu **Tetapkan berat**. Untuk item berikutnya tekan PRINT lagi — tanpa PRINT baru,
angka lama tetap tampil sampai 60 detik.

**Tampilan mengikuti pengaturan edge.** Server membaca pengaturan timbangan dari status yang dikirim edge
(tiap 5 detik) dan menyiarkannya ke konsol & tablet (`scale_source`). Bila edge diatur **RS232**: kartu
Timbangan bertuliskan "kabel data RS232", tombol atur area layar kamera disembunyikan, server **tidak pernah**
membaca kamera untuk berat (juga bila AI aktif), dan tanpa berat terbaru layar menampilkan "tekan PRINT di
timbangan" atau "Kabel timbangan belum terhubung: …" (status port dari edge). Bila edge membaca layar lewat
kamera: "layar dibaca langsung di edge".

### 5.4 Timbangan (tanpa port data → kamera, dibaca di edge)

Dirancang untuk timbangan emas analitik (resolusi **0,001 g**, LCD 7-segmen, kotak kaca pelindung
angin) dengan kamera **di samping** timbangan, sehingga layar terlihat miring. Sejak edge **1.4.0**
layar dibaca **di edge Linux dengan pengolahan citra khusus** (`apps/agent/src/lcdreader.js`, tanpa AI):
±30 ms per gambar di laptop (perkiraan 150–200 ms di Orange Pi), 4 gambar/detik, jadi angka di konsol
dan tablet ikut berubah hampir seketika (uji: angka baru tampil ±0,1–0,5 detik setelah layar berubah,
"● Stabil" ±0,5 detik kemudian). Sebelumnya server meminta AI membaca setiap gambar (beberapa detik per
gambar).

0. Sekali per counter: di konsol, kartu Timbangan → **▣ Atur area layar timbangan**, seret kotak **pas**
   di sekeliling semua angka LCD (sisakan sedikit ruang, jangan sampai angka terpotong). Server langsung
   mengirim area ini ke edge (`scale_roi`), juga setiap kali edge tersambung. Bila kamera atau timbangan
   digeser, atur ulang. Tanpa area, edge tidak membaca layar dan AI di server yang membaca (bila ada).
1. Edge (kamera timbangan menyala saat ada transaksi / pratinjau / uji kamera) memotong area itu, lalu:
   ambang adaptif (tahan silau dari kotak kaca; angka gelap di LCD maupun angka terang di layar LED),
   membuang bingkai/bayangan, **meluruskan kemiringan** baris dan kemiringan angka akibat kamera di
   samping, mencari baris angka terbesar, lalu membaca 7 segmen tiap angka, titik desimal dan tanda minus.
   Angka minus dan angka yang tidak yakin **tidak dipakai** (konsol menampilkan alasannya). Layar selalu
   menampilkan `scaleDecimals` (default 3) angka di belakang titik.
2. Pengaman: angka hilang (jarak antar-digit tidak teratur, tinta digit yang menempel ke bingkai), angka
   terlalu kecil di kamera (lebar digit < 11 px — dekatkan/luruskan kamera), atau keyakinan rendah →
   "tidak terbaca", **bukan** angka yang salah. Uji 216 gambar sintetis (2 sudut × 12 angka × 9 gangguan:
   blur, JPEG kualitas 25, resolusi 640/480, gelap, silau, noise, layar LED): 0 salah baca di kondisi
   normal; yang gagal berstatus "tidak terbaca". Satu kasus ekstrem (blur berat + sudut sangat miring +
   angka menempel bingkai) masih salah → diperiksa AI (poin 4).
3. Angka dianggap **stabil** jika 3 bacaan berturut-turut berselisih ≤ 0,002 g. Edge mengirimnya sebagai
   `scale_device` dengan `source: 'kamera'`; konsol & tablet menampilkan "● Berubah… · kamera" lalu
   "● Stabil · kamera", juga di luar mode menimbang.
4. **AI hanya cadangan** (bila `AI_API_KEY` diisi): (a) edge belum mengirim angka atau tidak bisa membaca
   layar → server membaca gambar dengan AI seperti dulu (±1,2 detik sekali); (b) saat angka kamera stabil,
   AI membaca gambar yang sama **sekali** di latar belakang. Angka tetap tampil seketika; hanya bila AI
   jelas membaca angka lain, status stabil ditahan dengan catatan "Periksa layar: kamera membaca …, AI
   membaca …".
5. CS menekan **Tetapkan berat** (angka bisa dikoreksi manual). Server **menyimpan gambar kamera
   timbangan saat angka itu** sebagai foto bukti, mencatat sumber (`kamera`, `rs232` atau `manual`),
   dan menulis ke `audit_log`. Mode menimbang berhenti otomatis setelah 5 menit.

Status pembaca tampil di aplikasi edge (panel **Timbangan (layar dibaca kamera)**) dan di `/edge`
(**Layar timbangan (dibaca di edge)**: angka terakhir, ms per gambar, atau "area belum diatur").
Edge lama (< 1.4) tetap jalan: server memakai AI seperti sebelumnya.

### 5.4b Timbangan air (Alfa Mirage / Matsuhaku TWS-153)

Timbangan air (density meter) mengukur **massa jenis** emas: ditimbang di udara lalu di dalam air.
Hasilnya kadar Au % (dari alat, atau dihitung dari massa jenis) sebagai pembanding atau pengganti XRF.

1. **Kabel RS232** ke adaptor USB-serial **kedua** di Orange Pi. Atur di `/edge` → *Atur* → *Timbangan air*:
   alat (Alfa Mirage / Matsuhaku TWS-153 / deteksi otomatis), port (`auto` = adaptor kedua), baud, paritas.
2. Edge (`apps/agent/src/airscale.js`) mengumpulkan baris yang datang bersamaan (jeda < 0,8 dtk) menjadi
   satu pengukuran dan mengenali isinya: massa jenis (`SG 15.62`, `D=15.620`, `15.62 g/cm3`), kadar
   (`Au 75.20%`, `Purity: 75.2 %`), karat (`18.0K`), berat (`In Air 5.123 g`, `In Water 4.795 g`, `W1`/`W2`).
   Format kedua alat tidak dipublikasikan — cek **Data mentah dari timbangan air** di `/edge` pada alat asli.
3. Server menyimpan hasil terakhir per counter dan menyiarkannya (`air_live`). Di kartu **Timbangan air**
   konsol, CS menekan **Ambil Data** untuk mengunci hasil item terpilih; hasilnya muncul di *Kadar untuk harga* bersama titik XRF. Satu hasil alat hanya bisa
   dicatat sekali; ukur ulang untuk pengukuran berikutnya (maks. 10 per item per fase).
4. Tanpa kabel: **Isi manual** — berat di udara + di air, atau massa jenis, atau kadar Au % yang tampil di alat.
   **Baca layar otomatis dengan AI** (perlu `AI_API_KEY` dan kamera peran *Timbangan air*, `apps/server/src/airvision.ts`):
   setiap angka di layar berubah lalu diam ±1,5 detik, AI membaca berat (g) atau hasil (karat, %, massa jenis) dan mengisi kolomnya.
   Tanpa tombol; hanya selama kartu *Timbangan air* tampil di layar CS, dan layar yang sama tidak dibaca dua kali (`apps/web/src/pages/admin/airAuto.ts`).
   Layar yang belum terbaca / belum stabil dicoba 2 kali lagi. Berhenti saat CS mengetik angka sendiri. Karat layar diubah
   ke persen (`K / 24`). Berat 75–97 % dari berat di udara dianggap berat di air. Angka besar yang
   satuannya tidak terbaca dianggap karat, kecuali bila berdesimal 3 (format berat GKS-300): itu ditolak.
   Layar GKS-300: `1.335 g` + tanda `o` = berat stabil (tanpa `o` ditolak); `64.7%` + `Gold 16` = kadar 64,7 % dan
   16 K (karat dibulatkan alat, jadi % yang dipakai; selisih lebih dari 1 K ditolak); `Gold Hi` / `Gold Lo` = tidak ada kadar. CS mencocokkan dengan gambar lalu menekan **Ambil Data**; gambar itu disimpan sebagai bukti.
   **Foto latih** (`apps/server/src/airlatih.ts`): setiap bacaan AI menyimpan gambar + angkanya di `air_latih`, bahan untuk
   model kecil yang nanti membaca layar ini di edge tanpa internet. Bila CS mencatat angka yang sama, foto ditandai
   *cocok dengan CS*; sisanya dicek admin pusat di `/admin/latih-air` (juga tempat mengunduh `.tar`: `gambar/` +
   `label.jsonl`). Batas: `AIR_LATIH_MAX` foto (3000; 0 = mati) dan 60 foto per counter per hari.
5. Tablet pelanggan menampilkan setiap pengukuran (kadar, massa jenis, karat) di kartu keempat layar pemeriksaan.

Bila alat hanya mengirim massa jenis: `kadar = (1/ρ − 1/10,0) / (1/19,32 − 1/10,0)` (emas 19,32 g/cm³,
sisa paduan Ag/Cu ≈ 10,0 g/cm³). Massa jenis dari dua berat: `ρ = berat udara × 0,997 / (berat udara − berat air)`.
Batu atau barang berongga membuat hasil salah — karena itu CS yang memilih pengukuran untuk harga.


**Sumber data dari kamera (tanpa kabel RS232).** Di aplikasi edge → Pengaturan → *Timbangan air* pilih
**Kamera timbangan air (layar dibaca di edge)** dan pilih kamera *Timbangan air*. Edge membaca angka di layar alat dari
gambar kamera itu sendiri (pembaca layar yang sama dengan timbangan digital, tanpa AI, 4 gambar/detik) dan
mengirimkannya ke konsol. Di kartu *Timbangan air*, CS melihat angka itu (● STABIL · KAMERA) dan menekan
**Berat di udara**, **Berat di air**, atau **Kadar Au %** untuk memasukkannya ke formulir, lalu **Ambil Data**.
Hasil tersimpan dengan sumber `kamera` beserta foto bukti dari kamera. Bila angka di layar alat tidak ditemukan
otomatis, atur area layarnya di kartu yang sama (*Atur area layar timbangan air*; disimpan di `counters.air_roi`).
CS tetap memeriksa angka sebelum mencatat — titik desimal pada layar tertentu bisa terbaca keliru.

**Melewati timbangan air (skip) — sudah dihapus.** Timbangan air sekarang wajib: tombol *Skip* tidak ada lagi dan server menolak skip baru. Skip yang tersimpan sebelumnya tetap berlaku dan masih bisa dibatalkan. Dulu: bila timbangan air wajib (Koin, Logam mulia, dan Perhiasan setelah disetujui
dibongkar) tetapi tidak bisa dilakukan (alat rusak, dsb.), CS menekan **⏭ Skip** di samping *Mulai uji timbangan air*
dan memilih atau mengetik alasan (`POST /api/items/:id/air-lewat {phase, alasan}`). Syaratnya: sudah ada titik XRF
dan belum ada hasil timbangan air di fase itu. Item lalu dihitung selesai dengan **kadar dari XRF** (`itemSelesai`
dan pemeriksaan pindah tahap menerima skip; XRF 2 perhiasan tetap wajib). Skip disimpan per fase di
`items.awal_air_lewat` / `val_air_lewat` (migrasi 0035), tercatat di audit (`item.air_lewat`) dan di linimasa
pelanggan; konsol dan tablet menampilkan tahap *Timbangan air* sebagai **Dilewati** beserta alasannya. **Batalkan
skip** (`{phase, batal: true}`, audit `item.air_lewat_batal`) bisa selama fase masih terbuka, dan hasil timbangan air
yang disimpan sesudahnya menggantikan skip.

### 5.5b Jual logam mulia: merek, kondisi, dan cek kode LM

CS memilih jenis transaksi **Jual Perhiasan** atau **Buyback LM** saat memulai. Keduanya `transactions.jenis = 'jual'`
(harga, biaya, Finance, dan rekonsiliasi sama), dibedakan oleh `transactions.buyback_lm`:

| Jenis | `buyback_lm` | Barang yang diterima |
|---|---|---|
| Buyback LM | `true` | Hanya *Logam mulia* |
| Jual Perhiasan | `false` | Semua kecuali *Logam mulia* |
| Jual (buyback), transaksi sebelum pemisahan | kosong | Semua |

Server menolak barang yang tidak cocok saat item ditambah atau jenisnya diubah, dan saat jenis transaksi diganti
(`barangDitolak`). Pelanggan yang membawa perhiasan dan logam mulia memakai dua transaksi. Tiket antrian dengan
`service_type` `buyback_lm` atau `jual_perhiasan` langsung memilih jenisnya di konsol; tiket `jual` biasa memilih Jual Perhiasan.

Mengikuti *Pengecekan Logam Mulia* di cheatsheet pelatihan REI. Untuk setiap item **Logam mulia** di transaksi
**Buyback LM** (juga jual dan tukar lama), tahap pertama di konsol adalah **Merek & kondisi LM**: CS memilih merek (**LM Raja Emas**,
**LM ANTAM**, **LM brand lain**) dan kondisi (**Bagus** / **Rusak**) lewat `POST /api/items/:id/lm-info {merek: rei|antam|lain,
kondisi: bagus|rusak, serial}` (`items.lm_merek`, `lm_kondisi`, `lm_serial`, migrasi 0039; audit `item.lm_info`). Pindah ke
persetujuan ditolak selama merek dan kondisi belum dipilih.

Merek **LM tidak dikenal** (`tidak_dikenal`) untuk LM yang mereknya tidak dikenal; kondisi bagus dihargai seperti
brand lain (K24\* + Rp10.000), kondisi rusak wajib dibelah selain dilepas dari kemasan.

Sejak **29 Desember 2026** kondisi menentukan alurnya (`jenisAlur`): LM **bagus** mengikuti alur sendiri
(`JENIS_LM_BAGUS`), LM **rusak** mengikuti alur **Perhiasan**. Server, konsol, dan tablet memakai alur ini untuk semua
pemeriksaan (`perluBongkar`, `wajibAir`, `itemSelesai`, `xrfMin`).

| Kondisi (semua merek) | Cara cek | Harga per gram |
|---|---|---|
| Bagus | **XRF 3 titik saja** (`LM_XRF_BAGUS`), tanpa timbangan air dan tanpa bongkar; LM Raja Emas: **nomor seri wajib** dicocokkan dengan invoice | LM Raja Emas dan ANTAM: produk LM yang dipilih CS (kadar ≥ 99,5%); brand lain (UBS, King Halim, Lotus Archi, Galeri 24, Hartadinata, …): K24\* + Rp10.000 (`LM_TAMBAH_K24`) |
| Rusak | **sama dengan Jual Perhiasan** (alur `JENIS_LM_RUSAK`): XRF 1 (5 titik) → persetujuan di tablet pelanggan → LM **wajib dilepas dari kemasannya**, dan **LM tidak dikenal wajib dibelah** juga (`tindakanLmRusak`) → CS **memotret LM** (`POST /api/items/:id/bongkar-foto {image}` → `items.awal_bongkar.foto`, audit `item.bongkar_foto`; uji XRF 2 baru bisa dimulai setelah foto ada) → XRF 2 → timbangan air; rata-rata XRF 2 dipakai bawaan | **kelas karat** (K24\*, K24 (99,5%), K23 … seperti perhiasan) × berat bersih; termasuk batas 6K / 5K setelah dibongkar. K24\*, K24 (99.5%), dan K23 menunggu konfirmasi Head Store (lihat Syarat transaksi jual) |

Sebelumnya ANTAM dan brand lain kondisi bagus dicek dengan **kode LM** dan LM rusak dihargai `hargaLmRusak` (K24\* +
Rp10.000 / K24\* / K23). Item yang sudah dicek kodenya sebelum aturan ini tetap berlaku (dan masih bisa dihapus);
kode itu dihapus bersama beratnya bila merek atau kondisinya diganti, lalu item harus diuji. Nota menulis merek dan
kondisi, serta nomor seri LM Raja Emas.

Untuk LM yang dicek kodenya (hanya item sebelum 29 Desember 2026), tahap pemeriksaannya **Kode LM**: CS mengetik **nomor seri** (huruf besar, 3–40
karakter) dan **berat yang tertera** di LM, memilih **produk LM**, lalu **memotret kodenya** (kamera perangkat atau
unggah). `POST /api/items/:id/kode-lm {serial, berat, image}` menyimpannya sebagai pengukuran untuk harga
(`items.awal_acuan = {sumber: 'lm', serial, foto}`, berat `manual`; foto kode juga menjadi foto barang bila belum ada),
audit `item.kode_lm`; `{hapus: true}` menghapusnya (`item.kode_lm_hapus`). Kadar dihitung **99,99%**
(`LM_KADAR_KODE`), jadi harga per gram dari produk LM di daftar harga. Hanya selama cek emas; tidak diukur ulang di
Validasi. Tablet pelanggan menampilkan *Kode logam mulia* (foto, nomor seri, berat, kadar) sebagai ganti
timbangan/XRF; nota menulis *no. seri … · tanpa uji XRF*; tidak ada laporan XRF untuk item itu. Item LM yang sudah
terlanjur diuji XRF tetap bisa lanjut seperti biasa. **Cek Emas** tetap menguji logam mulia dengan XRF dan timbangan air.

### 5.5 Uji kadar XRF (PEDX → PDF → server)

1. Petugas menembak XRF di beberapa titik (standar: **3 titik** untuk cek awal, **2 titik** untuk
   validasi), lalu export **PDF** di PEDX.
2. Di konsol, CS memilih item lalu **upload PDF** (klik atau tarik file, maks. 20 MB).
3. Server:
   1. menolak file yang bukan PDF dan PDF yang sama yang pernah diupload (hash SHA-1);
   2. mengirim `{"type":"xrf_processing","on":true}` → tablet menampilkan
      *"Mesin XRF sedang menganalisis…"*;
   3. mengekstrak teks PDF dengan **unpdf** dan mem-parsing dua bentuk umum:
      **tabel** (baris judul berisi unsur Au/Ag/Cu…, satu baris per titik; baris rata-rata
      diabaikan) dan **pasangan** (`Au : 75,94`);
   4. jika teks tidak dikenali dan AI aktif, PDF dikirim ke **Claude** sebagai dokumen untuk dibaca;
   5. menyimpan tiap titik ke `xrf_measurements` beserta file PDF aslinya, lalu memperingatkan
      jika total unsur tidak mendekati 100% atau jumlah titik melebihi standar.
4. Tablet menampilkan titik-titik uji **satu per satu** dengan komposisi unsur (Emas, Perak,
   Tembaga, …), lalu kadar rata-rata dan karatnya. Pelanggan tidak pernah melihat istilah PDF
   atau upload.
5. Titik yang salah bisa dihapus CS **dengan alasan wajib**; datanya tetap disimpan (ditandai
   `excluded`) dan alasannya muncul di linimasa pelanggan.

### 5.5a Alat XRF TrueX (LANScientific) → tablet edge → `xrf_device_readings`

Hasil ukur alat XRF genggam **TrueX** (model LANSCIENTIFIC, perangkat Android) **ditarik oleh
tablet edge di counter** lalu dikirim ke server. Server **hanya menerima** data dari tablet edge —
tidak ada skrip di laptop/server yang menyentuh alat. Upload PDF PEDX tetap ada sebagai cadangan
(tombol kecil "Upload PDF (opsional)" di kartu Uji XRF).

1. **Sambungan tablet ↔ alat** (Pengaturan tablet edge → "Alat XRF TrueX"):
   - **Kabel USB (OTG)** — disarankan. Tablet jadi USB host; pakai hub USB-C yang bisa sambil
     mengecas tablet. Di alat XRF aktifkan *Opsi pengembang → USB debugging*.
   - **Wi-Fi (ADB)** — cadangan. Alat & tablet di Wi-Fi yang sama, alat dalam mode `adb tcpip 5555`
     (harus diaktifkan ulang dari komputer setiap alat restart). Isi alamat, mis. `192.168.1.50:5555`.
   - Pertama kali, alat menampilkan **"Allow USB debugging?"** dengan sidik jari kunci RSA tablet:
     centang *Always allow* lalu *Allow*. Tablet menunggu sampai 60 detik di sambungan yang sama.
2. **Cara kerja tablet** (`apps/edge-android/.../xrf/`): klien ADB kecil (USB + TCP) → `STAT`
   `<TrueX>/basedata/sample.dat` tiap ±4 detik → bila berubah, `RECV` file itu → buka dengan
   SQLCipher v3 (kunci dari aplikasi TrueX) → pembacaan yang lebih baru dari yang terakhir dikirim
   → tarik foto kamera alat → `POST /api/agent/xrf-readings` (header
   `x-agent-token`, satu pembacaan + foto JPEG per kiriman). Folder TrueX default
   `/mnt/media_rw/extsd/TrueX` (bisa diubah). Pertama kali tersambung ke sebuah alat, hanya
   pembacaan 24 jam terakhir yang dikirim (bukan seluruh riwayat alat).
   - **Foto titik uji.** Lokasinya dibaca dari kolom `iconPath` tabel `sample` (relatif ke folder
     TrueX); bila kosong, `sample_data/pic/#N.png`. Alat menulis foto sesaat setelah hasil, jadi
     hasil boleh terkirim lebih dulu tanpa foto: edge mencoba lagi tiap siklus selama **15 menit
     dihitung dari jam edge** (bukan jam alat, yang sering selisih berjam-jam), dan server hanya
     menambahkan foto ke pembacaan yang sudah ada. Foto yang tetap tidak ada setelah 15 menit
     dicatat di log edge. Butuh edge Linux **1.7.6+** ([rilis `edge-v1.7.6`](https://github.com/syuhadahanif13/monitor-cs/releases/tag/edge-v1.7.6)) atau edge
     Android versi terbaru; versi lama kehilangan foto bila jam alat terlambat.
3. **Server** (`apps/server/src/xrfdevice.ts`): validasi, simpan ke **`xrf_device_readings`**
   dengan `counter_id` = counter pemilik token, `source_file = 'tablet-edge'`; pemetaan Au → `au`,
   seluruh unsur → `elements` `{Au:…, Ag:…}` (%), `timestamp` → `measured_at`, plus `best_match`,
   `mode`, `method`, `name`, `unit`, `device_time`, record utuh di `raw`; foto ke storage
   (`photo_path`). Idempoten per `(serial_number, reading_no)`; kiriman ulang aman. Konsol counter
   langsung menerima daftar terbaru (`xrf_unassigned`).
4. **Penautan ke item (oleh CS).** Baris feed awalnya belum tertaut (`item_id`/`phase` kosong). Di
   konsol, pada kartu "Laporan uji XRF" muncul daftar **"Hasil dari alat XRF (belum ditautkan)"**;
   CS menekan **Tautkan** untuk memasang pembacaan ke item pada tahap berjalan. Server lalu membuat
   titik `xrf_measurements` (ikut perhitungan kadar/harga persis seperti titik dari PDF), menandai
   pembacaan device `attached` dan mencatat di linimasa pelanggan. `row_hash` memakai pola
   `truex:<serial>:<readingNo>` agar tak bentrok dengan dedup PDF PEDX.
   - Daftar belum-tertaut dikirim ke konsol lewat WebSocket (`xrf_unassigned`), terbatas pada
     counter pengirim (token tablet edge).
   - **Melepas tautan**: `POST /api/xrf-device/:rid/detach` menandai titik `xrf_measurements`
     `excluded` dan mengembalikan pembacaan ke daftar; menautkan ulang memakai kembali baris yang
     sama (upsert) tanpa duplikat.
   - Endpoint: `GET /api/counters/:cid/xrf-device` (daftar), `POST /api/items/:id/xrf-device/attach`
     (`{ phase, readingIds }`), `POST /api/xrf-device/:rid/detach`.
5. **Satu alat per cabang.** Cabang punya satu alat XRF untuk semua counter. Saat CS menekan *Mulai uji*
   (`POST /api/items/:id/xrf-run`), alat dipegang counter itu; counter lain di cabang yang sama ditolak (409,
   *Alat XRF sedang dipakai Counter N (nama CS)*) dan konsolnya menampilkan siapa yang sedang menguji
   (pesan WebSocket `xrf_lock`). Pembacaan yang ditarik edge mana pun di cabang masuk ke counter yang sedang
   menguji, termasuk sampai 2 menit setelah *Selesai*. Alat bebas lagi saat CS menekan *Selesai*, transaksinya
   berakhir, atau 5 menit tanpa bacaan. Status uji dibagikan ke semua proses server lewat Redis (`xrf_run`), dan setiap
   bacaan memperpanjangnya di semua proses (`xrf_touch`), karena bacaan bisa diterima proses mana pun.
   Bila tidak ada uji yang berjalan (CS menembak sebelum menekan *Mulai uji*, atau uji berhenti sendiri), pembacaan
   masuk ke counter yang sedang mengecek emas: transaksi berjalan di tahap Cek emas atau Validasi. Bila ada beberapa,
   yang uji XRF-nya terakhir selesai (30 menit terakhir), lalu counter edge itu sendiri, lalu yang terakhir bergerak
   (`counterSedangCek` di `routes/websocket.ts`). Baru bila tidak ada, ke counter edge (counter pilihan Head Store,
   atau counter tablet akun CS) atau counter pertama cabang. Edge akun Head Store memakai cabang akunnya; edge akun CS
   tanpa tablet memakai cabang akunnya.
6. **Hasil per titik langsung di tablet.** Begitu CS menautkan pembacaan, kadar Au titik itu tampil di tablet
   pelanggan bersamaan dengan konsol (tanpa jeda animasi), dan rata-ratanya begitu semua titik tahap itu masuk,
   walau CS belum menetapkan hasil akhir. Setelah ditetapkan, tablet menampilkan hasil akhir seperti biasa.
7. **Layar alat live (edge Linux 1.7.9+).** Pilih sumber kamera **Layar alat XRF (lewat ADB)** (`adb:layar`) untuk
   kamera *XRF* di Pengaturan aplikasi edge atau panel `/edge`. Edge memasang server scrcpy 5.2 (Apache-2.0,
   dibundel di paket .deb sebagai `vendor/scrcpy-server`, SHA-256 dipatok) ke alat lewat sambungan ADB yang sama
   dengan pengambilan hasil (USB atau Wi-Fi), menjalankannya tanpa kontrol, dan mengirim gambarnya lewat jalur kamera
   biasa ke konsol, tablet, dan `/edge`. Encoder alat tidak mengirim apa pun saat layar diam, jadi layar diam diambil
   dengan `screencap` di awal sesi dan tiap 5 detik selama aliran sepi. Sesi tersambung ulang sendiri dan tidak
   meninggalkan proses atau forward di alat.

#### Niton XL2 (edge Linux 1.8.4+)

Pilih **Alat XRF → Niton XL2 · kabel USB** di aplikasi edge atau panel `/edge`. Alat harus menyala dan sudah login.
Kode: `apps/agent/src/niton.js` (protokol, pembaca) dan `nitonport.js` (mengenali port dari ID USB).

- **Hanya mendengarkan.** Edge memberi tahu alat bahwa PC tersambung (`0xA8`, diulang sebagai keep-alive); alat mengirim
  sendiri tiap hasil saat uji selesai (`0x94`), seperti "Live Download" di NDTr. Edge **tidak** meminta daftar atau
  mengunduh hasil: buku petunjuk XL2 melarang mengukur selama pengunduhan karena data di alat bisa rusak. Akibatnya,
  hasil yang diuji saat kabel lepas tidak ikut terkirim.
- **Keamanan.** Perintah lain di protokol ini bisa menyalakan X-ray (`0xB4`) atau menulis memori alat. `pesan()` menolak
  semua perintah selain `0xA8`; jangan menambah perintah tanpa memastikan artinya.
- **Port timbangan.** Niton juga perangkat serial, jadi port-nya dikeluarkan dari daftar port timbangan (juga dari port
  otomatis), dan aturan udev melarang ModemManager menyentuhnya.
- **Format yang tidak dikenal ditolak** (jenis selain logam dalam %, jumlah unsur > 101%, nilai cacat), bukan ditebak.
- `measured_at` = jam edge saat hasil diterima; jam alat disimpan di `device_time`. Hasil yang belum terkirim disimpan di
  `state.json` sampai server menerimanya. Bila nomor pembacaan mulai lagi dari awal (data alat dihapus), nomor seri
  diberi akhiran `(2)`, `(3)`, … supaya tidak dianggap pembacaan lama.
- Foto titik uji belum ada untuk Niton.

### 5.6 Persetujuan, validasi, BAST

1. **Persetujuan**: tablet menampilkan estimasi per item dan total; pelanggan menekan
   *Setuju* atau *Tidak jadi* (transaksi batal).
2. **Validasi**: CS memeriksa hasil cek awal lalu menekan *Validasi sesuai · Lanjut: Tinjau*; harga final
   memakai hasil cek awal. Timbang ulang / XRF / timbangan air di tahap ini **opsional** (*Ukur ulang*).
   Bila diukur ulang, berat dan XRF/timbangan air tiap item yang diukur wajib lengkap, dan harga final
   dihitung dari hasil validasi; tabel menampilkan "awal → validasi" beserta selisihnya.
3. **Tinjau (BAST)**: pelanggan memilih **cara menerima pembayaran**:
   - **Transfer ke rekening** — pilih bank, ketik nomor rekening dengan keypad di layar. Rekening selalu
     **atas nama penjual sesuai KTP**.
   - **Tunai (cash)** — tanpa rekening; uang diserahkan CS di counter.
   - **Split ke dua rekening** (transfer saja) — sebelum pelanggan mengisi rekening, CS menekan *Split pembayaran*
     di kartu Surat persetujuan dan mengisi jumlah ke rekening 1 (isian awal Rp15 juta, atau separuh total bila
     total di bawah Rp30 juta); sisanya ke rekening 2, masing-masing minimal Rp10.000 (`POST /api/tx/:id/split`,
     `transactions.split_jumlah1`). Tablet lalu menampilkan dua blok *Rekening 1* / *Rekening 2* dengan jumlahnya;
     papan angka mengisi blok yang dipilih, tiap rekening dicek ke bank, dan keduanya tidak boleh sama. Rekening 1
     selalu **atas nama penjual sesuai KTP**. Pilihan Tunai disembunyikan selama dana dibagi (*Kembali ke 1 rekening* untuk
     membatalkan). Rekening kedua disimpan di `transactions.bank2`; surat persetujuan, nota, Head Store, Finance,
     dan ekspor mencantumkan kedua rekening dan jumlahnya (migrasi `0019`).
   - **Rekening 2 atas nama orang lain** (hanya saat split) — CS mencentang *Rekening 2 atas nama orang lain* di
     dialog split, memotret **KTP kedua** (kamera baki atau unggah; NIK dan nama terbaca otomatis, bisa dikoreksi),
     dan memilih **hubungan** dengan penjual (Suami, Istri, Anak, Orang tua, Saudara kandung, atau Lainnya).
     NIK harus 16 digit dan berbeda dari NIK penjual. Data disimpan di `transactions.split_pihak2`
     (`{nama, nik, hubungan, ktp_path}`, migrasi `0020`); foto KTP-nya privat, dibuka lewat
     `GET /api/tx/:id/ktp?ke=2` (tercatat di audit). Rekening 2 dicek ke bank dengan **nama di KTP kedua**.
     Tablet menampilkan nama dan hubungannya (NIK tersamar) dan surat persetujuan memuat butir pernyataan penjual
     (`pernyataanPihak2`): pemilik rekening 2 benar berstatus sebagai hubungan tersebut, dana yang ditransfer ke
     rekening itu diterima sebagai pembayaran kepada penjual, dan Raja Emas dibebaskan dari tuntutan pihak lain.
     Surat yang tersimpan memuat NIK lengkap. Head Store (tautan *Lihat KTP kedua*), Finance, layar Pembayaran
     CS, dan nota menampilkan *a.n. NAMA · hubungan penjual*. KTP kedua tidak diverifikasi ke Dukcapil.

   Lalu pelanggan membubuhkan tanda tangan dan mencentang pernyataan (teksnya menyesuaikan cara bayar).
   Server menyimpan tanda tangan (PNG), mengunci total, menyimpan `pembayaran.metode`, dan mengubah
   status menjadi *menunggu validasi Head Store* (`menunggu_validasi`) dalam satu transaksi database.
4. **Validasi Head Store** (`/headstore`): Head Store cabang memeriksa transaksi (hasil awal → final, foto,
   identitas, rekening dan hasil cek rekening, dokumen) lalu:
   - **Validasi** (catatan opsional) → status `menunggu_pembayaran`, tercatat siapa dan kapan
     (`hs_validated_by`, `hs_validated_nama`, `hs_validated_at`, `hs_catatan`). Tablet pelanggan menampilkan
     *Dana sedang dalam proses pengiriman — silakan tunggu notifikasi via WhatsApp* (transfer), atau
     *Petugas menyiapkan uang tunai* (tunai). Pelanggan transfer boleh meninggalkan counter.
   - **Tolak** (alasan wajib) → transaksi `batal`; tablet menampilkan transaksi dibatalkan.

   Finance tidak bisa membayar dan CS tidak bisa menyerahkan tunai sebelum transaksi divalidasi.

### 5.7 Pembayaran (tahap akhir) — tanpa tanda terima

1. Setelah divalidasi Head Store:
   - **Transfer** → transaksi masuk ke **Finance pusat** (`/finance`). Petugas finance melihat total dan
     rekening (tombol salin), mentransfer, lalu mengunggah **bukti transfer** (JPG/PNG/PDF, bisa ditempel ⌘+V).
     Bila dana dibagi ke dua rekening, Finance mengunggah **satu bukti per transfer** dan *Konfirmasi* baru aktif
     setelah keduanya ada (`paid_proof2_path`). Konsol CS menampilkan layar Pembayaran (detail transfer, status
     5 tahap, *Chat finance*); admin cabang tetap bisa mengunggah sebagai cadangan (satu rekening saja).
   - **Tunai** → CS menyerahkan uang, memotret **bukti serah terima uang (wajib)**, lalu menekan *Uang tunai sudah
     diserahkan*. Bukti itu tampil di halaman Finance bersama bukti transfer.

   Status langsung → `lunas` (selesai) dan **WhatsApp** otomatis terkirim ke pelanggan (bila gateway aktif) dengan
   nota, laporan, dan keterangan dana sudah ditransfer / dibayar tunai. Server mencatat **siapa yang membayar** (`transactions.paid_by`, `paid_by_nama`).
   **Biaya admin transfer.** Jual dengan nilai emas di bawah Rp20.000.000 yang dibayar dengan transfer ke rekening
   **selain BCA** dipotong biaya admin bank **Rp6.500**, dan ke **blu (Bank Digital BCA) atau BCA Syariah Rp2.500**
   (`BIAYA_TRANSFER_GRUP_BCA`, `bankGrupBca` mengenali nama bank atau kode banknya; `BIAYA_TRANSFER`, `BATAS_BIAYA_TRANSFER`, `potonganTransfer`
   di `packages/shared`). Tunai, rekening BCA (bukan BCA Syariah), dan nilai Rp20 juta ke atas tidak dipotong. Biayanya
   dicatat per transaksi saat dimulai (`transactions.biaya_transfer`, migrasi 0037; transaksi lama 0). Tablet
   menampilkan potongannya begitu pelanggan memilih bank di surat persetujuan; total yang disimpan saat TTD BAST (dan
   saat rekening diganti lewat revisi) sudah dipotong, jadi Finance membayar jumlah itu. Nota menulis potongan materai
   dan admin bank bersama di *Biaya Adm Bank & Materai*; surat persetujuan merincinya (`biaya_transfer`); CRM menerima
   `bank_fee`.
   Di **Riwayat**, kolom Total menampilkan thumbnail **foto uang tunai** di bawah nominal (klik membuka foto, judulnya
   menyebut jumlah tunai): Beli tunai, bagian tunai dari tunai + transfer, setiap pembayaran tunai di split, dan foto
   serah terima uang Jual tunai (`buktiTunai` di `GET /api/transactions`).
   Halaman Finance menampilkan kolom *Dibayar oleh*, **rekap per petugas finance** (jumlah transaksi, total,
   hari ini, terakhir), dan filter per petugas. Pembayaran yang salah (transfer gagal, salah bukti) bisa
   **dibatalkan** finance dengan alasan; status kembali ke *menunggu pembayaran*, pencatat pembayaran
   dihapus, dan kejadiannya tercatat di audit log.
2. **Pelanggan tidak lagi menandatangani tanda terima dana.** Selama menunggu validasi / pembayaran,
   pelanggan bisa memberi **rating ★1–5 + komentar** di tablet. Transaksi jual lama yang masih menunggu
   tanda terima (`dibayar`) otomatis dianggap selesai saat server versi ini pertama kali jalan.
3. Jika `WA_DIAL_*` lengkap (atau `WA_WEBHOOK_URL`) diisi, pelanggan menerima WhatsApp di setiap momen penting
   (lihat [5.11](#511-template-whatsapp)). Konsol juga punya tombol **Buka di WhatsApp** (wa.me) yang bekerja tanpa gateway.
4. **Grup finance & akses.** Semua akun finance melihat dan membayar transaksi **semua cabang**. Grup finance
   (`finance_grup`, diatur admin pusat di *Grup Finance*) adalah kategori cabang: A (EMA), B, C, D, E, F, G, H, I
   beserta jam kerjanya, diisi dari tabel Mba Beti oleh migrasi `0010` (`apps/server/data/grup-finance.json`,
   dicocokkan dengan kode cabang). Halaman Finance punya saringan **grup** di samping saringan cabang; akun yang
   masuk grup mulai dari grupnya sendiri dan bisa memilih *Semua grup*. Saringan berlaku untuk daftar, ringkasan,
   notifikasi transfer baru, dan ekspor.
5. **Transaksi dipegang satu petugas.** Membuka transaksi di Finance mengambil *pegangan* (`fin_pegang_by`,
   diperbarui tiap menit selama terbuka, dilepas saat ditutup). Finance lain melihat label *dipegang &lt;nama&gt;* dan
   tidak bisa membayar, menandatangani, membatalkan, atau mengembalikannya (server menolak dengan 409). Pegangan
   yang 15 menit tanpa kegiatan dianggap lepas.
6. **Ekspor.** Tombol *Excel* dan *PDF* mengunduh daftar sesuai saringan (status, grup, cabang, cari, petugas,
   periode tanggal transaksi / dibayar), tanpa batas 300 baris; setiap ekspor tercatat di audit.
7. **Rekonsiliasi bank** (`/finance/rekonsiliasi`, hanya admin pusat; tidak lagi di menu Finance): mutasi rekening perusahaan diimpor dari CSV/Excel internet
   banking (kolom dikenali dari judulnya, impor ulang tidak menggandakan) lalu dicocokkan otomatis dengan pembayaran
   (jumlah sama, maks. 3 hari, nama / nomor rekening di keterangan). Sisanya dicocokkan manual, dilepas, atau
   ditandai bukan pembayaran; daftar transfer yang dibayar tanpa mutasi ikut ditampilkan. Transaksi split dicocokkan
   manual (pencocokan otomatis hanya satu mutasi per transaksi).
8. **Ulasan Google.** CS menandai pelanggan sudah mengulas dengan **memotret ulasan itu** sebagai bukti
   (`transactions.google_review_bukti_path`); tanpa foto, status *sudah* ditolak. Pelanggan yang pernah mengulas
   (di Monitoring CS atau menurut CRM IONBIT) tercatat di `customers.google_review_sudah`, jadi transaksi barunya
   langsung berstatus *sudah*.

### 5.7a Revisi transaksi (rollback)

Transaksi jual yang **belum dibayar** bisa dikembalikan ke cabang bila datanya kurang atau tidak sesuai
(`apps/server/src/routes/revisi.ts`, migrasi `0011`).

1. **Finance** menekan *Kembalikan ke cabang*, menulis apa yang salah, dan memilih **ke Head Store** atau
   **langsung ke CS**. Transaksi kembali *menunggu validasi Head Store*: validasi Head Store dan tanda tangan Pusat
   dihapus, jadi tidak bisa dibayar sampai divalidasi lagi.
2. **Head Store** melihat label *Perlu revisi* dan alasannya, lalu:
   - **Revisi data** — memperbaiki sendiri di halaman revisi (`/revisi/:id`), atau
   - **Minta CS merevisi** — tanpa alasan baru, alasan dan nama pengirim dari Finance tetap tertulis, atau
   - **Tarik untuk revisi** — untuk transaksi yang sudah divalidasi tetapi belum dibayar.
   Selama CS merevisi, tombol Validasi terkunci.
3. **CS** melihat spanduk *transaksi dikembalikan untuk revisi* di konsol. Hanya selama itu CS bisa mengubah
   data yang sudah diunggah; setelah *Revisi selesai · kirim ke Head Store* datanya terkunci lagi.
4. Head Store memvalidasi ulang (tanda tangan lagi), dan transaksi muncul lagi di daftar *Perlu dibayar*.

Yang bisa diubah saat revisi: **nomor HP dan alamat** pelanggan, **foto identitas**, **foto barang** (cek awal /
validasi), dan **rekening tujuan** (rekening 1 saja pada transaksi split; dicek lagi ke bank dengan nama KTP; yang tidak cocok ditolak). **Berat, kadar,
dan harga tidak bisa diubah** karena sudah disetujui penjual; bila itu yang salah, Head Store menolak transaksi dan
CS membuat transaksi baru. Transaksi yang sudah dibayar tidak bisa direvisi (batalkan status dibayar dulu bila perlu).

Setiap perubahan dicatat (apa, oleh siapa, kapan) di `transactions.revisi_ubah` dan audit log (`tx.revisi`,
`revisi.ubah`). Finance melihat label *Direvisi* dan daftar perubahannya; Head Store juga.

### 5.7b Chat Finance ↔ Head Store ↔ CS

Tombol chat (kanan bawah, di Finance juga *Pesan* di menu) ada untuk Finance, admin pusat, Head Store, CS, dan admin
cabang, dengan hitungan pesan belum dibaca. Panel kanan punya tab **Transaksi** dan **Cabang**, kolom cari, dan
*Pesan baru*:

- **Per transaksi** — dibuka dari tombol *Chat* di detail transaksi (Finance, Head Store, halaman revisi, layar
  Pembayaran CS) dengan jumlah belum dibaca, atau dari daftar.
- **Per cabang** — satu ruang per cabang untuk hal lain.

Setiap ruang dibagi **dua percakapan**: Finance ↔ CS dan Finance ↔ Head Store. CS hanya melihat percakapan CS, Head
Store hanya percakapan Head Store; Finance, admin pusat, dan admin cabang melihat keduanya. Pesan bisa membawa
**foto/PDF** atau **kartu transaksi** (no., pelanggan, cabang, total, status). Pesan baru memunculkan notifikasi.
Finance dan admin pusat bisa membuka ruang semua cabang; lainnya hanya cabangnya. Ruang yang terbuka diperbarui tiap
4 detik, hitungan belum dibaca tiap 20 detik.
Tabel `chat_pesan` dan `chat_baca` (migrasi `0012`; pembagian percakapan, lampiran, dan kartu di `0018`; pesan lama dipindahkan otomatis ke percakapan CS, atau Head Store bila hanya Head Store yang menjawab), rute di `apps/server/src/routes/chat.ts`.

### 5.8 Identitas pelanggan: KTP & verifikasi Dukcapil (atau SIM / paspor)

1. CS memotret KTP dari **kamera baki**, **kamera perangkat** (webcam laptop/kamera tablet), atau
   mengunggah file. Pilihan yang sama tersedia untuk **foto emas** di tahap Cek/Validasi. Kamera baki dinyalakan sementara (mode pratinjau) walau belum ada transaksi.
2. Foto dibaca **KTP OCR api.co.id** (Rp 150/scan berhasil); cadangan: AI. Nama, NIK, dan tanggal
   lahir terisi otomatis — CS tetap mencocokkan dengan kartu asli.
3. **Verifikasi identitas** ke data kependudukan resmi lewat **api.co.id ID Verification**
   (Rp 4.000/verifikasi diproses, termasuk yang ditolak): NIK + nama + tanggal lahir + foto KTP.
   - `verified` → transaksi boleh dimulai; tercatat di transaksi dan linimasa pelanggan.
   - `rejected` → transaksi **tidak bisa** dimulai dengan identitas itu.
   - Layanan gangguan (5xx/timeout) → CS boleh lanjut **dengan alasan wajib** (tercatat, tampil
     "Tanpa verifikasi" di konsol).
   - Identitas yang terverifikasi **disimpan sebagai data pelanggan** (tabel `customers`). Pada
     transaksi berikutnya, begitu NIK terisi (OCR KTP atau diketik), konsol menemukan pelanggan itu,
     mengisi nama/tanggal lahir/HP dari data tersimpan, dan transaksi bisa langsung dimulai —
     **tanpa verifikasi ulang dan tanpa biaya**. Foto KTP tetap diambil sebagai bukti kartu fisik.
     Jika nama atau tanggal lahir yang diisi berbeda dari data terverifikasi, sistem meminta
     verifikasi ulang.
4. Foto KTP **privat**: tidak bisa dibuka lewat `/files`, hanya lewat `GET /api/tx/:id/ktp` oleh
   petugas yang login.

**SIM atau paspor sebagai pengganti KTP.** Di langkah 1 konsol, CS memilih dokumen **KTP / SIM / Paspor**.

- **SIM** dibaca **OCR SIM api.co.id** (`POST /ocr/sim-extract`, field `file`, JPG/PNG ≤ 5 MB, kunci yang
  sama `API_CO_ID_KEY`): nomor SIM, nama, tanggal lahir terisi otomatis; cadangan: AI.
- **Paspor** (WNI atau WNA) dibaca **OCR paspor api.co.id** (`POST /ocr/passport-extract`; jalurnya bisa
  diganti dengan `PASSPORT_OCR_PATH`); cadangan: AI, yang juga membaca baris MRZ. Format respons OCR paspor
  api.co.id belum dipublikasikan — nama kolom umum (`nomor_paspor`/`passport_number`, `nama` atau
  `given_names` + `surname`, `tanggal_lahir`/`date_of_birth`, `kewarganegaraan`/`nationality`) dicoba,
  dan **periksa sekali dengan paspor asli** setelah kunci aktif. Kewarganegaraan wajib diisi.
- **SIM baru bernomor NIK** (16 angka, tanggal lahir di NIK cocok dengan tanggal lahir di SIM; `simBerNik` di
  `packages/shared`) **diverifikasi ke Dukcapil seperti KTP**, dan pelanggan tercatat dengan NIK itu.
- **SIM lama** (nomor bukan NIK) dan paspor tidak diverifikasi ke Dukcapil: transaksi tercatat
  "Identitas SIM/Paspor — tanpa verifikasi Dukcapil" (alasan *nomor belum NIK* untuk SIM; tampil sebagai pil di konsol dan di audit).
- Kunci pelanggan SIM lama dan paspor (`customers.nik`, `transactions.customer.nik`) menjadi `SIM-<nomor>` / `PASPOR-<nomor>`,
  dengan `customers.id_jenis` dan `kewarganegaraan`. Pelanggan yang kembali dengan dokumen yang sama
  dikenali dari nomornya. Nota, tablet, dan surat menampilkan "No. SIM" / "No. Paspor" (+ kewarganegaraan)
  menggantikan NIK. API CRM menambahkan `id_type`, `id_number`, `nationality`.


**Pelanggan lama CRM IONBIT.** Saat CS mengisi data pelanggan, server mencari orang itu di CRM IONBIT (sumber yang
sama dengan sinkron cabang, `apps/server/src/ionbitpelanggan.ts`): cocok bila NIK sama (dicari lewat nama) atau nomor HP
persis sama. Bila ketemu, No. HP dan status ulasan Google-nya terisi, dan id IONBIT disimpan di `customers.ionbit_id`
(audit `pelanggan.ionbit`). IONBIT tidak menyimpan tanggal lahir, jadi verifikasi identitas tetap seperti biasa.

**Alamat pelanggan.** Formulir data pelanggan punya kolom **Alamat** (wajib, kecuali akun demo). Saat KTP atau SIM
dipindai, alamat diisi otomatis dari OCR (jalan, RT/RW, kelurahan/desa, kecamatan, kota/kabupaten, provinsi digabung
dalam satu baris); paspor tidak memuat alamat, jadi CS mengetik alamat tempat tinggal. Pelanggan yang kembali
mendapat alamat terakhirnya. Alamat disimpan di transaksi (`customer.alamat`) dan di `customers.alamat`, tampil di
surat kepemilikan, surat persetujuan/pembelian, dan di API CRM (`address`).
### 5.9 Dokumen dan arsip

1. Setelah selesai, tablet menampilkan kartu **Dokumen transaksi**: nota, surat-surat, dan laporan XRF
   per item, masing-masing dengan QR **dan tombol *Lihat*** yang membuka dokumen langsung di tablet.
   Link berbentuk `/<jenis>/<id>.<tanda HMAC>`, tidak bisa ditebak. Setiap dokumen punya tombol
   **Cetak / simpan PDF**; konsol punya tombol *Cetak laporan XRF item N* dan *Cetak nota*
   (membuka `…?print=1` yang langsung memunculkan dialog cetak).
   Surat kepemilikan mencatat **No. HP** dan **umur** pelanggan (dari tanggal lahir saat menandatangani).
   **Halaman nota memuat semua dokumen transaksi** (laporan XRF per item dan surat-surat), jadi satu link nota cukup
   untuk membuka semuanya.
   **Dokumen gabungan** `/berkas/<slug>` (data dari `GET /api/public/berkas/:slug`) menampilkan semua dokumen dalam
   satu halaman (per halaman atau berdampingan) dan mencetaknya sekaligus. Untuk **petugas yang masuk dan berhak atas
   transaksi itu** (staf cabangnya, finance dalam cakupannya, admin pusat) halaman ini menambah **Lampiran**: foto
   identitas pelanggan (dan pemilik rekening 2 bila ada) serta foto uang tunai beserta jumlahnya bila dibayar tunai,
   tercetak sebagai halaman sendiri. Lampiran diambil dari `GET /api/tx/:id/lampiran`; foto identitas dibuka lewat
   tautan 2 menit dari `/api/tx/:id/ktp` (tercatat di audit). Pelanggan yang membuka link yang sama tidak melihat
   lampiran, dan `/api/public/berkas` tidak memuatnya.
2. Laporan XRF memuat kadar rata-rata, golongan karat, hasil per titik per unsur, metode,
   foto emas, foto timbangan saat berat ditetapkan, dan tautan PDF asli mesin XRF.
3. Status *lunas*: jual — setelah dana dibayarkan (transfer/tunai); beli LM — setelah pembeli menandatangani serah terima.
4. **Linimasa "Yang terjadi pada emas Anda"** di tablet dibangun dari `audit_log`: setiap foto,
   penimbangan, hasil XRF, koreksi, persetujuan, dan tanda tangan beserta jamnya.
5. CS menutup counter → server mengirim `active:false` → kamera di edge berhenti.

### 5.9a E-meterai surat kepemilikan (ezMeterai)

> **Sakelar di Pengaturan (admin pusat).** Kartu *E-meterai surat kepemilikan* punya tombol **Nyalakan / Matikan e-meterai**
> (`PUT /api/admin/meterai/aktif {aktif}`, khusus superadmin, audit `pengaturan.emeterai`). Pilihan disimpan di tabel
> `pengaturan` (migrasi `0041_pengaturan.sql`) dan berlaku di semua proses server tanpa restart (backplane + baca ulang 30 detik);
> `EZMETERAI_AKTIF` hanya nilai awal selama superadmin belum memilih. Selama mati, surat baru tidak dikirim ke ezMeterai dan
> memakai **meterai tempel di kertas**: pilihan di konsol CS disembunyikan, konsol menampilkan *Meterai tempel di kertas*, transaksi
> Jual dicatat `meterai_kertas` saat CS menandatangani nota, dan **biaya materai Rp12.000 tidak dipotong**: transaksi Jual baru
> dibuat dengan `biaya_meterai = 0`, dan transaksi Jual berjalan yang pelanggannya belum TTD BAST ikut disesuaikan saat sakelar
> diubah (total yang sudah disimpan saat TTD BAST tidak berubah). Dinyalakan lagi: biaya kembali Rp12.000 untuk transaksi berjalan
> yang belum TTD BAST, kecuali yang CS pilih TTD kertas. Surat yang sudah telanjur dikirim tetap diselesaikan, dan surat yang sudah
> bermeterai tetap bisa dibuka.

Aktif bila sakelar menyala (lihat di atas) dan `EZMETERAI_API_KEY` diisi. Kode: `apps/server/src/meterai.ts` (antrean & API) dan `suratpdf.ts` (PDF surat).

**Hanya transaksi bernilai Rp5.000.000 ke atas** (`BATAS_METERAI` di `packages/shared`) yang dibubuhi e-meterai, dan hanya
transaksi Jual seperti itu yang dipotong biaya materai Rp12.000 dari total pelanggan. Di bawah Rp5.000.000 surat tetap
ditandatangani tetapi tanpa e-meterai, nota menulis biaya materai Rp0, dan CRM menerima `stamp_duty` 0. Saat pelanggan
menyetujui, nilai estimasi menentukan surat masuk antrean atau tidak. Saat CS menandatangani nota, nilai akhir diperiksa
lagi: surat yang belum terkirim dikeluarkan dari antrean bila nilainya turun di bawah batas, dan dimasukkan bila naik
mencapai batas.

**E-meterai atau TTD kertas.** Untuk Jual yang memerlukan meterai, konsol CS menampilkan pilihan **E-meterai**
(bawaan) / **TTD kertas** di baris dokumen (`POST /api/tx/:id/meterai-kertas {kertas}`, `transactions.meterai_kertas`,
migrasi 0038, audit `tx.meterai_kertas`). *TTD kertas* berarti surat dicetak dan ditandatangani di kertas dengan
meterai tempel: surat dikeluarkan dari antrean dan tidak pernah dikirim ke ezMeterai (juga setelah nota
ditandatangani), *Coba lagi* ditolak, dan konsol menampilkan *Meterai tempel di kertas*. Biaya materai Rp12.000 tetap
dipotong seperti e-meterai. Pilihan bisa diubah sampai CS menandatangani nota (sebelum itu tidak ada yang dikirim ke
ezMeterai); kembali ke e-meterai memasukkan surat ke antrean lagi.

1. Pelanggan menandatangani Surat Keterangan Kepemilikan di tablet → surat masuk antrean (tabel `meterai`). Transaksi
   langsung lanjut; gangguan ezMeterai tidak pernah menahan penjualan.
2. Surat **menunggu CS menandatangani nota** (setelah BAST, sebelum validasi Head Store, yang memang mewajibkannya).
   Selama itu konsol menampilkan *E-meterai: menunggu tanda tangan CS di nota*, dan *Coba lagi* ditolak.
3. Setelah nota ditandatangani, server membuat PDF surat dari isi yang dibekukan **ditambah tanda tangan CS dari nota di
   kolom *Disaksikan petugas***, di samping tanda tangan pelanggan, mengunggahnya, lalu meminta e-meterai di kiri tanda
   tangan pelanggan. PDF yang memuat tanda tangan petugas ditandai `meterai.saksi_di_pdf`.
4. ezMeterai memanggil `POST /api/webhooks/ezmeterai` (header `webhook-token`). Webhook hanya pemicu: hasilnya selalu
   dibaca dari API. Tanpa webhook, status diperiksa berkala.
5. PDF bermeterai disimpan di `storage/meterai/` dan dibuka lewat halaman surat (*Buka PDF bermeterai*), konsol CS, dan Head
   Store. File itu sendiri yang sah; hasil cetak halaman web tidak memuat e-meterai. Surat yang dibubuhi sebelum aturan ini
   (PDF tanpa tanda tangan petugas) menampilkan tanda tangan CS dari nota ditempel di kolom petugas saat dilihat di web.

Setiap surat memakai **1 kuota**. Satu surat memakai satu `external_id`, yang ditolak ezMeterai bila dikirim ulang, jadi
putus koneksi atau restart tidak membayar dua kali. Akun demo tidak pernah dibubuhi. Kuota habis, kunci salah, atau IP belum
terdaftar: surat tetap antre dan dicoba lagi tiap 15 menit. Bila ezMeterai menyatakan gagal, petugas menekan *Coba lagi*.

Yang harus diatur di ezmeterai.id → Integrasi: **Whitelist IP** = IP keluar server produksi (tanpa ini semua permintaan
ditolak) dan **Webhook URL** = `<PUBLIC_WEB_URL>/api/webhooks/ezmeterai`. Sisa kuota dan masalahnya tampil di **Pengaturan**.

**Uji di sandbox.** Isi kunci sandbox dan `EZMETERAI_BASE_URL=https://api-sandbox.ezmeterai.id` di `apps/server/.env`
(`sandbox.ezmeterai.id` hanya halaman webnya), lalu daftarkan IP komputer di Whitelist IP akun sandbox. Meterai sandbox tidak
sah, jadi jangan dipakai dengan database produksi. Perintah berikut memakai database lokal `rajaemas_uji` (Postgres di port 5433)
dan dari `.env` hanya mengambil `EZMETERAI_*`:

```bash
npm run uji:seed     # sekali: cabang, counter, login uji (cs1 / 123456)
npm run uji:surat    # satu surat uji → e-meterai sandbox, hasilnya ditampilkan
npm run uji:server   # server uji, port 8788
npm run uji:web      # web uji, http://localhost:5174
```

`npm run dev:server` memakai database dan S3 dari `.env` (bisa data asli). Karena itu e-meterai, sinkron CRM, dan mesin antrian
selalu mati di sana: pekerjaan otomatis itu tugas server produksi, dan server kedua akan ikut memproses surat pelanggan asli.

### 5.11 Template WhatsApp

WhatsApp Business hanya mengizinkan bisnis **memulai** chat dengan template yang sudah disetujui Meta.
Setiap pesan otomatis punya template sendiri (didefinisikan di `WA_TEMPLATES`, `packages/shared/src/index.ts`).
Pesan dikirim lewat **Dial by ACS** (`WA_DIAL_*`). Daftarkan kelimanya di Dial dengan nama,
kategori, bahasa **Indonesian (`id`)**, dan isi persis seperti di bawah (isi contoh variabel memakai kolom
*Contoh*). Template yang belum disetujui ditolak gateway; kegagalannya tercatat di audit log dan CS bisa memakai
*Buka di WhatsApp*. Nama bisa diganti per template lewat `WA_TEMPLATE_<KUNCI>`
(mis. `WA_TEMPLATE_DANA_TERKIRIM=nama_lain`).

**Link semua dokumen.** Variabel link di `re_dana_terkirim` (`{{5}}`), `re_beli_selesai` (`{{6}}`), dan `re_hasil_cek` (`{{5}}`)
berisi **link setiap dokumen**, bukan satu link: nota (atau halaman hasil Cek Emas), laporan uji XRF per item, lalu
surat-surat, masing-masing berlabel dan dipisah ` · ` (variabel WhatsApp tidak boleh berisi baris baru; `waTautan` di
`packages/shared`). Isi template tidak berubah, jadi tidak perlu persetujuan ulang Meta. Bila dokumennya terlalu banyak
(variabel dibatasi 640 karakter), sisanya ditulis *N dokumen lain ada di link nota*: halaman nota memuat semuanya.

Format permintaan mengikuti dokumentasi **Dial WhatsApp Business API v1.6** (`POST {base_url}/waba/v2/message`,
`apps/server/src/wa.ts`). `Authorization` =
SHA-256 (hex) dari `refId+key+password`; dokumen tidak menyebut algoritmanya, tetapi sudah dicek ke `devapi.dial.id`.

**Alamat status kirim.** Jawaban `rc: 1` hanya berarti Dial menerima pesan. Buat rahasia acak di
`WA_DIAL_STATUS_TOKEN`, lalu berikan ke ACS `<PUBLIC_WEB_URL>/api/webhooks/dial/<rahasia>`. Bila WhatsApp
melaporkan gagal, kegagalan masuk audit log dan transaksi kembali berstatus belum terkirim.

| Kunci | Nama template | Kategori | Terkirim saat |
|---|---|---|---|
| `dana_diproses` | `re_dana_diproses` | Utility | Jual transfer: Head Store memvalidasi (tablet: "tunggu notifikasi via WhatsApp") |
| `dana_terkirim` | `re_dana_terkirim` | Utility | Jual: Finance mentransfer / CS menyerahkan tunai — transaksi selesai; tombol *Kirim ulang WhatsApp* |
| `beli_selesai` | `re_beli_selesai` | Utility | Beli LM: pembeli menandatangani serah terima; tombol *Kirim ulang WhatsApp* |
| `hasil_cek` | `re_hasil_cek` | Utility | Cek Emas: CS menyelesaikan pemeriksaan; tombol *Kirim ulang WhatsApp* |
| `hasil_periksa` | `re_hasil_cek` (env `WA_TEMPLATE_HASIL_PERIKSA`) | Utility | Jual: otomatis sekali setelah pemeriksaan pertama selesai, atau saat dibatalkan karena emas tidak memenuhi; isi kandungan per barang dan tautan laporan |
| `minta_ulasan` | `re_minta_ulasan` | Marketing | Tombol *Minta ulasan (WA)* di konsol setelah transaksi selesai |
| `po_dibuat` | `re_po_dibuat` | Utility | PO beli LM lunas (tunai divalidasi Head Store / transfer diverifikasi Finance); tombol *Kirim ulang WhatsApp* selama menunggu barang |
| `po_tiba` | `re_po_tiba` | Utility | Head Store menandai barang PO tiba; tombol *Kirim ulang WhatsApp* setelahnya |

Daftar template di ACS per 3 Desember 2026: `re_dana_diproses`, `re_dana_terkirim`, `re_beli_selesai`, `re_minta_ulasan`, serta
`nomordipanggil` dan `tiketditerbitkan` yang tidak dikirim aplikasi ini. **`re_hasil_cek` belum terdaftar**: sampai didaftarkan,
hasil Cek Emas ditolak Dial dan CS memakai *Buka di WhatsApp*.

**`re_dana_diproses`** (Utility)

```
Halo {{1}}, transaksi penjualan emas Anda {{2}} di {{3}} sudah divalidasi. Dana sebesar {{4}} sedang diproses ke rekening {{5}}.

Kami akan mengabari Anda kembali melalui WhatsApp setelah dana ditransfer. Terima kasih.
```
Contoh: `{{1}}` Siti Rahayu · `{{2}}` RE/2026/00042 · `{{3}}` RAJA EMAS - PUSAT · `{{4}}` Rp 36.983.080 · `{{5}}` BCA ••••••7890 a.n. SITI RAHAYU

**`re_dana_terkirim`** (Utility)

```
Halo {{1}}, pembayaran penjualan emas Anda untuk transaksi {{2}} sebesar {{3}} telah {{4}}.

Nota dan laporan uji kadar emas Anda: {{5}}

Simpan pesan ini sebagai bukti transaksi. Terima kasih telah bertransaksi di Raja Emas Indonesia.
```
Contoh: `{{1}}` Siti Rahayu · `{{2}}` RE/2026/00042 · `{{3}}` Rp 36.983.080 · `{{4}}` ditransfer ke rekening BCA ••••••7890 a.n. SITI RAHAYU
(tunai: *dibayarkan tunai di RAJA EMAS - PUSAT*) · `{{5}}` Nota: https://monitor-cs.rajaemas.cloud/nota/abc123 · Laporan uji XRF item 1:
https://monitor-cs.rajaemas.cloud/laporan/def456 · Surat kepemilikan SKK/2026/00077: https://monitor-cs.rajaemas.cloud/dokumen/ghi789 · …

**`re_beli_selesai`** (Utility)

```
Halo {{1}}, terima kasih telah membeli logam mulia di {{2}}. Transaksi {{3}} sebesar {{4}} untuk {{5}} sudah selesai.

Nota beserta nomor seri setiap keping: {{6}}

Simpan pesan ini sebagai bukti pembelian. Terima kasih.
```
Contoh: `{{1}}` Budi Santoso · `{{2}}` RAJA EMAS - PUSAT · `{{3}}` RE/2026/00051 · `{{4}}` Rp 21.540.000 · `{{5}}` 2 keping logam mulia ·
`{{6}}` https://monitor-cs.rajaemas.cloud/nota/def456

**`re_po_dibuat`** (Utility) — **belum terdaftar di ACS**: daftarkan dulu, sampai itu CS memakai *Buka di WhatsApp*

```
Halo {{1}}, pesanan logam mulia Anda {{2}} di {{3}} sudah lunas sebesar {{4}} untuk {{5}}. Perkiraan barang tiba: {{6}}.

Bukti pemesanan: {{7}}

Kami akan mengabari Anda melalui WhatsApp saat barang siap diambil. Terima kasih.
```
Contoh: `{{1}}` Budi Santoso · `{{2}}` RE/2026/00071 · `{{3}}` RAJA EMAS - PUSAT · `{{4}}` Rp 23.520.000 · `{{5}}` 2 keping logam mulia ·
`{{6}}` 5 Januari 2027 · `{{7}}` https://monitor-cs.rajaemas.cloud/nota/def456

**`re_po_tiba`** (Utility) — **belum terdaftar di ACS**

```
Halo {{1}}, logam mulia pesanan Anda {{2}} ({{3}}) sudah tiba di {{4}} dan siap diambil.

Silakan datang dengan membawa identitas yang sama saat memesan. Bukti pemesanan: {{5}}

Terima kasih.
```
Contoh: `{{1}}` Budi Santoso · `{{2}}` RE/2026/00071 · `{{3}}` 2 keping logam mulia · `{{4}}` RAJA EMAS - PUSAT ·
`{{5}}` https://monitor-cs.rajaemas.cloud/nota/def456

**`re_hasil_cek`** (Utility)

```
Halo {{1}}, pemeriksaan emas Anda {{2}} di {{3}} sudah selesai. Hasil: {{4}}.

Hasil lengkap dan laporan uji kadar emas: {{5}}

Simpan pesan ini sebagai bukti pemeriksaan. Terima kasih.
```
Contoh: `{{1}}` Siti Rahayu · `{{2}}` RE/2026/00063 · `{{3}}` RAJA EMAS - PUSAT · `{{4}}` 1 item, berat bersih 5,120 g, kadar emas 75,40% (18K) ·
`{{5}}` https://monitor-cs.rajaemas.cloud/hasil/abc123

**`re_minta_ulasan`** (Marketing)

```
Halo {{1}}, terima kasih sudah bertransaksi di {{2}}. Kami akan sangat terbantu bila Anda berkenan memberi ulasan di Google Maps: {{3}}

Terima kasih atas waktu Anda.
```
Contoh: `{{1}}` Siti Rahayu · `{{2}}` Raja Emas Indonesia - PUSAT · `{{3}}` https://g.page/r/xxxx/review

Catatan:
- Jual **tunai** tidak mengirim *dana diproses* (pelanggan masih di counter); pesan akhir terkirim saat CS mencatat
  penyerahan uang. Penolakan Head Store tidak dikirim ke WhatsApp (pelanggan masih di counter dan emasnya dikembalikan).
- Setiap pengiriman tercatat di audit log (`tx.whatsapp` / `tx.whatsapp_gagal`, beserta `kind`) dan muncul di linimasa tablet.
- Tanpa gateway, tombol *Minta ulasan (WA)* dan *Buka di WhatsApp* membuka wa.me berisi teks yang sama.

### 5.10 Checker emas & label termal

`/checker` (peran `checker`, juga admin) menampilkan emas yang sudah dibeli cabang (transaksi jual dengan
nota) per item: berat bersih, kadar & karat **sesuai pengukuran yang dipakai untuk harga**, status label.
Checker memilih satu atau beberapa item lalu **Cetak label**: halaman dicetak selebar **58 mm** (printer
termal yang terpasang di PC, cetak dari browser). Isi label: cabang, no. transaksi, tanggal, item & kode
laporan, jenis, nama/produk LM, berat bersih, kadar Au, karat, berat kotor, non-emas, kondisi, petugas,
dan QR ke laporan XRF. Item yang sudah dicetak ditandai (`items.label_printed_at`, audit `item.label`).


### Syarat transaksi jual

Berlaku untuk Jual Perhiasan dan Buyback LM, diperiksa server (`stepGuard`, `/approve`, `/finalize`), bukan hanya tampilan.

| Aturan | Isi |
| --- | --- |
| Usia di bawah 21 | Tanggal lahir wajib. Di bawah 21 tahun, surat izin orang tua diunggah CS sebelum Persetujuan. |
| Bukan milik pribadi | Dipilih pelanggan di tablet, tanpa pilihan bawaan. Surat Kuasa dan KTP pemilik diunggah CS sebelum pelanggan bisa tanda tangan, dan sudah sebelum Persetujuan bila survei awal menyebut bukan milik sendiri; bila tidak ada, batal dengan alasan `tanpa_surat_kuasa`. |
| Materai bawa sendiri | Nilai emas mulai Rp5 juta: surat di kertas, biaya materai Rp0, nota menulis "Materai milik pribadi". Terkunci setelah pelanggan menandatangani BAST. |
| LM rusak K24\*, K24 (99.5%), K23 | Semua merek (`LM_RUSAK_KONFIRMASI`). CS mengajukan, Head Store menyetujui atau menolak di `/headstore`. Hasil ukur yang berubah membatalkan konfirmasi (`sidikLm`). Kelas di bawah K23 tidak perlu konfirmasi. |
| Tunai | Di bawah Rp10 juta (`BATAS_TUNAI`) hanya tunai, di atasnya hanya transfer, tepat Rp10 juta boleh memilih. Beli tidak dibatasi. |

Surat disimpan di tabel `berkas_wajib` sebagai file pribadi (`/api/tx/:id/berkas/:jenis`): hanya petugas, setiap pembukaan
dicatat, versi lama tetap disimpan. Transaksi demo tidak memerlukan berkas dan konfirmasi.

## 6. Alur kerja di counter (8 tahap)

Lebih dari satu item: kapan konsol pindah ke item berikutnya dijelaskan di [docs/ALUR-MULTI-ITEM.md](docs/ALUR-MULTI-ITEM.md).

| Tahap | CS (konsol) | Pelanggan (tablet) |
|---|---|---|
| Sebelum mulai | Foto KTP (kamera baki / kamera perangkat / unggah) → nama, NIK, tgl lahir **terisi otomatis** → **verifikasi Dukcapil** | – |
| 1 Selamat datang | Tambah item | Sapaan + nama CS yang melayani + survei (kepemilikan, jumlah barang, sumber, termasuk *Sudah pernah* dan *BPRS*) + *Mulai pemeriksaan* |
| 2 Cek emas | Per item: foto, timbang, XRF (3 titik), timbangan air (opsional), **pilih pengukuran untuk harga**. Perhiasan: XRF 1 → persetujuan bongkar di tablet → XRF 2 → timbangan air | 4 kartu: foto, timbangan, timbangan air, XRF; tabel *Rincian pemeriksaan*; perhiasan: *Setuju dibongkar* / *Tidak* |
| 3 Persetujuan | Menunggu | Estimasi → *Setuju* / *Tidak jadi* → surat kepemilikan (TTD) |
| 4 Validasi emas | CS memvalidasi hasil cek awal di tabel awal → validasi; *Cek ulang* per barang untuk timbang ulang + XRF / timbangan air (opsional) | Hasil pemeriksaan (atau perbandingan awal → validasi bila diukur ulang) |
| 5 Tinjau | Menunggu; bisa *Split pembayaran* ke dua rekening | BAST, **transfer (bank + rekening, atau dua rekening bila split) atau tunai**, **TTD BAST** |
| 6 Validasi Head Store | **Tanda tangan CS di nota**, lalu menunggu **Head Store** memvalidasi (atau menolak) | *Transaksi Anda sedang divalidasi* + rating ★1–5; setelah 15 detik rincian, materi grafis Raja Emas tampil otomatis (tanpa tombol) |
| 7 Pembayaran | Transfer → **Finance pusat**; tunai → CS menyerahkan uang → selesai | Transfer: *Dana sedang dalam proses pengiriman, silakan tunggu notifikasi via WhatsApp*; tunai: uang disiapkan |
| 8 Selesai | Kirim WhatsApp (otomatis/manual), cetak nota/laporan, tutup counter | Dokumen transaksi (QR + *Lihat*) + ulasan Google |

**Tampilan.** Tablet dan konsol memakai desain Figma (*Layar · Tablet pelanggan*, *Layar · Konsol CS*):
latar gradasi pastel, **app bar kaca ungu mengambang** dengan pil tahap di tengah (mis. *Cek emas · 02 / 08*),
kartu kaca putih, tombol & chip berbentuk pil dengan gradasi ungu → magenta. Di konsol, menu halaman
berupa **menu bawah mengambang** (dirender ke `<body>` supaya tidak terjebak `backdrop-filter` app bar),
dan kartu pemeriksaan disusun 2 × 2 dengan panel gelap sama tinggi.

**Akun demo.** Di tahap cek/validasi, transaksi demo menampilkan bilah *MODE DEMO* dengan tombol
*Isi otomatis item N* / *Isi semua item* (berat acak 2–12 g, 3/2 titik XRF ±75,4% atau ±99,95% untuk LM).

Status transaksi jual: `aktif` → `menunggu_validasi` (BAST) → `menunggu_pembayaran` (divalidasi Head Store) → `lunas` (dana dibayarkan), atau `batal` (termasuk ditolak Head Store).
Tahap 6–8 berjalan otomatis; CS tidak bisa melompatinya.

**Bongkar perhiasan.** Pada cek awal perhiasan, setelah XRF pertama tablet menanyakan apakah pelanggan setuju
perhiasannya dibongkar (`items.awal_bongkar` = `{status: setuju | tolak, at}`). Setuju → XRF kedua (titik ditandai
`xrf_measurements.setelah_bongkar`) lalu timbangan air. Persetujuan ditanyakan ulang untuk **setiap** item perhiasan
(item 2 dan seterusnya ditanya sendiri setelah XRF 1-nya selesai), karena pelanggan bisa saja tidak mau melanjutkan
pembongkaran di item berikutnya. Tolak saat masih ada item lain → item itu keluar dari transaksi dan dikembalikan ke
pelanggan (audit `item.bongkar` dengan `dikembalikan: true` dan data barangnya, tercatat di riwayat), pemeriksaan item lain
dilanjutkan. Tolak di item terakhir yang tersisa → transaksi tidak jadi (`tolak_bongkar`).

Server memeriksa syarat setiap perpindahan tahap; misalnya tidak bisa ke *Persetujuan* jika ada
item tanpa berat, tanpa hasil XRF/timbangan air, atau pengukuran pilihannya sudah dihapus, dan tidak
bisa ke *Validasi* sebelum pelanggan setuju.

## 6a. Alur beli emas

Jenis transaksi **Beli Emas** (`jenis = 'beli'`) dipilih saat membuat transaksi. Identitas tetap
KTP + Dukcapil. Tahapnya sendiri (6 tahap):

| Tahap | CS (konsol) | Pelanggan (tablet) |
|---|---|---|
| 1 Selamat datang | Pilih **jenis emas, gramasi, harga**, jumlah keping | Sapaan + survei sumber |
| 2 Pilih produk | Isi/scan **nomor seri tiap keping** (Enter pindah ke keping berikutnya) | Daftar keping, nomor seri, harga, total (langsung) |
| 3 Persetujuan | Menunggu | Pilih **Tunai / Transfer bank**, baca **Surat Persetujuan Pembelian Logam Mulia** (SPB), TTD |
| 4 Pembayaran | Catat pembayaran: tunai (uang diterima → kembalian) atau transfer (bukti wajib) → validasi Head Store (→ Finance bila ada transfer) | Instruksi bayar + rating |
| 5 Serah terima | Serahkan logam mulia | Cocokkan nomor seri di kemasan, centang, **TTD serah terima** |
| 6 Selesai | Kirim WhatsApp, tutup counter | Nota penjualan (dengan nomor seri) |

- **Jenis emas di daftar harga** (LM Raja Emas, Kitkat Gold, LM Budaya, …): harga terisi sendiri dan terkunci.
  Dari Google Sheet harga (kolom *Product*, *Weight*, *Sell price* per keping; semua baris yang lengkap).
  Diambil tiap 5 menit (`src/hargajual.ts`), salinan terakhir di tabel `harga_jual_api`, dan **dibekukan ke
  transaksi** saat dimulai (`transactions.harga_jual`). Kolom *Buyback price* di sheet tidak dipakai —
  harga beli emas tetap dari api-harga.
- **Brand lain** (Antam, UBS, Galeri 24, Lotus Archi, HRTA, King Halim, atau diketik): CS mengetik gramasi dan harga
  per keping. Harga di luar Rp 500 ribu – 20 juta per gram ditolak (salah ketik nol). Tersimpan tanpa SKU; boleh
  ditandai *Tidak ada nomor seri*.
- **Nomor seri** wajib, huruf besar, 3–40 karakter, dan **unik per jenis emas di semua penjualan yang tidak batal**
  (indeks unik `beli_items(lower(jenis), serial) WHERE aktif`). Transaksi batal melepas nomor serinya. Nomor seri dan
  daftar keping terkunci setelah tahap Persetujuan.
- Jenis bisa diganti dari/ke *beli* hanya di tahap sambutan sebelum ada item.
- **Tunai tanpa batas** untuk Beli: CS bisa memilih *Tunai* berapa pun totalnya, dan bagian tunai di split atau
  tunai + transfer tidak dibatasi. Batas tunai Rp10.000.000 hanya berlaku untuk Jual (Raja Emas membayar penjual).
- **Validasi pembayaran**: **tunai saja** (`tunai`, atau `bagi` yang semua bagiannya tunai; `beliPerluFinance` di
  `packages/shared`) cukup divalidasi Head Store — begitu divalidasi, status `dibayar`, tahap `tanda_terima`, dan CS
  menyerahkan logam mulia; tidak masuk *Uang masuk* Finance (audit `hs.validasi` dengan `tanpaFinance`). **Ada
  transfer** (transfer, tunai + transfer, split dengan transfer): Head Store lalu Finance memastikan uang masuk.
- Pembeli sudah tanda tangan tetapi tidak jadi membayar: **Pembeli tidak jadi** di kartu Pembayaran.

### PO (pre-order) logam mulia

Bila LM yang dicari tidak ada di store, CS mencentang **PO (pre-order)** di kartu *Emas dibeli* (tahap sambutan /
pilih produk) dan mengisi **perkiraan tiba**. PO adalah transaksi beli biasa dengan `transactions.po = true`:

| Tahap | Siapa | Yang terjadi |
|---|---|---|
| Pesan | CS, pelanggan | Keping dipilih seperti biasa **tanpa nomor seri** (nomor seri yang sudah diketik dihapus saat PO dicentang). Pelanggan menandatangani **Surat Pemesanan Logam Mulia (PO)** (dokumen `pembelian` dengan judul dan pernyataan PO: harga terkunci, lunas saat pesan, perkiraan tiba, ambil di store yang sama, **tidak dapat dibatalkan setelah dibayar**) |
| Bayar | CS → Head Store (→ Finance) | Harus **lunas**, tanpa DP. CS mencatat pembayaran seperti Beli. **Tunai saja**: validasi Head Store sudah cukup. **Ada transfer** (transfer, tunai + transfer, split dengan transfer): Head Store lalu Finance (*Uang masuk*, berlabel PO). Setelah itu status `dibayar`, tahap `selesai`, `po_dipesan_at`; tablet menampilkan *Pesanan tercatat* dengan QR bukti pemesanan; WhatsApp `re_po_dibuat`; CS menutup counter |
| Barang tiba | Head Store | Menu **PO** (`/po`) → **Barang tiba** (`po_tiba_at`), WhatsApp `re_po_tiba`. Head Store bisa **Ubah perkiraan** selama barang belum tiba, dan **Batalkan tiba** (dengan alasan) selama pengambilan belum dimulai |
| Ambil | CS, pelanggan | Di counter kosong, kartu **PO siap diambil → Ambil di sini** (hanya store yang sama). Transaksi pindah ke counter itu (tahap `tanda_terima`), CS mencocokkan identitas dan mengisi **nomor seri tiap keping** (unik seperti Beli), tablet menampilkan serah terima setelah semua nomor seri terisi, pelanggan mencentang dan TTD → `lunas`. Tidak ada WhatsApp otomatis saat diambil (nota bisa dikirim dengan tombol WhatsApp) |

- **Daftar PO** (`/po`, menu *PO*): CS, Head Store, admin cabang melihat store-nya; Finance dan admin pusat semua store.
  Status: *Dipesan · belum lunas* → *Lunas · menunggu barang* → *Barang tiba · siap diambil* → *Sudah diambil*, atau
  *Batal* (hanya sebelum dibayar). Ditandai *lewat perkiraan* bila tanggal perkiraan sudah lewat.
- **Bukti pemesanan** = halaman nota (`/nota/<slug>`) selama PO belum diambil: judul *Bukti Pemesanan Logam Mulia (PO)*,
  status *Lunas · menunggu barang* / *siap diambil*, nomor seri *dicatat saat diambil*. Setelah serah terima halaman yang
  sama menjadi nota penjualan dengan nomor seri.
- Semua langkah tercatat di audit (`tx.po`, `po.dipesan`, `po.estimasi`, `po.tiba`, `po.tiba_batal`, `po.ambil`) dan
  di linimasa pelanggan.

## 6b. Alur Cek Emas

Jenis **Cek Emas** (`jenis = 'cek'`) untuk pelanggan yang hanya ingin tahu berat dan kadar emasnya. Identitas
sama dengan Jual (KTP + Dukcapil, atau SIM/paspor); nomor WhatsApp **wajib** karena hasilnya dikirim ke sana.

| Tahap | CS (konsol) | Pelanggan (tablet) |
|---|---|---|
| 1 Selamat datang | Tambah item | Sapaan + survei |
| 2 Cek emas | Per item: foto, timbang, XRF, timbangan air (opsional), pilih pengukuran untuk hasil | Kartu pemeriksaan dan rincian, tanpa kolom harga |
| 3 Hasil cek | *Selesai & kirim hasil*, kirim ulang WhatsApp, cetak, tutup counter | Hasil tiap item, QR halaman hasil, rating |

- **Tanpa harga**: daftar harga tidak dibekukan ke transaksi (`harga_murni = 0`, `harga_tabel = null`), jadi harga
  tidak bisa muncul di tablet, halaman hasil, laporan, atau WhatsApp.
- Status akhir `dicek` (bukan `lunas`): tidak ada nota, dan tidak masuk Head Store, Finance, Checker, atau hitungan deal.
- Halaman hasil publik `/hasil/<id>.<tanda HMAC>` memuat semua item dan tautan laporan XRF-nya, tanpa NIK/HP/alamat.
- Pelanggan jadi menjual? Sebelum *Selesai*, ganti jenis ke **Jual Perhiasan** atau **Buyback LM**: hasil pemeriksaan dipakai terus dan harga
  saat itu dibekukan. Cek yang berisi perhiasan dan logam mulia harus dipisah dulu (hapus salah satu, buat transaksi kedua). Sebaliknya juga bisa selama masih di tahap 1–2.

## 6c. Alasan tidak jadi

Setiap transaksi yang tidak jadi wajib punya alasan. Pelanggan memilihnya di tablet setelah menekan **Tidak jadi**
pada tahap persetujuan; CS memilihnya di konsol lewat tombol **Tidak jadi**. Pilihan *Lainnya* wajib ditulis. Daftar
alasan: `ALASAN_BATAL` di `packages/shared`.

Tersimpan di `transactions`: `batal_kode`, `batal_alasan`, `batal_catatan`, `batal_oleh` (`pelanggan` / `petugas` /
`head_store`), `batal_nama`. Penolakan Head Store tercatat dengan kode `ditolak_head_store`. Tampil di kolom
*Alasan tidak jadi* di Riwayat, dan ditarik CRM lewat `GET /api/crm/v1/visits` (`deal`, `outcome`, `cancellation`) serta
`GET /api/crm/v1/customers` (`last_cancellation`: yang terakhir per pelanggan).

## 7. Aturan bisnis: berat, kadar, karat, harga

Semua rumus ada di `packages/shared/src/index.ts` dan dipakai bersama oleh server dan web.

| Besaran | Rumus |
|---|---|
| Berat bersih | `berat timbangan − berat non-emas` (batu, pengait; diisi CS), dibulatkan 3 desimal (timbangan 0,001 g) |
| Kadar | rata-rata **Au %** dari titik uji fase itu, dibulatkan 2 desimal |
| Karat | pita `n/24`: `floor(kadar × 24 / 100)`, mis. 18K = 75,00–79,16%; ≥ 99% = 24K |
| Kelas harga | kadar ≥ 99,90% → **K24\***, 99,50–99,89% → **K24 (99,5%)**, di bawahnya pita karat dibulatkan **ke bawah** (`floor(kadar × 24 / 100)`, maks. K23; K18 mulai 75,00%). **Batas terima normal 6K**; **5K diterima hanya setelah perhiasan dibongkar dan diuji XRF 2** (pelayanan kepada pelanggan, `KARAT_MIN_TERIMA` / `KARAT_MIN_SETELAH_BONGKAR`): sebelum itu kelasnya tampil *K5 (diterima hanya setelah dibongkar & uji XRF 2)* tanpa harga, dan transaksi tidak bisa lanjut. Di bawah 5K tidak diterima |
| Harga per gram | dari **daftar harga resmi** (tabel *Harga per Karat*, wilayah cabang) untuk kelas itu |
| Logam mulia | item berjenis *Logam mulia* dengan kadar ≥ 99,5%: CS memilih produk (LM Antam Baru / Lama / Non Sertif), harga per gram dari tabel *Harga Kami Beli*. Tanpa pilihan produk belum ada harga. Kadar < 99,5% → dihargai seperti perhiasan |
| Nilai item | `berat bersih × harga per gram`, dibulatkan ke rupiah |
| **Kadar untuk harga** | dipilih CS per item per fase di kartu *Kadar untuk harga*: **rata-rata XRF** (bawaan), **satu titik XRF**, atau **satu hasil timbangan air**. Bila ada hasil timbangan air, item baru selesai (dan konsol pindah item) setelah kadar dipilih. Perhiasan: kartu ini sudah tampil begitu XRF 2 selesai; sejak 28 Desember 2026 **rata-rata XRF 2 dipakai bawaan** (CS tidak wajib memilih, item selesai setelah timbangan air atau dilewati), dan CS tetap boleh memilih titik / timbangan air lain secara manual. Hasil timbangan air pertama mengembalikan pilihan ke rata-rata XRF 2. Pilihan terkunci setelah pelanggan menyetujui fase itu; bila pengukuran pilihan dihapus, kembali ke rata-rata XRF. Tablet, surat (`kadar_dari`), nota, label checker, dan API CRM memakai kadar pilihan ini |
| Fase final | hasil **validasi** jika sudah ada berat dan XRF/timbangan air, selain itu hasil cek awal |

**Sumber harga: `api-harga.rajaemasindonesia.co.id`** (sheet harga pusat). Server mengambilnya tiap
5 menit (`src/harga.ts`), menyimpan salinan terakhir yang berhasil di tabel `harga_api`, dan memakai
salinan itu bila API sementara tidak terjangkau. Admin memilih **wilayah harga** cabang di Pengaturan
(dua tabel punya pembagian wilayah berbeda, jadi wilayahnya dipilih per tabel). Daftar harga cabang
**dibekukan ke transaksi saat transaksi dimulai** (`transactions.harga_tabel`), dan surat persetujuan
mencatat wilayah serta waktu daftar harga yang dipakai. Server tidak bisa pindah ke tahap Persetujuan
atau Tinjau bila ada item tanpa harga.

**Harga per store oleh CS / Head Store.** CS, Head Store, dan admin cabang mengubah harga store-nya sendiri di menu
**Harga** (`/harga`, juga lewat tautan dari *Daftar harga hari ini* di konsol): harga Jual (*Harga per Karat* dan
*Harga Kami Beli* LM) dan harga jual LM untuk Beli (`PUT /api/branch/harga-manual {tabel, produk, harga}`;
`harga: null` = kembali ke harga pusat). Harga harus di antara 0,5× dan 2× harga pusat. Harga manual disimpan di
`harga_manual` (migrasi 0034) bersama harga pusat saat diubah, dan **hanya berlaku selama harga pusat produk itu belum
berubah**: begitu sinkronisasi membawa harga pusat baru, barisnya dihapus (audit `harga.manual.berakhir`) dan harga
pusat dipakai lagi. Transaksi baru membekukan harga store seperti biasa, dan audit `tx.create` mencatat produk yang
berharga manual. Setiap perubahan tercatat di `audit_log` (`harga.manual`, `harga.manual.reset`: siapa, peran, dari,
ke, harga pusat). K24\* manual ikut mengubah `harga_murni` cabang. Finance, checker, dan admin pusat tidak berubah.

WAF Cloudflare zona itu memblokir User-Agent curl dan pola `Mozilla/5.0 (compatible; …)`; server
memakai `RajaEmas-CSMonitor/1.0`. Bila diblokir (log `[harga] gagal … HTTP 403`), tambahkan pengecualian
host di Cloudflare → Security → WAF. `HARGA_API_URL` kosong = mode lama: admin mengisi harga emas
murni manual dan nilai = `berat bersih × kadar × harga murni`. Transaksi lama tetap dihitung dengan rumus lama.

> Pita karat dan cap kode mengikuti tabel *Standard Cap Kode* **SNI 8880:2025** dari cheatsheet pelatihan REI
> (`KODE_SNI` di `packages/shared`): batas bawah tiap karat (K24 99,90%, K23 95,83%, K22 91,67%, K21 87,50% … K6
> 25,00%) dan cap kode 916 (K21), 875 (K20), 833 (K19), 750 (K17), 700 (K16), 420 (K9), 375 (K8), 300 (K6); karat
> lain tanpa cap kode. 99,99% ditulis *Emas murni*. Kelas harga per karat (`kelasKarat`) dan *turun 1 karat* memakai
> pita yang sama.

## 8. Perangkat edge: pilihan & pemasangan

Semua pilihan memakai protokol yang sama, jadi bisa dicampur antar cabang.

| Pilihan | Software | Kelebihan | Catatan |
|---|---|---|---|
| Laptop CS | `apps/agent` (Node) | Tanpa beli perangkat | Bisa dimatikan/di-sleep; jadikan service Windows (NSSM) |
| Mini PC (mis. Intel N100) | `apps/agent` | Paling mudah & andal, decode hardware, x86 | ±Rp 2,3–3 jt (perkiraan) |
| SBC (Orange Pi 3B/5) | `apps/agent` di Linux ARM | Murah, hemat daya | Pakai eMMC, kabel LAN, pendingin |
| **Tablet Android khusus** | `apps/edge-android` | Layar status, baterai saat listrik padam, kamera sendiri untuk timbangan | Atur batas pengisian baterai & mode kios |
| **Kamera perangkat (browser)** | `/admin/kamera` di Chrome/Safari | Tanpa install: webcam laptop, kamera tablet, kamera USB | Butuh HTTPS (atau localhost); halaman harus tetap terbuka |

Kamera perangkat bisa dipakai bersama edge: tiap peran (baki/timbangan/XRF) boleh dari sumber
berbeda, mis. baki dari Tapo lewat edge dan timbangan dari kamera tablet di `/admin/kamera`.

### Kamera Tapo C200C

1. Pasang ke Wi-Fi cabang (sebaiknya jaringan 2.4 GHz khusus kamera).
2. App Tapo → kamera → *Pengaturan → Pengaturan Lanjutan → Akun Kamera*: buat username/password.
3. Matikan **Mode Privasi** (kamera tidak mengirim gambar saat mode ini aktif).
4. Beri IP tetap di router (DHCP reservation).
5. Uji di VLC: *Media → Open Network Stream* → `rtsp://user:pass@IP:554/stream1`.

Posisi: **baki** dari atas (alas gelap polos), **timbangan** tegak lurus ke layar angka (paling
penting — harus tajam, tidak silau), **XRF** ke mesin/jendela sampel (`stream2` cukup).

### Edge Linux (Orange Pi / mini PC / laptop)

**Masuk dengan akun (cara utama, edge 1.3+).** Di aplikasi Raja Emas Edge → **Pengaturan → Masuk dengan
akun petugas**: alamat server, username, PIN — akun yang sama dengan aplikasi **Raja Emas CS** dan **tablet
pelanggan**. **Keluar dari akun** menghentikan edge. Cara lama (link / token per counter) tetap bisa dipakai.

**Masuk dengan akun CS: dipakai bergantian.** Kamera, timbangan, timbangan air, dan alat XRF edge itu dipakai
**semua CS cabang, satu transaksi bergantian** (diatur server, edge tidak perlu diperbarui):
- Edge tetap di counter yang transaksinya sedang berjalan dan tidak direbut selama transaksi itu aktif, walau CS lain
  memulai transaksi.
- Begitu transaksi itu selesai atau batal, edge pindah ke counter dengan transaksi aktif yang **paling lama
  menunggu** (dicek tiap 3 detik, `EDGE_CS_PUTAR_MS`).
- Bila tidak ada transaksi berjalan, edge kembali ke **counter tablet pelanggan milik akun itu**; akun tanpa tablet
  menunggu transaksi berikutnya di cabang.
- Counter yang punya edge sendiri (token counter) atau edge Head Store tidak diambil; bila edge counter itu kembali
  tersambung, edge akun CS melepas counter itu.
- CS yang sedang menunggu giliran melihat perangkatnya offline sampai gilirannya. Area layar timbangan dan timbangan
  air disimpan per counter, jadi setelah pindah edge memakai area counter tujuan (atau mencarinya otomatis).

**Masuk dengan akun Head Store.** Edge yang login dengan akun Head Store **tidak mengikuti tablet**, tetapi terpasang
di satu counter dan dipakai semua CS yang bertugas di counter itu. Bila cabang punya satu counter, edge langsung
terpasang di sana. Bila lebih, edge menunggu sampai Head Store (atau admin) memilih counternya di panel **Edge**
(`POST /api/edge/headstore/:id/counter`, `edge_logins.counter_id`). Satu counter hanya untuk satu edge, dan hanya
counter di cabang yang sama. Head Store tidak melihat token agent counter.

**Alat bergantian antar counter.** Edge Head Store melayani semua counter cabang yang tidak punya edge sendiri, jadi
counter-counter itu berbagi alatnya:
- **XRF**: satu counter menguji pada satu waktu (*Mulai uji XRF* → *Selesai*), lihat 5.5a.
- **Timbangan**: satu counter menimbang pada satu waktu, dari *Mulai uji timbangan* sampai berat **ditetapkan** atau
  **dibatalkan**. Counter lain yang menekan *Mulai uji timbangan*, atau menetapkan berat dari timbangan, ditolak (409)
  dengan *Timbangan sedang dipakai Counter N*; mengetik berat manual tetap bisa. Penimbangan yang terbuka lebih dari
  3 menit (`TIMBANGAN_KUNCI_MS`) tidak menahan timbangan lagi dan dihentikan saat counter lain mulai menimbang. Counter
  dengan edge sendiri tidak pernah menunggu (`timbanganDipakai` di `realtime.ts`, kunci per edge `edgeKeyOf`).

Server: `POST /api/edge/login {username, pin, host}` → token `edl_…` (tabel `edge_logins`); `POST /api/edge/logout`.
Di WebSocket `/ws/agent` server mengirim `edge_assign {account, counter, reason}`; saat tablet akun dipasang ulang,
koneksi edge akun itu ditutup (kode 4005) dan tersambung lagi ke counter baru. Aplikasi Linux terbuka sebagai
jendela biasa saat login (sejak 1.3.0).

Versi Linux dari tablet edge (`apps/agent`), fungsinya sama: kamera counter ke server saat ada
transaksi (atau "Uji kamera"), **tarik hasil alat XRF TrueX lewat ADB** dan kirim ke server, plus
halaman status di jaringan lokal. Panduan lengkap: [apps/agent/README.md](apps/agent/README.md).

```bash
# di Orange Pi (Armbian/Ubuntu/Debian, arm64) atau PC Linux:
git clone https://github.com/syuhadahanif13/monitor-cs.git && cd monitor-cs
sudo bash apps/agent/linux/install.sh
# lalu tempel perintah dari /admin/pengaturan → Pasang tablet edge → "Salin perintah Linux / Orange Pi":
sudo rajaemas-edge setup 'rajaemas-edge://setup?server=…&token=…'
```

Di laptop (macOS/Windows/Linux) untuk uji: `cd apps/agent && npm install && npm start`
(config `config.json`, lihat tabel di apps/agent/README.md).

Di Orange Pi dengan monitor + desktop, edge Linux dipakai **seperti aplikasi edge Android**: aplikasi
**Raja Emas Edge** (menu / `rajaemas-edge gui`, terbuka otomatis layar penuh saat login) dengan
pratinjau kamera, status, Uji kamera, dan Pengaturan (pasang dengan link, server, kamera, alat XRF).
Detail: [apps/agent/README.md](apps/agent/README.md).

**Paket `.deb` (disarankan):** aplikasi **native** (Tauri, tanpa Chromium) + layanan edge + Node.js
dalam satu paket untuk arm64 / amd64, dibuat otomatis oleh GitHub Actions
([apps/edge-linux-app](apps/edge-linux-app/README.md)):

```bash
wget -O rajaemas-edge_arm64.deb https://github.com/syuhadahanif13/monitor-cs/releases/latest/download/rajaemas-edge_arm64.deb && sudo apt install -y ./rajaemas-edge_arm64.deb
```

### Panel edge di website (`/edge`)

`https://<domain>/edge` (login admin cabang atau admin pusat; menu **Edge**) mengelola semua edge
counter cabang dari website, tanpa membuka Orange Pi:

| Fitur | Keterangan |
|---|---|
| Status | Online/offline tiap counter, host, versi, lama menyala, status tiap kamera, alat XRF + pembacaan terakhir, sedang melayani / uji kamera |
| **Pratinjau** | Gambar kamera edge langsung di panel (kamera dinyalakan ±90 dtk, diperpanjang selama pratinjau terbuka) |
| **Uji kamera** | Menyalakan/mematikan Uji kamera 5 menit di edge |
| **Atur** | Sumber tiap kamera (Mati / Tapo RTSP / webcam USB yang terdeteksi di edge), gambar/detik, lebar, alat XRF (USB / Wi-Fi + IP / tidak dipakai), **timbangan RS232** dan **timbangan air RS232** (alat, port, baud, paritas — keduanya tidak boleh di port yang sama). Dikirim ke edge, edge menjalankan ulang ±5 dtk. Password RTSP disamarkan di tampilan. Alamat server & token tidak bisa diubah dari panel |
| **Jalankan ulang** | Menjalankan ulang layanan edge |
| **Pasang edge** | Link pemasangan + QR + perintah Linux untuk counter itu; plus perintah install Orange Pi dari GitHub |

Timbangan air butuh edge Linux **1.2.0+** ([rilis `edge-v1.2.0`](https://github.com/syuhadahanif13/monitor-cs/releases/tag/edge-v1.2.0)).
Status rinci dan pengaturan dari panel butuh aplikasi edge Linux **1.1+** (edge melaporkan status tiap
5 detik lewat koneksi WebSocket yang sudah ada). Tablet edge Android dan edge Linux lama tampil
online/offline saja. Setiap perintah dari panel dicatat di audit log (`edge.config`, `edge.test`,
`edge.restart`).

### Update jarak jauh edge Linux (OTA)

Edge Linux **1.7.8+** yang dipasang dari paket `.deb` bisa naik versi sendiri tanpa kunjungan ke cabang.
Edge yang masih 1.7.7 atau lebih lama belum punya mekanisme ini, jadi perlu dipasang 1.7.8 manual
sekali. Sesudah itu semua rilis berikutnya masuk otomatis. Edge Android tidak ikut.

**Alur:**

1. **Versi target ditentukan server.** Bawaannya rilis `edge-v*` terbaru di GitHub (`EDGE_OTA_REPO`).
   SHA-256 tiap paket diambil dari *digest* aset rilis. Bisa juga dipatok ke versi tertentu
   (`EDGE_OTA_VERSION`) atau diambil dari manifest staging (`EDGE_OTA_MANIFEST`). Target disimpan
   sementara 30 menit.
2. **Pengecekan berkala.** Setiap edge melaporkan status tiap ±5 detik. Paling banyak sekali per menit,
   server memeriksa empat syarat:
   - edge mendukung OTA;
   - versinya lebih lama dari target;
   - ada paket untuk arsitekturnya (arm64/amd64);
   - **loket idle**: tidak ada transaksi aktif, pratinjau kamera, uji XRF, atau uji timbangan air.

   Kalau semua terpenuhi, server mengirim `edge_update` berisi versi, alamat, dan sha256 lewat koneksi
   WebSocket edge yang sudah terautentikasi.
3. **Pengecekan kedua di edge.** Edge menunda update (`ditunda`) kalau loketnya aktif atau uji kamera
   sedang berjalan. Kalau loket kosong, edge menulis permintaan untuk pemasang root
   (`rajaemas-edge-ota.path` → `rajaemas-edge-ota.service`), lalu melapor `mulai`.
4. **Pemasang root** (`/usr/lib/rajaemas-edge/ota-update.sh`, berjalan sebagai unit transient
   `rajaemas-edge-ota-job`):
   - memindahkan permintaan ke folder khusus root, supaya tidak bisa diubah lagi oleh layanan edge;
   - **menolak** paket kalau salah satu kondisi ini terjadi:
     - alamatnya bukan rilis edge (`OTA_URL_PREFIX`);
     - versinya tidak lebih baru dari yang terpasang;
     - SHA-256 tidak cocok;
     - nama paket bukan `raja-emas-edge`;
     - versi di dalam paket berbeda dari target;
   - menyimpan versi yang sedang terpasang sebagai cadangan;
   - memasang lewat `apt-get`, yang juga memasang dependensi baru;
   - menunggu `/status` lokal menunjukkan versi baru **dan tersambung ke server**, dua kali berturut-turut
     dalam 150 detik.
5. **Rollback.** Kalau gagal pasang, gagal start, atau tidak tersambung, versi lama dipasang lagi dan
   dicek dengan cara yang sama. Hasilnya `rollback`, atau `gagal` kalau versi lama pun tidak tersambung.
   Kalau listrik mati di tengah update, unit yang sama berjalan lagi saat perangkat menyala lalu
   menyelesaikan update atau mengembalikan versi lama. Config dan pasangan counter
   (`/etc/rajaemas-edge`, `/var/lib/rajaemas-edge`) tidak tersentuh. Downtime normal ±20–30 detik.
6. **Laporan.** Edge mengirim `edge_update_result` dengan status (`ditunda`, `ditolak`, `mulai`,
   `sukses`, `gagal`, atau `rollback`), versi dari dan ke, serta alasan. Laporan yang ditulis pemasang
   ikut terkirim setelah layanan menyala lagi. Server mencatatnya di `edge_updates` (migrasi 0033).
   Versi yang ditolak, gagal, atau di-rollback tidak dicoba lagi di counter itu selama 6 jam.

**Mengaktifkan:**
- `EDGE_OTA` bawaannya `off`.
- Untuk uji, pakai `EDGE_OTA=pilot` dengan `EDGE_OTA_PILOT=<kode cabang atau id counter>,…` di satu
  Orange Pi pusat atau staging.
- Setelah uji lancar, pakai `EDGE_OTA=on` untuk semua cabang. Rilis baru lalu masuk ke semua edge yang idle pada waktu
  hampir bersamaan; patok `EDGE_OTA_VERSION` bila ingin bertahap.
- `EDGE_OTA=perintah`: server hanya memperbarui bila diminta lewat `POST /api/ops/edge-update/<counterId>`. Dipakai oleh
  workflow n8n yang menaikkan versi per cabang: [docs/n8n](docs/n8n/README.md).
- **Cek update setiap Orange Pi menyala** (`EDGE_OTA_N8N_WEBHOOK`): laporan status pertama dari sambungan edge yang
  layanannya baru mulai (`uptimeSec` < 300: papan dinyalakan, listrik kembali, atau layanan dijalankan ulang) membuat
  server memanggil webhook n8n sekali per sambungan. Workflow n8n langsung meminta `POST /api/ops/edge-update/<counterId>`
  untuk edge itu, juga di luar jam jadwal. Gerbang tetap sama: versi target, loket kosong, jeda gagal 6 jam; bila loket
  sudah melayani, putaran terjadwal yang memperbaruinya nanti. Sambung ulang edge yang sudah lama menyala (jaringan putus
  sebentar) tidak dihitung menyala. Berlaku untuk semua edge 1.7.8+ tanpa rilis edge baru.

**Melihat hasil:**
- Panel `/edge` menampilkan versi target dan update terakhir tiap counter.
- Watcher DevOps memakai header `Authorization: Bearer <EDGE_OTA_TOKEN>`:
  - `GET /api/ops/edge-versions` memberi mode, target, dan tiap edge yang tersambung: versi, `ota`,
    `perluUpdate`, `melayani`, dan `updateTerakhir`;
  - `POST /api/ops/edge-update/<counterId>` meminta pengecekan sekarang, tetap dengan gerbang idle dan
    jeda gagal yang sama.

**Log di Orange Pi:** `journalctl -u rajaemas-edge-ota-job`. Hasil terakhir ada di
`/var/lib/rajaemas-edge/ota/result.sent.json`.

**Uji yang sudah dijalankan** (Debian bookworm arm64 dengan systemd, server uji, paket dari rilis 1.7.7
yang diganti isinya):
- 1.7.8 → 1.7.9 berhasil dalam 24 detik, dengan cadangan dibuat dari versi terpasang.
- Transaksi aktif: server tidak mengirim perintah.
- Uji kamera di edge: perintah ditunda.
- Paket dengan checksum salah: ditolak, versi lama tetap jalan.
- Versi baru yang crash saat start: rollback setelah 150 detik, termasuk dari cadangan hasil repack.
- Listrik mati saat pemasangan: rollback saat menyala.

### Tablet pelanggan

Tablet pelanggan **terikat ke akun CS**, bukan ke link per counter:

**Cara utama — pindai QR:** CS membuka **Raja Emas CS** ([apps/cs-android](apps/cs-android/README.md)),
menekan **Pasang tablet (QR)** dan memilih counter. Di tablet, aplikasi **Raja Emas Tablet Pelanggan**
membuka kamera pemindai; setelah QR dipindai, tablet langsung terpasang ke CS itu di counter tersebut
(QR sekali pakai, berlaku 3 menit). Cara cadangan di bawah memakai login:

1. Di tablet, buka aplikasi **Raja Emas Tablet Pelanggan** ([apps/customer-android](apps/customer-android/README.md))
   atau `https://<web>/tablet` di browser, lalu tekan **Masuk dengan username & PIN**.
2. CS masuk dengan username/email dan PIN-nya.
3. CS **memilih cabang**. Cabangnya sendiri terpilih otomatis, dan semua cabang bisa dicari lewat
   **Ganti cabang**. Setelah itu CS **memilih counter**.
4. Tablet menjadi **tablet milik akun itu** dan langsung membuka layar pelanggan. Sesi petugas tidak
   disimpan di tablet. Setiap pemasangan dicatat di audit log (`tablet.pair`).

**Konsol mengikuti tablet dan penugasan.** Saat CS login di laptop mana pun, konsol otomatis memakai
counter tablet milik akunnya, atau counter tempat ia ditugaskan bila belum ada tablet. Transaksi CS itu
pun selalu muncul di tablet miliknya.

**Penugasan counter** (`counter_tugas`): satu CS per counter, satu counter per CS.
- **Head Store** menugaskan CS cabangnya di *Head Store → Counter* (`/headstore/counter`).
- **CS memilih sendiri** lewat pilihan counter di bar atas konsol, atau dengan memasang tablet di counter
  mana pun (login maupun QR). Pilihan CS **menimpa** penugasan Head Store: penugasan lama CS itu dan
  penugasan CS lain di counter tersebut dilepas. Konsol meminta konfirmasi bila penugasan lama atau tablet
  di counter lain ikut terlepas. Di halaman Head Store tampil *dipilih sendiri oleh CS*.
- Pindah counter melepas tablet CS itu di counter lama dan tablet CS lain di counter baru (kembali ke layar
  masuk). **Counter yang sedang melayani transaksi tidak bisa diambil**, oleh Head Store maupun CS.
- Akun Head Store / admin yang memasang tablet tetap ditolak di counter milik CS lain.
- Tercatat di audit: `hs.tugas_counter`, `hs.tugas_lepas`, `cs.tugas_counter`, `cs.tugas_lepas` (dengan
  siapa yang menugaskan sebelumnya).
- **Mesin antrian ikut sinkron:** `GET /api/antrian/v1/counters` memakai penugasan ini sebagai `staff`
  ([docs/ANTRIAN-API.md](docs/ANTRIAN-API.md#52-get-counters)).

**Aturan:**
- **Satu tablet per akun, satu tablet per counter.** Bila akun memasang tablet baru, tablet lamanya
  terlepas. Bila CS memilih counter yang sedang dipakai tablet CS lain, tablet itu terlepas setelah
  konfirmasi. Tablet yang terlepas kembali ke layar masuk dalam ±1 menit.
- **Cabang lain:** bila tablet dipasang di cabang yang bukan cabang akunnya, CS **bertugas di cabang
  tablet**. Konsol, harga, dan riwayat yang dipakai adalah milik cabang itu, dengan hak **CS saja**:
  akun admin pun tidak bisa mengubah pengaturan cabang lain. Sesi berpindah otomatis saat konsol
  dibuka atau jendelanya kembali aktif.
- **Ganti counter atau cabang:** di layar sambutan tablet, tahan logo selama 3 detik, lalu login lagi.
  Akun nonaktif atau counter yang dihapus juga membuat tablet kembali ke layar masuk.
- Layar sambutan menampilkan *cabang · counter · nama CS*.

Link `https://<web>/tablet/<display_token>` di *Pengaturan* tetap berfungsi, misalnya untuk dibuka di
laptop. Link ini tidak terikat ke akun.

## 9. Tablet edge Android (multi-kamera)

Kode: `apps/edge-android` (detail teknis di [apps/edge-android/README.md](apps/edge-android/README.md)).

- **Sampai 3 kamera sekaligus**, satu per peran: baki, timbangan, XRF. Setiap peran bisa memakai
  **kamera Tapo (RTSP)** atau **kamera belakang tablet** (kamera tablet hanya untuk satu peran).
  Contoh umum: baki = Tapo, timbangan = kamera tablet, XRF = Tapo.
- Sudah diuji di emulator dengan **2 stream RTSP + kamera tablet bersamaan**; ketiganya mengirim
  ±1 gambar/detik ke server.
- **Pemasangan sekali pindai**: di *Pengaturan* admin → **Pasang tablet edge**, isi URL kamera
  (atau `tablet`), lalu pindai QR. QR berisi:

  ```
  rajaemas-edge://setup?server=<URL>&token=<token>&baki=<rtsp|tablet>&timbangan=<rtsp|tablet>&xrf=<rtsp|tablet>&fps=1&width=960
  ```

  Parameter kamera bersifat opsional; yang tidak diisi tetap memakai pengaturan di tablet.
  Link yang sama tidak diproses dua kali, sehingga pengaturan tidak tertimpa saat aplikasi
  diperbarui atau dibuka ulang.
- Layar status menampilkan pratinjau setiap kamera, status (*Live*, *Menyambung…*, *Live (software)*),
  waktu kirim terakhir, koneksi server, dan baterai (dengan peringatan jika terus dicas di 100%).
- Pengaturan dibuka dengan menekan lama judul *RAJA EMAS · EDGE*.

Build APK:

```bash
cd apps/edge-android
./gradlew :app:assembleDebug        # → app/build/outputs/apk/debug/app-debug.apk
```

## 10. Menjalankan untuk development

Prasyarat: Node.js 22+, akses ke database PostgreSQL (Layerbase); untuk tablet edge:
Android Studio / Android SDK 36.

```bash
npm install
cp apps/server/.env.example apps/server/.env   # isi DATABASE_URL, APP_SECRET, (opsional) AI_*
npm run db:seed      # buat tabel + 1 cabang, 1 counter, admin pertama (ADMIN_USERNAME/ADMIN_PASSWORD) & cs1 (PIN 123456)
npm run dev:server   # API di http://localhost:8787
npm run dev:web      # web di http://localhost:5173 (proxy /api, /ws, /files ke server)
```

Kamera tiruan tanpa Tapo:

```bash
cp apps/agent/config.sim.json apps/agent/config.json   # isi agentToken counter
npm run dev:agent
```

Alamat yang berguna:

| Halaman | URL |
|---|---|
| Login petugas | `http://localhost:5173/admin/login` |
| Konsol CS | `http://localhost:5173/admin` |
| Pengaturan admin | `http://localhost:5173/admin/pengaturan` |
| Tablet pelanggan | `http://localhost:5173/tablet/<display_token>` (dicetak oleh `db:seed`) |

## 11. Konfigurasi (variabel lingkungan)

File `apps/server/.env` (tidak ikut git). Contoh di `apps/server/.env.example`.

| Variabel | Wajib | Keterangan |
|---|---|---|
| `PORT` | – | Port API (default `8787`) |
| `DATABASE_URL` | ✓ | Connection string PostgreSQL; untuk Layerbase pakai `sslmode=verify-full` |
| `DB_POOL_MAX` | `4` | Koneksi Postgres maksimal **per proses**. Total = `DB_POOL_MAX` × `CLUSTER_WORKERS` × jumlah pod; jaga di bawah `max_connections` database (200). Dengan 3 worker × 8 pod: 4 → 96 koneksi. Bawaan pg (10) dulu menjadi ±240 dan memicu "too many clients" (21 Des) |
| `DB_POOL_MIN` | `1` | Koneksi yang tetap dibuka per proses (database jauh: membuka koneksi baru butuh beberapa round trip) |
| `CLUSTER_WORKERS` | `1` | Jumlah proses server dalam satu pod/container (berbagi port; satu pemimpin menjalankan loop latar) |
| `REDIS_URL` | – | Redis pub/sub untuk beberapa proses/pod (state counter, broadcast, frame kamera per counter, snapshot gambar). Kosong = satu proses, semua lokal |
| `FRAME_SNAPSHOT` | `permintaan` | `permintaan`: gambar kamera ditulis ke Redis hanya saat proses lain memintanya (foto bukti, AI). `berkala`: setiap gambar, paling sering sekali per detik per kamera (cara lama) |
| `FRAME_SNAPSHOT_PERALIHAN_DETIK` | `600` | Setelah proses mulai, snapshot berkala tetap ditulis selama ini agar server versi lama saat rolling deploy tetap mendapat foto bukti; `0` = langsung hanya saat diminta |
| `FRAME_MAX_FPS` | `5` | Gambar kamera per detik per kamera yang diambil server untuk pratinjau; kelebihannya dibuang. Lihat [16.1](#161-frame-kamera-di-antara-proses-server-redis) |
| `METRICS_TOKEN` | – | Token Bearer untuk `GET /metrics` (Prometheus, lalu lintas frame per counter). Kosong = `/metrics` mati |
| `EDGE_OTA` | `off` | Update jarak jauh edge Linux: `off`, `pilot` (hanya `EDGE_OTA_PILOT`), `on` (semua) |
| `EDGE_OTA_PILOT` | – | Kode cabang atau id counter yang ikut saat `EDGE_OTA=pilot`, dipisah koma |
| `EDGE_OTA_VERSION` | – | Patok versi target (mis. `1.7.8`); kosong = rilis `edge-v*` terbaru |
| `EDGE_OTA_REPO` | `syuhadahanif13/monitor-cs` | Repo GitHub tempat rilis edge |
| `EDGE_OTA_MANIFEST` | – | Pengganti GitHub (staging): JSON `{version, assets: {arm64: {url, sha256}, amd64: {…}}}` |
| `EDGE_OTA_TOKEN` | – | Token Bearer watcher DevOps untuk `/api/ops/edge-versions` dan `/api/ops/edge-update/:counterId`; kosong = endpoint mati |
| `EDGE_OTA_N8N_WEBHOOK` | – | Alamat node Webhook n8n *Edge menyala* (`…/webhook/edge-menyala`). Saat Orange Pi menyala (layanan edge baru mulai, < 5 menit), server mengirim `{event: "edge_menyala", counterId, cabang, host, version, ota, uptimeSec}` dengan `Authorization: Bearer <EDGE_OTA_TOKEN>`, lalu n8n meminta update edge itu; kosong = mati |
| `LOG_LEVEL` | `warn` di production, `info` di luar itu | Satu baris log per request (`GET /api/… 200 12ms`, tanpa query string). Pada `warn` hanya error 5xx dan request lambat (≥ 3 detik) yang tercetak; `info` mencetak semua request |
| `APP_SECRET` | ✓ | String acak panjang; menandatangani sesi petugas & link nota/laporan. **Jangan diganti** setelah produksi (link lama jadi tidak berlaku) |
| `STORAGE_DIR` | – | Folder foto/PDF/tanda tangan bila S3 tidak dipakai, dan tempat menunggu saat S3 putus (default `./storage`) |
| `S3_BUCKET` | – | Nama bucket S3 untuk semua file bukti. Kosong = disimpan di `STORAGE_DIR`. Bila diisi, tiga variabel di bawah wajib diisi; kalau tidak, server menolak jalan |
| `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | – | Alamat dan kunci S3, mis. `https://is3.cloudhost.id` (IDCloudHost). File diberikan ke browser lewat **presigned URL** langsung dari endpoint ini, jadi `S3_ENDPOINT` harus bisa dibuka dari browser petugas (bukan hanya dari server) |
| `S3_REGION` | – | Default `us-east-1` (berlaku untuk IDCloudHost) |
| `AI_API_KEY` | – | Kunci AI. Kosong = timbangan diketik manual & PDF hanya dibaca dari teks |
| `AI_BASE_URL` | – | Endpoint kompatibel Anthropic, mis. `https://router.classai.id`; kosong = Anthropic langsung |
| `AI_MODEL` | – | Model AI (default `claude-opus-5-5`; di router: `claude-opus-5.5`) |
| `AI_MODEL_SCALE`, `AI_MODEL_SCALE_VERIFY`, `AI_MODEL_KTP`, `AI_MODEL_XRF` | – | Model per tugas (default `AI_MODEL`). Pada uji foto layar 7-segmen: Opus 5.5 benar 13/14, Sonnet 5.5 6/14, Haiku 5.5 5/14 — uji dengan foto asli sebelum memakai model kecil. `AI_MODEL_SCALE_VERIFY` (bila beda) memeriksa ulang berat sebelum dianggap stabil |
| `AI_MODEL_AIR` | `claude-sonnet-5.5` di router.classai.id; selain itu `AI_MODEL` | Model pembaca layar timbangan air. Boleh beberapa, dipisah koma: berikutnya dipakai bila yang sebelumnya habis, sibuk (kai-baik: maks. 4 permintaan bersamaan, 40/menit per akun), gagal, atau angkanya meragukan. Uji 4 Des 2026, 54 bacaan: Sonnet 5.5 benar 54 (±Rp9/baca), kai-baik benar 44 tanpa salah angka (gratis di paket), minimax-m3 benar 47 (±Rp3). `deepseek-v4-flash-0731` tidak bisa melihat gambar |
| `PUBLIC_WEB_URL` | – | Alamat web publik untuk link nota/laporan di pesan WhatsApp |
| `API_CO_ID_KEY` | – | Kunci api.co.id untuk KTP OCR & verifikasi Dukcapil. Jika diisi, transaksi wajib terverifikasi |
| `PASSPORT_OCR_PATH` | `/ocr/passport-extract` | Jalur OCR paspor api.co.id (OCR SIM: `/ocr/sim-extract`) |
| `API_CO_ID_BASE_URL` | – | Default `https://use.api.co.id` |
| `WA_DIAL_URL`, `WA_DIAL_CLIENT_SID`, `WA_DIAL_KEY`, `WA_DIAL_PASSWORD` | – | WhatsApp lewat Dial by ACS: base URL dan kredensial dari ACS |
| `WA_DIAL_HASH` | `sha256` | Cara membuat `Authorization` (`md5` / `sha1` / `sha256` / `sha512`); hanya diubah bila ACS menggantinya |
| `WA_DIAL_STATUS_TOKEN` | – | Rahasia di alamat status kirim `/api/webhooks/dial/<rahasia>` |
| `WA_TEMPLATE_DANA_DIPROSES`, `WA_TEMPLATE_DANA_TERKIRIM`, `WA_TEMPLATE_BELI_SELESAI`, `WA_TEMPLATE_HASIL_CEK`, `WA_TEMPLATE_MINTA_ULASAN`, `WA_TEMPLATE_PO_DIBUAT`, `WA_TEMPLATE_PO_TIBA` | `re_dana_diproses`, `re_dana_terkirim`, `re_beli_selesai`, `re_hasil_cek`, `re_minta_ulasan`, `re_po_dibuat`, `re_po_tiba` | Nama template WhatsApp per pesan (isi & cara pengajuan: [5.11](#511-template-whatsapp)) |
| `WA_TEMPLATE_LANG` | `id` | Bahasa semua template |
| `WA_WEBHOOK_URL` | – | Gateway WhatsApp lain (dipakai bila `WA_DIAL_*` belum lengkap); server mengirim `POST {"to":"628…","message":"…"}` |
| `WA_WEBHOOK_TOKEN` | – | Dikirim sebagai `Authorization: Bearer …` ke gateway |
| `EZMETERAI_AKTIF` | – | Nilai awal sakelar e-meterai: `1` = menyala, selain itu mati. Setelah admin pusat memilih di Pengaturan, pilihan itu yang berlaku |
| `EZMETERAI_API_KEY`, `EZMETERAI_CLIENT_ID` | – | E-meterai surat kepemilikan ([5.9a](#59a-e-meterai-surat-kepemilikan-ezmeterai)). Kosong = surat tanpa e-meterai |
| `EZMETERAI_WEBHOOK_TOKEN` | – | Webhook token dari ezMeterai; tanpa ini webhook ditolak dan status diperiksa berkala |
| `EZMETERAI_BASE_URL` | `https://api.ezmeterai.id` | Ganti untuk sandbox |
| `REI_BRANCH_API_KEY` (atau `REI_API_KEY`) | – | Token Bearer API-REI (daftar cabang website). Nama, alamat, telepon, jam buka, dan tautan peta cabang diambil dari sini tiap 6 jam. Kosong = mengikuti CRM |
| `KARYAWAN_API_KEY` | – | Kunci (`X-API-Key`) Dashboard API Karyawan REI. Head Store & Vice Head mendapat akun pribadi (username = NIP), dan Frontliner akun CS, tiap 6 jam. Kosong = akun umum `headstore.<kode>` dan CS dari CRM. `KARYAWAN_API_URL` bawaan `https://api-rei-a.vercel.app/api/v1/employees` |
| `CS_SUMBER` | – | `crm` = akun CS tetap dari CRM walau `KARYAWAN_API_KEY` terisi |
| `REI_BRANCH_API_URL` (atau `REI_API_URL`) | `https://rei-api.rajaemas.dev/api/branches.php` | Endpoint daftar cabang REI |
| `ANTRIAN_API_KEY` | – | Kunci acak untuk mesin antrian, dipakai di dua arah ([docs/ANTRIAN-API.md](docs/ANTRIAN-API.md)). Kosong = tidak ada yang dicatat atau dikirim |
| `ANTRIAN_WEBHOOK_URL` | – | Alamat penerima di sistem antrian. Kosong = mesin antrian mengambil sendiri lewat API |
| `HARGA_API_URL` | – | Harga beli emas (default `https://api-harga.rajaemasindonesia.co.id`; kosong = harga manual) |
| `HARGA_JUAL_CSV_URL` | – | Google Sheet harga jual LM Raja Emas (CSV terbit). Default sheet resmi; kosong = fitur beli tidak punya harga |

Nama `AI_*` sengaja tidak memakai `ANTHROPIC_*`, supaya variabel Anthropic yang sudah ada di
mesin tidak menimpa konfigurasi aplikasi.

## 12. Referensi API

Semua endpoint diawali `/api`. Petugas mengirim `Authorization: Bearer <token>`.

**Publik & login**

| Metode | Path | Keterangan |
|---|---|---|
| GET | `/api/health` | Cek server |
| POST | `/api/login` | `{username, pin}` → `{token, role}` (username atau email CRM); web mengarahkan finance → `/finance`, checker → `/checker` |
| GET | `/api/public/laporan/:slug` | Data laporan XRF (link bertanda tangan) |
| GET | `/api/public/nota/:slug` | Data nota (hanya transaksi menunggu pembayaran / lunas) |

**Petugas (CS & admin)**

| Metode | Path | Keterangan |
|---|---|---|
| GET | `/api/me` | Profil, cabang, harga, daftar counter |
| GET | `/api/admin/branches` | Admin pusat: semua cabang + cabang aktif sesi |
| POST | `/api/admin/branch` | Admin pusat: `{branchId}` → `{token}` sesi baru di cabang itu |
| GET | `/api/edge` | Admin: edge tiap counter cabang (online, status & pengaturan dari edge ≥ 1.1, token counter untuk pemasangan) |
| POST | `/api/edge/:cid/config` | Admin: `{cameras:{baki,timbangan,xrf}, fps, width, xrf:{mode,host}}` → dikirim ke edge |
| POST | `/api/edge/:cid/test` · `/restart` · `/preview` | Admin: `{on}` Uji kamera · jalankan ulang · pratinjau ±90 dtk |
| GET | `/api/tablet/branches` | Pemasangan tablet: semua cabang `{id, kode, nama}` + `home` (cabang akun) |
| GET | `/api/tablet/counters?branchId=` | Counter cabang itu `{id, nama, melayani, tablet: {cs, milikSaya}, tugas: {cs, untukSaya}}` (default cabang akun) |
| POST | `/api/tablet/pair` | `{counterId}` (cabang mana pun) → `{displayToken, counter, branch}`; tablet jadi milik akun, tablet lama akun / tablet lain di counter itu dilepas; dicatat `tablet.pair`. Akun CS sekaligus mengambil counter itu bila penugasannya berbeda (`cs.tugas_counter`); akun lain ditolak di counter milik CS lain |
| GET | `/api/staff/tablet` | Tablet milik akun `{tablet: {counterId, counter, branchId, branch}, tugas: {counterId, counter, branchId}, diLuarCabang, token?}`. `token` = sesi baru bila cabang tablet ≠ cabang sesi (hak CS di luar cabang akun) |
| PUT | `/api/staff/counter` | Akun CS saja: `{counterId}` memilih counter sendiri di cabang sesi (menimpa penugasan Head Store; tablet yang menghalangi dilepas; 409 bila counter yang terlibat sedang melayani) → `{ok, tabletDilepas}`; `{counterId: null}` melepas penugasan |
| GET | `/api/headstore/penugasan` | Head Store: counter cabang `{id, nama, melayani, tugas: {staffId, nama, oleh, at}, tablet}` dan CS aktif `{id, nama, username, demo, counterId, tablet}` |
| PUT | `/api/headstore/penugasan` | Head Store: `{staffId, counterId}` menugaskan CS (aturan sama seperti di atas); `{staffId, counterId: null}` melepas |
| GET | `/api/transactions` | 100 transaksi terakhir cabang |
| POST | `/api/counters/:cid/transactions` | Mulai transaksi `{customer:{nama,nik,hp,tglLahir}, ktpRef, idvRef?, jenis, buybackLm?}` (`jenis`: `jual`/`cek`/`beli`; `buybackLm` untuk `jual`: `true` = Buyback LM, `false` = Jual Perhiasan; *tukar tambah* tidak lagi tersedia; akun demo tanpa `ktpRef`) |
| POST | `/api/tx/:id/jenis` | `{jenis, buybackLm?}` ubah jenis; barang yang ada harus cocok dengan jenis barunya (dari/ke `beli` hanya di tahap sambutan tanpa item) |
| POST | `/api/tx/:id/beli` | Beli: `{sku, jumlah}` tambah keping (harga dari daftar yang dibekukan), atau brand lain `{jenis, berat, harga, jumlah, tanpaSerial?}` |
| PATCH | `/api/beli/:id` | Beli: `{serial}` nomor seri keping (ditolak bila sudah terjual); PO: hanya saat pengambilan (tahap serah terima) |
| POST | `/api/tx/:id/po` | Beli, sebelum persetujuan: `{po, estimasi?}` jadikan / batalkan PO, perkiraan tiba `YYYY-MM-DD` (hari ini s.d. 1 tahun) |
| GET | `/api/po` | Daftar PO `?tahap=dipesan\|menunggu_barang\|tiba\|diambil\|batal&q=` → `{jumlah (per tahap), rows}`; store sendiri (Finance / admin pusat: semua, `?cabang=`) |
| POST | `/api/po/:id/tiba` | Head Store / admin cabang: barang PO tiba → WhatsApp `re_po_tiba` |
| POST | `/api/po/:id/tiba-batal` | Head Store / admin cabang: `{alasan}` batalkan tanda tiba (sebelum pengambilan dimulai) |
| POST | `/api/po/:id/estimasi` | Head Store / admin cabang: `{estimasi}` ubah perkiraan tiba (selama barang belum tiba) |
| POST | `/api/counters/:cid/po-ambil` | CS: `{id}` mulai pengambilan PO yang sudah tiba di counter ini (store yang sama, counter tanpa transaksi aktif) |
| DELETE | `/api/beli/:id` | Beli: hapus keping (sebelum persetujuan) |
| POST | `/api/counters/:cid/close` | Kosongkan counter setelah selesai/batal |
| POST | `/api/counters/:cid/weighing` | `{on}` mulai/berhenti membaca timbangan |
| GET | `/api/tx/:id` | Detail transaksi |
| POST | `/api/items/:id/tahap` | `{phase, tahap}` tahap cek yang dibuka CS (`merek`, `foto`, `berat`, `xrf`, `bongkar`, `xrf2`, `air`, `kode`); tablet pelanggan ikut |
| POST | `/api/tx/:id/step` | `{step}` pindah tahap (dengan pemeriksaan syarat) |
| POST | `/api/tx/:id/cancel` | `{alasanKode, catatan?}` tidak jadi / batalkan |
| POST | `/api/tx/:id/split` | Jual di tahap Tinjau: `{jumlah1, pihak2?}` bagi dana ke dua rekening (rekening 1 = `jumlah1`, rekening 2 = sisa, masing-masing ≥ Rp10.000); `pihak2: {ktpRef, nik, nama, hubungan}` bila rekening 2 atas nama orang lain (`ktpRef` dari `POST /api/counters/:cid/ktp`), `'tetap'` untuk memakai KTP kedua yang sudah tersimpan; `{jumlah1: null}` kembali ke satu rekening |
| POST | `/api/tx/:id/items` | Tambah item `{jenis, nama}`; Buyback LM hanya *Logam mulia*, Jual Perhiasan selain itu |
| PATCH | `/api/items/:id` | Ubah `jenis`, `nama`, `kondisi`, `awalNonEmas`, `validasiNonEmas` |
| DELETE | `/api/items/:id` | Hapus item (hanya sebelum persetujuan) |
| POST | `/api/items/:id/weight` | `{phase, value, source}` tetapkan berat + simpan foto timbangan |
| POST | `/api/items/:id/photo` | `{phase}` foto dari kamera baki, atau `{phase, image}` dari kamera perangkat/unggah |
| POST | `/api/items/:id/xrf-pdf` | `{phase, fileName, pdf(base64)}` upload & baca PDF PEDX |
| POST | `/api/xrf/:mid/exclude` | `{alasan}` batalkan satu titik XRF |
| POST | `/api/items/:id/lm-info` | Jual logam mulia: `{merek: rei\|antam\|lain, kondisi: bagus\|rusak, serial}` merek, kondisi, dan nomor seri LM Raja Emas; kode LM yang tidak berlaku lagi dihapus; hanya saat cek emas |
| POST | `/api/items/:id/kode-lm` | Jual logam mulia ANTAM / brand lain kondisi bagus: `{serial, berat, image}` catat kode LM (nomor seri, berat tertera, foto kode) sebagai ganti XRF dan timbangan; `{hapus: true}` hapus; hanya saat cek emas |
| POST | `/api/items/:id/air-lewat` | Hanya `{phase, batal: true}`: batalkan skip lama (selama fase masih terbuka). Skip baru ditolak: timbangan air wajib |
| POST | `/api/items/:id/air` | Timbangan air: `{phase, from:'device'}` (hasil alat terakhir) atau `{phase, from:'manual', beratUdara?, beratAir?, densitas?, kadar?}`; `{phase, hapus: id}` batalkan satu hasil |
| GET | `/api/admin/latih-air` | Admin pusat: foto latih timbangan air `?status=belum\|cs\|benar\|buang&before=id`; `.tar` di `/api/admin/latih-air.tar` |
| POST | `/api/admin/latih-air/:id` | Admin pusat: `{status:'benar', label:{layar, besar, persen, stabil}}` atau `{status:'buang'}` |
| POST | `/api/items/:id/acuan` | `{phase, sumber:'rata'|'xrf'|'air', id?}` pilih pengukuran untuk harga |
| POST | `/api/items/:id/demo-fill` | Akun demo, transaksi demo: `{phase}` isi berat + titik XRF otomatis |
| POST | `/api/counters/:cid/preview` | `{on}` nyalakan kamera sementara (foto KTP) |
| POST | `/api/counters/:cid/ktp` | `{fromCamera}` atau `{image}` → simpan foto KTP + OCR (nama, NIK, tgl lahir) |
| POST | `/api/counters/:cid/ktp-verify` | `{ktpRef, nik, nama, tglLahir}` → verifikasi Dukcapil (pelanggan terverifikasi tidak dipanggil ulang) |
| GET | `/api/customers/:nik` | Data pelanggan terdaftar (untuk isi otomatis & lewati verifikasi) |
| GET | `/api/tx/:id/ktp` | Foto KTP (privat); `?ke=2` foto KTP pemilik rekening 2 (split atas nama orang lain) |
| POST | `/api/tx/:id/berkas/:jenis` | CS: `{file}` (JPG/PNG/PDF data URL) surat wajib jual: `izin_ortu`, `surat_kuasa`, `ktp_pemilik`; versi lama tetap disimpan |
| GET | `/api/tx/:id/berkas/:jenis` | Berkas wajib (privat, tercatat di audit `berkas.buka`; `?url=1` → tautan 2 menit) |
| GET | `/api/tx/:id/harga-terbaru` | CS: `{berubah, lama, baru}` — harga cabang berbeda dari harga yang dikunci transaksi Jual ini |
| POST | `/api/tx/:id/konfirmasi-harga` | CS meminta keputusan Finance (batas 30 menit) |
| GET | `/api/finance/konfirmasi-harga` | Finance/superadmin: permintaan menunggu dan yang diputus 24 jam terakhir, dengan nilai emas pada harga awal dan terbaru |
| POST | `/api/finance/konfirmasi-harga/:id` | Finance/superadmin: `{pilih: 'awal' \| 'baru'}` |
| POST | `/api/tx/:id/meterai-kertas` | CS: `{kertas: true}` surat kepemilikan ditandatangani di kertas dengan meterai tempel (tidak ke ezMeterai), `{kertas: false}` kembali ke e-meterai; sampai CS menandatangani nota |
| GET | `/api/tx/:id/lampiran` | Lampiran dokumen gabungan untuk petugas yang berhak: `{ktp, ktp2, idJenis, tunai: [{url, jumlah}]}` (foto identitas dibuka lewat `/api/tx/:id/ktp`) |
| POST | `/api/tx/:id/paid` | Jual (setelah validasi Head Store): `{bukti}` (wajib untuk transfer, opsional untuk tunai) → selesai + WhatsApp. Beli: `{metode, bukti?, diterima?}` → tahap Serah terima; mencatat pembayar |
| POST | `/api/tx/:id/whatsapp` | Kirim nota & laporan lewat gateway WhatsApp |

**Khusus admin**

| Metode | Path | Keterangan |
|---|---|---|
| PUT | `/api/branch/harga` | `{hargaMurni}` harga emas murni per gram |
| PUT | `/api/branch/harga-manual` | CS / Head Store / admin cabang: `{tabel: karat\|lm\|jual, produk, harga}` harga store-nya (0,5×–2× harga pusat, berlaku sampai harga pusat berubah); `harga: null` kembali ke harga pusat; tercatat di audit |
| GET | `/api/admin/overview` | Ringkasan hari ini, counter (+ token edge), petugas |
| POST | `/api/admin/counters` | `{nama}` tambah counter |
| POST | `/api/admin/staff` | `{nama, username, pin, role}` tambah petugas (`cs`, `admin`, `checker`; `finance` hanya admin pusat) |

**Finance pusat** (peran `finance` / `superadmin`)

| Metode | Path | Keterangan |
|---|---|---|
| GET | `/api/finance/tx` | `?grup=&status=&branch=&q=&demo=&oleh=&dari=&sampai=&tgl=tx\|bayar&sejak=` → `{grup (milik akun), ringkasan, rekap (per petugas finance), baru, rows}` transaksi jual menunggu bayar / dibayar / lunas; tiap baris memuat `pegang_by`/`pegang_nama` dan data revisi |
| GET | `/api/finance/export` | Saringan yang sama + `format=xlsx\|pdf` → berkas unduhan (tercatat di audit `finance.export`) |
| GET | `/api/finance/grup` | `{milik, grup: [{id, nama, jam, n_cabang}]}` grup finance untuk saringan |
| GET | `/api/finance/branches` | Semua cabang + `grup_id` |
| POST | `/api/finance/tx/:id/pegang` | Ambil / perbarui pegangan → `{ok}` atau `{ok: false, oleh}` bila dipegang finance lain |
| POST | `/api/finance/tx/:id/lepas` | Lepas pegangan sendiri |
| POST | `/api/finance/tx/:id/paid` | `{bukti, bukti2?}` tandai dibayar (bukti wajib untuk transfer; `bukti2` wajib bila dana dibagi ke dua rekening); 409 bila dipegang finance lain |
| POST | `/api/finance/tx/:id/batal-bayar` | `{alasan}` kembalikan ke menunggu pembayaran |
| POST | `/api/finance/tx/:id/ttd-pusat` | `{ttd}` tanda tangan Pusat di nota |
| POST | `/api/finance/tx/:id/kembalikan` | `{alasan, ke: headstore\|cs}` kembalikan ke cabang untuk revisi |
| GET | `/api/finance/rekonsiliasi` | Mutasi rekening + status cocok (`?rekening=&status=&dari=&sampai=&q=`) |
| POST | `/api/finance/rekonsiliasi/impor` | `{rekening, file (data URL), namaFile?, tahun?}` impor mutasi CSV/Excel |
| POST | `/api/finance/rekonsiliasi/cocokkan` | Cocokkan otomatis |
| GET | `/api/finance/rekonsiliasi/:id/kandidat` | Pembayaran yang mungkin cocok dengan satu mutasi |
| POST | `/api/finance/rekonsiliasi/:id/cocok` · `/lepas` · `/abaikan` | Cocok manual, lepas, tandai bukan pembayaran |
| GET | `/api/headstore/tx?tab=perlu\|divalidasi\|ditolak&q=&demo=` | Head Store: transaksi jual cabang + ringkasan yang menunggu validasi |
| GET | `/api/headstore/tx/:id` | Head Store: detail transaksi |
| POST | `/api/headstore/tx/:id/validasi` | `{catatan?}` → naik ke Finance (transfer) / CS (tunai); PO beli tunai: langsung lunas, menunggu barang |
| POST | `/api/headstore/tx/:id/tolak` | `{alasan}` → transaksi batal |
| POST | `/api/headstore/tx/:id/kembalikan` | `{ke: cs\|headstore, alasan?}` minta CS merevisi / tarik transaksi yang sudah divalidasi |
| GET | `/api/revisi` | CS & Head Store: transaksi cabang yang sedang direvisi (CS: hanya yang diserahkan ke CS) |
| GET | `/api/revisi/:id` | Detail transaksi untuk direvisi |
| POST | `/api/revisi/:id/pelanggan` | `{hp?, alamat?}` |
| POST | `/api/revisi/:id/ktp` | `{image}` ganti foto identitas |
| POST | `/api/revisi/:id/foto` | `{itemId, phase, image}` ganti foto barang |
| POST | `/api/revisi/:id/bank` | `{bank, bankCode?, norek}` ganti rekening (dicek dengan nama KTP) |
| POST | `/api/revisi/:id/selesai` | `{catatan?}` CS selesai merevisi → kembali ke Head Store |
| GET | `/api/chat/belum` | `{tx, cabang, total}` pesan belum dibaca |
| GET | `/api/chat/ruang` | `?jenis=tx\|cabang&q=` ruang yang berisi pesan, terbaru dulu, dengan hitungan belum dibaca |
| GET | `/api/chat/pesan` | `?ruang=tx:<id>\|cabang:<id>&sejak=` pesan ruang (200 terakhir, atau setelah `sejak`); menandai dibaca |
| POST | `/api/chat/pesan` | `{ruang, teks}` kirim pesan |
| GET | `/api/chat/cabang` | Cabang yang bisa diajak chat (Finance: semua; cabang: miliknya) |
| GET | `/api/admin/akun` | Admin pusat: semua akun (tanpa PIN), status sinkron data karyawan, karyawan yang menunggu akun |
| POST | `/api/admin/akun/:id/pin` | Admin pusat: PIN acak baru, dikembalikan sekali |
| POST | `/api/admin/akun/:id/nip` | Admin pusat: akun CS CRM = karyawan yang menunggu (`{ nip }`) |
| POST | `/api/admin/akun-karyawan/:nip` | Admin pusat: akun CS baru untuk karyawan yang menunggu; PIN dikembalikan sekali |
| POST | `/api/admin/akun/:id/active` | Admin pusat: nonaktif/aktifkan akun (bukan akun yang mengikuti data karyawan) |
| POST | `/api/admin/headstore-accounts` | Admin pusat: PIN acak untuk akun Head Store dari data karyawan yang belum punya PIN, dan akun `headstore.<kode>` untuk cabang yang belum punya Head Store; PIN dikembalikan sekali |
| GET | `/api/admin/karyawan-headstore` | Admin pusat: status sinkron data karyawan REI, pasangan nama cabang, akun Head Store pribadi |
| PUT | `/api/admin/karyawan-headstore/cabang` | `{nama, branchId}` (`null` = bukan cabang toko) → pilihan admin, lalu sinkron |
| POST | `/api/admin/karyawan-headstore/sync` | `{paksa?}` → sinkron sekarang (paksa: lewati pengaman penonaktifan massal) |

**Checker** (peran `checker` / admin)

| Metode | Path | Keterangan |
|---|---|---|
| GET | `/api/checker/items` | `?q=` 60 transaksi jual terakhir cabang beserta item & `labelPrintedAt` |
| POST | `/api/checker/printed` | `{itemIds}` tandai label sudah dicetak |

**Tablet pelanggan** (tanpa login, dikenali dari token counter)

| Metode | Path | Keterangan |
|---|---|---|
| GET | `/api/display/:token/info` | `{counter, branch, cs}`; 404 bila tablet dilepas, akun CS nonaktif, atau counter dihapus (tablet kembali ke layar masuk) |
| POST | `/api/display/:token/survey` | `{sumber, kepemilikan, jumlah}` |
| POST | `/api/display/:token/approve` | Jual: `{setuju, kepemilikan, pernyataan, signature}` (surat kepemilikan). Beli: `{setuju, metode, pernyataan, signature}` (surat pembelian). Tidak jadi: `{setuju: false, alasanKode, catatan?}` |
| POST | `/api/display/:token/finalize` | `{metode:'transfer'|'tunai', bank?, norek?, bank2?, norek2?, signature(PNG dataURL), setuju}` (TTD BAST; `bank2`/`norek2` wajib bila CS membagi dana ke dua rekening) |
| POST | `/api/display/:token/rating` | `{rating 1–5, comment}` |
| POST | `/api/display/:token/receipt` | Beli LM: `{signature, konfirmasi}` — TTD serah terima, tahap akhir (jual tidak memakai tanda terima) |

File (foto, PDF, tanda tangan) disajikan di `/files/<path>`.

**API CRM (untuk tim lain, read-only, kunci API)**

Tim CRM menarik data pelanggan & kunjungan lewat `/api/crm/v1/*` dengan `Authorization: Bearer re_crm_…`.
Kunci dibuat/dicabut admin pusat (superadmin) di **Pengaturan → Integrasi CRM · kunci API** (disimpan sebagai hash; setiap akses
dicatat di `api_access_log`). Panduan lengkap untuk tim CRM: **[docs/CRM-API.md](docs/CRM-API.md)** ·
spesifikasi OpenAPI: `apps/server/crm-api/openapi.yaml` (juga di `/api/crm/v1/openapi.yaml`).

| Metode | Path | Keterangan |
|---|---|---|
| GET | `/api/crm/v1/me` | Info kunci + jam server |
| GET | `/api/crm/v1/branches` | Daftar cabang |
| GET | `/api/crm/v1/customers` | Pelanggan + statistik; `updated_since`, `cursor`, `limit`, `nik`, `phone` |
| GET | `/api/crm/v1/customers/:nik` | Satu pelanggan; `?include=visits` |
| GET | `/api/crm/v1/queue-calls` | Data antrian: tiket yang dipanggil ke counter, waktu panggil/mulai/dilayani, status, petugas, kunjungan dan pelanggan yang dilayani; `branch`, `status`, `called_from/to`, `updated_since`, `cursor` |
| GET | `/api/crm/v1/google-reviews` | Status ulasan Google Maps per pelanggan (cabang, waktu, **foto bukti** `proof_url`); `reviewed`, `branch`, `updated_since`, `cursor` |
| GET | `/api/crm/v1/visits` | Kunjungan/transaksi lengkap; `updated_since`, `cursor`, `status`, `branch`, `customer_nik`, `created_from/to` |
| GET | `/api/crm/v1/visits/:id` | UUID atau nomor nota (`RE-2026-00012`) |
| GET/POST | `/api/admin/api-keys`, `/api/admin/api-keys/:id/revoke` | Kelola kunci (khusus superadmin) |

**Sumber cabang: CRM IONBIT, nanti CRM NEW. Sumber CS: data karyawan REI**

Kebalikan dari API di atas: server ini menarik cabang dari `CRM_API_URL` saat menyala dan tiap 30 menit
(`apps/server/src/crmsource.ts`). Saat ini sumbernya CRM IONBIT. Sejak 10 Desember 2026 akun CS mengikuti data karyawan REI
(lihat *CS dan Head Store dari data karyawan REI*); dengan `CS_SUMBER=crm` CS kembali diambil dari CRM. Setelah semua data lama tersalin ke CRM NEW:

1. Pastikan syarat dan format di [docs/CRM-API.md](docs/CRM-API.md) bagian 5.5 terpenuhi, terutama **ID lama cabang dan CS tetap sama**.
2. Di luar jam buka toko, ganti `CRM_API_URL` dan `CRM_API_KEY` di panel deploy, lalu deploy ulang.
3. Cek log `[crm] sumber …` dan kartu *Cabang & CS dari CRM* di Pengaturan. Banyak CS baru atau nonaktif berarti ID-nya berbeda:
   kembalikan nilai lama dan deploy ulang.

`apps/server/.env` di komputer pengembang bisa menunjuk ke database produksi. Jangan mencoba sumber baru dengan `.env` itu.

**Pengaman penonaktifan massal.** Sinkron dibatalkan seluruhnya, termasuk perubahan cabang, bila akan menonaktifkan lebih dari 10 CS
atau 10% CS aktif sekaligus (mana yang lebih besar), atau bila CRM mengembalikan 0 CS. Pengaman ini dibuat setelah 5 Desember 2026:
`CRM_API_URL` produksi menunjuk ke CRM IONBIT dev yang hanya berisi 4 akun tes, sehingga 1.352 CS tidak bisa login. Sinkron yang
ditahan tercatat di audit log (`crm.sync_ditahan`) dan tampil di kartu *Cabang & CS dari CRM*. Bila penonaktifan itu memang benar,
admin pusat menekan **Paksa sinkron** di kartu itu (audit `crm.sync_paksa`).

**Data cabang: API-REI**

CRM menentukan cabang mana yang ada, ID CRM-nya, kota, dan CS-nya. Nama, alamat, telepon, jam buka, dan tautan peta cabang diambil
dari API-REI (`REI_API_KEY`, `apps/server/src/reisource.ts`) saat server menyala dan tiap 6 jam, karena data REI yang paling akurat.
Setelah cabang tertaut ke REI (`branches.rei_branch_id`), sinkron CRM tidak lagi mengubah nama, alamat, dan telepon.

- Kota, provinsi, kecamatan, dan koordinat dari REI **belum dipakai**: per 5 Desember 2026 data itu bergeser ke toko lain untuk
  sekitar 80 dari 135 cabang (misalnya Makassar tercatat di Kota Ambon). Pakai setelah tim REI memperbaikinya.

- Tautan dibuat otomatis bila nama dan nomor telepon cocok, atau salah satunya cocok tanpa ada yang bertentangan. Pembandingnya
  nama, telepon, dan alamat **outlet CRM** cabang itu (`crm_outlets`), bukan nama cabang sendiri (yang sudah berasal dari REI).
- **Nomor ID di REI bisa bergeser.** Pada Desember 2026 ID sekitar separuh toko bergeser satu, sehingga 67 cabang menampilkan nama
  dan alamat toko lain (kode GRESIK bernama "Sidoarjo", MAKASSAR bernama "Lombok"); Head Store ikut dipasangkan ke cabang yang salah.
  Kini tiap tautan menyimpan judul REI-nya (`branches.rei_title`): bila judul pada ID itu berubah, tautan pindah ke ID yang memakai
  judul itu, atau dilepas bila judulnya hilang. Tautan lama tanpa judul diperiksa sekali terhadap outlet CRM-nya. Cabang yang tautannya
  dilepas kembali memakai nama, alamat, dan telepon CRM, dan bisa ditautkan admin pusat.
- Enam pasangan yang nama atau teleponnya berbeda antara CRM dan REI sudah ditetapkan di kode (`PASANGAN_AWAL`, berdasarkan judul REI), misalnya BINJAI ← "Medan - Binjai". Mall Ambassador tercatat dua kali di CRM IONBIT: outlet 33 (KUNINGAN-MALL-AMBASSADOR, tempat CS-nya) dipakai, outlet 28 dilewati sinkron (`GANDA` di `crmmatch.ts`).
- Admin pusat memperbaiki atau mengisi tautan di Pengaturan → *Data cabang dari API-REI*. Pilihan admin tidak diubah lagi oleh sinkron
  (kecuali judulnya pindah ID atau hilang di REI).
- Bila REI mengirim data kurang dari `pagination.total`, sinkron dibatalkan dan data cabang tidak diubah.

**CS dan Head Store dari data karyawan REI**

Karyawan berjabatan (`kategori_jabatan`) **Head Store** atau **Vice Head** di Dashboard API Karyawan REI
(`KARYAWAN_API_KEY`, `apps/server/src/karyawansource.ts`, `GET /api/v1/employees`, header `X-API-Key`) mendapat akun
`headstore` pribadi di cabangnya, saat server menyala (setelah sinkron CRM dan REI) dan tiap 6 jam. Username = NIP huruf kecil
(`ema.0223004`); PIN dibuat admin pusat lewat *Buat akun / PIN Head Store* (CSV diunduh sekali) atau di menu **Akun**.

**Peran akun mengikuti data karyawan** (`peranKaryawan` di `apps/server/src/karyawancs.ts`):

| Data karyawan | Akun |
|---|---|
| `kategori_jabatan` Head Store / Vice Head | `headstore` di cabangnya |
| `sub_divisi` Frontliner (selain di atas) | `cs` di cabangnya |
| Cabang *Finance*, `sub_divisi` Finance / Admin Finance (Finence) / Staf(f) Finance, serta Manager / Manager Assistant Finance | `finance` di PST (grup diatur admin pusat) |
| `sub_divisi` Admin Checker / Pengecekan Emas | `checker` di PST |
| Lainnya (akuntan, audit, security, …) | tanpa akun |

- Orang yang pindah peran memakai akun yang sama dengan peran baru (CS → Finance, CS → Head Store); yang tidak lagi punya peran
  (mis. bukan Frontliner lagi) → nonaktif. Admin pusat dan admin cabang tetap akun aplikasi; akun umum `finance1`…, `checker1`…
  tidak diubah sinkron.
- Akun CS lama dari CRM tetap dipakai (username, PIN, riwayat) bila cocok dengan karyawan: dipasangkan ke NIP lewat nama, bertahap:
  cabang sama dan nama sama → nama sama di cabang lain → cabang sama dan semua kata nama yang lebih pendek ada di nama yang lain
  (minimal dua kata). Akun CRM yang tidak cocok dengan siapa pun **dinonaktifkan** (bukan CS menurut data karyawan).
- Karyawan tanpa akun mendapat akun baru (username = NIP, tanpa PIN; PIN dibuat di menu **Akun** atau `akun-monitor-cs --buat-pin`).

**Menu Akun (admin pusat)**: semua akun langsung dari database, per peran, dengan cari dan status. PIN tidak bisa dilihat
(tersimpan teracak); *Reset PIN* / *Buat PIN* membuat PIN baru yang tampil sekali.

**Daftar akun petugas untuk dibagikan (`akun-monitor-cs.html`)**: halaman terkunci kata sandi yang dibuat langsung dari
database (`scripts/akun-monitor-cs.mjs`, `DATABASE_URL` dari environment atau `apps/server/.env`), tanpa CSV:

```bash
node scripts/akun-monitor-cs.mjs     # macOS menanyakan kata sandi di jendela; atau isi AKUN_PASSWORD
```

- Isi: semua akun CS, Head Store, finance, checker, dan admin pusat yang aktif (bukan demo) dengan cabang, nama, NIP, dan username saat ini.
- PIN tersimpan teracak di database, jadi PIN hanya tampil bila diketahui (dari halaman sebelumnya atau `akun-*.csv`) dan masih
  membuka akunnya. Selain itu tertulis *belum ada PIN* (jalankan dengan `--buat-pin`: PIN acak ditulis ke database, hanya untuk
  akun yang masih tanpa PIN) atau *diatur admin* (reset di menu Akun).
- Kata sandi harus membuka halaman yang ada; `--ganti-sandi` untuk kata sandi baru. File ini diabaikan git.

- **Cabang mengikuti data karyawan, termasuk namanya.** Satu cabang untuk tiap nama cabang di data karyawan; nama berbeda berarti
  cabang berbeda ("Padang" dan "Padangsidimpuan", "Makassar" dan "Makasar"). Nama yang sudah tertaut tetap memakai cabangnya (kode,
  counter, riwayat); tautan pertama dibuat otomatis bila semua katanya ada di tepat satu nama cabang, atau lewat `CABANG_AWAL`.
- Nama tanpa cabang → **cabang baru** (kode dari nama, *Counter 1*); CRM menautkannya nanti bila outletnya muncul.
- Satu cabang hanya untuk satu nama. Bila beberapa nama menunjuk cabang yang sama, yang dipertahankan: pilihan admin, lalu nama yang
  semua katanya ada di nama cabang, lalu yang paling banyak kata samanya dengan nama dan kode cabang. Nama lain mendapat cabang sendiri.
- Nama cabang di aplikasi = nama di data karyawan (`branches.nama_karyawan`); sinkron CRM dan REI tidak mengubahnya lagi. Alamat,
  telepon, dan jam buka tetap dari REI.
- Admin pusat bisa menautkan nama ke cabang lain di Pengaturan → *Head Store dari data karyawan REI*; pilihan admin tidak diubah
  sinkron (dikosongkan = bukan toko).
- Orang yang tidak lagi Head Store / Vice Head (dan bukan Frontliner), atau hilang dari data karyawan: akunnya dinonaktifkan
  (riwayat tetap). Selama nama cabangnya belum dikenali, akunnya dibiarkan.
- Selama cabang punya akun pribadi yang aktif, akun umum `headstore.<kode>` cabang itu nonaktif; aktif lagi bila tidak ada.
- Pengaman: data kurang dari `total`, tanpa Head Store atau tanpa CS sama sekali, atau akan menonaktifkan lebih dari 10 / 10% akun pribadi
  sekaligus → tidak ada yang diubah (yang terakhir bisa dipaksa admin pusat).

**API mesin antrian (untuk tim lain, kunci `ANTRIAN_API_KEY`)**

Saat CS menekan *Tutup & pelanggan berikutnya*, server mengirim `service.finished` ke `ANTRIAN_WEBHOOK_URL`, supaya
mesin antrian memanggil nomor berikutnya (`call_next: true`). Bila CS membuka pelanggan baru tanpa menutup yang lama,
`service.finished` dikirim dengan `call_next: false`. Tanpa data pelanggan; akun demo tidak mengirim. Panduan lengkap untuk tim
mesin antrian: **[docs/ANTRIAN-API.md](docs/ANTRIAN-API.md)** · kode: `apps/server/src/antrian.ts`.

| Metode | Path | Keterangan |
|---|---|---|
| GET | `/api/antrian/v1/counters` | Counter dan keadaannya (`available` / `serving`); `?branch=KODE` |
| GET | `/api/antrian/v1/events` | Event setelah `after`, beserta status kirim webhook; `branch`, `limit` |
| POST | `/api/antrian/v1/test` | Event contoh (`test: true`) untuk satu `counter_id` |
| POST | `/api/antrian/v1/calls` | Mesin antrian memanggil `ticket` ke counter (`counter_id`, atau `branch`/`crm_outlet_id` + `counter`): tampil di konsol CS |
| DELETE | `/api/antrian/v1/calls/:id` | Batalkan panggilan yang masih menunggu |

Nomor yang dipanggil tampil di konsol CS counter itu (strip **Antrian dipanggil**, dengan bunyi) sampai CS membuka transaksi,
lalu ikut di `service.ticket`. Bila mesin antrian belum tersambung, CS mengetik nomor antrian pelanggan di kolom
*No. antrian* lalu menekan **Catat** atau Enter (`POST /api/counters/:cid/antrian`).

## 13. Protokol WebSocket

| Endpoint | Klien | Autentikasi |
|---|---|---|
| `/ws/agent` | Edge | header `x-agent-token` |
| `/ws/staff?token=…&counter=…` | Konsol CS | token sesi petugas |
| `/ws/display?token=…` | Tablet pelanggan | token tampilan counter |
| `/ws/devicecam?token=…&counter=…` | Kamera perangkat di browser (`/admin/kamera`) | token sesi petugas |

| Pesan | Arah | Isi |
|---|---|---|
| `frame` | edge → server → klien | `{cam, data}` gambar JPEG base64 |
| `active` | server → edge | `{on}` nyalakan/matikan kamera |
| `tx` | server → klien | Seluruh transaksi aktif (atau `null`) |
| `scale` | server → klien | `{reading:{value, stable, at}, weighing}` |
| `agent` | server → klien | `{online}` status edge counter |
| `xrf_processing` | server → klien | `{itemId, phase, on}` PDF sedang dibaca |
| `scale_device` | edge → server | Berat dari timbangan RS232 |
| `scale_live` | server → klien | Berat RS232 terkini (di bingkai kamera timbangan) |
| `air_device` | edge → server | `{reading:{densitas, kadar, karat, beratUdara, beratAir, alat, raw}}` satu pengukuran timbangan air |
| `air_live` | server → klien | Pengukuran timbangan air terakhir counter itu |
| `edge_status` / `edge_config` / `edge_test` / `edge_restart` | edge ↔ server | Panel `/edge` (status tiap 5 dtk, pengaturan termasuk `scale` & `airScale`) |

## 14. Database

Skema dikelola dengan **migrasi bernomor** di `apps/server/sql/migrations/` (`apps/server/src/migrate.ts`). Saat server menyala, migrasi yang belum pernah dijalankan di database itu diterapkan berurutan, masing-masing sekali, lalu dicatat di tabel `schema_migrations` (versi, nama berkas, checksum, waktu). Proses yang menyala bersamaan (cluster/replika) antre di kunci advisory, jadi hanya satu yang menerapkan.

- `0001_baseline.sql` = `schema.sql` lama sampai v49. Isinya idempoten: di database yang sudah memakai skema itu, baseline tidak mengubah apa pun dan hanya dicatat.
- **Menambah perubahan skema:** buat berkas baru dengan nomor berikutnya, misalnya `0002_branch_sumber.sql` (4 digit, huruf kecil, `_`). Jangan mengubah berkas yang sudah diterapkan; server akan melaporkannya di log dan tidak menjalankannya ulang.
- Tiap berkas berjalan dalam satu transaksi bersama catatannya: kalau gagal, tidak ada yang berubah dan dicoba lagi saat server menyala berikutnya. Karena itu jangan pakai perintah yang tidak boleh di dalam transaksi (misalnya `CREATE INDEX CONCURRENTLY`).
- Pembaruan data sekali jalan ditulis di migrasi juga (tidak perlu lagi penjaga `migrasi_sekali`).
- Versi lama aplikasi yang masih berjalan pada database yang sama mengabaikan `schema_migrations` dan tetap menjalankan `schema.sql` miliknya; karena baseline idempoten, keduanya tidak bertabrakan. Migrasi baru (0002 dst.) harus tetap aman untuk versi lama selama masa peralihan (tambah kolom/tabel, jangan hapus atau ganti nama dulu).

| Tabel | Isi |
|---|---|
| `branches` | Cabang, alamat, harga emas murni per gram |
| `counters` | Counter per cabang, `display_token` (tablet), `agent_token` (edge), transaksi aktif |
| `staff` | Petugas, peran (`cs`/`admin`/`superadmin`/`finance`/`checker`), hash PIN, `demo` |
| `tablets` | Tablet pelanggan milik akun CS: `token`, `staff_id` (unik), `counter_id` (unik), waktu pasang |
| `transactions` | Nomor `RE/<tahun>/<urut>`, tahap, status, data pelanggan, survei, harga terkunci, rekening, tanda tangan, total |
| `items` | Item per transaksi; berat, sumber berat, foto timbangan, non-emas, foto, **hasil timbangan air** (`awal_air`/`val_air`, daftar JSON), **pengukuran pilihan untuk harga** (`awal_acuan`/`val_acuan`), `label_printed_at` — untuk fase awal & validasi |
| `beli_items` | Beli Emas: satu baris per keping — jenis emas, SKU (kosong = brand lain), nama, berat, harga, **nomor seri** (unik bila `aktif`) |
| `harga_api` / `harga_jual_api` | Salinan terakhir harga beli (api-harga) / harga jual LM (Google Sheet) |
| `documents` | Surat bertanda tangan: `kepemilikan` (SKK), `persetujuan` (SPT), `pembelian` (SPB) + hash isi |
| `xrf_measurements` | Satu baris per titik uji: Au, semua unsur (JSON), metode, waktu, PDF asli, status dibatalkan |
| `meterai` | Antrean & hasil e-meterai per surat kepemilikan (status, external_id, PDF bermeterai) |
| `antrian_event` | Status layanan untuk mesin antrian dan status kirimnya (dihapus setelah 30 hari) |
| `audit_log` | Setiap aksi yang memengaruhi uang/berat/kadar, beserta pelaku dan datanya |
| `idv_checks` | Riwayat setiap panggilan verifikasi Dukcapil (hasil, nomor referensi, alasan tolak) |
| `customers` | Data pelanggan per NIK: nama, tgl lahir, HP, status & referensi verifikasi, jumlah transaksi |

Kolom tambahan di `transactions`: `ktp_path` (privat), `idv`, `rating`, `rating_comment`,
`paid_proof_path` (bukti transfer), `receipt_signature_path` (TTD tanda terima), `received_at`, `wa_sent_at`,
`jenis`, `harga_tabel`, `harga_jual` (beli), `pembayaran` (`{metode: tunai|transfer, diterima?}`), `demo`,
`paid_by` / `paid_by_nama` (petugas yang mencatat pembayaran), `cs_ttd_path` / `cs_ttd_nama` / `cs_ttd_at` (TTD CS di nota),
`google_review_bukti_path` (foto bukti ulasan Google).
| `doc_sequences` | Penomoran transaksi per tahun |

Migrasi sesudah baseline:

| Berkas | Isi |
|---|---|
| `0002_bukti_ulasan.sql` | `transactions.google_review_bukti_path` |
| `0003_bongkar_perhiasan.sql` | `items.awal_bongkar` (jawaban pelanggan soal bongkar), `xrf_measurements.setelah_bongkar` (titik XRF 2) |
| `0004_pelanggan_ionbit.sql` | `customers.ionbit_id`, `customers.google_review_sudah` |
| `0005_edge_headstore.sql` | `edge_logins.id`, `edge_logins.counter_id` (counter edge akun Head Store) |
| `0006_meterai_saksi.sql` | `meterai.saksi_di_pdf` (PDF bermeterai memuat TTD petugas) |
| `0007_antrian_crm.sql` | Panggilan antrian untuk API CRM `/queue-calls` |
| `0008_kunjungan_ionbit.sql` | `ionbit_kunjungan` (kunjungan nasabah dari transaksi CRM IONBIT) dan `ionbit_tarik` (status penarikan) |
| `0009_rekonsiliasi_bank.sql` | `bank_impor`, `bank_mutasi` (mutasi rekening perusahaan dan pencocokannya) |
| `0010_grup_finance_pegang.sql` | Grup finance A (EMA)–I + `finance_grup.jam`, cabangnya (dari kode); `transactions.fin_pegang_by/_nama/_at` |
| `0011_revisi_transaksi.sql` | `transactions.revisi_ke/_dari/_alasan/_oleh/_at/_n/_ubah` |
| `0012_chat.sql` | `chat_pesan` (ruang per transaksi / per cabang), `chat_baca` (terakhir dibaca per petugas) |
| … | daftar lengkap di `apps/server/sql/migrations/` |
| `0034_harga_manual.sql` | `harga_manual` (harga store yang diubah CS / Head Store, bersama harga pusat saat diubah) |
| `0035_air_lewat.sql` | `items.awal_air_lewat`, `items.val_air_lewat` (timbangan air dilewati: alasan, oleh, waktu) |
| `0036_po_beli.sql` | `transactions.po`, `po_estimasi`, `po_dipesan_at`, `po_tiba_at/_nama`, `po_ambil_at/_nama` (PO beli LM) |
| `0037_biaya_transfer.sql` | `transactions.biaya_transfer` (biaya admin bank Rp6.500 untuk transfer selain BCA di bawah Rp20 juta) |
| `0038_meterai_kertas.sql` | `transactions.meterai_kertas` (surat kepemilikan di kertas dengan meterai tempel, bukan e-meterai) |
| `0039_lm_merek.sql` | `items.lm_merek`, `lm_kondisi`, `lm_serial` (logam mulia di Jual: merek, kondisi, nomor seri LM Raja Emas) |
| `0040_tahap_tablet.sql` | `transactions.tahap_tablet` (tahap cek yang dibuka CS: item, fase, tahap; diikuti tablet pelanggan) |
| `0041_pengaturan.sql` | Tabel `pengaturan` (sakelar yang diubah admin pusat di aplikasi: `emeterai_aktif`) |
| `0042_buyback_lm.sql` | `transactions.buyback_lm` (pembeda Jual: `true` = Buyback LM, hanya item logam mulia; `false` = Jual Perhiasan, tanpa logam mulia; kosong = jenis lain dan transaksi jual lama). `jenis` keduanya tetap `jual` |
| `0043_antrian_buyback_lm.sql` | `antrian_panggilan.buyback_lm` (tiket antrian: Buyback LM atau Jual Perhiasan) |

Status transaksi jual: `aktif` → `menunggu_validasi` (Head Store) → `menunggu_pembayaran` → `lunas`, atau `batal`.
Revisi mengembalikan `menunggu_pembayaran` ke `menunggu_validasi` selama belum dibayar.

## 15. Struktur folder

```
apps/
  server/          API Fastify, realtime, pembaca PDF XRF & timbangan, skema SQL, seed
    data/cabang-rajaemas.json   132 outlet Raja Emas (untuk `seed:cabang`)
    crm-api/                    Spesifikasi OpenAPI API CRM
  web/             Vite + React
    src/pages/admin/     Login, Konsol (+ Beli, AirScale), Riwayat, Pengaturan, Kamera, Edge, Finance, Checker
    src/pages/customer/  Tablet (+ TabletBeli), TabletMasuk (login CS & pilih counter), Laporan, Nota, Dokumen, Home
  agent/           Edge Node.js + ffmpeg (laptop / mini PC / SBC): kamera, XRF, timbangan & timbangan air RS232
  edge-android/    Edge Android (Kotlin) untuk tablet kamera/XRF
  customer-android/ Aplikasi Android tablet pelanggan (Capacitor)
  edge-linux-app/  Aplikasi edge Linux native (Tauri) + paket .deb (layanan edge + Node.js)
design/figma/      Layar aplikasi dalam SVG untuk Figma
docs/              Dokumentasi API CRM dan API mesin antrian
packages/
  shared/          Tipe & rumus bersama (harga, karat, format)
```

## 16. Jaringan & bandwidth

Perkiraan per counter **saat melayani pelanggan** (1 fps, lebar 960 px):

| Jalur | Perkiraan |
|---|---|
| Kamera → edge (LAN) | ±1–2 Mbps per kamera (`stream1`); tidak keluar ke internet |
| Edge → server (upload cabang) | ±15–35 KB/detik per kamera (JPEG binary, edge Linux 1.7.7+; edge lama dan Android: base64, ±⅓ lebih besar) → ±0,4–0,8 Mbps untuk 3 kamera |
| Server → konsol CS + tablet | ±2× angka di atas (dua penonton) |

**Gambar per detik** diatur per counter di `/edge` → *Atur* (atau di aplikasi edge): 0,5 – **5** (sejak
27 Des 2026; sebelumnya sampai 20). Pratinjau di loket cukup 2–5 gambar/detik. Server sendiri hanya mengambil
paling banyak `FRAME_MAX_FPS` (bawaan 5) gambar per detik per kamera dan membuang sisanya, jadi edge yang masih
diatur 10–20 tidak lagi membebani server, hanya upload cabangnya sendiri sampai edge diperbarui ke 1.7.7. Lebar gambar
paling besar 1280 px (foto bukti memang disimpan paling lebar 1280 px). Kebutuhan internet naik sebanding.
Hasil ukur di komputer lokal dengan kamera tiruan (4 kamera, lebar 960 px, gambar penuh detail, sebelum binary):

| Gambar/detik | Upload cabang (4 kamera) | Server → tiap layar yang terbuka |
|---|---|---|
| 1 | ±1,7 Mbps | ±1,7 Mbps |
| 5 | ±8 Mbps | ±8 Mbps |

Bila internet atau layar tidak sanggup, gambar dilewati (bukan diantre), jadi jumlahnya turun sendiri dan yang
tampil tetap gambar terbaru. Kamera yang aslinya 15 gambar/detik tidak menjadi lebih lancar di angka 20.

Di luar transaksi, gambar kamera tidak dikirim sama sekali. Untuk 120 cabang yang melayani
bersamaan, server perlu ±60–120 Mbps masuk dan ±2× keluar (perkiraan kasar; ukur saat uji coba).

### 16.1 Frame kamera di antara proses server (Redis)

Dengan beberapa pod × `CLUSTER_WORKERS`, edge counter tersambung ke satu proses, sedangkan konsol CS dan tablet
bisa di proses lain. Sejak 27 Des 2026:

- **Channel per counter.** Gambar tidak lagi lewat channel bersama `mcs:room` (dulu setiap gambar sampai ke
  semua proses: fan-out ±14× pada 21–23 Des, Redis keluar sampai 92 MiB/detik). Tiap counter punya channel
  binary `mcs:frame:<counterId>`, dan proses hanya berlangganan selama memegang layar counter itu
  (lepas 5 detik setelah layar terakhir ditutup).
- **Tidak ada yang menonton, tidak disiarkan.** Proses yang memegang edge berhenti mengirim gambar counter
  ke Redis selama tidak ada proses lain yang berlangganan (dicek dari hasil `PUBLISH`, dibangunkan lagi
  saat ada layar baru).
- **Binary.** Edge Linux 1.7.7+ mengirim gambar sebagai pesan binary (bukan base64 di JSON) setelah server
  memberi tanda `frameBiner` di `edge_assign`; antar-proses dan ke layar juga binary.
- **Foto bukti & AI dari proses mana pun: snapshot hanya saat diminta.** Proses yang memegang edge menyimpan
  gambar terbaru tiap kamera di memori saja. Proses lain yang butuh gambar (foto baki/timbangan/timbangan air,
  foto KTP dari kamera, area layar timbangan, pembacaan AI) memakai gambarnya sendiri bila ada; kalau tidak, ia
  mengirim `snap_req` di channel `mcs:room`, lalu pemegang edge menulis **satu** gambar terbaru kamera itu ke Redis
  (`mcs:snap:<counterId>:<kamera>`, berlaku 20 detik) dan menjawab `snap_ok`. Tunggu paling lama 1,5 detik;
  snapshot yang umurnya ≤ 1,5 detik dipakai langsung tanpa meminta lagi, dan beberapa permintaan untuk kamera yang
  sama sekaligus memakai satu permintaan. Tidak ada gambar ≤ batas umur (edge mati/kamera tidak mengirim):
  pesan error yang sama seperti sebelumnya, dan CS mengunggah foto. Gambar yang diminta lalu disimpan ke storage dan
  dicatat di database persis seperti sebelumnya. Foto timbangan air saat hasil alat masuk tetap disimpan di
  `mcs:airfoto:<counterId>` (6 jam), sekali per pengukuran.
  - Sebelum 29 Des 2026 setiap gambar setiap kamera ditulis ke Redis sekitar sekali per detik walaupun tidak ada yang
    memakainya: ±75% atau lebih trafik masuk Redis per counter aktif di mode H.264.
  - `FRAME_SNAPSHOT=berkala` mengembalikan cara lama. Setelah proses mulai, snapshot berkala tetap ditulis selama
    `FRAME_SNAPSHOT_PERALIHAN_DETIK` (bawaan 600), agar server versi lama yang masih berjalan saat rolling deploy (hanya
    membaca kunci, tidak meminta) tetap mendapat foto bukti. Server baru juga membaca snapshot berkala server lama.
  - Metrik: `mcs_frame_snapshot_requests_total` (diminta proses ini), `mcs_frame_snapshot_answered_total` (ditulis
    proses ini sebagai pemegang edge), `mcs_frame_snapshot_timeouts_total` (tidak dijawab dalam 1,5 detik),
    `mcs_frame_snapshot_bytes_total` (byte yang ditulis).
- Saat rolling deploy, server lama dan baru sempat berjalan bersama: gambar dari edge di server lama tetap
  tampil di layar server baru, tetapi gambar dari edge di server baru tidak sampai ke layar di server lama
  sampai semua pod baru.

Hasil ukur lokal (3 proses server + Redis, 3 counter × 4 kamera, edge 10 gambar/detik, 60 KB per gambar,
30 detik; di produksi kelipatan versi lama mengikuti jumlah proses, 18 pada 21–23 Des):

| | Sebelum | Sesudah |
|---|---|---|
| Tanpa layar yang menonton: Redis keluar | 13,9 MiB/dtk (3×) | 0 (masuk 0,8 MiB/dtk: snapshot) |
| Tanpa layar: CPU 3 proses | 6 detik-CPU | 1 detik-CPU |
| Semua layar di proses lain (terburuk): Redis keluar | 27,5 MiB/dtk (3×) | 6,9 MiB/dtk (hanya 2 proses yang punya layar) |
| Gambar per detik per kamera di layar | 10 | 5 |
| Jeda edge → layar (p50 / p95) | 7 / 12 ms | 7 / 13 ms |

**Metrik (DevOps).** `GET /metrics` (format Prometheus) aktif bila `METRICS_TOKEN` diisi, dengan header
`Authorization: Bearer <METRICS_TOKEN>`. Per proses (label `proses`) dan per counter (label `counter`):
`mcs_frame_published_total`, `mcs_frame_published_bytes_total`, `mcs_frame_received_total`,
`mcs_frame_received_bytes_total`, `mcs_frame_skipped_no_viewer_total`, `mcs_frame_skipped_fps_total`,
`mcs_frame_snapshot_bytes_total`, `mcs_frame_snapshot_requests_total`, `mcs_frame_snapshot_answered_total`,
`mcs_frame_snapshot_timeouts_total`, `mcs_frame_subscribed`. Satu scrape mengenai satu worker; jumlahkan per pod.
Di Redis: `PUBSUB NUMSUB mcs:frame:<counterId>` dan `PUBSUB CHANNELS 'mcs:frame:*'`.

**Dua shard frame.** `FRAME_REDIS_URLS=redis://frame-0:6379,redis://frame-1:6379` memindahkan `mcs:frame:*`, `mcs:snap:*`,
dan `mcs:airfoto:*` ke Redis tersendiri. Sesi, cache, dan `mcs:room` tetap di `REDIS_URL`. Shard = SHA-1 `counterId` modulo
jumlah URL, jadi urutan daftar tidak boleh berbeda antar-proses. Satu URL atau kosong tetap jalan (dev, rollback). Metrik:
label `shard` di `mcs_frame_*`, serta `mcs_frame_shard_{out_bytes,publish,receivers,lost}_total` dan
`mcs_frame_backplane_down`. Saat rolling deploy yang menyalakan shard, layar di pod lama tidak menerima gambar dari edge di
pod baru sampai semua pod baru.

Hasil ukur lokal (2 proses, 2 shard, 24 counter × 4 kamera × 5 gambar/detik × 100 KB = ±2 MiB/dtk per counter, 2 layar):

| | Sampai (counter terendah) | p95 |
|---|---|---|
| Kedua shard hidup | 98,7–100% (96,8%) | 17 ms |
| Shard 0 mati: counter shard 1 | 100% (100%) | 8 ms |
| Shard 0 mati: counter shard 0 | 50% (hanya layar yang satu proses dengan edge) | 5 ms |
| Shard 0 hidup lagi | 98,7–99,4% (97,5%) | 17 ms |

**Uji beban di staging** sebelum menambah cabang (jangan ke produksi: skrip memakai token edge counter):

```bash
# counters.csv: satu baris per counter, <agent_token>,<display_token>[,<kelompok, mis. shard>]
node apps/server/scripts/loadtest-frames.mjs --servers https://staging.../ --tokens counters.csv \
  --cams 4 --fps 5 --kb 60 --viewers 2 --seconds 120 --redis redis://...
```

Skrip melaporkan gambar terkirim dan sampai, jeda p50/p95 ke layar, serta byte masuk/keluar Redis dan
fan-out. Pakai minimal 20 counter, lalu lihat CPU pod dan HPA selama berjalan. `--json` meniru edge lama.

### 16.2 Video H.265/H.264 (WebRTC)

Edge Linux 1.8.1+ di papan dengan encoder hardware mengirim **H.265 lebih dulu**, H.264 sebagai cadangan; server
meneruskannya sebagai WebRTC tanpa decode atau encode ulang. Jalurnya dipilih dari node perangkat papan, dicoba
encode sungguhan lebih dulu, tanpa encoder software:

- **Allwinner Cedar VE** (Orange Pi 4 Pro / A733): ada `/dev/cedar_dev` (atau `/dev/cedar_dev_ve2`) → GStreamer
  `omxh265videoenc` (H.265) dan `omxh264videoenc` (H.264), OpenMAX/cedarc dari image papan;
  `target-bitrate`/`control-rate=constant`/`interval-intraframes` hanya bila element di papan itu memang punya
  properti tersebut.
- **Rockchip MPP**: ada `/dev/mpp_service` → GStreamer `mpph264enc`, atau ffmpeg `h264_rkmpp` bila GStreamer gagal
  (H.264 saja).

**Pilihan codec per penonton.** Offer browser menentukan: ada H265 di offer (Chrome 136+/Safari 18+ dengan HEVC
hardware; Firefox tidak punya HEVC WebRTC) dan edge bisa H.265 → stream H.265 (`H265_KBPS`, bawaan 65% dari
`H264_KBPS`); selain itu H.264; tanpa keduanya layar tetap JPEG/WebP. Satu encode per kamera: penonton pertama
memilih codec stream, penonton berikutnya harus menawarkan codec yang sama atau tetap JPEG selama stream jalan.
`H265_STREAM=off` mematikan H.265 saja (kembali H.264).

Paket `.deb` menarik `gstreamer1.0-tools`, `-plugins-base`, `-plugins-bad` (`y4mdec`, `h264parse`/`h265parse`, `videoconvert`);
element encoder vendor berasal dari image papan. Bawaannya mati (`H264_STREAM=off`); nyalakan dulu `pilot` dengan
`H264_PILOT`, atau `on` untuk semua cabang.

- **Kemampuan.** Saat tersambung edge mengirim `edge_capabilities` (`h265`, `encoderH265`, `h264`, `encoder`, `cams`, `camsH265`, `alasan`, `alasanH265`, `perangkat`:
  model, `cedar_dev`, `mpp_service`, element GStreamer). Server mencatatnya di log (`[video] edge_capabilities …`),
  mencatat sekali per alasan bila `kameraVideo` kosong, dan mencatat + menghitung offer yang ditolak
  (`mcs_webrtc_offer_rejected_total{kategori}`). Kedua codec `false` berarti kamera tetap JPEG/WebP (16.1/16.3), dengan
  alasan encodernya di log dan di halaman `/edge`.
- **Hanya saat ditonton.** Server mengirim `h264_start` (`codec`, lebar, fps, bitrate) untuk penonton pertama kamera itu dan
  `h264_stop` 3 detik setelah yang terakhir pergi. Tanpa penonton edge tidak meng-encode.
- **Foto bukti.** Di samping video edge tetap mengirim JPEG 1 gambar/detik; foto baki, timbangan, XRF, dan pembacaan angka
  memakai gambar itu seperti sebelumnya.
- **Kembali ke JPEG.** Bila WebRTC tidak tersambung dalam 12 detik, macet, atau encoder gagal, layar memakai JPEG dan mencoba
  lagi nanti (15 detik sampai 5 menit). Konsol menampilkan jalur yang dipakai (WebRTC/JPEG).
- **Jaringan.** WebRTC berakhir di pod yang memegang edge. Browser harus bisa mencapai pod itu lewat UDP
  (`WEBRTC_UDP_PORTS`, dibagi rata per worker; `WEBRTC_PUBLIC_IP` bila di belakang NAT). Ingress HTTP tidak meneruskan UDP. Bila
  port tidak bisa dibuka ke tiap pod, pasang TURN (coturn, `WEBRTC_TURN_URLS` + `WEBRTC_TURN_SECRET`), termasuk
  `turns:` 5349/TCP untuk jaringan cabang yang memblokir UDP.
- **Metrik.** `mcs_video_streams_active{codec}`, `mcs_video_received_bytes_total{codec}`, `mcs_h264_streams_active`, `mcs_h264_bitrate_bps`, `mcs_h264_received_bytes_total`, `mcs_webrtc_viewers`,
  `mcs_webrtc_signaling_failures_total`, `mcs_webrtc_offer_rejected_total`, `mcs_webrtc_ice_failures_total`,
  `mcs_webrtc_fallback_jpeg_total`.
- **Sumber daya papan (edge 1.8.2+).** Tiap 60 detik, terlepas dari stream, edge mengirim
  `{type: "edge_sumber_daya", edgeId: <hostname, mis. opi-5e4864>, version, sumber_daya}` dengan `load1/5/15`
  (`/proc/loadavg`), `cpu_persen` dan `cpu_per_core_persen` (selisih dua pembacaan `/proc/stat`, idle = idle + iowait;
  pembacaan pertama setelah start `null`), `ram_total_kb`, `ram_tersedia_kb`, `ram_pakai_persen`, `swap_total_kb`,
  `swap_bebas_kb` (`/proc/meminfo`), `suhu_c` (`/sys/class/thermal`, zona bertipe cpu/soc bila ada, selain itu zona
  pertama; tanpa file `null`), `uptime_detik`, `proses_rss_kb` (`VmRSS` proses edge). Field yang gagal dibaca `null`,
  heartbeat tetap terkirim. Server (`sumberdaya.ts`) memeriksa per field (field asing diabaikan, persen di luar 0–100 dan
  nilai di luar rentang jadi `null`), menulis satu baris `[edge] sumber_daya {"edge_id":…,"counter":…,"versi":…, …}`, dan
  pod yang memegang edge mengekspos `monitor_cs_edge_cpu_persen{edge_id}`, `monitor_cs_edge_load1{edge_id}`,
  `monitor_cs_edge_ram_pakai_persen{edge_id}`, `monitor_cs_edge_suhu_celsius{edge_id}` (tidak ada bila `null`); edge
  yang 3 menit tidak melapor hilang dari `/metrics`. Edge lama tanpa pesan ini tidak terpengaruh.
- **H.265 hanya bila uji encode lulus.** `h265=true` di `edge_capabilities` hanya bila element H.265 Cedar terdaftar
  **dan** encode uji 15 gambar lewat Cedar (`videotestsrc ! <element> ! h265parse`) berhasil; element terdaftar saja
  tidak cukup. Papan tanpa element itu tetap H.264, lalu JPEG/WebP. Edge 1.8.3 mencoba dua nama: `omxh265videoenc` dan
  `omxhevcvideoenc` (gst-omx Allwinner memakai nama *hevc*, mis. `omxhevcvideodec` di image A733), dan melaporkan semua
  element plugin omx di papan (`perangkat.gstOmxElemen`, di log server `gst_omx=[…]`). Bila daftar itu hanya berisi
  `omxh264videoenc`/`omxmjpegvideoenc` dan decoder, image papan tidak punya element encoder H.265. Periksa di papan
  dengan `gst-inspect-1.0 omx | grep -i enc` dan `rajaemas-edge cek-h264 /dev/video0` (H.265 lebih dulu).
- **Apakah pustaka Cedar papan bisa H.265 (edge 1.8.3).** Di papan dengan `/dev/cedar_dev`, edge membaca pustaka
  Allwinner BSP (`libvencoder`, `libvenc_*`, `libcdc_*`, `libOmxVenc`, `libOmxCore`, `libVE` di `/usr/lib`, …) dan
  `gstomx.conf`, hanya membaca. Log server memuat `cedar_lib_h265=ada|tidak` (ada nama encoder H.265/HEVC di pustaka),
  `cedar_lib=[…]`, `omx_encoder=[…]` (komponen encoder OpenMAX), dan `gstomx_conf=[…]` (komponen yang dijadikan element
  GStreamer). Cara membaca:
  - `cedar_lib_h265=tidak`: BSP ini tidak punya encoder H.265; tetap H.264 sampai Allwinner/Orange Pi merilis BSP baru.
  - `cedar_lib_h265=ada`, ada `OMX.…hevc`/`…h265` di `omx_encoder` tetapi tidak di `gstomx_conf`: encodernya ada, hanya
    belum terdaftar di gst-omx. Konfigurasi/element itu bisa dibawa paket `.deb` edge sehingga terpasang lewat OTA.
  - `cedar_lib_h265=ada` tanpa komponen OMX H.265: pustaka bisa H.265, tetapi perlu element GStreamer sendiri yang
    memanggil `libvencoder`, dibangun di workflow rilis lalu dibawa paket `.deb`.

**Periksa papan dulu.** `rajaemas-edge cek-h264` mencetak model, SoC, kernel, `/dev/cedar_dev`, `/dev/mpp_service`,
element encoder H.265/H.264, dan encoder yang dipakai; `rajaemas-edge cek-h264 /dev/video0` (saat loket kosong, H.265
lebih dulu; tambah `h264` di akhir untuk H.264) juga mengukur fps, bitrate, dan CPU. Bila element Cedar tidak ada di
image papan, edge melaporkan codec itu `false` dengan alasan tersebut —
perbaiki image/paket GStreamer vendor di papan, jangan pindahkan encode ke server atau CPU.

### 16.3 Gambar live WebP

Untuk papan tanpa encoder H.265/H.264 hardware yang bekerja (element Cedar/MPP tidak ada atau uji encode gagal). Edge Linux
1.8.0+ membuat WebP dengan
ffmpeg `libwebp` di CPU; server hanya meneruskannya. Bawaannya mati (`FRAME_WEBP=off`); mulai dari `pilot` dengan
`FRAME_WEBP_PILOT=<kode cabang atau id counter>`.

- **Hanya saat ditonton.** `webp_start` per kamera saat ada layar yang menampilkannya, `webp_stop` ±10 detik setelah yang
  terakhir pergi. Kamera yang bisa H.264 tidak memakai WebP.
- **Foto bukti, pembacaan angka, dan AI tetap JPEG.** JPEG turun ke 1 gambar/detik selama WebP berjalan. Layar yang belum
  dimuat ulang atau tidak mendukung WebP tetap mendapat JPEG dengan laju penuh.
- **Laju** mengikuti pengaturan fps edge, paling banyak `FRAME_MAX_FPS`. Mutu: `FRAME_WEBP_QUALITY` (bawaan 60).
- **Pengaman.** CPU papan di atas 85% selama 30 detik, atau encoder gagal: edge kembali ke JPEG. Karena CPU, WebP dicoba lagi
  30 menit kemudian. Alasan, bitrate, dan CPU tampil di panel `/edge`.
- **Metrik.** `mcs_frame_webp_total`, `mcs_frame_webp_bytes_total`.

Ukuran pada dua gambar contoh 960 px, SSIM setara: timbangan 48 → 22 KB, XRF 55 → 22 KB. Beban CPU di Orange Pi belum
diukur; periksa angka CPU di `/edge` pada satu counter pilot sebelum dinyalakan di cabang lain.

## 17. Keamanan & privasi

- **Data pribadi (UU PDP)**: NIK, nomor HP, rekening, dan tanda tangan disimpan untuk keperluan
  transaksi; tablet hanya menampilkan NIK yang disamarkan. Pelanggan menyetujui penyimpanan data
  di BAST.
- **PIN** di-hash dengan scrypt + salt. **Sesi** petugas ditandatangani HMAC-SHA256, berlaku 12 jam.
- **Link nota & laporan** memakai tanda HMAC sehingga tidak bisa ditebak dari ID lain.
- **Token edge** dikirim di header, bukan di URL.
- **Rahasia** (`.env`, `apps/agent/config.json`, `storage/`) tidak ikut git.
- Batas ukuran body: 2 MB umum, 20 MB upload PDF, 5 MB tanda tangan BAST.
- Catatan: file di `/files` saat ini bisa dibuka siapa pun yang tahu path-nya (nama acak).
  KTP dan surat bermeterai tidak bisa dibuka lewat `/files`. Bucket S3 sendiri privat: file hanya keluar lewat server.

## 18. Deploy ke produksi

### 18.1 Dengan Docker (disarankan)

Satu container berisi server **dan** halaman web: halaman, `/api`, `/ws`, dan `/files` dari satu
port. Edge (tablet Android / Orange Pi) tetap di cabang, tidak di container.

```bash
git clone https://github.com/syuhadahanif13/monitor-cs.git && cd monitor-cs
./deploy.sh              # menanyakan alamat publik, database, admin pertama → build → jalan → cek sehat
```

- **Database:** isi `DATABASE_URL` Postgres luar (mis. Layerbase), atau kosongkan saat ditanya →
  Postgres **bawaan** di Docker (`COMPOSE_PROFILES=local-db`, password dibuat otomatis).
  Tanpa terminal interaktif: `./deploy.sh --local-db`, lalu isi `.env` dan jalankan ulang.
- **Pertama kali jalan** pada database kosong, server otomatis membuat cabang, *Counter 1*, dan
  **admin pertama** dari `ADMIN_USERNAME` / `ADMIN_PASSWORD` (min. 8 karakter). Tidak ada login
  bawaan seperti `123456` di produksi. Pada database yang sudah berisi, langkah ini dilewati.
- Server menunggu database sampai ±2 menit saat start (mis. Postgres masih menyala, atau
  jaringan belum siap) dengan pesan jelas di log, tidak langsung mati.
- `APP_SECRET` dibuat acak otomatis. **Jangan diganti** setelah produksi.

| Perintah | Fungsi |
|---|---|
| `./deploy.sh` | pasang / deploy ulang setelah mengubah `.env` |
| `./deploy.sh update` | `git pull` lalu deploy ulang |
| `./deploy.sh logs` | log aplikasi |
| `./deploy.sh status` | status container + kesehatan |
| `./deploy.sh backup` | foto/KTP/PDF (+ database bawaan) ke `./backups/` |
| `./deploy.sh stop` | hentikan |

- **HTTPS wajib** di depan `APP_PORT` (default 8787). Set `APP_BIND=127.0.0.1` bila reverse
  proxy ada di server yang sama. Contoh Caddy:

  ```
  monitor-cs.rajaemas.cloud {
      reverse_proxy localhost:8787
  }
  ```

  Contoh Nginx (perhatikan header `Upgrade` untuk WebSocket):

  ```nginx
  location / {
      proxy_pass http://127.0.0.1:8787;
      proxy_http_version 1.1;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection "upgrade";
      proxy_set_header Host $host;
      client_max_body_size 25m;
  }
  ```

- **Panel deploy (ReiDevil, Coolify, Dokploy, …):** arahkan ke `Dockerfile` di root repo, port
  container `8787`, volume `/data`, dan isi variabel `.env.example` di pengaturan environment panel.

### 18.2 Tanpa Docker

```bash
npm ci
npm run build                   # build web ke apps/web/dist
npm -w apps/server run build    # server TypeScript → apps/server/dist (esbuild)
npm start                       # node apps/server/dist/index.js: web + API di PORT (default 8787)
```

Produksi menjalankan JavaScript hasil build (`apps/server/build.mjs`), bukan `tsx` yang menerjemahkan
TypeScript saat start. Modul berat (`exceljs`, `pdfkit`, `unpdf`, `qrcode`) baru dimuat saat pertama dipakai.
Image Docker melakukan build ini sendiri. `npm -w apps/server run start:ts` tetap ada untuk menjalankan sumber TS langsung.

Kalau halaman `/admin` atau `/tablet` memberi **404**, web belum dibuild atau server tidak menemukan
`apps/web/dist` (atur `WEB_DIST`). Jangan menyajikan folder `dist` lewat hosting statis biasa tanpa
fallback ke `index.html` — rute halaman bukan file sungguhan.

### 18.3 Daftar periksa

1. Isi `.env` produksi: `DATABASE_URL`, `APP_SECRET` baru, `PUBLIC_WEB_URL`, `AI_*`, `API_CO_ID_*`.
2. Pilih region database terdekat dengan Jakarta — tiap pembaruan transaksi menjalankan beberapa
   query; database jauh terasa lambat (±1–2 detik pada uji development).
3. Isi `S3_*` dengan bucket **privat**, dan tetap pasang volume di `/data`. Cara kerjanya:
   - Foto dikecilkan lebih dulu: emas, timbangan, dan alat XRF maksimal 1280 px, KTP 2000 px, bukti transfer 2400 px. Tanda tangan dan PDF tidak diubah.
   - Bila S3 putus, file disimpan dulu di `STORAGE_DIR` dan diunggah otomatis (dicoba tiap 5 menit). Tanpa volume, file yang sedang menunggu hilang bila server dideploy saat itu.
   - File lama: salin isi folder `storage` lama ke `STORAGE_DIR`. Semua yang belum ada di bucket diunggah otomatis; salinan di server tidak dihapus.
   - File tidak lagi dibaca lewat pod. `GET /files/<path>` (foto bukti, tanda tangan) dialihkan (302) ke presigned URL bucket yang berlaku 10 menit. KTP, foto asli, dan foto tablet tetap lewat rutenya sendiri (`/api/tx/:id/ktp`, `/api/foto-mentah/:id`, `/api/foto-tablet/:id`): hak akses dicek dan dicatat di audit, lalu diberi tautan yang berlaku 2 menit (`?url=1` → JSON `{ url, expiresIn }`, tanpa itu redirect). File yang hanya ada di `STORAGE_DIR` pod itu diberi tautan `/api/berkas/…` bertanda tangan `APP_SECRET` dengan masa berlaku yang sama.
   - Karena itu endpoint S3 harus bisa dibuka dari browser petugas. Bucket tetap privat: tanpa tanda tangan, file tidak bisa dibuka.
4. Isi `apps/web/src/config.ts`: alamat perusahaan, model/no. seri/kalibrasi XRF, dan salin logo
   ke `apps/web/public/`.
5. Kirim beberapa PDF asli PEDX untuk menyetel parser `apps/server/src/xrfpdf.ts`.
6. Pita karat sudah mengikuti tabel SNI 8880:2025 dari cheatsheet pelatihan (bagian 7); cocokkan lagi bila standarnya berubah.
7. Buat APK rilis bertanda tangan untuk tablet edge dan tablet pelanggan
   (`apps/customer-android`, lihat README-nya), lalu distribusikan lewat MDM.
7a. Impor cabang (`npm -w apps/server run seed:cabang -- --out=…`) dan bagikan PIN admin cabang dari
   file CSV-nya. Admin cabang lalu membuat akun CS (atau CS masuk otomatis dari sinkron CRM).
8. Ganti API key AI yang pernah dibagikan di luar penyimpanan rahasia.
9. Arahkan edge agent dan tablet edge ke alamat produksi (`wss://domain/ws/agent`).

## 19. Pengujian

> **`apps/server/.env` menunjuk ke database PRODUKSI.** Tes database hanya boleh jalan dengan `TEST_DATABASE_URL` ke
> Postgres lokal sekali pakai. Dengan `TEST_DATABASE_URL`, `env.ts` memaksa `DATABASE_URL` ke database uji dan tidak
> mengambil layanan luar dari `.env` (S3, CRM, mesin antrian, WhatsApp). Tes baru yang memanggil layanan luar wajib
> mengosongkan variabelnya sendiri atau memakai server tiruan.

```bash
# Postgres uji lokal (Docker, container rei-local-pg, port 5433). Pakai database kosong: sisa data tes lama
# (cabang, nomor telepon) bisa membuat tes sinkron REI gagal.
psql postgres://rajaemas:rajaemas@127.0.0.1:5433/rajaemas_uji -c 'DROP DATABASE IF EXISTS rajaemas_tes' -c 'CREATE DATABASE rajaemas_tes'
cd apps/server && TEST_DATABASE_URL=postgres://rajaemas:rajaemas@127.0.0.1:5433/rajaemas_tes npm test
npm run typecheck                                            # server + web
cd apps/edge-android && ./gradlew :app:assembleDebug         # build aplikasi Android
```

Yang sudah diuji selama pengembangan:

- Parser PDF: tabel, pasangan unsur, baris rata-rata diabaikan; PDF contoh di
  `apps/server/test-fixtures/sample-pedx-sim.pdf`; pembacaan PDF & layar timbangan lewat router AI.
- Konsol & tablet di browser pada ukuran HP (375 px), tablet (768/1280 px), dan desktop.
- Akses tanpa login: halaman pelanggan terbuka, API petugas menolak (401).
- Tablet edge di emulator Android: pemasangan lewat link, 2 kamera RTSP (MediaMTX) + kamera
  tablet bersamaan, sambung ulang ke server, pengaturan bertahan setelah aplikasi dipasang ulang.

- Alur lengkap lewat API: KTP → transaksi → timbang → XRF → setuju → validasi → BAST → rating →
  bukti transfer → TTD tanda terima → WhatsApp (gateway tiruan); tanpa KTP/verifikasi/bukti/tanda
  tangan ditolak; KTP privat tidak bisa dibuka lewat `/files`.
- Verifikasi Dukcapil: semua jalur (verified, rejected, gangguan + alasan) dengan server
  api.co.id tiruan; satu verifikasi **asli** berhasil (`verified`) dari konsol.
- Pelanggan kembali: dua kunjungan hanya memakai satu verifikasi; kunjungan kedua langsung
  transaksi; NIK terverifikasi dengan nama lain ditolak.
- Foto emas dari kamera perangkat/unggah tersimpan dan tampil di tablet & laporan.
- Server tetap hidup saat koneksi database menganggur terputus.

- Beli LM (lewat API & browser): harga dari sheet, nomor seri ganda ditolak (dalam transaksi & antar
  transaksi), terkunci setelah persetujuan, tunai dengan kembalian, transfer tanpa bukti ditolak, dokumen terverifikasi.
- Timbangan air: hasil alat lewat WebSocket agent tiruan, hasil yang sama tidak bisa dicatat dua kali,
  input manual (berat/massa jenis/kadar), pilihan pengukuran mengubah kelas harga, terkunci setelah persetujuan.
- Finance & checker: akses per peran, bayar/batal bayar, rekap per petugas, tandai label tercetak.
- Akun demo: transaksi tanpa KTP, isi otomatis ditolak untuk akun biasa.

Belum diuji: kamera Tapo asli, timbangan air & timbangan RS232 asli, printer termal asli, PDF asli PEDX, tablet Android fisik, OCR KTP dengan foto KTP asli
(KTP palsu ditolak "Card Pattern Not Detected"), dan kamera perangkat di browser biasa (browser
pane pengujian memblokir kamera).

## 20. Pemecahan masalah

| Gejala | Penyebab & solusi |
|---|---|
| Konsol menulis **Kamera offline** | Edge mati atau token salah. Cek agent/tablet edge; cek token di *Pengaturan* |
| Kamera **Menyambung…** terus | Cek URL RTSP di VLC, Mode Privasi Tapo mati, IP benar, akun kamera benar |
| Tablet edge: kamera **Live (software)** | Decoder hardware tablet terbatas; tetap berfungsi tetapi lebih berat — pakai `stream2` |
| Tablet pelanggan lama tampil "Menghubungkan…" | Server/database lambat atau internet cabang putus |
| **Kadar emas tidak ditemukan di PDF** | Format PDF belum dikenali. Isi `AI_API_KEY`, atau kirim contoh PDF untuk menyetel parser |
| **PDF ini sudah pernah diupload** | File yang sama persis; export ulang di PEDX |
| Angka timbangan tidak terbaca otomatis | Kamera tidak tegak lurus/silau, atau `AI_API_KEY` kosong. CS tetap bisa mengetik angka |
| Uji di emulator Android: RTSP di port 8554 tidak bisa dibuka | Emulator memakai port 8554 sendiri; pakai port lain untuk server RTSP uji |

## 21. Keterbatasan & rencana berikutnya

- Antrean pelanggan dikerjakan tim lain (di luar repo ini).
- Admin belum bisa mengelola banyak cabang dari pusat (cabang dibuat lewat `seed.ts`/database).
- Video dikirim sebagai JPEG melalui server (bawaan 1 gambar/detik, bisa sampai 20 di edge Linux 1.6+). Untuk video lebih lancar, edge (mini PC/tablet)
  bisa menyalurkan video langsung ke tablet lewat LAN (mis. WebRTC dengan go2rtc).
- Format data Alfa Mirage / Matsuhaku TWS-153 dan Fujitsu FSR-B1200 belum diuji pada alat asli; parser
  mengenali format umum — cek data mentah di `/edge` lalu setel parser bila perlu.
- Rekening resmi Raja Emas untuk pembelian LM via transfer belum ditampilkan di tablet (pelanggan diarahkan petugas).
- Tombol *Transaksi baru* di judul halaman konsol (desain Figma) belum dibuat.
- Parser PDF perlu disetel dengan PDF asli PEDX.
