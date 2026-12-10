"""Advisory category defaults derived from real receiving history.

These are suggestions only. They never rewrite an existing item and never force
a treatment, because production legitimately splits several subgroups between
STOCK and DIRECT_USE. The UI pre-fills the common case and the user keeps the
final choice.
"""
from sqlalchemy.orm import Session

from app.models.chart_of_account import ChartOfAccount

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
    if not row:
        return None
    return {
        "id": row.id,
        "account_code": row.account_number,
        "account_name": row.account_name,
    }


def policy_for(db: Session, *, subgroup_name: str | None, group_name: str | None = None,
               catalog_type: str | None = None) -> dict:
    subgroup = " ".join(str(subgroup_name or "").upper().split())
    group = " ".join(str(group_name or "").upper().split())
    split = SPLIT_SUBGROUPS.get(subgroup)
    if split:
        options = [_account(db, code) for code in split]
        return {
            "subgroup_name": subgroup or None,
            "group_name": group or None,
            "catalog_type": catalog_type,
            "suggested_treatment": "PER_RECEIPT",
            "suggested_expense_account": None,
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
            "suggested_treatment": None,
            "suggested_expense_account": None,
            "requires_choice": False,
            "options": [],
            "note": "No dominant history for this subgroup; keep Review Required or choose manually.",
        }
    treatment, expense_code = default
    return {
        "subgroup_name": subgroup or None,
        "group_name": group or None,
        "catalog_type": catalog_type,
        "suggested_treatment": treatment,
        "suggested_expense_account": _account(db, expense_code),
        "requires_choice": False,
        "options": [],
        "note": "Suggestion from dominant posted Direct Use history; not applied automatically.",
    }
