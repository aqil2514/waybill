# Waybill: aplikasi pengunggah konten

Aplikasi Tauri 2 + React untuk Windows yang mengubah folder video per akun di bucket Cloudflare R2 menjadi antrean unggah per akun, per tanggal, per platform (YouTube Shorts, Instagram Reels, TikTok, Facebook). Video dikirim langsung sejauh platformnya mengizinkan:

| Platform | Cara kirim |
|---|---|
| YouTube Shorts | Diunggah dan dijadwalkan dari Waybill |
| Facebook (Halaman) | Reels dikirim dan dijadwalkan dari Waybill |
| Instagram Reels | Dijadwalkan lewat Cloudflare Worker milik Anda sendiri ([apps/worker](apps/worker/README.md)) |
| TikTok | Dikirim ke draf; caption dan penerbitan diselesaikan di aplikasi TikTok |
| Facebook (profil pribadi) | Unggah sendiri; Waybill menyiapkan paketnya |

Android ditunda sampai versi desktop terbukti dan memang diperlukan.

## Status

Versi terbaru 0.3.0 ([catatan rilis](docs/release/v0.3.0.md)). Sudah jalan di [apps/tauri/](apps/tauri/) dan [apps/worker/](apps/worker/):

- **Pengaturan** (tab Koneksi, Akun, Unggah & unduh, Aplikasi): koneksi R2 dengan tes koneksi, sambungan YouTube, Halaman Facebook, Worker Instagram, dan TikTok, log kirim, daftar akun (folder, platform aktif, jam bawaan), alamat halaman unggah per platform, browser dan profil Chrome/Edge per akun, folder unduhan.
- **Kalender:** minggu per akun dari pemindaian R2, baki video belum bertanggal, pilih tanggal (ditulis ke `manifest.json`), peringatan slot kembar.
- **Label Kirim** (panel di Kalender): unduh video dengan cek SHA256, salin judul/deskripsi/caption, salin path dan buka folder, buka halaman unggah, tandai terjadwal, jam per video dan platform, URL video setelah tayang, hapus unduhan manual.
- **Kirim langsung** (dari Label Kirim): YouTube, Halaman Facebook, jadwal Instagram lewat Worker, dan draf TikTok.
- **Riwayat:** video yang sudah ditandai terjadwal per hari, status akan tayang / sudah tayang / lewat tanggal, buka video dari URL, pemakaian R2.

Belum (lihat bagian Fase berikutnya di PRD): hapus MP4 lama di R2 (F14), tombol buka thumbnail, peringatan batas karakter caption, analisis performa, ekspor jadwal.

## Menjalankan

```
npm install      # memasang dependensi apps/tauri
npm run dev      # jendela desktop (Tauri)
npm run dev:web  # hanya frontend di browser (R2, folder, dan profil browser tidak jalan di sini)
```

Kunci R2 diisi lewat halaman Pengaturan dan disimpan lokal; jangan taruh di repo. Folder `internal/` berisi kredensial lokal dan sudah di `.gitignore`.

## Dokumen

- PRD: [docs/PRD.md](docs/PRD.md)
- Desain: gaya **Label Kirim** (krem, hitam, kuning, garis tebal)
  - Kalender: [docs/desain/b-kalender-laptop.png](docs/desain/b-kalender-laptop.png), tab YouTube: [docs/desain/b-kalender-yt-laptop.png](docs/desain/b-kalender-yt-laptop.png)
  - Riwayat: [docs/desain/b-riwayat-laptop.png](docs/desain/b-riwayat-laptop.png)
  - Pengaturan: [docs/desain/b-pengaturan-laptop.png](docs/desain/b-pengaturan-laptop.png)
  - Ikon: [docs/desain/ikon.svg](docs/desain/ikon.svg) (sumber), [docs/desain/ikon-1024.png](docs/desain/ikon-1024.png)
