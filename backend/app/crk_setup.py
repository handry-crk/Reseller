"""Glue Reseller Hub → modul standar crk_activity (Yang baru + Log aktivitas, 15 Des 2026)."""
from .auth import current_user
from .crk_activity import CRKActivity
from .db import get_db

ROLE_LABELS = {"admin": "Admin", "crm": "CRM", "cs": "CS", "gudang": "Gudang", "viewer": "Viewer"}

# Pembaruan fitur, terbaru di atas. Tambahkan entri setiap rilis fitur (perubahan teks kecil tidak perlu).
UPDATES = [
    {"id": "2026-12-23-harga", "date": "2026-12-23", "title": "Pengaman harga pesanan",
     "body": "Potongan dari harga katalog (harga per pack diturunkan atau kolom Diskon) di atas 2% kini hanya bisa disimpan "
             "Admin atau CRM, dengan alasan, dan pesanannya ditandai \"Harga khusus\". CS: bila form menampilkan peringatan "
             "potongan melebihi batas, minta Admin/CRM yang menyimpan pesanan itu. Batasnya bisa diubah Admin di Pengaturan.",
     "link": "/pesanan", "roles": None},
    {"id": "2026-12-15-log", "date": "2026-12-15", "title": "Yang baru & Log aktivitas",
     "body": "Pembaruan aplikasi kini tampil saat Anda masuk, dan semua riwayatnya ada di ikon lonceng di menu samping. "
             "Admin bisa membuat pengumuman untuk peran tertentu dan melihat Log aktivitas: siapa masuk, kapan, dari "
             "perangkat apa, dan halaman yang dibuka.",
     "link": None, "roles": None},
]

PAGES = {"/": "Dashboard", "/login": "Masuk", "/daftar": "Daftar member", "/reseller": "Data Reseller", "/pipeline": "Pipeline Alur",
         "/pesanan": "Pesanan", "/performa": "Performa", "/meeting": "Meeting Direksi", "/followup": "Follow-Up & Complaint",
         "/feedback": "Feedback Reseller", "/cms": "CMS Program", "/pengaturan": "Pengaturan", "/invoice/:id": "Invoice"}

crk = CRKActivity(
    app_name="Reseller Hub", db=get_db, user_dep=current_user,
    ident=lambda u: (u.get("_id"), u.get("name"), u.get("role")),
    is_admin=lambda u: u.get("role") == "admin", can_view_log=lambda u: u.get("role") == "admin",
    roles=ROLE_LABELS, updates=UPDATES, page_labels=PAGES)
