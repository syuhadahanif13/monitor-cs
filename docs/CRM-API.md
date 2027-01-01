# API CRM — Raja Emas Indonesia

# Panduan untuk Doni dkk. yang ingin menarik data pelanggan yang datang ke toko Raja Emas, beserta setiap kunjungannya.

| | |
|---|---|
| **Versi** | 1.16.0 |
| **Alamat dasar** | `https://monitor-cs.rajaemas.cloud/api/crm/v1` |
| **Spesifikasi mesin** | [`/api/crm/v1/openapi.yaml`](https://monitor-cs.rajaemas.cloud/api/crm/v1/openapi.yaml) (OpenAPI 3.0). Bisa diimpor ke Postman, Insomnia, atau generator klien. |
| **Sifat** | Hanya baca (GET). API ini tidak bisa mengubah data toko. |
| **Format** | JSON UTF-8 |

---

## 1. Gambaran singkat

Setiap orang yang menjual, membeli, atau memeriksakan emas di counter tercatat sebagai satu **pelanggan**. Kunci unik pelanggan adalah `nik`: **NIK KTP** (16 digit), atau `SIM-<nomor>` / `PASPOR-<nomor>` untuk pelanggan yang datang dengan SIM atau paspor. Setiap kali pelanggan dilayani di counter, tercatat satu **kunjungan**, yaitu satu transaksi dengan satu nota. Kunjungan tetap tercatat meskipun pelanggan **tidak jadi** menjual atau membeli, lengkap dengan alasannya.

```
Pelanggan (NIK) ──< Kunjungan / transaksi (id, nomor nota) ──< Item emas ──< Titik uji XRF
```

| Data | Endpoint | Kunci unik untuk upsert |
|---|---|---|
| Pelanggan: profil dan ringkasan statistik | `GET /customers` | `nik` |
| Kunjungan: transaksi lengkap dengan item, berat, kadar, dan nilai | `GET /visits` | `id` (UUID) |
| Cabang | `GET /branches` | `id` (atau `crm_outlet_id` untuk menautkan ke outlet dari CRM IONBIT) |

**Jaminan ketepatan data:**

- **Angka sama dengan dokumen pelanggan.** Berat, kadar, karat, dan nilai dihitung dengan fungsi yang sama dengan nota dan laporan uji yang diterima pelanggan.
- **Nilai yang dibayarkan diambil apa adanya.** `nota_total` adalah angka yang dikunci saat pelanggan menandatangani BAST, bukan hasil hitung ulang.
- **Titik XRF yang dibatalkan petugas tidak dihitung.** Pembatalan titik tetap tercatat di audit toko.
- **Transaksi dan pelanggan tidak pernah dihapus.** Transaksi batal tetap ada dengan `status: "batal"`. Cabang tanpa transaksi bisa dihapus, dan nama serta alamat cabang mengikuti API-REI (atau CRM IONBIT bila belum tertaut ke REI). Jadi simpan cabang berdasarkan `id`, bukan nama atau kode, dan tarik ulang `/branches` setiap hari.

---

## 2. Mendapatkan kunci API

Kunci dibuat oleh **admin pusat Raja Emas** (akun superadmin), bukan oleh tim CRM. Admin cabang tidak bisa melihat, membuat, atau mencabut kunci.

1. Admin pusat login ke `https://monitor-cs.rajaemas.cloud/admin`.
2. Buka **Pengaturan**, cari kartu **Integrasi CRM · kunci API**.
3. Isi nama kunci, misalnya `CRM — Tim Marketing`. Centang **Hanya cabang ini** bila CRM hanya boleh melihat satu cabang, yaitu cabang yang sedang dibuka admin pusat.
4. Tekan **Buat kunci**. Kunci (berawalan `re_crm_…`) **hanya ditampilkan sekali**. Salin, lalu kirim ke tim CRM lewat saluran yang aman, misalnya password manager. Jangan kirim lewat grup chat.
5. Di kartu yang sama admin bisa melihat kapan setiap kunci terakhir dipakai dan berapa permintaannya. Admin juga bisa **mencabut** kunci; setelah dicabut, kunci langsung ditolak.

> **Saran:** buat satu kunci untuk setiap sistem atau lingkungan (produksi CRM, staging CRM). Kunci yang bocor cukup dicabut satu, tanpa mengganggu sistem lain.

Kunci disimpan di server toko hanya dalam bentuk hash. Bila kunci hilang, buat kunci baru dan cabut yang lama.

---

## 3. Autentikasi

Kirim kunci di header setiap permintaan:

```http
Authorization: Bearer re_crm_XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
```

Header alternatif: `X-API-Key: re_crm_…`.

**Cek koneksi:**

```bash
curl -s https://monitor-cs.rajaemas.cloud/api/crm/v1/me \
  -H "Authorization: Bearer $RAJAEMAS_CRM_KEY"
```

```json
{
  "key": { "id": "2f89efd3-…", "name": "CRM — Tim Marketing" },
  "scope": { "branch": null, "all_branches": true },
  "api_version": "1.14.0",
  "server_time": "2026-11-27T16:58:08.154Z",
  "rate_limit_per_minute": 300
}
```

Simpan kunci di secret manager atau variabel lingkungan. Jangan masukkan ke kode, repositori, atau aplikasi di sisi browser/ponsel. API ini hanya untuk dipanggil dari server CRM.

---

## 4. Aturan umum

| Hal | Aturan |
|---|---|
| Waktu | ISO 8601 **UTC** (akhiran `Z`), contoh `2026-11-27T03:15:00.000Z`. Toko beroperasi di WIB (UTC+7), jadi konversi saat ditampilkan. Parameter waktu boleh memakai zona apa pun, misalnya `2026-11-01T00:00:00+07:00`. Tanda `+` harus di-URL-encode menjadi `%2B`. |
| Tanggal lahir | `YYYY-MM-DD` |
| Uang | Rupiah utuh (integer), tanpa desimal |
| Berat | Gram, 3 desimal (timbangan membaca sampai 0,001 g) |
| Kadar | Persen emas (Au), 2 desimal. `75.12` berarti 75,12% |
| Nilai kosong | `null`, artinya belum diukur atau belum terjadi. Field tidak pernah dihilangkan. |
| Nama | Huruf besar, sesuai KTP |
| Nomor HP | `phone` berisi nomor seperti diketik petugas. `phone_e164` berisi format internasional `+62…` dan disarankan sebagai kunci WhatsApp. |
| Field baru | Bisa ditambahkan di versi 1.x tanpa pemberitahuan. Abaikan field yang tidak dikenal. Field tidak akan dihapus atau diganti artinya tanpa versi baru (`/v2`). |

---

## 5. Pola sinkronisasi (disarankan)

API dirancang untuk **tarikan bertahap**: tarik semua data sekali, lalu setiap beberapa menit tarik hanya yang berubah.

### 5.1 Tarikan awal

```
GET /customers?limit=200
→ { data: [...], has_more: true,  next_cursor: "abc", next_updated_since: null }
GET /customers?limit=200&cursor=abc
→ { data: [...], has_more: true,  next_cursor: "def", next_updated_since: null }
GET /customers?limit=200&cursor=def
→ { data: [...], has_more: false, next_cursor: null,  next_updated_since: "2026-11-27T09:00:00.000Z" }
```

Ulangi selama `has_more` bernilai `true`, dengan mengirim `cursor` = `next_cursor`. Di halaman terakhir, **simpan `next_updated_since`**.

### 5.2 Tarikan berikutnya (misalnya tiap 5–15 menit)

```
GET /customers?updated_since=2026-11-27T09:00:00.000Z&limit=200
```

Lanjutkan dengan `cursor` sampai `has_more` = `false`, lalu simpan lagi `next_updated_since` yang baru.

### 5.3 Aturan penting

1. **Selalu upsert.** Insert bila belum ada, update bila sudah ada, berdasarkan `nik` (pelanggan) atau `id` (kunjungan). Data yang sama **bisa muncul lebih dari sekali**, karena `next_updated_since` sengaja mundur 60 detik agar tidak ada data yang terlewat.
2. **Kirim parameter yang sama** saat memakai `cursor`. Hanya `cursor` yang berganti.
3. **Data yang berubah muncul lagi.** Contohnya pelanggan memberi rating, transfer dikirim, atau nota terkirim lewat WhatsApp. Data itu muncul lagi di tarikan berikutnya dengan nilai terbaru.
4. **Pelanggan ikut berubah bila kunjungannya berubah.** Status, pembayaran, dan rating kunjungan ikut menggeser `updated_at` pelanggan, sehingga `stats` di CRM selalu terbaru meskipun CRM hanya menarik `/customers`.
5. **Kunjungan yang masih berjalan akan berubah lagi.** Kunjungan berstatus `aktif` (pelanggan masih di counter) masih bisa berubah. Simpan saja; versi finalnya akan datang di tarikan berikutnya.

### 5.4 Menggabungkan dengan data CRM IONBIT

Nama yang dipakai di dokumen ini:

| Nama | Arti |
|---|---|
| **CRM IONBIT** | CRM yang dipakai sebelumnya |
| **CRM NEW** | CRM yang sekarang dikerjakan tim internal, yaitu pemakai API ini |
| **Monitoring CS** | Sistem counter yang menyediakan API ini |

```mermaid
flowchart TD
  subgraph IONBIT["CRM IONBIT"]
    I1["Data lama<br/>riwayat, cabang, CS"]
    I2["Bisa dimatikan"]
  end
  subgraph NEW["CRM NEW"]
    N1["Salin data lama<br/>ID lama tetap"]
    N2{"Semua<br/>tersalin?"}
    N3["Sumber utama<br/>cabang dan CS"]
    N4["Gabungkan data<br/>tanpa menimpa"]
    N5["Profil lengkap<br/>riwayat lama + baru"]
  end
  subgraph MON["Monitoring CS"]
    M1["Data acuan<br/>cabang, CS, counter"]
    M2["CS isi identitas"]
    M3["Transaksi dibuka"]
    M4["Jual, beli, atau cek<br/>jadi atau tidak"]
    M5["CS tutup layanan"]
  end
  subgraph ANT["Antrian"]
    A1["Daftar counter<br/>beserta nama CS"]
    A2["Panggil nomor"]
    A3["Tiket dilayani"]
    A4["Tiket selesai"]
  end
  I1 --> N1 --> N2
  N2 -- "Belum: cabang dan CS dari CRM IONBIT" --> M1
  N2 -- Ya --> N3
  N3 -- "cabang dan CS" --> M1
  N3 --> I2
  N1 --> N4
  M1 --> A1 --> A2 --> M2
  M2 --> M3 --> M4 --> M5
  M3 -- service.started --> A3
  M4 -- "/customers dan /visits" --> N4 --> N5
  M5 -- service.finished --> A4
  A4 -- "nomor berikutnya" --> A2
```

CRM NEW berisi data dari CRM IONBIT (transaksi terdahulu, cabang, CS, performa CS) dan data dari Monitoring CS lewat API ini. Data Monitoring CS **menambah dan melengkapi**, tidak menimpa riwayat lama.

**Siapa pemilik data**

| Data | Pemilik | Aturan di CRM NEW |
|---|---|---|
| Transaksi sebelum cabang memakai Monitoring CS | CRM IONBIT | Jangan diubah oleh data dari API ini |
| Transaksi di counter sejak cabang memakai Monitoring CS | Monitoring CS | Upsert dari `/visits` |
| Cabang dan CS | Cabang: CRM IONBIT, disalin tiap 30 menit. CS: sejak 10 Desember 2026 dari data karyawan REI (Frontliner); akun CS lama tetap membawa `crm_cs_id` | Cocokkan cabang lewat `crm_outlet_id`, CS lewat `crm_cs_id` atau, untuk CS baru, `staff.nip`. Jangan membuat cabang atau CS baru dari nama. |
| CS bertugas di counter mana | Monitoring CS | Lihat `staff` dan `counter` di setiap kunjungan |
| Identitas pelanggan | Monitoring CS bila `identity.verified` = `true`, selain itu yang sudah ada | Lihat aturan pelanggan di bawah |

**Transaksi**

1. Simpan asal data di setiap transaksi, dengan kunci unik **(`sumber`, `id_sumber`)**: `('ionbit', <id lama>)` atau `('monitoring_cs', visits[].id)`. Upsert dari API ini hanya boleh menyentuh baris `sumber = 'monitoring_cs'`.
2. Jangan mencocokkan transaksi lewat nomor nota, nama, atau tanggal. Nomor `RE/…` adalah nomor Monitoring CS sendiri.
3. Tetapkan **tanggal mulai per cabang**. Sejak tanggal itu, transaksi counter cabang tersebut hanya diambil dari Monitoring CS. Bila toko masih mengisi transaksi yang sama di CRM IONBIT, transaksi itu akan terhitung dua kali.

**Pelanggan**

1. Cocokkan dengan urutan: `nik` yang sama, lalu `phone_e164` yang sama **dan** nama yang cocok. Nomor HP saja tidak cukup, karena satu nomor bisa dipakai sekeluarga. Yang meragukan ditinjau petugas, jangan digabung otomatis.
2. Simpan `nik` dari API ini di pelanggan yang cocok, supaya tarikan berikutnya langsung menemukan orang yang sama.
3. Isi kolom yang masih kosong. Timpa nama, tanggal lahir, dan NIK hanya bila `identity.verified` = `true`. **Jangan menimpa isi yang ada dengan `null`.**
4. Simpan nomor HP dan alamat baru sebagai data terbaru, dan pertahankan yang lama sebagai riwayat.
5. Catatan, label, dan persetujuan pemasaran milik CRM tidak pernah disentuh oleh data dari API ini.

**Statistik dan performa CS**

- `stats` hanya menghitung kunjungan di Monitoring CS. **Jangan menimpa total lama dengan `stats`.** Total pelanggan = transaksi lama + transaksi Monitoring CS, dihitung dari tabel transaksi CRM NEW.
- `first_visit_at` adalah kunjungan pertama di Monitoring CS. Bila ada transaksi lama yang lebih awal, pakai yang lebih awal.
- Performa CS = performa lama sampai tanggal mulai cabang, ditambah hitungan dari `/visits` sejak tanggal itu, digabung lewat `staff.crm_cs_id`.

### 5.5 Memindahkan sumber cabang dan CS ke CRM NEW

Monitoring CS mengambil daftar cabang dan CS dari CRM IONBIT tiap 30 menit. Setelah semua data lama tersalin, sumbernya dipindah ke CRM NEW dan CRM IONBIT bisa dimatikan. Bila CRM IONBIT mati sebelum sumbernya dipindah, Monitoring CS tetap memakai daftar terakhir, tetapi cabang dan CS baru tidak masuk.

#### Syarat sebelum pindah

- [ ] Cabang, CS, pelanggan, transaksi, dan performa CS sudah ada di CRM NEW, dan jumlahnya sama dengan CRM IONBIT.
- [ ] **ID lama cabang dan CS dipertahankan.** Bila ID CS berubah, Monitoring CS menonaktifkan akun yang ada dan membuat akun baru tanpa PIN. Bila ID cabang berubah, cabang bisa terbuat ganda.
- [ ] ID untuk cabang dan CS baru lebih besar dari ID tertinggi di CRM IONBIT, dan ID lama tidak pernah dipakai ulang.
- [ ] Semua toko sudah berhenti mengisi CRM IONBIT, dan penyalinan terakhir dijalankan setelah toko terakhir berhenti.
- [ ] CRM NEW menyediakan dua endpoint di bawah.

#### Yang harus disediakan CRM NEW

| Hal | Aturan |
|---|---|
| Endpoint | `GET /api/v1/outlets` dan `GET /api/v1/customer-services`, lewat HTTPS |
| Kunci | Header `X-API-Key`. Kunci salah dijawab HTTP 401. |
| Halaman | Parameter `page` (mulai 1) dan `per_page`. Monitoring CS meminta `per_page=200`. |
| Urutan | Tetap, misalnya menurut `id`, supaya tidak ada data yang terlewat antarhalaman |
| `success` | Wajib `true`. Selain itu sinkronisasi dibatalkan dan data tidak diubah. |
| `meta` | Wajib berisi `current_page` dan `last_page` |
| Waktu jawab | Di bawah 20 detik per halaman |
| Terlalu banyak permintaan | HTTP 429 dengan header `Retry-After` (detik) |

> **Daftar CS harus selalu lengkap.** CS yang tidak ada di jawaban dianggap sudah keluar dan akunnya dinonaktifkan. Tanpa `meta`, hanya halaman pertama yang terbaca, sehingga CS di halaman berikutnya ikut nonaktif. Bila datanya sedang tidak lengkap, jawab dengan error, bukan daftar sebagian.

`GET /api/v1/outlets?per_page=200&page=1`

```json
{
  "success": true,
  "message": "OK",
  "data": [
    {
      "id": 12,
      "name": "Outlet - Lembang Bandung",
      "phone": "0221234567",
      "address": "Jl. …",
      "city": { "id": 3273, "name": "BANDUNG" },
      "province": "JAWA BARAT"
    }
  ],
  "meta": { "current_page": 1, "last_page": 1, "per_page": 200, "total": 146 }
}
```

`GET /api/v1/customer-services?per_page=200&page=1`

```json
{
  "success": true,
  "message": "OK",
  "data": [
    {
      "id": 345,
      "name": "CS SATU",
      "email": "cs.satu@example.com",
      "outlet": { "id": 12, "name": "Outlet - Lembang Bandung" }
    }
  ],
  "meta": { "current_page": 1, "last_page": 8, "per_page": 200, "total": 1471 }
}
```

| Field | Tipe | Keterangan |
|---|---|---|
| `outlets[].id` | bilangan bulat, wajib | Sama dengan ID di CRM IONBIT. Menjadi `crm_outlet_id` di API ini. |
| `outlets[].name` | teks, wajib | Awalan `Outlet` atau `REI` dihapus untuk nama cabang. Nama persis `Shopee`, `TikTok`, `TikTok Shop`, `Tokopedia`, `Lazada`, `Event`, `App REI`, dan `Admin Sistem` dilewati karena bukan toko. |
| `outlets[].phone`, `address`, `province` | teks atau `null` | Alamat `null` atau kosong tidak menghapus alamat yang sudah ada. |
| `outlets[].city` | `{ id, name }` atau `null` | |
| `customer-services[].id` | bilangan bulat, wajib | Sama dengan ID di CRM IONBIT. Menjadi `crm_cs_id` di API ini. |
| `customer-services[].name` | teks, wajib | Mengganti nama di Monitoring CS |
| `customer-services[].email` | teks atau `null` | Dipakai untuk membuat username CS baru |
| `customer-services[].outlet` | `{ id, name }` atau `null` | Cabang CS. `null` = akun CS dinonaktifkan. |

Hanya CS yang masih aktif yang boleh muncul di daftar ini. Field lain boleh ada dan diabaikan.

#### Langkah pindah

1. Bandingkan kedua CRM: jumlah cabang dan CS sama, dan setiap ID menunjuk ke cabang atau orang yang sama.
2. Pindah di luar jam buka toko. Admin server mengganti `CRM_API_URL` dan `CRM_API_KEY` di Monitoring CS, lalu men-deploy ulang. Sinkronisasi **langsung berjalan** saat server menyala.
3. Periksa hasilnya di **Pengaturan → Cabang & CS dari CRM** dan di log server (`[crm]`). Perpindahan yang benar hampir tidak mengubah apa pun. Banyak CS baru atau nonaktif berarti ID-nya tidak sama.
4. Biarkan CRM IONBIT menyala beberapa hari sebagai cadangan, lalu matikan.

Bila hasilnya salah, kembalikan `CRM_API_URL` dan `CRM_API_KEY` yang lama lalu deploy ulang. Akun CS lama aktif lagi dengan PIN yang sama. Akun dan cabang yang terlanjur dibuat dari ID yang salah perlu dibereskan oleh tim Monitoring CS.

### 5.6 Mana yang ditarik?

| Kebutuhan CRM | Tarik |
|---|---|
| Profil dan segmentasi pelanggan (frekuensi, nilai, kanal akuisisi, rating) | `/customers` saja. Bagian `stats` sudah berisi ringkasan. |
| Riwayat transaksi per pelanggan, detail item emas | `/customers` **dan** `/visits`, lalu tautkan lewat `visits[].customer_nik` |
| Alasan terakhir pelanggan tidak jadi bertransaksi | `/customers` saja. Lihat `last_cancellation`. |
| Transaksi jadi dan tidak jadi per toko, beserta alasannya | `/visits` saja. Lihat `deal`, `outcome`, dan `cancellation`. |
| Satu pelanggan (misalnya saat CS CRM membuka profil) | `GET /customers/{nik}?include=visits` |
| Siapa yang sudah / belum mengulas di Google Maps, beserta foto buktinya | `/google-reviews` saja |
| Antrian: tiket yang dipanggil ke counter, waktu tunggu, tiket yang tidak dilayani, dan kunjungan yang melayani tiket | `/queue-calls`, tautkan ke `/visits` lewat `visit.id` bila perlu detail |
| Riwayat kedatangan nasabah di CRM IONBIT (siapa datang ke cabang mana, tanggal berapa) | `/ionbit-visits` |

---

## 6. Endpoint

### 6.1 `GET /me`

Informasi kunci yang dipakai dan jam server. Pakai untuk cek koneksi atau health check.

### 6.2 `GET /branches`

Daftar cabang. Kunci yang dibatasi satu cabang hanya melihat cabang itu.

```json
{
  "data": [
    {
      "id": "50cedffb-efc4-49cc-ad55-98e5b278ae8f",
      "crm_outlet_id": 12,
      "rei_branch_id": 164,
      "code": "PST",
      "name": "RAJA EMAS - JAKARTA UTARA - BATAVIA PIK",
      "address": "Rukan Golf Island Blok C No.36, Pantai Indah Kapuk, Jakarta Utara.",
      "city": "JAKARTA UTARA",
      "phone": "0822-9999-5125",
      "opening_hours": "10.00 - 21.00 WIB",
      "opening_note": "BUKA SETIAP HARI",
      "maps_url": "https://maps.app.goo.gl/…",
      "gold_price_per_gram": 2050000,
      "gold_price_updated_at": "2026-11-27T06:14:42.329Z",
      "counter_count": 1
    }
  ]
}
```

**Data cabang dari API-REI.** Nama, alamat, telepon, jam buka, dan tautan peta diambil dari API-REI (daftar cabang di website) setiap 6 jam, karena data itulah yang paling akurat. `rei_branch_id` adalah ID cabang di REI. Bila `rei_branch_id` masih `null`, data cabang itu masih mengikuti CRM IONBIT, dan `opening_hours`, `opening_note`, `maps_url` bernilai `null`. Daftar cabang mana yang ada dan `city` tetap mengikuti CRM.

`crm_outlet_id` adalah ID outlet di CRM IONBIT, dan `crm_cs_id` (di `staff`) adalah ID customer service di sana. CRM NEW harus menyimpan ID lama ini. Keduanya ikut di setiap `branch` dan `staff` pada `/customers` dan `/visits`, jadi tidak perlu mencocokkan lewat nama. Nilainya `null` bila cabang belum ditautkan, atau bila petugas bukan CS dari CRM (misalnya admin). Pakai `/branches` sebagai acuan tautan terbaru, karena perubahan tautan tidak menggeser `updated_at` kunjungan.

### 6.3 `GET /customers`

Transaksi akun demo **tidak dihitung** di `/customers`, dan orang yang hanya punya transaksi demo tidak muncul.

Daftar pelanggan, diurutkan dari yang paling lama berubah (`updated_at` naik, lalu `nik`).

| Parameter | Tipe | Keterangan |
|---|---|---|
| `updated_since` | waktu | Hanya pelanggan yang berubah pada atau sesudah waktu ini (inklusif) |
| `cursor` | teks | `next_cursor` dari halaman sebelumnya |
| `limit` | 1–200 | Default 100 |
| `nik` | teks | Cari satu pelanggan: NIK, `SIM-…`, atau `PASPOR-…` |
| `phone` | teks | Cari nomor HP dalam format apa pun (`0812…`, `+62 812-…`, `62812…`) |

Contoh: `GET /customers?updated_since=2026-11-01T00:00:00%2B07:00&limit=200`

```json
{
  "data": [
    {
      "nik": "3171012345678901",
      "id_type": "ktp",
      "id_number": "3171012345678901",
      "nationality": "INDONESIA",
      "name": "SITI RAHAYU",
      "birth_date": "1990-05-17",
      "address": "JL. MAWAR NO. 5, KEL. SUKAMAJU, KOTA BANDUNG",
      "phone": "081234567890",
      "phone_e164": "+6281234567890",
      "identity": {
        "verified": true,
        "verified_at": "2026-11-24T03:12:10.000Z",
        "reference": "IDV-20261124-0001"
      },
      "first_visit_at": "2026-11-24T03:10:00.000Z",
      "last_visit_at": "2026-11-26T07:45:00.000Z",
      "first_branch": { "id": "50ce…", "crm_outlet_id": 12, "code": "PST", "name": "RAJA EMAS - PUSAT" },
      "last_branch":  { "id": "50ce…", "crm_outlet_id": 12, "code": "PST", "name": "RAJA EMAS - PUSAT" },
      "branches_visited": [{ "id": "50ce…", "crm_outlet_id": 12, "code": "PST", "name": "RAJA EMAS - PUSAT" }],
      "last_staff": { "id": "0a9d…", "crm_cs_id": 345, "name": "CS SATU" },
      "acquisition_source": "Instagram",
      "last_cancellation": {
        "visit_id": "7b1e…",
        "visit_number": "RE/2026/00012",
        "transaction_type": "jual",
        "branch": { "id": "50ce…", "crm_outlet_id": 12, "code": "PST", "name": "RAJA EMAS - PUSAT" },
        "cancel_reason": "Harga belum cocok",
        "reason_code": "harga_tidak_cocok",
        "reason": "Harga belum cocok",
        "note": null,
        "by": "customer",
        "by_name": null,
        "at": "2026-11-26T08:02:00.000Z"
      },
      "stats": {
        "visit_count": 2,
        "sold_count": 1,
        "checked_count": 0,
        "cancelled_by_customer_count": 1,
        "cancelled_count": 0,
        "in_progress_count": 0,
        "sold_item_count": 2,
        "sold_net_weight_g": 14.98,
        "sold_fine_gold_g": 13.731,
        "sold_value": 27461020,
        "paid_value": 27461020,
        "bought_count": 0,
        "bought_bar_count": 0,
        "bought_value": 0,
        "bought_paid_value": 0,
        "average_rating": 5,
        "rating_count": 1,
        "last_sold_at": "2026-11-24T03:10:00.000Z",
        "last_bought_at": null,
        "visit_count_by_type": { "jual": 2, "cek": 0, "beli": 0, "tukar": 0 }
      },
      "review": {
        "rated_on_tablet": true,
        "google_reviewed": true,
        "google_review_requested": true,
        "last_google_reviewed_at": "2026-11-24T05:10:00.000Z"
      },
      "created_at": "2026-11-24T03:10:00.000Z",
      "updated_at": "2026-11-27T16:58:22.285Z"
    }
  ],
  "has_more": false,
  "next_cursor": null,
  "next_updated_since": "2026-11-27T16:57:38.662Z"
}
```

### 6.4 `GET /customers/{nik}`

Satu pelanggan. Tambahkan `?include=visits` untuk menyertakan semua kunjungannya secara lengkap (format sama dengan 6.5, tanpa transaksi demo) di field `visits`. Untuk SIM atau paspor, pakai nilai `nik` apa adanya, misalnya `/customers/PASPOR-X1234567`. Respons `404` bila NIK tidak ada, atau bila pelanggan tidak pernah datang ke cabang yang diizinkan kunci.

### 6.4a `GET /google-reviews`

Status ulasan Google Maps per pelanggan, untuk kampanye ulasan (misalnya mengirim permintaan ulasan hanya ke yang
belum). Satu baris per pelanggan, diurutkan `updated_at` naik lalu `nik`, dengan pola sinkronisasi yang sama seperti
`/customers` (`updated_since`, `cursor`, `next_updated_since`). Pelanggan muncul lagi saat status ulasannya berubah.

Pelanggan dianggap **sudah mengulas** bila CS menandai salah satu kunjungannya *Sudah mengulas* (wajib dengan foto
ulasan yang sudah diposting), atau ia sudah dikenal sebagai pengulas: dari CRM IONBIT atau dari kunjungan sebelumnya.
Google tidak memberi tahu siapa yang mengulas, jadi status ini selalu dari konfirmasi petugas.

| Parameter | Keterangan |
|---|---|
| `updated_since`, `cursor`, `limit` | Sama dengan `/customers` (maks. 200) |
| `reviewed` | `true` = hanya yang sudah mengulas, `false` = hanya yang belum |
| `branch` | Kode atau id cabang: hanya pelanggan yang pernah datang ke cabang itu (kunci per cabang selalu dibatasi ke cabangnya) |
| `nik`, `phone` | Cari satu pelanggan |

```json
{
  "data": [
    {
      "nik": "3171012345678901",
      "id_type": "ktp",
      "name": "SITI RAHAYU",
      "phone": "081234567890",
      "phone_e164": "+6281234567890",
      "ionbit_customer_id": 5521,
      "google_reviewed": true,
      "status": "sudah",
      "status_label": "Sudah mengulas",
      "known_from": "monitoring_cs",
      "reviewed_at": "2026-12-12T05:10:00.000Z",
      "reviewed_visit": {
        "id": "7f0c…",
        "number": "RE/2026/00077",
        "branch": { "crm_outlet_id": 12, "code": "PTJ", "name": "RAJA EMAS - PETOJO" }
      },
      "proof_url": "https://monitor-cs.rajaemas.cloud/files/ulasan/2026-12-12/1797036347784-e90e5297.jpg",
      "last_requested_at": "2026-12-12T04:58:00.000Z",
      "visit_count": 3,
      "last_visit_at": "2026-12-12T04:20:00.000Z",
      "last_branch": { "crm_outlet_id": 12, "code": "PTJ", "name": "RAJA EMAS - PETOJO" },
      "updated_at": "2026-12-12T05:10:00.412Z"
    }
  ],
  "has_more": false,
  "next_cursor": null,
  "next_updated_since": "2026-12-12T05:30:00.000Z"
}
```

| Field | Arti |
|---|---|
| `google_reviewed` | `true` = sudah mengulas di Google Maps |
| `status` | `sudah`, `diminta` (pernah dikirimi permintaan ulasan, belum dikonfirmasi), atau `belum` |
| `known_from` | `monitoring_cs` = CS menandainya di kunjungan `reviewed_visit`; `history` = sudah dikenal sebelumnya (CRM IONBIT / catatan lama) tanpa kunjungan yang menandai di sini; `null` bila belum mengulas |
| `reviewed_at`, `reviewed_visit` | Kapan dan di kunjungan mana (cabangnya = Google Maps cabang yang diulas) CS menandai terakhir kali |
| `proof_url` | **Foto bukti ulasan** yang diambil CS. Link langsung ke gambar (tanpa kunci API), tidak bisa ditebak. `null` untuk tanda sebelum fitur foto ada dan untuk riwayat IONBIT |
| `ionbit_customer_id` | ID pelanggan di CRM IONBIT bila dikenali saat datang |

Kunci yang dibatasi ke satu cabang hanya melihat kunjungan di cabangnya. Pelanggan yang mengulas di cabang lain
tetap `google_reviewed: true`, tetapi `reviewed_visit` dan `proof_url` kosong.

Foto bukti per kunjungan juga ada di `/visits` (`google_review.proof_url`).

### 6.5 `GET /visits`

Daftar kunjungan (transaksi), diurutkan `updated_at` naik lalu `id`.

| Parameter | Tipe | Keterangan |
|---|---|---|
| `updated_since` | waktu | Hanya yang berubah pada atau sesudah waktu ini |
| `cursor` | teks | `next_cursor` dari halaman sebelumnya |
| `limit` | 1–100 | Default 50. Kunjungan lebih besar karena berisi item dan titik XRF. |
| `status` | teks | Satu atau beberapa, dipisah koma: `aktif`, `batal`, `dicek`, `menunggu_validasi`, `menunggu_pembayaran`, `dibayar`, `lunas` |
| `outcome` | teks | Satu atau beberapa, dipisah koma: `sold` (jadi), `cancelled_by_customer`, `cancelled` (tidak jadi), `checked`, `in_progress` |
| `reason_code` | teks | Hanya yang tidak jadi dengan kode alasan ini, misalnya `harga_tidak_cocok` (daftar kode di 7.2a) |
| `exclude_demo` | `true` | Tanpa transaksi akun demo. **Disarankan untuk CRM produksi.** |
| `branch` | teks | Kode cabang (`PST`) atau id cabang |
| `customer_nik` | teks | Kunjungan satu pelanggan |
| `type` | teks | Jenis transaksi: `jual`, `cek`, `beli`, `tukar` |
| `subtype` | teks | Dua jenis jual: `jual_perhiasan` atau `buyback_lm`. Transaksi jual sebelum pemisahan ini tidak ikut; untuk semuanya pakai `type=jual` |
| `created_from` / `created_to` | waktu | Rentang waktu mulai dilayani, `[from, to)` |

Contoh satu kunjungan (dipotong pada item kedua):

```json
{
  "id": "6da4b0c2-f52e-4c32-9a51-1f0f6f1d2b7e",
  "number": "RE/2026/00012",
  "customer_nik": "3171012345678901",
  "customer_snapshot": {
    "id_type": "ktp",
    "id_number": "3171012345678901",
    "nationality": "INDONESIA",
    "name": "SITI RAHAYU",
    "phone": "081234567890",
    "phone_e164": "+6281234567890",
    "birth_date": "1990-05-17",
    "address": "JL. MAWAR NO. 5, KEL. SUKAMAJU, KOTA BANDUNG"
  },
  "branch": { "id": "50ce…", "crm_outlet_id": 12, "code": "PST", "name": "RAJA EMAS - PUSAT" },
  "counter": { "id": "8b1e…", "name": "Counter 1" },
  "staff": { "id": "0a9d…", "crm_cs_id": 345, "nip": "ema.0223004", "name": "CS SATU" },
  "transaction_type": "jual",
  "transaction_subtype": "jual_perhiasan",
  "transaction_type_label": "Jual Perhiasan",
  "status": "lunas",
  "status_label": "Selesai",
  "step": "selesai",
  "step_label": "Selesai",
  "outcome": "sold",
  "deal": true,
  "cancel_reason": null,
  "invalidation": null,
  "cancellation": null,
  "is_demo": false,
  "gold_price_per_gram": 2000000,
  "price_list": { "…": "daftar harga yang dibekukan, lihat 7.3" },
  "survey": { "source": "Instagram", "ownership": "Milik sendiri", "declared_item_count": 2 },
  "identity_check": {
    "result": "verified",
    "reference": "IDV-20261124-0001",
    "checked_at": "2026-11-24T03:00:00.000Z",
    "reused_from_previous_visit": false,
    "override_reason": null
  },
  "ownership": { "status": "Milik sendiri", "owner_name": null, "relationship": null, "acquired_from": "Beli di toko emas" },
  "documents": [
    { "kind": "kepemilikan", "title": "Surat Pernyataan Kepemilikan, Asal-Usul, dan Keabsahan Barang", "number": "SKK/2026/00012",
      "url": "https://monitor-cs.rajaemas.cloud/dokumen/…", "signed_at": "2026-11-24T03:20:00.000Z", "content_hash": "5f1c…" },
    { "kind": "persetujuan", "title": "Surat Persetujuan Transaksi Jual Beli Emas", "number": "SPT/2026/00012",
      "url": "https://monitor-cs.rajaemas.cloud/dokumen/…", "signed_at": "2026-11-24T03:30:00.000Z", "content_hash": "a93e…" }
  ],
  "items": [
    {
      "id": "48199b11-…",
      "no": 1,
      "type": "Perhiasan",
      "bar_product": null,
      "name": "Cincin",
      "condition": "Baik",
      "sub_items": [],
      "report_code": "RPT-…",
      "report_url": "https://monitor-cs.rajaemas.cloud/laporan/48199b11-….xxxx",
      "final_phase": "validasi",
      "final": {
        "gross_weight_g": 5.18,
        "weight_source": "kamera",
        "non_gold_weight_g": 0.2,
        "net_weight_g": 4.98,
        "purity_au_pct": 74.95,
        "purity_source": "Rata-rata XRF (2 titik)",
        "karat": 17,
        "fine_gold_g": 3.733,
        "price_class": "K17",
        "price_per_gram": 1499000,
        "value": 7465020,
        "xrf_points": [
          { "au_pct": 75.0, "elements": { "Au": 75.0, "Ag": 12.1, "Cu": 12.9 }, "measured_at": "2026-11-24T03:30:00.000Z" },
          { "au_pct": 74.9, "elements": { "Au": 74.9 }, "measured_at": "2026-11-24T03:31:00.000Z" }
        ],
        "water_scale": [
          { "au_pct": 75.1, "density_g_cm3": 15.6, "weight_in_air_g": 5.18, "weight_in_water_g": 4.849,
            "purity_from": "device", "source": "rs232", "device": "tws-153", "measured_at": "2026-11-24T03:32:00.000Z" }
        ],
        "tray_photo_url": "https://monitor-cs.rajaemas.cloud/files/…",
        "scale_photo_url": "https://monitor-cs.rajaemas.cloud/files/…"
      },
      "initial":    { "…": "format sama dengan final, hasil tahap awal (estimasi)" },
      "validation": { "…": "format sama dengan final, hasil tahap validasi" }
    }
  ],
  "totals": {
    "item_count": 2,
    "net_weight_g": 14.98,
    "fine_gold_g": 13.731,
    "estimate_value": 27516000,
    "final_value": 27473020,
    "stamp_duty": 12000,
    "bank_fee": 0,
    "nota_total": 27461020
  },
  "payout": { "bank": "BCA", "account_last4": "7890", "account_holder": "SITI RAHAYU" },
  "payment": { "method": "transfer", "cash_received": null, "cash_amount": null, "transfer_amount": null, "paid_by": "FINANCE 1" },
  "purchased_bars": [],
  "rating": 5,
  "rating_comment": "Pelayanan cepat",
  "google_review": { "status": "sudah", "status_label": "Sudah mengulas", "requested_at": "2026-11-24T03:46:00.000Z", "reviewed_at": "2026-11-24T05:10:00.000Z", "proof_url": "https://monitor-cs.rajaemas.cloud/files/ulasan/2026-11-24/1764000000000-abcd1234.jpg" },
  "nota_url": "https://monitor-cs.rajaemas.cloud/nota/6da4b0c2-….xxxx",
  "check_result_url": null,
  "created_at": "2026-11-24T03:10:00.000Z",
  "approved_at": "2026-11-24T03:20:00.000Z",
  "signed_at": "2026-11-24T03:30:00.000Z",
  "paid_at": "2026-11-24T03:40:00.000Z",
  "received_at": null,
  "completed_at": "2026-11-24T03:40:00.000Z",
  "cancelled_at": null,
  "whatsapp_sent_at": "2026-11-24T03:45:05.000Z",
  "updated_at": "2026-11-27T16:58:22.285Z"
}
```

### 6.6 `GET /visits/{id}`

Satu kunjungan. `{id}` boleh berupa salah satu:
- UUID kunjungan, atau
- nomor nota dengan `/` diganti `-`, misalnya `RE-2026-00012` untuk nota `RE/2026/00012`.

### 6.7 `GET /queue-calls`

Data antrian yang diterima Monitoring CS: setiap tiket yang dipanggil mesin antrian (atau diketik CS) ke sebuah
counter, kapan dipanggil, kapan layanan dimulai, dan kunjungan (transaksi) yang melayaninya. Satu baris per panggilan.
Sinkronisasi bertahap sama seperti `/visits` (`updated_since`, `cursor`, `next_updated_since`), diurutkan `updated_at`
naik lalu `id`.

Panggilan muncul lagi saat berubah: dipanggil ulang, layanan dimulai, dilayani, diganti, atau dibatalkan, dan saat
kunjungan yang melayaninya berubah pelanggan, petugas, jenis, atau status. Identitas pelanggan diisi CS setelah tiket
dilayani, jadi `visit.customer` biasanya baru terisi pada tarikan berikutnya.

Data antrian tersedia sejak mesin antrian mulai mengirim panggilan ke Monitoring CS. Panggilan dari akun demo (latihan)
tidak ikut.

| Parameter | Keterangan |
|---|---|
| `updated_since`, `cursor`, `limit` | Sama dengan `/customers` (maks. 200, bawaan 100) |
| `branch` | Kode atau id cabang (kunci per cabang selalu dibatasi ke cabangnya) |
| `status` | Satu atau beberapa, dipisah koma: `called`, `served`, `superseded`, `cancelled` |
| `called_from`, `called_to` | Rentang waktu panggilan (`called_at`), ISO 8601; `called_to` tidak inklusif |
| `customer_nik` | Hanya tiket yang dilayani untuk pelanggan ini |
| `ticket` | Nomor tiket, mis. `A012` |

```json
{
  "data": [
    {
      "id": "0b6f…",
      "ticket": "A012",
      "service": "Jual Emas",
      "service_type": "jual",
      "service_subtype": null,
      "service_type_label": "Jual (buyback)",
      "source": "queue_machine",
      "status": "served",
      "status_label": "Dilayani",
      "recalls": 1,
      "called_at": "2026-12-13T02:10:04.000Z",
      "started_at": "2026-12-13T02:11:30.000Z",
      "expires_at": null,
      "served_at": "2026-12-13T02:11:41.000Z",
      "call_to_service_seconds": 97,
      "branch": { "id": "5a1e…", "crm_outlet_id": 12, "code": "PTJ", "name": "RAJA EMAS - PETOJO" },
      "counter": { "id": "9c3d…", "name": "Counter 1" },
      "staff": { "id": "e2f0…", "crm_cs_id": 345, "nip": "RE0123", "name": "DEWI LESTARI" },
      "visit": {
        "id": "7f0c…",
        "number": "RE/2026/00077",
        "type": "jual",
        "subtype": "jual_perhiasan",
        "status": "lunas",
        "status_label": "Lunas",
        "customer": { "nik": "3171012345678901", "name": "SITI RAHAYU" }
      },
      "updated_at": "2026-12-13T02:25:10.412Z"
    }
  ],
  "has_more": false,
  "next_cursor": null,
  "next_updated_since": "2026-12-13T02:30:00.000Z"
}
```

| Field | Arti |
|---|---|
| `ticket` | Nomor tiket antrian, seperti yang dikirim mesin antrian |
| `service`, `service_type` | Nama layanan dari mesin antrian, dan jenisnya bila dikenali: `jual`, `beli`, atau `cek` |
| `service_subtype` | Khusus `jual`: `jual_perhiasan` atau `buyback_lm`; `null` bila tiket tidak membedakannya. Jenis akhir yang dipilih CS ada di `visit.subtype` |
| `source` | `queue_machine` = dipanggil mesin antrian; `manual` = nomor tiket diketik CS di konsol |
| `status` | `called` = dipanggil, belum dilayani; `served` = dilayani (kunjungan dibuka); `superseded` = counter memanggil tiket lain sebelum yang ini dilayani; `cancelled` = dibatalkan mesin antrian atau CS |
| `recalls` | Berapa kali tiket dipanggil ulang ke counter yang sama |
| `called_at` | Waktu panggilan terakhir |
| `started_at` | CS menekan *Mulai layanan* di mesin antrian (pelanggan sudah di counter). Null bila mesin antrian cabang itu tidak mengirimnya |
| `expires_at` | Hanya untuk `called`: lewat waktu ini panggilan tidak lagi membuka kunjungan di counter. `called` yang sudah lewat `expires_at` = tiket tidak dilayani |
| `served_at`, `call_to_service_seconds` | Waktu kunjungan dibuka di counter, dan lamanya dari panggilan sampai kunjungan dibuka |
| `staff` | Petugas yang melayani (dari kunjungannya). Null bila belum dilayani |
| `visit` | Kunjungan yang melayani tiket; detail lengkap di `GET /visits/{id}`. `customer` null sampai CS mengisi identitas |

Waktu tunggu pelanggan sebelum dipanggil belum tersedia: mesin antrian tidak mengirim waktu tiket diambil.

### 6.8 `GET /ionbit-visits`

Kunjungan nasabah yang tercatat di **CRM IONBIT**: siapa datang ke cabang mana, tanggal berapa. API IONBIT tidak
menyediakan data antrian, jadi sumbernya adalah transaksi IONBIT (`GET /transactions` IONBIT). Satu baris di sini adalah
**satu nasabah di satu outlet pada satu tanggal**, beserta semua transaksi IONBIT-nya. Satu transaksi IONBIT berisi satu
produk, jadi satu kunjungan bisa punya beberapa transaksi.

Monitoring CS menarik seluruh riwayat IONBIT sekali (mulai 1 Juli 2024; tarikan awal ±2 jam setelah fitur ini aktif,
lihat `sync.backfill_finished_at`). Setelah itu, setiap 30 menit 3 hari terakhir ditarik ulang, dan sekali sehari 30 hari
terakhir. Sinkronisasi bertahap sama seperti `/visits` (`updated_since`, `cursor`, `next_updated_since`), diurutkan
`updated_at` naik lalu `id`. Kunjungan hanya muncul lagi bila isinya berubah di IONBIT. Bila semua transaksinya hilang
dari IONBIT, kunjungan muncul sekali lagi dengan `deleted: true`.

| Parameter | Keterangan |
|---|---|
| `updated_since`, `cursor`, `limit` | Sama dengan `/customers` (maks. 200, bawaan 100) |
| `branch` | Kode atau id cabang Monitoring CS; cabang harus tertaut ke outlet IONBIT (`crm_outlet_id`). Kunci per cabang selalu dibatasi ke cabangnya |
| `ionbit_outlet_id` | Id outlet di IONBIT |
| `ionbit_customer_id` | Id nasabah di IONBIT |
| `phone` | Nomor HP dalam bentuk apa pun (`08…`, `628…`, `+62 8…`) |
| `date_from`, `date_to` | Tanggal kunjungan `YYYY-MM-DD`, keduanya inklusif |

```json
{
  "data": [
    {
      "id": "123:50:2025-06-02",
      "source": "ionbit",
      "date": "2025-06-02",
      "date_suspect": false,
      "recorded_at": "2025-06-02T07:22:10.000Z",
      "customer": { "ionbit_customer_id": 123, "name": "Budi Santoso", "phone": "08123456789", "phone_e164": "+628123456789", "nik": null },
      "outlet": { "ionbit_outlet_id": 50, "name": "REI - Bali 2" },
      "branch": { "id": "5a1e…", "crm_outlet_id": 50, "code": "BL2", "name": "RAJA EMAS - BALI 2" },
      "staff": [{ "crm_cs_id": 5, "name": "Siti" }],
      "transaction_count": 2,
      "total": 10000000,
      "grand_total": 10100000,
      "transactions": [
        {
          "id": 98765,
          "code": "TRX-20250602-0001",
          "type": { "id": 1, "name": "Jual" },
          "product": { "id": 7, "name": "Emas Antam 5gr", "sku": "ANT-5" },
          "qty": 1,
          "total": 5000000,
          "grand_total": 5050000,
          "reference": { "id": 3, "name": "Instagram" },
          "customer_service": { "id": 5, "name": "Siti" },
          "created_at": "2025-06-02T14:22:10+07:00"
        }
      ],
      "deleted": false,
      "updated_at": "2026-12-15T10:02:11.418Z"
    }
  ],
  "has_more": true,
  "next_cursor": "WyIyMDI2LTEyLTE1…",
  "next_updated_since": null,
  "sync": { "backfill_until": "2026-12-14", "backfill_finished_at": "2026-12-15T12:10:00.000Z", "last_run_at": "2026-12-15T12:40:00.000Z", "last_error": null, "visits": 401234 }
}
```

| Field | Arti |
|---|---|
| `id` | Kunci kunjungan: `<ionbit_customer_id>:<ionbit_outlet_id>:<tanggal>`, atau `trx:<id transaksi>` bila transaksi IONBIT tanpa nasabah |
| `date`, `date_suspect` | Tanggal kunjungan seperti diketik di IONBIT. `date_suspect` = `true` bila jelas keliru (sebelum 1 Juli 2024 atau di masa depan, mis. 1957); baris itu tetap disajikan |
| `recorded_at` | Waktu transaksi pertama kunjungan itu dicatat di IONBIT |
| `customer.nik` | NIK bila nasabah ini sudah dikenali Monitoring CS (CS pernah melayaninya dan mencocokkannya ke IONBIT); selain itu `null` |
| `branch` | Cabang Monitoring CS yang tertaut ke outlet ini; `null` bila outletnya bukan toko yang tertaut (Shopee, event, …) |
| `staff` | CS IONBIT yang mencatat transaksi kunjungan ini, dengan `crm_cs_id` yang sama dengan `staff.crm_cs_id` di `/visits` |
| `transactions[].id` | Id transaksi IONBIT: kunci `('ionbit', id)` di CRM NEW (lihat 5.4) |
| `deleted` | Semua transaksi kunjungan ini sudah tidak ada di IONBIT |
| `sync` | Kemajuan tarikan dari IONBIT. Selama `backfill_finished_at` masih `null`, riwayat lama belum lengkap |

Catatan:

- Data ini **milik CRM IONBIT** (5.4). Simpan dengan `sumber = 'ionbit'` dan jangan digabung dengan `/visits` lewat
  tanggal atau nama. Sejak tanggal mulai sebuah cabang memakai Monitoring CS, kunjungan counter cabang itu diambil dari
  `/visits`; bila toko masih mengisi IONBIT juga, kunjungan yang sama akan muncul di keduanya.
- Pengunjung yang antre lalu tidak bertransaksi tidak tercatat di IONBIT, jadi tidak ada di sini. Untuk itu pakai
  `/queue-calls` (sejak mesin antrian terhubung ke Monitoring CS).

---

## 7. Kamus data

### 7.1 Pelanggan

| Field | Arti |
|---|---|
| `nik` | Kunci unik pelanggan: NIK KTP 16 digit, atau `SIM-<nomor>` / `PASPOR-<nomor>`. **Simpan sebagai teks minimal 32 karakter**, bukan angka atau kolom 16 karakter. |
| `id_type`, `id_number` | Dokumen identitas (`ktp`, `sim`, `paspor`) dan nomornya tanpa awalan. Orang yang datang dengan KTP lalu paspor tercatat sebagai dua pelanggan. |
| `nationality` | Kewarganegaraan; `INDONESIA` untuk KTP dan SIM |
| `address` | Alamat terakhir, sesuai kartu identitas atau diisi CS (bisa `null` untuk data lama) |
| `name` | Nama sesuai KTP. Bila identitas terverifikasi, nama mengikuti data kependudukan dan tidak berubah meskipun petugas mengetik berbeda. |
| `birth_date` | Tanggal lahir (bisa `null` untuk data lama) |
| `phone`, `phone_e164` | Nomor HP terakhir yang diberikan pelanggan |
| `identity.verified` | `true` bila NIK, nama, dan tanggal lahir sudah dicocokkan ke data kependudukan (Dukcapil) |
| `first_visit_at` / `last_visit_at` | Kunjungan pertama dan terakhir, termasuk yang batal |
| `branches_visited` | Semua cabang yang pernah dikunjungi |
| `last_staff` | Petugas CS yang terakhir melayani |
| `acquisition_source` | Jawaban survei "tahu Raja Emas dari mana" yang pertama kali diisi: `Kebetulan lewat`, `Dari keluarga/teman`, `Instagram`, `TikTok`, `Google Maps`, `Lainnya` |
| `last_cancellation` | Transaksi terakhir yang tidak jadi beserta alasannya (lihat 7.2a), `null` bila belum pernah. Kode `salah_input` tidak dihitung. Tetap terisi meskipun pelanggan kemudian jadi bertransaksi; bandingkan `at` dengan `stats.last_sold_at` dan `stats.last_bought_at` |
| `stats.visit_count` | Semua kunjungan |
| `stats.sold_count` | Pelanggan **menjual** emas ke toko (`jual` dan `tukar`) dan nota terbit |
| `stats.checked_count` | Cek Emas yang selesai |
| `stats.cancelled_by_customer_count` | Pelanggan menolak estimasi harga |
| `stats.cancelled_count` | Dibatalkan petugas, misalnya pelanggan pergi |
| `stats.sold_value` | Total nilai nota penjualan oleh pelanggan, termasuk yang belum dibayarkan |
| `stats.paid_value` | Bagian dari `sold_value` yang **sudah dibayarkan ke pelanggan** (transfer atau tunai) |
| `stats.bought_count` / `bought_bar_count` | Pelanggan **membeli** emas dari toko (`beli`): jumlah transaksi dan jumlah keping |
| `stats.bought_value` | Total nilai pembelian oleh pelanggan, termasuk yang belum dibayar |
| `stats.bought_paid_value` | Bagian dari `bought_value` yang **sudah dibayar pelanggan ke toko** |
| `stats.last_sold_at` / `last_bought_at` | Waktu kunjungan terakhir pelanggan menjual / membeli, `null` bila belum pernah |
| `stats.sold_net_weight_g` / `sold_fine_gold_g` | Total berat bersih dan emas murni yang dijual |
| `stats.average_rating` | Rata-rata bintang 1–5 yang diberikan pelanggan di tablet |
| `stats.visit_count_by_type` | Jumlah kunjungan per jenis transaksi (`jual`, `cek`, `beli`, `tukar`) |
| `review.rated_on_tablet` | Pernah memberi bintang di tablet |
| `review.google_reviewed` | Petugas sudah mengonfirmasi pelanggan mengulas di Google Maps, atau pelanggan sudah dikenal sebagai pengulas (CRM IONBIT / kunjungan sebelumnya). Rincian dan foto bukti: `/google-reviews` |
| `review.google_review_requested` | Pelanggan sudah pernah diminta mengulas (link WA atau QR) |

> Jangan menjumlahkan `sold_value` dengan `bought_value` sebagai satu omzet: arah uangnya berlawanan.

> Kunci yang dibatasi satu cabang: `stats` dan daftar kunjungan **hanya dihitung dari cabang itu**.

### 7.2 Status kunjungan

```
Jual: aktif ──(tanda tangan BAST)──> menunggu_validasi ──(Head Store memvalidasi)──> menunggu_pembayaran ──(dana dibayarkan)──> lunas
        └──(tidak jadi)──> batal       └──(ditolak Head Store)──> batal
Beli: aktif ──(tanda tangan surat pembelian)──> menunggu_pembayaran ──(pembayaran diterima)──> dibayar ──(tanda tangan serah terima)──> lunas
        └──(tidak jadi)──> batal                  └──(tidak jadi membayar)──> batal
```

| `status` | `status_label` | Arti |
|---|---|---|
| `aktif` | Aktif | Pelanggan sedang dilayani di counter |
| `menunggu_validasi` | Menunggu validasi Head Store | Jual: BAST sudah ditandatangani, nota terbit |
| `menunggu_pembayaran` | Menunggu pembayaran | Jual: dana belum dibayarkan. Beli: pelanggan belum membayar |
| `dibayar` | Menunggu serah terima | Beli: sudah dibayar, emas belum diserahterimakan |
| `lunas` | Selesai | Jual: dana sudah dibayarkan. Beli: emas sudah diterima pelanggan |
| `dicek` | Selesai dicek | Cek Emas selesai (tanpa penjualan) |
| `batal` | Batal | Tidak jadi menjual / membeli |

`outcome` menyederhanakannya untuk CRM:

| `outcome` | Kapan |
|---|---|
| `sold` | Jadi: `menunggu_validasi`, `menunggu_pembayaran`, `dibayar`, atau `lunas`. Masih bisa berubah menjadi `cancelled` sebelum `lunas`; pakai `status=lunas` bila hanya perlu yang sudah selesai |
| `checked` | `dicek`: Cek Emas selesai. Tidak ada nota, harga, atau pembayaran; hasilnya di `items` dan `check_result_url` |
| `cancelled_by_customer` | Tidak jadi: pelanggan menekan **Tidak jadi** di tablet dan memilih alasannya |
| `cancelled` | Tidak jadi: dicatat petugas, atau ditolak Head Store |
| `in_progress` | Masih `aktif` |

`deal` meringkasnya lagi: `true` = jadi, `false` = tidak jadi, `null` = masih berjalan atau Cek Emas.

**Diinvalidasi.** Transaksi yang sudah dibayar bisa dinyatakan tidak berlaku oleh Head Store atau admin, misalnya karena salah input atau emasnya bermasalah. `status`, `outcome`, dan `deal` tidak berubah karena uangnya sudah berpindah, tetapi `invalidation` terisi: `{ "reason": "…", "by_name": "…", "at": "…" }`. Nota dan surat transaksi itu tertulis **TIDAK BERLAKU**. Untuk laporan penjualan, lewati kunjungan yang `invalidation`-nya tidak `null`.

### 7.2a Alasan tidak jadi

Setiap transaksi yang tidak jadi (jual maupun beli) membawa `cancellation`:

```json
"outcome": "cancelled_by_customer",
"deal": false,
"cancel_reason": "Harga belum cocok",
"cancellation": {
  "reason_code": "harga_tidak_cocok",
  "reason": "Harga belum cocok",
  "note": null,
  "by": "customer",
  "by_name": null,
  "at": "2026-12-03T08:15:00.000Z"
}
```

| `reason_code` | Alasan | Berlaku untuk |
|---|---|---|
| `harga_tidak_cocok` | Harga belum cocok | jual, beli |
| `banding_tempat_lain` | Ingin membandingkan dengan tempat lain | jual, beli |
| `hasil_tidak_sesuai` | Berat / kadar tidak sesuai perkiraan | jual |
| `stok_tidak_ada` | Jenis / gramasi yang dicari tidak ada | beli |
| `dana_belum_cukup` | Dana belum cukup | beli |
| `cara_bayar` | Cara pembayaran tidak sesuai | jual, beli |
| `pikir_dulu` | Masih pikir-pikir / diskusi keluarga | jual, beli |
| `berubah_pikiran` | Berubah pikiran | semua |
| `proses_lama` | Proses terlalu lama | semua |
| `dokumen_kurang` | Identitas / bukti kepemilikan tidak lengkap (dicatat petugas) | jual, beli |
| `tanpa_surat_kuasa` | Emas bukan milik pribadi dan tidak ada Surat Kuasa (dicatat petugas) | jual |
| `tolak_bongkar` | Pelanggan tidak bersedia perhiasannya dibongkar setelah uji XRF pertama (dicatat otomatis) | jual |
| `emas_tidak_memenuhi` | Emas tidak memenuhi syarat (dicatat petugas) | jual, cek |
| `salah_input` | Salah input / transaksi ganda (dicatat petugas). **Abaikan dalam analisis.** | semua |
| `lainnya` | Lihat `note` | semua |
| `ditolak_head_store` | Ditolak Head Store, alasannya di `note` | jual |

- `by`: `customer` (dipilih pelanggan di tablet), `staff` (dicatat petugas), atau `head_store`.
- `step` menunjukkan di tahap mana pelanggan berhenti. `items` / `purchased_bars` tetap berisi emas yang sempat diperiksa atau dipilih, dan `totals.estimate_value` nilai yang ditawarkan.
- Transaksi batal sebelum fitur ini: alasan ketikan petugas masuk ke `note` dengan kode `lainnya`. Bila pelanggan menolak di tablet, `reason_code` bernilai `null`.

`step` adalah tahap layar saat ini. Jual: `welcome` → `cek` (cek emas) → `persetujuan` → `validasi` → `tinjau` → `pembayaran` → `selesai`. Beli: `welcome` → `produk` → `persetujuan` → `pembayaran` → `tanda_terima` → `selesai`. Cek Emas: `welcome` → `cek` → `selesai`.

`received_at` adalah waktu pelanggan menandatangani serah terima. Untuk `jual` nilainya `null`, karena penjualan selesai begitu dana dibayarkan (`paid_at`). Hanya transaksi jual lama yang masih berisi.

### 7.3 Item dan cara menghitung nilai

Setiap item diukur dalam dua tahap:
- **awal** (`initial`): estimasi yang ditunjukkan ke pelanggan sebelum ia setuju.
- **validasi** (`validation`): pengukuran ulang sebelum BAST.

`final` adalah tahap yang dipakai untuk harga. Nilainya **validasi** bila validasi sudah punya berat dan titik XRF atau hasil timbangan air, selain itu **awal**. Tahap yang dipakai tertulis di `final_phase`.

| Field | Rumus |
|---|---|
| `weight_source` | Asal berat: `rs232` = langsung dari timbangan, `kamera` = dibaca dari foto layar timbangan, `manual` = diketik petugas |
| `sub_items[]` | Bagian bernama di dalam satu item (`no`, `name`, `weight_g`), misalnya liontin pada kalung. Beratnya **sudah termasuk** dalam item; jangan dijumlahkan lagi. |
| `net_weight_g` | `gross_weight_g − non_gold_weight_g` (tidak kurang dari 0), dibulatkan 3 desimal |
| `purity_au_pct` | Kadar yang dipakai untuk harga. Bawaan: rata-rata `au_pct` semua titik XRF tahap itu (2 desimal). Petugas bisa memilih **satu titik XRF** atau **satu hasil timbangan air** sebagai gantinya — lihat `purity_source` |
| `purity_source` | Pengukuran yang dipakai: `Rata-rata XRF (n titik)`, `XRF titik n`, atau `Timbangan air #n`. Perhiasan yang dibongkar diuji dua kali: `Rata-rata XRF 2 (n titik)`, `XRF 1 titik n`, `XRF 2 titik n`. Selain itu: `Diketik petugas (alasan)`, dan `Kode LM …` untuk logam mulia yang dicek lewat kodenya tanpa XRF dan timbangan air. Ini teks untuk ditampilkan, jangan dipakai sebagai kode |
| `water_scale[]` | Hasil timbangan air (density meter Alfa Mirage / Matsuhaku TWS-153): `au_pct`, `density_g_cm3`, berat di udara/air, `purity_from` (`device` = kadar dari alat, `density` = dihitung dari massa jenis), `source` (`rs232` / `kamera` / `manual`, artinya sama dengan `weight_source`) |
| `karat` | `floor(kadar × 24 ÷ 100)`; kadar ≥ 99% dianggap 24K |
| `fine_gold_g` | `net_weight_g × purity_au_pct ÷ 100` |
| `price_class` | Baris daftar harga yang dipakai: kadar ≥ 99,90% → `K24*`, 99,50–99,89% → `K24 (99.5%)`, di bawahnya pita karat dibulatkan ke bawah (`K23` … `K5`). Logam mulia: nama produk (`LM ANTAM BARU`, dst.), atau kelas di [tabel logam mulia](#kelas-harga-logam-mulia) |
| `price_per_gram` | Harga per gram untuk `price_class` dari `price_list` kunjungan |
| `value` | `round(net_weight_g × price_per_gram)` |

#### Kelas harga logam mulia

Selain nama produk, `price_class` logam mulia pada transaksi jual bisa berisi:

| `price_class` | Kapan | `price_per_gram` |
|---|---|---|
| `K24* + Rp10.000 (LM brand lain)` | Brand selain Raja Emas dan ANTAM, kondisi bagus | harga `K24*` + Rp10.000 |
| `K24* + Rp10.000 (LM tidak dikenal)` | Merek tidak dikenal, kondisi bagus | harga `K24*` + Rp10.000 |
| `K24*`, `K24 (99.5%)`, `K23`, dst. | LM rusak, semua merek: kelas karat seperti perhiasan | harga kelas itu |
| `Pilih produk LM` | Masih diperiksa, produk belum dipilih petugas | `null` |

Kelas `K5 (diterima hanya setelah dibongkar & uji XRF 2)` dengan harga `null` bisa muncul pada item yang belum selesai diperiksa. Sejak 1.16.0, LM rusak kelas `K24*`, `K24 (99.5%)`, dan `K23` harus dikonfirmasi Head Store sebelum transaksi bisa lanjut. Status konfirmasinya tidak dikirim lewat API: selama menunggu, kunjungan tetap `in_progress` di `step` `cek` atau `validasi`.

Total kunjungan:
- `estimate_value`: jumlah `value` tahap awal, yaitu estimasi yang disetujui pelanggan.
- `final_value`: jumlah `value` final (nilai emas, sebelum potongan).
- `stamp_duty`: jual: biaya materai Rp12.000 (e-meterai, atau materai tempel dari toko) yang dipotong dari nilai emas. `0` untuk beli, cek emas, surat dengan materai yang dibawa pelanggan sendiri, transaksi jual di bawah Rp5.000.000, dan transaksi jual yang dimulai sebelum 22 Des 2026.
- `bank_fee`: jual: biaya admin bank bila dana ditransfer ke rekening selain BCA — Rp6.500, atau Rp2.500 ke blu (Bank Digital BCA) dan BCA Syariah — dan nilai emas di bawah Rp20.000.000 (`nota_total` = `final_value` − `stamp_duty` − `bank_fee`). `0` untuk tunai, rekening BCA, Rp20 juta ke atas, beli, cek emas, dan transaksi yang dimulai sebelum aturan ini.
- `nota_total`: jumlah di nota yang dibayarkan, dikunci saat BAST ditandatangani. **Pakai `nota_total` untuk nilai transaksi di CRM.**

`price_list` adalah daftar harga resmi Raja Emas (dari api-harga) yang **dibekukan saat kunjungan dibuat**: `source`, `updated_at`, `region_karat`, `region_bars`, `karat` (kelas → Rp/gram), dan `bars` (produk logam mulia → Rp/gram). Harga yang berubah setelahnya tidak memengaruhi kunjungan itu. `gold_price_per_gram` = harga `K24*` saat itu. Untuk item logam mulia, `items[].bar_product` berisi produk yang dipilih petugas.

Kunjungan lama (sebelum daftar harga resmi dipakai) punya `price_list: null` dan dihitung dengan rumus lama: `value = net_weight_g × purity_au_pct ÷ 100 × gold_price_per_gram`.

### 7.4 Jenis transaksi, ulasan, dan kepemilikan

| Field | Arti |
|---|---|
| `transaction_type` | Jenis transaksi dari sisi pelanggan: `jual` = pelanggan menjual emas ke toko (buyback), `cek` = **Cek Emas**: hanya memeriksa berat & kadar (`gold_price_per_gram`, `price_per_gram`, dan `value` bernilai `null`; `step` `welcome` → `cek` → `selesai`), `beli` = pelanggan **membeli emas** di counter, LM Raja Emas atau brand lain (lihat `purchased_bars`), `tukar` = tukar tambah (label). Untuk `beli`, `items` kosong dan `step` berjalan `welcome` → `produk` → `persetujuan` → `pembayaran` → `tanda_terima` → `selesai`. |
| `transaction_subtype` | Khusus `jual`: `jual_perhiasan` = **Jual Perhiasan** (perhiasan, koin, lainnya; tanpa logam mulia), `buyback_lm` = **Buyback LM** (hanya logam mulia). `null` untuk jenis lain dan transaksi jual sebelum pemisahan ini, yang bisa berisi keduanya. Pelanggan yang menjual perhiasan dan logam mulia sekaligus tercatat sebagai dua kunjungan |
| `transaction_type_label` | Teks jenis transaksi. Untuk `jual`: `Jual Perhiasan` atau `Buyback LM` (khusus logam mulia); transaksi lama tetap `Jual (buyback)`. `transaction_type` ketiganya sama, `jual` |
| `purchased_bars[]` | Khusus `beli`: satu entri per keping — `gold_type` (jenis emas / brand, mis. `LM Raja Emas`, `LM Antam`), `weight_g` (gramasi), `price` (harga per keping), `price_per_gram`, `price_source` (`price_list` = dari daftar harga Raja Emas, `manual` = diketik petugas untuk brand lain), `sku` (`null` untuk brand di luar daftar harga), `name`, `serial_number` (unik per `gold_type` di semua penjualan yang tidak batal; `null` bila emasnya tidak bernomor seri). Total = jumlah `price` = `totals.nota_total` |
| `google_review.status` | `belum` (belum diminta), `diminta` (link sudah dikirim lewat WA atau ditandai petugas), `sudah` (petugas mengonfirmasi pelanggan sudah mengulas di Google Maps). Konfirmasi dilakukan manual oleh petugas, karena Google tidak memberi tahu siapa yang mengulas. |
| `rating`, `rating_comment` | Penilaian bintang 1–5 di tablet pelanggan |
| `ownership` | Isi Surat Pernyataan Kepemilikan: `status` (`Milik sendiri` / `Bukan milik pribadi`; `Milik keluarga` hanya pada transaksi lama), `owner_name` dan `relationship` bila bukan milik sendiri, `acquired_from` (`Beli di toko emas`, `Warisan`, `Hadiah / pemberian`, `Mas kawin`, `Lainnya`) |

`survey.ownership` memakai nilai yang sama dengan `ownership.status`. Perlakukan `Bukan milik pribadi` dan `Milik keluarga` sebagai kelompok yang sama (emas bukan milik penjual), dan siapkan tampilan untuk nilai yang belum dikenal.

**Syarat transaksi jual sejak 1.16.0.** Penjual di bawah 21 tahun wajib membawa surat izin orang tua. Emas yang bukan milik pribadi wajib disertai Surat Kuasa dan KTP pemiliknya. Surat-surat ini berkas pribadi: **tidak dikirim lewat API**, dan tidak ada di `documents`.

### 7.5 Dokumen bertanda tangan

Setiap transaksi jual menghasilkan dua dokumen yang ditandatangani pelanggan di tablet counter:

| `kind` | Dokumen | Ditandatangani saat |
|---|---|---|
| `kepemilikan` | Surat Pernyataan Kepemilikan, Asal-Usul, dan Keabsahan Barang (`SKK/…`) | Pelanggan menyetujui estimasi harga |
| `persetujuan` | Surat Persetujuan Transaksi Jual Beli Emas (`SPT/…`) | Pelanggan menandatangani BAST dan memilih transfer (rekening) atau tunai |
| `pembelian` | Surat Persetujuan Pembelian Logam Mulia (`SPB/…`) — transaksi `beli` | Pelanggan menyetujui daftar keping + nomor seri dan memilih cara bayar |

`documents[].url` membuka halaman dokumen yang bisa dicetak atau disimpan ke PDF. Isinya adalah salinan beku dari yang ditandatangani. `content_hash` (SHA-256 atas isi dan gambar tanda tangan) ditampilkan juga di halaman dokumen, bersama status **Dokumen asli** bila isi dan tanda tangan masih sama persis. Simpan `number`, `url`, dan `content_hash` di CRM sebagai rujukan.

### 7.6 Identitas dan pembayaran

| Field | Arti |
|---|---|
| `identity_check.result` | `verified` = cocok dengan data kependudukan. `override` = tidak dicocokkan, alasannya di `override_reason`: pelanggan memakai SIM atau paspor, layanan verifikasi sedang tidak tersedia, atau akun demo. |
| `identity_check.reused_from_previous_visit` | `true` = pelanggan sudah terverifikasi di kunjungan sebelumnya, sehingga tidak diverifikasi ulang |
| `payout` | Bank tujuan transfer. Nomor rekening **hanya 4 digit terakhir** (`account_last4`), untuk keamanan. `null` bila penjual dibayar tunai. |
| `payment.method` | `transfer` atau `tunai` (jual: cara penjual menerima uang; beli: cara pelanggan membayar); beli juga `campuran` = dibayar lewat beberapa pembayaran, lihat `payment.parts`. Jual sejak 1.16.0: di bawah Rp10.000.000 selalu `tunai`, di atasnya selalu `transfer`, tepat Rp10.000.000 bisa keduanya |
| `payment.cash_received` | Beli tunai / campuran: uang tunai yang diterima (untuk kembalian), bila dicatat |
| `payment.cash_amount` | Beli `campuran`: bagian total yang dibayar tunai. `null` untuk metode lain |
| `payment.transfer_amount` | Beli `campuran`: bagian total yang dibayar transfer (`cash_amount + transfer_amount` = total). `null` untuk metode lain |
| `payment.parts[]` | Beli yang dibayar dengan split bill: satu entri per pembayaran, `method` (`transfer` / `tunai`) dan `amount`. `payment.method` tetap `campuran`, walaupun semua bagiannya transfer. Field ini **tidak ada** pada pembayaran lain, termasuk `campuran` lama |
| `payment.paid_by` | Petugas yang mencatat pembayaran: akun finance pusat yang mentransfer, atau CS untuk tunai / pembelian. `null` sebelum dibayar |

### 7.7 Tautan

`nota_url`, `check_result_url` (Cek Emas), `report_url`, dan foto (`*_photo_url`) adalah tautan publik tidak tertebak yang sama dengan yang diterima pelanggan lewat WhatsApp. **Simpan tautannya saja, jangan unduh massal.** Foto KTP **tidak** tersedia lewat API.

---

## 8. Error

Semua error memiliki bentuk yang sama:

```json
{ "error": { "code": "invalid_parameter", "message": "limit harus bilangan 1–200" } }
```

| HTTP | `code` | Arti dan tindakan |
|---|---|---|
| 400 | `invalid_parameter` | Parameter salah format. Baca `message`. |
| 400 | `invalid_cursor` | `cursor` rusak. Pakai `next_cursor` apa adanya, atau ulangi dari `updated_since` terakhir. |
| 401 | `unauthorized` | Kunci tidak dikirim atau salah |
| 401 | `key_revoked` | Kunci sudah dicabut admin. Minta kunci baru. |
| 404 | `not_found` | Data atau endpoint tidak ada, atau di luar cabang kunci |
| 429 | `rate_limited` | Lebih dari **300 permintaan per menit**. Tunggu sesuai header `Retry-After` (detik). |
| 5xx | `server_error` | Gangguan server. Ulangi dengan jeda bertahap (5 s, 15 s, 60 s, …). |

Setiap respons membawa header `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` (epoch detik), dan `X-API-Version`.

---

## 9. Contoh kode

### 9.1 cURL

```bash
export RAJAEMAS_CRM_KEY='re_crm_…'
BASE=https://monitor-cs.rajaemas.cloud/api/crm/v1

# Pelanggan yang berubah sejak 1 Nov 2026 (WIB)
curl -s "$BASE/customers?updated_since=2026-11-01T00:00:00%2B07:00&limit=200" \
  -H "Authorization: Bearer $RAJAEMAS_CRM_KEY"

# Satu pelanggan dengan seluruh kunjungannya
curl -s "$BASE/customers/3171012345678901?include=visits" -H "Authorization: Bearer $RAJAEMAS_CRM_KEY"

# Cari dari nomor WhatsApp
curl -s "$BASE/customers?phone=%2B6281234567890" -H "Authorization: Bearer $RAJAEMAS_CRM_KEY"

# Semua transaksi toko (jadi dan tidak jadi) yang berubah sejak tarikan terakhir
curl -s "$BASE/visits?exclude_demo=true&updated_since=2026-12-01T00:00:00%2B07:00&limit=100" -H "Authorization: Bearer $RAJAEMAS_CRM_KEY"

# Hanya yang tidak jadi membeli di satu cabang, beserta alasannya
curl -s "$BASE/visits?type=beli&outcome=cancelled_by_customer,cancelled&branch=PST&exclude_demo=true" -H "Authorization: Bearer $RAJAEMAS_CRM_KEY"

# Transaksi selesai hari ini
curl -s "$BASE/visits?status=lunas&created_from=2026-11-27T00:00:00%2B07:00" -H "Authorization: Bearer $RAJAEMAS_CRM_KEY"
```

### 9.2 Node.js (18+): sinkronisasi bertahap

```js
const BASE = 'https://monitor-cs.rajaemas.cloud/api/crm/v1';
const KEY = process.env.RAJAEMAS_CRM_KEY;

async function get(path, params) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, v);
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${KEY}` } });
    if (res.status === 429 || res.status >= 500) {
      const wait = Number(res.headers.get('retry-after')) || Math.min(60, 5 * 2 ** attempt);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    const body = await res.json();
    if (!res.ok) throw new Error(`${body.error.code}: ${body.error.message}`);
    return body;
  }
}

