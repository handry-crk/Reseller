# CRK Reseller Hub

Dashboard + CRM + CMS untuk alur reseller **Cimol Bojot AA** (PT Citarasa Kuliner Indonesia).
Mengikuti flowchart: Leads → Form → Pembelian Minimal Order → Repeat Order → Product Education → Benefit Program → Tier List → Support Mitra → Retention, dengan jalur samping Follow-Up/Reaktivasi dan log Complaint.

**Stack:** React 18 + Vite + Tailwind (frontend) · FastAPI + MongoDB (backend) · JWT auth dengan role Admin / CRM / CS / Gudang / Viewer.

```
reseller/
├── backend/            FastAPI (app/), tes (tests/)
│   └── app/
│       ├── rules.py    aturan status, tier, otomatisasi tahap  ← ubah logika bisnis di sini
│       ├── defaults.py tahap alur, nilai awal Settings & CMS
│       ├── routes.py   semua endpoint /api
│       ├── schemas.py  validasi input
│       └── main.py     app, CORS, serve frontend (static/)
├── frontend/           React (src/pages = 6 halaman, src/components, src/lib)
├── scripts/dev_inmemory.py   jalankan tanpa MongoDB (uji coba)
├── Dockerfile          build frontend + backend jadi 1 layanan
├── railway.json / render.yaml / frontend/vercel.json
└── .env.example
```

