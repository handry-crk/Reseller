"""Feedback reseller: masukan/saran/keluhan dari reseller. Bisa diisi manual atau diimpor dari file (CSV/Excel)."""
import re
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from .auth import CMS_ROLES, WRITE_ROLES, current_user, require
from .db import get_db
from .rules import today
from .service import new_id, now_iso, public

router = APIRouter(prefix="/api")

CATEGORIES = ["Produk / Rasa", "Kemasan", "Harga", "Pengiriman", "Pelayanan", "Promo / Program", "Lainnya"]
SOURCES = ["WhatsApp", "Telepon", "Kunjungan", "Form / Survei", "Marketplace", "Media Sosial", "Impor file", "Lainnya"]
STATUSES = [{"id": "new", "label": "Baru"}, {"id": "progress", "label": "Ditindaklanjuti"}, {"id": "done", "label": "Selesai"}]
STATUS_IDS = [s["id"] for s in STATUSES]
IMPORT_MAX_ROWS = 1000


class FeedbackIn(BaseModel):
    resellerId: str = ""
    resellerName: str = Field("", max_length=120)
    date: str = ""
    category: str = "Lainnya"
    rating: int | None = None
    text: str = Field("", max_length=2000)
    source: str = "WhatsApp"
    status: str = "new"
    followUp: str = Field("", max_length=2000)


class FeedbackImportIn(BaseModel):
    rows: list[dict]


def _norm(s) -> str:
    return re.sub(r"\s+", " ", str(s or "")).strip()


def _pick(options: list[str], value: str, default: str) -> str:
    """Cocokkan teks bebas ke daftar pilihan (tanpa beda huruf besar/kecil; cukup sebagian kata)."""
    v = _norm(value).lower()
    if not v:
        return default
    for o in options:
        if v == o.lower():
            return o
    for o in options:
        if any(part.strip() and part.strip() in v for part in o.lower().split("/")) or v in o.lower():
            return o
    return default


def _parse_date(value) -> str | None:
    """Terima YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY (juga dengan jam di belakangnya). None = tidak dikenali."""
    v = _norm(value)
    if not v:
        return today().isoformat()
    v = v.split("T")[0].split(" ")[0]
    m = re.fullmatch(r"(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})", v)
    if m:
        y, mo, d = map(int, m.groups())
    else:
        m = re.fullmatch(r"(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})", v)
        if not m:
            return None
        d, mo, y = map(int, m.groups())
        y += 2000 if y < 100 else 0
    try:
        return date(y, mo, d).isoformat()
    except ValueError:
        return None


def _parse_rating(value) -> tuple[int | None, bool]:
    v = _norm(value)
    if not v:
        return None, True
    m = re.match(r"(\d+(?:[.,]\d+)?)", v)
    if not m:
        return None, False
    n = round(float(m.group(1).replace(",", ".")))
    return (n, True) if 1 <= n <= 5 else (None, False)


def _phone_key(p: str) -> str:
    d = re.sub(r"\D", "", p or "")
    if d.startswith("62"):
        d = "0" + d[2:]
    return d


async def _clean(body: FeedbackIn, resellers: dict | None = None) -> dict:
    """Validasi satu feedback; kembalikan dokumen siap simpan (tanpa _id)."""
    d = _parse_date(body.date)
    if d is None:
        raise HTTPException(422, "Format tanggal tidak dikenali (pakai YYYY-MM-DD atau DD/MM/YYYY)")
    if d > today().isoformat():
        raise HTTPException(422, "Tanggal feedback tidak boleh di masa depan")
    text = body.text.strip()
    if not text:
        raise HTTPException(422, "Isi feedback wajib diisi")
    if body.rating is not None and not 1 <= body.rating <= 5:
        raise HTTPException(422, "Rating harus 1 sampai 5")
    if body.status not in STATUS_IDS:
        raise HTTPException(422, "Status tidak dikenal")
    rid, name = body.resellerId.strip(), _norm(body.resellerName)
    if rid:
        r = (resellers or {}).get(rid) or await get_db().resellers.find_one({"_id": rid}, {"name": 1})
        if not r:
            raise HTTPException(404, "Reseller tidak ditemukan")
        name = r["name"]
    elif not name:
        raise HTTPException(422, "Pilih reseller atau isi nama pemberi feedback")
    return {"resellerId": rid, "resellerName": name, "date": d, "category": _pick(CATEGORIES, body.category, "Lainnya"),
            "rating": body.rating, "text": text, "source": _pick(SOURCES, body.source, "Lainnya"),
            "status": body.status, "followUp": body.followUp.strip()}


