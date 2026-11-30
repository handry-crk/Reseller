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
