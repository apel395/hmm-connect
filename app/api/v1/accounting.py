from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session, selectinload

from app.core.database import get_db
from app.dependencies.auth import get_current_user
from app.dependencies.authorization import require_permission

from app.models.accounting_setting import AccountingSetting
from app.models.chart_of_account import ChartOfAccount
from app.models.item_category_account_rule import ItemCategoryAccountRule
from app.models.item_group import ItemGroup
from app.models.location import Location
from app.models.product import Product
from app.schemas.product import InventoryTreatment
from app.services.audit import record_audit
from app.services.item_category_backfill import apply_category_backfill, plan_category_backfill

class DirectCoaSettingsInput(BaseModel):
    input_vat_account_id: int | None = None
    accounts_payable_account_id: int | None = None
    grni_account_id: int | None = None
    purchase_discount_account_id: int | None = None
    withholding_tax_payable_account_id: int | None = None


DIRECT_COA_SETTING_FIELDS = {
    "input_vat_account_id": "INPUT_VAT_ACCOUNT",
    "accounts_payable_account_id": "ACCOUNTS_PAYABLE_ACCOUNT",
    "grni_account_id": "GRNI_ACCOUNT",
    "purchase_discount_account_id": "PURCHASE_DISCOUNT_ACCOUNT",
    "withholding_tax_payable_account_id": "WITHHOLDING_TAX_PAYABLE_ACCOUNT",
}

DIRECT_COA_SETTING_DESCRIPTIONS = {
    "INPUT_VAT_ACCOUNT": "Global direct COA for supplier-invoice input VAT",
    "ACCOUNTS_PAYABLE_ACCOUNT": "Global direct COA for supplier accounts payable",
    "GRNI_ACCOUNT": "Global direct COA for goods received not invoiced",
    "PURCHASE_DISCOUNT_ACCOUNT": "Global direct COA for purchase discounts",
    "WITHHOLDING_TAX_PAYABLE_ACCOUNT": "Global direct COA for withholding tax payable",
}


router = APIRouter(
    prefix="/accounting",
    tags=["Accounting"],
)


def _retired_legacy_read() -> None:
    raise HTTPException(
        410,
        "This unscoped legacy accounting endpoint is retired. "
        "Use /trial-balance or /general-ledger, which read posted journal lines "
        "and enforce organization-location access.",
    )


@router.get("/trial-balance", include_in_schema=False)
def legacy_trial_balance(
    current_user=Depends(require_permission("journal.view")),
):
    _retired_legacy_read()


@router.get("/general-ledger", include_in_schema=False)
def legacy_general_ledger(
    current_user=Depends(require_permission("journal.view")),
):
    _retired_legacy_read()


@router.get("/account-ledger/{account_id}", include_in_schema=False)
def legacy_account_ledger(
    account_id: int,
    current_user=Depends(require_permission("journal.view")),
):
    _retired_legacy_read()


def _validate_direct_setting_account(field_name: str, account: ChartOfAccount) -> None:
    if not account.is_active or not account.is_posting:
        raise HTTPException(422, "Direct COA mapping must use an active posting account")

    if field_name == "input_vat_account_id":
        valid = account.account_type == "ASSET" and account.normal_balance == "DEBIT"
        message = "Input VAT COA must be an active debit-balance posting asset"
    elif field_name in {
        "accounts_payable_account_id",
        "grni_account_id",
        "withholding_tax_payable_account_id",
    }:
        valid = account.account_type == "LIABILITY" and account.normal_balance == "CREDIT"
        labels = {
            "accounts_payable_account_id": "Accounts Payable",
            "grni_account_id": "GRNI",
            "withholding_tax_payable_account_id": "Withholding Tax Payable",
        }
        message = f"{labels[field_name]} COA must be an active credit-balance posting liability"
    else:
        valid = (
            account.account_type in {"INCOME", "EXPENSE"}
            and account.normal_balance == "CREDIT"
        )
        message = "Purchase Discount COA must be an active credit-balance posting income or contra-expense account"

    if not valid:
        raise HTTPException(422, message)


def _serialize_direct_coa_settings(db: Session) -> dict:
    rows = (
        db.query(AccountingSetting)
        .filter(AccountingSetting.setting_key.in_(DIRECT_COA_SETTING_FIELDS.values()))
        .all()
    )
    by_key = {row.setting_key: row.account_id for row in rows}
    result = {
        field_name: by_key.get(setting_key)
        for field_name, setting_key in DIRECT_COA_SETTING_FIELDS.items()
    }
    missing = [
        field_name
        for field_name, account_id in result.items()
        if account_id is None
    ]
    return {
        **result,
        "is_complete": not missing,
        "missing_settings": missing,
    }


