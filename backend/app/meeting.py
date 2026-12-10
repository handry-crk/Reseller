"""Catatan meeting direksi per periode (sorotan, kendala, keputusan). Angka slide diambil dari endpoint yang sudah ada."""
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from .auth import WRITE_ROLES, current_user, require
from .db import get_db
from .service import now_iso

router = APIRouter(prefix="/api")
FIELDS = ("highlights", "issues", "decisions")


class MeetingNotesIn(BaseModel):
    highlights: str = Field("", max_length=4000)
    issues: str = Field("", max_length=4000)
    decisions: str = Field("", max_length=4000)


def _key(date_from: str, date_to: str) -> str:
    from .routes import resolve_range
    start, end = resolve_range("all", date_from, date_to)
    if not start:
        raise HTTPException(422, "Periode (from & to) wajib diisi")
    return f"{start}|{end}"


@router.get("/meeting-notes")
async def get_notes(date_from: str = Query(..., alias="from"), date_to: str = Query(..., alias="to"), _: dict = Depends(current_user)):
    doc = await get_db().meeting_notes.find_one({"_id": _key(date_from, date_to)}) or {}
    return {**{f: doc.get(f, "") for f in FIELDS}, "updatedAt": doc.get("updatedAt", ""), "updatedBy": doc.get("updatedBy", "")}


@router.put("/meeting-notes")
async def save_notes(body: MeetingNotesIn, date_from: str = Query(..., alias="from"), date_to: str = Query(..., alias="to"),
                     user: dict = Depends(require(*WRITE_ROLES))):
    data = {f: getattr(body, f).strip() for f in FIELDS}
    meta = {"updatedAt": now_iso(), "updatedBy": user["name"]}
    await get_db().meeting_notes.update_one({"_id": _key(date_from, date_to)}, {"$set": {**data, **meta}}, upsert=True)
    return {**data, **meta}


# ---------------------------------------------------------------- endpoint standar untuk report.crkgroup.app
# Bentuk yang sama di semua app crkgroup.app. Tidak ada rumus baru: angka periode dari performance.summarize() (dipakai menu
# Performa), posisi saat ini dan daftar tindak lanjut dari dashboard(). Kunci: env REPORT_HUB_API_KEY; tanpa env ini endpoint tertutup.
import calendar
import hmac
import os
from datetime import date, timedelta

from fastapi import Header


