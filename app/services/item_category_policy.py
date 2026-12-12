"""Advisory category defaults derived from real receiving history.

These are suggestions only. They never rewrite an existing item and never force
a treatment, because production legitimately splits several subgroups between
STOCK and DIRECT_USE. The UI pre-fills the common case and the user keeps the
final choice.
"""
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models.chart_of_account import ChartOfAccount
from app.models.item_category_account_rule import ItemCategoryAccountRule
from app.models.item_group import ItemGroup
from app.models.item_subgroup import ItemSubgroup

# subgroup (upper-case) -> (suggested treatment, dominant expense account)
SUBGROUP_DEFAULTS = {
    "VEGETABLES": ("DIRECT_USE", "500-100-100"),
    "FISH": ("DIRECT_USE", "500-100-100"),
    "HERB": ("DIRECT_USE", "500-100-100"),
    "POULTRY": ("DIRECT_USE", "500-100-100"),
    "SEAFOOD": ("DIRECT_USE", "500-100-100"),
    "FRUIT": ("DIRECT_USE", "500-100-100"),
    "SNACK": ("DIRECT_USE", "500-100-100"),
    "GROCERIES": ("DIRECT_USE", "500-100-100"),
    "GRESORIS": ("DIRECT_USE", "500-100-100"),
    "MEAT": ("DIRECT_USE", "500-100-100"),
    "SOFT DRINK": ("DIRECT_USE", "500-100-102"),
    "PACKAGED BEVERAGE": ("DIRECT_USE", "500-100-102"),
    "SYRUP": ("DIRECT_USE", "500-100-102"),
    "MINERAL WATER": ("DIRECT_USE", "500-100-102"),
    "STATIONARY": ("DIRECT_USE", "700-500-103"),
    "STATIONERY": ("DIRECT_USE", "700-500-103"),
    "CLEANING SUPPLIES": ("DIRECT_USE", "700-500-104"),
    "PACKAGING": ("DIRECT_USE", "500-100-101"),
    "GASOLINE": ("DIRECT_USE", "700-500-114"),
    "FUEL": ("DIRECT_USE", "700-500-114"),
}

# Subgroups with a genuinely split history. Show the top accounts but do not
# claim a single default.
SPLIT_SUBGROUPS = {
    "LINEN": ("500-100-100", "700-500-104"),
    "UTENSILS": ("500-100-100", "100-900-100"),
    "GUEST SUPPLIES": ("500-100-100", "700-500-104"),
}


def _account(db: Session | None, number: str | None):
    if not number or db is None:
        return None
    row = (
        db.query(ChartOfAccount)
        .filter(ChartOfAccount.account_number == number)
        .first()
    )
    return _account_payload(row)


def _account_payload(row: ChartOfAccount | None):
    if row is None:
        return None
    return {
        "id": row.id,
        "account_code": row.account_number,
        "account_name": row.account_name,
    }


def _rule_for(db: Session, group_name: str, subgroup_name: str):
    group = (
        db.query(ItemGroup)
        .filter(func.upper(ItemGroup.name) == group_name)
        .filter(ItemGroup.item_type == "BUY")
        .first()
    )
    if group is None:
        return None, None
    subgroup = (
        db.query(ItemSubgroup)
        .filter(ItemSubgroup.group_id == group.id)
        .filter(func.upper(ItemSubgroup.name) == subgroup_name)
        .first()
    )
    if subgroup is not None:
        rule = (
            db.query(ItemCategoryAccountRule)
            .filter(ItemCategoryAccountRule.is_active.is_(True))
            .filter(ItemCategoryAccountRule.group_code == group.code)
            .filter(ItemCategoryAccountRule.subgroup_code == subgroup.code)
            .first()
        )
        if rule is not None:
            return rule, subgroup
    rule = (
        db.query(ItemCategoryAccountRule)
        .filter(ItemCategoryAccountRule.is_active.is_(True))
        .filter(ItemCategoryAccountRule.group_code == group.code)
        .filter(ItemCategoryAccountRule.subgroup_code == "")
        .first()
    )
    return rule, subgroup


def policy_for(db: Session, *, subgroup_name: str | None, group_name: str | None = None,
               catalog_type: str | None = None) -> dict:
    subgroup = " ".join(str(subgroup_name or "").upper().split())
    group = " ".join(str(group_name or "").upper().split())
    rule, _subgroup_row = _rule_for(db, group, subgroup) if (db is not None and group) else (None, None)
    if rule is not None:
        treatment = rule.inventory_treatment
        return {
            "subgroup_name": subgroup or None,
            "group_name": group or None,
            "catalog_type": catalog_type,
            "source": "category",
            "suggested_treatment": treatment,
            "suggested_expense_account": _account_payload(rule.expense_account),
            "suggested_inventory_account": _account_payload(rule.inventory_account),
            "suggested_asset_account": _account_payload(rule.asset_account),
            "requires_choice": treatment in {"PER_RECEIPT", "REVIEW_REQUIRED"},
            "options": [],
            "note": "Default from the Item Master category. An explicit item or receipt choice wins.",
        }
    split = SPLIT_SUBGROUPS.get(subgroup)
    if split:
        options = [_account(db, code) for code in split]
        return {
            "subgroup_name": subgroup or None,
            "group_name": group or None,
            "catalog_type": catalog_type,
            "source": "history",
            "suggested_treatment": "PER_RECEIPT",
            "suggested_expense_account": None,
            "suggested_inventory_account": None,
            "suggested_asset_account": None,
            "requires_choice": True,
            "options": [option for option in options if option],
            "note": "History is split for this subgroup; choose stock or direct use per receiving.",
        }
    default = SUBGROUP_DEFAULTS.get(subgroup)
    if not default:
        return {
            "subgroup_name": subgroup or None,
            "group_name": group or None,
            "catalog_type": catalog_type,
            "source": "history",
            "suggested_treatment": None,
            "suggested_expense_account": None,
            "suggested_inventory_account": None,
            "suggested_asset_account": None,
            "requires_choice": False,
            "options": [],
            "note": "No dominant history for this subgroup; keep Review Required or choose manually.",
        }
    treatment, expense_code = default
    return {
        "subgroup_name": subgroup or None,
        "group_name": group or None,
        "catalog_type": catalog_type,
        "source": "history",
        "suggested_treatment": treatment,
        "suggested_expense_account": _account(db, expense_code),
        "suggested_inventory_account": None,
        "suggested_asset_account": None,
        "requires_choice": False,
        "options": [],
        "note": "Suggestion from dominant posted Direct Use history; not applied automatically.",
    }