## Fitur
- **Dashboard**: KPI (total/aktif/pasif/churn, repeat order rate, revenue, AOV, complaint open), kotak alur per tahap, funnel, distribusi tier, performa PIC, "Perlu Tindakan", top 10 reseller. Pemilih periode: Semua, Hari ini, 7/30/90 hari, Bulan ini, Bulan lalu, Tahun ini, atau **rentang tanggal kustom** (tersimpan di URL `?p=custom&from=…&to=…`). Revenue/order/reseller baru/status pesanan/PIC/top reseller mengikuti periode; status, tahap, tier & Perlu Tindakan = kondisi hari ini.
- **Performa** (`/performa`): tab Mingguan, Bulanan, dan **Rentang** (tanggal kustom atau preset, rincian harian/mingguan/bulanan, dibandingkan dengan periode sebelumnya; tersimpan di URL). Week-to-week (Senin–Minggu) dan month-to-month: revenue, order, pack, reseller yang order, AOV, reseller baru, masing-masing dengan Δ% vs periode sebelumnya; periode berjalan dibandingkan secara adil (hari 1 s/d hari ini vs hari yang sama periode lalu); grafik revenue; rincian revenue per PIC & pack per produk. Dashboard juga menampilkan Δ vs periode pembanding (bulan berjalan vs tanggal sama bulan lalu; rentang lain vs rentang sama panjang sebelumnya).
- **Meeting Direksi** (`/meeting`): 7 slide performance summary siap presentasi — ringkasan periode + delta vs periode sebelumnya + sorotan otomatis, tren revenue 12 bulan, kondisi reseller, produk & top reseller, performa PIC & pekerjaan tertunda, feedback, dan catatan/keputusan meeting (tersimpan per periode, koleksi `meeting_notes`). Navigasi panah keyboard, layar penuh, *Cetak / Simpan PDF* (A4 mendatar, 1 slide per halaman). Kode: `frontend/src/pages/Meeting.jsx`, `backend/app/meeting.py`.
- **Feedback Reseller** (`/feedback`): masukan/saran/keluhan reseller dengan kategori, rating 1–5, sumber, status (Baru → Ditindaklanjuti → Selesai) dan tindak lanjut. Diisi **manual** atau **impor file .xlsx/.csv/.pdf** (PDF: tabel teks dibaca di browser lewat `frontend/src/lib/pdfTable.js`; PDF hasil scan tidak didukung) (judul kolom dikenali otomatis, reseller dicocokkan lewat WA/nama, ada pemeriksaan sebelum simpan, impor ulang tidak dobel), **Export CSV** dan **Export PDF** (laporan A4 siap kirim/cetak, mengikuti filter; `frontend/src/lib/feedbackPdf.js`), ringkasan per kategori & sebaran rating, filter rentang tanggal. Koleksi MongoDB `feedback`; kode di `backend/app/feedback.py` dan `frontend/src/pages/Feedback.jsx`.
- **Animasi halus**: angka KPI menghitung naik, batang grafik tumbuh, transisi halaman & drawer, kerangka (skeleton) saat memuat, sorotan sebentar pada reseller/pesanan yang baru masuk. Otomatis mati bila perangkat memilih *kurangi gerakan* dan saat mencetak (`frontend/src/lib/motion.jsx`, bagian akhir `index.css`).
- **Reseller Baru**: kartu di Dashboard berisi pendaftar terbaru (mengikuti periode; label *Hari ini* / *Belum order*), dan di Data Reseller ada kolom **Tgl Daftar**, badge **Baru** (7 hari terakhir), serta pilihan urutan (Terbaru didaftar, Nama, Revenue, Order terakhir).
- **Pengaman harga pesanan**: potongan dari harga katalog (harga per pack diturunkan + kolom Diskon; ongkir tidak dihitung) di atas batas `maxDiscountPct` (Pengaturan, bawaan 2%) hanya bisa disimpan Admin/CRM dengan alasan, dan pesanan ditandai *Harga khusus* (`specialPrice`: persen, alasan, oleh siapa). CS ditolak (403), juga lewat API. Logika: `special_price()` di `backend/app/service.py`.
- **Pengaman data**: *Isi Data Contoh* hanya saat belum ada reseller (kecuali env `ALLOW_DEMO_DATA=1` untuk tes); *Hapus Semua Data* wajib mengetik `HAPUS SEMUA` + kata sandi Admin, dan dicatat di `config/wipe-log`.
- **Pesanan**: **rentang tanggal** (Hari ini, 7/30/90 hari, Bulan ini, Bulan lalu, Tahun ini, Semua periode, atau rentang kustom; tersimpan di alamat halaman) — tabel, kartu status, revenue dan penjualan per produk mengikuti periode, dengan peringatan bila ada pesanan To Ship/Shipping di luar periode. Kolom **Diskon** dan **Ongkir** (revenue = subtotal produk − diskon; total dibayar = revenue + ongkir), langkah **upload bukti transfer** setelah pesanan disimpan (foto dikecilkan otomatis / PDF, maks 2 MB, disimpan di MongoDB koleksi `proofs`), kolom Bukti TF di tabel. Tombol **+ Pesanan Baru** (pilih reseller, lalu baris produk: nama produk dari katalog, jumlah pack, harga/pack; subtotal & total pack/total bayar dihitung otomatis dan dihitung ulang di server). Monitoring pesanan masuk (Admin/Gudang): nomor invoice otomatis `INV-YYYYMM-NNNN`, status To Ship → Shipping → Completed, tanggal pesan & diterima, invoice resmi siap cetak/PDF (`/invoice/:id`), revenue per bulan.
- **Pipeline**: kanban per tahap, drag-and-drop untuk memindahkan tahap.
- **Data Reseller**: cari/filter, form, export CSV, drawer detail (KPI, aksi alur, panduan tahap dari CMS, riwayat aktivitas).
- **Follow-Up & Complaint**: daftar reaktivasi, complaint open → resolved, template WA dengan tombol Copy dan "Buka WA".
- **CMS Program**: tier list, product education, template pesan, benefit, ketentuan, support, minimal order & harga.
- **Daftar member** (`/daftar`): karyawan mendaftar sendiri dengan email perusahaan (domain diatur di Pengaturan, bawaan `citarasakuliner` = semua akhiran .com/.co.id/.id). Akun berstatus *pending* sampai Admin menyetujui dan memilih role.
- **Pengaturan**: daftar PIC/channel/area (bisa diedit CS, CRM, Admin), aturan hari pasif/churn/follow-up, domain email member, persetujuan pendaftar, manajemen pengguna, seed/wipe data.

### Aturan otomatis (backend/app/rules.py)
| Kejadian | Hasil |
|---|---|
| Order pertama | tahap → Pembelian Minimal Order, jadwal follow-up = hari ini + `followUpDays` |
| Order ke-2 (tahap ≤ 3 atau Reaktivasi) | tahap → Repeat Order, jadwal follow-up dikosongkan |
| Follow-up dicatat, belum repeat | tahap → Follow-Up / Reaktivasi |
| Edukasi dicatat di tahap Repeat Order | tahap → Product Education |
| Hari sejak order terakhir ≥ `pasifDays` / `churnDays` | status Pasif / Churn |
| Pack 30 hari terakhir vs tabel tier | tier otomatis (bisa di-override per reseller) |

## Menjalankan lokal
```bash
# Backend (tanpa MongoDB, data in-memory)
pip install -r backend/requirements-dev.txt
python scripts/dev_inmemory.py            # http://localhost:8000

# Frontend (hot reload, proxy /api ke :8000)
cd frontend && npm install && npm run dev  # http://localhost:5173
```
Login awal: `admin@crk.local` / `admin123` (ubah lewat env `ADMIN_EMAIL`/`ADMIN_PASSWORD` sebelum deploy, lalu ganti sandi di Pengaturan).

