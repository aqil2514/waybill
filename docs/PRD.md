# PRD Waybill: aplikasi desktop pengunggah konten

21 Des 2026 · @Muhamad Aqil Maulana

Versi 1 adalah aplikasi Tauri (Windows dulu; Android menyusul) yang mengubah folder video per akun di bucket Cloudflare R2 menjadi antrean unggah per akun, per tanggal, per platform. Di desktop, aplikasi menyiapkan paket unggah: mengunduh dan memverifikasi video, menyalin caption ke clipboard, lalu membuka folder file dan halaman unggah platform; Aqil menyeret video, menempel caption, dan menekan Jadwalkan di situs platform. Fitur share bawaan sistem dibatalkan (21 Des). Aplikasi tidak merender, tidak memanggil Claude, dan tidak memakai API berbayar. Dasar dokumen ini: [Rencana aplikasi desktop pengunggah konten](https://claude.ai/artifact/SeXSQm3x5xK5scW8hXc4YP), uji jembatan Drive 20 Des, keputusan Aqil 21 Des (pindah ke R2; jalur tetap dengan manifest.json; tanggal rilis video baru ditentukan di aplikasi), dan konvensi folder yang dijelaskan thread Claude project konten (diperiksa dari file asli, 21 Des).

## Tujuan, pengguna, dan masalah

**Tujuan:** memangkas waktu unggah dan jadwal satu minggu konten (4 akun, hingga 4 platform) dan menghilangkan salah unggah (caption tertukar, tanggal salah, akun salah).

**Pengguna:** satu orang, Aqil, di laptop Windows. Android baru dipertimbangkan setelah versi desktop jadi dan terbukti perlu. Tidak ada login multi-pengguna.

**Masalah sekarang:**

- Tiap video dibuka satu per satu di tiap platform; judul dan caption disalin manual dari file .txt.
- Tanggal rilis dicocokkan dengan nama folder secara manual; jam rilis tidak tercatat di file.
- Harus berganti akun browser untuk 4 akun di 4 platform.
- Setelah dijadwalkan, Aqil harus memberi tahu thread Claude agar folder dipindah ke video/terjadwal/.
- File besar dari cloud tidak bisa lewat konektor Drive sekali kirim (batas ±7,5 MB); R2 menghilangkan masalah ini (uji 20 Des: MP4 77,5 MB dan file 80 MiB berhasil diunggah ke R2).

## Cakupan versi 1

| Termasuk v1 | Di luar cakupan v1 |
| --- | --- |
| Membaca folder video semua akun yang terdaftar di bucket R2 dan menyusun antrean per video dari manifest.json | Render video, thumbnail, atau suara (tetap di cloud dan manual) |
| Akun dan platform bisa ditambah atau diubah di pengaturan, tidak terkunci pada 4 akun sekarang | Memanggil Claude atau API berbayar apa pun |
| Kalender mingguan per akun dan platform, dengan status tiap slot, plus daftar video yang belum diberi tanggal | Unggah otomatis lewat API platform (YouTube, Graph API, dan kirim ke draf TikTok); sebagian besar selesai di Fase 4 |
| Paket unggah (desktop): unduh dan verifikasi video, salin caption dan path folder, buka folder file dan halaman unggah platform (tombol terpisah) | Share lewat menu share sistem (dibatalkan 21 Des) |
| Profil browser per akun: halaman unggah dibuka di profil Chrome atau Edge yang sudah login ke akun itu (tanpa otomatisasi klik) | Bot yang mengklik atau mengisi form di situs platform |
| Tandai Terjadwal per platform; status disimpan di manifest.json (video tidak dipindah) | Video panjang 16:9 (youtube.txt, 3 judul uji; menyusul setelah v1) |
| Verifikasi unduhan: cek ukuran dan SHA256 dari manifest sebelum video dipakai | Statistik views dan analitik (ditunda; Riwayat hanya mencatat penjadwalan) |
| Peringatan: file kurang, tanggal bentrok, caption melebihi batas karakter | Lebih dari satu pengguna; iOS dan Mac (Tauri mendukung, tapi tidak diuji di v1) |
| | Android dan HP: ditunda sampai versi desktop jadi, hanya dikerjakan kalau memang diperlukan |
| | Membaca atau mengurai video.json (spesifikasi render, berbeda tiap akun) |

## Alur pengguna

Satu siklus mingguan berjalan dari thread Claude sampai status terjadwal, dan Aqil hanya menyentuh dua langkah manual.

1. Claude (cloud) mengunggah ke R2, per video, folder `<akun>/<nama-folder-project>/` berisi MP4 versi terbaru, thumbnail.jpg, caption/ untuk platform aktif, dan manifest.json (berisi ukuran dan SHA256 MP4). Hanya video dari belum-dijadwalkan yang diunggah.
2. Aplikasi (di laptop) membaca bucket dan memasukkan video ke antrean dari manifest.json.
3. Aqil membuka kalender minggu ini: tiap video tampil sebagai kartu per platform dengan status Siap, Kurang file, atau Terjadwal, plus jam rilis bawaan akun itu. Video tanpa tanggal muncul di daftar "belum diberi tanggal"; Aqil memilih tanggalnya di aplikasi.
4. Aqil mengetuk kartu, misalnya “24 Des · Iseng Nanya · TikTok”, lalu di panel Label Kirim menekan Unduh video (video diunduh dan SHA256-nya dicek), Salin caption, dan Buka halaman unggah; folder file bisa dibuka atau jalurnya disalin untuk dipilih di jendela buka file. Halaman unggah terbuka di profil browser akun itu.
5. Di situs platform (TikTok, YouTube Studio, Instagram, Facebook), Aqil menyeret video, menempel caption (YouTube: judul dan deskripsi bergantian), mengatur tanggal dan jam, lalu menekan Jadwalkan.
6. Aqil kembali ke aplikasi dan menekan Tandai Terjadwal. Aplikasi menulis status platform itu ke manifest.json. Setelah semua platform aktif akun itu selesai, video berstatus terjadwal; thread Claude membaca manifest dari R2 untuk memindahkan folder lokalnya ke video/terjadwal/, tanpa Aqil perlu memberi tahu.

## Kebutuhan fungsional

| Kode | Kebutuhan | Prioritas |
| --- | --- | --- |
| F1 | Mengisi pengaturan bucket R2 sekali (endpoint, nama bucket, kunci akses), tombol tes koneksi, dan menyimpannya di pengaturan lokal | Wajib (selesai; tes koneksi teruji 21 Des) |
| F2 | Daftar akun bisa diatur: nama, folder akun di bucket, platform aktif, jam rilis bawaan per platform. Awal diisi 4 akun sekarang | Wajib (selesai) |
| F3 | Memindai folder tiap akun di bucket dan membaca manifest.json tiap video. Folder tanpa manifest dilaporkan sebagai "belum lengkap" (mungkin masih diunggah), tidak dimasukkan ke antrean | Wajib (selesai di sisi Rust; teruji ke bucket asli 21 Des) |
| F4 | Menandai video yang kurang file (tanpa MP4, thumbnail, atau caption salah satu platform aktif akun itu; ukuran MP4 harus sama dengan manifest; file caption platform tidak aktif diabaikan) | Wajib (selesai bersama F3) |
| F5 | Kalender mingguan: baris = akun, kolom = tanggal, isi = kartu per platform dengan status; ditambah daftar video belum bertanggal | Wajib (selesai 21 Des; sudah dicoba Aqil dengan 34 video) |
| F6 | Jam rilis bawaan per akun dan platform hanyalah nilai awal; jam bisa diubah per video dan per platform (jam bisa berganti dari waktu ke waktu). Tanggal video baru ditentukan di sini (tombol Pilih tanggal, ditulis ke manifest.json) | Wajib (selesai 21 Des) |
| F7 | Paket unggah (desktop), tombol dipisah supaya tiap klik hanya satu pekerjaan: **Unduh video** (unduh MP4 dan thumbnail ke folder unduhan, cek ukuran dan SHA256), **Salin caption**, **Salin path folder**, **Buka folder unduhan**, dan **Buka halaman unggah** di browser dan profil yang dipilih untuk akun itu (atau browser bawaan Windows). Folder unduhan bisa dipilih di Pengaturan (bawaan: Unduhan Windows\Waybill); alamat halaman unggah per platform juga di Pengaturan. Berkas unduhan dihapus manual per video, tidak otomatis | Wajib (selesai 21 Des; Aqil sudah mencoba satu platform) |
| F8 | Tombol salin judul, salin deskripsi, dan salin caption (YouTube: judul dan deskripsi terpisah). Tombol buka thumbnail tersendiri belum ada; thumbnail ikut terunduh ke folder yang sama dan bisa dibuka lewat Buka folder unduhan | Wajib (selesai kecuali tombol buka thumbnail; ditunda) |
| F9 | Tandai Terjadwal per platform dengan menulis status ke manifest.json; bisa dibatalkan. Video tidak dipindah. URL video di platform bisa ditempel setelah tayang (`status.<platform>.url`, opsional) dan dibuka dengan satu klik | Wajib (selesai 21 Des) |
| F10 | Verifikasi unduhan: bandingkan ukuran dan SHA256 dengan manifest; tolak file yang tidak cocok (berkas dihapus) | Wajib (selesai bersama Unduh video) |
| F11 | Peringatan slot yang sama persis (akun, platform, tanggal, dan jam sama), tanggal kosong, dan caption melebihi batas karakter platform. Dua video atau lebih di hari yang sama untuk satu akun adalah hal biasa dan tidak diberi peringatan kalau jamnya berbeda | Sebaiknya (slot kembar dan tanggal kosong selesai; peringatan batas karakter caption belum) |
| F12 | Riwayat: video yang sudah ditandai terjadwal, dikelompokkan per hari penandaan dengan filter akun, platform, dan periode; status akan tayang, sudah tayang, atau lewat tanggal; tombol buka video dari URL di manifest; panel perlu perhatian, per akun, dan pemakaian R2. Sesuai mockup `b-riwayat-laptop.png`. Analisis performa (views, like) belum | Sebaiknya (selesai dibangun 21 Des, menunggu uji coba Aqil; analisis ditunda) |
| F13 | Ekspor jadwal minggu ini (teks atau gambar) untuk dicek ulang | Nanti (belum dikerjakan) |
| F14 | Hapus MP4 video yang sudah terjadwal lebih dari N hari agar muat di kuota gratis R2 (manifest, caption, dan URL tetap). Meter pemakaian dan hitungan kandidat sudah tampil di Riwayat; tombol hapus masih nonaktif | Sebaiknya (belum dikerjakan; lihat Fase berikutnya) |
| F15 | Pembaruan otomatis: Waybill memeriksa rilis terbaru di GitHub saat dibuka dan menampilkan pita "versi baru tersedia"; pemasangan hanya setelah Aqil menekan tombol, dan pembaruan harus bertanda tangan kunci kita. Bisa diperiksa manual di Pengaturan. Pemasang dibangun oleh GitHub Actions | Wajib (selesai dibangun dan teruji 21 Des: aplikasi 0.1.0 menawarkan dan memasang 0.1.1) |

## Kebutuhan non-fungsional

- **Platform:** Tauri 2 untuk Windows 10/11. Tanpa plugin share. Android ditunda; kalau nanti diperlukan, build lewat GitHub Actions karena perangkat pengembangan tidak cukup untuk Android SDK.
- **Penyimpanan:** Cloudflare R2 lewat API yang kompatibel dengan S3 (satu bucket, folder per akun). Akses dari sisi Rust (bukan dari webview), jadi tidak ada masalah CORS.
- **Biaya:** Rp0 per bulan di v1 selama dalam kuota gratis R2 (10 GB penyimpanan; tanpa biaya egress). Hanya MP4 terbaru, thumbnail.jpg, caption, dan manifest yang diunggah (tanpa file produksi seperti narasi.wav), jadi kuota longgar; perkiraan awal semua MP4 di terjadwal ±703 MB. Kuota dipantau lewat F14.
- **Data lokal:** pengaturan di penyimpanan lokal; status antrean bersumber dari manifest.json di R2, sehingga perangkat lain (kalau nanti ada) membaca keadaan yang sama tanpa pindah file.
- **Aman untuk file:** aplikasi hanya menulis manifest.json (tidak memindah atau menghapus video, kecuali F14 yang eksplisit); pembaruan manifest mempertahankan semua field yang tidak dikenal; setiap perubahan status bisa dibatalkan.
- **Akun platform:** aplikasi tidak menyimpan kata sandi platform; login tetap di aplikasi TikTok, YouTube, Instagram, dan Facebook masing-masing.
- **Kunci R2:** token API dibatasi ke satu bucket (baca dan tulis objek saja), disimpan hanya di pengaturan lokal.
- **Kode terbuka:** repo GitHub publik, jadi kunci R2, token, dan nama bucket atau folder pribadi tidak pernah masuk repo (disimpan di pengaturan lokal).
- **Kecepatan:** memindai semua folder akun di bawah 5 detik (daftar objek, lalu baca manifest); mengunduh dan memverifikasi satu video mengikuti kecepatan jaringan, dengan penanda progres.
- **Bahasa antarmuka:** bahasa Indonesia.
- **Pemasangan:** installer .exe untuk Windows, tanpa memasang Rust atau Node.

## Data dan format di R2

### Sumber di project konten (tempat Claude bekerja)

Jalur satu video: `<akun>/video/<status>/<folder-video>/`. Akun: religi, retailku, teman-pulang, iseng-nanya. Status: `belum-dijadwalkan` atau `terjadwal`. Nama folder: `YYYY-MM-DD-<slug>` (tanggal = tanggal rilis; slug huruf kecil, angka, tanda hubung). Di belum-dijadwalkan, religi dan retailku **tanpa tanggal** (hanya `<slug>`), teman-pulang bertanggal. Folder `kirim/` di tiap akun hanyalah salinan lama dan **tidak dipakai** aplikasi.

Isi satu folder video: `<slug>-vN.mp4` (pakai versi tertinggi; jangan `video-bisu.mp4` atau `*-render-ulang.mp4`), `thumbnail.jpg` (unggah ini; `thumbnail.png` sisa produksi), `caption/<platform>.txt`, dan `video.json` (spesifikasi render, **diabaikan**), serta bahan kerja produksi yang tidak dikirim ke R2.

### Susunan di bucket R2

Hanya video dari belum-dijadwalkan yang diunggah. Jalurnya **tetap** dan memakai nama folder yang sama dengan di project. `manifest.json` diunggah **paling akhir**, setelah semua file lain terverifikasi; aplikasi menganggap folder tanpa manifest sebagai belum lengkap dan mengabaikannya:

```
<akun>/<nama-folder-project>/
├─ <slug>-vN.mp4
├─ thumbnail.jpg
├─ caption/<platform>.txt      (hanya platform aktif akun itu)
└─ manifest.json
```

Contoh: `retailku/2026-12-14-geprek-modal-naik/` atau `religi/lupa-bismillah/` (belum bertanggal). Jalur tidak berubah saat video dijadwalkan; status disimpan di manifest.

### manifest.json

Dibuat Claude saat unggah; aplikasi menulis tanggal, jam, dan status.

```json
{
  "akun": "retailku",
  "id": "2026-12-14-geprek-modal-naik",
  "slug": "geprek-modal-naik",
  "judul": "Jualan Tetap Ramai, Kok Untungnya Makin Tipis?",
  "tanggal_rilis": "2026-12-14",
  "jam_rilis": null,
  "versi": 1,
  "mp4": { "file": "geprek-modal-naik-v1.mp4", "bytes": 4604742, "sha256": "..." },
  "thumbnail": "thumbnail.jpg",
  "caption": { "youtube-shorts": "caption/youtube-shorts.txt", "tiktok": "caption/tiktok.txt" },
  "status": { "youtube-shorts": null, "tiktok": { "terjadwal_pada": "2026-12-21T10:15:00+07:00" } }
}
```

- `tanggal_rilis` berisi tanggal dari nama folder, atau `null` untuk video belum bertanggal; aplikasi mengisinya saat Aqil memilih tanggal. `jam_rilis` `null` berarti pakai jam bawaan akun dan platform; bila diisi aplikasi, bentuknya peta per platform, misalnya `{"tiktok": "19:00", "youtube-shorts": "12:30"}`, dan platform yang tidak disebut memakai jam bawaan. Satu akun boleh punya beberapa video di tanggal yang sama; `id` (tanggal dan slug, atau slug) tetap unik.
- `status.<platform>` `null` = belum dijadwalkan; berisi waktu = sudah ditandai terjadwal.
- `status.<platform>.url` (opsional): URL video di platform, ditempel manual setelah tayang di panel Label Kirim. Dipakai Riwayat nanti untuk membuka video dengan satu klik, jadi riwayat tetap berguna walau MP4 di R2 dibersihkan. Di jalur browser aplikasi tidak bisa mengambil URL otomatis; jalur API di Fase 4 mengisinya sendiri. Data analisis yang terus bertambah (views, like) kelak ditulis ke berkas JSON terpisah milik aplikasi, bukan ke manifest.
- Aplikasi harus mempertahankan field yang tidak dikenal saat menulis ulang.
- Judul: dari `judul` di manifest; cadangan dari baris judul di caption/youtube-shorts.txt.

### Caption

| Platform di aplikasi | File di caption/ | Isi |
| --- | --- | --- |
| YT (YouTube Shorts) | `youtube-shorts.txt` | Dua blok: `JUDUL` lalu satu baris judul, baris kosong, `DESKRIPSI`, lalu deskripsi. Ada dua varian: `JUDUL:` (teman-pulang, iseng-nanya) dan `JUDUL` tanpa titik dua (religi, retailku). Pecah dengan `^JUDUL:?\s*\n(.+)\n\s*\nDESKRIPSI:?\s*\n([\s\S]*)$` |
| IG (Instagram Reels) | `instagram-reels.txt` | Caption utuh, ditempel langsung |
| TT (TikTok) | `tiktok.txt` | Caption utuh |
| FB (Facebook) | `facebook.txt` | Caption utuh |

Teks UTF-8 (ada emoji dan Arab). Caption tidak selalu lengkap: aplikasi memeriksa per akun menurut platform aktif di Pengaturan, bukan sekadar ada-tidaknya file (teman-pulang punya facebook.txt dan instagram-reels.txt yang tidak dipakai). Video panjang memakai `youtube.txt` dengan format lain dan di luar v1.

### Platform dan jam rilis

- **Platform aktif per akun (awal):** religi, retailku, iseng-nanya di 4 platform; teman-pulang di YouTube Shorts dan TikTok. Bisa diubah di Pengaturan.
- **Jam rilis:** tidak ada di file. Diambil dari jam bawaan akun dan platform di Pengaturan, bisa diubah per video. Nilai bawaan saat ini belum pasti (catatan project: teman-pulang 19.00, religi 19.00, retailku 15.00 WIB; iseng-nanya tidak tercatat; mockup memakai religi 17.30 dan iseng-nanya 12.00). Harus dikonfirmasi Aqil.
- **Batas karakter** yang dipakai (aturan platform, belum tertulis di file): judul YouTube 100; deskripsi YouTube 5.000; TikTok 2.200; Instagram 2.200; Facebook tidak ketat. Caption terpanjang yang ada saat ini jauh di bawah batas (maks 1.992 karakter).
- **Kondisi saat ini (21 Des):** folder akun (religi, retailku, teman-pulang, iseng-nanya) sudah berisi 34 video dengan manifest.json. Folder `uji/` (4 objek percobaan, ±183 MB) masih ada dan boleh dihapus. Video di terjadwal/ sudah dijadwalkan manual oleh Aqil dan tidak perlu diunggah ke R2.

## Fase berikutnya

Prioritas v1 adalah memangkas waktu kirim, jadi hal berikut dikerjakan setelah alur kirim terbukti lancar di pemakaian nyata.

**Fase 2: kebersihan dan kenyamanan**
- F14: hapus MP4 lama di R2. Syarat: tentukan N hari, token R2 punya izin hapus, dan pemindaian tidak menganggap video terjadwal tanpa MP4 sebagai "kurang" (perlu penanda di manifest, misalnya `mp4_dihapus`). Dengan konfirmasi sebelum menghapus.
- F8: tombol buka thumbnail tersendiri.
- F11: peringatan caption melebihi batas karakter platform.
- Kemajuan unduhan (persentase) untuk video besar.
- Hapus folder `uji/` di bucket (keputusan Aqil).

**Fase 3: analisis**
- Angka performa (views, like, retensi) ditulis ke berkas JSON terpisah milik aplikasi di R2 (misalnya `_aplikasi/analitik/<bulan>.json`), memakai URL di manifest sebagai kunci. Sumber datanya diputuskan nanti: isi manual, ekspor dari platform, atau API.
- Tiap catatan analisis menyalin judul dan URL video supaya tetap utuh walau folder video dihapus dari R2.

**Fase 4: unggah langsung lewat API platform** (lihat bagian Fase 4 di bawah)
- YouTube dan Facebook dijadwalkan langsung lewat API; Instagram dijadwalkan lewat Worker Cloudflare milik pengguna (API Instagram tidak punya jadwal); TikTok hanya dikirim ke draf lewat API (diterbitkan sendiri di aplikasi TikTok); token di Windows Credential Manager.

**Nanti, kalau diperlukan**
- F13: ekspor jadwal minggu ini.
- Pilih tanggal massal ("atur otomatis") untuk video yang belum bertanggal.
- Android, hanya kalau desktop terbukti tidak cukup (build lewat GitHub Actions).
- Video panjang 16:9 (youtube.txt).

## Fase 4: unggah langsung lewat API platform

Ditambahkan 21 Des 2026 atas permintaan Aqil. Fakta API di bagian ini dicek dari dokumentasi resmi tiap platform pada 21 Des 2026 (sumber di akhir bagian). Aturan platform bisa berubah, jadi dicek ulang sebelum tiap tahap dibangun. Urutan Fase 4 terhadap Fase 2 dan 3 ditentukan Aqil.

**Tujuan:** Waybill mengirim video, caption, dan jadwal langsung ke platform dari laptop, sehingga langkah 4 sampai 6 di Alur pengguna (unduh, salin caption, buka situs, seret video, atur jam, Tandai Terjadwal) menjadi satu tombol per platform.

**Cakupan:** lokal dan pribadi saja. Waybill berjalan di laptop Windows Aqil dan hanya mengunggah ke 4 akun milik Aqil sendiri. Tidak ada server milik pengembang, dan tidak melayani pengguna lain. Satu pengecualian sejak 22 Des: untuk Instagram, Aqil memasang Worker Cloudflare di akun Cloudflare-nya sendiri (`apps/worker`), karena API Instagram tidak punya jadwal; Worker itu hanya menyimpan token dan jadwal milik Aqil. Aplikasi developer Google dan Meta yang dipakai adalah milik Aqil dan tetap dalam mode uji atau pengembangan. Semua API di bawah gratis untuk pemakaian ini, jadi biaya tetap Rp0.

**Perubahan keputusan:** v1 memutuskan "unggah dilakukan di situs platform lewat browser, tanpa bot pengklik". Fase ini mengubah bagian pertama keputusan itu. Unggah lewat API resmi bukan bot pengklik (tidak mengisi form atau mengklik situs platform), jadi larangan bot pengklik tetap berlaku. Jalur browser (F7, F9) tetap ada sebagai cadangan untuk platform yang belum tersambung atau saat API gagal. Waybill tetap tidak menyimpan kata sandi platform; yang disimpan hanya token akses dari login resmi.

### Ringkasan per platform

| Platform | Cara unggah | Jadwal | Batas dan syarat (dicek 21 Des) | Urutan |
| --- | --- | --- | --- | --- |
| YouTube Shorts | Data API v3 `videos.insert` dengan `status.privacyStatus` = `private` dan `status.publishAt` (ISO 8601; hanya boleh diatur bila video privat dan belum pernah tayang; waktu yang sudah lewat membuat video langsung tayang). Unggah resumable: sesi dimulai dengan `uploadType=resumable`, lalu `PUT` data; putus koneksi atau kode 500, 502, 503, 504 dilanjutkan dengan cek status (`Content-Range: bytes */TOTAL`) dan backoff; chunk kelipatan 256 KB; sesi yang kedaluwarsa memberi 404 sehingga dimulai ulang | Dijadwalkan YouTube dalam satu panggilan; laptop boleh mati setelah unggah selesai | Dokumentasi menyebut video dari proyek API yang belum diverifikasi tidak dibatasi privat dan tidak perlu audit untuk `public` atau `unlisted`; uji dulu dengan satu video `unlisted`. Bucket Video Uploads: 100 unggahan per hari dan 100 per menit per proyek, 1 unit per panggilan, reset tengah malam Waktu Pasifik. Berkas maksimum 256 GiB, tipe `video/*`. Scope `youtube.upload` | 1 |
| Facebook Page Reels | Graph API `/{page-id}/video_reels` (mulai, kirim file, selesai) dengan `video_state` = `SCHEDULED` dan `scheduled_publish_time` | Dijadwalkan Facebook; laptop boleh mati setelah unggah selesai | Izin `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`. Aplikasi Meta dalam mode pengembangan dengan Aqil sebagai admin, tanpa App Review untuk pemakaian sendiri | 2 |
| Instagram Reels | Content Publishing API: buat container `media_type` = `REELS` dengan unggah resumable ke `rupload.facebook.com`, tunggu `FINISHED`, lalu `media_publish`. **Keputusan 22 Des:** dikerjakan oleh Worker Cloudflare milik pengguna (`apps/worker`), bukan oleh Waybill | Tidak ada parameter jadwal. Meta menyebut aplikasi yang menawarkan jadwal harus mengatur waktunya sendiri, jadi Worker menyimpan jadwalnya dan menerbitkan tepat waktu (cron tiap menit; ketepatan sekitar 1 sampai 2 menit). Laptop boleh mati | Akun profesional yang terhubung ke Halaman Facebook. Izin `instagram_basic` dan `instagram_content_publish` (mode pengembangan, tanpa App Review untuk pemakaian sendiri; teruji 22 Des). Video 3 detik sampai 15 menit, maksimal 300 MB, 9:16. Batas 100 posting lewat API per 24 jam | 3 |
| TikTok | **Keputusan 22 Des:** Content Posting API jalur Upload (`/v2/post/publish/inbox/video/init/`, scope `video.upload`), bukan Direct Post | Tidak ada parameter jadwal, dan jalur draf tidak menerima caption atau judul. Video masuk ke kotak masuk akun (muncul sebagai notifikasi di aplikasi TikTok di ponsel, bukan di daftar Draf TikTok Studio web); pemilik akun menempel caption, mengatur jadwal atau menerbitkan sendiri. Waybill menyalin caption ke clipboard saat tombol kirim ditekan | Jalur draf tidak butuh audit; aplikasi cukup berstatus Sandbox dengan akun sendiri sebagai Target User. Direct Post (publik) butuh audit, dan sebelum lolos semua unggahan privat. 5 draf yang belum diposting per 24 jam. Video sampai 10 menit; unggah per potongan | 4 (selesai 22 Des, rilis 0.3.0) |

### Kebutuhan fungsional Fase 4

| Kode | Kebutuhan | Prioritas |
| --- | --- | --- |
| F16 | Sambungkan akun platform: di Pengaturan, per akun Waybill dan per platform, tombol **Sambungkan** membuka login OAuth resmi di browser bawaan (alur aplikasi desktop: redirect ke 127.0.0.1 dan PKCE), lalu Aqil memilih channel YouTube (termasuk Brand Account), Halaman Facebook, atau akun Instagram yang dipakai akun itu. Tombol **Putuskan** menghapus token. Status tiap sambungan tampil (tersambung, perlu login ulang). **Status (21 Des):** YouTube sudah dibangun: login desktop (127.0.0.1, PKCE) dibuka di profil browser akun bila dipilih, token per akun di Credential Manager (`yt-refresh-<id-akun>`), tombol Sambungkan, Sambungkan ulang, dan Putuskan (mencabut izin di Google), serta pemeriksaan status saat Pengaturan dibuka (tersambung, perlu login ulang, atau galat). Scope yang diminta `youtube.upload` dan `youtube.readonly` (yang kedua untuk membaca nama channel dan status pemrosesan sebelum thumbnail). Facebook, Instagram, dan TikTok menyusul | Wajib |
| F17 | Kredensial aplikasi developer (client ID dan secret Google, App ID dan secret Meta, client key TikTok) diisi di Pengaturan, tidak pernah ditulis ke repo. **Status (21 Des):** Google (client ID dan secret) sudah ada di Pengaturan dan disimpan di Credential Manager; Meta (22 Des) dan TikTok (client key dan secret sandbox) ikut disimpan di Credential Manager | Wajib |
| F18 | Unggah terjadwal (YouTube, lalu Facebook): tombol **Kirim dan jadwalkan** di panel Label Kirim mengambil MP4 dari R2 (diverifikasi ukuran dan SHA256 seperti F10), judul dan deskripsi atau caption dari `caption/`, serta tanggal dan jam rilis dari manifest, lalu mengunggah. Tombol menampilkan tujuan dengan jelas, misalnya "Kirim ke <nama channel>". Setelah platform menerima, status ditulis ke manifest (F20). Urutan YouTube yang sudah teruji (21 Des): mulai sesi resumable dengan metadata, kirim file, tunggu pemrosesan selesai, lalu pasang thumbnail dan baca ulang status. **Status (YouTube): dibangun, belum diuji dengan unggahan nyata dari aplikasi.** Tombol membuka dialog **Kirim ke YouTube** yang berisi judul, deskripsi, tanggal dan jam (WIB), kategori, pernyataan konten AI/sintetis, "dibuat untuk anak-anak", dan thumbnail (dari folder video atau file lain), semuanya bisa diubah sebelum kirim. Perubahan judul dan deskripsi hanya berlaku untuk unggahan itu (caption di R2 tidak ditimpa); perubahan tanggal atau jam ikut ditulis ke manifest. Bawaan kategori dan penanda AI diatur per akun di Pengaturan. Judul lebih dari 100 karakter atau jadwal kurang dari 5 menit dari sekarang membuat tombol Kirim tidak aktif. Video diunggah privat dengan `publishAt`; manifest ditulis begitu YouTube menerima file (supaya tidak terunggah ganda bila langkah berikutnya gagal), lalu aplikasi menunggu pemrosesan, memasang thumbnail, dan membaca ulang jadwal dan privasi. Kegagalan thumbnail atau baca ulang hanya menjadi peringatan. **Teruji pada akun lain (22 Des):** kirim ke akun YouTube selain Teman Pulang berjalan (dilaporkan Aqil). **Facebook (Halaman, Reels) selesai dan teruji (22 Des, rilis 0.1.2):** dialog Kirim ke Facebook (caption, tanggal dan jam WIB, tanda konten AI), jadwal 10 menit sampai 29 hari, Graph API v27.0 dengan Facebook Login for Business dan token Halaman; satu Reel nyata ke Halaman Siraman Rohani terjadwal dan muncul benar di Dasbor Kreator. Profil pribadi tidak bisa lewat API (tetap manual). Aplikasi Meta jangan diterbitkan (login localhost hanya otomatis diizinkan di mode pengembangan). | Wajib |
| F19 | Terbit di jam rilis (Instagram, TikTok). **Instagram: selesai dan teruji (22 Des, rilis 0.2.0), lewat Worker Cloudflare (`apps/worker`, TypeScript).** Waybill mengirim token Halaman (disimpan terenkripsi AES-GCM di D1) dan tugas (kunci video di R2, caption, jam rilis, tampil di feed) ke Worker; Worker membaca video langsung dari R2 lewat binding (kunci R2 tidak disimpan di Worker), menyiapkan unggahan 10 menit sebelum jam rilis (container, `rupload`, tunggu `FINISHED`), menerbitkan tepat waktu, lalu menulis `via: "worker"`, `id`, `url`, `terbit_pada` ke `manifest.json` dengan ETag. Status tugas: terjadwal, menyiapkan, diunggah, siap, menerbitkan, terbit, gagal. Tugas bisa dibatalkan sungguhan sebelum terbit. Jadwal yang terlewat lebih dari 60 menit tidak diterbitkan (ditandai gagal). Token kedaluwarsa (kode 190) ditampilkan sebagai "Perlu login ulang". Di Waybill: kartu Pengaturan **Instagram (Worker)** (alamat dan kunci API di Credential Manager), Sambungkan Halaman ikut membaca akun Instagram dan mengirim tokennya, dialog **Jadwalkan ke Instagram** di tab IG Label Kirim. Teruji dengan Reel nyata ke aqil.co.id lewat aplikasi (terbit tepat jam rilis, manifest benar). Belum teruji: pembatalan dari aplikasi, token kedaluwarsa, akun Retailku. Kuota gratis Cloudflare lebih dari cukup. **TikTok: belum**; mengirim file dari Waybill atau lewat Worker, ditentukan setelah riset API | Instagram: Wajib; TikTok: lihat F24 |
| F20 | Status di manifest tetap memakai `status.<platform>` seperti F9, ditambah `via` (`api`, `worker`, atau `manual`), `id` postingan di platform, dan `url` bila sudah diketahui (YouTube dan Facebook langsung setelah unggah; Instagram dan TikTok setelah terbit). Dengan begitu Riwayat (F12) tetap jalan tanpa perubahan dan URL tidak perlu ditempel manual untuk jalur API. Tandai Terjadwal manual tetap ada untuk jalur browser. Field lain di manifest dipertahankan | Wajib |
| F21 | Penyimpanan rahasia: refresh token, token Halaman, dan kredensial aplikasi developer disimpan di Windows Credential Manager lewat crate `keyring` di sisi Rust, dan tidak pernah dikirim ke frontend (webview hanya menerima status sambungan). Kunci rahasia R2 ikut dipindah dari localStorage webview ke Credential Manager, dengan tombol **Tampilkan** di Pengaturan supaya bisa disalin untuk cadangan. **Status (21 Des):** bagian kunci rahasia R2 sudah dibangun (modul `secrets.rs`, perintah `secret_set`/`secret_has`/`secret_get`/`secret_delete`, migrasi otomatis dari localStorage, tombol Tampilkan); penyimpanan token platform dibangun bersama F16 | Wajib |
| F22 | Pindah laptop: token platform tidak dicadangkan; di laptop baru cukup login ulang. Opsional: ekspor pengaturan (akun, jam bawaan, alamat, kunci R2) ke berkas yang dienkripsi kata sandi | Nanti |
| F23 | Log kirim lokal: tiap panggilan API dicatat (waktu, akun, platform, hasil, pesan galat) tanpa token atau URL bertanda tangan, untuk menelusuri unggahan yang gagal. **Status: dibangun 22 Des, menunggu uji coba.** Berkas `kirim.jsonl` di folder log aplikasi (`%LOCALAPPDATA%\com.aqil.contentscheduler\logs`), satu baris JSON per kejadian (`mulai`, `diterima`, `selesai`, `gagal` dengan tahap terakhir, serta `sambung` dan `putus` akun). Pesan disaring dulu: query alamat (`upload_id`), token Google (`ya29.`, `1//`), `Bearer`, dan pasangan `token=`/`secret=`/`code=` disembunyikan. Dipangkas ke 1000 baris terakhir saat melewati 512 KB. Kegagalan menulis log tidak menggagalkan pengiriman. Di Pengaturan, bagian **Log kirim** menampilkan 8 catatan terbaru, tombol Segarkan, Buka folder log, dan Hapus log (dengan konfirmasi) | Sebaiknya |
| F24 | Kirim ke draf TikTok (rilis 0.3.0, teruji 22 Des). Login lewat OAuth PKCE (`code_challenge` berupa HEX SHA-256) ke `http://127.0.0.1:<port acak>/callback/` (alamat balik didaftarkan di Login Kit dengan wildcard port); tukar kode, simpan token akses dan penyegar di Credential Manager (`tiktok-<id akun>`), perbarui otomatis. Tombol **Kirim ke draf TikTok** di tab TT: Waybill mengunduh dan memverifikasi MP4 (seperti F10), memulai unggahan `FILE_UPLOAD` (satu potongan sampai 60 MB; lebih besar dipotong 30 MB, potongan terakhir menampung sisa), mengirim potongan berurutan dengan `Content-Range`, lalu membaca `status/fetch/` sampai `SEND_TO_USER_INBOX`. Manifest tidak diubah otomatis; Aqil menandai terjadwal sendiri setelah menerbitkan di aplikasi TikTok. Pengaturan: kartu TikTok (client key dan secret) dan baris Akun TikTok per akun. Teruji: satu video sungguhan sampai ke ponsel sebagai notifikasi. Belum teruji: akun lain, video besar (banyak potongan), token kedaluwarsa | Opsional |

### Urutan pengerjaan

1. Penyimpanan rahasia (F21) serta Sambungkan akun dan kredensial (F16, F17), dimulai dari YouTube.
2. YouTube Shorts terjadwal (F18, F20, F23). Uji pertama: satu video ke satu channel.
3. Facebook Page Reels terjadwal.
4. Instagram Reels terbit di jam rilis (F19) lewat Worker Cloudflare. Selesai 22 Des 2026.
5. TikTok: kirim ke draf lewat API (F24). Selesai 22 Des 2026. Penerbitan otomatis (Direct Post) menunggu audit TikTok dan tidak dikerjakan.

### Persiapan sekali di sisi Aqil

- **Google Cloud Console (sudah dikerjakan 21 Des):** proyek "Waybill" dengan YouTube Data API v3 aktif, layar persetujuan bertipe **External** berstatus **Testing**, dan klien OAuth tipe **Desktop app**. Client ID dan secret ada di `internal\.env` (gitignored), tidak di repo. Tiap akun Google yang memegang channel ditambahkan di **Audience → Test users** (batas 100). Tipe Personal tidak dipakai: dokumentasi Google menyebutnya hanya untuk satu akun pembuat proyek tanpa verifikasi dan tanpa batas 7 hari, tetapi pilihan itu tidak tersedia di proyek ini dan tipenya tidak bisa diubah setelah dibuat. Konsekuensinya, refresh token berlaku sekitar 7 hari selama status Testing (login ulang mingguan). Calon jalan keluar: ubah status ke **In production** (butuh halaman Branding lengkap); aplikasi tanpa verifikasi hanya menampilkan peringatan "unverified app" dan dibatasi 100 pengguna baru, cukup untuk pemakaian pribadi. Belum diuji untuk `youtube.upload`.
- **Hasil uji login 21 Des (skrip sekali pakai, bukan bagian aplikasi):** login OAuth desktop (loopback 127.0.0.1 dengan PKCE) berhasil untuk channel Iseng Nanya dan Teman Pulang yang berada di akun Google berbeda, dengan refresh token dan scope `youtube.upload`. Tiap login hanya memberi satu channel (yang dipilih di layar "akun atau akun bisnis"; Brand Account seperti Retailku muncul di sana), jadi Waybill menyimpan satu token per akun Waybill. Menukar kode tanpa client secret gagal (`client_secret is missing`), jadi secret wajib. Belum diuji di sini: masa berlaku token.
- **Hasil uji unggah 21 Des (skrip sekali pakai):** ke channel Teman Pulang, video MP4 7,7 MB diunggah lewat sesi resumable dengan token dari login desktop (scope `youtube.upload` dan `youtube.readonly`). Metadata `status`: `privacyStatus` = `private`, `publishAt` = `2027-12-21T19:00:00+07:00`, `selfDeclaredMadeForKids` = false. YouTube menyimpannya sebagai `2027-12-21T12:00:00Z` (waktu yang sama, jadi offset diterima dan dikonversi benar) dan video berstatus `uploaded`. Urutan thumbnail yang berhasil: tunggu `processingDetails.processingStatus` = `succeeded` (dipoll tiap 5 detik, selesai dalam hitungan menit), lalu `thumbnails.set` dengan JPEG 130 KB; responsnya memuat ukuran `default` sampai `maxres` dan `shortsAspectRatio`. Video uji dihapus Aqil lewat YouTube Studio karena token unggah tidak boleh menghapus (hapus perlu scope lebih luas). Belum diuji di channel lain: syarat thumbnail kustom per channel.
- **Hasil uji keseluruhan 21 Des (skrip sekali pakai, Teman Pulang):** alur lengkap berhasil. Manifest dan `caption/youtube-shorts.txt` dibaca dari R2 (caption cocok dengan pola `JUDUL`/`DESKRIPSI`; judul 42 karakter, batas YouTube 100), SHA256 dan ukuran MP4 lokal dicocokkan dengan manifest, video diunggah dengan judul dan deskripsi asli sebagai privat dengan `publishAt` jauh di depan, pemrosesan selesai, thumbnail terpasang (respons memuat `shortsAspectRatio`), refresh token berhasil ditukar dengan token akses baru, dan pembacaan ulang dengan token baru menunjukkan judul, deskripsi, status privat, `publishAt` (disimpan sebagai UTC), durasi 54 detik, dan thumbnail kustom sesuai yang dikirim. Video uji dihapus Aqil lewat YouTube Studio. Skrip uji tidak menyimpan token ke disk.
- **Meta for Developers:** buat aplikasi dalam mode pengembangan dengan Aqil sebagai admin, lalu tambahkan izin Facebook di atas (izin publikasi Instagram ditambahkan saat tahap Instagram). FB dan IG Aqil dikelola lewat Meta Business Suite.
- **Instagram:** pastikan tiap akun IG adalah akun profesional yang terhubung ke Halaman Facebook akun itu.
- **TikTok for Developers:** buat aplikasi (Login Kit dan Content Posting API, scope `user.info.basic` dan `video.upload`), platform Desktop, daftarkan alamat balik `http://127.0.0.1:*/callback/`. Pakai tab **Sandbox** (tanpa review) dan tambahkan akun TikTok sendiri sebagai Target User; client key dan secret sandbox berbeda dari Production.

### Risiko Fase 4

| Risiko | Dampak | Penanganan |
| --- | --- | --- |
| Token platform bocor | Orang lain bisa mengunggah atas nama akun Aqil | Token hanya di Credential Manager, tidak ke frontend, tidak di log, scope sekecil mungkin (`youtube.upload`, bukan akses YouTube penuh); tombol Putuskan; akses bisa dicabut dari pengaturan keamanan akun Google atau Meta bila curiga |
| Refresh token Google berhenti berlaku (7 hari karena proyek External berstatus Testing; juga bila dicabut, tidak dipakai 6 bulan, atau melewati batas 100 token per akun per client ID) | Unggah YouTube gagal | Waybill memeriksa sambungan sebelum kirim dan menampilkan "perlu login ulang"; simpan satu refresh token per akun dan pakai ulang, jangan membuat token baru tiap membuka aplikasi karena yang paling lama dibatalkan otomatis; coba status In production untuk menghilangkan batas 7 hari |
| Kuota atau batas harian (YouTube 100 unggahan per hari, Instagram 100 posting per 24 jam) | Kirim gagal di hari padat | Kebutuhan 4 akun jauh di bawah batas; pesan galat kuota ditampilkan jelas dan jalur browser tetap tersedia |
| Laptop mati atau Waybill tertutup di jam rilis TikTok | Video tidak terbit tepat waktu | Status Terlambat dengan pilihan terbit sekarang, ganti jam, atau browser. YouTube, Facebook, dan Instagram tidak terpengaruh karena dijadwalkan platform atau Worker |
| Token Instagram kedaluwarsa (akses data Meta sekitar 90 hari) atau Worker mati | Reel tidak terbit | Worker menandai tugas gagal dengan "Perlu login ulang"; di Waybill tombol Sambungkan ulang Halaman mengirim token baru. Jadwal yang terlewat lebih dari 60 menit tidak diterbitkan diam-diam |
| Presigned URL tersebar | File itu bisa diunduh orang lain selama URL berlaku | Umur pendek, satu file, dibuat hanya saat terbit, tidak dicatat di log |
| Unggah ganda setelah koneksi putus atau dicoba ulang | Video tayang dua kali | Baca ulang manifest sebelum kirim; jangan kirim kalau `status.<platform>` sudah berisi `id`; minta konfirmasi sebelum kirim ulang |
| Akun tertukar (channel atau Halaman salah) | Video tayang di akun lain | Pemetaan akun ke channel atau Halaman ditetapkan di Pengaturan dan nama tujuan tampil di tombol kirim |
| API atau aturan platform berubah | Fitur kirim berhenti bekerja | Jalur browser tetap ada; dokumentasi dicek ulang sebelum tiap tahap |

### Pertanyaan terbuka Fase 4

- [x] YouTube: satu proyek cukup untuk semua channel, termasuk yang berada di akun Google berbeda, selama tiap akun ditambahkan sebagai Test user (diuji 21 Des dengan Iseng Nanya dan Teman Pulang). Channel Retailku (Brand Account) muncul di layar pilihan dan Religi belum dipastikan; belum diuji penuh.
- [ ] YouTube: apakah status In production tanpa verifikasi menghilangkan kedaluwarsa token 7 hari untuk scope `youtube.upload`; diuji setelah halaman Branding dilengkapi.
- [x] TikTok: audit tidak dikerjakan; TikTok dikirim ke draf lewat API tanpa audit (Aqil 22 Des).
- [x] Instagram: dijadwalkan lewat Worker Cloudflare milik pengguna, jadi laptop tidak perlu menyala (Aqil 22 Des: "tidak masalah dengan cloud worker"). Halaman privasi diubah menyesuaikan.
- [x] TikTok: tetap manual untuk menerbitkan; Waybill hanya mengirim video ke draf, jadi jadwal diatur di aplikasi TikTok (22 Des).
- [ ] Facebook: masa berlaku token Halaman dalam mode pengembangan dipastikan saat tahap Facebook dibangun.
- [x] YouTube thumbnail: `thumbnails.set` berhasil di Teman Pulang setelah video selesai diproses (JPEG, scope `youtube.upload`). Dokumentasi menyebut `image/jpeg` dan `image/png`, maksimum 50 MiB, dan hanya setelah `processingStatus` = `succeeded`. Syarat akun untuk thumbnail kustom tidak tertulis; perlu dicek tiap channel saat tersambung (Retailku, Religi, Iseng Nanya) dan pesan galat Google ditampilkan apa adanya.
- [ ] YouTube: penanda konten buatan AI. Field `status.containsSyntheticMedia` diterima saat unggah tanpa galat (diuji 21 Des dengan nilai `false` hanya untuk menguji field), tetapi tidak muncul di pembacaan ulang `videos.list` sehingga tidak terbukti tersimpan; dicek di YouTube Studio (Detail, konten yang diubah atau sintetis). Nilai yang benar untuk video Waybill adalah keputusan Aqil dan bukan ditentukan aplikasi secara diam-diam. Perlakuan Shorts lewat API tidak ditemukan di dokumentasi. Judul dan deskripsi asli sudah teruji.
- [ ] YouTube: aplikasi menghapus video tidak termasuk rencana; kalau kelak perlu (misalnya membersihkan unggahan gagal), butuh scope lebih luas dan keputusan Aqil.
- [x] YouTube: client secret wajib. Dokumentasi menandainya Optional untuk klien desktop, tetapi penukaran kode tanpa secret ditolak Google (`invalid_request - client_secret is missing`, diuji 21 Des). Secret disimpan di Credential Manager (F21), bukan di repo.
- [ ] YouTube: apakah `youtube.upload` ditandai sensitive pada layar persetujuan OAuth tidak tertulis di dokumentasi; dilihat langsung di Google Cloud Console..
- [ ] Repo publik: kode OAuth aman dipublikasikan, tetapi client secret, token, serta ID channel atau Halaman pribadi tidak boleh masuk repo.

Sumber (dicek 21 Des 2026): [YouTube videos.insert](https://developers.google.com/youtube/v3/docs/videos/insert), [YouTube videos (publishAt)](https://developers.google.com/youtube/v3/docs/videos), [YouTube kuota](https://developers.google.com/youtube/v3/determine_quota_cost), [YouTube resumable upload](https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol), [YouTube thumbnails.set](https://developers.google.com/youtube/v3/docs/thumbnails/set), [Google OAuth untuk aplikasi desktop](https://developers.google.com/identity/protocols/oauth2/native-app), [Google OAuth (masa berlaku token)](https://developers.google.com/identity/protocols/oauth2), [Google Cloud: publishing status dan tipe pengguna](https://support.google.com/cloud/answer/15549945), [Facebook Page video_reels](https://developers.facebook.com/docs/graph-api/reference/page/video_reels), [Instagram Content Publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/), [TikTok Direct Post](https://developers.tiktok.com/docs/en/content-posting-api-reference-direct-post).

## Risiko

| Risiko | Dampak | Penanganan |
| --- | --- | --- |
| Manifest ditulis dua pihak (Claude saat unggah, aplikasi saat tandai) | Field saling menimpa | Claude menulis sekali saat unggah; aplikasi hanya mengubah `tanggal_rilis`, `jam_rilis`, dan `status`, dan membaca ulang manifest sebelum menulis |
| Kunci R2 bocor lewat repo publik | Orang lain bisa membaca atau menghapus isi bucket | Token dibatasi ke satu bucket, hanya di pengaturan lokal, ada .gitignore dan pemindaian rahasia |
| Kuota gratis 10 GB penuh | Unggahan dari Claude gagal atau mulai berbiaya | Hanya file yang diperlukan diunggah; F14 menghapus MP4 yang sudah terjadwal; pasang peringatan pemakaian |
| Jam rilis bawaan salah | Video terjadwal di jam yang keliru | Konfirmasi Aqil sebelum Kalender dibangun; jam bisa diubah per video |
| Versi MP4 salah terpilih (ada v1, v2, v3 dan `-render-ulang`) | Video lama terunggah | Claude yang memilih versi tertinggi dan menuliskannya di manifest; aplikasi hanya memakai file yang disebut manifest |
| Unggah dilakukan di situs platform lewat browser, jadi login 4 akun tetap diperlukan | Waktu hemat dari aplikasi hanya sebagian | Tiap akun dipetakan ke satu profil Chrome atau Edge yang sudah login ke akun itu, dan halaman unggah langsung dibuka di profil tersebut. Perlu dibuat dulu satu profil browser per akun dan login sekali. Fase 4 mengurangi ini untuk platform yang tersambung lewat API |
| Halaman unggah platform berubah alamat atau tampilan | Tombol "Buka halaman unggah" salah arah | Alamat tiap platform disimpan di pengaturan dan bisa diubah |
| Thumbnail Shorts bukan fitur unggah standar di semua platform | Thumbnail tidak terpakai | Sediakan tombol buka thumbnail; Aqil memakainya sebagai cover |
| Tidak ada tampilan folder bawaan di R2 | Aqil tidak bisa melihat atau menaruh file manual dengan mudah | Aplikasi menampilkan daftar objek; untuk darurat pakai dashboard Cloudflare |

## Metrik keberhasilan

- Waktu unggah dan jadwal satu minggu (4 akun) turun minimal 50% dibanding cara sekarang; Aqil mencatat waktu satu minggu sebelum dan sesudah.
- Nol salah unggah (akun, caption, atau tanggal tertukar) dalam 4 minggu pertama.
- 100% video yang diunggah ke R2 masuk antrean tanpa perlu dicari manual.
- Aqil tidak perlu lagi memberi tahu thread Claude bahwa video sudah dijadwalkan; thread membaca status dari manifest.

## Pertanyaan terbuka

Keputusan Aqil 21 Des: penyimpanan = Cloudflare R2 (menggantikan Google Drive); jalur tetap `<akun>/<nama-folder-project>/` dengan manifest.json; tanggal video belum bertanggal ditentukan di aplikasi; jam rilis = jam bawaan per akun; akun dan platform tidak dikunci; teknologi = Tauri, desktop Windows saja dulu (Android hanya kalau nanti diperlukan); fitur share dibatalkan, unggah dilakukan di situs platform lewat browser (diubah sebagian oleh Fase 4: unggah lewat API resmi, jalur browser tetap jadi cadangan); tanpa bot pengklik; video panjang menyusul; kode di repo GitHub publik.

- [x] Share sistem dan Android dibatalkan dari v1; desktop dulu (Aqil 21 Des). Konfirmasi lama soal menjadwalkan lewat share di HP tidak berlaku lagi.
- [x] Alamat halaman unggah disimpan di Pengaturan dan bisa diubah (Aqil 21 Des). Nilai awal YouTube dan TikTok masuk akal; alamat Instagram dan Facebook (Meta Business Suite) belum diverifikasi.
- [x] Halaman unggah dibuka di profil browser khusus per akun (Aqil 21 Des, salah satu pain point utama). Dipetakan di Pengaturan; Chrome dan Edge didukung.
- [ ] Buat satu profil Chrome atau Edge per akun dan login ke platformnya, lalu petakan di Pengaturan.
- [ ] Pastikan alamat halaman unggah Instagram dan Facebook yang dipakai Aqil (unggah langsung atau Meta Business Suite).
- [x] Claude di cloud mengunggah ke R2: 20 MiB, 80 MiB, dan MP4 77,5 MB berhasil (21 Des). Bucket dan token R2 sudah dibuat; aplikasi terhubung ke bucket (tes koneksi 21 Des).
- [x] Thread Claude sudah mengunggah video nyata beserta manifest.json ke R2 (34 video per 21 Des), dan pemindaian membacanya.
- [ ] Hapus folder `uji/` di bucket (video nyata sudah masuk; menunggu keputusan Aqil).
- [x] Jam rilis berbeda-beda, bisa berganti, dan satu akun bisa rilis dua kali sehari (Aqil 21 Des): jam bawaan hanya nilai awal, jam diatur per video dan per platform (F6, F11, manifest).
- [ ] Isi jam bawaan awal per akun di Pengaturan sesuai kebiasaan sekarang (nilai di mockup hanya contoh).
- [ ] Hitung N hari untuk F14 (Fase 2; nilai sementara di Riwayat: 14 hari).
- [x] Riwayat dasar dibangun (F12); analisis ditunda ke Fase 3; prioritas v1 adalah memangkas waktu kirim (Aqil 21 Des). Syarat supaya riwayat tidak hilang: folder video dan manifest.json di R2 tidak dihapus walau sudah terjadwal (F14 hanya menghapus MP4). Angka performa (views, like, retensi) belum punya sumber: ditentukan nanti (isi manual, ekspor dari platform, atau API), perkiraan datanya kecil (satu JSON per bulan di R2).
- [ ] Nama repo dan aplikasi ditentukan setelah aplikasi jadi.
- Dibatalkan karena R2: gabung potongan .partNN dan gabung.ps1 (video diunggah utuh), pindah folder ke terjadwal/ (diganti status di manifest), tebakan tahun dari nama file (nama folder sudah memuat tahun).
