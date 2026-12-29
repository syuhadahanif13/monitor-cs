# Auto update edge lewat n8n

[`edge-auto-update.json`](edge-auto-update.json) memeriksa versi semua edge Linux tiap 30 menit pada jam toko
(08.00–20.30 WIB) dan **setiap kali Orange Pi menyala**, lalu meminta server memperbarui edge yang tertinggal. n8n hanya meminta. Server tetap menentukan versi dan SHA-256, dan server serta edge
sama-sama memastikan loket kosong. Rollback tetap otomatis di perangkat.

## Memasang

1. Di server, isi `EDGE_OTA_TOKEN` dengan teks acak yang panjang dan `EDGE_OTA=perintah`, lalu deploy.
   Dengan `perintah`, server tidak memulai update sendiri. (`on` dan `pilot` membuat server memperbarui tanpa n8n.)
2. Di n8n: *Workflows → Import from File*, pilih `edge-auto-update.json`.
3. Buat kredensial *Header Auth*: nama `Authorization`, nilai `Bearer <EDGE_OTA_TOKEN>`. Pilih kredensial itu di node
   **Baca versi edge** dan **Minta update**.
4. Di node **Pengaturan**:
   - `server`: alamat staging dulu, baru production.
   - `cabang`: kode cabang pilot, dipisah koma. Dikosongkan berarti semua cabang.
   - `maksPerPutaran`: paling banyak berapa edge yang diminta per putaran.
5. **Cek saat menyala.** Pilih kredensial yang sama di node **Edge menyala** (Webhook, `POST /webhook/edge-menyala`). Salin
   *Production URL* node itu ke `EDGE_OTA_N8N_WEBHOOK` di server, lalu deploy. Saat Orange Pi menyala dan edge-nya
   tersambung, server memanggil webhook ini sekali; node **Edge yang menyala** menyaring cabang yang sama dengan
   `cabang`, lalu **Minta update** langsung dijalankan untuk edge itu, juga di luar jam toko. Satu Orange Pi yang menyala
   = satu eksekusi n8n.
6. Jalankan sekali secara manual, periksa hasil node **Minta update** (`dikirim`, `ditunda: …`, `sudah versi target`), lalu
   tekan **Publish**.

Node **Update gagal** berisi edge yang gagal, menolak, atau kembali ke versi lama dalam 31 menit terakhir. Sambungkan ke
WhatsApp, Telegram, atau email bila ingin diberi tahu.

Versi yang gagal di satu loket tidak dicoba lagi selama 6 jam. Edge di bawah 1.7.8 perlu dipasang manual sekali.

Jadwal itu memakai 26 eksekusi per hari (±800 per bulan). Trial n8n Cloud dibatasi 1.000 eksekusi, jadi jangan mempercepat ke
5 menit (288 per hari). Bila jadwal diubah, ubah juga `jeda` di node **Update gagal**.

Diuji 28 Des 2026 dengan n8n 3.7.6 terhadap server lokal dan edge di container systemd: edge idle naik versi dan tersambung
lagi; selama transaksi aktif tidak ada perintah yang dikirim, dan update berjalan sendiri setelah transaksi selesai.