Dengan MongoDB sungguhan: salin `.env.example` → `.env`, isi `MONGO_URL`, lalu `cd backend && uvicorn app.main:app --reload`.

Tes backend: `cd backend && pytest`. Tes E2E: jalankan server in-memory (data bersih), lalu `node e2e/full.e2e.cjs` (seluruh fitur, ±271 pemeriksaan), `node e2e/orders.e2e.cjs` (form pesanan), `node e2e/mobile.e2e.cjs` (form pesanan di HP 390 px & 360 px).

## Deploy (paling sederhana: satu layanan)
1. **MongoDB Atlas** (gratis): buat cluster M0, buat database user, Network Access → `0.0.0.0/0`, salin connection string → `MONGO_URL`.
2. **Railway** (atau Render): New Project → Deploy from GitHub repo `handry-crk/reseller`. Railway membaca `Dockerfile` otomatis. Isi Variables: `MONGO_URL`, `JWT_SECRET` (string acak), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `TZ=Asia/Jakarta`. Generate domain → aplikasi (frontend + API) tersedia di URL itu.
3. Login sebagai admin → Pengaturan → tambah pengguna CS/CRM → (opsional) "Isi Data Contoh" untuk uji coba, "Hapus Semua Reseller" sebelum data riil.

### Alternatif: frontend di Vercel, backend di Railway
- Railway: sama seperti di atas; set `FRONTEND_URL=https://<domain-vercel>`.
- Vercel: Import repo, **Root Directory = `frontend`**, framework Vite, env `VITE_API_URL=https://<domain-railway>`.

## Mengubah aplikasi tanpa platform berbayar
Kode ini milik Anda. Buka repo di Claude Code (atau editor apa pun) dan minta perubahan, misalnya:
- "ubah aturan Pasif jadi 45 hari" → cukup ubah di Pengaturan (tanpa kode).
- "tambah kolom varian produk di order" → `backend/app/schemas.py` (ActivityIn), `routes.py` (create_activity), `frontend/src/components/ResellerDrawer.jsx` (QuickAct).
- "tambah tahap baru di alur" → `backend/app/defaults.py` (STAGES), lalu aturan di `rules.py` bila perlu.
Setiap push ke `main` akan otomatis di-deploy ulang oleh Railway/Vercel.

## API ringkas
`POST /api/auth/login` · `POST /api/auth/register` · `GET /api/auth/register-info` · `POST /api/users/{id}/approve` · `POST|GET|DELETE /api/activities/{id}/proof[?kind=shipping]` (bukti transfer / bukti ongkos kirim) · `PUT /api/settings/lists` · `GET /api/meta` · `GET|POST /api/resellers` · `GET|PUT|DELETE /api/resellers/{id}` · `POST /api/resellers/{id}/stage` · `GET|POST /api/activities` · `GET|PUT /api/activities/{id}` (detail invoice / ubah status pesanan) · `GET|PUT /api/meeting-notes?from=&to=` · `GET|POST /api/feedback` · `PUT|DELETE /api/feedback/{id}` · `POST /api/feedback/import[?dry=true]` · `GET /api/orders?from=YYYY-MM-DD&to=YYYY-MM-DD&status=` (atau `month=YYYY-MM`) · `POST /api/activities/{id}/resolve` · `DELETE /api/activities/{id}` · `GET|PUT /api/cms` · `GET|PUT /api/settings` · `GET /api/performance?granularity=week|month&n=8` atau `?from=…&to=…&granularity=day|week|month` · `GET /api/dashboard?from=YYYY-MM-DD&to=YYYY-MM-DD` (atau `period=30|90|365|all`) · `GET|POST|PUT|DELETE /api/users` · `POST /api/admin/seed` · `POST /api/admin/wipe`

## Endpoint standar Report Direksi (report.crkgroup.app)

`GET /api/public-metrics/direksi?month=YYYY-MM` dengan header `X-API-Key` = env `REPORT_HUB_API_KEY` (tanpa env ini endpoint tertutup) mengembalikan angka menu Meeting Direksi dalam bentuk standar semua app crkgroup.app: `metrics`, `attention`, `top` (reseller dengan revenue dan pack terbanyak), dan `notes` (catatan meeting bulan itu). Angka periode dari `performance.summarize()`, posisi saat ini dari `dashboard()`; tidak ada rumus baru dan tidak memuat nomor kontak reseller.
