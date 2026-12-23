"""Read-only purchase reference costs; never write inventory valuation or journals."""
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from fastapi import HTTPException
from sqlalchemy import func
from app.models.product import Product
from app.models.goods_receipt import GoodsReceipt, GoodsReceiptItem
from app.models.location import Location
from app.services.location_access import assigned_location_ids, apply_location_scope, require_location_access


def purchasing_unit(db, user, requested=None):
    location_ids = assigned_location_ids(user)
    if location_ids:
        locations = db.query(Location).filter(Location.id.in_(location_ids)).all()
        units = {location.business_unit_id for location in locations if location.business_unit_id is not None}
        if not units:
            return requested
        if requested is not None and requested not in units:
            raise HTTPException(403, "Item business unit is outside your assigned location")
        return requested if requested in units else next(iter(units))
    return requested


def scoped_items(query, db, user, catalog_type=None):
    if catalog_type:
        query = query.filter(Product.catalog_type == catalog_type)
    return query


def validate_reference_profile(db, payload, existing=None):
    method = payload.get("reference_cost_method", getattr(existing, "reference_cost_method", "LAST_PURCHASE"))
    if method not in {"LAST_PURCHASE", "AVERAGE_PURCHASE", "MANUAL"}:
        raise HTTPException(422, "Choose a reference cost method")


def _receipt_history_query(db, product_ids):
    return (db.query(
        GoodsReceiptItem.product_id,
        GoodsReceiptItem.quantity,
        GoodsReceiptItem.unit_cost,
        GoodsReceipt.received_at,
        GoodsReceipt.receipt_number,
        GoodsReceipt.location_id,
        func.row_number().over(
            partition_by=GoodsReceiptItem.product_id,
            order_by=(GoodsReceipt.received_at.desc(), GoodsReceipt.id.desc(), GoodsReceiptItem.id.desc()),
        ).label("rank"),
    ).join(GoodsReceipt, GoodsReceipt.id == GoodsReceiptItem.goods_receipt_id).filter(
        GoodsReceipt.status == "POSTED",
        GoodsReceipt.source_type != "SUPPLIER_REPLACEMENT",
        GoodsReceipt.received_at >= datetime(2026, 1, 1, tzinfo=timezone.utc),
        GoodsReceiptItem.product_id.in_(product_ids),
        GoodsReceiptItem.quantity > 0,
    ))


def receipt_costs(db, product_ids, user, business_unit_id=None, location_id=None):
    """Return last/average posted receipt prices.

    ``location_id`` makes the lookup document-location aware instead of relying
    on the logged-in user's assignment. This is what receiving needs: a user who
    can see several locations must still get the price for the location on the
    document. Without ``location_id`` the legacy user-scoped behaviour is kept.
    """
    if not product_ids:
        return {}
    query = _receipt_history_query(db, product_ids)
    if location_id is not None:
        require_location_access(location_id, user)
        location = db.get(Location, location_id)
        query = query.filter(GoodsReceipt.location_id == location_id)
        unit_id = location.business_unit_id if location else None
        if unit_id:
            query = query.filter(GoodsReceipt.business_unit_id == unit_id)
    else:
        query = apply_location_scope(query, GoodsReceipt.location_id, user)
        unit_id = purchasing_unit(db, user, business_unit_id)
        if unit_id:
            query = query.filter(GoodsReceipt.business_unit_id == unit_id)
    history = query.subquery()
    latest = db.query(history).filter(history.c.rank == 1).all()
    averages = db.query(
        history.c.product_id,
        (func.sum(history.c.quantity * history.c.unit_cost) / func.sum(history.c.quantity)).label("average"),
    ).group_by(history.c.product_id).all()
    average_map = {row.product_id: Decimal(str(row.average)).quantize(Decimal(".01"), rounding=ROUND_HALF_UP) for row in averages}
    return {row.product_id: {
        "last_purchase_price": row.unit_cost,
        "average_purchase_price": average_map[row.product_id],
        "last_purchase_date": row.received_at.date(),
        "last_purchase_receipt_number": row.receipt_number,
        "last_purchase_location_id": row.location_id,
    } for row in latest}


def reference_payload(product, history=None):
    history = history or {}
    method = product.reference_cost_method or "LAST_PURCHASE"
    key = "average_purchase_price" if method == "AVERAGE_PURCHASE" else "last_purchase_price"
    price = product.cost_price if method == "MANUAL" else history.get(key)
    source = method if price is not None else "MASTER_FALLBACK"
    if price is None:
        price = product.cost_price or Decimal("0")
    return {**history, "reference_cost": price, "reference_cost_source": source}


def location_price_payload(product, location_history=None, fallback_history=None):
    """Layer the price suggestion: location receipt, then wider history, then master.

    The result is advisory. It never overwrites a user-entered line price and it
    exposes the source so the UI can show where the number came from.
    """
    location_history = location_history or {}
    fallback_history = fallback_history or {}
    candidate = None
    source = None
    reference = None
    price_date = None
    location_id = None

    if location_history.get("last_purchase_price") is not None:
        candidate = location_history["last_purchase_price"]
        source = "LOCATION_RECEIPT"
        reference = location_history.get("last_purchase_receipt_number")
        price_date = location_history.get("last_purchase_date")
        location_id = location_history.get("last_purchase_location_id")
    elif fallback_history.get("last_purchase_price") is not None:
        candidate = fallback_history["last_purchase_price"]
        source = "RECEIPT_HISTORY"
        reference = fallback_history.get("last_purchase_receipt_number")
        price_date = fallback_history.get("last_purchase_date")
        location_id = fallback_history.get("last_purchase_location_id")
    elif Decimal(getattr(product, "cost_price", 0) or 0) > 0:
        candidate = product.cost_price
        source = "ITEM_MASTER"
        reference = "Item Master"

    return {
        "location_last_purchase_price": location_history.get("last_purchase_price"),
        "location_last_purchase_date": location_history.get("last_purchase_date"),
        "location_last_purchase_receipt_number": location_history.get("last_purchase_receipt_number"),
        "suggested_unit_cost": candidate,
        "suggested_price_source": source,
        "suggested_price_reference": reference,
        "suggested_price_date": price_date,
        "suggested_price_location_id": location_id,
    }


def serialize_item(product, history=None):
    from app.models.purchasing_item_policy import is_market_list_product
    return {**{column.name: getattr(product, column.name) for column in Product.__table__.columns},
            **reference_payload(product, history), "is_market_item": is_market_list_product(product)}