/** Tarik semua yang berubah sejak `since` (null = tarikan awal). Mengembalikan since berikutnya. */
async function sync(resource, since, upsert) {
  let cursor = null;
  for (;;) {
    const page = await get(`/${resource}`, { updated_since: since, cursor, limit: resource === 'visits' ? 100 : 200 });
    for (const row of page.data) await upsert(row); // upsert berdasarkan nik / id
    if (!page.has_more) return page.next_updated_since; // simpan untuk tarikan berikutnya
    cursor = page.next_cursor;
  }
}

// contoh: since disimpan di database CRM
let since = await db.getSetting('rajaemas_customers_since'); // null pertama kali
since = await sync('customers', since, (c) => db.customers.upsert({ nik: c.nik }, c));
await db.setSetting('rajaemas_customers_since', since);
```

### 9.3 Python 3

```python
import os, time, requests

BASE = "https://monitor-cs.rajaemas.cloud/api/crm/v1"
S = requests.Session()
S.headers["Authorization"] = f"Bearer {os.environ['RAJAEMAS_CRM_KEY']}"

def get(path, **params):
    for attempt in range(8):
        r = S.get(BASE + path, params={k: v for k, v in params.items() if v is not None}, timeout=60)
        if r.status_code == 429 or r.status_code >= 500:
            time.sleep(int(r.headers.get("Retry-After", 0)) or min(60, 5 * 2 ** attempt))
            continue
        body = r.json()
        if not r.ok:
            raise RuntimeError(f"{body['error']['code']}: {body['error']['message']}")
        return body
    raise RuntimeError("server tidak merespons")

