from app.services.sell_item_groups import SELL_GROUPS, sell_group_code
from math import ceil
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.core.database import get_db
from app.dependencies.auth import get_current_user
from app.dependencies.authorization import is_superuser, require_permission
from app.models.item_group import ItemGroup
from app.models.business_unit import BusinessUnit
from app.models.location import Location
from app.models.goods_receipt import GoodsReceipt, GoodsReceiptItem
from app.models.inventory import Inventory
from app.models.product import Product
from app.models.purchase_order import PurchaseOrder
from app.models.purchase_order_item import PurchaseOrderItem
from app.models.supplier import Supplier
from app.schemas.product import ProductCreate, ProductTaxProfileUpdate, ProductUpdate, QuickItemCreate
from app.services.direct_coa_service import DirectCoaService
from app.services.item_code import lock_item_creation, next_item_code
from app.services.audit import record_audit
from app.services import item_category_policy
from app.services.item_reference_cost import (
    location_price_payload,
    scoped_items,
    receipt_costs,
    reference_payload,
    serialize_item,
    validate_reference_profile,
)
from app.services.location_access import apply_location_scope, assigned_location_ids
from app.models.warehouse import Warehouse

router = APIRouter(prefix="/products", tags=["Products"])
from app.services import item_departments
from app.models.purchasing_item_policy import MARKET_SUBGROUPS, is_market_list_product

def _is_market_subgroup(subgroup_name: str | None) -> bool:
    return (subgroup_name or "").strip().upper() in MARKET_SUBGROUPS

def _apply_filters(query, *, active_only: bool, search: str | None, market_only: bool = False, exclude_market: bool = False):
    if active_only:
        query = query.filter(Product.is_active.is_(True))
    subgroup = func.upper(func.trim(Product.subgroup_name))
    eligible = (Product.item_type == "BUY") & subgroup.in_(MARKET_SUBGROUPS) & ((subgroup != "MEAT") | Product.is_market_item.is_(True))
    if market_only:
        query = query.filter(eligible)
    elif exclude_market:
        query = query.filter(~eligible)
    if search and search.strip():
        term = f"%{search.strip()}%"
        query = query.filter(or_(Product.code.ilike(term), Product.name.ilike(term)))
    return query

def _normalize_item_coa(payload: dict, product: Product | None = None) -> None:
    """Never erase a working COA mapping during an unrelated item edit.

    Production already has STOCK items that legitimately carry both an inventory
    and an expense mapping. Clearing the unused mapping silently broke those
    dual-purpose items, so mappings are now preserved. Validation still requires
    the mapping needed by the selected treatment; unused mappings are harmless.
    SELL menu items remain a separate catalog with no purchasing offsets.
    """
    fields = {"inventory_account_id", "purchase_account_id", "asset_account_id", "cogs_account_id"}
    if payload.get("item_type", getattr(product, "item_type", "BUY")) == "SELL":
        for field in fields:
            payload[field] = None


def _apply_system_coa(db: Session, payload: dict, product: Product | None = None) -> None:
    """Fill missing receiving COAs from the item category.

    Finance owns one rule per Item Master category (group, optionally split by
    subgroup): treatment, expense account, inventory asset and fixed asset. New
    items inherit those defaults, and any missing mapping is filled on save.
    Explicit Item Master values are never replaced. Old items are not rewritten;
    the posting resolver reads the same category rule when a mapping is absent.
    """
    if payload.get("item_type", getattr(product, "item_type", "BUY")) == "SELL":
        return
    resolver = DirectCoaService(db)
    probe = type("ProductProbe", (), {
        "code": payload.get("code") or (product.code if product else "new"),
        "group_code": payload.get("group_code", getattr(product, "group_code", None) if product else None),
        "subgroup_code": payload.get("subgroup_code", getattr(product, "subgroup_code", None) if product else None),
    })()
    rule = resolver.category_rule(probe)

    treatment = payload.get(
        "inventory_treatment",
        getattr(product, "inventory_treatment", None) if product else None,
    )
    # A new item starts REVIEW_REQUIRED only as a placeholder. The category's
    # treatment is its default; an explicit caller choice always wins.
    if product is None and treatment in {None, "REVIEW_REQUIRED"} and rule and rule.inventory_treatment:
        treatment = rule.inventory_treatment
        payload["inventory_treatment"] = treatment

    expense_id = payload.get(
        "purchase_account_id",
        getattr(product, "purchase_account_id", None) if product else None,
    )
    if not expense_id and treatment != "FIXED_ASSET" and rule and rule.expense_account_id:
        expense_id = rule.expense_account_id
        payload["purchase_account_id"] = expense_id

    inventory_id = payload.get(
        "inventory_account_id",
        getattr(product, "inventory_account_id", None) if product else None,
    )
    if not inventory_id and treatment in {"STOCK", "PER_RECEIPT"}:
        pair = None
        aligned = (
            rule is not None
            and rule.inventory_account_id
            and (not expense_id or not rule.expense_account_id or expense_id == rule.expense_account_id)
        )
        if aligned:
            pair = resolver.account(rule.inventory_account_id, f"Category inventory for {probe.code}")
        if pair is None and expense_id:
            pair = resolver.inventory_for_expense(expense_id)
        if pair is None and rule is not None and rule.inventory_account_id:
            pair = resolver.account(rule.inventory_account_id, f"Category inventory for {probe.code}")
        if pair:
            payload["inventory_account_id"] = pair.id

    asset_id = payload.get(
        "asset_account_id",
        getattr(product, "asset_account_id", None) if product else None,
    )
    if not asset_id and treatment == "FIXED_ASSET" and rule and rule.asset_account_id:
        payload["asset_account_id"] = rule.asset_account_id