- Desain awal Label Kirim ([laptop](docs/desain/b-label-kirim-laptop.png), [HP](docs/desain/b-label-kirim-hp.png)) dan arah lain yang tidak dipilih (Lembar Rundown, Meja Malam) tetap di `docs/desain/` sebagai arsip.

## Catatan

- Desain awal Label Kirim masih menyebut Drive, penggabungan potongan, dan pindah folder; semuanya sudah diganti R2 dan `manifest.json` (lihat PRD).
- Mockup Kalender masih memuat tombol "Salin caption & share" / "Siapkan unggah" dan nama lama "Antrean Kirim". Fitur share dibatalkan, dan di aplikasi tombolnya dipecah (Unduh video, Salin caption, Buka folder, Buka halaman unggah). Mockup sengaja tidak diubah.
- Identifier aplikasi tetap `com.aqil.contentscheduler` dan nama crate Rust tetap `tauri`. Pengaturan lokal (kunci R2, akun) bergantung pada identifier itu, jadi tidak diganti bersama nama Waybill.

## Merilis versi baru

Pemasang Windows dibangun otomatis oleh GitHub Actions ([.github/workflows/release.yml](.github/workflows/release.yml)); tes tiap perubahan dijalankan oleh [ci.yml](.github/workflows/ci.yml).

**Sekali saja: kunci pembaruan otomatis.** Waybill memeriksa rilis terbaru di `github.com/aqil2514/waybill` dan hanya memasang pembaruan yang ditandatangani kunci kita. Pasangan kuncinya sudah dibuat di `internal/updater/` (folder itu di `.gitignore`):

1. Kunci publik (`waybill.key.pub`) sudah tertanam di `apps/tauri/src-tauri/tauri.conf.json`.
2. Kunci **privat** (`waybill.key`) jangan pernah dikirim ke repo. Buka isinya, lalu simpan sebagai rahasia repo: GitHub > Settings > Secrets and variables > Actions > New repository secret, nama `TAURI_SIGNING_PRIVATE_KEY`, isi dengan seluruh isi berkas itu.
3. **Cadangkan** `waybill.key` di tempat aman. Kalau hilang, aplikasi yang sudah terpasang tidak bisa menerima pembaruan lagi dan pengguna harus memasang ulang secara manual dengan kunci baru.

**Tiap rilis:**

1. Naikkan nomor versi dengan nilai yang sama di tiga tempat: `apps/tauri/src-tauri/tauri.conf.json`, `apps/tauri/src-tauri/Cargo.toml`, dan `apps/tauri/package.json`.
2. Tulis catatan rilis untuk pengguna di `docs/release/v<versi>.md` (contoh: [v0.1.1.md](docs/release/v0.1.1.md)). Bagian di atas garis `---` yang masuk ke halaman rilis; bagian di bawahnya catatan pengelola.
3. Buat tag yang cocok dan dorong: `git tag v0.1.1 && git push origin v0.1.1`.
4. Tunggu workflow **Rilis** selesai, lalu buka halaman Releases. Rilis dibuat sebagai **draf**: periksa isinya, lalu tekan **Publish release**. Pembaruan otomatis baru terlihat oleh aplikasi setelah rilis dipublikasikan.

Halaman rilis disusun otomatis oleh `release.yml` dari catatan versi itu (`docs/release/v<versi>.md`) ditambah panduan umum di [docs/release/pemasangan.md](docs/release/pemasangan.md) (cara memasang, peringatan Windows, pembaruan); ubah salah satunya kalau ada yang berubah. Pemasangnya belum ditandatangani secara digital oleh sertifikat Windows, jadi Windows menampilkan peringatan "Windows melindungi PC Anda" yang dijelaskan di catatan rilis. Itu terpisah dari kunci pembaruan di atas.

**Membangun pemasang di komputer sendiri** (`npm run build`) kini juga butuh kunci privat: set variabel lingkungan `TAURI_SIGNING_PRIVATE_KEY` ke isi `internal/updater/waybill.key` sebelum menjalankannya. `npm run dev` tidak membutuhkannya.
