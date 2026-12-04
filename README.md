# Aplikasi Pengajuan Lembur – BKI Cabang Komersial Surabaya

Backend (Node.js + **Neon Postgres**) dan antarmuka web dalam satu paket. Jalan di **Vercel** maupun Docker/VPS.

## Deploy ke Vercel
1. Hubungkan integrasi **Neon** ke project Vercel (mengisi `DATABASE_URL` otomatis).
2. Buat tabel sekali: `npm run db:migrate` (atau jalankan isi `db/schema.sql`). Perintah ini idempoten.
3. (Disarankan) Set `INIT_ADMIN_PASSWORD` di Environment Variables Vercel sebelum deploy pertama. Bila tidak diisi,
   password awal Super Admin acak dan muncul di **Runtime Logs** Vercel saat request pertama.
4. Deploy. Preset framework **Node.js** menjalankan `server.js` apa adanya; `COOKIE_SECURE` dan `TRUST_PROXY` otomatis aktif di Vercel.

## Kebutuhan
- Node.js **22.13 atau lebih baru** (disarankan 24 LTS), lalu `pnpm install` (satu dependensi: `@neondatabase/serverless`).
- Database Neon Postgres (`DATABASE_URL`).
- Server Linux/Windows dengan akses internet keluar ke `cdnjs.cloudflare.com` dan `fonts.googleapis.com`
  (library PDF dan font). Untuk jaringan tertutup, simpan jsPDF dan font secara lokal lalu ubah tag di `public/index.html`
  dan kebijakan CSP di `server.js`.

## Menjalankan
```bash
cp .env.example .env        # isi DATABASE_URL dan lainnya
pnpm install
npm run db:migrate          # membuat tabel di Neon (sekali)
npm start                   # atau: node --env-file=.env server.js
```
Saat pertama dijalankan (database kosong), akun **Super Admin** dibuat dan password awalnya ditampilkan di log
(atau memakai `INIT_ADMIN_PASSWORD`). Password **wajib diganti** saat login pertama. Buka `http://localhost:3000`.

Data awal otomatis: hari libur nasional dan cuti bersama 2026–2027, dan tiga koordinator (Energi, Marine, Industri).
Tambah karyawan lewat menu **Karyawan**, akun admin lewat **Pengaturan**.
Daftar hari libur tahun berikutnya diperbarui lewat menu **Hari libur**.

## Produksi (wajib)
1. **HTTPS.** Jalankan di belakang reverse proxy dan set `COOKIE_SECURE=true`, `TRUST_PROXY=true`, `HOST=127.0.0.1`. Contoh Nginx:
```nginx
server {
  listen 443 ssl;  server_name lembur.contoh.co.id;
  ssl_certificate /etc/ssl/lembur.crt;  ssl_certificate_key /etc/ssl/lembur.key;
  location / { proxy_pass http://127.0.0.1:3000; proxy_set_header Host $host; proxy_set_header X-Forwarded-For $remote_addr; }
}
```
2. **Jalan otomatis.** systemd (`/etc/systemd/system/lembur.service`):
```ini
[Service]
WorkingDirectory=/opt/lembur-bki-server
ExecStart=/usr/bin/node --env-file=.env server.js
Restart=always
User=lembur
[Install]
WantedBy=multi-user.target
```
   atau Docker: `docker build -t lembur-bki . && docker run -d -p 3000:3000 --env-file .env lembur-bki`
3. **Cadangan**: Neon menyimpan riwayat (point-in-time restore) per branch. Untuk salinan di luar Neon, jadwalkan
   `pg_dump "$DATABASE_URL" > lembur-$(date +%F).sql` dan simpan di lokasi lain.
4. Batasi akses jaringan (intranet/VPN) bila memungkinkan, dan lindungi `DATABASE_URL` serta file cadangan (berisi data gaji).

## Panduan hosting langkah demi langkah (Ubuntu 22.04/24.04)
Rekomendasi: pasang di **server internal/intranet BKI** (koordinasi dengan IT) karena berisi data gaji. Jika memakai VPS publik,
batasi akses lewat VPN atau daftar IP kantor.

1. **Siapkan server** dan masuk lewat SSH. Pasang Node.js 24:
   `curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt install -y nodejs unzip`
