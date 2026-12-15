#!/usr/bin/env python3
"""Seed historical catering POS invoices from the approved revenue workbook.

Dry run by default: it validates masters, accounts and accounting periods,
then prints exactly what it would create. Nothing is written until --apply.

  --apply      : create/verify the SELL items and Catering location defaults,
                 then create DRAFT POS INVOICE documents (external invoice
                 numbers) and DRAFT POS cash sales (generated historical
                 numbers) for one site and one service month
  --apply --post : additionally post the drafts to the journal, ledger and
                 AR. Revenue lands on the service month end (sale_date);
                 the legal invoice date is stored separately.

Safety:
  * One --site and one --month per invocation.
  * Blocked lines/groups are never guessed or zero-filled.
  * Idempotent: existing seeded transactions are verified and skipped.
  * An external invoice number that collides with a non-seed transaction
    stops the run instead of overwriting history.
  * Posted history is never edited.
"""
import argparse
from datetime import date
from decimal import Decimal
from hashlib import sha256
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))

from prepare_pos_invoices import SITES, build, plan_for, money  # noqa: E402

INVOICE_PROFILES = {
    "PB1_PPH23": dict(code="HCAT-PB1PPH", name="Catering Service (PB1 10% + PPh 23 2%)",
                      pbjt=Decimal("10"), pph23=Decimal("2")),
    "PPH23": dict(code="HCAT-PPH23", name="Catering Service (PPh 23 2%)",
                  pbjt=Decimal("0"), pph23=Decimal("2")),
    "PB1": dict(code="HCAT-PB1", name="Catering Service (PB1 10%)",
                pbjt=Decimal("10"), pph23=Decimal("0")),
    "NONE": dict(code="HCAT-NONE", name="Catering Service (No tax)",
                 pbjt=Decimal("0"), pph23=Decimal("0")),
}
CASH_PROFILES = {
    "CASH_ROKAN": dict(code="HCASH-ROKAN-{site}", name="Cash Sales Rokan Café",
                       stream="CASH_ROKAN"),
    "CASH_SNACK_BAR": dict(code="HCASH-SNACK-{site}", name="Cash Sales Snack Bar",
                           stream="CASH_SNACK_BAR"),
    "CASH_GEM_MART": dict(code="HCASH-GEM-{site}", name="Cash Sales Gem Mart",
                          stream="CASH_GEM_MART"),
    "CASH_MEDICAL": dict(code="HCASH-MED-{site}", name="Cash Sales Medical",
                         stream="CASH_MEDICAL"),
    "CASH_PENJUALAN": dict(code="HCASH-PENJ-{site}", name="Penjualan Cash",
                           stream="PENJUALAN_CASH"),
    "CASH_OTHER": dict(code="HCASH-OTHER-{site}", name="Cash Sales Other",
                       stream="OTHER"),
}
REVENUE_NUMBER = "400-110-100"
RECEIVABLE_NUMBER = "100-200-101"
PPH23_NUMBER = "100-500-102"
PBJT_NUMBER = "200-400-100"
CUSTOMER_CODE = "PHR"
DEPARTMENT_CODE = "01"


def source_key(digest, site, month, identifier):
    return "SHEET:" + sha256(f"{digest}|{site}|{month}|{identifier}".encode()).hexdigest()[:50]


def cash_document_number(site, month, row):
    return f"HIST-POS-{site}-{month[:7].replace('-', '')}-{int(row):04d}"


class PreflightError(RuntimeError):
    pass


def get_user(db, username):
    from app.models.user import User
    from app.dependencies.authorization import is_superuser
    query = db.query(User).filter(User.is_active.is_(True))
    user = query.filter(User.username == username).first() if username else None
    if user is None and username is None:
        user = next((row for row in query.all() if is_superuser(row)), None)
    if user is None:
        raise PreflightError(
            f"Active SYSTEM_ADMINISTRATOR user not found"
            + (f" for username {username!r}" if username else "")
        )
    if not is_superuser(user):
        raise PreflightError(f"{user.username} is not a SYSTEM_ADMINISTRATOR")
    return user


