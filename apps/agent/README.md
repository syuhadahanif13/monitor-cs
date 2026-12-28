# Raja Emas Edge — Linux (Orange Pi / mini PC / laptop)

Versi Linux dari tablet edge Android. Satu edge per counter:

- **Kamera counter** → server, hanya saat counter melayani pelanggan (atau saat **Uji kamera**):
  Tapo (RTSP), webcam USB (`v4l2:/dev/video0`), ~1 gambar/detik per kamera.
- **Timbangan RS232** (mis. Fujitsu FSR-B1200, lewat adaptor USB-serial) → server: berat langsung
  dari kabel data, dipakai lebih dulu dari pembacaan kamera (README utama 5.4a).
- **Timbangan tanpa kabel data** → layar LCD 7-segmen dibaca dari kamera timbangan **di edge ini**
  (`src/lcdreader.js`, pengolahan citra tanpa AI, 4 gambar/detik) → server → konsol & tablet hampir
  seketika. Sejak **1.5.0** edge menemukan angka berat sendiri di gambar kamera (juga bila layar terlihat
  menyamping/miring, layar gelap angka terang atau sebaliknya), memilih angka terbesar (bukan jam/tanggal) dan
  hanya menerima bacaan dengan titik desimal. Area di konsol opsional dan selalu didahulukan.
- **Timbangan air RS232** (Alfa Mirage / Matsuhaku TWS-153, adaptor USB-serial **kedua**) → server:
  setiap pengukuran (massa jenis, kadar Au %, karat, berat di udara/air) tampil di konsol & tablet
  (README utama 5.4b). Butuh edge **1.2.0+**.
- **Alat XRF TrueX** → server: tarik database hasil ukur alat lewat **ADB** (kabel USB atau
  Wi-Fi), buka (SQLCipher v3), kirim setiap pembacaan baru + fotonya ke
  `POST /api/agent/xrf-readings`. Server hanya menerima data alat dari edge. Foto diambil dari
  `iconPath` pembacaan (cadangan `sample_data/pic/#N.png`); foto yang belum ditulis alat dicoba lagi
  selama 15 menit menurut jam edge, bukan jam alat (edge **1.7.6+**).
- **Aplikasi Raja Emas Edge** (seperti aplikasi edge Android): jendela aplikasi di desktop Orange Pi
  dengan pratinjau kamera langsung, status server / standby / melayani, alat XRF, **Uji kamera**, dan
  **Pengaturan** (masuk dengan akun petugas, atau pasang dengan link / token; sumber tiap kamera, alat XRF).
  Terbuka otomatis sebagai jendela biasa setelah login desktop.
- **Masuk dengan akun** (1.3+): edge mengikuti counter tablet pelanggan milik akun yang sama
  (README utama 8, *Edge Linux*).
- **Halaman status** untuk komputer lain di jaringan: `http://<ip-orange-pi>:8090` (status saja: tanpa
  pratinjau, tanpa pengaturan, tanpa token).

## Perangkat yang disarankan

| Kebutuhan | Saran |
|---|---|
| Papan | Orange Pi 5 / 5 Plus (RK3588, 4–8 GB) atau Orange Pi 3B; mini PC x86 juga bisa |
| OS | Armbian / Ubuntu 22.04+ / Debian 12 (arm64) |
| Penyimpanan | eMMC/NVMe lebih awet dari microSD |
| Jaringan | LAN kabel ke router counter (kamera Tapo di jaringan yang sama) |
| Alat XRF | Kabel USB-C/USB-A ke port USB Orange Pi; di alat: *Opsi pengembang → USB debugging* |
| Daya | Adaptor resmi (5V/4A untuk Orange Pi 5); idealnya UPS kecil |

Tanpa layar pun bisa (pemasangan lewat SSH). Dengan monitor + desktop (mis. Armbian/Ubuntu desktop),
edge dipakai seperti aplikasi: ikon **Raja Emas Edge** di menu dan terbuka otomatis saat login.