def sync(resource, since, upsert):
    cursor = None
    while True:
        page = get(f"/{resource}", updated_since=since, cursor=cursor, limit=100 if resource == "visits" else 200)
        for row in page["data"]:
            upsert(row)                      # upsert by nik / id
        if not page["has_more"]:
            return page["next_updated_since"]  # simpan
        cursor = page["next_cursor"]
```

---

## 10. Keamanan dan data pribadi (UU PDP)

API ini mengeluarkan **data pribadi**: NIK atau nomor SIM/paspor, nama, tanggal lahir, alamat, dan nomor HP. Tim CRM wajib:

1. **Menyimpan kunci API dengan aman** dan memanggil API hanya dari server, lewat HTTPS.
2. **Membatasi akses** NIK, alamat, dan tanggal lahir di CRM hanya untuk petugas yang perlu.
3. **Memperhatikan persetujuan pemasaran.** Aplikasi toko **belum mencatat persetujuan pemasaran** pelanggan. Nomor HP diberikan untuk keperluan transaksi (nota WhatsApp). Sebelum mengirim promosi, CRM harus meminta dan mencatat persetujuan pelanggan sendiri.
4. **Melapor ke admin Raja Emas** bila kunci bocor, agar kunci segera dicabut.

Server toko mencatat setiap permintaan ke API ini (kunci, endpoint, waktu, IP, jumlah baris) sebagai jejak audit akses data pribadi.

---

## 11. FAQ

**Kenapa pelanggan yang sama muncul lagi padahal datanya tidak berubah?**
`next_updated_since` sengaja mundur 60 detik agar data yang tersimpan bersamaan dengan tarikan tidak terlewat. Upsert membuat duplikat ini tidak berpengaruh.

**Pelanggan punya NIK tapi `visit_count` = 0?**
Identitasnya sudah diverifikasi di counter, tetapi transaksinya tidak sempat dibuat. Pelanggan seperti ini tetap tercatat datang ke toko.

**Nama di `customer_snapshot` berbeda dengan `name` pelanggan?**
`customer_snapshot` adalah data saat kunjungan itu. `name` pelanggan adalah data terkini; untuk pelanggan terverifikasi, nama mengikuti data kependudukan.

**Bagaimana mendapatkan transaksi per hari untuk laporan?**
Tarik dua kali, karena arah uangnya berlawanan, lalu jumlahkan `totals.nota_total` masing-masing:

- Pelanggan menjual ke toko: `GET /visits?type=jual&outcome=sold&exclude_demo=true&created_from=…&created_to=…`
- Hanya Buyback LM atau hanya perhiasan: tambahkan `subtype=buyback_lm` atau `subtype=jual_perhiasan`
- Pelanggan membeli dari toko: `GET /visits?type=beli&outcome=sold&exclude_demo=true&created_from=…&created_to=…`

`outcome=sold` mencakup transaksi yang belum dibayar. Untuk yang sudah selesai saja, ganti dengan `status=lunas`.

**Seberapa sering boleh menarik?**
Setiap 5–15 menit sudah cukup untuk CRM. Batasnya 300 permintaan per menit per kunci.

**Ada webhook (data dikirim otomatis ke CRM)?**
Belum ada. Tarik berkala dengan `updated_since`. Bila dibutuhkan, hubungi tim Raja Emas.

---

## 12. Riwayat versi

| Versi | Tanggal | Perubahan |
|---|---|---|
| 1.16.0 | 2027-01-01 | Kepemilikan: nilai baru `Bukan milik pribadi` di `ownership.status` dan `survey.ownership` (menggantikan `Milik keluarga` untuk transaksi baru); alasan batal baru `tanpa_surat_kuasa`; `stamp_duty` 0 bila pelanggan membawa materai sendiri; jual di bawah Rp10.000.000 dibayar tunai dan di atasnya lewat transfer; LM rusak dihargai menurut kelas karat. Tidak ada field baru. Dokumentasi dilengkapi untuk hal yang sudah dikirim sebelumnya: `payment.parts`, alasan `tolak_bongkar`, kelas harga logam mulia, dan teks `purity_source` |
| 1.15.0 | 2026-12-29 | Jual dipisah menjadi Jual Perhiasan dan Buyback LM: `transaction_subtype` dan filter `subtype` di `/visits`, `service_subtype` dan `visit.subtype` di `/queue-calls`. `transaction_type` tetap `jual`; **isi berubah:** `transaction_type_label` kini `Jual Perhiasan` / `Buyback LM`, jadi pakai `transaction_type`, bukan teks labelnya, untuk logika |
| 1.14.0 | 2026-12-28 | Jual: biaya admin bank Rp6.500 untuk transfer ke rekening selain BCA di bawah Rp20.000.000 — `totals.bank_fee` |
| 1.13.0 | 2026-12-22 | Jual: biaya e-meterai Rp12.000 dipotong dari total nota — `totals.stamp_duty`; `final_value` dan `estimate_value` tetap nilai emas sebelum potongan |
| 1.12.0 | 2026-12-22 | Beli dengan pembayaran terpisah: `payment.method` bisa `campuran` (sebagian tunai, sisanya transfer), dengan `payment.cash_amount` dan `payment.transfer_amount` |
| 1.11.0 | 2026-12-15 | `GET /ionbit-visits`: kunjungan nasabah tercatat di CRM IONBIT (per nasabah, outlet, tanggal, beserta transaksi IONBIT-nya), ditarik Monitoring CS dari IONBIT, sinkron bertahap |
| 1.10.0 | 2026-12-13 | `GET /queue-calls`: data antrian per panggilan tiket (cabang, counter, waktu panggil/mulai/dilayani, status, petugas, kunjungan yang melayani, pelanggan) |
| 1.9.0 | 2026-12-13 | `GET /google-reviews`: status ulasan Google Maps per pelanggan (cabang, waktu, foto bukti, filter `reviewed`). `google_review.proof_url` di `/visits`. `review.google_reviewed` di `/customers` ikut menghitung pengulas yang dikenal dari CRM IONBIT |
| 1.8.0 | 2026-12-07 | `invalidation` di `/visits`: transaksi yang sudah dibayar lalu dinyatakan tidak berlaku (alasan, siapa, kapan) |
| 1.7.0 | 2026-12-05 | Data cabang dari API-REI: `rei_branch_id`, `opening_hours`, `opening_note`, `maps_url` di `/branches`. Nama, alamat, dan telepon cabang yang tertaut ke REI kini berasal dari REI. |
| 1.6.0 | 2026-12-04 | ID dari CRM IONBIT: `crm_outlet_id` di setiap `branch`, `crm_cs_id` di setiap `staff`; `city` dan `phone` di `/branches`. **Arti berubah:** `stats.sold_*`, `paid_value`, dan `last_sold_at` hanya untuk pelanggan yang menjual; pembelian pindah ke `stats.bought_*` dan `last_bought_at`. `/customers` tidak lagi menghitung transaksi demo. `water_scale[].source` bisa `kamera`. Diubah tanpa `/v2` karena belum ada sistem yang memakai API ini. |
| 1.5.0 | 2026-12-03 | Alasan tidak jadi terakhir per pelanggan: `last_cancellation` di `/customers` dan `/customers/{nik}` |
| 1.4.0 | 2026-12-03 | Alasan tidak jadi per kunjungan: `deal`, `cancellation`, filter `outcome` dan `reason_code` di `/visits` |
| 1.3.0 | 2026-12-03 | Cek Emas: `transaction_type` `cek`, `status` `dicek`, `outcome` `checked`, `check_result_url`, `stats.checked_count`, `visit_count_by_type.cek` |
| 1.2.0 | 2026-12-01 | Beli LM Raja Emas (`purchased_bars`, dokumen `pembelian`), `payment` (`method`, `cash_received`, `paid_by`), `items[].*.purity_source`, `items[].*.water_scale`; `payout` bisa `null` (tunai) |
| 1.1.0 | 2026-11-28 | Jenis transaksi (`transaction_type`, filter `type`), ulasan Google (`google_review`, `review`), kepemilikan (`ownership`), dokumen bertanda tangan (`documents`), `stats.visit_count_by_type` |
| 1.0.0 | 2026-11-28 | Rilis pertama: `/me`, `/branches`, `/customers`, `/customers/{nik}`, `/visits`, `/visits/{id}` |