def get_location(db, site):
    from app.models.location import Location
    from app.models.business_unit import BusinessUnit
    info = SITES[site]
    location = (db.query(Location).filter(Location.code == info["location_code"]).first()
                or db.query(Location).filter(Location.name.ilike(info["location_name"])).first())
    if location is None or not location.is_active:
        raise PreflightError(f"Active location {info['location_code']} {info['location_name']} not found")
    unit = db.get(BusinessUnit, location.business_unit_id)
    if unit is None or not unit.is_active:
        raise PreflightError(f"Location {location.name} has no active business unit")
    if "hotel" in unit.name.casefold():
        raise PreflightError(f"Location {location.name} belongs to hotel unit {unit.name}, not catering")
    return location, unit


def get_department(db, location, unit):
    from app.models.department import Department
    from app.models.location_department import LocationDepartment
    department = db.query(Department).filter(
        Department.business_unit_id == unit.id,
        Department.code == DEPARTMENT_CODE,
        Department.is_active.is_(True),
    ).first()
    if department is None:
        department = db.query(Department).filter(
            Department.business_unit_id == unit.id,
            Department.code.in_(["1", "001"]),
            Department.is_active.is_(True),
        ).first()
    if department is None:
        raise PreflightError(f"Department {DEPARTMENT_CODE} not found in {unit.name}")
    link = db.query(LocationDepartment).filter_by(
        location_id=location.id, department_id=department.id).first()
    if link is None:
        raise PreflightError(f"Department {department.name} is not linked to {location.name}")
    return department


def get_account(db, number, label, account_types=None):
    from app.models.chart_of_account import ChartOfAccount
    account = db.query(ChartOfAccount).filter(ChartOfAccount.account_number == number).first()
    if account is None or not account.is_active or not account.is_posting:
        raise PreflightError(f"{label} account {number} is missing or not an active posting account")
    if isinstance(account_types, str):
        account_types = {account_types}
    if account_types and account.account_type not in account_types:
        raise PreflightError(
            f"{label} account {number} is {account.account_type}, expected {'/'.join(sorted(account_types))}")
    return account


def get_customer(db):
    from app.models.customer import Customer
    customer = db.query(Customer).filter(Customer.customer_code == CUSTOMER_CODE).first()
    if customer is None:
        customer = db.query(Customer).filter(Customer.customer_name.ilike(CUSTOMER_CODE)).first()
    if customer is None or not customer.is_active:
        raise PreflightError(f"Active customer {CUSTOMER_CODE} not found")
    return customer


def get_cash_account(db, explicit_number):
    from app.models.accounting_setting import AccountingSetting
    from app.models.chart_of_account import ChartOfAccount
    if explicit_number:
        account = get_account(db, explicit_number, "POS cash", "ASSET")
        return account, True
    setting = db.query(AccountingSetting).filter_by(setting_key="POS_CASH_ACCOUNT").first()
    if setting:
        account = db.get(ChartOfAccount, setting.account_id)
        if account and account.is_active and account.is_posting:
            return account, False
    return None, False


def product_specs(site, location, needs):
    """Return the profiles required for this plan, plus any cash outlet profiles."""
    specs = {}
    for key in needs:
        if key in INVOICE_PROFILES:
            specs[key] = {
                **INVOICE_PROFILES[key],
                "kind": "INVOICE", "catalog_type": "CATERING", "location_id": None,
            }
        elif key in CASH_PROFILES:
            spec = CASH_PROFILES[key]
            specs[key] = {
                "code": spec["code"].format(site=site),
                "name": spec["name"],
                "pbjt": Decimal("0"), "pph23": Decimal("0"),
                "kind": "CASH", "catalog_type": "CATERING", "location_id": location.id,
            }
    return specs


