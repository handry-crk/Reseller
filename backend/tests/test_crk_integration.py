"""Integrasi Yang baru + Log aktivitas di Reseller Hub."""
import os

os.environ["ALLOW_DEFAULT_SECRET"] = "1"

from httpx import ASGITransport, AsyncClient  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

from app import db as dbmod  # noqa: E402
from app.main import app, ensure_admin  # noqa: E402


async def test_login_logged_and_access():
    dbmod.set_db(AsyncMongoMockClient()["crk"])
    await ensure_admin()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        assert (await c.post("/api/auth/login", json={"email": "admin@crk.local", "password": "salah"})).status_code == 401
        assert (await c.post("/api/auth/login", json={"email": "x@y.id", "password": "salah"})).status_code == 401
        r = await c.post("/api/auth/login", json={"email": "admin@crk.local", "password": "admin123"})
        h = {"Authorization": "Bearer " + r.json()["token"]}
        rows = (await c.get("/api/crk/activity", headers=h)).json()
        kinds = [(r["kind"], r["detail"]) for r in rows]
        assert ("masuk", "") in kinds and ("gagal masuk", "Kata sandi salah") in kinds and ("gagal masuk", "Email tidak dikenal") in kinds
        assert "ip" in rows[0]
        u = (await c.get("/api/crk/updates", headers=h)).json()
        from app.crk_setup import UPDATES
        assert u["unread"] == len(UPDATES) and u["popup"]  # semua entri "Yang baru" belum dibaca saat login pertama
        assert (await c.get("/api/crk/activity")).status_code == 401