@router.get("/direct-coa-settings")
def direct_coa_settings(
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("finance.manage")),
):
    return _serialize_direct_coa_settings(db)


@router.put("/direct-coa-settings")
def update_direct_coa_settings(
    data: DirectCoaSettingsInput,
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("finance.manage")),
):
    values = data.model_dump(exclude_none=True)
    if not values:
        raise HTTPException(422, "At least one direct COA setting is required")

    for field_name, account_id in values.items():
        account = db.get(ChartOfAccount, account_id)
        if not account:
            raise HTTPException(422, f"{field_name} references an unknown COA")
        _validate_direct_setting_account(field_name, account)

        setting_key = DIRECT_COA_SETTING_FIELDS[field_name]
        row = (
            db.query(AccountingSetting)
            .filter(AccountingSetting.setting_key == setting_key)
            .first()
        )
        if row:
            row.account_id = account.id
            row.description = DIRECT_COA_SETTING_DESCRIPTIONS[setting_key]
        else:
            db.add(
                AccountingSetting(
                    setting_key=setting_key,
                    account_id=account.id,
                    description=DIRECT_COA_SETTING_DESCRIPTIONS[setting_key],
                )
            )

    db.commit()
    return _serialize_direct_coa_settings(db)


# ---------------------------------------------------------------------------
# Item category accounting rules
# ---------------------------------------------------------------------------

CATEGORY_TREATMENTS = {"STOCK", "DIRECT_USE", "FIXED_ASSET", "NON_STOCK", "PER_RECEIPT", "REVIEW_REQUIRED"}


class CategoryRuleInput(BaseModel):
    group_code: str = Field(min_length=1, max_length=10)
    subgroup_code: str = Field(default="", max_length=10)
    inventory_treatment: InventoryTreatment = "PER_RECEIPT"
    expense_account_id: int | None = None
    inventory_account_id: int | None = None
    asset_account_id: int | None = None
    is_active: bool = True
    notes: str | None = Field(default=None, max_length=500)


class CategoryRulesInput(BaseModel):
    rules: list[CategoryRuleInput]


def _account_ref(account: ChartOfAccount | None) -> dict | None:
    if account is None:
        return None
    return {
        "id": account.id,
        "account_code": account.account_number,
        "account_name": account.account_name,
        "account_type": account.account_type,
        "normal_balance": account.normal_balance,
    }


def _rule_payload(rule: ItemCategoryAccountRule | None) -> dict:
    if rule is None:
        return {
            "id": None,
            "inventory_treatment": None,
            "expense_account": None,
            "inventory_account": None,
            "asset_account": None,
            "is_active": False,
            "notes": None,
        }
    return {
        "id": rule.id,
        "inventory_treatment": rule.inventory_treatment,
        "expense_account": _account_ref(rule.expense_account),
        "inventory_account": _account_ref(rule.inventory_account),
        "asset_account": _account_ref(rule.asset_account),
        "is_active": rule.is_active,
        "notes": rule.notes,
    }


def _category_tree(db: Session) -> dict:
    groups = (
        db.query(ItemGroup)
        .options(selectinload(ItemGroup.subgroups))
        .filter(ItemGroup.item_type == "BUY", ItemGroup.is_active.is_(True))
        .order_by(ItemGroup.code)
        .all()
    )
    rules = {
        (rule.group_code, (rule.subgroup_code or "")): rule
        for rule in db.query(ItemCategoryAccountRule).all()
    }
    usage_rows = (
        db.query(Product.group_code, Product.subgroup_code, func.count(Product.id))
        .filter(Product.item_type == "BUY", Product.is_active.is_(True))
        .group_by(Product.group_code, Product.subgroup_code)
        .all()
    )
    usage = {(group_code, subgroup_code or ""): count for group_code, subgroup_code, count in usage_rows}
    group_usage: dict[str, int] = {}
    for (group_code, _subgroup), count in usage.items():
        group_usage[group_code] = group_usage.get(group_code, 0) + count

    payload = []
    for group in groups:
        subgroups = []
        for subgroup in sorted(group.subgroups, key=lambda row: row.code):
            if not subgroup.is_active:
                continue
            subgroups.append({
                "id": subgroup.id,
                "code": subgroup.code,
                "name": subgroup.name,
                "usage_count": usage.get((group.code, subgroup.code), 0),
                "rule": _rule_payload(rules.get((group.code, subgroup.code))),
            })
        payload.append({
            "id": group.id,
            "code": group.code,
            "name": group.name,
            "usage_count": group_usage.get(group.code, 0),
            "rule": _rule_payload(rules.get((group.code, ""))),
            "subgroups": subgroups,
        })
    return {"groups": payload}


