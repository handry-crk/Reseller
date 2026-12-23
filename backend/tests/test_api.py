"""Uji aturan alur reseller lewat API (database in-memory)."""
from datetime import timedelta

import os

os.environ["ALLOW_DEFAULT_SECRET"] = "1"
os.environ["ALLOW_DEMO_DATA"] = "1"

import pytest
from httpx import ASGITransport, AsyncClient
from mongomock_motor import AsyncMongoMockClient

from app import db as dbmod
from app.main import app, ensure_admin
from app.rules import today


@pytest.fixture
async def client():
    dbmod.set_db(AsyncMongoMockClient()["test"])
    await ensure_admin()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        r = await c.post("/api/auth/login", json={"email": "admin@crk.local", "password": "admin123"})
        assert r.status_code == 200, r.text
        c.headers["Authorization"] = "Bearer " + r.json()["token"]
        yield c


async def make_reseller(c, **kw):
    r = await c.post("/api/resellers", json={"name": "Toko A", "phone": "0812", "area": "Bandung", "channel": "WhatsApp", "pic": "CS 1", **kw})
    assert r.status_code == 200, r.text
    return r.json()


async def order(c, rid, qty, days_ago=0, amount=None):
    d = (today() - timedelta(days=days_ago)).isoformat()
    r = await c.post("/api/activities", json={"resellerId": rid, "type": "order", "qty": qty, "amount": amount or qty * 35000, "date": d})
    assert r.status_code == 200, r.text
    return r.json()["reseller"]


@pytest.mark.asyncio
async def test_first_order_moves_to_stage3_with_followup(client):
    r = await make_reseller(client)
    assert r["status"] == "Lead" and r["stage"] == "lead"
    r = await order(client, r["id"], 10)
    assert r["stage"] == "order1"
    assert r["nextFollowUp"] == (today() + timedelta(days=14)).isoformat()
    assert r["status"] == "Aktif" and r["ordersCount"] == 1


@pytest.mark.asyncio
async def test_second_order_moves_to_repeat_and_clears_followup(client):
    r = await make_reseller(client)
    await order(client, r["id"], 10, days_ago=20)
    r = await order(client, r["id"], 15)
    assert r["stage"] == "repeat" and r["nextFollowUp"] == "" and r["isRepeat"]


@pytest.mark.asyncio
async def test_tier_from_packs_last_30_days(client):
    r = await make_reseller(client)
    await order(client, r["id"], 25, days_ago=10)
    r = await order(client, r["id"], 15, days_ago=5)  # 40 pack dalam 30 hari -> Silver (30)
    assert r["packsLast30"] == 40 and r["tier"] == "Silver"
    # override manual
    body = {k: r[k] for k in ("name", "phone", "area", "channel", "pic", "stage", "tierManual", "address", "nextFollowUp", "notes")}
    body["tierManual"] = "Gold"
    r = (await client.put(f"/api/resellers/{r['id']}", json=body)).json()
    assert r["tier"] == "Gold" and r["tierAuto"] == "Silver"


@pytest.mark.asyncio
async def test_pasif_and_needs_action(client):
    r = await make_reseller(client)
    r = await order(client, r["id"], 10, days_ago=35)
    assert r["status"] == "Pasif"
    dash = (await client.get("/api/dashboard")).json()
    assert any(t["id"] == r["id"] and t["kind"] in ("pasif", "followup") for t in dash["todo"])
    assert dash["kpi"]["byStatus"]["Pasif"] == 1


@pytest.mark.asyncio
async def test_followup_without_repeat_goes_to_reaktivasi(client):
    r = await make_reseller(client)
    await order(client, r["id"], 10, days_ago=20)
    res = await client.post("/api/activities", json={"resellerId": r["id"], "type": "followup", "note": "WA", "nextFollowUp": (today() + timedelta(days=7)).isoformat()})
    r = res.json()["reseller"]
    assert r["stage"] == "reaktivasi" and r["nextFollowUp"] == (today() + timedelta(days=7)).isoformat()


@pytest.mark.asyncio
async def test_complaint_open_resolve(client):
    r = await make_reseller(client)
    res = await client.post("/api/activities", json={"resellerId": r["id"], "type": "complaint", "note": "Packaging penyok"})
    aid = res.json()["activity"]["id"]
    assert res.json()["reseller"]["openComplaints"] == 1
    assert (await client.post(f"/api/activities/{aid}/resolve")).status_code == 200
    assert (await client.get(f"/api/resellers/{r['id']}")).json()["openComplaints"] == 0


@pytest.mark.asyncio
async def test_viewer_cannot_write(client):
    u = await client.post("/api/users", json={"email": "v@citarasakuliner.com", "name": "Viewer", "role": "viewer", "password": "viewer123"})
    assert u.status_code == 200
    login = await client.post("/api/auth/login", json={"email": "v@citarasakuliner.com", "password": "viewer123"})
    tok = login.json()["token"]
    res = await client.post("/api/resellers", json={"name": "X"}, headers={"Authorization": "Bearer " + tok})
    assert res.status_code == 403
    res = await client.get("/api/dashboard", headers={"Authorization": "Bearer " + tok})
    assert res.status_code == 200


@pytest.mark.asyncio
async def test_seed_and_dashboard(client):
    assert (await client.post("/api/admin/seed")).status_code == 200
    dash = (await client.get("/api/dashboard")).json()
    assert dash["kpi"]["total"] == 8 and dash["kpi"]["revenue"] > 0
    assert sum(s["count"] for s in dash["stages"]) == 8
    assert dash["funnel"][0]["count"] == 8


@pytest.mark.asyncio
async def test_duplicate_reseller_rejected(client):
    await make_reseller(client, name="Toko Dobel", phone="0811")
    r = await client.post("/api/resellers", json={"name": "toko dobel", "phone": "0811"})
    assert r.status_code == 409


@pytest.mark.asyncio
async def test_order_invoice_status_and_gudang(client):
    r = await make_reseller(client)
    res = await client.post("/api/activities", json={"resellerId": r["id"], "type": "order", "qty": 20, "amount": 700000, "date": "2026-11-09"})
    a = res.json()["activity"]
    assert a["status"] == "to_ship" and a["invoiceNo"] == "INV-202611-0001"
    res = await client.post("/api/activities", json={"resellerId": r["id"], "type": "order", "qty": 5, "amount": 175000, "date": "2026-11-10"})
    assert res.json()["activity"]["invoiceNo"] == "INV-202611-0002"
    # gudang: hanya boleh status & tanggal diterima
    await client.post("/api/users", json={"email": "gudang@citarasakuliner.com", "name": "Gudang", "role": "gudang", "password": "gudang123"})
    tok = (await client.post("/api/auth/login", json={"email": "gudang@citarasakuliner.com", "password": "gudang123"})).json()["token"]
    h = {"Authorization": "Bearer " + tok}
    res = await client.put(f"/api/activities/{a['id']}", json={"status": "shipping", "qty": 999}, headers=h)
    assert res.status_code == 200 and res.json()["status"] == "shipping" and res.json()["qty"] == 20
    res = await client.put(f"/api/activities/{a['id']}", json={"status": "completed"}, headers=h)
    assert res.json()["receivedDate"] != ""
    assert (await client.post("/api/resellers", json={"name": "X"}, headers=h)).status_code == 403
    # monitoring
    o = (await client.get("/api/orders?month=2026-11", headers=h)).json()
    assert len(o["orders"]) == 2 and o["counts"]["completed"] == 1 and o["counts"]["to_ship"] == 1
    inv = (await client.get(f"/api/activities/{a['id']}", headers=h)).json()
    assert inv["activity"]["invoiceNo"] == "INV-202611-0001" and inv["company"]["name"]