## Pasang

**Cara utama: paket `.deb`** (aplikasi native + layanan + Node.js dalam satu paket, tanpa Chromium,
tanpa `git`). Lihat [apps/edge-linux-app/README.md](../edge-linux-app/README.md):

```bash
wget -O rajaemas-edge_arm64.deb https://github.com/syuhadahanif13/monitor-cs/releases/latest/download/rajaemas-edge_arm64.deb && sudo apt install -y ./rajaemas-edge_arm64.deb
```

Cara lama, dari kode sumber (aplikasi dibuka di jendela Chromium):

```bash
git clone https://github.com/syuhadahanif13/monitor-cs.git && cd monitor-cs
sudo bash apps/agent/linux/install.sh
```

Installer: Node.js 22 (bila belum ada), `ffmpeg`, `adb`, aplikasi ke `/opt/rajaemas-edge`,
pengguna layanan `rajaemas-edge`, aturan udev agar ADB bisa membuka USB tanpa root, layanan
systemd **`rajaemas-edge`** (menyala saat boot, jalan ulang otomatis bila berhenti), dan perintah
`rajaemas-edge`. Modul SQLCipher membawa biner siap pakai untuk linux-arm64/x64 — tidak ada
kompilasi di papan.

### Aplikasi Raja Emas Edge (GUI)

Bila Orange Pi memakai desktop, installer memasang aplikasi **Raja Emas Edge**:

- **Menu aplikasi → Raja Emas Edge**, atau dari terminal: `rajaemas-edge gui`
  (`rajaemas-edge gui --kiosk` = layar penuh).
- **Terbuka otomatis (jendela biasa)** setelah login desktop. Supaya hanya di menu:
  `RAJAEMAS_EDGE_AUTOSTART=0 sudo -E bash apps/agent/linux/install.sh`. Layar penuh: `rajaemas-edge gui --kiosk` (tutup: Alt+F4).
- Jendela aplikasi memakai Chromium (dipasang installer bila belum ada); aplikasinya sendiri tetap
  layanan `rajaemas-edge`, jadi kamera & XRF jalan terus walau jendela ditutup.

| Layar | Isi |
|---|---|
| **Utama** | Pratinjau langsung tiap kamera (selama jendela terbuka; tidak dikirim ke server), status server, *Standby / Melayani pelanggan / Uji kamera*, alat XRF + pembacaan terakhir, tombol **▶ Uji kamera (5 menit)** |
| **⚙ Pengaturan** (juga: tahan judul *RAJA EMAS · EDGE* 2 detik) | **Pasang cepat**: tempel link `rajaemas-edge://setup?…`; atau atur manual alamat server, token counter (tersimpan, tidak pernah ditampilkan), sumber tiap kamera (*Mati*, *Kamera Tapo (RTSP)*, *Webcam USB /dev/videoN*), gambar/detik, lebar gambar, alat XRF (*Kabel USB / Wi-Fi ADB / Tidak dipakai*). **Simpan & mulai** langsung menerapkan pengaturan baru tanpa menjalankan ulang layanan (sejak 1.7): hanya koneksi server, kamera atau alat yang pengaturannya berubah yang dimulai ulang. Masuk/keluar akun juga begitu. |

Edge yang belum dipasangkan langsung membuka layar Pengaturan. Pengaturan, pratinjau, dan
jalankan-ulang hanya bisa dari jendela aplikasi di Orange Pi itu sendiri; dari komputer lain halaman
`:8090` hanya menampilkan status.

### Dikelola dari website (`/edge`)

Setelah edge online, admin bisa memantau dan mengatur edge dari **https://<domain>/edge**: status,
pratinjau kamera, Uji kamera, sumber kamera & alat XRF, jalankan ulang — tanpa membuka Orange Pi.
Edge mengirim status tiap 5 detik dan menerima perintah lewat koneksi WebSocket yang sudah ada
(tidak ada port tambahan yang dibuka). Alamat server dan token hanya bisa diubah di Orange Pi.