def _validate_coa_mappings(db: Session, payload: dict, product: Product | None = None) -> None:
    resolver = DirectCoaService(db)
    values = {
        "inventory_account_id": payload.get("inventory_account_id", product.inventory_account_id if product else None),
        "purchase_account_id": payload.get("purchase_account_id", product.purchase_account_id if product else None),
        # OUT mapping is independent of the receiving inventory mapping.
        "cogs_account_id": payload.get("cogs_account_id"),
        "asset_account_id": payload.get("asset_account_id", getattr(product, "asset_account_id", None) if product else None),
    }
    if values["inventory_account_id"]:
        probe = type("ProductProbe", (), {"code": payload.get("code") or (product.code if product else "new"), **values})()
        resolver.inventory_account(probe)
    for field, label in (("purchase_account_id", "consumption/expense"), ("cogs_account_id", "COGS")):
        if field == "cogs_account_id" and product and values[field] == product.cogs_account_id:
            continue
        if values[field]:
            account = resolver.account(values[field], f"Item {label}")
            treatment = payload.get("inventory_treatment", getattr(product, "inventory_treatment", None))
            allow_operating_equipment = field == "purchase_account_id" and treatment in {"DIRECT_USE", "PER_RECEIPT", "REVIEW_REQUIRED"}
            if not resolver.is_purchase_debit_account(account, allow_operating_equipment=allow_operating_equipment):
                allowed = "expense or operating equipment COA" if allow_operating_equipment else "expense COA"
                raise HTTPException(422, f"Item {label} requires a debit-balance {allowed}")
    if values["asset_account_id"]:
        account = resolver.account(values["asset_account_id"], "Item fixed asset")
        if account.account_type != "ASSET" or account.normal_balance != "DEBIT" or account.account_subtype in resolver.BANK_SUBTYPES:
            raise HTTPException(422, "Item fixed asset COA must be a debit-balance non-cash asset")

def _validate_treatment(payload: dict, product: Product | None = None) -> None:
    from app.services.item_asset_policy import validate_asset_item
    validate_asset_item({key:payload.get(key,getattr(product,key,None)) for key in ('inventory_treatment','name','subgroup_name')})
    treatment = payload.get("inventory_treatment", getattr(product, "inventory_treatment", "REVIEW_REQUIRED") if product else "REVIEW_REQUIRED")
    item_type = payload.get("item_type", getattr(product, "item_type", "BUY") if product else "BUY")
    if item_type == "SELL" and treatment != "NON_STOCK":
        raise HTTPException(422, "Sell items use NON_STOCK treatment; warehouse stock belongs to BUY items")
    if item_type == "BUY" and str(payload.get("group_name", getattr(product, "group_name", ""))).strip().upper() == "ASSET" and treatment != "FIXED_ASSET":
        raise HTTPException(422, "ASSET group items must use Fixed Asset treatment")
    inventory_account_id = payload.get("inventory_account_id", product.inventory_account_id if product else None)
    purchase_account_id = payload.get("purchase_account_id", product.purchase_account_id if product else None)
    asset_account_id = payload.get("asset_account_id", getattr(product, "asset_account_id", None) if product else None)

    if treatment == "PER_RECEIPT":
        if not inventory_account_id:
            raise HTTPException(422, "Per-receipt items require an Inventory Asset COA for warehouse receipts")
        if not purchase_account_id:
            raise HTTPException(422, "Per-receipt items require an Expense / Consumption COA for direct-use receipts")
    if treatment == "STOCK" and not inventory_account_id:
        raise HTTPException(422, "STOCK items require an Inventory Asset COA")
    if treatment in {"DIRECT_USE", "NON_STOCK"} and not purchase_account_id and not (item_type == "SELL" and treatment == "NON_STOCK"):
        raise HTTPException(422, f"{treatment} items require an Expense / Consumption COA")
    if treatment == "FIXED_ASSET" and not asset_account_id:
        raise HTTPException(422, "FIXED_ASSET items require a Fixed Asset COA")