@pytest.mark.asyncio
async def test_monthly_revenue_per_reseller(client):
    r = await make_reseller(client)
    await order(client, r["id"], 10, days_ago=0)
    await order(client, r["id"], 10, days_ago=0)
    d = (await client.get(f"/api/resellers/{r['id']}")).json()
    assert len(d["monthly"]) == 12 and d["monthly"][-1]["revenue"] == 700000 and d["monthly"][-1]["orders"] == 2


@pytest.mark.asyncio
async def test_stage_history(client):
    r = await make_reseller(client)
    await order(client, r["id"], 10)  # otomatis -> order1
    await client.post(f"/api/resellers/{r['id']}/stage", json={"stage": "form"})  # manual
    h = (await client.get("/api/stage-history?month=" + today().isoformat()[:7])).json()
    assert h["total"] == 2 and h["resellers"] == 1
    auto = [x for x in h["rows"] if x["auto"]][0]
    assert auto["fromStage"] == "lead" and auto["toStage"] == "order1"
    manual = [x for x in h["rows"] if not x["auto"]][0]
    assert manual["fromStage"] == "order1" and manual["toLabel"] == "Form Pendaftaran"


@pytest.mark.asyncio
async def test_delete_order_reverts_stage(client):
    r = await make_reseller(client)
    a1 = (await client.post("/api/activities", json={"resellerId": r["id"], "type": "order", "qty": 10, "amount": 1, "date": (today() - timedelta(days=3)).isoformat()})).json()["activity"]
    a2 = (await client.post("/api/activities", json={"resellerId": r["id"], "type": "order", "qty": 10, "amount": 1})).json()["activity"]
    assert (await client.get(f"/api/resellers/{r['id']}")).json()["stage"] == "repeat"
    await client.delete(f"/api/activities/{a2['id']}")
    assert (await client.get(f"/api/resellers/{r['id']}")).json()["stage"] == "order1"
    await client.delete(f"/api/activities/{a1['id']}")
    d = (await client.get(f"/api/resellers/{r['id']}")).json()
    assert d["stage"] == "form" and d["nextFollowUp"] == "" and d["status"] == "Lead"


@pytest.mark.asyncio
async def test_future_date_rejected_and_historic_order_no_followup(client):
    r = await make_reseller(client)
    res = await client.post("/api/activities", json={"resellerId": r["id"], "type": "order", "qty": 1, "amount": 1, "date": (today() + timedelta(days=2)).isoformat()})
    assert res.status_code == 422
    d = await order(client, r["id"], 10, days_ago=200)
    assert d["stage"] == "order1" and d["nextFollowUp"] == "" and d["status"] == "Churn" and d["tier"] == ""


@pytest.mark.asyncio
async def test_spa_path_traversal_blocked(client):
    import os
    from app import main as m
    static = os.path.join(os.path.dirname(m.__file__), "..", "static")
    if not os.path.isdir(static):
        pytest.skip("frontend belum di-build ke backend/static")
    res = await client.get("/..%2fapp%2fconfig.py")
    assert res.status_code == 200 and "JWT_SECRET" not in res.text
    assert (await client.get("/api/tidak-ada")).status_code == 404


@pytest.mark.asyncio
async def test_register_domain_and_approval(client):
    anon = {"Authorization": ""}
    r = await client.post("/api/auth/register", json={"name": "Budi", "email": "budi@gmail.com", "password": "rahasia123"}, headers=anon)
    assert r.status_code == 422 and "citarasakuliner" in r.json()["detail"]
    r = await client.post("/api/auth/register", json={"name": "Budi", "email": "Budi@CitarasaKuliner.co.id", "password": "rahasia123"}, headers=anon)
    assert r.status_code == 200
    assert (await client.post("/api/auth/register", json={"name": "Budi 2", "email": "budi@citarasakuliner.co.id", "password": "rahasia123"}, headers=anon)).status_code == 409
    login = await client.post("/api/auth/login", json={"email": "budi@citarasakuliner.co.id", "password": "rahasia123"}, headers=anon)
    assert login.status_code == 401 and "persetujuan" in login.json()["detail"]
    assert (await client.get("/api/meta")).json()["pendingUsers"] == 1
    uid = [u for u in (await client.get("/api/users")).json() if u["email"] == "budi@citarasakuliner.co.id"][0]["id"]
    assert (await client.post(f"/api/users/{uid}/approve", json={"role": "gudang"})).status_code == 200
    login = await client.post("/api/auth/login", json={"email": "budi@citarasakuliner.co.id", "password": "rahasia123"}, headers=anon)
    assert login.status_code == 200 and login.json()["user"]["role"] == "gudang"
    # domain lain yang mirip ditolak
    assert (await client.post("/api/auth/register", json={"name": "Xx", "email": "x@citarasakuliner-palsu.com", "password": "rahasia123"}, headers=anon)).status_code == 422
    assert (await client.post("/api/auth/register", json={"name": "Xx", "email": "x@evilcitarasakuliner.com", "password": "rahasia123"}, headers=anon)).status_code == 422
    # admin juga wajib domain perusahaan untuk user baru
    assert (await client.post("/api/users", json={"email": "luar@gmail.com", "name": "Luar", "role": "cs", "password": "abcdef"})).status_code == 422


MOZZA = ["Mozza Balado", "Mozza Ayam Bawang", "Mozza Asin Pedas", "Mozza BBQ", "Mozza Jagung Bakar"]


@pytest.mark.asyncio
async def test_catalog_default_products(client):
    cms = (await client.get("/api/cms")).json()
    assert [p["name"] for p in cms["products"]] == MOZZA and all(p["price"] == 23800 for p in cms["products"])


@pytest.mark.asyncio
async def test_order_items_totals_computed_server_side(client):
    r = await make_reseller(client)
    body = {"resellerId": r["id"], "type": "order", "qty": 1, "amount": 1,  # nilai palsu dari klien harus diabaikan
            "items": [{"product": "Mozza Balado", "qty": 20, "price": 23800},
                      {"product": "Mozza BBQ", "qty": 10, "price": 22000},
                      {"product": "Mozza Balado", "qty": 5, "price": 23800}],  # baris kembar digabung
            "priceReason": "Harga khusus uji"}
    a = (await client.post("/api/activities", json=body)).json()["activity"]
    assert a["qty"] == 35 and a["amount"] == 25 * 23800 + 10 * 22000 == 815000
    assert [(i["product"], i["qty"], i["subtotal"]) for i in a["items"]] == [("Mozza Balado", 25, 595000), ("Mozza BBQ", 10, 220000)]
    d = (await client.get(f"/api/resellers/{r['id']}")).json()
    assert d["totalPacks"] == 35 and d["totalRevenue"] == 815000 and d["monthly"][-1]["revenue"] == 815000
    o = (await client.get("/api/orders?month=" + today().isoformat()[:7])).json()
    assert {k: o["totals"][k] for k in ("orders", "packs", "revenue")} == {"orders": 1, "packs": 35, "revenue": 815000}
    assert o["products"][0] == {"product": "Mozza Balado", "packs": 25, "revenue": 595000}
    # edit item -> total dihitung ulang; ubah total langsung ditolak
    res = await client.put(f"/api/activities/{a['id']}", json={"items": [{"product": "Mozza Jagung Bakar", "qty": 4, "price": 23800}]})
    assert res.status_code == 200 and res.json()["qty"] == 4 and res.json()["amount"] == 95200
    assert (await client.put(f"/api/activities/{a['id']}", json={"amount": 5})).status_code == 422
    assert (await client.put(f"/api/activities/{a['id']}", json={"items": []})).status_code == 422