def ensure_product(db, spec, apply, report):
    from app.models.product import Product
    product = db.query(Product).filter(Product.code == spec["code"]).first()
    if product is not None:
        mismatches = []
        if product.item_type != "SELL":
            mismatches.append("item_type")
        if product.inventory_treatment != "NON_STOCK":
            mismatches.append("inventory_treatment")
        if product.catalog_type != spec["catalog_type"]:
            mismatches.append("catalog_type")
        if Decimal(product.pbjt_rate or 0) != spec["pbjt"]:
            mismatches.append("pbjt_rate")
        if Decimal(product.pph23_rate or 0) != spec["pph23"]:
            mismatches.append("pph23_rate")
        if spec["location_id"] is not None and product.sales_location_id not in (None, spec["location_id"]):
            mismatches.append("sales_location_id")
        if mismatches:
            raise PreflightError(
                f"Product {product.code} exists with a different contract: {', '.join(mismatches)}")
        report["products"].append({"code": product.code, "id": product.id, "action": "reused"})
        return product
    report["products"].append({"code": spec["code"], "id": None,
                               "action": "would_create" if not apply else "created"})
    if not apply:
        return None
    product = Product(
        code=spec["code"], name=spec["name"], group_code="HIST", group_name="Historical Catering",
        subgroup_code="", subgroup_name="", uom="PORSI", usage_uom="PORSI", conversion=1,
        catalog_type=spec["catalog_type"], item_type="SELL", inventory_treatment="NON_STOCK",
        selling_price=1, service_charge_rate=0, pbjt_rate=spec["pbjt"],
        sales_ppn_rate=0, pph23_rate=spec["pph23"], is_taxable=False, tax_rate=0,
        tax_category="NON_TAXABLE", sales_business_unit_id=None,
        sales_location_id=spec["location_id"], is_active=True,
    )
    db.add(product)
    db.flush()
    report["products"][-1]["id"] = product.id
    return product


def ensure_location_defaults(db, location, department, customer, revenue, receivable,
                             products, apply, report):
    from app.models.catering_billing import CateringLocationBilling
    configuration = {
        "customer_id": customer.id,
        "department_id": department.id,
        "revenue_account_id": revenue.id,
        "receivable_account_id": receivable.id,
        "payment_term_days": 30,
        "service_product_ids": sorted({p.id for p in products if p is not None}),
        "billing": {"template": "phr"},
    }
    row = db.get(CateringLocationBilling, location.id)
    before = dict(row.configuration or {}) if row else None
    current_services = set((before or {}).get("service_product_ids", []))
    merged = {
        **(before or {}),
        **configuration,
        "service_product_ids": sorted(current_services | set(configuration["service_product_ids"])),
        "billing": {**(before or {}).get("billing", {}), **configuration["billing"]},
    }
    changed = before != merged
    report["location_defaults"].append({
        "location_id": location.id, "action": "unchanged" if not changed else
        ("would_update" if not apply else "updated"),
        "service_product_ids": merged["service_product_ids"],
    })
    if apply and changed:
        if row is None:
            row = CateringLocationBilling(location_id=location.id, configuration=merged)
            db.add(row)
        else:
            row.configuration = merged
        db.flush()


def fiscal_periods(db, sale_dates):
    from app.models.fiscal_period import FiscalPeriod
    from app.services.fiscal_period_service import FiscalPeriodService
    today = FiscalPeriodService.business_today()
    result = {}
    for sale_date in sorted(set(sale_dates)):
        period = db.query(FiscalPeriod).filter(
            FiscalPeriod.start_date <= sale_date,
            FiscalPeriod.end_date >= sale_date,
        ).first()
        result[sale_date] = (period, today)
    return result


