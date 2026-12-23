import base64
import re

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response

from .auth import CMS_ROLES, WRITE_ROLES, current_user, hash_password, make_token, require, verify_password
from .db import get_db
from .crk_setup import crk
from .defaults import ORDER_STATUSES, STAGES
from .rules import apply_activity_rules, monthly_revenue, stage_after_order_removed, today
from . import performance as perf
from .schemas import WipeIn, ApproveIn, ListsIn, ProofIn, RegisterIn, ActivityIn, ChangePasswordIn, CmsIn, LoginIn, OrderUpdateIn, ResellerIn, SettingsIn, StageIn, UserIn
from .service import local_date  # noqa: E402
from .service import (
    activities_by_reseller,
    enriched_reseller,
    enriched_resellers,
    get_cms,
    get_settings,
    new_id,
    next_invoice_no,
    now_iso,
    order_money,
    price_items,
    special_price,
    public,
)
PROOF_MIMES = {"image/jpeg", "image/png", "image/webp", "application/pdf"}
PROOF_MAX_BYTES = 2 * 1024 * 1024

ORDER_STATUS_ROLES = ("admin", "crm", "gudang")

router = APIRouter(prefix="/api")


# ================= AUTH & USERS =================
# Pengaman tebak kata sandi: setelah 8 kali gagal dalam 10 menit (per email + alamat IP), login ditolak sampai jendela itu lewat.
# Disimpan di memori proses (cukup untuk satu instance; hilang saat server restart).
LOGIN_MAX_FAILS, LOGIN_WINDOW_SEC = 8, 600
_login_fails: dict[str, list[float]] = {}