@pytest.mark.asyncio
async def test_order_items_validation(client):
    r = await make_reseller(client)
    bad = lambda items: client.post("/api/activities", json={"resellerId": r["id"], "type": "order", "items": items})
    assert (await bad([{"product": "Produk Palsu", "qty": 1, "price": 1000}])).status_code == 422
    assert (await bad([{"product": "Mozza BBQ", "qty": 0, "price": 1000}])).status_code == 422
    assert (await bad([{"product": "Mozza BBQ", "qty": -3, "price": 1000}])).status_code == 422
    assert (await bad([{"product": "Mozza BBQ", "qty": 2, "price": -1}])).status_code == 422
    # tanpa item dan tanpa qty tetap ditolak
    assert (await client.post("/api/activities", json={"resellerId": r["id"], "type": "order"})).status_code == 422
    # gudang tidak bisa mengubah item
    await client.post("/api/users", json={"email": "g2@citarasakuliner.com", "name": "Gd", "role": "gudang", "password": "gudang123"})
    tok = (await client.post("/api/auth/login", json={"email": "g2@citarasakuliner.com", "password": "gudang123"})).json()["token"]
    a = (await client.post("/api/activities", json={"resellerId": r["id"], "type": "order", "items": [{"product": "Mozza BBQ", "qty": 2, "price": 23800}]})).json()["activity"]
    res = await client.put(f"/api/activities/{a['id']}", json={"items": [{"product": "Mozza BBQ", "qty": 999, "price": 1}]}, headers={"Authorization": "Bearer " + tok})
    assert res.status_code == 200 and res.json()["qty"] == 2 and res.json()["amount"] == 47600


@pytest.mark.asyncio
async def test_cms_rejects_duplicate_product(client):
    cms = (await client.get("/api/cms")).json()
    cms["products"].append({"name": "mozza balado", "price": 1})
    assert (await client.put("/api/cms", json=cms)).status_code == 422


PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="


@pytest.mark.asyncio
async def test_order_discount_shipping(client):
    r = await make_reseller(client)
    body = {"resellerId": r["id"], "type": "order", "items": [{"product": "Mozza Balado", "qty": 10, "price": 23800}],
            "discount": 18000, "shippingFee": 25000, "priceReason": "Diskon uji"}
    a = (await client.post("/api/activities", json=body)).json()["activity"]
    assert a["subtotal"] == 238000 and a["discount"] == 18000 and a["shippingFee"] == 25000
    assert a["amount"] == 220000 and a["totalPaid"] == 245000  # revenue tanpa ongkir; dibayar = revenue + ongkir
    d = (await client.get(f"/api/resellers/{r['id']}")).json()
    assert d["totalRevenue"] == 220000
    o = (await client.get("/api/orders?month=" + today().isoformat()[:7])).json()["totals"]
    assert o["revenue"] == 220000 and o["shipping"] == 25000 and o["totalPaid"] == 245000 and o["discount"] == 18000
    # diskon > subtotal ditolak; negatif ditolak
    bad = dict(body, discount=300000)
    assert (await client.post("/api/activities", json=bad)).status_code == 422
    assert (await client.post("/api/activities", json=dict(body, shippingFee=-1))).status_code == 422
    # ubah ongkir saja -> dihitung ulang
    res = (await client.put(f"/api/activities/{a['id']}", json={"shippingFee": 0, "discount": 0})).json()
    assert res["amount"] == 238000 and res["totalPaid"] == 238000
    # ubah item -> diskon lama dipertahankan
    await client.put(f"/api/activities/{a['id']}", json={"discount": 8000, "priceReason": "Diskon uji"})
    res = (await client.put(f"/api/activities/{a['id']}", json={"items": [{"product": "Mozza BBQ", "qty": 5, "price": 20000}]})).json()  # alasan lama dipakai ulang
    assert res["subtotal"] == 100000 and res["amount"] == 92000
    assert (await client.put(f"/api/activities/{a['id']}", json={"discount": 100001})).status_code == 422


@pytest.mark.asyncio
async def test_payment_proof(client):
    r = await make_reseller(client)
    a = (await client.post("/api/activities", json={"resellerId": r["id"], "type": "order", "items": [{"product": "Mozza BBQ", "qty": 5, "price": 23800}]})).json()["activity"]
    assert a["paymentProof"] is None
    up = await client.post(f"/api/activities/{a['id']}/proof", json={"name": "tf.png", "mime": "image/png", "data": PNG_1PX})
    assert up.status_code == 200 and up.json()["paymentProof"]["name"] == "tf.png"
    got = await client.get(f"/api/activities/{a['id']}/proof")
    assert got.status_code == 200 and got.headers["content-type"] == "image/png" and got.content[:4] == b"\x89PNG"
    # format palsu / tidak didukung / terlalu besar
    assert (await client.post(f"/api/activities/{a['id']}/proof", json={"name": "x.png", "mime": "image/png", "data": "aGVsbG8="})).status_code == 422
    assert (await client.post(f"/api/activities/{a['id']}/proof", json={"name": "x.exe", "mime": "application/x-msdownload", "data": "aGVsbG8="})).status_code == 422
    import base64 as b64
    big = b64.b64encode(b"%PDF-" + b"0" * (2 * 1024 * 1024)).decode()
    assert (await client.post(f"/api/activities/{a['id']}/proof", json={"name": "big.pdf", "mime": "application/pdf", "data": big})).status_code == 422
    o = (await client.get("/api/orders")).json()
    assert o["totals"]["withProof"] == 1
    # hapus pesanan ikut menghapus bukti
    await client.delete(f"/api/activities/{a['id']}")
    assert (await client.get(f"/api/activities/{a['id']}/proof")).status_code == 404


@pytest.mark.asyncio
async def test_cs_can_edit_lists_only(client):
    await client.post("/api/users", json={"email": "cs9@citarasakuliner.com", "name": "CS9", "role": "cs", "password": "cs123456"})
    tok = (await client.post("/api/auth/login", json={"email": "cs9@citarasakuliner.com", "password": "cs123456"})).json()["token"]
    h = {"Authorization": "Bearer " + tok}
    res = await client.put("/api/settings/lists", json={"pic": ["Andi", " andi ", "Budi"], "channel": ["WhatsApp"], "area": ["Bandung", "Bali"]}, headers=h)
    assert res.status_code == 200 and res.json()["pic"] == ["Andi", "Budi"] and res.json()["area"] == ["Bandung", "Bali"]
    assert res.json()["pasifDays"] == 30  # aturan lain tidak tersentuh
    assert (await client.put("/api/settings/lists", json={"pic": [], "channel": ["WA"], "area": ["X"]}, headers=h)).status_code == 422
    s = (await client.get("/api/settings")).json()
    assert (await client.put("/api/settings", json=s, headers=h)).status_code == 403



