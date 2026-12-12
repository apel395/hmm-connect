"""Fill missing accounting mappings on existing items from their category.

This is deliberately conservative: it only writes a field that is currently
empty, never rewrites an explicit Item Master choice, and never changes an
item's inventory treatment. Category rules stay the source of truth for
receiving; this tool simply copies the defaults onto items so Finance can see
and audit them in the Item Master.
"""

from collections import Counter

from sqlalchemy.orm import Session

from app.models.chart_of_account import ChartOfAccount
from app.models.item_category_account_rule import ItemCategoryAccountRule
from app.models.product import Product
from app.services.direct_coa_service import DirectCoaService

TREATMENTS_WITH_INVENTORY = {"STOCK", "PER_RECEIPT"}
MAX_ITEMS = 20000


def _active_rules(db: Session) -> dict[tuple[str, str], ItemCategoryAccountRule]:
    rows = (
        db.query(ItemCategoryAccountRule)
        .filter(ItemCategoryAccountRule.is_active.is_(True))
        .all()
    )
    return {(row.group_code, row.subgroup_code or ""): row for row in rows}


def _rule_for(product: Product, rules: dict[tuple[str, str], ItemCategoryAccountRule]):
    group_code = str(product.group_code or "").strip()
    subgroup_code = str(product.subgroup_code or "").strip()
    return rules.get((group_code, subgroup_code)) or rules.get((group_code, ""))


def _account_ref(account: ChartOfAccount | None) -> dict | None:
    if account is None:
        return None
    return {
        "id": account.id,
        "account_code": account.account_number,
        "account_name": account.account_name,
    }


def plan_category_backfill(
    db: Session,
    *,
    sample_limit: int = 50,
    max_items: int | None = None,
) -> dict:
    """Return the item fields that can be filled from category rules."""
    rules = _active_rules(db)
    resolver = DirectCoaService(db)
    accounts = {
        row.id: row
        for row in db.query(ChartOfAccount).filter(ChartOfAccount.is_active.is_(True)).all()
    }

    products = (
        db.query(Product)
        .filter(Product.item_type == "BUY", Product.is_active.is_(True))
        .order_by(Product.code)
        .all()
    )

    planned = []
    field_counts: Counter[str] = Counter()
    account_counts: Counter[tuple[str, int]] = Counter()
    for product in products:
        rule = _rule_for(product, rules)
        if rule is None:
            continue
        treatment = product.inventory_treatment
        changes = []

        expense_id = product.purchase_account_id
        if (
            expense_id is None
            and treatment != "FIXED_ASSET"
            and rule.expense_account_id
            and rule.expense_account_id in accounts
        ):
            expense_id = rule.expense_account_id
            changes.append(("expense", expense_id))

        if (
            product.inventory_account_id is None
            and treatment in TREATMENTS_WITH_INVENTORY
        ):
            inventory_id = None
            aligned = (
                rule.inventory_account_id
                and (
                    not expense_id
                    or not rule.expense_account_id
                    or expense_id == rule.expense_account_id
                )
            )
            if aligned:
                inventory_id = rule.inventory_account_id
            else:
                pair = resolver.inventory_for_expense(expense_id)
                inventory_id = pair.id if pair is not None else None
            if inventory_id and inventory_id in accounts:
                changes.append(("inventory", inventory_id))

        if (
            product.asset_account_id is None
            and treatment == "FIXED_ASSET"
            and rule.asset_account_id
            and rule.asset_account_id in accounts
        ):
            changes.append(("asset", rule.asset_account_id))

        if not changes:
            continue
        if max_items is not None and len(planned) >= max_items:
            break

        category = rule.group_name
        if rule.subgroup_name:
            category = f"{rule.group_name} / {rule.subgroup_name}"
        for field, account_id in changes:
            field_counts[field] += 1
            account_counts[(field, account_id)] += 1
        planned.append({
            "product_id": product.id,
            "code": product.code,
            "name": product.name,
            "category": category,
            "changes": [
                {
                    "field": field,
                    "account": _account_ref(accounts.get(account_id)),
                }
                for field, account_id in changes
            ],
        })

    by_account = [
        {
            "field": field,
            "account": _account_ref(accounts.get(account_id)),
            "count": count,
        }
        for (field, account_id), count in sorted(
            account_counts.items(),
            key=lambda item: (item[0][0], -item[1]),
        )
    ]
    return {
        "items_considered": len(products),
        "items_planned": len(planned),
        "by_account": by_account,
        "fields": {
            "expense": field_counts.get("expense", 0),
            "inventory": field_counts.get("inventory", 0),
            "asset": field_counts.get("asset", 0),
        },
        "sample": planned[:sample_limit],
        "truncated": len(planned) > sample_limit,
        "max_items": MAX_ITEMS,
    }


def apply_category_backfill(
    db: Session,
    *,
    max_items: int | None = None,
) -> dict:
    """Fill empty mappings from category rules and return what changed."""
    limit = min(max_items or MAX_ITEMS, MAX_ITEMS)
    plan = plan_category_backfill(db, sample_limit=limit, max_items=limit)
    if not plan["items_planned"]:
        return {**plan, "items_updated": 0, "fields_updated": {"expense": 0, "inventory": 0, "asset": 0}}

    products = {
        row.id: row
        for row in db.query(Product)
        .filter(Product.id.in_([item["product_id"] for item in plan["sample"]]))
        .all()
    }
    updated = 0
    updated_ids: list[int] = []
    field_updated: Counter[str] = Counter()
    for item in plan["sample"]:
        product = products.get(item["product_id"])
        if product is None:
            continue
        changed = False
        for change in item["changes"]:
            field = change["field"]
            account_id = change["account"]["id"]
            if field == "expense" and product.purchase_account_id is None:
                product.purchase_account_id = account_id
            elif field == "inventory" and product.inventory_account_id is None:
                product.inventory_account_id = account_id
            elif field == "asset" and product.asset_account_id is None:
                product.asset_account_id = account_id
            else:
                continue
            field_updated[field] += 1
            changed = True
        if changed:
            updated += 1
            updated_ids.append(product.id)

    return {
        "items_updated": updated,
        "updated_product_ids": updated_ids,
        "fields_updated": {
            "expense": field_updated.get("expense", 0),
            "inventory": field_updated.get("inventory", 0),
            "asset": field_updated.get("asset", 0),
        },
        "items_planned": plan["items_planned"],
        "by_account": plan["by_account"],
        "sample": plan["sample"][:50],
        "truncated": plan["truncated"],
    }
