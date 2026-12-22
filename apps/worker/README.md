# Waybill Worker

Worker Cloudflare **milik kamu sendiri** untuk menjadwalkan Reels Instagram dari Waybill.

API resmi Instagram tidak punya jadwal tayang (hanya "terbitkan sekarang"). Jadi Waybill menitipkan jadwalnya ke Worker ini:

1. Waybill mengirim token Halaman Facebook dan sebuah tugas: kunci video di R2, caption, jam rilis.
2. Cron tiap menit: 10 menit sebelum jam rilis, Worker membuat container Instagram, mengalirkan MP4 dari R2 ke Instagram, dan menunggu `FINISHED`.
3. Tepat di jam rilis, Worker memanggil `media_publish`, lalu menulis `via: "worker"`, `id`, `url`, `terbit_pada` ke `manifest.json` (dengan ETag, supaya tidak menimpa perubahan Waybill).

Ketepatan waktunya sekitar 1 sampai 2 menit. Laptop tidak perlu menyala.

Semua data ada di akun Cloudflare kamu. Pengembang Waybill tidak punya akses.

## Yang disiapkan dulu

- Akun Cloudflare dengan bucket R2 yang sama dengan yang dipakai Waybill, dan subdomain workers.dev.
- Akun Instagram **profesional** yang tertaut ke Halaman Facebook, dan aplikasi Meta (mode pengembangan) yang sudah dipakai untuk Facebook di Waybill.
- Di Meta for Developers, pada **konfigurasi Facebook Login for Business** yang dipakai Waybill, tambahkan izin `instagram_basic` dan `instagram_content_publish` (selain `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`). Tanpa App Review untuk pemakaian sendiri.

## Pasang

```bash
cd apps/worker
npm install
npx wrangler login
npx wrangler d1 create waybill        # catat database_id
```

1. Salin `wrangler.example.toml` menjadi `wrangler.toml`, lalu isi `database_id` dan `bucket_name`. Berkas `wrangler.toml` diabaikan git; **jangan memasukkan nama bucket atau ID database ke repo publik**.
2. Terapkan skema, lalu deploy:

```bash
npx wrangler d1 execute waybill --remote --file=schema.sql
npx wrangler deploy                   # mencetak alamat https://waybill-worker.<subdomain>.workers.dev
```

3. Buat dua rahasia dan pasang sebagai secret Worker:

```bash
# Kunci API untuk Waybill: cetak sekali, salin ke Waybill, lalu pasang ke Worker
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
npx wrangler secret put API_KEY

# Kunci enkripsi token (32 byte base64): langsung dipasang, tidak perlu dilihat
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))" | npx wrangler secret put TOKEN_SECRET
```

4. Di Waybill: **Pengaturan > Koneksi > Instagram · Worker**, isi alamat Worker dan kunci API, tekan Simpan lalu Periksa.
5. Di akun yang memakai Instagram, tekan **Sambungkan ulang** pada Halaman Facebook. Waybill membaca akun Instagram yang tertaut dan mengirim tokennya ke Worker.

Setelah itu, di Label Kirim tab **IG** muncul tombol **Jadwalkan ke Instagram**.

## API

Semua rute (kecuali `/health`) memakai header `Authorization: Bearer <API_KEY>`.

| Rute | Fungsi |
| --- | --- |
| `GET /health` | Cek hidup (tanpa kunci) |
| `PUT /tokens` | Simpan token Halaman untuk satu akun Instagram (diperiksa dulu ke Instagram, lalu dienkripsi AES-GCM) |
| `GET /tokens` | Daftar akun dan status token (token tidak pernah dikembalikan) |
| `POST /jobs` | Buat tugas: `igId`, `folder`, `videoKey`, `caption`, `shareToFeed`, `publishAt` |
| `GET /jobs?folder=` | Daftar tugas |
| `DELETE /jobs/:id` | Batalkan tugas yang belum terbit (atau buang catatannya) |

Status tugas: `terjadwal` → `menyiapkan` → `diunggah` → `siap` → `menerbitkan` → `terbit` atau `gagal`.

## Batas dan perilaku

- Video: MP4/MOV, 3 detik sampai 15 menit, maksimal 300 MB, rasio 9:16. Jadwal minimal 2 menit dan maksimal 60 hari ke depan.
- Jadwal yang terlewat lebih dari 60 menit (misalnya Worker sempat mati) **tidak diterbitkan**; ditandai gagal.
- Token kedaluwarsa (kode Meta 190, sekitar 90 hari): tugas gagal dengan pesan "Perlu login ulang". Sambungkan ulang Halaman di Waybill.
- Hasil penerbitan yang tidak pasti (misalnya Worker mati tepat saat menerbitkan) ditandai gagal dan **tidak diulang otomatis**, supaya tidak terbit ganda. Cek akun Instagram dulu.
- Log Worker tidak memuat token atau kunci.
- Pemakaian pribadi jauh di bawah kuota gratis Cloudflare (Workers, D1, R2).

## Keamanan

- Token Halaman disimpan terenkripsi (AES-GCM) di D1; kuncinya ada di secret Worker, bukan di database.
- Waybill menyimpan alamat dan kunci API Worker di Windows Credential Manager.
- Tombol **Putuskan** di Waybill hanya menghapus token di komputermu. Untuk menghapus token di Worker, hapus database D1 atau Worker-nya di dasbor Cloudflare, dan cabut izin di Facebook (Pengaturan, Integrasi bisnis).
- Kunci API bocor? Ganti dengan `npx wrangler secret put API_KEY`, lalu isi ulang di Waybill.