@pytest.mark.asyncio
async def test_dashboard_custom_range(client):
    r1 = await make_reseller(client, name="Toko Rentang A", phone="0811")
    r2 = await make_reseller(client, name="Toko Rentang B", phone="0822")
    d = lambda n: (today() - timedelta(days=n)).isoformat()
    await order(client, r1["id"], 10, days_ago=40, amount=100000)
    await order(client, r1["id"], 10, days_ago=10, amount=200000)
    await order(client, r2["id"], 10, days_ago=5, amount=50000)
    await order(client, r2["id"], 10, days_ago=0, amount=70000)
    q = await client.get(f"/api/dashboard?from={d(12)}&to={d(5)}")
    k = q.json()["kpi"]
    assert k["revenue"] == 250000 and k["orders"] == 2 and k["aov"] == 125000 and k["buyersInPeriod"] == 2
    assert q.json()["range"] == {"from": d(12), "to": d(5)}
    top = q.json()["top"]
    assert [(x["name"], x["totalRevenue"], x["ordersCount"]) for x in top] == [("Toko Rentang A", 200000, 1), ("Toko Rentang B", 50000, 1)]
    assert sum(p["revenue"] for p in q.json()["pics"]) == 250000
    assert sum(q.json()["orderCounts"].values()) == 2
    # batas inklusif: satu hari
    assert (await client.get(f"/api/dashboard?from={d(0)}&to={d(0)}")).json()["kpi"]["revenue"] == 70000
    # hanya from / hanya to
    assert (await client.get(f"/api/dashboard?from={d(10)}")).json()["kpi"]["revenue"] == 320000
    assert (await client.get(f"/api/dashboard?to={d(40)}")).json()["kpi"]["revenue"] == 100000
    # semua periode tetap total keseluruhan; snapshot (status) tidak terpengaruh rentang
    allp = (await client.get("/api/dashboard")).json()
    assert allp["kpi"]["revenue"] == 420000 and allp["range"] == {"from": "", "to": ""}
    assert (await client.get(f"/api/dashboard?from={d(1)}&to={d(1)}")).json()["kpi"]["byStatus"] == allp["kpi"]["byStatus"]
    # validasi
    assert (await client.get(f"/api/dashboard?from={d(1)}&to={d(5)}")).status_code == 422
    assert (await client.get("/api/dashboard?from=2026-13-01")).status_code == 422
    # period lama tetap jalan
    assert (await client.get("/api/dashboard?period=30")).json()["kpi"]["revenue"] == 320000


@pytest.mark.asyncio
async def test_previous_range_rules():
    from datetime import date
    from app.performance import previous_range
    assert previous_range(date(2026, 11, 1), date(2026, 11, 17)) == (date(2026, 10, 1), date(2026, 10, 17))  # MTD vs MTD
    assert previous_range(date(2026, 10, 1), date(2026, 10, 31)) == (date(2026, 9, 1), date(2026, 9, 30))  # bulan penuh
    assert previous_range(date(2026, 3, 1), date(2026, 3, 31)) == (date(2026, 2, 1), date(2026, 2, 28))  # Feb lebih pendek
    assert previous_range(date(2026, 3, 1), date(2026, 3, 30)) == (date(2026, 2, 1), date(2026, 2, 28))  # dibatasi akhir Feb
    assert previous_range(date(2026, 11, 11), date(2026, 11, 17)) == (date(2026, 11, 4), date(2026, 11, 10))  # 7 hari
    assert previous_range(date(2026, 9, 1), date(2026, 11, 30)) == (date(2026, 6, 1), date(2026, 8, 31))  # 3 bulan


@pytest.mark.asyncio
async def test_performance_week_and_month(client):
    from datetime import date as D
    from app.performance import series
    t = D(2026, 11, 17)  # Selasa
    ords = [{"resellerId": "a", "date": "2026-11-16", "amount": 100, "qty": 1},   # Senin minggu ini
            {"resellerId": "b", "date": "2026-11-17", "amount": 300, "qty": 2},   # Selasa minggu ini
            {"resellerId": "a", "date": "2026-11-09", "amount": 200, "qty": 1},   # Senin minggu lalu (to-date)
            {"resellerId": "a", "date": "2026-11-14", "amount": 999, "qty": 9},   # Sabtu minggu lalu (di luar to-date)
            {"resellerId": "c", "date": "2026-10-05", "amount": 500, "qty": 5}]
    ld = lambda x: (x or "")[:10]
    w = series(ords, [], "week", 2, t, ld)
    cur = w[-1]
    assert cur["from"] == "2026-11-16" and cur["partial"] and cur["compareTo"] == "2026-11-10"
    assert cur["revenue"] == 400 and cur["prev"]["revenue"] == 200 and cur["delta"]["revenue"]["pct"] == 100.0
    assert cur["buyers"] == 2 and cur["delta"]["buyers"]["abs"] == 1
    full = w[-2]  # minggu lalu penuh vs minggu sebelumnya penuh (tanpa order -> pct None)
    assert not full["partial"] and full["revenue"] == 1199 and full["delta"]["revenue"]["pct"] is None
    m = series(ords, [], "month", 2, t, ld)
    assert m[-1]["key"] == "2026-11" and m[-1]["compareTo"] == "2026-10-17" and m[-1]["revenue"] == 1599 and m[-1]["prev"]["revenue"] == 500
    assert m[-2]["key"] == "2026-10" and m[-2]["revenue"] == 500 and not m[-2]["partial"]


@pytest.mark.asyncio
async def test_performance_api_and_dashboard_compare(client):
    r = await make_reseller(client)
    await order(client, r["id"], 10, days_ago=0, amount=300000)
    await order(client, r["id"], 10, days_ago=8, amount=100000)
    p = (await client.get("/api/performance?granularity=week&n=4")).json()
    assert len(p["series"]) == 4 and p["series"][-1]["toDate"] == today().isoformat()
    assert sum(s["revenue"] for s in p["series"]) == 400000
    assert p["byPic"][0]["name"] == "CS 1" and p["byProduct"]
    assert (await client.get("/api/performance?granularity=year")).status_code == 422
    d = lambda n: (today() - timedelta(days=n)).isoformat()
    dash = (await client.get(f"/api/dashboard?from={d(6)}&to={d(0)}")).json()
    assert dash["compare"]["from"] == d(13) and dash["compare"]["to"] == d(7)
    assert dash["compare"]["kpi"]["revenue"] == 100000 and dash["compare"]["delta"]["revenue"]["pct"] == 200.0
    assert (await client.get("/api/dashboard")).json()["compare"] is None


@pytest.mark.asyncio
async def test_range_buckets_and_compare():
    from datetime import date as D
    from app.performance import range_buckets, compare_window
    # 5–20 Nov 2026 per minggu: Kam 5–Min 8 (dipotong), 9–15, 16–20 (dipotong)
    b = range_buckets(D(2026, 11, 5), D(2026, 11, 20), "week")
    assert [(x[0].day, x[1].day, x[2]) for x in b] == [(5, 8, True), (9, 15, False), (16, 20, True)]
    m = range_buckets(D(2026, 9, 15), D(2026, 11, 3), "month")
    assert [(x[0].isoformat(), x[1].isoformat(), x[2]) for x in m] == [("2026-09-15", "2026-09-30", True), ("2026-10-01", "2026-10-31", False), ("2026-11-01", "2026-11-03", True)]
    assert len(range_buckets(D(2026, 11, 1), D(2026, 11, 7), "day")) == 7
    assert compare_window(D(2026, 3, 1), D(2026, 3, 31), "month") == (D(2026, 2, 1), D(2026, 2, 28))
    assert compare_window(D(2026, 9, 15), D(2026, 9, 30), "month") == (D(2026, 8, 15), D(2026, 8, 31))
    assert compare_window(D(2026, 11, 9), D(2026, 11, 15), "week") == (D(2026, 11, 2), D(2026, 11, 8))