def _normalize_sell_classification(payload, product=None):
    if payload.get("item_type", getattr(product, "item_type", "BUY")) != "SELL":
        return
    if payload.get("subgroup_code") or payload.get("subgroup_name"):
        raise HTTPException(422, "Sell items use a group only; leave subgroup empty")
    payload.update(subgroup_code="", subgroup_name="")
    payload["group_code"] = sell_group_code(payload.get("group_code", getattr(product, "group_code", "")))
    catalog = payload.get("catalog_type", getattr(product, "catalog_type", "CATERING"))
    group = str(payload.get("group_name", getattr(product, "group_name", "")) or "").strip().upper()
    code = str(payload.get("group_code", getattr(product, "group_code", "")) or "").strip().upper()
    if catalog == "CATERING" and (group in {"ROOM", "ROOMS", "KAMAR"} or sell_group_code(code) == "8"):
        raise HTTPException(422, "Room selling items belong to the Hotel catalog")
    if code in dict(SELL_GROUPS):
        payload["group_name"] = dict(SELL_GROUPS)[code]


def _validate_sales_profile(db: Session, payload: dict, product: Product | None = None) -> None:
    if Decimal(payload.get("service_charge_rate", getattr(product, "service_charge_rate", 0) if product else 0) or 0) > 0 and payload.get("item_type", getattr(product, "item_type", "BUY") if product else "BUY") != "SELL":
        raise HTTPException(422, "Service charge is for SELL items only")
    if any(field in payload and payload[field] is None for field in ("service_charge_rate", "pbjt_rate", "sales_ppn_rate", "pph23_rate")):
        raise HTTPException(422, "Sales tax rates must be numbers between 0 and 100")
    values = {field: payload.get(field, getattr(product, field, None) if product else None)
              for field in ("sales_business_unit_id", "sales_location_id", "pbjt_rate", "sales_ppn_rate", "pph23_rate")}
    if Decimal(values["pbjt_rate"] or 0) > 0 and Decimal(values["sales_ppn_rate"] or 0) > 0:
        raise HTTPException(422, "PBJT and PPN cannot both apply to the same selling item")
    business_unit_id, location_id = values["sales_business_unit_id"], values["sales_location_id"]
    if business_unit_id:
        unit = db.get(BusinessUnit, business_unit_id)
        if not unit or not unit.is_active:
            raise HTTPException(422, "Select an active sales business unit")
    if location_id:
        location = db.get(Location, location_id)
        if not location or not location.is_active:
            raise HTTPException(422, "Select an active sales location")
        if not business_unit_id or location.business_unit_id != business_unit_id:
            raise HTTPException(422, "Sales location must belong to the selected business unit")


def _last_purchase_prices(db: Session, product_ids: list[int]) -> dict[int, dict]:
    if not product_ids:
        return {}
    rows = (db.query(PurchaseOrderItem.product_id, PurchaseOrderItem.unit_price, PurchaseOrder.order_date, PurchaseOrder.po_number).join(PurchaseOrder, PurchaseOrder.id == PurchaseOrderItem.purchase_order_id).filter(PurchaseOrderItem.product_id.in_(product_ids), PurchaseOrder.status.notin_(("DRAFT", "REJECTED", "CANCELLED", "EXPIRED"))).order_by(PurchaseOrderItem.product_id, PurchaseOrder.order_date.desc(), PurchaseOrder.id.desc(), PurchaseOrderItem.id.desc()).all())
    latest: dict[int, dict] = {}
    for product_id, unit_price, order_date, po_number in rows:
        if product_id not in latest:
            latest[product_id] = {"last_purchase_price": unit_price, "last_purchase_date": order_date, "last_purchase_po_number": po_number}
    return latest

