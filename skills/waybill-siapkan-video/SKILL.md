---
name: waybill-siapkan-video
description: "Menyiapkan folder video yang bisa dibaca aplikasi Waybill: susunan folder di bucket Cloudflare R2, manifest.json (ukuran dan SHA-256 mp4), dan berkas caption per platform (YouTube Shorts, TikTok, Instagram Reels, Facebook). Dipakai saat pengguna meminta video disiapkan, dikemas, atau diunggah ke R2 untuk Waybill, atau meminta membuat atau memeriksa manifest.json dan caption."
---

# Menyiapkan video untuk Waybill

Waybill (github.com/aqil2514/waybill) adalah aplikasi desktop yang membaca folder video di bucket Cloudflare R2 lalu membantu menjadwalkan dan mengirimnya. Waybill **tidak membuat video, caption, atau manifest**. Tugasmu sebagai agent: menyiapkan folder yang sesuai format di bawah, lalu menyerahkannya ke pengguna untuk diunggah ke R2.

Panduan lengkap untuk manusia: https://aqil2514.github.io/waybill/panduan.html

## Batas yang tidak boleh dilanggar

- **Jangan menulis atau mengubah `status`, `tanggal_rilis` yang sudah terisi, atau `jam_rilis`** pada manifest yang sudah ada. Itu milik Waybill. Saat membuat baru, biarkan `jam_rilis: null` dan semua `status.<platform>: null`.
- **Jangan menaruh kunci, token, nama bucket, atau Client Secret** di folder, caption, atau manifest. Jangan membaca `.env` kecuali pengguna memintanya, dan jangan mencetak isinya.
- **Jangan mengunggah ke R2, YouTube, atau platform lain** tanpa perintah jelas dari pengguna. Menyiapkan folder lokal itu cukup.
- **Unggah `manifest.json` paling akhir**, setelah semua berkas lain selesai. Waybill menganggap folder tanpa manifest sebagai "belum lengkap" dan melewatinya.
- Jangan menghapus atau memindahkan video yang sudah dijadwalkan.

## Susunan folder

```
<akun>/<nama-folder-video>/
├─ <slug>-vN.mp4
├─ thumbnail.jpg            (atau thumbnail.png)
├─ caption/
│  ├─ youtube-shorts.txt
│  ├─ tiktok.txt
│  ├─ instagram-reels.txt
│  └─ facebook.txt
└─ manifest.json
```

- `<akun>` = awalan folder akun di bucket, misalnya `teman-pulang`. Tanyakan ke pengguna kalau belum jelas.
- Nama folder video: `YYYY-MM-DD-<slug>` bila tanggal rilis sudah ditentukan (misalnya `2026-12-14-geprek-modal-naik`), atau `<slug>` saja bila belum bertanggal. Slug huruf kecil, kata dipisah `-`.
- Pakai mp4 **versi tertinggi**. Abaikan `video-bisu.mp4` dan `*-render-ulang.mp4`.
- Hanya buat caption untuk **platform yang aktif di akun itu**. Caption platform yang tidak aktif tidak perlu ada.

## Format caption

- `tiktok.txt`, `instagram-reels.txt`, `facebook.txt`: caption utuh, ditempel apa adanya.
- `youtube-shorts.txt`: dua blok.

```
JUDUL
Judul video di sini

DESKRIPSI
Deskripsi video di sini,
boleh beberapa baris.
```

Batas YouTube yang dicek aplikasi: judul **maksimal 100 karakter**, tanpa tanda `<` atau `>`; deskripsi maksimal **5000 byte**, tanpa `<` atau `>`. Waybill menolak mengirim bila melanggar, jadi periksa saat menulis.

## manifest.json

Buat dengan skrip `scripts/buat-manifest.ps1` (PowerShell 5.1 atau 7). Skrip memilih mp4 versi tertinggi, menghitung ukuran dan SHA-256, mendaftar caption, dan mengisi tanggal dari nama folder:

```powershell
.\scripts\buat-manifest.ps1 -Folder "D:\video\retailku\2026-12-14-geprek-modal-naik" -Akun retailku -Judul "Judul video"
```

Hasilnya seperti ini. Bila membuat tanpa skrip, bentuk dan nama field harus sama persis:

```json
{
  "akun": "retailku",
  "id": "2026-12-14-geprek-modal-naik",
  "slug": "geprek-modal-naik",
  "judul": "Judul video",
  "tanggal_rilis": "2026-12-14",
  "jam_rilis": null,
  "versi": 1,
  "mp4": { "file": "geprek-modal-naik-v1.mp4", "bytes": 4604742, "sha256": "<huruf kecil, 64 karakter>" },
  "thumbnail": "thumbnail.jpg",
  "caption": { "youtube-shorts": "caption/youtube-shorts.txt", "tiktok": "caption/tiktok.txt" },
  "status": { "youtube-shorts": null, "tiktok": null }
}
```

Aturan field:
- `tanggal_rilis`: `YYYY-MM-DD` dari nama folder, atau `null` bila belum bertanggal.
- `jam_rilis`: `null`, atau peta per platform seperti `{"tiktok": "19:00"}`. Biasanya `null`.
- `mp4.bytes` dan `mp4.sha256` **harus cocok dengan berkas yang diunggah**. Kalau mp4 diganti, hitung ulang. Waybill menghapus unduhan yang tidak cocok.
- `caption` dan `status` memakai kunci yang sama. Nama platform: `youtube-shorts`, `tiktok`, `instagram-reels`, `facebook`.
- Manifest ditulis UTF-8 tanpa BOM. Field tambahan yang tidak dikenal boleh ada; Waybill mempertahankannya.

## Langkah kerja

1. Tanyakan yang belum diketahui: akun, platform aktif, tanggal rilis (boleh kosong), dan judul.
2. Pastikan isi folder sesuai susunan di atas (mp4 versi terakhir, thumbnail, caption platform aktif).
3. Tulis caption sesuai format, lalu periksa batas judul dan deskripsi YouTube.
4. Jalankan skrip untuk membuat `manifest.json`.
5. Verifikasi (lihat di bawah), lalu laporkan ke pengguna apa yang sudah siap dan apa yang masih kurang.
6. Hanya bila pengguna meminta mengunggah: kirim semua berkas dulu, **manifest.json terakhir**, lalu pastikan objeknya terlihat di R2.

## Verifikasi sebelum menyerahkan

- [ ] `manifest.json` valid JSON, UTF-8 tanpa BOM.
- [ ] `mp4.file` ada di folder; `bytes` sama dengan ukuran berkas; `sha256` sama dengan hasil `Get-FileHash` (huruf kecil).
- [ ] `thumbnail` ada di folder.
- [ ] Setiap berkas di `caption` benar-benar ada, dan tiap kuncinya punya padanan di `status`.
- [ ] Judul YouTube ≤ 100 karakter dan tanpa `<` atau `>`.
- [ ] Tidak ada rahasia di berkas mana pun.
- [ ] `status` semuanya `null` dan `jam_rilis` `null` untuk video baru.

## Kesalahan yang sering terjadi

| Gejala di Waybill | Penyebab |
| --- | --- |
| Video tidak muncul di Kalender | `manifest.json` belum diunggah, atau folder di luar awalan akun |
| Ditandai "kurang" | mp4 atau thumbnail hilang, ukuran mp4 beda dengan `mp4.bytes`, atau caption platform aktif belum ada |
| Unduhan ditolak | SHA-256 atau ukuran tidak cocok dengan manifest |
| Tombol Kirim YouTube nonaktif | Judul > 100 karakter, ada `<` atau `>`, atau jadwal kurang dari 5 menit dari sekarang |