def _summary(rows: list[dict]) -> dict:
    rated = [r["rating"] for r in rows if r.get("rating")]
    by_cat = [{"category": c, "count": sum(1 for r in rows if r["category"] == c),
               "avg": (lambda x: round(sum(x) / len(x), 2) if x else None)([r["rating"] for r in rows if r["category"] == c and r.get("rating")])}
              for c in CATEGORIES]
    return {"total": len(rows), "rated": len(rated), "avgRating": round(sum(rated) / len(rated), 2) if rated else None,
            "low": sum(1 for x in rated if x <= 2), "high": sum(1 for x in rated if x >= 4),
            "open": sum(1 for r in rows if r["status"] != "done"),
            "byStatus": {s: sum(1 for r in rows if r["status"] == s) for s in STATUS_IDS},
            "byCategory": [c for c in by_cat if c["count"]],
            "ratings": [{"rating": n, "count": sum(1 for x in rated if x == n)} for n in (5, 4, 3, 2, 1)]}


@router.get("/feedback")
async def list_feedback(date_from: str | None = Query(None, alias="from"), date_to: str | None = Query(None, alias="to"),
                        category: str | None = None, status: str | None = None, resellerId: str | None = None,
                        _: dict = Depends(current_user)):
    from .routes import resolve_range
    start, end = resolve_range("all", date_from, date_to)
    rows = [public(f) async for f in get_db().feedback.find({})]
    names = {r["_id"]: r async for r in get_db().resellers.find({}, {"name": 1, "pic": 1, "area": 1})}
    for f in rows:
        r = names.get(f.get("resellerId") or "")
        f["linked"] = bool(r)
        f["resellerName"] = r["name"] if r else f.get("resellerName", "")
        f["pic"] = (r or {}).get("pic", "")
        f["area"] = (r or {}).get("area", "")
    if start:
        rows = [f for f in rows if start <= f.get("date", "") <= end]
    if resellerId:
        rows = [f for f in rows if f.get("resellerId") == resellerId]
    scope = rows  # ringkasan mengikuti periode (dan reseller), tidak ikut filter kategori/status
    if category:
        rows = [f for f in rows if f["category"] == category]
    if status:
        rows = [f for f in rows if f["status"] == status]
    rows.sort(key=lambda f: (f.get("date", ""), f.get("createdAt", "")), reverse=True)
    return {"feedback": rows, "summary": _summary(scope), "categories": CATEGORIES, "sources": SOURCES, "statuses": STATUSES,
            "range": {"from": start, "to": end}}


@router.post("/feedback")
async def create_feedback(body: FeedbackIn, user: dict = Depends(require(*WRITE_ROLES))):
    doc = {"_id": new_id(), **(await _clean(body)), "by": user["name"], "createdAt": now_iso(), "updatedAt": now_iso()}
    await get_db().feedback.insert_one(doc)
    return public(doc)


@router.put("/feedback/{fid}")
async def update_feedback(fid: str, body: FeedbackIn, user: dict = Depends(require(*WRITE_ROLES))):
    if not await get_db().feedback.find_one({"_id": fid}):
        raise HTTPException(404, "Feedback tidak ditemukan")
    data = await _clean(body)
    await get_db().feedback.update_one({"_id": fid}, {"$set": {**data, "updatedAt": now_iso(), "updatedBy": user["name"]}})
    return public(await get_db().feedback.find_one({"_id": fid}))


@router.delete("/feedback/{fid}")
async def delete_feedback(fid: str, _: dict = Depends(require(*CMS_ROLES))):
    res = await get_db().feedback.delete_one({"_id": fid})
    if not res.deleted_count:
        raise HTTPException(404, "Feedback tidak ditemukan")
    return {"ok": True}


# Nama kolom file yang dikenali (huruf kecil, tanpa spasi/simbol) → nama field.
ALIASES = {
    "date": ["tanggal", "tgl", "date", "waktu", "timestamp", "tanggalfeedback"],
    "reseller": ["reseller", "namareseller", "nama", "namatoko", "toko", "mitra", "namamitra", "customer", "pelanggan", "name"],
    "phone": ["wa", "whatsapp", "nowa", "nomorwa", "hp", "nohp", "telepon", "telp", "phone", "nomor", "nomorhp"],
    "category": ["kategori", "category", "topik", "jenis"],
    "rating": ["rating", "nilai", "skor", "score", "bintang", "kepuasan"],
    "text": ["feedback", "isifeedback", "isi", "masukan", "saran", "komentar", "ulasan", "review", "keluhan", "pesan", "comment", "kritikdansaran", "kritiksaran"],
    "source": ["sumber", "source", "channel", "kanal", "via"],
    "status": ["status"],
    "followUp": ["tindaklanjut", "followup", "tindakan", "respon", "balasan", "catatan"],
}
STATUS_WORDS = {"baru": "new", "new": "new", "open": "new", "ditindaklanjuti": "progress", "proses": "progress", "progress": "progress",
                "diproses": "progress", "selesai": "done", "done": "done", "closed": "done", "close": "done"}


