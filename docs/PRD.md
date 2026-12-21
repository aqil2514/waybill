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
| Kalender mingguan per akun dan platform, dengan status tiap slot, plus daftar video yang belum diberi tanggal | Unggah otomatis lewat API platform (YouTube, TikTok, Graph API) |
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
| F15 | Pembaruan otomatis: Waybill memeriksa rilis terbaru di GitHub saat dibuka dan menampilkan pita "versi baru tersedia"; pemasangan hanya setelah Aqil menekan tombol, dan pembaruan harus bertanda tangan kunci kita. Bisa diperiksa manual di Pengaturan. Pemasang dibangun oleh GitHub Actions | Wajib (selesai dibangun 21 Des; belum teruji karena belum ada rilis) |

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
- `status.<platform>.url` (opsional): URL video di platform, ditempel manual setelah tayang di panel Label Kirim. Dipakai Riwayat nanti untuk membuka video dengan satu klik, jadi riwayat tetap berguna walau MP4 di R2 dibersihkan. Aplikasi tidak bisa mengambil URL otomatis. Data analisis yang terus bertambah (views, like) kelak ditulis ke berkas JSON terpisah milik aplikasi, bukan ke manifest.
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

**Nanti, kalau diperlukan**
- F13: ekspor jadwal minggu ini.
- Pilih tanggal massal ("atur otomatis") untuk video yang belum bertanggal.
- Android, hanya kalau desktop terbukti tidak cukup (build lewat GitHub Actions).
- Video panjang 16:9 (youtube.txt).

## Risiko

| Risiko | Dampak | Penanganan |
| --- | --- | --- |
| Manifest ditulis dua pihak (Claude saat unggah, aplikasi saat tandai) | Field saling menimpa | Claude menulis sekali saat unggah; aplikasi hanya mengubah `tanggal_rilis`, `jam_rilis`, dan `status`, dan membaca ulang manifest sebelum menulis |
| Kunci R2 bocor lewat repo publik | Orang lain bisa membaca atau menghapus isi bucket | Token dibatasi ke satu bucket, hanya di pengaturan lokal, ada .gitignore dan pemindaian rahasia |
| Kuota gratis 10 GB penuh | Unggahan dari Claude gagal atau mulai berbiaya | Hanya file yang diperlukan diunggah; F14 menghapus MP4 yang sudah terjadwal; pasang peringatan pemakaian |
| Jam rilis bawaan salah | Video terjadwal di jam yang keliru | Konfirmasi Aqil sebelum Kalender dibangun; jam bisa diubah per video |
| Versi MP4 salah terpilih (ada v1, v2, v3 dan `-render-ulang`) | Video lama terunggah | Claude yang memilih versi tertinggi dan menuliskannya di manifest; aplikasi hanya memakai file yang disebut manifest |
| Unggah dilakukan di situs platform lewat browser, jadi login 4 akun tetap diperlukan | Waktu hemat dari aplikasi hanya sebagian | Tiap akun dipetakan ke satu profil Chrome atau Edge yang sudah login ke akun itu, dan halaman unggah langsung dibuka di profil tersebut. Perlu dibuat dulu satu profil browser per akun dan login sekali |
| Halaman unggah platform berubah alamat atau tampilan | Tombol "Buka halaman unggah" salah arah | Alamat tiap platform disimpan di pengaturan dan bisa diubah |
| Thumbnail Shorts bukan fitur unggah standar di semua platform | Thumbnail tidak terpakai | Sediakan tombol buka thumbnail; Aqil memakainya sebagai cover |
| Tidak ada tampilan folder bawaan di R2 | Aqil tidak bisa melihat atau menaruh file manual dengan mudah | Aplikasi menampilkan daftar objek; untuk darurat pakai dashboard Cloudflare |

## Metrik keberhasilan

- Waktu unggah dan jadwal satu minggu (4 akun) turun minimal 50% dibanding cara sekarang; Aqil mencatat waktu satu minggu sebelum dan sesudah.
- Nol salah unggah (akun, caption, atau tanggal tertukar) dalam 4 minggu pertama.
- 100% video yang diunggah ke R2 masuk antrean tanpa perlu dicari manual.
- Aqil tidak perlu lagi memberi tahu thread Claude bahwa video sudah dijadwalkan; thread membaca status dari manifest.

## Pertanyaan terbuka

Keputusan Aqil 21 Des: penyimpanan = Cloudflare R2 (menggantikan Google Drive); jalur tetap `<akun>/<nama-folder-project>/` dengan manifest.json; tanggal video belum bertanggal ditentukan di aplikasi; jam rilis = jam bawaan per akun; akun dan platform tidak dikunci; teknologi = Tauri, desktop Windows saja dulu (Android hanya kalau nanti diperlukan); fitur share dibatalkan, unggah dilakukan di situs platform lewat browser; tanpa bot pengklik; video panjang menyusul; kode di repo GitHub publik.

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