@pytest.mark.asyncio
async def test_performance_custom_range_api(client):
    r = await make_reseller(client)
    d = lambda n: (today() - timedelta(days=n)).isoformat()
    for n, amt in [(0, 100000), (2, 200000), (9, 50000), (20, 70000)]:
        await order(client, r["id"], 10, days_ago=n, amount=amt)
    res = (await client.get(f"/api/performance?from={d(6)}&to={d(0)}&granularity=day")).json()
    assert len(res["series"]) == 7 and sum(x["revenue"] for x in res["series"]) == 300000
    sm = res["summary"]
    assert sm["revenue"] == 300000 and sm["compareFrom"] == d(13) and sm["compareTo"] == d(7) and sm["prev"]["revenue"] == 50000
    assert sm["delta"]["revenue"]["pct"] == 500.0
    assert sum(x["cur"] for x in res["byPic"]) == 300000 and sum(x["prev"] for x in res["byPic"]) == 50000
    day0 = res["series"][-1]
    assert day0["from"] == d(0) and day0["revenue"] == 100000 and day0["compareFrom"] == d(1)
    wk = (await client.get(f"/api/performance?from={d(27)}&to={d(0)}&granularity=week")).json()
    assert sum(x["revenue"] for x in wk["series"]) == 420000 and wk["series"][0]["from"] == d(27)
    assert (await client.get(f"/api/performance?from={d(200)}&to={d(0)}&granularity=day")).status_code == 422
    assert (await client.get(f"/api/performance?from={d(0)}&to={d(5)}&granularity=day")).status_code == 422
    assert (await client.get(f"/api/performance?from={d(5)}&granularity=day")).status_code == 422


@pytest.mark.asyncio
async def test_orders_date_range(client):
    r = await make_reseller(client)
    ids = {}
    for d in ("2026-10-28", "2026-11-03", "2026-11-09"):
        ids[d] = (await client.post("/api/activities", json={"resellerId": r["id"], "type": "order", "qty": 10, "amount": 238000, "date": d})).json()["activity"]["id"]
    await client.put(f"/api/activities/{ids['2026-11-09']}", json={"status": "completed"})
    # rentang lintas bulan, batas inklusif
    o = (await client.get("/api/orders?from=2026-10-28&to=2026-11-03")).json()
    assert [x["date"] for x in o["orders"]] == ["2026-11-03", "2026-10-28"] or sorted(x["date"] for x in o["orders"]) == ["2026-10-28", "2026-11-03"]
    assert o["totals"]["orders"] == 2 and o["totals"]["revenue"] == sum(x["amount"] for x in o["orders"])
    assert o["counts"] == {"to_ship": 2, "shipping": 0, "completed": 0} and o["backlogOutside"] == 0
    assert o["range"] == {"from": "2026-10-28", "to": "2026-11-03"}
    # satu hari; pesanan belum selesai di luar rentang dilaporkan sebagai backlog
    o = (await client.get("/api/orders?from=2026-11-09&to=2026-11-09")).json()
    assert len(o["orders"]) == 1 and o["counts"]["completed"] == 1 and o["counts"]["to_ship"] == 0 and o["backlogOutside"] == 2
    # rentang + status
    o = (await client.get("/api/orders?from=2026-10-01&to=2026-11-30&status=completed")).json()
    assert len(o["orders"]) == 1 and o["counts"]["to_ship"] == 2
    # tanpa filter = semua periode; month lama tetap jalan; rentang terbalik ditolak
    o = (await client.get("/api/orders")).json()
    assert len(o["orders"]) == 3 and o["backlogOutside"] == 0
    assert len((await client.get("/api/orders?month=2026-10")).json()["orders"]) == 1
    assert (await client.get("/api/orders?from=2026-11-09&to=2026-11-01")).status_code == 422


@pytest.mark.asyncio
async def test_new_resellers_on_dashboard(client):
    from datetime import timedelta
    for n in ("Toko Lama", "Toko Tengah", "Toko Baru"):
        await make_reseller(client, name=n, phone="08" + str(abs(hash(n)))[:9])
    d = (await client.get("/api/dashboard")).json()
    assert d["newResellersTotal"] == 3 and len(d["newResellers"]) == 3
    assert all(x["joinedDate"] == today().isoformat() and x["ordersCount"] == 0 for x in d["newResellers"])
    rid = d["newResellers"][0]["id"]
    await client.post("/api/activities", json={"resellerId": rid, "type": "order", "qty": 10, "amount": 238000, "date": today().isoformat()})
    d = (await client.get(f"/api/dashboard?from={today().isoformat()}&to={today().isoformat()}")).json()
    assert d["newResellersTotal"] == 3 == d["kpi"]["newInPeriod"]
    assert next(x for x in d["newResellers"] if x["id"] == rid)["ordersCount"] == 1
    y = (today() - timedelta(days=1)).isoformat()
    d = (await client.get(f"/api/dashboard?from={y}&to={y}")).json()
    assert d["newResellers"] == [] and d["newResellersTotal"] == 0
    assert (await client.get("/api/resellers")).json()[0]["joinedDate"] == today().isoformat()


@pytest.mark.asyncio
async def test_joined_date_never_after_first_order(client):
    from datetime import timedelta
    r = await make_reseller(client)
    old = (today() - timedelta(days=20)).isoformat()
    mid = (today() - timedelta(days=5)).isoformat()
    await client.post("/api/activities", json={"resellerId": r["id"], "type": "order", "qty": 10, "amount": 238000, "date": mid})
    a = (await client.post("/api/activities", json={"resellerId": r["id"], "type": "order", "qty": 10, "amount": 238000, "date": old})).json()["activity"]
    row = (await client.get(f"/api/resellers/{r['id']}")).json()
    row = row.get("reseller", row)
    assert row["joinedDate"] == old and row["lastOrderDate"] == mid and row["joinedDate"] <= row["lastOrderDate"]
    d = (await client.get(f"/api/dashboard?from={today().isoformat()}&to={today().isoformat()}")).json()
    assert d["kpi"]["newInPeriod"] == 0 and d["newResellers"] == []
    d = (await client.get(f"/api/dashboard?from={old}&to={old}")).json()
    assert d["kpi"]["newInPeriod"] == 1 and d["newResellers"][0]["joinedDate"] == old
    # pesanan lama dihapus → tanggal daftar menyesuaikan
    await client.delete(f"/api/activities/{a['id']}")
    row = (await client.get(f"/api/resellers/{r['id']}")).json(); row = row.get("reseller", row)
    assert row["joinedDate"] == mid


@pytest.mark.asyncio
async def test_invoice_bank_and_issuer(client):
    r = await make_reseller(client)
    a = (await client.post("/api/activities", json={"resellerId": r["id"], "type": "order", "qty": 10, "amount": 238000, "date": today().isoformat()})).json()["activity"]
    c = (await client.get(f"/api/activities/{a['id']}")).json()["company"]
    assert c["bank"] == "BCA 7773067688 an. PT. Citarasa Kuliner Indonesia" and c["invoiceBy"] == "Muhammad Ilham - Channel Development"
    # bisa diganti di Pengaturan; dikosongkan = kembali ke bawaan
    st = (await client.get("/api/settings")).json()
    st["company"] = {**st["company"], "invoiceBy": "Budi - Finance", "bank": ""}
    assert (await client.put("/api/settings", json=st)).status_code == 200
    c = (await client.get(f"/api/activities/{a['id']}")).json()["company"]
    assert c["invoiceBy"] == "Budi - Finance" and c["bank"].startswith("BCA 7773067688")