def _map_row(raw: dict) -> dict:
    keyed = {re.sub(r"[^a-z0-9]", "", str(k).lower()): v for k, v in raw.items()}
    out = {}
    for field, names in ALIASES.items():
        for n in names:
            if _norm(keyed.get(n)):
                out[field] = _norm(keyed[n])
                break
    return out


@router.post("/feedback/import")
async def import_feedback(body: FeedbackImportIn, dry: bool = Query(False), user: dict = Depends(require(*WRITE_ROLES))):
    """Impor banyak feedback sekaligus dari baris file (CSV/Excel dibaca di browser).

    dry=true → hanya memeriksa: jumlah baris valid, reseller yang cocok, dan daftar baris bermasalah. Tidak menyimpan.
    Baris yang sama persis dengan feedback yang sudah ada (tanggal + nama + isi) dilewati supaya impor ulang tidak dobel.
    """
    if not body.rows:
        raise HTTPException(422, "File kosong: tidak ada baris data")
    if len(body.rows) > IMPORT_MAX_ROWS:
        raise HTTPException(422, f"Maksimal {IMPORT_MAX_ROWS} baris per impor")
    resellers = [r async for r in get_db().resellers.find({}, {"name": 1, "phone": 1})]
    by_name = {_norm(r["name"]).lower(): r for r in resellers}
    by_phone = {_phone_key(r.get("phone", "")): r for r in resellers if _phone_key(r.get("phone", ""))}
    by_id = {r["_id"]: r for r in resellers}
    existing = {(f.get("date"), _norm(f.get("resellerName")).lower(), _norm(f.get("text")).lower()) async for f in get_db().feedback.find({})}
    docs, errors, skipped, matched = [], [], 0, 0
    for i, raw in enumerate(body.rows, start=2):  # baris 1 = judul kolom
        m = _map_row(raw if isinstance(raw, dict) else {})
        if not m:
            continue  # baris kosong
        r = by_phone.get(_phone_key(m.get("phone", ""))) or by_name.get(m.get("reseller", "").lower())
        rating, rating_ok = _parse_rating(m.get("rating"))
        problem = None
        if not m.get("text"):
            problem = "kolom Feedback kosong"
        elif not r and not m.get("reseller"):
            problem = "nama reseller kosong"
        elif _parse_date(m.get("date")) is None:
            problem = f"tanggal \"{m.get('date')}\" tidak dikenali"
        elif not rating_ok:
            problem = f"rating \"{m.get('rating')}\" harus angka 1–5"
        if problem:
            errors.append({"row": i, "error": problem})
            continue
        try:
            data = await _clean(FeedbackIn(resellerId=r["_id"] if r else "", resellerName=m.get("reseller", "")[:120], date=m.get("date", ""),
                                           category=m.get("category", ""), rating=rating, text=m["text"][:2000],
                                           source=m.get("source") or "Impor file",
                                           status=STATUS_WORDS.get(m.get("status", "").lower(), "new"), followUp=m.get("followUp", "")[:2000]), by_id)
        except HTTPException as e:
            errors.append({"row": i, "error": str(e.detail)})
            continue
        key = (data["date"], _norm(data["resellerName"]).lower(), _norm(data["text"]).lower())
        if key in existing:
            skipped += 1
            continue
        existing.add(key)
        matched += 1 if r else 0
        docs.append({"_id": new_id(), **data, "by": user["name"], "imported": True, "createdAt": now_iso(), "updatedAt": now_iso()})
    if docs and not dry:
        await get_db().feedback.insert_many(docs)
    return {"dry": dry, "created": 0 if dry else len(docs), "valid": len(docs), "matched": matched, "unmatched": len(docs) - matched,
            "skipped": skipped, "errors": errors[:50], "errorCount": len(errors),
            "preview": [{k: d[k] for k in ("date", "resellerName", "category", "rating", "text", "source", "status")} | {"linked": bool(d["resellerId"])} for d in docs[:5]]}
