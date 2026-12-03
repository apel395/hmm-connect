from collections import defaultdict

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.product import Product
from app.schemas.receiving_photo_import import PhotoCatalog


def normalize(value: str | None) -> str:
    return " ".join((value or "").casefold().split())


def match_photo_items(db: Session, catalog: PhotoCatalog, lines: list[dict]) -> dict:
    # Include inactive BUY items in the duplicate check. Only active items
    # can be selected as Receiving lines.
    products = db.execute(
        select(Product.id, Product.code, Product.name, Product.uom, Product.is_active,
               Product.catalog_type, Product.inventory_treatment, Product.purchase_account_id)
        .where(Product.catalog_type == catalog, Product.item_type == "BUY")
    ).mappings()
    by_name = defaultdict(dict)
    by_code = defaultdict(dict)
    for product in products:
        entry = dict(product)
        by_name[normalize(product["name"])][product["id"]] = entry
        by_code[normalize(product["code"])][product["id"]] = entry

    groups = {}
    matches = []
    for index, line in enumerate(lines):
        name = normalize(line.get("description"))
        code = normalize(line.get("item_code"))
        unit = normalize(line.get("unit"))
        identity = (name, code, unit)
        group = groups.setdefault(identity, index) if name or code else index
        candidates = dict(by_name.get(name, {})) if name else {}
        if code:
            candidates.update(by_code.get(code, {}))
        options = sorted(candidates.values(), key=lambda product: product["code"])
        selected = options[0] if len(options) == 1 else None
        safe_match = bool(selected and selected["is_active"] and unit == normalize(selected["uom"])
                          and unit and (not name or name == normalize(selected["name"])))
        matches.append({
            "group": group,
            "status": ("MATCHED" if safe_match else "REVIEW" if options else "MISSING" if name else "UNREADABLE"),
            "product": selected if safe_match else None,
            "candidates": options,
        })
    return {"lines": matches}