def _login_key(email: str, request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for", "")
    ip = fwd.split(",")[0].strip() or (request.client.host if request.client else "")
    return email + "|" + ip


def _recent_fails(key: str) -> list[float]:
    import time
    now = time.time()
    xs = [t for t in _login_fails.get(key, []) if now - t < LOGIN_WINDOW_SEC]
    if xs:
        _login_fails[key] = xs
    else:
        _login_fails.pop(key, None)
    if len(_login_fails) > 5000:  # jangan sampai tumbuh tanpa batas
        _login_fails.clear()
    return xs


@router.post("/auth/login")
async def login(body: LoginIn, request: Request):
    import time
    key = _login_key(body.email.lower(), request)
    if len(_recent_fails(key)) >= LOGIN_MAX_FAILS:
        raise HTTPException(429, "Terlalu banyak percobaan masuk yang gagal. Coba lagi 10 menit lagi, atau minta Admin mengatur ulang kata sandi.")
    user = await get_db().users.find_one({"email": body.email.lower()})
    if not user or not verify_password(body.password, user["passwordHash"]):
        _login_fails.setdefault(key, []).append(time.time())
        await crk.record("gagal masuk", user, request, name=body.email.lower()[:80],
                         detail="Kata sandi salah" if user else "Email tidak dikenal")
        raise HTTPException(401, "Email atau kata sandi salah")
    if user.get("status") == "pending":
        raise HTTPException(401, "Akun Anda menunggu persetujuan Admin. Hubungi Admin CRK untuk aktivasi.")
    if not user.get("active", True):
        raise HTTPException(401, "Akun dinonaktifkan")
    _login_fails.pop(key, None)
    await crk.record("masuk", user, request)
    return {"token": make_token(user), "user": public(user)}


# Akhiran domain yang sah untuk entri tanpa titik: satu label TLD (com, id, net, …) atau
# domain tingkat dua Indonesia (co.id, my.id, web.id, …). Mencegah citarasakuliner.com.evil.io.
ID_SLD = {"co", "my", "web", "biz", "ac", "or", "sch", "net", "go", "ponpes", "desa"}


def email_domain_ok(email: str, domains: list[str]) -> bool:
    """Entri "citarasakuliner" cocok dengan citarasakuliner.com / .co.id / .id; entri berisi titik harus sama persis."""
    dom = email.rsplit("@", 1)[-1].lower().strip()
    for d in domains or []:
        d = d.lower().strip().lstrip("@")
        if not d:
            continue
        if dom == d:
            return True
        if "." not in d and dom.startswith(d + "."):
            rest = dom[len(d) + 1:].split(".")
            if all(x.isalpha() and 2 <= len(x) <= 6 for x in rest) and (
                    len(rest) == 1 or (len(rest) == 2 and rest[0] in ID_SLD and rest[1] == "id")):
                return True
    return False


def domain_hint(domains: list[str]) -> str:
    return ", ".join("@" + d.lstrip("@") + ("…" if "." not in d else "") for d in domains if d.strip()) or "(belum diatur)"


@router.get("/auth/register-info")
async def register_info():
    """Info publik untuk halaman daftar: domain email yang diizinkan."""
    return {"emailDomains": (await get_settings()).get("emailDomains", [])}


@router.post("/auth/register")
async def register(body: RegisterIn):
    """Pendaftaran member baru. Akun dibuat nonaktif (pending) sampai disetujui Admin."""
    email = body.email.lower().strip()
    domains = (await get_settings()).get("emailDomains", [])
    if not email_domain_ok(email, domains):
        raise HTTPException(422, f"Pendaftaran hanya untuk email perusahaan ({domain_hint(domains)})")
    if await get_db().users.find_one({"email": email}):
        raise HTTPException(409, "Email sudah terdaftar. Silakan login, atau hubungi Admin bila lupa kata sandi.")
    doc = {"_id": new_id(), "email": email, "name": body.name.strip(), "role": "viewer", "active": False, "status": "pending",
           "passwordHash": hash_password(body.password), "createdAt": now_iso()}
    await get_db().users.insert_one(doc)
    return {"ok": True, "message": "Pendaftaran terkirim. Akun aktif setelah disetujui Admin."}


@router.get("/auth/me")
async def me(user: dict = Depends(current_user)):
    return public(user)


@router.post("/auth/password")
async def change_password(body: ChangePasswordIn, user: dict = Depends(current_user)):
    await get_db().users.update_one({"_id": user["_id"]}, {"$set": {"passwordHash": hash_password(body.password)}})
    return {"ok": True}


@router.get("/users")
async def list_users(_: dict = Depends(require("admin"))):
    return [public(u) async for u in get_db().users.find({})]


@router.post("/users")
async def create_user(body: UserIn, _: dict = Depends(require("admin"))):
    if not body.password:
        raise HTTPException(422, "Kata sandi wajib diisi untuk user baru")
    domains = (await get_settings()).get("emailDomains", [])
    if not email_domain_ok(body.email, domains):
        raise HTTPException(422, f"Email user harus berdomain perusahaan ({domain_hint(domains)})")
    if await get_db().users.find_one({"email": body.email.lower()}):
        raise HTTPException(409, "Email sudah terdaftar")
    doc = {"_id": new_id(), "email": body.email.lower(), "name": body.name, "role": body.role, "active": body.active,
           "status": "approved", "passwordHash": hash_password(body.password), "createdAt": now_iso()}
    await get_db().users.insert_one(doc)
    return public(doc)


@router.put("/users/{uid}")
async def update_user(uid: str, body: UserIn, admin: dict = Depends(require("admin"))):
    cur = await get_db().users.find_one({"_id": uid})
    if not cur:
        raise HTTPException(404, "User tidak ditemukan")
    upd = {"email": body.email.lower(), "name": body.name, "role": body.role, "active": body.active}
    if body.active:
        upd["status"] = "approved"
    if upd["email"] != cur.get("email"):
        domains = (await get_settings()).get("emailDomains", [])
        if not email_domain_ok(upd["email"], domains):
            raise HTTPException(422, f"Email user harus berdomain perusahaan ({domain_hint(domains)})")
    if uid == admin["_id"] and (body.role != "admin" or not body.active):
        raise HTTPException(400, "Tidak bisa menurunkan/menonaktifkan akun Anda sendiri")
    if body.password:
        upd["passwordHash"] = hash_password(body.password)
    if await get_db().users.find_one({"email": body.email.lower(), "_id": {"$ne": uid}}):
        raise HTTPException(409, "Email sudah dipakai user lain")
    res = await get_db().users.update_one({"_id": uid}, {"$set": upd})
    if not res.matched_count:
        raise HTTPException(404, "User tidak ditemukan")
    return public(await get_db().users.find_one({"_id": uid}))


@router.post("/users/{uid}/approve")
async def approve_user(uid: str, body: ApproveIn, admin: dict = Depends(require("admin"))):
    res = await get_db().users.update_one({"_id": uid, "status": "pending"},
                                          {"$set": {"status": "approved", "active": True, "role": body.role,
                                                    "approvedBy": admin["name"], "approvedAt": now_iso()}})
    if not res.matched_count:
        raise HTTPException(404, "Pendaftar tidak ditemukan atau sudah diproses")
    return public(await get_db().users.find_one({"_id": uid}))


@router.delete("/users/{uid}")
async def delete_user(uid: str, admin: dict = Depends(require("admin"))):
    if uid == admin["_id"]:
        raise HTTPException(400, "Tidak bisa menghapus akun Anda sendiri")
    await get_db().users.delete_one({"_id": uid})
    return {"ok": True}


# ================= META =================
@router.get("/meta")
async def meta(user: dict = Depends(current_user)):
    pending = await get_db().users.count_documents({"status": "pending"}) if user["role"] == "admin" else 0
    return {"stages": STAGES, "orderStatuses": ORDER_STATUSES, "settings": await get_settings(), "cms": await get_cms(),
            "today": today().isoformat(), "pendingUsers": pending,
            "canSeed": demo_data_allowed() or await get_db().resellers.count_documents({}) == 0}


# ================= RESELLERS =================
@router.get("/resellers")
async def list_resellers(_: dict = Depends(current_user)):
    rows = await enriched_resellers()
    rows.sort(key=lambda r: r.get("updatedAt", ""), reverse=True)
    return rows


@router.post("/resellers")
async def create_reseller(body: ResellerIn, _: dict = Depends(require(*WRITE_ROLES))):
    data = normalize_reseller(body.model_dump())
    # Pengaman klik ganda / data ganda: nama + no. WA yang sama tidak boleh dibuat dua kali.
    if data["phone"]:
        dup = await get_db().resellers.find_one({"name": {"$regex": f"^{re.escape(data['name'])}$", "$options": "i"}, "phone": data["phone"]})
        if dup:
            raise HTTPException(409, f"Reseller \"{data['name']}\" dengan no. WA yang sama sudah ada")
    doc = {"_id": new_id(), **data, "createdAt": now_iso(), "updatedAt": now_iso()}
    await get_db().resellers.insert_one(doc)
    return await enriched_reseller(doc["_id"])


@router.get("/resellers/{rid}")
async def get_reseller(rid: str, _: dict = Depends(current_user)):
    r = await enriched_reseller(rid)
    if not r:
        raise HTTPException(404, "Reseller tidak ditemukan")
    acts = (await activities_by_reseller([rid])).get(rid, [])
    acts.sort(key=lambda a: (a.get("date", ""), a.get("createdAt", "")), reverse=True)
    r["activities"] = acts
    r["monthly"] = monthly_revenue(acts)
    return r


@router.put("/resellers/{rid}")
async def update_reseller(rid: str, body: ResellerIn, user: dict = Depends(require(*WRITE_ROLES))):
    r = await get_db().resellers.find_one({"_id": rid})
    if not r:
        raise HTTPException(404, "Reseller tidak ditemukan")
    data = normalize_reseller(body.model_dump())
    await get_db().resellers.update_one({"_id": rid}, {"$set": {**data, "updatedAt": now_iso()}})
    if data["stage"] != r.get("stage", "lead"):
        await log_stage(rid, r.get("stage", "lead"), data["stage"], user["name"], auto=False)
    return await enriched_reseller(rid)


def normalize_reseller(d: dict) -> dict:
    d["name"] = d["name"].strip()
    d["phone"] = re.sub(r"\D", "", d.get("phone") or "")
    return d


async def log_stage(rid: str, from_stage: str, to_stage: str, by: str, auto: bool, date_: str | None = None) -> None:
    label = next(s["label"] for s in STAGES if s["id"] == to_stage)
    await get_db().activities.insert_one({"_id": new_id(), "resellerId": rid, "type": "stage", "date": date_ or today().isoformat(),
                                          "fromStage": from_stage, "toStage": to_stage, "auto": auto,
                                          "note": ("Otomatis pindah ke tahap: " if auto else "Pindah ke tahap: ") + label, "by": by, "createdAt": now_iso()})


@router.post("/resellers/{rid}/stage")
async def move_stage(rid: str, body: StageIn, user: dict = Depends(require(*WRITE_ROLES))):
    r = await get_db().resellers.find_one({"_id": rid})
    if not r:
        raise HTTPException(404, "Reseller tidak ditemukan")
    if body.stage == r.get("stage", "lead"):
        return await enriched_reseller(rid)
    await get_db().resellers.update_one({"_id": rid}, {"$set": {"stage": body.stage, "updatedAt": now_iso()}})
    await log_stage(rid, r.get("stage", "lead"), body.stage, user["name"], auto=False)
    return await enriched_reseller(rid)


@router.delete("/resellers/{rid}")
async def delete_reseller(rid: str, _: dict = Depends(require("admin", "crm"))):
    if not await get_db().resellers.find_one({"_id": rid}, {"_id": 1}):
        raise HTTPException(404, "Reseller tidak ditemukan")
    # Bukti transfer / ongkir milik pesanan reseller ini ikut dihapus supaya tidak tertinggal di database.
    order_ids = [a["_id"] async for a in get_db().activities.find({"resellerId": rid, "type": "order"}, {"_id": 1})]
    if order_ids:
        await get_db().proofs.delete_many({"_id": {"$in": order_ids + [i + ":ship" for i in order_ids]}})
    await get_db().activities.delete_many({"resellerId": rid})
    # Feedback tetap disimpan (nama pemberi feedback sudah tercatat), hanya tautannya dilepas.
    await get_db().feedback.update_many({"resellerId": rid}, {"$set": {"resellerId": ""}})
    res = await get_db().resellers.delete_one({"_id": rid})
    if not res.deleted_count:
        raise HTTPException(404, "Reseller tidak ditemukan")
    return {"ok": True}


# ================= ACTIVITIES =================
@router.get("/activities")
async def list_activities(type: str | None = None, _: dict = Depends(current_user)):
    q = {"type": type} if type else {}
    rows = [public(a) async for a in get_db().activities.find(q)]
    names = {r["_id"]: r["name"] async for r in get_db().resellers.find({}, {"name": 1})}
    for a in rows:
        a["resellerName"] = names.get(a["resellerId"], "")
    rows.sort(key=lambda a: (a.get("date", ""), a.get("createdAt", "")), reverse=True)
    return rows


@router.post("/activities")
async def create_activity(body: ActivityIn, user: dict = Depends(require(*WRITE_ROLES))):
    r = await get_db().resellers.find_one({"_id": body.resellerId})
    if not r:
        raise HTTPException(404, "Reseller tidak ditemukan")
    items: list[dict] = []
    if body.type == "order" and body.items:
        try:
            items, total_qty, total_amount = price_items([i.model_dump() for i in body.items], (await get_cms()).get("products", []))
        except ValueError as e:
            raise HTTPException(422, str(e))
        body.qty, body.amount = total_qty, total_amount  # total selalu dihitung server dari item
    money: dict = {}
    if body.type == "order":
        try:
            money = order_money(body.amount, body.discount, body.shippingFee)
        except ValueError as e:
            raise HTTPException(422, str(e))
        body.amount = money["amount"]
    if body.type == "order" and body.qty <= 0:
        raise HTTPException(422, "Jumlah pack harus lebih dari 0")
    special = None
    if body.type == "order":
        products = (await get_cms()).get("products", [])
        if not items and products and user["role"] == "cs":
            raise HTTPException(422, "Pesanan harus berisi rincian produk dari katalog")
        try:
            special = special_price(items, body.amount, products, user["role"], user["name"], body.priceReason,
                                    (await get_settings()).get("maxDiscountPct", 2))
        except PermissionError as e:
            raise HTTPException(403, str(e))
        except ValueError as e:
            raise HTTPException(422, str(e))
    doc = {"_id": new_id(), "resellerId": body.resellerId, "type": body.type, "date": body.date or today().isoformat(),
           "qty": body.qty, "amount": body.amount, "note": body.note, "by": user["name"], "createdAt": now_iso()}
    if body.type == "complaint":
        doc["status"] = "open"
    if body.type == "order":
        doc["items"] = items
        doc.update({k: money[k] for k in ("subtotal", "discount", "shippingFee")})
        doc["status"] = body.status or "to_ship"
        if body.receivedDate and body.receivedDate < doc["date"]:
            raise HTTPException(422, "Tanggal diterima tidak boleh sebelum tanggal pesanan")
        # Pesanan yang langsung dicatat Completed tanpa tanggal diterima: dianggap diterima hari ini (sama seperti saat status diubah).
        doc["receivedDate"] = body.receivedDate or (today().isoformat() if doc["status"] == "completed" else "")
        if doc["status"] != "completed":
            doc["receivedDate"] = ""
        doc["specialPrice"] = special
        doc["invoiceNo"] = await next_invoice_no(doc["date"][:7])
    await get_db().activities.insert_one(doc)
    orders_after = await get_db().activities.count_documents({"resellerId": body.resellerId, "type": "order"})
    changes = apply_activity_rules(r, {**doc, "nextFollowUp": body.nextFollowUp}, orders_after, await get_settings())
    if changes:
        await get_db().resellers.update_one({"_id": body.resellerId}, {"$set": {**changes, "updatedAt": now_iso()}})
        if changes.get("stage") and changes["stage"] != r.get("stage"):
            await log_stage(body.resellerId, r.get("stage", "lead"), changes["stage"], user["name"], auto=True, date_=doc["date"])
    return {"activity": public(doc), "reseller": await enriched_reseller(body.resellerId)}


@router.post("/activities/{aid}/resolve")
async def resolve_complaint(aid: str, _: dict = Depends(require(*WRITE_ROLES))):
    res = await get_db().activities.update_one({"_id": aid, "type": "complaint"},
                                               {"$set": {"status": "resolved", "resolvedAt": today().isoformat()}})
    if not res.matched_count:
        raise HTTPException(404, "Complaint tidak ditemukan")
    return {"ok": True}


@router.get("/activities/{aid}")
async def get_activity(aid: str, _: dict = Depends(current_user)):
    """Detail satu aktivitas (dipakai halaman invoice), termasuk data reseller & perusahaan."""
    a = await get_db().activities.find_one({"_id": aid})
    if not a:
        raise HTTPException(404, "Aktivitas tidak ditemukan")
    r = await get_db().resellers.find_one({"_id": a["resellerId"]})
    return {"activity": public(a), "reseller": public(r) if r else None, "company": (await get_settings())["company"],
            "cms": {"pricePerPack": (await get_cms()).get("pricePerPack", 0)}}


@router.put("/activities/{aid}")
async def update_order(aid: str, body: OrderUpdateIn, user: dict = Depends(require(*WRITE_ROLES, "gudang"))):
    a = await get_db().activities.find_one({"_id": aid, "type": "order"})
    if not a:
        raise HTTPException(404, "Pesanan tidak ditemukan")
    data = {k: v for k, v in body.model_dump().items() if v is not None}
    if user["role"] == "gudang":
        data = {k: v for k, v in data.items() if k in ("status", "receivedDate")}
    if "status" in data and user["role"] not in ORDER_STATUS_ROLES:
        raise HTTPException(403, "Status pesanan hanya bisa diubah oleh Admin, CRM, atau Gudang")
    if data.get("status") == "completed" and not (data.get("receivedDate") or a.get("receivedDate")):
        data["receivedDate"] = today().isoformat()
    if "status" in data and data["status"] != "completed":
        data["receivedDate"] = ""
    final_date, final_recv = data.get("date", a.get("date", "")), data.get("receivedDate", a.get("receivedDate") or "")
    if final_recv and final_date and final_recv < final_date:
        raise HTTPException(422, "Tanggal diterima tidak boleh sebelum tanggal pesanan")
    if "date" in data and a.get("invoiceNo") and data["date"][:7] != a.get("date", "")[:7]:
        raise HTTPException(422, "Tanggal pesanan tidak bisa dipindah ke bulan lain karena nomor invoice sudah terbit")
    if "items" in data:
        if not data["items"]:
            raise HTTPException(422, "Pesanan minimal berisi satu produk")
        try:
            data["items"], data["qty"], data["subtotal"] = price_items(data["items"], (await get_cms()).get("products", []))
        except ValueError as e:
            raise HTTPException(422, str(e))
    if any(k in data for k in ("items", "discount", "shippingFee")):
        cur = public(a)
        try:
            money = order_money(int(data.get("subtotal", cur["subtotal"])), int(data.get("discount", cur["discount"])),
                                int(data.get("shippingFee", cur["shippingFee"])))
        except ValueError as e:
            raise HTTPException(422, str(e))
        data.update(money)
    elif a.get("items") and ("qty" in data or "amount" in data):
        raise HTTPException(422, "Pesanan berisi rincian produk: ubah lewat daftar produk, bukan total")
    if "qty" in data and data["qty"] <= 0:
        raise HTTPException(422, "Jumlah pack harus lebih dari 0")
    reason = data.pop("priceReason", None)
    if any(k in data for k in ("items", "discount", "amount")):
        # Harga/diskon berubah → pengaman harga dihitung ulang terhadap katalog saat ini.
        new_items = data.get("items", a.get("items") or [])
        try:
            data["specialPrice"] = special_price(new_items, int(data.get("amount", a.get("amount") or 0)), (await get_cms()).get("products", []),
                                                 user["role"], user["name"], reason or "", (await get_settings()).get("maxDiscountPct", 2),
                                                 a.get("specialPrice"))
        except PermissionError as e:
            raise HTTPException(403, str(e))
        except ValueError as e:
            raise HTTPException(422, str(e))
    data["updatedAt"] = now_iso()
    data["updatedBy"] = user["name"]
    await get_db().activities.update_one({"_id": aid}, {"$set": data})
    return public(await get_db().activities.find_one({"_id": aid}))


@router.get("/stage-history")
async def stage_history(month: str | None = None, _: dict = Depends(current_user)):
    """Riwayat perpindahan tahap (manual & otomatis). month = YYYY-MM."""
    labels = {s["id"]: s["label"] for s in STAGES}
    rows = [public(a) async for a in get_db().activities.find({"type": "stage"})]
    if month:
        rows = [a for a in rows if a.get("date", "").startswith(month)]
    names = {r["_id"]: r async for r in get_db().resellers.find({}, {"name": 1, "pic": 1})}
    for a in rows:
        r = names.get(a["resellerId"], {})
        a["resellerName"] = r.get("name", "(terhapus)")
        a["pic"] = r.get("pic", "")
        a["fromLabel"] = labels.get(a.get("fromStage"), "") if a.get("fromStage") else ""
        a["toLabel"] = labels.get(a.get("toStage"), "") or (a.get("note", "").split(": ", 1)[-1] if a.get("note") else "")
    rows.sort(key=lambda a: (a.get("date", ""), a.get("createdAt", "")), reverse=True)
    per_stage = [{"stage": s["id"], "label": s["label"], "count": sum(1 for a in rows if (a.get("toStage") or "") == s["id"] or (not a.get("toStage") and a["toLabel"] == s["label"])) } for s in STAGES]
    return {"rows": rows, "perStage": per_stage, "total": len(rows), "resellers": len({a["resellerId"] for a in rows})}


@router.get("/orders")
async def list_orders(month: str | None = None, status: str | None = None, date_from: str | None = Query(None, alias="from"),
                      date_to: str | None = Query(None, alias="to"), _: dict = Depends(current_user)):
    """Daftar pesanan untuk monitoring gudang/admin. Filter: from/to (YYYY-MM-DD, inklusif) atau month = YYYY-MM."""
    start, end = resolve_range("all", date_from, date_to)
    in_range = (lambda a: start <= a.get("date", "") <= end) if start else (lambda a: not month or a.get("date", "").startswith(month))
    q: dict = {"type": "order"}
    if status:
        q["status"] = status if status != "completed" else {"$in": ["completed", None]}
    rows = [public(a) async for a in get_db().activities.find(q)]
    rows = [a for a in rows if in_range(a)]
    names = {r["_id"]: r async for r in get_db().resellers.find({}, {"name": 1, "phone": 1, "area": 1, "pic": 1})}
    for a in rows:
        r = names.get(a["resellerId"], {})
        a["resellerName"] = r.get("name", "(terhapus)")
        a["resellerPhone"] = r.get("phone", "")
        a["resellerArea"] = r.get("area", "")
        a["pic"] = r.get("pic", "")
    rows.sort(key=lambda a: (a.get("date", ""), a.get("createdAt", "")), reverse=True)
    all_orders = [public(a) async for a in get_db().activities.find({"type": "order"})]
    # Kartu status: dalam rentang bila from/to dipakai; semua periode bila tidak (perilaku lama).
    scope = [a for a in all_orders if in_range(a)] if start else all_orders
    counts = {st["id"]: sum(1 for a in scope if a.get("status") == st["id"]) for st in ORDER_STATUSES}
    backlog_outside = sum(1 for a in all_orders if a.get("status") in ("to_ship", "shipping") and not in_range(a)) if start else 0
    per_product: dict[str, dict] = {}
    for a in rows:
        lines = a.get("items") or [{"product": "(tanpa rincian produk)", "qty": a.get("qty", 0), "subtotal": a.get("amount", 0)}]
        for it in lines:
            p = per_product.setdefault(it["product"], {"product": it["product"], "packs": 0, "revenue": 0})
            p["packs"] += int(it.get("qty") or 0)
            p["revenue"] += int(it.get("subtotal") or 0)
    return {"orders": rows, "counts": counts, "backlogOutside": backlog_outside, "range": {"from": start, "to": end},
            "monthly": monthly_revenue(all_orders), "statuses": ORDER_STATUSES,
            "products": sorted(per_product.values(), key=lambda p: p["packs"], reverse=True),
            "totals": {"orders": len(rows), "packs": sum(a.get("qty", 0) for a in rows), "revenue": sum(a.get("amount", 0) for a in rows),
                       "shipping": sum(a.get("shippingFee", 0) for a in rows), "discount": sum(a.get("discount", 0) for a in rows),
                       "totalPaid": sum(a.get("totalPaid", 0) for a in rows),
                       "withProof": sum(1 for a in rows if a.get("paymentProof")),
                       "withShippingProof": sum(1 for a in rows if a.get("shippingProof"))}}


@router.delete("/activities/{aid}")
async def delete_activity(aid: str, user: dict = Depends(require("admin", "crm"))):
    a = await get_db().activities.find_one({"_id": aid})
    if not a:
        raise HTTPException(404, "Aktivitas tidak ditemukan")
    if a.get("type") == "stage":
        raise HTTPException(403, "Riwayat tahap tidak bisa dihapus")
    await get_db().activities.delete_one({"_id": aid})
    await get_db().proofs.delete_many({"_id": {"$in": [aid, aid + ":ship"]}})
    if a.get("type") == "order":
        r = await get_db().resellers.find_one({"_id": a["resellerId"]})
        if r:
            left = await get_db().activities.count_documents({"resellerId": a["resellerId"], "type": "order"})
            changes = stage_after_order_removed(r, left)
            if changes:
                await get_db().resellers.update_one({"_id": r["_id"]}, {"$set": {**changes, "updatedAt": now_iso()}})
                if changes.get("stage"):
                    await log_stage(r["_id"], r.get("stage", "lead"), changes["stage"], user["name"], auto=True)
    return {"ok": True}


# ================= CMS & SETTINGS =================
@router.get("/cms")
async def read_cms(_: dict = Depends(current_user)):
    return await get_cms()


@router.put("/cms")
async def write_cms(body: CmsIn, _: dict = Depends(require(*CMS_ROLES))):
    data = body.model_dump()
    data["tiers"] = sorted(data["tiers"], key=lambda t: t["minPacks"])
    tier_names = [t["name"].strip().lower() for t in data["tiers"]]
    if len(set(tier_names)) != len(tier_names):
        raise HTTPException(422, "Nama tier tidak boleh sama")
    for t in data["tiers"]:
        t["name"] = t["name"].strip()
    seen = set()
    for p in data.get("products", []):
        p["name"] = p["name"].strip()
        if p["name"].lower() in seen:
            raise HTTPException(422, f"Produk \"{p['name']}\" tercantum dua kali")
        seen.add(p["name"].lower())
    await get_db().config.update_one({"_id": "cms"}, {"$set": data}, upsert=True)
    return await get_cms()


# Jenis bukti per pesanan: transfer pembayaran, dan ongkos kirim (resi/nota ekspedisi).
PROOF_KINDS = {"payment": {"field": "paymentProof", "suffix": "", "label": "Bukti transfer", "roles": WRITE_ROLES},
               "shipping": {"field": "shippingProof", "suffix": ":ship", "label": "Bukti ongkos kirim", "roles": (*WRITE_ROLES, "gudang")}}


def proof_kind(kind: str) -> dict:
    if kind not in PROOF_KINDS:
        raise HTTPException(422, "Jenis bukti tidak dikenal")
    return PROOF_KINDS[kind]


@router.post("/activities/{aid}/proof")
async def upload_proof(aid: str, body: ProofIn, kind: str = "payment", user: dict = Depends(current_user)):
    """Upload / ganti bukti sebuah pesanan (gambar JPG/PNG/WebP atau PDF, maks 2 MB).
    kind=payment (bukti transfer) atau kind=shipping (bukti ongkos kirim; Gudang juga boleh)."""
    k = proof_kind(kind)
    if user["role"] not in k["roles"]:
        raise HTTPException(403, "Anda tidak punya akses untuk tindakan ini")
    a = await get_db().activities.find_one({"_id": aid, "type": "order"})
    if not a:
        raise HTTPException(404, "Pesanan tidak ditemukan")
    if body.mime not in PROOF_MIMES:
        raise HTTPException(422, "Format file harus JPG, PNG, WebP, atau PDF")
    try:
        raw = base64.b64decode(body.data, validate=True)
    except Exception:
        raise HTTPException(422, "File tidak terbaca")
    if not raw:
        raise HTTPException(422, "File kosong")
    if len(raw) > PROOF_MAX_BYTES:
        raise HTTPException(422, "Ukuran file maksimal 2 MB")
    sig = {"image/jpeg": raw[:3] == b"\xff\xd8\xff", "image/png": raw[:8] == b"\x89PNG\r\n\x1a\n",
           "image/webp": raw[:4] == b"RIFF" and raw[8:12] == b"WEBP", "application/pdf": raw[:5] == b"%PDF-"}[body.mime]
    if not sig:
        raise HTTPException(422, "Isi file tidak sesuai formatnya")
    meta_ = {"name": body.name[:200], "mime": body.mime, "size": len(raw), "uploadedAt": now_iso(), "uploadedBy": user["name"]}
    pid = aid + k["suffix"]
    await get_db().proofs.replace_one({"_id": pid}, {"_id": pid, "data": body.data, **meta_}, upsert=True)
    await get_db().activities.update_one({"_id": aid}, {"$set": {k["field"]: meta_}})
    return public(await get_db().activities.find_one({"_id": aid}))


@router.get("/activities/{aid}/proof")
async def get_proof(aid: str, kind: str = "payment", _: dict = Depends(current_user)):
    k = proof_kind(kind)
    p = await get_db().proofs.find_one({"_id": aid + k["suffix"]})
    if not p:
        raise HTTPException(404, k["label"] + " belum diupload")
    return Response(content=base64.b64decode(p["data"]), media_type=p["mime"],
                    headers={"Content-Disposition": f'inline; filename="bukti-{aid}"', "X-Content-Type-Options": "nosniff",
                             "Cache-Control": "private, no-store"})


@router.delete("/activities/{aid}/proof")
async def delete_proof(aid: str, kind: str = "payment", _: dict = Depends(require("admin", "crm"))):
    k = proof_kind(kind)
    await get_db().proofs.delete_one({"_id": aid + k["suffix"]})
    await get_db().activities.update_one({"_id": aid}, {"$set": {k["field"]: None}})
    return {"ok": True}


@router.put("/settings/lists")
async def write_lists(body: ListsIn, _: dict = Depends(require(*WRITE_ROLES))):
    """CS, CRM, dan Admin boleh mengubah daftar PIC, channel, dan area."""
    data = {}
    for k in ("pic", "channel", "area"):
        vals, seen = [], set()
        for x in getattr(body, k):
            x = x.strip()
            if x and x.lower() not in seen:
                seen.add(x.lower()); vals.append(x)
        if not vals:
            raise HTTPException(422, {"pic": "Daftar PIC", "channel": "Daftar channel", "area": "Daftar area"}[k] + " minimal berisi satu")
        data[k] = vals
    await get_db().config.update_one({"_id": "settings"}, {"$set": data}, upsert=True)
    return await get_settings()


@router.get("/settings")
async def read_settings(_: dict = Depends(current_user)):
    return await get_settings()


@router.put("/settings")
async def write_settings(body: SettingsIn, _: dict = Depends(require("admin"))):
    data = body.model_dump()
    for k in ("pic", "channel", "area"):
        data[k] = list(dict.fromkeys(x.strip() for x in data[k] if x.strip()))
        if not data[k]:
            raise HTTPException(422, {"pic": "Daftar PIC", "channel": "Daftar channel", "area": "Daftar area"}[k] + " minimal berisi satu")
    data["emailDomains"] = [d.strip().lower().lstrip("@") for d in data.get("emailDomains", []) if d.strip()]
    if not data["emailDomains"]:
        raise HTTPException(422, "Minimal satu domain email harus diisi")
    await get_db().config.update_one({"_id": "settings"}, {"$set": data}, upsert=True)
    return await get_settings()


# ================= DASHBOARD =================
def resolve_range(period: str, date_from: str | None, date_to: str | None) -> tuple[str, str]:
    """Rentang tanggal inklusif (YYYY-MM-DD). ("", "") = semua periode.

    from/to (rentang kustom) diutamakan; period lama (30/90/365 hari) tetap didukung.
    """
    from datetime import date as _date, timedelta
    if date_from or date_to:
        try:
            start = _date.fromisoformat(date_from) if date_from else _date(2000, 1, 1)
            end = _date.fromisoformat(date_to) if date_to else today()
        except ValueError:
            raise HTTPException(422, "Format tanggal harus YYYY-MM-DD")
        if start > end:
            raise HTTPException(422, "Tanggal mulai tidak boleh setelah tanggal akhir")
        if date_from and (end - start).days > 3660:
            raise HTTPException(422, "Rentang maksimal 10 tahun")
        return start.isoformat(), end.isoformat()
    days = {"30": 30, "90": 90, "365": 365}.get(period)
    if days:
        return (today() - timedelta(days=days)).isoformat(), today().isoformat()
    return "", ""


@router.get("/dashboard")
async def dashboard(period: str = "all", date_from: str | None = Query(None, alias="from"), date_to: str | None = Query(None, alias="to"),
                    _: dict = Depends(current_user)):
    rows = await enriched_resellers()
    cms = await get_cms()
    t = today().isoformat()
    start, end = resolve_range(period, date_from, date_to)
    in_range = (lambda d: start <= (d or "") <= end) if start else (lambda d: True)
    all_acts = [public(a) async for a in get_db().activities.find({"type": "order"})]
    orders_p = [a for a in all_acts if in_range(a.get("date", ""))]
    revenue = sum(int(a.get("amount") or 0) for a in orders_p)
    buyers = [r for r in rows if r["ordersCount"] > 0]
    repeat = [r for r in rows if r["isRepeat"]]
    by_status = {s: sum(1 for r in rows if r["status"] == s) for s in ("Lead", "Aktif", "Pasif", "Churn")}
    kpi = {
        "total": len(rows),
        "newInPeriod": sum(1 for r in rows if in_range(r["joinedDate"])),
        "buyersInPeriod": len({a["resellerId"] for a in orders_p}),
        "packs": sum(int(a.get("qty") or 0) for a in orders_p),
        "shipping": sum(int(a.get("shippingFee") or 0) for a in orders_p),
        "discount": sum(int(a.get("discount") or 0) for a in orders_p),
        "byStatus": by_status,
        "buyers": len(buyers),
        "repeat": len(repeat),
        "repeatRate": round(len(repeat) / len(buyers), 4) if buyers else 0,
        "revenue": revenue,
        "orders": len(orders_p),
        "aov": round(revenue / len(orders_p)) if orders_p else 0,
        "openComplaints": sum(r["openComplaints"] for r in rows),
    }
    main_ids = [s["id"] for s in STAGES if not s.get("side")]
    stage_counts = [{"stage": s["id"], "label": s["label"], "owner": s["owner"], "side": bool(s.get("side")),
                     "count": sum(1 for r in rows if r.get("stage", "lead") == s["id"])} for s in STAGES]
    from .rules import stage_index
    funnel = [{"stage": sid, "label": next(s["label"] for s in STAGES if s["id"] == sid),
               "count": sum(1 for r in rows if stage_index(r.get("stage", "lead")) >= i)}
              for i, sid in enumerate(main_ids)]
    tiers = [{"tier": tname, "count": sum(1 for r in buyers if r["tier"] == tname)} for tname in [x["name"] for x in cms.get("tiers", [])]]
    # Agregat pesanan per reseller DALAM periode (untuk Top reseller & revenue PIC).
    per_res: dict[str, dict] = {}
    for a in orders_p:
        x = per_res.setdefault(a["resellerId"], {"orders": 0, "packs": 0, "revenue": 0, "last": ""})
        x["orders"] += 1
        x["packs"] += int(a.get("qty") or 0)
        x["revenue"] += int(a.get("amount") or 0)
        x["last"] = max(x["last"], a.get("date", ""))
    pics: dict[str, dict] = {}
    for r in rows:
        p = pics.setdefault(r.get("pic") or "(tanpa PIC)", {"pic": r.get("pic") or "(tanpa PIC)", "resellers": 0, "repeat": 0, "revenue": 0, "orders": 0})
        p["resellers"] += 1
        p["repeat"] += 1 if r["isRepeat"] else 0
        p["revenue"] += per_res.get(r["id"], {}).get("revenue", 0)
        p["orders"] += per_res.get(r["id"], {}).get("orders", 0)
    todo = []
    for r in rows:
        if r["openComplaints"]:
            todo.append({"id": r["id"], "name": r["name"], "pic": r.get("pic", ""), "kind": "complaint", "text": f"{r['openComplaints']} complaint open"})
        if r.get("nextFollowUp") and r["nextFollowUp"] <= t:
            todo.append({"id": r["id"], "name": r["name"], "pic": r.get("pic", ""), "kind": "followup", "text": f"Follow-up jatuh tempo {r['nextFollowUp']}"})
        elif r["status"] == "Pasif":
            todo.append({"id": r["id"], "name": r["name"], "pic": r.get("pic", ""), "kind": "pasif", "text": f"Pasif {r['daysSinceLastOrder']} hari, perlu reaktivasi"})
    # Perbandingan dengan periode sebelumnya (hanya bila periode dipilih).
    compare = None
    if start:
        from datetime import date as _date
        s0, e0 = _date.fromisoformat(start), _date.fromisoformat(end)
        ps, pe = perf.previous_range(s0, e0)
        cur_sum = perf.summarize(all_acts, rows, s0, e0, local_date)
        prev_sum = perf.summarize(all_acts, rows, ps, pe, local_date)
        compare = {"from": ps.isoformat(), "to": pe.isoformat(), "kpi": prev_sum, "delta": perf.delta(cur_sum, prev_sum)}
    # Reseller baru: yang didaftarkan pada periode (atau 10 terbaru bila semua periode), terbaru di atas.
    newcomers = sorted((r for r in rows if in_range(r["joinedDate"])), key=lambda r: (r["joinedDate"], r.get("createdAt", "")), reverse=True)
    new_list = [{"id": r["id"], "name": r["name"], "area": r.get("area", ""), "channel": r.get("channel", ""), "pic": r.get("pic", ""),
                 "stage": r.get("stage", "lead"), "status": r["status"], "joinedDate": r["joinedDate"],
                 "ordersCount": r["ordersCount"], "totalRevenue": r["totalRevenue"]} for r in newcomers[:10]]
    by_id = {r["id"]: r for r in rows}
    top_ids = sorted((rid for rid, x in per_res.items() if x["revenue"] > 0 and rid in by_id), key=lambda rid: per_res[rid]["revenue"], reverse=True)[:10]
    order_counts = {st["id"]: sum(1 for a in orders_p if a.get("status") == st["id"]) for st in ORDER_STATUSES}
    return {"kpi": kpi, "stages": stage_counts, "funnel": funnel, "tiers": tiers, "monthly": monthly_revenue(all_acts),
            "orderCounts": order_counts, "newResellers": new_list, "newResellersTotal": len(newcomers),
            "pics": sorted(pics.values(), key=lambda p: p["resellers"], reverse=True), "todo": todo,
            "top": [{"id": rid, "name": by_id[rid]["name"], "area": by_id[rid].get("area", ""), "tier": by_id[rid]["tier"],
                     "ordersCount": per_res[rid]["orders"], "totalPacks": per_res[rid]["packs"], "totalRevenue": per_res[rid]["revenue"],
                     "lastOrderDate": per_res[rid]["last"]} for rid in top_ids],
            "range": {"from": start, "to": end}, "compare": compare, "today": t}


@router.get("/performance")
async def performance(granularity: str = "week", n: int = 8, date_from: str | None = Query(None, alias="from"),
                      date_to: str | None = Query(None, alias="to"), _: dict = Depends(current_user)):
    """Performa week-to-week / month-to-month (n periode terakhir), atau rentang kustom from–to
    dengan rincian per hari/minggu/bulan (granularity=day|week|month)."""
    from datetime import date as _date
    custom = bool(date_from or date_to)
    if granularity not in (("day", "week", "month") if custom else ("week", "month")):
        raise HTTPException(422, "granularity harus day, week, atau month" if custom else "granularity harus week atau month")
    rows = await enriched_resellers()
    orders = [public(a) async for a in get_db().activities.find({"type": "order"})]
    summary = None
    if custom:
        if not (date_from and date_to):
            raise HTTPException(422, "Isi tanggal mulai dan tanggal akhir")
        try:
            s0, e0 = _date.fromisoformat(date_from), _date.fromisoformat(date_to)
        except ValueError:
            raise HTTPException(422, "Format tanggal harus YYYY-MM-DD")
        if s0 > e0:
            raise HTTPException(422, "Tanggal mulai tidak boleh setelah tanggal akhir")
        days = (e0 - s0).days + 1
        limit = {"day": 92, "week": 728, "month": 3660}[granularity]
        if days > limit:
            raise HTTPException(422, {"day": "Rincian harian maksimal 92 hari; pilih mingguan atau bulanan",
                                      "week": "Rincian mingguan maksimal 104 minggu; pilih bulanan",
                                      "month": "Rentang maksimal 10 tahun"}[granularity])
        data = perf.range_series(orders, rows, s0, e0, granularity, today(), local_date)
        ps, pe = perf.previous_range(s0, e0)
        cur_sum = perf.summarize(orders, rows, s0, min(e0, today()) if s0 <= today() else e0, local_date)
        prev_sum = perf.summarize(orders, rows, ps, pe, local_date)
        summary = {"from": s0.isoformat(), "to": e0.isoformat(), "compareFrom": ps.isoformat(), "compareTo": pe.isoformat(),
                   **cur_sum, "prev": prev_sum, "delta": perf.delta(cur_sum, prev_sum)}
        last = {"from": summary["from"], "toDate": summary["to"], "compareFrom": summary["compareFrom"], "compareTo": summary["compareTo"]}
    else:
        n = max(2, min(n, 52 if granularity == "week" else 24))
        data = perf.series(orders, rows, granularity, n, today(), local_date)
        last = data[-1]
    # Rincian per PIC & per produk: periode terbaru (atau seluruh rentang kustom) vs pembandingnya
    pic_of = {r["id"]: (r.get("pic") or "(tanpa PIC)") for r in rows}
    def by(keyfn, lo, hi):
        acc: dict[str, int] = {}
        for o in orders:
            if lo <= (o.get("date") or "") <= hi:
                for k, v in keyfn(o):
                    acc[k] = acc.get(k, 0) + v
        return acc
    pic_fn = lambda o: [(pic_of.get(o["resellerId"], "(terhapus)"), int(o.get("amount") or 0))]
    prod_fn = lambda o: [(i["product"], int(i.get("qty") or 0)) for i in (o.get("items") or [])] or [("(tanpa rincian produk)", int(o.get("qty") or 0))]
    def table(fn):
        cur, prev = by(fn, last["from"], last["toDate"]), by(fn, last["compareFrom"], last["compareTo"])
        keys = sorted(set(cur) | set(prev), key=lambda k: -cur.get(k, 0))
        return [{"name": k, "cur": cur.get(k, 0), "prev": prev.get(k, 0),
                 "pct": round((cur.get(k, 0) - prev.get(k, 0)) / prev[k] * 100, 1) if prev.get(k) else None} for k in keys]
    return {"granularity": granularity, "series": data, "summary": summary, "byPic": table(pic_fn), "byProduct": table(prod_fn),
            "today": today().isoformat()}


# ================= DATA (seed / wipe) =================
@router.post("/admin/seed")
async def seed(_: dict = Depends(require("admin"))):
    from datetime import timedelta
    from random import Random

    # Data contoh hanya untuk aplikasi yang masih kosong, supaya tidak tercampur dengan data asli.
    # (Lingkungan uji boleh memaksa lewat ALLOW_DEMO_DATA=1.)
    if not demo_data_allowed() and await get_db().resellers.count_documents({}) > 0:
        raise HTTPException(409, "Data contoh hanya bisa diisi saat aplikasi masih kosong. Sudah ada data reseller, jadi data contoh tidak ditambahkan.")

    rnd = Random(7)
    settings, cms = await get_settings(), await get_cms()
    prods = cms.get("products") or []
    price = (prods[0]["price"] if prods else cms.get("pricePerPack")) or 23800
    names = [("Toko Frozen Bu Rina", "Bandung", "WhatsApp"), ("Warung Dapur Kiki", "Cimahi", "Instagram"),
             ("Snack Corner Depok", "Jabodetabek", "Shopee"), ("Rere Frozen Food", "Bandung", "TikTok"),
             ("Kios Jajan Ceu Imas", "Bandung", "Walk-in"), ("Reseller Bekasi Asep", "Jabodetabek", "Referral"),
             ("Frozen Mart Dago", "Bandung", "Instagram"), ("Dapur Mamah Bogor", "Jabodetabek", "WhatsApp")]
    stages = ["lead", "form", "order1", "repeat", "education", "tier", "support", "retention"]
    t = today()
    for i, (n, area, ch) in enumerate(names):
        rid = new_id()
        created = (t - timedelta(days=60 - i * 7)).isoformat()
        await get_db().resellers.insert_one({"_id": rid, "name": n, "phone": f"08{1200000000 + i * 7351}", "area": area, "channel": ch,
                                             "pic": settings["pic"][i % len(settings["pic"])], "stage": stages[i], "tierManual": "",
                                             "address": "", "nextFollowUp": "", "notes": "Data contoh", "createdAt": created, "updatedAt": now_iso()})
        n_orders = 0 if i < 2 else 1 if i < 3 else i + 1
        for k in range(n_orders):
            qty = 10 + k * 5 + i * 3
            d = (t - timedelta(days=(n_orders - 1 - k) * 9 + 2 + i)).isoformat()
            last = k == n_orders - 1
            await get_db().activities.insert_one({"_id": new_id(), "resellerId": rid, "type": "order", "date": d, "qty": qty,
                                                  "amount": qty * price, "note": "Data contoh", "by": "seed", "createdAt": now_iso(),
                                                  "items": [{"product": prods[(i + k) % len(prods)]["name"], "qty": qty, "price": price, "subtotal": qty * price}] if prods else [],
                                                  "status": "to_ship" if last and i % 3 == 0 else "shipping" if last and i % 3 == 1 else "completed",
                                                  "receivedDate": "" if last and i % 3 != 2 else d, "invoiceNo": await next_invoice_no(d[:7])})
        if i == 4:
            await get_db().activities.insert_one({"_id": new_id(), "resellerId": rid, "type": "complaint", "date": t.isoformat(), "status": "open",
                                                  "note": "Packaging penyok saat pengiriman", "by": "seed", "createdAt": now_iso()})
        if i == 2:
            await get_db().resellers.update_one({"_id": rid}, {"$set": {"nextFollowUp": (t - timedelta(days=2)).isoformat()}})
    return {"ok": True, "inserted": len(names)}


def demo_data_allowed() -> bool:
    import os
    return os.getenv("ALLOW_DEMO_DATA") == "1"


WIPE_PHRASE = "HAPUS SEMUA"


@router.post("/admin/wipe")
async def wipe(body: WipeIn, request: Request, admin: dict = Depends(require("admin"))):
    """Hapus semua reseller, aktivitas, bukti, dan feedback. Wajib kata sandi Admin + mengetik HAPUS SEMUA."""
    if body.confirm.strip().upper() != WIPE_PHRASE:
        raise HTTPException(422, f"Ketik {WIPE_PHRASE} untuk melanjutkan")
    if not verify_password(body.password, admin["passwordHash"]):
        raise HTTPException(403, "Kata sandi salah. Data tidak dihapus.")
    counts = {"reseller": await get_db().resellers.count_documents({}), "aktivitas": await get_db().activities.count_documents({}),
              "feedback": await get_db().feedback.count_documents({})}
    await get_db().config.update_one({"_id": "wipe-log"}, {"$push": {"entries": {"by": admin["name"], "at": now_iso(), **counts}}}, upsert=True)
    await get_db().activities.delete_many({})
    await get_db().proofs.delete_many({})
    await get_db().feedback.delete_many({})
    await get_db().resellers.delete_many({})
    return {"ok": True, "deleted": counts}