@router.get("")
def list_products(
    active_only: bool = True,
    market_only: bool = False,
    exclude_market: bool = False,
    item_type: Annotated[str | None, Query(pattern="^(BUY|SELL)$")] = None,
    catalog_type: Annotated[str | None, Query(pattern="^(CATERING|HOTEL)$")] = None,
    inventory_treatment: Annotated[str | None, Query(pattern="^(STOCK|DIRECT_USE|FIXED_ASSET|NON_STOCK|PER_RECEIPT|REVIEW_REQUIRED)$")] = None,
    tax_category: Annotated[str | None, Query(pattern="^(STANDARD|EXEMPT|NON_TAXABLE|SPECIAL|REVIEW_REQUIRED)$")] = None,
    search: Annotated[str | None, Query(max_length=100)] = None,
    location_id: Annotated[int | None, Query(gt=0)] = None,
    business_unit_id: Annotated[int | None, Query(gt=0)] = None,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=100),
    db: Session = Depends(get_db),
    user=Depends(get_current_user),
):
    query = _apply_filters(db.query(Product), active_only=active_only, search=search, market_only=market_only, exclude_market=exclude_market)
    if item_type:
        query = query.filter(Product.item_type == item_type)
    if inventory_treatment:
        query = query.filter(Product.inventory_treatment == inventory_treatment)
    if tax_category:
        query = query.filter(Product.tax_category == tax_category)
    query = scoped_items(query, db, user, catalog_type)
    total = query.count()
    rows = query.order_by(Product.code).offset((page - 1) * page_size).limit(page_size).all()
    total_pages = ceil(total / page_size) if total else 0
    ids = [row.id for row in rows]
    costs = receipt_costs(db, ids, user, business_unit_id=business_unit_id)
    location_costs = receipt_costs(db, ids, user, location_id=location_id) if location_id else {}
    departments = item_departments.payloads(db, ids)
    items = []
    for row in rows:
        history = costs.get(row.id)
        payload = serialize_item(row, history)
        if location_id:
            payload.update(location_price_payload(row, location_costs.get(row.id), history))
        items.append({**payload, **departments.get(row.id, {"department_id": None, "department_name": None})})
    return {"items": items, "page": page, "page_size": page_size, "total_items": total, "total_pages": total_pages, "has_next": page < total_pages, "has_previous": page > 1}

def classification_catalog(groups, products, item_type=None, catalog_type=None):
    catalog = {}
    blocked_groups = {sell_group_code(group.code) if group.item_type == "SELL" else group.code for group in groups if not group.is_active}
    blocked_subgroups = {sub.code for group in groups for sub in group.subgroups if not sub.is_active}
    for group in groups:
        kind = group.item_type or "BUY"
        if not group.is_active or (item_type and kind != item_type):
            continue
        code = sell_group_code(group.code) if kind == "SELL" else group.code
        catalog[(kind, code)] = {
            "id": group.id, "code": code, "name": group.name, "item_type": kind,
            "subgroups": {sub.code: {"id": sub.id, "code": sub.code, "name": sub.name}
                         for sub in group.subgroups if sub.is_active},
        }
    for kind, code, name, sub_code, sub_name in sorted(products, key=lambda row: tuple(str(value or "") for value in row)):
        kind = kind or "BUY"
        code = sell_group_code(code) if kind == "SELL" else code
        if not code or not name or code in blocked_groups or (item_type and kind != item_type):
            continue
        group = catalog.setdefault((kind, code), {
            "id": 0, "code": code, "name": name, "item_type": kind, "subgroups": {},
        })
        if sub_code and sub_name and sub_code not in blocked_subgroups:
            group["subgroups"].setdefault(sub_code, {"id": 0, "code": sub_code, "name": sub_name})
    # A new selling catalog must be usable before its first product exists.
    # Keep these separate from BUY classifications and use the same catalog for
    # dropdowns, code previews and save validation. Explicit master settings win,
    # including deliberately inactive selling groups.
    if item_type in (None, "SELL"):
        configured_names = {
            group.name.strip().upper() for group in groups
            if group.item_type == "SELL"
        } | {
            group["name"].strip().upper() for (kind, _), group in catalog.items()
            if kind == "SELL"
        }
        occupied_codes = {sell_group_code(group.code) if group.item_type == "SELL" else group.code for group in groups} | {code for _, code in catalog}
        for code, name in SELL_GROUPS:
            if name in configured_names or code in occupied_codes:
                continue
            catalog[("SELL", code)] = {
                "id": 0, "code": code, "name": name, "item_type": "SELL", "subgroups": {},
            }
    return [{**group, "subgroups": [] if kind == "SELL" else sorted(group["subgroups"].values(), key=lambda sub: sub["code"])}
            for (kind, _), group in sorted(catalog.items())
            if not (kind == "SELL" and catalog_type == "CATERING"
                    and group["name"].strip().upper() in {"ROOM", "ROOMS", "KAMAR"})]


@router.get("/classification-master")
def classification_master(item_type: Annotated[str | None, Query(pattern="^(BUY|SELL)$")] = None, db: Session = Depends(get_db), _=Depends(get_current_user), catalog_type: Annotated[str | None, Query(pattern="^(CATERING|HOTEL)$")] = None):
    # Imported products can predate the separate classification master tables.
    # Include their existing classifications without changing product records.
    groups = db.query(ItemGroup).options(selectinload(ItemGroup.subgroups)).order_by(ItemGroup.code).all()
    products = db.query(Product.item_type, Product.group_code, Product.group_name,
                        Product.subgroup_code, Product.subgroup_name).filter(Product.is_active.is_(True))
    if catalog_type and item_type == "SELL":
        products = products.filter(Product.catalog_type == catalog_type)
    return classification_catalog(groups, products.distinct().all(), item_type, catalog_type)

