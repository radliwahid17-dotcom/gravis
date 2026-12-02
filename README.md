# Gravis

Platform pengembangan berbasis agen, terinspirasi Google Antigravity. Satu tempat untuk menulis kode sendiri **dan** menyerahkan tugas ke beberapa agen AI yang bekerja paralel.

- **Editor + pratinjau langsung**: edit file proyek, hasilnya langsung tampil.
- **Mission Control (peta orbit)**: tiap agen tampil sebagai satelit yang mengorbit proyek; garis terang di orbit menandai file yang dipegangnya. Luncurkan beberapa agen sekaligus, pantau langkahnya, baca artifact (rencana dan ringkasan), kirim pesan lanjutan atau hentikan.
- **Agen tidak saling menimpa**: agen yang mengubah sebuah file memegangnya sampai selesai. Agen lain menunggu, lalu diberi tahu untuk mengerjakan bagian lain bila terlalu lama. File yang sedang dipegang ditandai di daftar file.
- **Agen memakai alat sungguhan**: baca/tulis/edit file, jalankan JavaScript di sandbox, dan `check_preview` yang memuat halaman lalu melaporkan galat. Agen memverifikasi kerjanya sendiri.
- **Banyak penyedia model**: Anthropic, OpenAI, Google Gemini, OpenRouter, plus mode Tiruan yang membuat halaman demo sungguhan (kafe, kalkulator, portofolio, daftar tugas) tanpa kunci dan tanpa passcode.
- **Unduh proyek** sebagai .zip, dan buka pratinjau di tab baru (tetap tersekat).
- **Tanpa dependensi dan tanpa build**: JavaScript murni (ES modules) dan fungsi serverless Node.

## Jalankan lokal

```bash
node server.js          # http://localhost:3000
npm test                # 31 tes
```

Buka aplikasi, pilih penyedia **Tiruan** untuk melihat alurnya. Untuk model sungguhan, buka **Pengaturan**, pilih penyedia, isi nama model persis dari penyedia, dan isi kunci API.

## Deploy: GitHub, Vercel, Supabase

1. Push repo ini ke GitHub, lalu impor di Vercel. Tidak perlu build command; `vercel.json` sudah mengatur folder `public` dan fungsi `api/`.
2. Di Vercel > Settings > Environment Variables, isi dari `.env.example`:
   - `APP_PASSCODE` **wajib** bila memakai kunci server atau sinkronisasi cloud.
   - Salah satu dari `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`.
3. Opsional, simpan proyek di cloud: buat proyek Supabase, jalankan `supabase/schema.sql` di SQL Editor, lalu isi `SUPABASE_URL` dan `SUPABASE_SERVICE_KEY`. Di aplikasi, isi passcode lalu pakai **Simpan ke cloud** / **Muat dari cloud** di Pengaturan.

## Keamanan

- Kunci server **tidak dipakai** kecuali `APP_PASSCODE` di-set (atau `ALLOW_OPEN_SERVER_KEYS=1` untuk lokal). Tanpa itu siapa pun yang tahu URL bisa memakai kunci milikmu.
- Kunci yang diisi di browser disimpan di localStorage perangkat itu dan hanya dikirim ke server aplikasimu sebagai header, lalu diteruskan ke penyedia. Jangan isi kunci di browser publik bersama.
- Alamat API penyedia dikunci di server; klien tidak bisa menyuruh server memanggil URL lain.
- `/api/sync` memakai service key Supabase, jadi nonaktif tanpa passcode. Tabel memakai RLS tanpa policy.
- Kode yang ditulis agen berjalan di iframe `sandbox` (pratinjau) atau Web Worker (`run_js`, bisa dimatikan paksa saat waktu habis).

## Struktur

```
public/            antarmuka (index.html, styles.css, js/)
  js/agent.js      loop agen: panggil model, jalankan alat, ulangi
  js/tools.js      alat agen (file, run_js, check_preview, artifact)
  js/locks.js      kepemilikan file antar-agen
  js/orbit.js      peta orbit di Mission Control
  js/sky.js        matahari dan langit (shader WebGL)
  js/zip.js        unduh proyek sebagai .zip
  js/sandbox.js    Worker dan iframe tersekat untuk menjalankan kode
api/chat.js        satu giliran model, diterjemahkan ke tiap penyedia
api/sync.js        simpan/muat proyek di Supabase
api/_lib/          adapter penyedia, autentikasi passcode
server.js          server lokal yang meniru Vercel
```

## Batasan saat ini

- Proyek berupa situs statis (HTML/CSS/JS) di browser, tanpa terminal sungguhan atau `npm`.
- Satu proyek aktif per browser; sinkronisasi cloud menyimpan satu salinan per ID proyek tanpa penggabungan.
- Halaman pratinjau yang berisi perulangan tak berujung dapat membuat tab lambat; tombol muat ulang tidak bisa menghentikannya, tutup dan buka lagi tab.