2. **Unggah paket** dari komputer Anda: `scp lembur-bki-server.zip user@IP-SERVER:/tmp/`, lalu di server:
   ```bash
   sudo unzip /tmp/lembur-bki-server.zip -d /opt
   sudo useradd -r -s /usr/sbin/nologin lembur
   cd /opt/lembur-bki-server && sudo cp .env.example .env
   sudo chown -R lembur: /opt/lembur-bki-server && sudo chmod 600 .env
   ```
   Edit `.env`: `DATABASE_URL=...`, `HOST=127.0.0.1`, `COOKIE_SECURE=true`, `TRUST_PROXY=true`.
   Lalu `sudo -u lembur pnpm install --prod && sudo -u lembur npm run db:migrate`.
3. **Jalankan sebagai layanan**: buat `/etc/systemd/system/lembur.service` (isi ada di bagian Produksi di atas), lalu
   `sudo systemctl daemon-reload && sudo systemctl enable --now lembur`.
   Lihat password awal Super Admin: `sudo journalctl -u lembur -n 20`. Login, lalu ganti password.
4. **HTTPS dengan Nginx**: `sudo apt install -y nginx certbot python3-certbot-nginx`, buat server block seperti contoh di atas
   (ganti `lembur.contoh.co.id`), lalu `sudo certbot --nginx -d lembur.contoh.co.id` (domain harus mengarah ke IP server).
   Untuk intranet tanpa domain publik, minta sertifikat dari CA internal BKI dan pasang di Nginx.
5. **Firewall**: `sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw enable` (port 3000 tidak dibuka ke luar).
6. **Cadangan**: lihat poin 3 di bagian Produksi (Neon point-in-time restore atau `pg_dump` terjadwal).
7. **Pembaruan versi**: `sudo systemctl stop lembur`, timpa `server.js`, `public/`, `seed/`, dan `db/` (JANGAN timpa `.env`),
   jalankan `npm run db:migrate`, lalu `sudo systemctl start lembur`.

Alternatif: **Docker** (perintah di atas), **Windows Server** (pasang Node.js 24, jalankan sebagai service dengan NSSM, dan pasang
HTTPS lewat IIS dengan URL Rewrite + ARR sebagai reverse proxy), atau **hosting cPanel** hanya bila menyediakan "Setup Node.js App"
dengan Node.js 22.13 ke atas (banyak yang belum; VPS lebih aman).

## Keamanan yang sudah ada
- Password di-hash (scrypt) dan tidak pernah dikirim ke browser; minimal 8 karakter; wajib ganti password awal.
- Sesi lewat cookie `HttpOnly` + `SameSite=Strict` (+ `Secure` bila HTTPS); sesi berlaku 12 jam; ganti password mengeluarkan sesi lain.
- THP tidak dikirim ke Admin; upah dihitung di server (`calc()` di `server.js`, aturan tarif ada di `RATE`).
- Peran dicek **di server**: Admin hanya bisa melihat dan mengajukan lembur; hapus data, karyawan, hari libur, koordinator,
  dan akun hanya untuk Super Admin.
- Server menghitung ulang jenis hari (libur/biasa) dan menolak durasi di atas batas (4 jam hari biasa, 8 jam hari libur).
- Penguncian login 15 menit setelah 5 kali gagal, perlindungan CSRF (cek Origin + JSON), header keamanan dan CSP.
- Log audit (login, pengajuan, perubahan data) – lihat lewat `GET /api/audit` sebagai Super Admin.

## Keterbatasan yang perlu diketahui
- Perhitungan upah dilakukan di server. THP hanya dikirim ke Super Admin; Admin hanya menerima jam dan upah per pengajuan.
  Perlu diketahui: karena upah per pengajuan tampil di form, orang yang sengaja menghitung mundur bisa memperkirakan THP.
  Perlindungan ini mencegah THP terlihat langsung, bukan menjamin kerahasiaan mutlak dari Admin yang berniat buruk.
- Data lama dari SQLite (`data/lembur.db`) tidak dipindahkan otomatis ke Neon. Ekspor tabelnya bila datanya masih diperlukan.
- Belum ada fitur lupa password mandiri: Super Admin mengatur ulang password lewat menu Pengaturan.
- Konsultasikan dengan IT/kepatuhan BKI soal penyimpanan data gaji (UU Pelindungan Data Pribadi) dan kebijakan keamanan internal.

## Struktur
```
server.js            API + penyajian halaman web
public/index.html    antarmuka (login, dashboard, pengajuan, form, PDF)
seed/holidays.json   hari libur 2026–2027
db/schema.sql        skema tabel Postgres (Neon)
scripts/migrate.js   menjalankan db/schema.sql (npm run db:migrate)
```