@router.get("/lookup")
def lookup_products(catalog_type: Annotated[str | None, Query(pattern="^(CATERING|HOTEL)$")] = None, item_type: Annotated[str, Query(pattern="^(BUY|SELL)$")] = "BUY", search: Annotated[str, Query(max_length=100)] = "", market_only: bool = False, exclude_market: bool = False, limit: int = Query(default=30, ge=1, le=100), location_id: Annotated[int | None, Query(gt=0)] = None, business_unit_id: Annotated[int | None, Query(gt=0)] = None, db: Session = Depends(get_db), user=Depends(get_current_user)):
    query = _apply_filters(db.query(Product), active_only=True, search=search, market_only=market_only, exclude_market=exclude_market)
    query = scoped_items(query.filter(Product.item_type == item_type), db, user, catalog_type)
    rows = query.order_by(Product.name, Product.code).limit(limit).all()
    ids = [row.id for row in rows]
    price_history = receipt_costs(db, ids, user, business_unit_id=business_unit_id)
    location_history = receipt_costs(db, ids, user, location_id=location_id) if location_id else {}
    return [{"id": row.id, "code": row.code, "name": row.name, "description": row.description, "uom": row.uom, "usage_uom": row.usage_uom, "conversion": row.conversion, "tax_category": row.tax_category, "is_taxable": row.is_taxable, "tax_rate": row.tax_rate, "inventory_treatment": row.inventory_treatment, "inventory_account_id": row.inventory_account_id, "purchase_account_id": row.purchase_account_id, "cogs_account_id": row.cogs_account_id, "asset_account_id": row.asset_account_id, "is_market_item": is_market_list_product(row), "catalog_type": row.catalog_type, "cost_price": row.cost_price, **reference_payload(row, price_history.get(row.id)), **location_price_payload(row, location_history.get(row.id), price_history.get(row.id))} for row in rows]

def numbering_classification(db, item_type, group_code, subgroup_code, catalog_type=None):
    if item_type == "SELL" and subgroup_code:
        raise HTTPException(422, "Sell items use a group only; leave subgroup empty")
    if item_type == "SELL":
        group_code = sell_group_code(group_code)
    catalog = classification_master(item_type=item_type, catalog_type=catalog_type, db=db)
    group = next((g for g in catalog if g["code"] == group_code), None)
    if not group:
        raise HTTPException(422, "Select an active group for this item type")
    sub = next((s for s in group["subgroups"] if s["code"] == subgroup_code), None)
    if (item_type == "BUY" or subgroup_code) and not sub:
        raise HTTPException(422, "Select an active subgroup belonging to the selected group")
    return group, sub

@router.get("/next-code")
def preview_item_code(group_code: str, subgroup_code: str = "", item_type: Annotated[str, Query(pattern="^(BUY|SELL)$")] = "BUY", db: Session = Depends(get_db), _=Depends(get_current_user), catalog_type: Annotated[str | None, Query(pattern="^(CATERING|HOTEL)$")] = None):
    numbering_classification(db, item_type, group_code, subgroup_code, catalog_type)
    return {"code": next_item_code(db, sell_group_code(group_code) if item_type == "SELL" else group_code, subgroup_code)}

@router.get("/departments")
def item_department_options(catalog_type: Annotated[str, Query(pattern="^(CATERING|HOTEL)$")] = "CATERING", db: Session = Depends(get_db), user=Depends(get_current_user)):
    return {"available": item_departments.available(db), "items": [{"id": d.id, "name": d.name} for d in item_departments.options(db, user, catalog_type)]}


@router.get("/category-policy")
def category_policy(
    subgroup_name: str = "",
    group_name: str | None = None,
    catalog_type: Annotated[str | None, Query(pattern="^(CATERING|HOTEL)$")] = None,
    db: Session = Depends(get_db),
    _=Depends(get_current_user),
):
    """Advisory treatment/account suggestion. Never applied automatically."""
    return item_category_policy.policy_for(
        db,
        subgroup_name=subgroup_name,
        group_name=group_name,
        catalog_type=catalog_type,
    )


@router.get("/price-suggestions")
def product_price_suggestions(
    ids: Annotated[str, Query()] = "",
    location_id: Annotated[int | None, Query(gt=0)] = None,
    business_unit_id: Annotated[int | None, Query(gt=0)] = None,
    db: Session = Depends(get_db),
    user=Depends(get_current_user),
):
    """Bulk last-price lookup for receiving lines, scoped to the document location."""
    try:
        product_ids = sorted({int(value) for value in ids.split(",") if value.strip()})
    except ValueError:
        raise HTTPException(422, "Item ids must be a comma-separated list of integers")
    if len(product_ids) > 500:
        raise HTTPException(422, "Request price suggestions for at most 500 items")
    if not product_ids:
        return {"items": []}
    products = db.query(Product).filter(Product.id.in_(product_ids)).all()
    global_costs = receipt_costs(db, product_ids, user, business_unit_id=business_unit_id)
    location_costs = receipt_costs(db, product_ids, user, location_id=location_id) if location_id else {}
    return {"items": [{
        "product_id": product.id,
        "cost_price": product.cost_price,
        "last_purchase_price": (global_costs.get(product.id) or {}).get("last_purchase_price"),
        "average_purchase_price": (global_costs.get(product.id) or {}).get("average_purchase_price"),
        **location_price_payload(product, location_costs.get(product.id), global_costs.get(product.id)),
    } for product in products]}


