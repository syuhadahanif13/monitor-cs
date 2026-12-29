# API Status Layanan untuk Mesin Antrian — Raja Emas Indonesia

Panduan untuk tim yang membuat mesin antrian. Sistem counter Raja Emas memberi tahu mesin antrian saat sebuah counter selesai melayani pelanggan, supaya mesin bisa memanggil nomor berikutnya. Sebaliknya, mesin antrian memberi tahu sistem counter nomor yang dipanggil ke sebuah loket, supaya nomor itu tampil di konsol CS loket tersebut ([bagian 6](#6-memberi-tahu-counter-nomor-yang-dipanggil)).

| | |
|---|---|
| **Versi** | 1.6 |
| **Alamat dasar** | `https://monitor-cs.rajaemas.cloud/api/antrian/v1` |
| **Format** | JSON UTF-8, waktu ISO 8601 UTC (akhiran `Z`; WIB = UTC+7) |
| **Sumber cabang, counter, dan CS** | Monitoring CS. Antrian tidak menyimpan daftar sendiri (lihat [bagian 5.2](#52-get-counters)). |
| **Data pelanggan** | Tidak ada. Nama, NIK, dan nomor HP tidak pernah dikirim. |

---

## 1. Cara kerja

```
CS menekan "Tutup & pelanggan berikutnya"
        │
        ▼
Sistem counter ── POST service.finished ──▶ Mesin antrian ──▶ panggil nomor berikutnya ke counter itu
                                                   │
Konsol CS counter itu ◀── tampil "A012" ── POST /calls (bagian 6)
```

| Event | Kapan dikirim | Yang dilakukan mesin antrian |
|---|---|---|
| `service.finished` | CS menekan **Tutup & pelanggan berikutnya**. Counter sudah kosong. | Tutup tiket di counter ini. Bila `call_next` bernilai `true`, **panggil nomor berikutnya**. |
| `service.started` | CS membuka transaksi, setelah data identitas pelanggan diisi | Tampilkan "sedang dilayani" (opsional). Bila tiket lama di counter ini masih terbuka dengan `service.id` lain, tutup tiket itu. |

Yang perlu diketahui:

- **Selesai berarti counter kosong, bukan pembayaran lunas.** Event tetap dikirim bila pelanggan tidak jadi bertransaksi.
- **Nomor antrian diatur mesin antrian.** Sistem counter hanya tahu nomor tiket bila mesin antrian mengirimnya lewat `POST /calls` (atau CS mengetiknya di konsol). Saat itu `service.ticket` berisi nomornya. Tanpa itu, cocokkan lewat counter: tiket yang sedang dipanggil di counter itu sudah selesai.
- **CS bisa langsung membuka pelanggan berikutnya tanpa menutup yang lama.** Sistem counter lalu mengirim `service.finished` untuk layanan lama dengan `call_next: false`, disusul `service.started` untuk yang baru. Tutup tiket lama, tetapi **jangan memanggil siapa pun**, karena counter sudah terisi.
- **`service.started` dengan `service.id` berbeda berarti layanan sebelumnya di counter itu sudah selesai.** `service.finished` yang gagal terkirim dilewati bila sudah ada event lebih baru, jadi jangan hanya mengandalkan `service.finished` untuk menutup tiket.
- **Pelanggan yang tidak datang** saat dipanggil tidak menghasilkan event, karena CS belum membuka transaksi. Mesin antrian perlu tombol panggil ulang atau lewati sendiri.
- **Akun demo tidak mengirim apa pun**, jadi latihan CS tidak menggerakkan antrian.

### Tombol yang perlu ada di panel antrian

Sistem counter hanya memberi tahu kapan counter kosong. Hal berikut diatur di mesin antrian:

| Tombol | Untuk |
|---|---|
| **Panggil pertama** | Awal hari, atau saat antrian sempat kosong. Belum ada `service.finished` yang memicu panggilan. |
| **Panggil ulang** | Pelanggan belum datang ke counter |
| **Lewati** | Pelanggan tidak datang. Panggil nomor berikutnya. |
| **Jeda** | CS istirahat atau counter tutup. Selama jeda, `service.finished` tidak memanggil nomor. |
| **Mulai layanan** | Pelanggan sudah duduk di counter. Kirim `POST /calls/{id}/start` ([bagian 6.1](#61-mulai-layanan)): formulir KTP di konsol CS baru terbuka setelah itu. |

Jangan menambah tombol **Selesai** yang juga memanggil nomor berikutnya. CS sudah menekan **Tutup & pelanggan berikutnya** di sistem counter, jadi nomor akan terpanggil dua kali. Bila antrian sedang kosong saat `service.finished` datang, tandai counter siap dan panggil begitu ada tiket baru.

---

## 2. Pilih cara menerima

| | A. Webhook (disarankan) | B. Ambil berkala |
|---|---|---|
| Cara | Sistem counter mengirim ke alamat Anda | Mesin antrian bertanya ke sistem counter |
| Jeda | Langsung | 0,5 detik ditambah jeda antarpermintaan |
| Syarat | Punya alamat HTTPS yang bisa dibuka dari internet | Cukup koneksi internet keluar |
| Cocok untuk | Server antrian pusat | Mesin di dalam jaringan toko |

Data eventnya sama. Pakai salah satu saja untuk memanggil nomor, supaya tidak memanggil dua kali.

---

## 3. Yang perlu disepakati

| Dari | Yang diberikan |
|---|---|
| Raja Emas | Kunci API. Satu kunci dipakai di dua arah. |
| Tim antrian | Alamat webhook, bila memakai cara A. Satu alamat untuk semua cabang. |
| Tim antrian | Pemetaan counter: nomor loket di mesin antrian ke `counter.id` dari `GET /counters`. Pakai `id`, karena nama counter bisa berubah dan sama di cabang lain. Perbarui terus dari `GET /counters` (bagian 5.2). |

Kirim kunci lewat saluran yang aman, bukan grup chat. Jangan simpan kunci di kode atau halaman yang terbuka di browser.

---

## 4. Cara A: webhook

### 4.1 Permintaan yang Anda terima

```http
POST /alamat/webhook/anda HTTP/1.1
Content-Type: application/json
Authorization: Bearer <kunci API>
X-Event-Id: 1024
```

```json
{
  "id": 1024,
  "event": "service.finished",
  "occurred_at": "2026-12-03T04:21:09.512Z",
  "test": false,
  "call_next": true,
  "branch": { "id": "d9026a01-9e16-4baa-aae6-2a81af75ec1c", "crm_outlet_id": 12, "code": "PST", "name": "RAJA EMAS - PUSAT" },
  "counter": { "id": "042d2f6c-2ba3-4e3c-9395-4fb39a75411d", "name": "Counter 1", "status": "available",
    "staff": { "id": "0a9d3c1e-5b7f-4c1a-9a53-6f1c2f0b7d11", "crm_cs_id": 345, "nip": "ema.0223004", "name": "CS SATU", "assigned_by": "headstore" } },
  "service": {
    "id": "c91274e3-0ffc-4332-9b51-f86f55e1d8ac",
    "no": "RE/2026/00012",
    "type": "jual",
    "subtype": "jual_perhiasan",
    "type_label": "Jual Perhiasan",
    "started_at": "2026-12-03T04:02:40.100Z",
    "finished_at": "2026-12-03T04:21:09.512Z",
    "result": "completed"
  }
}
```

### 4.2 Arti field

| Field | Isi |
|---|---|
| `id` | Nomor event, selalu naik. Pengiriman ulang memakai `id` yang sama. |
| `event` | `service.finished` atau `service.started`. Abaikan nilai lain yang belum dikenal. |
| `occurred_at` | Waktu kejadian |
| `test` | `true` = event percobaan. **Jangan memanggil nomor sungguhan.** |
| `call_next` | `true` = counter kosong, panggil nomor berikutnya. `false` = jangan memanggil. Selalu `false` di `service.started`. |
| `branch` | Cabang. `code` adalah kode cabang, misalnya `PST` atau `OUTLET-LEMBANG-BANDUNG`. `crm_outlet_id` adalah ID outlet di CRM, `null` bila belum ditautkan. |
| `counter.status` | `available` (kosong) atau `serving` (sedang melayani) |
| `counter.staff` | CS di counter itu: yang sedang atau baru saja melayani; selain itu CS yang **ditugaskan** di counter (oleh Head Store atau dipilih CS sendiri); selain itu CS yang tablet pelanggannya terpasang di counter. `crm_cs_id` adalah ID CS di CRM (kosong untuk CS baru sejak 10 Desember 2026); `nip` adalah NIP di data karyawan REI, sumber akun CS sejak tanggal itu. `assigned_by` menjelaskan asal CS itu di counter (lihat [bagian 5.2](#52-get-counters)). `null` bila belum ada CS. |
| `service.id`, `service.no` | ID dan nomor transaksi |
| `service.type` | `jual` (pelanggan menjual emas), `beli` (pelanggan membeli emas), `cek` (cek emas) |
| `service.subtype` | Khusus `jual`: `jual_perhiasan` (perhiasan dan emas selain logam mulia) atau `buyback_lm` (hanya logam mulia). `null` untuk jenis lain dan transaksi jual lama. |
| `service.type_label` | Teks untuk ditampilkan: `Jual Perhiasan`, `Buyback LM`, `Beli Emas`, `Cek Emas`. Jangan dipakai untuk logika. |
| `service.started_at`, `service.finished_at` | Mulai dan selesai. `finished_at` bernilai `null` di `service.started`. |
| `service.ticket` | Nomor tiket yang sedang dilayani, dari `POST /calls` atau diketik CS di konsol. `null` bila tidak ada panggilan sebelum transaksi dibuka. |
| `service.result` | `completed` = selesai. `cancelled` = tidak jadi. `awaiting_payment` = counter ditutup, pembayaran menyusul. `null` di `service.started`. |

Ketiga nilai `result` sama-sama berarti layanan selesai. Keputusan memanggil hanya dari `call_next`, apa pun hasilnya. Field baru bisa ditambahkan sewaktu-waktu, jadi abaikan field yang tidak dikenal.

### 4.3 Jawaban Anda

Jawab **HTTP 2xx dalam 8 detik**. Isi jawaban tidak dibaca. Simpan event dulu, jawab, baru proses pemanggilan. Pengalihan (3xx) dianggap gagal.

### 4.4 Bila pengiriman gagal

| Kejadian | Yang dilakukan sistem counter |
|---|---|
| Jawaban bukan 2xx, atau tidak ada jawaban | Dikirim ulang setelah 5, 10, 20, dan 40 detik, lalu setiap 1 menit |
| Ada event lebih baru di counter yang sama | Event lama yang gagal dilewati. Hanya keadaan terbaru yang dikirim. |
| Sudah 15 menit | Berhenti, supaya mesin tidak memanggil orang terlalu terlambat |

### 4.5 Aturan wajib di penerima

1. **Periksa `Authorization`.** Tolak dengan 401 bila kuncinya tidak sama.
2. **Proses setiap `id` sekali saja.** Event yang sama bisa datang dua kali, misalnya bila jawaban Anda hilang di jalan.
3. **Abaikan `id` yang lebih kecil** dari `id` terakhir yang sudah diproses untuk counter itu.
4. **Abaikan `test: true`** di antrian sungguhan.

### 4.6 Contoh penerima (Node.js)

```js
import express from 'express';

const KUNCI = process.env.RAJAEMAS_ANTRIAN_KEY;
const terakhir = new Map(); // counter.id → id event terakhir; simpan di database untuk produksi

const app = express();
app.use(express.json());

app.post('/webhook/layanan', (req, res) => {
  if (req.get('authorization') !== `Bearer ${KUNCI}`) return res.sendStatus(401);
  const e = req.body;
  res.sendStatus(200);

  if (e.test) return console.log('Event percobaan diterima', e);
  if (e.id <= (terakhir.get(e.counter.id) ?? 0)) return; // sudah diproses
  terakhir.set(e.counter.id, e.id);

  // Event apa pun: tiket lama dengan service.id lain di counter ini sudah selesai.
  tutupTiketLama(e.counter.id, e.event === 'service.started' ? e.service.id : null);
  if (e.event === 'service.finished' && e.call_next) panggilBerikutnya(e.branch.code, e.counter.id);
});

app.listen(3000);
```

`tutupTiketLama` (menutup tiket di counter itu, kecuali yang sedang dilayani dengan `service.id` tersebut) dan `panggilBerikutnya` adalah fungsi di sistem antrian Anda. `service.started` pertama setelah pemanggilan menandai tiket yang baru dipanggil, jadi hubungkan `service.id` ke tiket itu, bukan menutupnya.

---

## 5. Cara B: ambil berkala

Semua permintaan memakai header `Authorization: Bearer <kunci API>`.

### 5.1 `GET /events`

| Parameter | Isi |
|---|---|
| `after` | `id` event terakhir yang sudah diproses. Tanpa `after`, daftar kosong dan hanya `last_id` yang diberikan. |
| `branch` | Kode cabang, misalnya `PST`. Kosong = semua cabang. |
| `limit` | 1–200, bawaan 50 |

**Langkahnya:**

1. Saat pertama kali dipasang, panggil tanpa `after`. Simpan `last_id`. Event lama tidak ikut terpanggil.

   ```bash
   curl -s "https://monitor-cs.rajaemas.cloud/api/antrian/v1/events?branch=PST" \
     -H "Authorization: Bearer $RAJAEMAS_ANTRIAN_KEY"
   ```

   ```json
   { "data": [], "last_id": 1023, "has_more": false }
   ```

2. Setiap **2–3 detik**, panggil dengan `after` = `last_id` terakhir.

   ```bash
   curl -s "https://monitor-cs.rajaemas.cloud/api/antrian/v1/events?branch=PST&after=1023" \
     -H "Authorization: Bearer $RAJAEMAS_ANTRIAN_KEY"
   ```

3. Proses `data` berurutan, lalu simpan `last_id` yang baru. Bila `has_more` bernilai `true`, langsung panggil lagi.

Isi setiap event sama dengan [bagian 4.1](#41-permintaan-yang-anda-terima), ditambah `delivery` yang mencatat pengiriman webhook:

```json
"delivery": { "status": "delivered", "attempts": 1, "error": null, "delivered_at": "2026-12-03T04:21:09.640Z" }
```

| `delivery.status` | Arti |
|---|---|
| `delivered` | Diterima webhook |
| `pending` | Sedang dikirim atau menunggu kirim ulang |
| `superseded` | Dilewati karena ada event lebih baru di counter itu |
| `failed` | Tidak terkirim sampai 15 menit |
| `pull_only` | Webhook belum diatur |
| `test` | Event percobaan |

**Setelah mesin mati atau internet putus**, periksa `occurred_at`. Jangan memanggil nomor untuk event yang sudah lewat lebih dari 15 menit. Event disimpan 30 hari.

### 5.2 `GET /counters`

Daftar cabang, counter, dan CS yang bertugas, beserta keadaannya saat ini. Pakai untuk pemetaan loket, untuk nama CS di layar antrian, dan untuk mencocokkan tampilan setelah mesin menyala kembali. Parameter `branch` sama seperti di atas.

**Cabang, counter, dan CS mengikuti Monitoring CS.** Supaya antrian tidak pernah berbeda:

1. Tarik `GET /counters` **setiap 1 menit**, saat mesin menyala, dan saat petugas membuka panel antrian. Satu permintaan tanpa `branch` sudah memuat semua cabang.
2. Simpan berdasarkan `branch.id`, `counter.id`, dan `staff.id`. **Timpa seluruh data counter dengan jawaban terbaru**, termasuk `staff` yang menjadi `null`, karena nama dan penugasan bisa berubah kapan saja.
3. Jangan sediakan menu ubah cabang, counter, atau penugasan CS di antrian. Penugasan diatur di Monitoring CS: Head Store di *Head Store → Counter*, atau CS sendiri lewat pilihan counter di konsol dan pemasangan tablet.
4. Counter yang tidak ada lagi di daftar berarti dihapus. Sembunyikan, tetapi simpan riwayat tiketnya.
5. Tampilkan nama CS di loket dari `staff.name`. Jangan mencocokkan CS lewat nama; pakai `staff.id` (atau `nip` / `crm_cs_id` untuk sistem lain).

**Siapa yang tercantum di `staff`**, berurutan:

1. CS yang sedang melayani transaksi di counter itu (`service` terisi).
2. CS yang **ditugaskan** di counter itu. Satu counter hanya punya satu CS dan satu CS hanya di satu counter.
3. CS yang tablet pelanggannya terpasang di counter itu, bila counter belum ditugaskan.

| `staff.assigned_by` | Arti |
|---|---|
| `headstore` | Ditugaskan Head Store |
| `cs` | CS memilih counter ini sendiri, menimpa penugasan Head Store bila ada |
| `tablet` | Belum ada penugasan; CS tercantum karena tablet pelanggannya terpasang di sini |
| `null` | CS yang sedang melayani tidak sama dengan CS yang ditugaskan di counter (misalnya penugasan baru berubah di tengah layanan) |

`staff` berubah saat Head Store menugaskan CS, saat CS memilih counter lain di konsol atau memasang tabletnya di counter lain, dan saat CS lain mengambil alih counter itu. Pindah penugasan tidak bisa dilakukan selama counter yang terlibat sedang melayani transaksi, jadi pelanggan yang sedang dilayani tidak berpindah CS. CS dari cabang lain yang sedang membantu muncul di counter tempat tabletnya terpasang.

> `staff` menunjukkan CS yang **ditugaskan atau terpasang** di counter, bukan yang sedang hadir. CS yang sudah pulang tetap tercantum sampai penugasannya diubah atau dilepas. Jangan memakai `staff` untuk absensi atau untuk memutuskan pemanggilan.

```json
{
  "server_time": "2026-12-03T04:22:00.000Z",
  "data": [
    {
      "id": "042d2f6c-2ba3-4e3c-9395-4fb39a75411d",
      "name": "Counter 1",
      "branch": { "id": "d9026a01-9e16-4baa-aae6-2a81af75ec1c", "crm_outlet_id": 12, "code": "PST", "name": "RAJA EMAS - PUSAT" },
      "status": "available",
      "staff": { "id": "0a9d3c1e-5b7f-4c1a-9a53-6f1c2f0b7d11", "crm_cs_id": 345, "nip": "ema.0223004", "name": "CS SATU", "assigned_by": "cs" },
      "service": null
    }
  ]
}
```

> **Jangan memanggil nomor hanya karena `status` bernilai `available`.** Saat CS masih mengisi data identitas pelanggan, transaksi belum dibuka dan counter masih tampak `available`. Counter tanpa petugas juga tampak `available`. Pemanggilan harus berdasarkan event `service.finished` dengan `call_next: true`.

---

## 6. Memberi tahu counter: nomor yang dipanggil

Saat mesin antrian memanggil nomor ke sebuah loket, kirim `POST /calls`. Nomor itu langsung tampil mencolok di konsol CS loket tersebut, dengan bunyi pendek, sampai CS membuka transaksi. Transaksi yang dibuka lalu membawa nomor itu di `service.ticket` pada `service.started` dan `service.finished`.

```bash
curl -s -X POST https://monitor-cs.rajaemas.cloud/api/antrian/v1/calls \
  -H "Authorization: Bearer $RAJAEMAS_ANTRIAN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"branch":"OUTLET-LEMBANG-BANDUNG","counter":2,"ticket":"A012","service":"Buyback LM","service_type":"buyback_lm"}'
```

| Field | Wajib | Isi |
|---|---|---|
| `ticket` | ya | Nomor tiket, 1–32 huruf, angka, `-`, `_`, `/`, atau `.`. Huruf kecil dijadikan kapital dan spasi dibuang (`a 012` = `A012`). |
| `counter_id` | salah satu | `id` counter dari `GET /counters`. Cara paling pasti. |
| `branch` + `counter` | salah satu | Kode cabang dan nomor loket. `2` cocok dengan counter bernama "Counter 2" atau "Loket 2", bukan "Counter 12". Nama lengkap counter juga boleh. |
| `crm_outlet_id` + `counter` | salah satu | Sama, tetapi cabang dari ID outlet CRM |
| `service` | tidak | Nama layanan yang tampil di konsol, maksimal 60 karakter |
| `service_type` | tidak | Layanan yang dipilih pelanggan di kiosk: `jual_perhiasan`, `buyback_lm`, `beli`, atau `cek`. Jenis transaksi di konsol CS langsung terpilih sesuai ini. `jual` tetap diterima bila kiosk tidak membedakannya: konsol memilih Jual Perhiasan, dan CS menggantinya bila perlu. Kosong = ditebak dari `service` ("Jual Perhiasan" → `jual_perhiasan`, "Buyback LM" → `buyback_lm`, "Jual emas" → `jual`, "Beli emas" → `beli`, "Cek emas" → `cek`). |
| `started` | tidak | `true` bila pelanggan sudah di counter saat dipanggil (sama dengan `POST /calls/{id}/start`). Bawaan `false`. |
| `called_at` | tidak | Waktu panggilan (ISO 8601), paling lama satu jam lalu. Kosong = sekarang. |

Jawaban:

```json
{
  "call": {
    "id": "5b0c3a5e-6f43-4a51-9d0b-6d2a8f2f6a10",
    "ticket": "A012",
    "service": "Buyback LM",
    "service_type": "jual",
    "service_subtype": "buyback_lm",
    "source": "api",
    "status": "called",
    "recalls": 0,
    "called_at": "2026-12-06T03:15:02.000Z",
    "started_at": null,
    "transaction_id": null
  },
  "counter": { "id": "042d2f6c-2ba3-4e3c-9395-4fb39a75411d", "name": "Counter 2", "status": "available" },
  "branch": { "id": "…", "crm_outlet_id": 33, "code": "OUTLET-LEMBANG-BANDUNG", "name": "RAJA EMAS - LEMBANG" }
}
```

Di jawaban, `service_type` untuk Jual Perhiasan dan Buyback LM selalu `jual`; pembedanya `service_subtype` (`jual_perhiasan`, `buyback_lm`, atau `null`).

Aturannya:

- **Panggil ulang** nomor yang sama ke loket yang sama: kirim lagi. Panggilan yang sama diperbarui (`recalls` naik), dan konsol berbunyi lagi.
- **Nomor lain ke loket yang sama** menggantikan panggilan yang masih menunggu (`superseded`).
- **Lewati / batalkan**: `DELETE /calls/{id}`. Hanya panggilan yang masih menunggu; yang sudah dilayani dijawab `409 call_closed`.
- Panggilan yang menunggu lebih dari **15 menit** tidak tampil lagi.
- CS juga bisa menekan **Abaikan** di konsol, atau mengetik sendiri nomor antrian pelanggan bila mesin antrian belum tersambung. Nomor yang diketik CS dicatat dengan `source: "manual"`.

| `status` | Arti |
|---|---|
| `called` | Menunggu CS membuka transaksi |
| `served` | Transaksi dibuka; `transaction_id` terisi |
| `superseded` | Diganti nomor lain di loket yang sama |
| `cancelled` | Dibatalkan mesin antrian atau diabaikan CS |

### 6.1 Mulai layanan

Saat CS menekan **Mulai layanan** di panel antrian (pelanggan sudah duduk di counter), kirim:

```bash
curl -s -X POST https://monitor-cs.rajaemas.cloud/api/antrian/v1/calls/5b0c3a5e-6f43-4a51-9d0b-6d2a8f2f6a10/start \
  -H "Authorization: Bearer $RAJAEMAS_ANTRIAN_KEY"
```

Jawabannya `{ "call": { … } }` dengan `started_at` terisi. Mengirim dua kali tidak apa-apa. Panggilan yang sudah dilayani, diganti, atau dibatalkan dijawab `409 call_closed`.

Selama nomor yang dipanggil belum dimulai, konsol CS menampilkan "Antrian A012 sedang dipanggil" sebagai pengganti formulir KTP, dan server menolak foto KTP serta transaksi baru di counter itu. Aturan ini baru berlaku di sebuah cabang setelah mesin antrian cabang itu pernah mengirim `start` (dalam 30 hari terakhir), jadi counter tetap berjalan seperti biasa sebelum fitur ini terpasang. Nomor yang diketik CS sendiri tidak pernah mengunci formulir.

### 6.2 Login petugas di mesin antrian

Petugas bisa masuk ke panel antrian dengan akun Monitoring CS yang sama (username dan PIN). Mesin antrian mengirim username dan PIN yang diketik petugas, lalu Monitoring CS menjawab apakah keduanya benar.

```bash
curl -s -X POST https://monitor-cs.rajaemas.cloud/api/antrian/v1/staff/verify \
  -H "Authorization: Bearer $RAJAEMAS_ANTRIAN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"username":"cs.contoh","pin":"<PIN yang diketik petugas>","branch":"CENGKARENG"}'
```

| Field | Wajib | Isi |
|---|---|---|
| `username` | ya | Username Monitoring CS, atau email CRM petugas. Huruf besar/kecil dan spasi di ujung diabaikan. |
| `pin` | ya | PIN yang diketik petugas |
| `branch` atau `crm_outlet_id` | tidak | Cabang tempat mesin antrian berada. Bila dikirim, akun harus terdaftar di cabang itu. Checker keliling dan admin pusat boleh di cabang mana pun. |

Jawaban bila benar:

```json
{
  "valid": true,
  "staff": { "id": "9f1c…", "crm_cs_id": 412, "nip": "ema.0223004", "username": "cs.contoh", "name": "NAMA PETUGAS", "role": "cs", "demo": false },
  "branch": { "id": "3bf4…", "crm_outlet_id": 17, "code": "CENGKARENG", "name": "RAJA EMAS - CENGKARENG" }
}
```

`role`: `cs`, `admin`, `headstore`, `checker`, `finance`, atau `superadmin`. `demo: true` berarti akun latihan.

Bila salah, jawabannya kode kesalahan biasa ([bagian 8](#8-kode-kesalahan)):

| HTTP | `code` | Arti |
|---|---|---|
| 401 | `invalid_credentials` | Username atau PIN salah. Username yang tidak ada dijawab sama, supaya daftar akun tidak bisa ditebak. |
| 403 | `account_inactive` | Akun dinonaktifkan |
| 403 | `wrong_branch` | Akun bukan petugas cabang yang dikirim |
| 429 | `too_many_attempts` | 8 PIN salah dalam 15 menit mengunci akun itu selama 5 menit. Kuncinya berlaku juga untuk login di Monitoring CS. |

Aturan di mesin antrian:

- **PIN tidak boleh disimpan,** baik di database, log, maupun cache. Kirim sekali untuk diperiksa, lalu buang. Simpan sesi Anda sendiri dengan `staff.id` sebagai pengenal.
- **Tidak ada endpoint untuk mengambil PIN.** Server hanya menyimpan hash-nya; PIN asli tidak bisa dibaca siapa pun.
- Panggil endpoint ini dari server mesin antrian, bukan dari browser, supaya kunci API tidak terlihat.

---

## 7. Mencoba sambungan

`POST /test` mengirim event contoh dengan `test: true` untuk satu counter. Event ini dikirim ke webhook (bila sudah diatur) dan muncul di `GET /events`. Tidak ada transaksi yang dibuat.

```bash
curl -s -X POST https://monitor-cs.rajaemas.cloud/api/antrian/v1/test \
  -H "Authorization: Bearer $RAJAEMAS_ANTRIAN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"counter_id":"042d2f6c-2ba3-4e3c-9395-4fb39a75411d","event":"service.finished"}'
```

`event` boleh dikosongkan; bawaannya `service.finished`. Jawabannya berisi event yang dikirim (`sent`) dan hasil webhook:

```json
"webhook": { "configured": true, "delivered": true, "http_status": 200, "error": null }
```

**Daftar uji sebelum dipakai di toko:**

- [ ] `GET /counters` menampilkan semua counter cabang, dan setiap loket sudah dipetakan ke `counter.id`
- [ ] Head Store menugaskan CS lain ke sebuah counter (atau CS memilih counter sendiri di konsol): dalam 1 menit nama CS di loket itu di mesin antrian ikut berganti, dan `staff.assigned_by` sesuai
- [ ] `POST /test` diterima dan tidak memanggil nomor sungguhan
- [ ] Permintaan dengan kunci salah ditolak penerima Anda
- [ ] Event dengan `id` yang sama dikirim dua kali, dan hanya satu nomor yang dipanggil
- [ ] Penerima dimatikan 1 menit lalu dinyalakan, dan event yang tertunda masuk
- [ ] Satu transaksi sungguhan di toko: CS menutup counter, nomor berikutnya terpanggil ke loket yang benar
- [ ] CS membuka pelanggan baru tanpa menutup yang lama: tiket lama tertutup, dan tidak ada nomor yang terpanggil
- [ ] Tombol panggil pertama, panggil ulang, lewati, dan jeda berfungsi
- [ ] Nomor yang dipanggil ke loket 2 tampil di konsol CS Counter 2 (`POST /calls`), dan `service.started` berikutnya membawa `service.ticket`
- [ ] Formulir KTP di konsol terkunci setelah panggilan, dan terbuka setelah **Mulai layanan** (`POST /calls/{id}/start`)
- [ ] Tiket dengan `service_type: "beli"` membuat konsol CS memilih **Beli Emas**
- [ ] Tiket dengan `service_type: "buyback_lm"` membuat konsol CS memilih **Buyback LM**, dan `"jual_perhiasan"` memilih **Jual Perhiasan**
- [ ] Login petugas di panel antrian memakai `POST /staff/verify`; PIN salah ditolak, dan PIN tidak tersimpan di mesin antrian

---

## 8. Kode kesalahan

```json
{ "error": { "code": "unauthorized", "message": "Kunci API salah atau tidak dikirim" } }
```

| HTTP | `code` | Arti |
|---|---|---|
| 400 | `bad_request` | Parameter salah |
| 401 | `unauthorized` | Kunci salah atau tidak dikirim |
| 401 | `invalid_credentials` | Username atau PIN petugas salah (`POST /staff/verify`) |
| 403 | `account_inactive`, `wrong_branch` | Akun petugas nonaktif atau bukan dari cabang itu (`POST /staff/verify`) |
| 404 | `branch_not_found`, `counter_not_found`, `call_not_found` | Kode cabang, counter, atau panggilan tidak ada |
| 409 | `call_closed` | Panggilan sudah dilayani, diganti, atau dibatalkan |
| 429 | `too_many_attempts` | Terlalu banyak PIN salah; akun terkunci 5 menit |
| 500 | `server_error` | Gangguan server. Coba lagi beberapa detik kemudian. |
| 503 | `not_configured` | Kunci API belum dipasang di server Raja Emas |

---

## 9. Riwayat versi

| Versi | Tanggal | Perubahan |
|---|---|---|
| 1.6 | 2026-12-29 | Jual dipisah menjadi Jual Perhiasan dan Buyback LM: `service_type` di `POST /calls` menerima `jual_perhiasan` dan `buyback_lm` (`jual` tetap berlaku); `service_subtype` di panggilan, `service.subtype` di event dan `GET /counters`; `service.type_label` mengikuti |
| 1.5 | 2026-12-25 | `staff` di `GET /counters` dan event mengikuti penugasan counter (Head Store atau dipilih CS sendiri) sebelum tablet; `staff.assigned_by`; aturan sinkron counter di bagian 5.2 |
| 1.4 | 2026-12-08 | `POST /staff/verify`: petugas login di mesin antrian dengan username dan PIN Monitoring CS |
| 1.3 | 2026-12-08 | `POST /calls/{id}/start` (Mulai layanan) mengunci formulir KTP sampai pelanggan di counter; `service_type` dan `started` di `POST /calls` |
| 1.2 | 2026-12-06 | `POST /calls` dan `DELETE /calls/{id}`: nomor yang dipanggil tampil di konsol CS; `service.ticket` |
| 1.1 | 2026-12-04 | `call_next`; `service.finished` juga dikirim saat CS membuka pelanggan baru tanpa menutup yang lama; `branch.crm_outlet_id`; CS yang bertugas di `staff` |
| 1.0 | 2026-12-03 | Rilis pertama |
