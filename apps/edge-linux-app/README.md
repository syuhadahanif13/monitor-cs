# Raja Emas Edge — aplikasi Linux native (Tauri) & paket .deb

Paket **`.deb`** untuk Orange Pi (arm64) dan mini PC/laptop (amd64). Satu paket berisi semua:

| Bagian | Dipasang ke | Isi |
|---|---|---|
| **Aplikasi Raja Emas Edge** | `/usr/bin/rajaemas-edge-app` + menu + ikon | Jendela **native** (Tauri: GTK + WebKitGTK bawaan Linux, tanpa Chromium) yang menampilkan layar edge: pratinjau kamera, status, Uji kamera, Pengaturan |
| **Layanan edge** | `/opt/rajaemas-edge` + systemd `rajaemas-edge` | Kamera counter (Tapo RTSP / webcam USB) & alat XRF TrueX → server; kode yang sama dengan `apps/agent` |
| **Node.js 22** | `/opt/rajaemas-edge/bin/node` | Runtime bawaan paket, jadi tidak bergantung pada versi nodejs distro |
| Perintah | `/usr/bin/rajaemas-edge` | `status`, `logs`, `setup '<link>'`, `gui`, `restart`, `autostart on\|off`, `version` |
| Lain-lain | udev, autostart | Akses USB alat XRF (ADB) tanpa root; aplikasi terbuka saat login sebagai **jendela biasa** |

Dependensi paket: `ffmpeg`, `adb`, `curl`, GStreamer (`gstreamer1.0-tools`, `-plugins-base`, `-plugins-bad` untuk jalur H.264 hardware; element encoder vendor `omxh264videoenc` Cedar / `mpph264enc` MPP berasal dari image papan), dan pustaka WebKitGTK 4.1 (otomatis lewat `apt`).
OS: Ubuntu 22.04+, Debian 12+, Armbian (bookworm / jammy) — arm64 atau amd64.

## Pasang di Orange Pi

```bash
wget -O rajaemas-edge_arm64.deb https://github.com/syuhadahanif13/monitor-cs/releases/latest/download/rajaemas-edge_arm64.deb && sudo apt install -y ./rajaemas-edge_arm64.deb
```

Mini PC / laptop x86-64: ganti `arm64` dengan `amd64`.

Setelah terpasang, buka **Raja Emas Edge** dari menu (atau login ulang: aplikasi terbuka sebagai
**jendela biasa**, tidak layar penuh; layar penuh hanya bila diminta: `rajaemas-edge gui --kiosk`).
Edge yang belum tersambung langsung menampilkan **Pengaturan**.

**Masuk dengan akun (cara utama, edge 1.3+).** Di aplikasi Raja Emas Edge → **Pengaturan → Masuk dengan
akun petugas**: alamat server, username, PIN — akun yang sama dengan aplikasi **Raja Emas CS** dan **tablet
pelanggan**. Edge lalu otomatis bekerja di **counter tablet pelanggan milik akun itu**. Saat tablet akun
dipindah (pindai QR / login di tablet), edge ikut pindah dalam ±3 detik tanpa diatur ulang. Selama akun belum
memasang tablet, edge menunggu (chip *Menunggu: akun belum memasang tablet pelanggan*). **Keluar dari akun**
menghentikan edge. Cara lama (link / token per counter) tetap bisa dipakai.

Cara lain: tempel link dari **https://monitor-cs.rajaemas.cloud/edge → kartu counter → Pasang edge**, lalu
**Pasang dari link** (edge terikat ke satu counter). Setelah online, kamera & alat XRF bisa diatur dari panel
`/edge` di website.

**Update:** pasang `.deb` versi baru dengan perintah yang sama. Pengaturan (`/etc/rajaemas-edge`)
tetap. **Hapus:** `sudo apt remove raja-emas-edge` (pengaturan disimpan) atau `sudo apt purge
raja-emas-edge` (pengaturan & token ikut dihapus).

Orange Pi yang sebelumnya dipasang dengan `git clone … install.sh` bisa langsung dipasangi `.deb`:
pengaturan lama dipakai, dan berkas dari cara lama (layanan, perintah, autostart Chromium) diganti
oleh versi paket.

| Perintah | |
|---|---|
| `rajaemas-edge status` | status layanan + status edge |
| `rajaemas-edge logs` | log berjalan |
| `rajaemas-edge gui` / `gui --kiosk` | buka aplikasi (jendela / layar penuh) |
| `sudo rajaemas-edge setup '<link>'` | pasangkan ke counter dari terminal |
| `sudo rajaemas-edge autostart off` | jangan buka aplikasi saat login (tetap ada di menu) |
| `sudo rajaemas-edge restart` | jalankan ulang layanan |

## Build

Paket dibuat otomatis oleh GitHub Actions (`.github/workflows/edge-linux-deb.yml`) di mesin
**ARM64** dan x86-64:

- push ke `main` yang mengubah `apps/agent` / `apps/edge-linux-app` → `.deb` di tab **Actions** (artifact);
- tag `edge-vX.Y.Z` (mis. `git tag edge-v1.1.0 && git push origin edge-v1.1.0`) → **GitHub Release**
  berisi `rajaemas-edge_arm64.deb` dan `rajaemas-edge_amd64.deb` (link "latest" di atas menunjuk ke sini);
- tab Actions → *Edge Linux (.deb)* → **Run workflow** untuk build kapan saja.

Build manual di mesin Linux (arsitektur sama dengan target):

```bash
sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev patchelf
# + Rust (rustup) dan Node.js 22
bash scripts/prepare-edge.sh          # isi /opt/rajaemas-edge: layanan edge + modul + Node.js
npm install && npx tauri build --bundles deb
# hasil: src-tauri/target/release/bundle/deb/*.deb
```

Naikkan versi di `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, dan `package.json` sebelum
membuat tag.

## Struktur

| Path | Isi |
|---|---|
| `src-tauri/src/main.rs` | Jendela native; `--kiosk` = layar penuh |
| `src-tauri/tauri.conf.json` | Nama, ikon, isi paket `.deb` (`bundle.linux.deb.files`), skrip pasang |
| `ui/index.html` | Layar awal: menunggu layanan `rajaemas-edge` siap, lalu membuka layarnya (`http://localhost:8090`) |
| `debian/` | Layanan systemd, perintah `rajaemas-edge`, aturan udev, autostart, `postinst` / `prerm` / `postrm` |
| `scripts/prepare-edge.sh` | Menyiapkan `build/edge` (= `/opt/rajaemas-edge`) |

Layar aplikasi sendiri ada di `apps/agent/src/gui.html` dan dilayani oleh layanan edge, jadi
aplikasi native, jendela Chromium (cara lama `install.sh`), dan halaman status di jaringan memakai
tampilan yang sama. Pengaturan & pratinjau hanya bisa dari perangkat itu sendiri (lihat
`apps/agent/README.md`).