@router.get("/accounting-preview")
def product_accounting_preview(
    ids: Annotated[str, Query()] = "",
    location_id: Annotated[int | None, Query(gt=0)] = None,
    db: Session = Depends(get_db),
    user=Depends(get_current_user),
):
    """Explain the resolved receiving account without posting anything."""
    try:
        product_ids = sorted({int(value) for value in ids.split(",") if value.strip()})
    except ValueError:
        raise HTTPException(422, "Item ids must be a comma-separated list of integers")
    if len(product_ids) > 200:
        raise HTTPException(422, "Preview at most 200 items")
    if not product_ids:
        return {"items": []}
    rows = scoped_items(db.query(Product), db, user).filter(Product.id.in_(product_ids)).all()
    resolver = DirectCoaService(db)
    return {"items": [resolver.accounting_preview(row, location_id) for row in rows]}


@router.post("/quick-create", status_code=201)
def quick_create_product(
    data: QuickItemCreate,
    db: Session = Depends(get_db),
    user=Depends(require_permission("products.quick_create")),
):
    """Create a minimal BUY item without the full Item Master payload.

    Restricted by a dedicated permission and an audit record. It never sets
    selling prices, tax profile, reference-cost policy or opening stock.
    """
    payload = data.model_dump()
    payload["item_type"] = "BUY"
    payload["usage_uom"] = payload.get("usage_uom") or payload["uom"]
    payload["conversion"] = Decimal("1")
    payload["reference_cost_method"] = "LAST_PURCHASE"
    payload["cost_price"] = Decimal("0")
    payload["selling_price"] = Decimal("0")
    lock_item_creation(db)
    group, sub = numbering_classification(db, "BUY", payload["group_code"], payload["subgroup_code"], payload["catalog_type"])
    payload["group_name"] = group["name"]
    payload["subgroup_name"] = sub["name"] if sub else ""
    payload["code"] = next_item_code(db, payload["group_code"], payload["subgroup_code"])
    normalized_name = " ".join(payload["name"].strip().lower().split())
    if db.query(Product).filter(func.upper(func.trim(Product.code)) == payload["code"]).first():
        raise HTTPException(status_code=409, detail="Product code already exists")
    duplicate_name = db.query(Product).filter(
        Product.item_type == "BUY",
        Product.catalog_type == payload["catalog_type"],
        func.lower(func.regexp_replace(func.trim(Product.name), r"\s+", " ", "g")) == normalized_name,
    ).first()
    if duplicate_name:
        raise HTTPException(status_code=409, detail=f"Product name duplicates existing item {duplicate_name.code} — {duplicate_name.name}")
    if str(payload.get("subgroup_name") or "").strip().upper() == "GRESORIS":
        payload["subgroup_name"] = "GROCERIES"
    payload["is_market_item"] = _is_market_subgroup(payload.get("subgroup_name")) and payload.get("subgroup_name", "").strip().upper() != "MEAT"
    _normalize_item_coa(payload)
    _apply_system_coa(db, payload)
    _validate_treatment(payload)
    _validate_coa_mappings(db, payload)
    product = Product(**payload)
    db.add(product)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Item code was taken by another creation. Please retry")
    record_audit(
        db, user, "QUICK_CREATE", "PRODUCT", f"Quick-created {product.code}",
        entity_id=product.id,
        after_data={"code": product.code, "name": product.name,
                    "group_code": product.group_code, "subgroup_code": product.subgroup_code,
                    "uom": product.uom, "inventory_treatment": product.inventory_treatment},
    )
    db.commit()
    db.refresh(product)
    return product