def check_periods(db, plan, allow_backdated, apply, user, report):
    periods = fiscal_periods(db, [date.fromisoformat(g["sale_date"]) for g in plan["groups"]
                                  if not g["blocked"]])
    blocked = []
    for sale_date, (period, today) in periods.items():
        if period is None:
            blocked.append({"sale_date": str(sale_date), "reason": "NO_FISCAL_PERIOD"})
            continue
        if period.is_closed or not period.is_open:
            blocked.append({"sale_date": str(sale_date),
                            "reason": f"PERIOD_{period.period_name}_CLOSED"})
            continue
        if sale_date < today and not period.allow_backdated_entries:
            if not allow_backdated:
                blocked.append({"sale_date": str(sale_date),
                                "reason": f"BACKDATED_DISABLED:{period.period_name}"})
                continue
            if apply:
                from app.services.audit import record_audit
                period.allow_backdated_entries = True
                record_audit(db, user, "FISCAL_PERIOD_BACKDATE_ENABLED", "FISCAL_PERIOD",
                             f"Enabled backdated entries for {period.period_name} for historical POS seed",
                             entity_id=period.id, before_data={"allow_backdated_entries": False},
                             after_data={"allow_backdated_entries": True})
                report["period_overrides"].append(period.period_name)
    report["period_checks"] = [{"sale_date": str(day), "period": period.period_name if period else None,
                                "open": bool(period and period.is_open and not period.is_closed),
                                "allow_backdated": bool(period and period.allow_backdated_entries)}
                               for day, (period, _) in sorted(periods.items())]
    return blocked


def seed_group(db, group, ctx, apply, report):
    from app.models.sales_transaction import SalesTransaction
    from app.schemas.sales_transaction import SalesTransactionCreate
    from app.services.sales_transaction_service import SalesTransactionService
    site, month = group["site"], group["month"]
    db_type = "INVOICE" if group["kind"] == "INVOICE" else "POS"
    document_number = (group["invoice_number"] if group["kind"] == "INVOICE"
                       else cash_document_number(site, month, group["lines"][0]["source_row"]))
    identifier = group["invoice_number"] or f"row-{group['lines'][0]['source_row']}"
    key = source_key(ctx["digest"], site, month, identifier)
    existing = db.query(SalesTransaction).filter_by(order_request_key=key).first()
    if existing is None:
        existing = db.query(SalesTransaction).filter_by(transaction_number=document_number).first()
        if existing is not None and group["kind"] == "INVOICE" and existing.order_request_key != key:
            raise PreflightError(
                f"External invoice number {group['invoice_number']} already belongs to "
                f"transaction {existing.id} ({existing.order_request_key or 'unmanaged'}); "
                "refusing to overwrite history")
    if existing is not None:
        mismatches = []
        if existing.transaction_type != db_type:
            mismatches.append(f"type={existing.transaction_type}")
        if Decimal(existing.total_amount or 0) != Decimal(group["net"]):
            mismatches.append(f"total={existing.total_amount}")
        if existing.sale_date != date.fromisoformat(group["sale_date"]):
            mismatches.append(f"sale_date={existing.sale_date}")
        if group["kind"] == "INVOICE":
            expected_invoice_date = date.fromisoformat(group["invoice_date"]) if group["invoice_date"] else None
            if existing.invoice_date != expected_invoice_date:
                mismatches.append(f"invoice_date={existing.invoice_date}")
        if mismatches:
            raise PreflightError(
                f"Existing transaction {existing.transaction_number} does not match the sheet: "
                + ", ".join(mismatches))
        report["groups"].append({"invoice_number": existing.transaction_number,
                                 "document_number": existing.transaction_number,
                                 "transaction_id": existing.id, "status": existing.status,
                                 "action": "already_seeded", "total": str(existing.total_amount)})
        return existing
    report["groups"].append({"invoice_number": group["invoice_number"],
                             "document_number": document_number,
                             "transaction_id": None,
                             "action": "would_create" if not apply else "created",
                             "total": group["net"]})
    if not apply:
        return None
    items = []
    for line in group["lines"]:
        product = ctx["products"].get(line["product_key"])
        if product is None:
            raise PreflightError(f"Product profile {line['product_key']} was not prepared")
        item = {
            "product_id": product.id, "quantity": Decimal("1"),
            "unit_price": Decimal(line["unit_price"]),
        }
        if group["kind"] == "INVOICE":
            item.update({
                "description": line["description"],
                "service_period_from": date.fromisoformat(line["service_period_from"]),
                "service_period_to": date.fromisoformat(line["service_period_to"]),
                "uom": "PORSI",
            })
        items.append(item)
    data = SalesTransactionCreate(
        transaction_type=db_type,
        location_id=ctx["location"].id,
        business_unit_id=ctx["unit"].id,
        department_id=ctx["department"].id,
        sale_date=date.fromisoformat(group["sale_date"]),
        invoice_date=date.fromisoformat(group["invoice_date"]) if group["invoice_date"] else None,
        invoice_due_date=date.fromisoformat(group["due_date"]) if group["due_date"] else None,
        customer_id=ctx["customer"].id if group["kind"] == "INVOICE" else None,
        receivable_account_id=ctx["receivable"].id if group["kind"] == "INVOICE" else None,
        notes=None,
        items=items,
    )
    transaction = SalesTransactionService.create(
        db, data=data, user=ctx["user"], document_number=document_number)
    transaction.order_request_key = key
    transaction.checkout_snapshot = {
        "source": "HISTORICAL_CATERING_SHEET",
        "source_sha256": ctx["digest"],
        "site": site,
        "service_month": month,
        "month_label": group["month_label"],
        "source_payment_date": group["source_payment_date"],
        "source_rows": [line["source_row"] for line in group["lines"]],
        "sheet_net": group["net"],
        "sheet_pb1": group["pb1"],
        "sheet_pph23": group["pph23"],
    }
    db.commit()
    report["groups"][-1]["transaction_id"] = transaction.id
    return transaction