@pytest.mark.asyncio
async def test_feedback_manual_crud_and_summary(client):
    r = await make_reseller(client)
    t = today().isoformat()
    res = await client.post("/api/feedback", json={"resellerId": r["id"], "date": t, "category": "Kemasan", "rating": 4, "text": " Kemasan bagus ", "source": "WhatsApp"})
    assert res.status_code == 200, res.text
    f = res.json()
    assert f["resellerName"] == "Toko A" and f["text"] == "Kemasan bagus" and f["status"] == "new"
    f2 = (await client.post("/api/feedback", json={"resellerName": "Warung Lepas", "date": t, "category": "Harga", "rating": 1, "text": "Mahal"})).json()
    # validasi
    assert (await client.post("/api/feedback", json={"resellerId": r["id"], "text": ""})).status_code == 422
    assert (await client.post("/api/feedback", json={"text": "tanpa nama"})).status_code == 422
    assert (await client.post("/api/feedback", json={"resellerName": "X", "text": "y", "rating": 6})).status_code == 422
    assert (await client.post("/api/feedback", json={"resellerName": "X", "text": "y", "date": "2999-01-01"})).status_code == 422
    assert (await client.post("/api/feedback", json={"resellerId": "tidakada", "text": "y"})).status_code == 404
    d = (await client.get("/api/feedback")).json()
    s = d["summary"]
    assert s["total"] == 2 and s["avgRating"] == 2.5 and s["low"] == 1 and s["high"] == 1 and s["open"] == 2
    assert {c["category"]: c["count"] for c in s["byCategory"]} == {"Kemasan": 1, "Harga": 1}
    assert next(x for x in d["feedback"] if x["id"] == f["id"])["linked"] is True
    # filter kategori tidak mengubah ringkasan
    d = (await client.get("/api/feedback?category=Harga")).json()
    assert len(d["feedback"]) == 1 and d["summary"]["total"] == 2
    # ubah status + tindak lanjut
    up = await client.put(f"/api/feedback/{f['id']}", json={**f, "status": "done", "followUp": "Sudah dijawab"})
    assert up.status_code == 200 and up.json()["status"] == "done"
    assert (await client.get("/api/feedback?status=done")).json()["summary"]["open"] == 1
    # rentang tanggal
    assert (await client.get("/api/feedback?from=2020-01-01&to=2020-01-31")).json()["summary"]["total"] == 0
    # reseller dihapus → feedback tetap ada, tautan lepas
    await client.delete(f"/api/resellers/{r['id']}")
    row = next(x for x in (await client.get("/api/feedback")).json()["feedback"] if x["id"] == f["id"])
    assert row["linked"] is False and row["resellerName"] == "Toko A"
    assert (await client.delete(f"/api/feedback/{f2['id']}")).status_code == 200
    assert (await client.delete(f"/api/feedback/{f2['id']}")).status_code == 404


@pytest.mark.asyncio
async def test_feedback_import(client):
    r = await make_reseller(client, name="Toko Impor", phone="0812-3456-7890")
    rows = [
        {"Tanggal": "25/11/2026", "Nama Toko": "nama lain", "No. WA": "+62 812 3456 7890", "Topik": "rasa", "Skor": "5", "Saran": "Enak sekali"},
        {"tgl": "2026-11-26", "reseller": "toko impor", "komentar": "Cocok lewat nama", "status": "Selesai"},
        {"Tanggal": "", "Reseller": "Warung Baru", "Feedback": "Tanpa tanggal = hari ini", "Rating": "4,6"},
        {"Tanggal": "31/02/2026", "Reseller": "A", "Feedback": "tanggal salah"},
        {"Tanggal": "2026-11-20", "Reseller": "B", "Feedback": "rating salah", "Rating": "7"},
        {"Tanggal": "2026-11-20", "Reseller": "C", "Feedback": ""},
        {"Tanggal": "2026-11-20", "Feedback": "tanpa nama"},
        {"Tanggal": "", "Reseller": "", "Feedback": ""},
    ]
    dry = (await client.post("/api/feedback/import?dry=true", json={"rows": rows})).json()
    assert dry["valid"] == 3 and dry["matched"] == 2 and dry["errorCount"] == 4 and dry["created"] == 0
    assert [e["row"] for e in dry["errors"]] == [5, 6, 7, 8]
    assert (await client.get("/api/feedback")).json()["summary"]["total"] == 0
    res = (await client.post("/api/feedback/import", json={"rows": rows})).json()
    assert res["created"] == 3
    fb = (await client.get("/api/feedback")).json()["feedback"]
    by_text = {f["text"]: f for f in fb}
    a = by_text["Enak sekali"]
    assert a["resellerId"] == r["id"] and a["resellerName"] == "Toko Impor" and a["date"] == "2026-11-25" and a["rating"] == 5 and a["category"] == "Produk / Rasa"
    assert by_text["Cocok lewat nama"]["linked"] and by_text["Cocok lewat nama"]["status"] == "done"
    w = by_text["Tanpa tanggal = hari ini"]
    assert w["date"] == today().isoformat() and w["rating"] == 5 and not w["linked"] and w["source"] == "Impor file"
    # impor ulang file yang sama tidak membuat data dobel
    again = (await client.post("/api/feedback/import", json={"rows": rows})).json()
    assert again["created"] == 0 and again["skipped"] == 3
    assert (await client.post("/api/feedback/import", json={"rows": []})).status_code == 422
    assert (await client.post("/api/feedback/import", json={"rows": [{"Reseller": "x", "Feedback": "y"}] * 1001})).status_code == 422


@pytest.mark.asyncio
async def test_feedback_roles(client):
    await client.post("/api/users", json={"email": "gd7@citarasakuliner.com", "name": "GD7", "role": "gudang", "password": "gd123456"})
    await client.post("/api/users", json={"email": "cs7@citarasakuliner.com", "name": "CS7", "role": "cs", "password": "cs123456"})
    tok = lambda e, p: client.post("/api/auth/login", json={"email": e, "password": p})
    g = {"Authorization": "Bearer " + (await tok("gd7@citarasakuliner.com", "gd123456")).json()["token"]}
    c = {"Authorization": "Bearer " + (await tok("cs7@citarasakuliner.com", "cs123456")).json()["token"]}
    body = {"resellerName": "Toko Z", "text": "Bagus"}
    assert (await client.post("/api/feedback", json=body, headers=g)).status_code == 403
    assert (await client.post("/api/feedback/import", json={"rows": [{"Reseller": "x", "Feedback": "y"}]}, headers=g)).status_code == 403
    f = (await client.post("/api/feedback", json=body, headers=c)).json()
    assert f["by"] == "CS7"
    assert (await client.get("/api/feedback", headers=g)).status_code == 200
    assert (await client.delete(f"/api/feedback/{f['id']}", headers=c)).status_code == 403


@pytest.mark.asyncio
async def test_meeting_notes(client):
    q = "from=2026-11-01&to=2026-11-30"
    assert (await client.get("/api/meeting-notes?" + q)).json()["highlights"] == ""
    res = await client.put("/api/meeting-notes?" + q, json={"highlights": " Revenue naik ", "issues": "Stok BBQ", "decisions": "Tambah produksi"})
    assert res.status_code == 200 and res.json()["highlights"] == "Revenue naik" and res.json()["updatedBy"]
    n = (await client.get("/api/meeting-notes?" + q)).json()
    assert n["issues"] == "Stok BBQ" and n["decisions"] == "Tambah produksi" and n["updatedAt"]
    # catatan terpisah per periode
    assert (await client.get("/api/meeting-notes?from=2026-10-01&to=2026-10-31")).json()["issues"] == ""
    assert (await client.get("/api/meeting-notes?from=2026-11-30&to=2026-11-01")).status_code == 422
    assert (await client.get("/api/meeting-notes")).status_code == 422
    # viewer/gudang hanya membaca
    await client.post("/api/users", json={"email": "vw8@citarasakuliner.com", "name": "VW8", "role": "viewer", "password": "vw123456"})
    h = {"Authorization": "Bearer " + (await client.post("/api/auth/login", json={"email": "vw8@citarasakuliner.com", "password": "vw123456"})).json()["token"]}
    assert (await client.get("/api/meeting-notes?" + q, headers=h)).json()["highlights"] == "Revenue naik"
    assert (await client.put("/api/meeting-notes?" + q, json={"highlights": "x"}, headers=h)).status_code == 403