@router.get("/{product_id}")
def product_detail(product_id: int, db: Session = Depends(get_db), user=Depends(get_current_user)):
    product = scoped_items(db.query(Product), db, user).filter(Product.id == product_id).first()
    if product is None:
        raise HTTPException(status_code=404, detail="Item not found")

    allowed_locations = assigned_location_ids(user)
    order_location_filter = [PurchaseOrder.location_id.in_(allowed_locations)] if allowed_locations else []
    receipt_location_filter = [GoodsReceipt.location_id.in_(allowed_locations)] if allowed_locations else []
    stock = []
    if product.inventory_treatment in {"STOCK", "PER_RECEIPT"}:
        inventory_rows = (db.query(Inventory).options(selectinload(Inventory.warehouse))
                          .filter(Inventory.product_id == product_id, *([Inventory.warehouse.has(Warehouse.location_id.in_(allowed_locations))] if allowed_locations else []))
                          .order_by(Inventory.warehouse_id).all())
        stock = [{"warehouse_id": row.warehouse_id,
                  "warehouse": row.warehouse.name if row.warehouse else None,
                  "quantity": row.quantity, "average_cost": row.average_cost,
                  "value": row.quantity * row.average_cost} for row in inventory_rows]

    orders = (db.query(PurchaseOrderItem, PurchaseOrder, Supplier)
              .join(PurchaseOrder, PurchaseOrder.id == PurchaseOrderItem.purchase_order_id)
              .join(Supplier, Supplier.id == PurchaseOrder.supplier_id)
              .filter(PurchaseOrderItem.product_id == product_id,
                      PurchaseOrder.status.notin_(("DRAFT", "REJECTED", "CANCELLED", "EXPIRED")), *order_location_filter)
              .order_by(PurchaseOrder.order_date.desc(), PurchaseOrder.id.desc(), PurchaseOrderItem.id.desc())
              .limit(20).all())
    purchases = [{"order_id": order.id, "po_number": order.po_number,
                  "order_date": order.order_date, "supplier": supplier.name,
                  "quantity": line.quantity, "unit_price": line.unit_price,
                  "uom": line.uom or product.uom} for line, order, supplier in orders]

    receipts = (db.query(GoodsReceiptItem, GoodsReceipt)
                .join(GoodsReceipt, GoodsReceipt.id == GoodsReceiptItem.goods_receipt_id)
                .filter(GoodsReceiptItem.product_id == product_id, GoodsReceipt.status == "POSTED", *receipt_location_filter)
                .order_by(GoodsReceipt.received_at.desc(), GoodsReceipt.id.desc(), GoodsReceiptItem.id.desc())
                .limit(20).all())
    receiving = [{"receipt_id": receipt.id, "receipt_number": receipt.receipt_number,
                  "received_at": receipt.received_at, "quantity": line.quantity,
                  "unit_cost": line.unit_cost, "warehouse_id": receipt.warehouse_id}
                 for line, receipt in receipts]
    unit = db.get(BusinessUnit, product.sales_business_unit_id) if product.sales_business_unit_id else None
    location = db.get(Location, product.sales_location_id) if product.sales_location_id else None
    return {"item": {**serialize_item(product, receipt_costs(db, [product_id], user).get(product_id)), **item_departments.payloads(db, [product_id]).get(product_id, {"department_id": None, "department_name": None})}, "stock": stock, "purchases": purchases, "receiving": receiving,
            "sales_scope": {"business_unit": unit.name if unit else None,
                            "location": location.name if location else None}}

@router.post("", status_code=201)
def create_product(data: ProductCreate, db: Session = Depends(get_db), user=Depends(get_current_user)):
    if not is_superuser(user):
        raise HTTPException(status_code=403, detail="Only SYSTEM_ADMINISTRATOR can create new Item Master records")
    payload = data.model_dump()
    _normalize_sell_classification(payload)
    department_id = payload.pop("department_id", None)
    automatic = payload.pop("auto_code") or not data.code.strip()
    lock_item_creation(db)
    if automatic:
        group, sub = numbering_classification(db, data.item_type, payload["group_code"], data.subgroup_code, data.catalog_type)
        payload.update(group_name=group["name"], subgroup_name=sub["name"] if sub else "")
    normalized_code = next_item_code(db, payload["group_code"], data.subgroup_code) if automatic else data.code.strip().upper()
    normalized_name = " ".join(data.name.strip().lower().split())
    if db.query(Product).filter(func.upper(func.trim(Product.code)) == normalized_code).first():
        raise HTTPException(status_code=409, detail="Product code already exists")
    duplicate_name = db.query(Product).filter(Product.item_type == data.item_type, Product.catalog_type == data.catalog_type, func.lower(func.regexp_replace(func.trim(Product.name), r"\s+", " ", "g")) == normalized_name).first()
    if duplicate_name:
        raise HTTPException(status_code=409, detail=f"Product name duplicates existing item {duplicate_name.code} — {duplicate_name.name}")
    payload["code"] = normalized_code
    if str(payload.get("subgroup_name") or "").strip().upper() == "GRESORIS":
        payload["subgroup_name"] = "GROCERIES"
    payload["is_market_item"] = data.is_market_item if "is_market_item" in data.model_fields_set else (_is_market_subgroup(payload.get("subgroup_name")) and payload.get("subgroup_name", "").strip().upper() != "MEAT")
    _normalize_item_coa(payload)
    _apply_system_coa(db, payload)
    _validate_treatment(payload)
    _validate_coa_mappings(db, payload)
    _validate_sales_profile(db, payload)
    validate_reference_profile(db, payload)
    product = Product(**payload)
    db.add(product)
    db.flush()
    item_departments.assign(db, product, department_id, user)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Item code was taken by another creation. Please retry")
    db.refresh(product)
    return product

