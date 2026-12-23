from datetime import date
from typing import Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator

from .config import ROLES, TZ
from datetime import datetime
from zoneinfo import ZoneInfo


def _today() -> date:
    return datetime.now(ZoneInfo(TZ)).date()
from .defaults import ORDER_STATUS_IDS, STAGE_IDS

Role = Literal["admin", "crm", "cs", "gudang", "viewer"]
ActivityType = Literal["order", "followup", "complaint", "education"]  # "stage" hanya dibuat sistem


# ---------- Auth / Users ----------
class LoginIn(BaseModel):
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+$")
    password: str


class UserOut(BaseModel):
    id: str
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+$")
    name: str
    role: Role
    active: bool = True


class RegisterIn(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+$")
    password: str = Field(min_length=8, max_length=128)


class ApproveIn(BaseModel):
    role: Role = "cs"


class UserIn(BaseModel):
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+$")
    name: str = Field(min_length=1, max_length=80)
    role: Role = "cs"
    password: Optional[str] = Field(default=None, min_length=6)
    active: bool = True

    @field_validator("role")
    @classmethod
    def _role(cls, v: str) -> str:
        if v not in ROLES:
            raise ValueError("Role tidak dikenal")
        return v


class ChangePasswordIn(BaseModel):
    password: str = Field(min_length=6)


# ---------- Reseller ----------
class ResellerIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    phone: str = Field(default="", max_length=30)
    area: str = Field(default="", max_length=80)
    channel: str = Field(default="", max_length=80)
    pic: str = Field(default="", max_length=80)
    stage: str = "lead"
    tierManual: str = Field(default="", max_length=60)
    address: str = Field(default="", max_length=1000)
    nextFollowUp: str = ""  # yyyy-mm-dd atau ""
    notes: str = Field(default="", max_length=5000)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("Nama reseller wajib diisi")
        return v

    @field_validator("stage")
    @classmethod
    def _stage(cls, v: str) -> str:
        if v not in STAGE_IDS:
            raise ValueError("Tahap tidak dikenal")
        return v

    @field_validator("nextFollowUp")
    @classmethod
    def _fu(cls, v: str) -> str:
        if v:
            date.fromisoformat(v)
        return v


class StageIn(BaseModel):
    stage: str

    @field_validator("stage")
    @classmethod
    def _stage(cls, v: str) -> str:
        if v not in STAGE_IDS:
            raise ValueError("Tahap tidak dikenal")
        return v


# ---------- Activity ----------
class OrderItem(BaseModel):
    product: str = Field(min_length=1, max_length=80)
    qty: int = Field(ge=1, le=100000)
    price: int = Field(ge=0, le=100_000_000)


class ActivityIn(BaseModel):
    resellerId: str
    type: ActivityType
    date: str = ""  # yyyy-mm-dd, default hari ini
    qty: int = Field(default=0, ge=0, le=1_000_000)
    amount: int = Field(default=0, ge=0, le=100_000_000_000)
    note: str = Field(default="", max_length=5000)
    nextFollowUp: str = ""  # hanya untuk followup
    receivedDate: str = ""  # hanya untuk order
    items: list[OrderItem] = []  # hanya untuk order; bila diisi, qty & amount dihitung server
    discount: int = Field(default=0, ge=0, le=1_000_000_000)  # potongan harga (Rp), mengurangi revenue
    shippingFee: int = Field(default=0, ge=0, le=1_000_000_000)  # ongkir (Rp), ditagih ke reseller, bukan revenue
    status: str = ""  # hanya untuk order: to_ship | shipping | completed
    priceReason: str = Field(default="", max_length=500)  # alasan harga khusus (wajib bila potongan melebihi batas)

    @field_validator("status")
    @classmethod
    def _status(cls, v: str) -> str:
        if v and v not in ORDER_STATUS_IDS:
            raise ValueError("Status pesanan tidak dikenal")
        return v

    @field_validator("nextFollowUp")
    @classmethod
    def _fu(cls, v: str) -> str:
        if v:
            date.fromisoformat(v)
        return v

    @field_validator("date", "receivedDate")
    @classmethod
    def _d(cls, v: str) -> str:
        if v and date.fromisoformat(v) > _today():
            raise ValueError("Tanggal tidak boleh di masa depan")
        return v


class OrderUpdateIn(BaseModel):
    """Perubahan pesanan setelah dibuat. Role gudang hanya boleh status & receivedDate."""
    status: Optional[str] = None
    receivedDate: Optional[str] = None
    date: Optional[str] = None
    qty: Optional[int] = Field(default=None, ge=0, le=1_000_000)
    amount: Optional[int] = Field(default=None, ge=0, le=100_000_000_000)
    note: Optional[str] = Field(default=None, max_length=5000)
    items: Optional[list[OrderItem]] = None
    discount: Optional[int] = Field(default=None, ge=0, le=1_000_000_000)
    shippingFee: Optional[int] = Field(default=None, ge=0, le=1_000_000_000)
    priceReason: Optional[str] = Field(default=None, max_length=500)

    @field_validator("status")
    @classmethod
    def _status(cls, v):
        if v is not None and v not in ORDER_STATUS_IDS:
            raise ValueError("Status pesanan tidak dikenal")
        return v

    @field_validator("date", "receivedDate")
    @classmethod
    def _d(cls, v):
        if v and date.fromisoformat(v) > _today():
            raise ValueError("Tanggal tidak boleh di masa depan")
        return v


# ---------- CMS / Settings ----------
class Tier(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    minPacks: int = Field(default=0, ge=0, le=10_000_000)
    benefit: str = ""


class Education(BaseModel):
    title: str = Field(min_length=1)
    link: str = ""
    description: str = ""


class Template(BaseModel):
    name: str = Field(min_length=1)
    body: str = ""


class Product(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    price: int = Field(ge=0)


class CmsIn(BaseModel):
    tiers: list[Tier]
    products: list[Product] = []
    education: list[Education] = []
    templates: list[Template] = []
    benefit: str = ""
    terms: str = ""
    support: str = ""
    minFirstOrder: int = 0
    minRepeatOrder: int = 0
    pricePerPack: int = 0


class CompanyIn(BaseModel):
    name: str = ""
    address: str = ""
    phone: str = ""
    email: str = ""
    bank: str = ""
    invoiceBy: str = ""
    invoiceNote: str = ""


class ListsIn(BaseModel):
    """Daftar yang boleh diubah CS/CRM: PIC, channel, area."""
    pic: list[str]
    channel: list[str]
    area: list[str]


class WipeIn(BaseModel):
    password: str = ""
    confirm: str = ""


class ProofIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    mime: str
    data: str  # base64


class SettingsIn(BaseModel):
    pic: list[str]
    channel: list[str]
    area: list[str]
    pasifDays: int = Field(default=30, ge=1)
    churnDays: int = Field(default=90, ge=1)
    followUpDays: int = Field(default=14, ge=0)
    maxDiscountPct: float = Field(default=2, ge=0, le=100)
    company: CompanyIn = CompanyIn()
    emailDomains: list[str] = ["citarasakuliner"]

    @model_validator(mode="after")
    def _order(self):
        if self.pasifDays >= self.churnDays:
            raise ValueError("Hari pasif harus lebih kecil dari hari churn")
        return self