def _category_health(db: Session) -> dict:
    groups = (
        db.query(ItemGroup)
        .options(selectinload(ItemGroup.subgroups))
        .filter(ItemGroup.item_type == "BUY", ItemGroup.is_active.is_(True))
        .all()
    )
    rules = {
        (rule.group_code, (rule.subgroup_code or "")): rule
        for rule in db.query(ItemCategoryAccountRule).filter(ItemCategoryAccountRule.is_active.is_(True)).all()
    }

    def scopes():
        for group in groups:
            yield group.code, "", group.name, "group"
            for subgroup in group.subgroups:
                if subgroup.is_active:
                    yield group.code, subgroup.code, f"{group.name} / {subgroup.name}", "subgroup"

    total = 0
    configured = 0
    missing_expense = []
    missing_inventory = []
    missing_asset = []
    for group_code, subgroup_code, label, _kind in scopes():
        total += 1
        rule = rules.get((group_code, subgroup_code)) or rules.get((group_code, ""))
        if rule is None:
            missing_expense.append(label)
            missing_inventory.append(label)
            continue
        configured += 1
        treatment = rule.inventory_treatment
        if treatment != "FIXED_ASSET" and rule.expense_account_id is None:
            missing_expense.append(label)
        if treatment in {"STOCK", "PER_RECEIPT"} and rule.inventory_account_id is None:
            missing_inventory.append(label)
        if treatment == "FIXED_ASSET" and rule.asset_account_id is None:
            missing_asset.append(label)

    products = db.query(Product).filter(Product.item_type == "BUY", Product.is_active.is_(True))
    items_total = products.count()
    items_missing_expense = products.filter(Product.purchase_account_id.is_(None)).count()
    items_missing_inventory = products.filter(
        Product.inventory_treatment.in_(["STOCK", "PER_RECEIPT"]),
        Product.inventory_account_id.is_(None),
    ).count()
    items_review_required = products.filter(Product.inventory_treatment == "REVIEW_REQUIRED").count()

    location_mapping_keys = {
        row.setting_key
        for row in db.query(AccountingSetting)
        .filter(AccountingSetting.setting_key.like("LOCATION\\_%\\_INVENTORY\\_%"))
        .all()
    }
    locations_without_inventory = [
        {"id": location.id, "name": location.name}
        for location in db.query(Location).filter(Location.is_active.is_(True)).order_by(Location.name).all()
        if not any(key.startswith(f"LOCATION_{location.id}_INVENTORY_") for key in location_mapping_keys)
    ]

    checks = {
        "categories_missing_expense": len(missing_expense),
        "categories_missing_inventory": len(missing_inventory),
        "categories_missing_fixed_asset": len(missing_asset),
        "items_missing_expense": items_missing_expense,
        "items_missing_inventory": items_missing_inventory,
        "items_review_required": items_review_required,
        "locations_missing_inventory": len(locations_without_inventory),
    }
    return {
        "is_healthy": not any(checks.values()),
        "categories_total": total,
        "categories_configured": configured,
        "checks": checks,
        "categories_missing_expense": missing_expense[:25],
        "categories_missing_inventory": missing_inventory[:25],
        "categories_missing_fixed_asset": missing_asset[:25],
        "items_total": items_total,
        "locations_without_inventory": locations_without_inventory[:25],
    }


@router.get("/category-accounts")
def category_accounts(
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("finance.manage")),
):
    return {**_category_tree(db), "health": _category_health(db)}


@router.get("/category-accounts/health")
def category_accounts_health(
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("finance.manage")),
):
    return _category_health(db)


class CategoryBackfillInput(BaseModel):
    max_items: int | None = Field(default=None, ge=1, le=20000)


@router.get("/category-accounts/backfill")
def category_accounts_backfill_preview(
    sample_limit: int = Query(default=50, ge=0, le=200),
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("finance.manage")),
):
    """Show what the bulk fill would copy onto items, without writing."""
    return plan_category_backfill(db, sample_limit=sample_limit)