@router.get("/public-metrics/direksi")
async def public_direksi(month: str = "", to: str = "", day: str = "", x_api_key: str = Header("")):
    from . import performance as perf
    from .routes import dashboard
    from .rules import today
    from .service import enriched_resellers, local_date, public

    key = os.getenv("REPORT_HUB_API_KEY", "")
    if not key or not x_api_key or not hmac.compare_digest(x_api_key, key):
        raise HTTPException(401, "API key tidak valid")
    t = today()
    if day:
        # Angka satu hari (untuk dijumlahkan per minggu / bulan / kuartal di Report Hub); hanya metrik yang bisa dijumlahkan.
        try:
            d0 = date.fromisoformat(day)
        except ValueError:
            raise HTTPException(422, "Format tanggal harus YYYY-MM-DD")
        rows = await enriched_resellers()
        orders = [public(a) async for a in get_db().activities.find({"type": "order"})]
        one = perf.summarize(orders, rows, d0, d0, local_date)
        mk = lambda k, label, unit, v: {"key": k, "label": label, "unit": unit, "agg": "sum", "better": "up", "value": v, "prev": None,
                                        "target": None, "partial": False, "note": None}
        return {"app": "reseller", "granularity": "day", "period": {"from": day, "to": day, "running": d0 == t}, "prev": None,
                "metrics": [mk("revenue", "Revenue reseller", "Rp", one["revenue"]), mk("packs", "Pack terjual", "pack", one["packs"]),
                            mk("orders", "Jumlah order", "order", one["orders"]), mk("newResellers", "Reseller baru", "reseller", one["newResellers"])],
                "attention": [], "notes": {"highlights": "", "issues": "", "decisions": "", "updatedAt": None, "updatedBy": None}, "asOf": now_iso()}
    m = month or to[:7] or t.strftime("%Y-%m")
    try:
        first = date(int(m[:4]), int(m[5:7]), 1)
        if len(m) != 7 or m[4] != "-" or not 2020 <= first.year <= 2100:
            raise ValueError
    except ValueError:
        raise HTTPException(422, "Format bulan harus YYYY-MM")
    last = first.replace(day=calendar.monthrange(first.year, first.month)[1])
    is_current = (first.year, first.month) == (t.year, t.month)
    end = min(last, t) if is_current else last
    plast = first - timedelta(days=1)
    pfirst = plast.replace(day=1)
    rows = await enriched_resellers()
    orders = [public(a) async for a in get_db().activities.find({"type": "order"})]
    cur = perf.summarize(orders, rows, first, end, local_date)
    prev = perf.summarize(orders, rows, pfirst, plast, local_date)
    dash = await dashboard("all", first.isoformat(), end.isoformat(), {"role": "admin"})
    k = dash["kpi"]

    def M(key_, label, unit, better, value, prv=None, agg="sum", partial=True, note=None):
        return {"key": key_, "label": label, "unit": unit, "agg": agg, "better": better, "value": value, "prev": prv,
                "target": None, "partial": bool(partial and is_current), "note": note}

    now = (lambda v: v) if is_current else (lambda v: None)      # posisi basis reseller hanya bermakna untuk bulan berjalan
    metrics = [
        M("revenue", "Revenue reseller", "Rp", "up", cur["revenue"], prev["revenue"]),
        M("packs", "Pack terjual", "pack", "up", cur["packs"], prev["packs"]),
        M("orders", "Jumlah order", "order", "up", cur["orders"], prev["orders"]),
        M("buyers", "Reseller yang order", "reseller", "up", cur["buyers"], prev["buyers"]),
        M("aov", "Rata-rata nilai order", "Rp", "up", cur["aov"] if cur["orders"] else None, prev["aov"] if prev["orders"] else None, "avg", False),
        M("newResellers", "Reseller baru", "reseller", "up", cur["newResellers"], prev["newResellers"]),
        M("totalResellers", "Total reseller", "reseller", "up", now(k["total"]), None, "last", False),
        M("repeatRatePct", "Reseller repeat order", "%", "up", now(round(k["repeatRate"] * 100, 1)), None, "last", False, "Dari reseller yang pernah order"),
        M("openComplaints", "Komplain terbuka", "komplain", "down", now(k["openComplaints"]), None, "last", False),
    ]
    att = []
    if is_current:
        todo = sorted(dash["todo"], key=lambda x: x["kind"] != "complaint")
        for x in todo[:12]:
            att.append({"level": "bad" if x["kind"] == "complaint" else "warn", "title": x["name"], "detail": x["text"] + (f" (PIC {x['pic']})" if x.get("pic") else "")})
        if len(todo) > 12:
            att.append({"level": "warn", "title": f"{len(todo) - 12} tindak lanjut lain", "detail": "Daftar lengkap ada di Dashboard Reseller Hub."})
    top = dash["top"][:3]
    notes_col = get_db().meeting_notes
    doc = (await notes_col.find_one({"_id": f"{first.isoformat()}|{last.isoformat()}"})
           or await notes_col.find_one({"_id": f"{first.isoformat()}|{end.isoformat()}"}) or {})
    return {"app": "reseller", "granularity": "month",
            "period": {"from": first.isoformat(), "to": end.isoformat(), "running": is_current},
            "prev": {"from": pfirst.isoformat(), "to": plast.isoformat()}, "metrics": metrics, "attention": att,
            "top": {"byRevenue": [{"name": x["name"], "area": x["area"], "revenue": x["totalRevenue"], "packs": x["totalPacks"]} for x in top],
                    "byPacks": [{"name": x["name"], "area": x["area"], "revenue": x["totalRevenue"], "packs": x["totalPacks"]}
                                for x in sorted(dash["top"], key=lambda x: -x["totalPacks"])[:3]]},
            # catatan yang disimpan di menu Meeting Direksi untuk rentang bulan ini (satu bulan penuh, atau awal bulan s.d. hari ini)
            "notes": {**{f: doc.get(f, "") for f in FIELDS}, "updatedAt": doc.get("updatedAt") or None, "updatedBy": doc.get("updatedBy") or None},
            "asOf": now_iso()}
