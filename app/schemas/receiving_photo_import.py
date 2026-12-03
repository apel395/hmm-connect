from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.goods_receipt import GoodsReceiptItemCreate


MAX_PHOTO_BYTES = 4 * 1024 * 1024
MAX_DOCUMENT_PHOTOS = 12
MAX_DOCUMENT_PHOTO_BYTES = 24 * 1024 * 1024


class UploadPhotoPage(BaseModel):
    checksum: str = Field(pattern=r"^[0-9a-f]{64}$")
    size: int = Field(gt=0, le=MAX_PHOTO_BYTES)


class StartPhotoUpload(BaseModel):
    pages: list[UploadPhotoPage] = Field(min_length=1, max_length=MAX_DOCUMENT_PHOTOS)

    @model_validator(mode="after")
    def validate_document(self):
        if sum(page.size for page in self.pages) > MAX_DOCUMENT_PHOTO_BYTES:
            raise ValueError("Upload at most 24 MB across all pages")
        if len({page.checksum for page in self.pages}) != len(self.pages):
            raise ValueError("The upload contains an identical photo twice")
        return self


class PhotoQuantity(BaseModel):
    model_config = ConfigDict(extra="forbid")

    delivery_date: str | None
    quantity: str | None
    column: Literal["RECEIVED", "ORDERED", "QUANTITY"]


class PhotoLine(BaseModel):
    model_config = ConfigDict(extra="forbid")

    page: int
    description: str | None
    item_code: str | None
    unit: str | None
    unit_from_uom_column: bool
    unit_cost: str | None
    printed_line_dpp: str | None
    ppn_amount: str | None
    ppn_percent: str | None
    taxable: bool | None
    ppn_unreadable: bool
    quantities: list[PhotoQuantity]


PhotoDocumentType = Literal[
    "SUPPLIER_INVOICE", "RECEIVING_REPORT", "PURCHASE_RECEIPT", "PURCHASE_ORDER", "DELIVERY_NOTE", "OTHER",
]
PhotoTaxStatus = Literal["PRINTED", "NOT_SHOWN", "UNREADABLE", "UNKNOWN"]
PhotoCatalog = Literal["CATERING", "HOTEL"]


class PrintedPhotoTotals(BaseModel):
    model_config = ConfigDict(extra="forbid")

    subtotal: str | None
    ppn: str | None
    grand_total: str | None


class PhotoExtraction(BaseModel):
    model_config = ConfigDict(extra="forbid")

    document_type: PhotoDocumentType | Literal["UNKNOWN"]
    supplier_name: str | None
    document_date: str | None
    header_delivery_date: str | None
    delivery_note_number: str | None
    printed_page_number: int | None
    printed_ppn_percent: str | None
    printed_totals: PrintedPhotoTotals | None
    lines: list[PhotoLine]
    warnings: list[str]


class PhotoPageLine(PhotoLine):
    row_number: int | None


class PhotoPageExtraction(PhotoExtraction):
    page_content: Literal["ITEM_TABLE", "SUPPORTING_PAGE", "UNREADABLE"]
    delivery_date_columns: list[str]
    lines: list[PhotoPageLine]


class ReviewedItem(GoodsReceiptItemCreate):
    product_id: int = Field(gt=0)
    quantity: Decimal = Field(gt=0, max_digits=12, decimal_places=2)
    unit_cost: Decimal = Field(gt=0, max_digits=18, decimal_places=4)


class ReviewedDelivery(BaseModel):
    date: date
    items: list[ReviewedItem] = Field(min_length=1, max_length=350)


class ReviewedPhotoTax(BaseModel):
    status: PhotoTaxStatus
    amount: Decimal | None = Field(default=None, ge=0, max_digits=18, decimal_places=2)
    included_in_total: bool | None = None

    @model_validator(mode="after")
    def validate_evidence(self):
        if self.status == "PRINTED":
            if self.amount is None:
                raise ValueError("Enter the printed tax amount")
        elif self.amount is not None or self.included_in_total is not None:
            raise ValueError("A tax amount and inclusion require a printed tax value")
        return self


class PhotoReviewProduct(BaseModel):
    id: int = Field(gt=0)
    code: str | None = Field(default=None, max_length=100)
    name: str | None = Field(default=None, max_length=300)
    uom: str | None = Field(default=None, max_length=80)
    inventory_treatment: str | None = Field(default=None, max_length=50)
    purchase_account_id: int | None = Field(default=None, gt=0)


class PhotoReviewLine(BaseModel):
    id: str = Field(min_length=1, max_length=80)
    page: int = Field(ge=0, le=MAX_DOCUMENT_PHOTOS)
    source: str = Field(max_length=1000)
    printedName: str = Field(max_length=1000)
    sourceLine: int | None = Field(default=None, ge=0)
    unit: str = Field(max_length=100)
    quantity: str = Field(max_length=50)
    cost: str = Field(max_length=50)
    taxRate: str = Field(max_length=50)
    printedTax: str | None = Field(default=None, max_length=50)
    taxNeedsReview: bool = False
    product: PhotoReviewProduct | None = None
    matchOverride: bool = False
    inventory_treatment: str | None = Field(default=None, max_length=50)
    destination_type: Literal["WAREHOUSE", "DIRECT_USE"] | None = None
    destination_override_reason: str | None = Field(default=None, max_length=1000)
    original_destination: Literal["WAREHOUSE", "DIRECT_USE"] | None = None
    expenseAccount: int | None = Field(default=None, gt=0)


class SaveReceivingPhotoReview(BaseModel):
    revision: str | None = Field(default=None, max_length=36)
    catalog: PhotoCatalog | Literal[""]
    receivingDate: str = Field(max_length=10)
    reference: str = Field(max_length=100)
    notes: str = Field(max_length=10000)
    supplierSearch: str = Field(max_length=300)
    supplierChoice: int | None = Field(default=None, gt=0)
    unit: int | None = Field(default=None, gt=0)
    location: int | None = Field(default=None, gt=0)
    department: int | None = Field(default=None, gt=0)
    warehouse: int | None = Field(default=None, gt=0)
    currentPhoto: int = Field(default=0, ge=0, lt=MAX_DOCUMENT_PHOTOS)
    lines: list[PhotoReviewLine] = Field(max_length=1000)


class SaveReceivingPhotoImport(BaseModel):
    document_type: PhotoDocumentType | None = None
    catalog_type: PhotoCatalog | None = None
    document_number: str | None = Field(default=None, max_length=100)
    document_date: date | None = None
    reported_document_total: Decimal | None = Field(default=None, ge=0, max_digits=18, decimal_places=2)
    reported_receiving_total: Decimal | None = Field(default=None, ge=0, max_digits=18, decimal_places=2)
    document_tax: ReviewedPhotoTax | None = None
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
    notes: str | None = None
    deliveries: list[ReviewedDelivery] = Field(min_length=1, max_length=12)