async def test_public_direksi_standar(client, monkeypatch):
    """Endpoint bentuk standar untuk report.crkgroup.app: tertutup tanpa env kunci, angka sama dengan Performa dan Dashboard."""
    assert (await client.get("/api/public-metrics/direksi", headers={"X-API-Key": "apa-saja"})).status_code == 401   # env belum diisi
    monkeypatch.setenv("REPORT_HUB_API_KEY", "hubkey")
    assert (await client.get("/api/public-metrics/direksi")).status_code == 401
    assert (await client.get("/api/public-metrics/direksi", headers={"X-API-Key": "salah"})).status_code == 401
    H = {"X-API-Key": "hubkey"}
    assert (await client.get("/api/public-metrics/direksi?month=2026-13", headers=H)).status_code == 422
    r1 = await make_reseller(client)
    t = today()
    first = t.replace(day=1).isoformat()
    last_day = (t.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1)
    await client.put(f"/api/meeting-notes?from={first}&to={last_day.isoformat()}", json={"highlights": "Revenue naik", "issues": "", "decisions": "Tambah produksi"})
    r = await client.get("/api/public-metrics/direksi", headers=H)
    assert r.status_code == 200, r.text
    j = r.json()
    m = {x["key"]: x for x in j["metrics"]}
    assert j["app"] == "reseller" and j["granularity"] == "month" and j["period"] == {"from": first, "to": t.isoformat(), "running": True}
    assert {"key", "label", "unit", "agg", "better", "value", "prev", "target", "partial", "note"} <= set(j["metrics"][0])
    perf = (await client.get(f"/api/performance?granularity=day&from={first}&to={t.isoformat()}")).json()["summary"]
    dash = (await client.get(f"/api/dashboard?from={first}&to={t.isoformat()}")).json()["kpi"]
    for k in ("revenue", "packs", "orders", "buyers", "newResellers"):
        assert m[k]["value"] == perf[k] and m[k]["prev"] == perf["prev"][k], k          # tidak ada rumus sendiri
    assert m["totalResellers"]["value"] == dash["total"] >= 1 and m["openComplaints"]["value"] == dash["openComplaints"]
    assert m["revenue"]["partial"] is True and m["aov"]["partial"] is False
    assert j["notes"]["highlights"] == "Revenue naik" and j["notes"]["decisions"] == "Tambah produksi"
    assert all(a["level"] in ("bad", "warn") and a["title"] for a in j["attention"])
    assert "phone" not in r.text and "0812" not in r.text                               # tanpa nomor kontak
    # angka per hari: jumlah semua hari bulan ini = angka bulan berjalan
    assert (await client.get("/api/public-metrics/direksi?day=10-12-2026", headers=H)).status_code == 422
    tot = {"revenue": 0, "packs": 0, "orders": 0, "newResellers": 0}
    for i in range(t.day):
        dj = (await client.get(f"/api/public-metrics/direksi?day={(t - timedelta(days=i)).isoformat()}", headers=H)).json()
        assert dj["granularity"] == "day" and dj["attention"] == [] and len(dj["metrics"]) == 4
        for x in dj["metrics"]:
            tot[x["key"]] += x["value"]
    assert tot == {k: m[k]["value"] for k in tot} and tot["newResellers"] >= 1
    old = (await client.get("/api/public-metrics/direksi?month=2025-01", headers=H)).json()
    mo = {x["key"]: x for x in old["metrics"]}
    assert old["period"] == {"from": "2025-01-01", "to": "2025-01-31", "running": False} and mo["totalResellers"]["value"] is None and old["attention"] == []


# ---------------- Audit 23 Des 2026 ----------------
@pytest.mark.asyncio
async def test_audit_input_guards(client):
    t = today().isoformat()
    # nama reseller hanya spasi
    assert (await client.post("/api/resellers", json={"name": "   "})).status_code == 422
    assert (await client.post("/api/resellers", json={"name": "Toko", "notes": "x" * 5001})).status_code == 422
    r = await make_reseller(client)
    base = {"resellerId": r["id"], "type": "order"}
    # pesanan tanpa rincian: angka tidak wajar ditolak
    assert (await client.post("/api/activities", json={**base, "qty": 10**9, "amount": 1})).status_code == 422
    assert (await client.post("/api/activities", json={**base, "qty": 5, "amount": -1})).status_code == 422
    # pesanan langsung Completed → tanggal diterima terisi hari ini
    a = (await client.post("/api/activities", json={**base, "qty": 5, "amount": 100000, "status": "completed"})).json()["activity"]
    assert a["receivedDate"] == t
    # bukan Completed → tanggal diterima tidak disimpan
    b = (await client.post("/api/activities", json={**base, "qty": 5, "amount": 100000, "status": "shipping", "receivedDate": t})).json()["activity"]
    assert b["receivedDate"] == ""
    # tanggal diterima sebelum tanggal pesanan
    assert (await client.post("/api/activities", json={**base, "qty": 5, "amount": 1, "status": "completed", "receivedDate": "2020-01-01"})).status_code == 422
    assert (await client.put(f"/api/activities/{a['id']}", json={"status": "completed", "receivedDate": "2020-01-01"})).status_code == 422
    assert (await client.put(f"/api/activities/{a['id']}", json={"receivedDate": t})).status_code == 200


@pytest.mark.asyncio
async def test_audit_cms_and_settings_guards(client):
    cms = (await client.get("/api/cms")).json(); cms.pop("_id", None)
    assert (await client.put("/api/cms", json={**cms, "tiers": [{"name": "Bronze", "minPacks": 10}, {"name": " bronze ", "minPacks": 30}]})).status_code == 422
    assert (await client.put("/api/cms", json={**cms, "tiers": [{"name": "Bronze", "minPacks": -5}]})).status_code == 422
    assert (await client.put("/api/cms", json=cms)).status_code == 200
    st = (await client.get("/api/settings")).json(); st.pop("_id", None)
    for k in ("pic", "channel", "area"):
        res = await client.put("/api/settings", json={**st, k: []})
        assert res.status_code == 422 and "minimal berisi satu" in res.json()["detail"]
    assert (await client.put("/api/settings", json={**st, "pic": ["A", " A ", "B"]})).json()["pic"] == ["A", "B"]
    assert (await client.post("/api/admin/seed")).status_code == 200


@pytest.mark.asyncio
async def test_audit_delete_reseller_removes_proofs(client):
    from app.db import get_db
    png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
    r = await make_reseller(client)
    o = (await client.post("/api/activities", json={"resellerId": r["id"], "type": "order", "qty": 5, "amount": 100000})).json()["activity"]["id"]
    for kind in ("payment", "shipping"):
        assert (await client.post(f"/api/activities/{o}/proof?kind={kind}", json={"name": "a.png", "mime": "image/png", "data": png})).status_code == 200
    assert await get_db().proofs.count_documents({}) == 2
    assert (await client.delete(f"/api/resellers/{r['id']}")).status_code == 200
    assert await get_db().proofs.count_documents({}) == 0
    assert (await client.delete(f"/api/resellers/{r['id']}")).status_code == 404


@pytest.mark.asyncio
async def test_audit_login_rate_limit(client):
    from app import routes
    routes._login_fails.clear()
    await client.post("/api/users", json={"email": "rl@citarasakuliner.com", "name": "RL", "role": "cs", "password": "benar12345"})
    bad = {"email": "rl@citarasakuliner.com", "password": "salah"}
    codes = [(await client.post("/api/auth/login", json=bad)).status_code for _ in range(10)]
    assert codes[:8] == [401] * 8 and codes[8:] == [429, 429]
    # selama diblokir, kata sandi benar pun ditolak; akun lain tidak terdampak
    assert (await client.post("/api/auth/login", json={**bad, "password": "benar12345"})).status_code == 429
    assert (await client.post("/api/auth/login", json={"email": "admin@crk.local", "password": "admin123"})).status_code == 200
    # jendela lewat → bisa masuk lagi, dan login sukses menghapus hitungan
    k = next(iter(routes._login_fails)); routes._login_fails[k] = [x - 601 for x in routes._login_fails[k]]
    assert (await client.post("/api/auth/login", json={**bad, "password": "benar12345"})).status_code == 200
    assert not routes._login_fails
    for _ in range(7):
        await client.post("/api/auth/login", json=bad)
    assert (await client.post("/api/auth/login", json={**bad, "password": "benar12345"})).status_code == 200