@router.post("/category-accounts/backfill")
def category_accounts_backfill(
    data: CategoryBackfillInput,
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("finance.manage")),
):
    """Copy category defaults onto items that have no explicit mapping."""
    result = apply_category_backfill(db, max_items=data.max_items)
    record_audit(
        db, current_user, "ITEM_CATEGORY_BACKFILL", "PRODUCT",
        f"Filled category accounting defaults on {result['items_updated']} items",
        after_data={
            "items_updated": result["items_updated"],
            "fields_updated": result["fields_updated"],
            "product_ids": result.pop("updated_product_ids", []),
        },
    )
    db.commit()
    return {**result, "health": _category_health(db)}


def _validate_category_account(kind: str, account: ChartOfAccount | None) -> None:
    if account is None:
        return
    if not account.is_active or not account.is_posting:
        raise HTTPException(422, f"{kind} must use an active posting account")
    if kind == "expense":
        valid = (
            account.account_type == "EXPENSE" and account.normal_balance == "DEBIT"
        ) or (
            account.account_type == "ASSET"
            and account.normal_balance == "DEBIT"
            and str(account.account_number or "").startswith("100-900-")
        )
        if not valid:
            raise HTTPException(422, "Category expense must be a debit-balance expense or operating-equipment asset")
        return
    valid = account.account_type == "ASSET" and account.normal_balance == "DEBIT"
    if kind == "inventory":
        valid = valid and str(account.account_number or "").startswith("100-300-")
    if not valid or account.account_subtype in {"BANK", "CASH", "PETTY_CASH", "CASH_AND_BANK"}:
        requirement = "a 100-300 inventory asset" if kind == "inventory" else "a non-cash fixed asset"
        raise HTTPException(422, f"Category {kind} must be {requirement}")


@router.put("/category-accounts")
def update_category_accounts(
    data: CategoryRulesInput,
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("finance.manage")),
):
    if not data.rules:
        raise HTTPException(422, "At least one category rule is required")

    groups = {
        group.code: group
        for group in db.query(ItemGroup).options(selectinload(ItemGroup.subgroups)).all()
    }
    changed = 0
    for item in data.rules:
        group = groups.get(item.group_code)
        if group is None:
            raise HTTPException(422, f"Unknown item group {item.group_code}")
        subgroup_code = (item.subgroup_code or "").strip()
        if subgroup_code and not any(row.code == subgroup_code for row in group.subgroups):
            raise HTTPException(422, f"Subgroup {subgroup_code} does not belong to group {item.group_code}")
        expense = db.get(ChartOfAccount, item.expense_account_id) if item.expense_account_id else None
        inventory = db.get(ChartOfAccount, item.inventory_account_id) if item.inventory_account_id else None
        asset = db.get(ChartOfAccount, item.asset_account_id) if item.asset_account_id else None
        _validate_category_account("expense", expense)
        _validate_category_account("inventory", inventory)
        _validate_category_account("asset", asset)

        rule = (
            db.query(ItemCategoryAccountRule)
            .filter(ItemCategoryAccountRule.group_code == item.group_code)
            .filter(ItemCategoryAccountRule.subgroup_code == subgroup_code)
            .first()
        )
        subgroup = next((row for row in group.subgroups if row.code == subgroup_code), None)
        before = None if rule is None else {
            "inventory_treatment": rule.inventory_treatment,
            "expense_account_id": rule.expense_account_id,
            "inventory_account_id": rule.inventory_account_id,
            "asset_account_id": rule.asset_account_id,
            "is_active": rule.is_active,
        }
        if rule is None:
            rule = ItemCategoryAccountRule(
                group_code=item.group_code,
                subgroup_code=subgroup_code,
                group_name=group.name,
                subgroup_name=subgroup.name if subgroup else None,
            )
            db.add(rule)
        rule.inventory_treatment = item.inventory_treatment
        rule.expense_account_id = item.expense_account_id
        rule.inventory_account_id = item.inventory_account_id
        rule.asset_account_id = item.asset_account_id
        rule.is_active = item.is_active
        rule.notes = item.notes
        rule.group_name = group.name
        rule.subgroup_name = subgroup.name if subgroup else None
        db.flush()
        changed += 1
        record_audit(
            db, current_user, "CATEGORY_ACCOUNT_RULE_UPDATED", "ACCOUNTING_SETTING",
            f"Updated accounting rule for {group.name}{f' / {subgroup.name}' if subgroup else ''}",
            entity_id=rule.id,
            before_data=before,
            after_data={
                "inventory_treatment": item.inventory_treatment,
                "expense_account_id": item.expense_account_id,
                "inventory_account_id": item.inventory_account_id,
                "asset_account_id": item.asset_account_id,
                "is_active": item.is_active,
            },
        )
    db.commit()
    return {**_category_tree(db), "health": _category_health(db), "updated": changed}