### Pasangkan ke counter

Cara 1 — **di aplikasi**: ⚙ Pengaturan → tempel link → **Pasang dari link**. Cara 2 — lewat terminal / SSH:

1. Admin buka **/admin/pengaturan → Counter → Pasang tablet edge**. Isi kamera bila perlu
   (`rtsp://…`, `tablet` = webcam USB `/dev/video0`, atau `v4l2:/dev/video1`) dan pilih **Alat XRF**
   (kabel USB / Wi-Fi ADB).
2. Tekan **"Salin perintah Linux / Orange Pi"** lalu tempel di terminal Orange Pi:

   ```bash
   sudo rajaemas-edge setup 'rajaemas-edge://setup?server=https://monitor-cs.rajaemas.cloud&token=…&xrfdevice=usb'
   ```

3. Colok alat XRF. Di layar alat muncul **"Allow USB debugging?"** → centang *Always allow* →
   *Allow*. Halaman status menampilkan "Alat XRF terhubung · #N".

## Perintah

```bash
rajaemas-edge status     # status layanan + JSON status
rajaemas-edge logs       # log berjalan (journalctl)
rajaemas-edge gui        # buka aplikasi (jendela); --kiosk = layar penuh
sudo rajaemas-edge restart
sudo rajaemas-edge setup '<link>'   # pasang ulang / pindah counter
```

Config: `/etc/rajaemas-edge/config.json` · status alat XRF terakhir: `/var/lib/rajaemas-edge/state.json`.
Update: `git pull && sudo bash apps/agent/linux/install.sh` (config tidak berubah).

**Update jarak jauh (paket `.deb` 1.7.8+):** server mengirim versi target saat loket idle. Edge menunda
bila loket aktif atau uji kamera berjalan. Pemasang root (`rajaemas-edge-ota.path` → unit
`rajaemas-edge-ota-job`) mengecek SHA-256 dan alamat rilis, memasang, lalu kembali ke versi lama sendiri
bila versi baru tidak tersambung dalam 150 detik. Log: `journalctl -u rajaemas-edge-ota-job`. Lihat README
utama, *Update jarak jauh edge Linux (OTA)*.

## config.json