def post_group(db, transaction, group, ctx, report):
    from app.schemas.sales_transaction import SalesTransactionPost
    from app.services.sales_transaction_service import SalesTransactionService
    if transaction.status == "POSTED":
        report["posting"].append({"invoice_number": transaction.transaction_number,
                                  "action": "already_posted"})
        return
    if transaction.status != "DRAFT":
        raise PreflightError(f"{transaction.transaction_number} is {transaction.status}, not DRAFT")
    if group["kind"] == "INVOICE":
        data = SalesTransactionPost(
            revenue_account_id=ctx["revenue"].id,
            customer_id=ctx["customer"].id,
            invoice_due_date=date.fromisoformat(group["due_date"]),
            receivable_account_id=ctx["receivable"].id,
        )
    else:
        data = SalesTransactionPost(
            revenue_account_id=ctx["revenue"].id,
            payment_method="CASH",
            payment_received=Decimal(transaction.total_amount or 0),
        )
    SalesTransactionService.post(
        db, transaction_id=transaction.id, data=data, user=ctx["user"])
    report["posting"].append({"invoice_number": transaction.transaction_number,
                              "action": "posted",
                              "total": str(transaction.total_amount)})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--file", required=True, type=Path)
    parser.add_argument("--site", required=True, choices=sorted(SITES))
    parser.add_argument("--month", required=True, help="Service month YYYY-MM (the sheet's Bulan)")
    parser.add_argument("--apply", action="store_true", help="write masters and drafts")
    parser.add_argument("--post", action="store_true", help="post the drafts (requires --apply)")
    parser.add_argument("--username", help="SYSTEM_ADMINISTRATOR username (default: first one)")
    parser.add_argument("--enable-backdated", action="store_true",
                        help="enable backdated entries on the service month when posting")
    parser.add_argument("--cash-account", help="account number for POS_CASH_ACCOUNT if not configured")
    parser.add_argument("--output", type=Path, help="write the JSON report here")
    args = parser.parse_args()
    if args.post and not args.apply:
        parser.error("--post requires --apply")
    month = date.fromisoformat(args.month + "-01" if len(args.month) == 7 else args.month).replace(day=1).isoformat()

    source_bytes = args.file.read_bytes()
    report = build(args.file, source_bytes)
    plan = plan_for(report, args.site, month)
    digest = report["source"]["sha256"]

    # Flatten the plan into seed groups, carrying totals needed by the seed.
    groups = []
    for group in plan["groups"]:
        if group["blocked"]:
            continue
        groups.append({**group, "seed_lines": None})
    needs = {line["product_key"] for group in groups for line in group["lines"]}

    result = {
        "mode": "APPLY" if args.apply else "DRY_RUN",
        "site": args.site, "month": month, "source_sha256": digest,
        "plan_totals": plan["totals"], "blocked_groups": plan["blocked_count"],
        "blocked": [{"kind": group["kind"], "invoice_number": group["invoice_number"],
                     "reasons": group["block_reasons"], "net": group["net"]}
                    for group in plan["groups"] if group["blocked"]],
        "products": [], "location_defaults": [], "period_checks": [],
        "period_overrides": [], "groups": [], "posting": [], "warnings": [],
    }

    if not groups:
        print(json.dumps({**result, "error": "No seedable groups"}, indent=2))
        return 1

    from app.core.database import SessionLocal
    with SessionLocal() as db:
        try:
            user = get_user(db, args.username)
            location, unit = get_location(db, args.site)
            department = get_department(db, location, unit)
            customer = get_customer(db)
            revenue = get_account(db, REVENUE_NUMBER, "Revenue", {"REVENUE", "INCOME"})
            receivable = get_account(db, RECEIVABLE_NUMBER, "Receivable", "ASSET")
            # Resolve the remaining posting accounts now so a missing mapping
            # never appears halfway through a multi-invoice run.
            get_account(db, PPH23_NUMBER, "PPh 23 asset", "ASSET")
            if any(Decimal(line["pb1"]) > 0 for group in groups for line in group["lines"]):
                get_account(db, PBJT_NUMBER, "PBJT liability", "LIABILITY")
            cash_account = None
            if any(group["kind"] == "POS_CASH" for group in groups):
                cash_account, _ = get_cash_account(db, args.cash_account)
                if cash_account is None:
                    raise PreflightError(
                        "POS cash posting needs POS_CASH_ACCOUNT or --cash-account <number>")

            # Always prepare all invoice tax profiles for this site; they are
            # shared across months via the location defaults.
            specs = product_specs(args.site, location, set(needs) | set(INVOICE_PROFILES))
            products = {}
            for key, spec in specs.items():
                products[key] = ensure_product(db, spec, args.apply, result)
            service_products = [products[key] for key in specs
                                if products.get(key) is not None]
            ensure_location_defaults(db, location, department, customer, revenue, receivable,
                                     service_products, args.apply, result)
            if args.apply:
                db.commit()

            ctx = {"user": user, "location": location, "unit": unit, "department": department,
                   "customer": customer, "revenue": revenue, "receivable": receivable,
                   "cash_account": cash_account, "products": products, "digest": digest}

            if args.post:
                blocked_periods = check_periods(db, plan, args.enable_backdated, args.apply, user, result)
                if blocked_periods:
                    result["blocked_periods"] = blocked_periods
                    raise PreflightError(
                        "Accounting periods are not ready for posting: "
                        + ", ".join(f"{b['sale_date']} {b['reason']}" for b in blocked_periods))
                if args.apply:
                    db.commit()

            for group in groups:
                transaction = seed_group(db, group, ctx, args.apply, result)
                if transaction is not None and args.post:
                    post_group(db, transaction, group, ctx, result)
            if args.apply:
                db.commit()
        except Exception:
            db.rollback()
            raise

    result["counts"] = {
        "groups": len(groups),
        "created": sum(1 for row in result["groups"] if row["action"] == "created"),
        "already_seeded": sum(1 for row in result["groups"] if row["action"] == "already_seeded"),
        "would_create": sum(1 for row in result["groups"] if row["action"] == "would_create"),
        "posted": sum(1 for row in result["posting"] if row["action"] == "posted"),
        "already_posted": sum(1 for row in result["posting"] if row["action"] == "already_posted"),
    }
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(result, indent=2, default=str), encoding="utf-8")
    print(json.dumps(result, indent=2, default=str))
    if not args.apply:
        print("DRY RUN: no database writes. Use --apply to create masters and drafts.")
    elif not args.post:
        print("DRAFTS COMMITTED. Review them in POS, then re-run with --post to post.")
    else:
        print("DRAFTS POSTED to the journal, ledger and AR.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
