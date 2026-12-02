from datetime import date
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.goods_receipt import GoodsReceiptItemCreate


class PhotoQuantity(BaseModel):
    model_config = ConfigDict(extra="forbid")

    delivery_date: str | None
    quantity: str | None


class PhotoLine(BaseModel):
    model_config = ConfigDict(extra="forbid")

    page: int
    description: str | None
    item_code: str | None
    unit: str | None
    unit_cost: str | None
    line_total: str | None
    quantities: list[PhotoQuantity]


class PhotoExtraction(BaseModel):
    model_config = ConfigDict(extra="forbid")

    supplier_name: str | None
    invoice_number: str | None
    invoice_date: str | None
    invoice_total: str | None
    purchase_order_number: str | None
    delivery_note_number: str | None
    lines: list[PhotoLine]
    warnings: list[str]


class ReviewedItem(GoodsReceiptItemCreate):
    product_id: int = Field(gt=0)
    quantity: Decimal = Field(gt=0, max_digits=12, decimal_places=2)
    unit_cost: Decimal = Field(gt=0, max_digits=18, decimal_places=4)


class ReviewedDelivery(BaseModel):
    date: date
    items: list[ReviewedItem] = Field(min_length=1, max_length=350)


class SaveReceivingPhotoImport(BaseModel):
    supplier_id: int = Field(gt=0)
    business_unit_id: int = Field(gt=0)
    department_id: int = Field(gt=0)
    location_id: int = Field(gt=0)
    warehouse_id: int | None = Field(default=None, gt=0)
    invoice_number: str | None = Field(default=None, max_length=100)
    invoice_date: date | None = None
    invoice_total: Decimal | None = Field(default=None, gt=0, max_digits=18, decimal_places=2)
    purchase_order_number: str | None = Field(default=None, max_length=100)
    delivery_note_number: str | None = Field(default=None, max_length=100)
    deliveries: list[ReviewedDelivery] = Field(min_length=1, max_length=12)