@router.patch("/{product_id}/tax-profile")
def update_product_tax_profile(product_id: int, data: ProductTaxProfileUpdate, db: Session = Depends(get_db), _=Depends(require_permission("products.manage"))):
    product = db.get(Product, product_id)
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    product.tax_category = data.tax_category
    product.is_taxable = data.is_taxable
    product.tax_rate = data.tax_rate
    product.tax_reason = data.tax_reason
    product.tax_reference = data.tax_reference
    db.commit()
    db.refresh(product)
    return product

@router.patch("/{product_id}")
def update_product(product_id: int, data: ProductUpdate, db: Session = Depends(get_db), user=Depends(require_permission("products.manage"))):
    product = db.query(Product).filter(Product.id == product_id).with_for_update().first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    payload = data.model_dump(exclude_unset=True)
    _normalize_sell_classification(payload, product)
    correct_stock = payload.pop("correct_existing_stock", False)
    correction_reason = payload.pop("stock_correction_reason", None)
    previous_treatment = product.inventory_treatment
    department_changed = "department_id" in payload
    department_id = payload.pop("department_id", None)
    regenerate = payload.pop("regenerate_code", False)
    expected_code = payload.pop("expected_code", None)
    before_code = product.code
    if regenerate:
        if not is_superuser(user):
            raise HTTPException(403, "Only SYSTEM_ADMINISTRATOR can repair imported item codes")
        lock_item_creation(db)
        product = db.query(Product).filter(Product.id == product_id).populate_existing().with_for_update().one()
        before_code = product.code
        if not expected_code or expected_code != product.code:
            raise HTTPException(409, "Item code changed; refresh the item before repairing it")
        if not product.code.upper().startswith("RBI-"):
            raise HTTPException(409, "Only temporary RBI import codes can be repaired here")
        kind = payload.get("item_type", product.item_type)
        group_code = payload.get("group_code", product.group_code)
        subgroup_code = payload.get("subgroup_code", product.subgroup_code)
        group, subgroup = numbering_classification(db, kind, group_code, subgroup_code, payload.get("catalog_type", product.catalog_type))
        payload.update(code=next_item_code(db, group_code, subgroup_code), group_name=group["name"], subgroup_name=subgroup["name"] if subgroup else "")
    if str(payload.get("subgroup_name") or "").strip().upper() == "GRESORIS":
        payload["subgroup_name"] = "GROCERIES"
    _normalize_item_coa(payload, product)
    _apply_system_coa(db, payload, product)
    _validate_treatment(payload, product)
    _validate_coa_mappings(db, payload, product)
    _validate_sales_profile(db, payload, product)
    validate_reference_profile(db, payload, product)
    target_treatment = payload.get("inventory_treatment", product.inventory_treatment)
    if (previous_treatment in {"STOCK", "PER_RECEIPT"} and target_treatment not in {"STOCK", "PER_RECEIPT"}) or (target_treatment == "DIRECT_USE" and correct_stock):
        has_stock = db.query(Inventory.id).filter(Inventory.product_id == product.id).first() is not None
        if has_stock:
            if target_treatment != "DIRECT_USE" or not correct_stock:
                raise HTTPException(409, "Existing warehouse stock requires an explicit Direct Use stock correction before changing treatment")
            from app.services.item_treatment_correction import correct_receiving_only_stock
            correct_receiving_only_stock(db, product, expense_account_id=payload.get("purchase_account_id", product.purchase_account_id), user=user, reason=correction_reason)
    for field, value in payload.items():
        if field != "is_market_item":
            setattr(product, field, value)
    product.is_market_item = payload.get("is_market_item", product.is_market_item) if "subgroup_name" not in payload or "is_market_item" in payload else (_is_market_subgroup(product.subgroup_name) and product.subgroup_name.strip().upper() != "MEAT")
    if department_changed or "catalog_type" in payload:
        old_department = item_departments.payloads(db, [product.id]).get(product.id, {})
        department_id = department_id if department_changed else old_department.get("department_id")
        item_departments.assign(db, product, department_id, user)
        record_audit(db, user, "ITEM_DEPARTMENT_UPDATED", "PRODUCT", f"Updated department for {product.code}", entity_id=product.id, before_data=old_department, after_data={"department_id": department_id})
    if regenerate:
        record_audit(db, user, "ITEM_CODE_REPAIRED", "PRODUCT", f"Replaced import code {before_code} with {product.code}", entity_id=product.id,
            before_data={"code": before_code}, after_data={"code": product.code, "group_code": product.group_code, "subgroup_code": product.subgroup_code})
    db.commit()
    db.refresh(product)
    return product
