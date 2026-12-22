# Landing page Waybill

Halaman statis (HTML + CSS, tanpa build) dengan gaya **Label Kirim**, sama seperti aplikasinya.

- `index.html`: isi halaman (bahasa Indonesia).
- `style.css`: tampilan, dengan penyesuaian untuk layar sedang dan HP.
- `img/demo-waybill.mp4` dan `img/demo-waybill-poster.jpg`: demo 39 detik (kirim dan jadwalkan ke YouTube), tanpa suara, diputar otomatis di bagian Demo. Dibuat dari rekaman layar asli: dipangkas, bagian menunggu dipercepat, diberi keterangan teks, dan taskbar dipotong.
- `img/demo-waybill-facebook.mp4` dan `img/demo-waybill-facebook-poster.jpg`: demo 34 detik (kirim dan jadwalkan Reels ke Halaman Facebook), dibuat dengan cara yang sama; bilah tab dan alamat browser dikaburkan.
- `img/`: tangkapan layar asli Waybill. Kolom endpoint R2 di Pengaturan sudah dikaburkan, dan potongan yang dipakai di halaman tidak memuat kolom itu.
- `fonts/`: Barlow Condensed, JetBrains Mono, Space Grotesk (woff2, lisensi SIL OFL 1.1, berkas lisensi ada di folder yang sama).

Tombol unduh memakai skrip kecil di `index.html` yang mengambil rilis terbaru lewat API GitHub dan mengarah langsung ke berkas `-setup.exe`. Kalau gagal (offline atau batas API), tombol tetap menuju `github.com/aqil2514/waybill/releases/latest`. Sebelum ada rilis yang dipublikasikan, halaman itu belum berisi pemasang.

Melihat di komputer sendiri: buka `apps/landing/index.html` di browser, atau jalankan `npx serve apps/landing`.

`panduan.html` memuat panduan penggunaan, format manifest.json, dan skrip contoh `contoh/buat-manifest.ps1` (diuji di PowerShell 5.1 dan 7). `privacy.html` dan `terms.html` dipakai untuk layar persetujuan Google OAuth; ubah isinya bila cara aplikasi memakai data berubah.

Skrip contoh/buat-manifest.ps1 harus sama dengan skills/waybill-siapkan-video/scripts/buat-manifest.ps1 (skill untuk AI agent). Ubah keduanya bersamaan.