| Kunci | Contoh | Keterangan |
|---|---|---|
| `serverUrl` | `https://monitor-cs.rajaemas.cloud` | Alamat server |
| `agentToken` | dari *Pengaturan* admin | Token counter (rahasia) |
| `cameras.baki` / `timbangan` / `xrf` / `air` | `rtsp://…/stream1`, `v4l2:/dev/video0` | Kosong = mati; `lavfi:…` kamera tiruan; `avf:0` webcam macOS. `air` = kamera timbangan air (edge 1.5.4+): tampil di kartu Timbangan air konsol & tablet, fotonya disimpan saat pengukuran dicatat |
| (webcam USB) | `v4l2:/dev/v4l/by-path/…-video-index0` | Edge 1.5.6+: webcam disimpan per **port USB** (tidak berubah bila webcam terputus lalu tersambung lagi; `/dev/videoN` lama otomatis dipindah). Format dicoba MJPEG 1280×720 → 640×480 → 320×240 → bawaan webcam, dengan permintaan 5 fps (1.5.7+; lebih tinggi hanya bila `fps` di atas 5) supaya webcam tidak memesan bandwidth USB untuk 30 fps. "Bandwidth USB penuh" = terlalu banyak webcam di satu bus: cek `lsusb -t`, pindahkan webcam ke bus lain atau pakai kamera Tapo. Webcam sering terputus = daya kurang: pakai hub USB berdaya |
| (layar alat XRF) | `adb:layar` | Edge 1.7.9+, hanya untuk kamera `xrf`: menampilkan **layar alat TrueX** (kamera sampel, angka yang bergerak) live di konsol, tablet, dan `/edge`, lewat kabel/Wi-Fi ADB yang sama dengan pengambilan hasil XRF. Edge memasang server scrcpy 5.2 (bawaan paket, `vendor/scrcpy-server`) ke alat dan membaca layarnya tanpa kontrol (alat tidak bisa ditekan dari luar). Encoder alat hanya mengirim gambar saat layar berubah, jadi layar diam diambil dengan `screencap` di awal dan tiap 5 detik. Hanya jalan selama kamera menyala (transaksi, uji kamera, pratinjau) |
| `fps`, `width` | `1`, `960` | Gambar per detik per kamera (0,2 – 5; sebelum 1.7.7 sampai 20, server kini hanya mengambil 5), lebar gambar (320 – 1280 px). Sejak 1.7.7 gambar dikirim sebagai pesan binary bila server mendukung; lihat README utama bagian *Jaringan & bandwidth* |
| `xrf.mode` | `usb` \| `wifi` \| `off` | Sambungan ke alat XRF TrueX |
| `xrf.host` | `192.168.1.50:5555` | Untuk `wifi` (alat dalam mode `adb tcpip 5555`) |
| `xrf.path` | `/mnt/media_rw/extsd/TrueX` | Folder TrueX di kartu SD alat. Dicoba dulu; bila tidak ada, edge mencari sendiri di semua folder `/storage`, `/mnt/media_rw` dan `/mnt` (kartu SD ber-UUID, USB) dan memakai `sample.dat` terbaru (sejak 1.7.1) |
| `scale.mode` | `rs232` \| `off` | Timbangan lewat kabel data RS232 (USB-serial); `off` = layar dibaca dari kamera timbangan di edge (dibaca 4× per detik di thread terpisah, gambar ke server tetap `fps`) |
| `scaleDecimals` | kosong (otomatis) | Angka di belakang titik di layar timbangan. Kosong = dipelajari dari titik desimal di layar (FSR-B1200: 2). Isi `2`/`3` bila titik sering tidak terlihat |
| `scale.port` | `auto`, `/dev/ttyUSB0` | Port serial; `auto` = adaptor USB-serial pertama |
| `scale.baud`, `scale.parity` | `9600`, `none` | Samakan dengan menu komunikasi timbangan (`none` = 8N1, `even`, `odd`) |
| `scale.poll` | `P`, `SI` | Perintah minta-berat untuk timbangan yang tidak mengirim otomatis; kosong = tidak dikirim |
| `airScale.mode` | `rs232` \| `off` | Timbangan air (density meter) lewat kabel data RS232; `off` = tidak dipakai / input manual di konsol |
| `airScale.alat` | `auto`, `alfa-mirage`, `tws-153` | Jenis alat (format data dikenali otomatis) |
| `airScale.port` | `auto`, `/dev/ttyUSB1` | `auto` = adaptor USB-serial **kedua** (yang pertama untuk timbangan). Dengan dua adaptor, lebih aman tulis port tetap |
| `airScale.baud`, `airScale.parity` | `9600`, `none` | Samakan dengan menu komunikasi alat |
| `statusPort` | `8090` | Aplikasi (localhost) + halaman status di jaringan; `0` = mati. Env `RAJAEMAS_EDGE_PORT` menimpa |

## Catatan

- **Satu edge per counter.** Bila tablet Android dan Orange Pi memakai token counter yang sama,
  server memutus salah satunya bergantian. Pilih salah satu.
- Pertama kali tersambung ke sebuah alat XRF, hanya pembacaan 24 jam terakhir yang dikirim.
- Wi-Fi ADB hilang setiap alat XRF restart (`adb tcpip 5555` harus diulang dari komputer); kabel
  USB lebih andal.
- ffmpeg sistem dipakai bila ada (Orange Pi: bisa memakai dekoder hardware); di laptop tanpa
  ffmpeg dipakai `ffmpeg-static`.