@pytest.mark.asyncio
async def test_audit_notif_link_labels_csv(client):
    assert (await client.post("/api/crk/announcements", json={"title": "Tes tautan", "body": "isi pengumuman", "link": "//evil.com"})).status_code == 422
    assert (await client.post("/api/crk/announcements", json={"title": "Tes tautan", "body": "isi pengumuman", "link": "/pesanan"})).status_code == 201
    labels = (await client.get("/api/crk/config")).json()["page_labels"]
    for path in ("/pesanan", "/followup", "/cms", "/feedback", "/meeting", "/reseller", "/pipeline", "/performa", "/pengaturan"):
        assert path in labels, path
    from app import routes
    routes._login_fails.clear()
    await client.post("/api/auth/login", json={"email": '=HYPERLINK("http://x","y")@a', "password": "x"})
    csv_text = (await client.get("/api/crk/activity.csv")).text
    assert "'=hyperlink" in csv_text and ",=hyperlink" not in csv_text


# ---------------- Pengaman harga & data (23 Des 2026) ----------------
async def _as(client, role):
    email = f"{role}pg@citarasakuliner.com"
    await client.post("/api/users", json={"email": email, "name": role.upper() + " PG", "role": role, "password": "pass123456"})
    tok = (await client.post("/api/auth/login", json={"email": email, "password": "pass123456"})).json()["token"]
    return {"Authorization": "Bearer " + tok}


@pytest.mark.asyncio
async def test_price_guard(client):
    cs, crm = await _as(client, "cs"), await _as(client, "crm")
    r = await make_reseller(client)
    line = lambda qty=100, price=23800: [{"product": "Mozza Balado", "qty": qty, "price": price}]
    base = {"resellerId": r["id"], "type": "order"}
    assert (await client.get("/api/settings")).json()["maxDiscountPct"] == 2
    # harga katalog & potongan tepat 2% → CS boleh
    a = await client.post("/api/activities", json={**base, "items": line()}, headers=cs)
    assert a.status_code == 200 and a.json()["activity"]["specialPrice"] is None
    ok2 = await client.post("/api/activities", json={**base, "items": line(), "discount": 47600}, headers=cs)  # 2% dari 2.380.000
    assert ok2.status_code == 200 and ok2.json()["activity"]["specialPrice"] is None
    # sedikit di atas 2% lewat kolom Diskon, atau harga per pack diturunkan, atau Rp0 → CS ditolak
    for body in ({"items": line(), "discount": 47700}, {"items": line(price=23000)}, {"items": line(price=0)},
                 {"items": line(price=23300), "discount": 1}):
        res = await client.post("/api/activities", json={**base, **body}, headers=cs)
        assert res.status_code == 403 and "Admin atau CRM" in res.json()["detail"], res.text
    # CS tidak boleh mengakali lewat pesanan tanpa rincian produk
    assert (await client.post("/api/activities", json={**base, "qty": 100, "amount": 1}, headers=cs)).status_code == 422
    # harga di atas katalog bukan potongan
    assert (await client.post("/api/activities", json={**base, "items": line(price=25000)}, headers=cs)).status_code == 200
    n_before = (await client.get("/api/orders")).json()["totals"]["orders"]
    # CRM/Admin: wajib alasan
    res = await client.post("/api/activities", json={**base, "items": line(price=20000)}, headers=crm)
    assert res.status_code == 422 and "alasan" in res.json()["detail"]
    assert (await client.get("/api/orders")).json()["totals"]["orders"] == n_before  # tidak ada pesanan / invoice terbuat
    res = await client.post("/api/activities", json={**base, "items": line(price=20000), "priceReason": "Tier 2, disetujui Pak Handry"}, headers=crm)
    sp = res.json()["activity"]["specialPrice"]
    assert res.status_code == 200 and sp["pct"] == 15.97 and sp["by"] == "CRM PG" and sp["reason"].startswith("Tier 2") and sp["catalogTotal"] == 2380000
    oid = res.json()["activity"]["id"]
    # CS mengubah pesanan biasa jadi berdiskon besar → ditolak; pesanan tidak berubah
    plain = a.json()["activity"]["id"]
    assert (await client.put(f"/api/activities/{plain}", json={"discount": 500000}, headers=cs)).status_code == 403
    assert (await client.get(f"/api/activities/{plain}")).json()["activity"]["discount"] == 0
    # CS masih boleh mengubah catatan pesanan harga khusus (harga tidak disentuh)
    assert (await client.put(f"/api/activities/{oid}", json={"note": "kirim sore"}, headers=cs)).status_code == 200
    assert (await client.get(f"/api/activities/{oid}")).json()["activity"]["specialPrice"]["pct"] == 15.97
    # Admin mengembalikan ke harga katalog → tanda harga khusus hilang
    back = (await client.put(f"/api/activities/{oid}", json={"items": line()})).json()
    assert back["specialPrice"] is None
    # batas bisa diubah Admin di Pengaturan
    st = (await client.get("/api/settings")).json(); st.pop("_id", None)
    assert (await client.put("/api/settings", json={**st, "maxDiscountPct": 10})).json()["maxDiscountPct"] == 10
    assert (await client.post("/api/activities", json={**base, "items": line(), "discount": 238000}, headers=cs)).status_code == 200
    assert (await client.post("/api/activities", json={**base, "items": line(), "discount": 238100}, headers=cs)).status_code == 403
    assert (await client.put("/api/settings", json={**st, "maxDiscountPct": 101})).status_code == 422
    # daftar pesanan memuat tanda harga khusus
    rows = (await client.get("/api/orders")).json()["orders"]
    assert all("specialPrice" in o for o in rows if o.get("items"))


@pytest.mark.asyncio
async def test_seed_only_when_empty_and_wipe_protected(client, monkeypatch):
    monkeypatch.delenv("ALLOW_DEMO_DATA", raising=False)
    assert (await client.get("/api/meta")).json()["canSeed"] is True
    assert (await client.post("/api/admin/seed")).status_code == 200          # aplikasi kosong → boleh
    assert (await client.get("/api/meta")).json()["canSeed"] is False
    n = len((await client.get("/api/resellers")).json())
    res = await client.post("/api/admin/seed")
    assert res.status_code == 409 and "masih kosong" in res.json()["detail"]   # sudah ada data → ditolak
    assert len((await client.get("/api/resellers")).json()) == n
    # hapus semua: wajib frasa + kata sandi Admin
    assert (await client.post("/api/admin/wipe", json={})).status_code == 422
    assert (await client.post("/api/admin/wipe", json={"confirm": "HAPUS SEMUA", "password": "salah"})).status_code == 403
    assert (await client.post("/api/admin/wipe", json={"confirm": "hapus", "password": "admin123"})).status_code == 422
    assert len((await client.get("/api/resellers")).json()) == n
    res = await client.post("/api/admin/wipe", json={"confirm": "hapus semua", "password": "admin123"})
    assert res.status_code == 200 and res.json()["deleted"]["reseller"] == n
    assert (await client.get("/api/resellers")).json() == [] and (await client.get("/api/meta")).json()["canSeed"] is True
    from app.db import get_db
    log = await get_db().config.find_one({"_id": "wipe-log"})
    assert log["entries"][0]["by"] == "Admin CRK" and log["entries"][0]["reseller"] == n
