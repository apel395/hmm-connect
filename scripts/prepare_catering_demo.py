#!/usr/bin/env python3
"""Prepare an isolated catering training workspace in DEMO_DATABASE_URL.

This script is deliberately destructive to the demo database only. It:

1. verifies the demo target is a different database and at the same Alembic head
   as the primary database;
2. truncates every demo table except alembic_version;
3. copies a read-only snapshot of primary master data into the demo database;
4. seeds 20 role-based demo users and catering billing defaults;
5. generates isolated catering sales, receiving, AP, GL, and PR approval training documents.

Never point DEMO_DATABASE_URL at DATABASE_URL. Run only on the EC2
administration host with --confirm-demo-reset after backing up the demo DB.
"""

from __future__ import annotations

import argparse
import os
import sys
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import MetaData, create_engine, func, insert, inspect, select, text, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import DATABASE_URL
from app.core.db_scope import DEMO_DB_KEY, normalize_db_key
from app.core.security import hash_password
from app.models.accounting_setting import AccountingSetting
from app.models.catering_billing import CateringLocationBilling
from app.models.customer import Customer
from app.models.department import Department
from app.models.department_outlet import DepartmentOutlet
from app.models.item_department import ItemDepartment
from app.models.location_department import LocationDepartment
from app.models.pos_operations import PosCashierSession, PosOutletPolicy, PosTable
from app.models.product import Product
from app.models.role import Role
from app.models.user import User
from app.schemas.catering_billing import CateringBilling, CateringLocationSettings
from app.schemas.pos_checkout import (
    CheckoutConfiguration,
    DiscountPreset,
    PaymentMethodSetting,
)
from app.schemas.sales_transaction import (
    SalesTransactionCreate,
    SalesTransactionItemIn,
    SalesTransactionPost,
)
from app.services import pos_checkout
from app.services.sales_transaction_service import SalesTransactionService

ZERO = Decimal("0.00")
MONEY = Decimal("0.01")

MASTER_TABLES = [
    "roles",
    "permissions",
    "role_permissions",
    "business_units",
    "locations",
    "departments",
    "chart_of_accounts",
    "suppliers",
    "products",
    "warehouses",
    "item_groups",
    "item_subgroups",
    "accounting_settings",
    "company_tax_profiles",
    "department_outlets",
    "fiscal_periods",
    "fiscal_accounts",
    "fiscal_account_mappings",
    "item_departments",
    "location_departments",
    "bank_accounts",
    "customers",
    "ar_invoice_layouts",
    "supplier_products",
    "fixed_asset_categories",
    "approval_workflows",
    "approval_workflow_steps",
]
USER_DEPENDENT_MASTER_TABLES = ["accounting_posting_rules", "financial_report_settings"]
DEMO_EXTENDED_MASTER_TABLES = {
    "customers",
    "departments",
    "products",
    "item_departments",
    "location_departments",
    "department_outlets",
}
GENERATED_TABLES = {"users", "user_roles"}

TRAINING_USERS = [
    ("demo", "Demo Shared User", ("SYSTEM_ADMINISTRATOR",), None, None, None),
    ("demo.admin", "Demo System Administrator", ("SYSTEM_ADMINISTRATOR",), None, None, None),
    ("demo.finance", "Demo Finance", ("FINANCE", "AP"), 2, None, 1),
    ("demo.ap", "Demo Accounts Payable", ("AP", "FINANCE"), 2, None, 1),
    ("demo.purchasing", "Demo Purchasing", ("PURCHASING",), 2, 1, 1),
    ("demo.ho-purchasing", "Demo HO Purchasing", ("HO_PURCHASING", "PURCHASING"), 2, None, 2),
    ("demo.warehouse", "Demo Warehouse", ("WAREHOUSE", "STORE"), 2, 1, 1),
    ("demo.store", "Demo Store", ("STORE",), 2, 1, 1),
    ("demo.chef", "Demo Chef", ("CHEF", "STORE"), 2, 1, 1),
    ("demo.gm", "Demo General Manager", ("GENERAL_MANAGER",), 2, 1, 1),
    ("demo.pmboss", "Demo Project Camp Boss", ("PM/CAMP_BOSS", "PURCHASING", "STORE", "WAREHOUSE"), 2, 1, 1),
    ("demo.department", "Demo Department", ("DEPARTMENT",), 2, 1, 1),
    ("demo.auditor", "Demo Auditor", ("AUDITOR",), 2, None, None),
    ("demo.viewer", "Demo Viewer", ("VIEWER",), 2, 1, 1),
    ("demo.batam", "Demo Batam", ("FINANCE", "PURCHASING", "STORE", "VIEWER", "WAREHOUSE"), 2, 1, 1),
    ("demo.pekanbaru", "Demo Pekanbaru", ("FINANCE", "PURCHASING", "STORE", "VIEWER", "WAREHOUSE"), 2, 2, 1),
    ("demo.duri", "Demo Duri", ("FINANCE", "PURCHASING", "STORE", "VIEWER", "WAREHOUSE"), 2, 3, 1),
    ("demo.zamped", "Demo Zamped", ("FINANCE", "PURCHASING", "STORE", "VIEWER", "WAREHOUSE"), 2, 4, 1),
    ("demo.rumin", "Demo Rumin", ("FINANCE", "PURCHASING", "STORE", "VIEWER", "WAREHOUSE"), 2, 6, 1),
    ("demo.hotel", "Demo Hotel", ("FINANCE", "PURCHASING", "STORE", "VIEWER", "WAREHOUSE"), 1, 8, 7),
]

DEMO_CUSTOMERS = [
    ("DEMO-CUST-01", "PT Mutiara Catering Training"),
    ("DEMO-CUST-02", "CV Boga Nusantara Training"),
    ("DEMO-CUST-03", "Hotel Mutiara Banquet Training"),
    ("DEMO-CUST-04", "PT Sejahtera Event Training"),
]

CATERING_LOCATIONS = [1, 2, 3, 4, 6, 9, 10, 11, 12, 13, 14, 15, 16]

CATERING_SERVICE_PRODUCT_ID = 7457
CATERING_REVENUE_ACCOUNT_ID = 324
RECEIVABLE_ACCOUNT_ID = 149
AP_SUSPENSE_ACCOUNT_ID = 304
ACCOUNTS_PAYABLE_ACCOUNT_ID = 230
BANK_ACCOUNT_ID = 130
DISCOUNT_ACCOUNT_ID = 340

DEMO_USERNAMES_FILE = Path(__file__).resolve().parents[1] / "config" / "demo_usernames.txt"
HOTEL_BUSINESS_UNIT_ID = 1
HOTEL_LOCATION_ID = 8
HOTEL_FNB_PARENT_DEPARTMENT_ID = 7
HOTEL_POS_REVENUE_ACCOUNT_ID = 31
HOTEL_POS_PRODUCT_CODE = "DEMO-FNB-01"
HOTEL_POS_OUTLET_CODE = "DEMO-FNB-01"
HOTEL_POS_OUTLET_NAME = "Demo Restaurant"
HOTEL_POS_CASHIER_USERNAME = "demo.hotel"

SALES_SCENARIOS = [
    (1, 1, 0, 1, "25,000,000.00", "2,500,000.00", True, "Batam catering service invoice"),
    (2, 2, 1, 2, "18,000,000.00", "0.00", True, "Pekanbaru catering service invoice"),
    (3, 3, 2, 1, "12,500,000.00", "625,000.00", True, "Duri catering service invoice"),
    (4, 4, 3, 2, "30,000,000.00", "1,500,000.00", True, "Zamped catering service invoice"),
    (6, 2, 1, 1, "9,750,000.00", "0.00", False, "Rumin draft catering invoice for practice"),
    (9, 3, 2, 2, "14,000,000.00", "700,000.00", False, "Kalimantan draft catering invoice for practice"),
]

PURCHASING_SCENARIOS = [
    {
        "location_id": 1, "warehouse_id": 8, "product_id": 4690, "supplier_id": 225,
        "quantity": Decimal("10"), "unit_price": Decimal("1250000.00"), "discount_rate": ZERO,
        "days_ago": 48, "receipt_status": "POSTED", "post_invoice": True, "pay": True,
    },
    {
        "location_id": 2, "warehouse_id": 9, "product_id": 4691, "supplier_id": 123,
        "quantity": Decimal("8"), "unit_price": Decimal("890000.00"), "discount_rate": Decimal("0.10"),
        "days_ago": 35, "receipt_status": "POSTED", "post_invoice": True, "pay": False,
    },
    {
        "location_id": 3, "warehouse_id": 12, "product_id": 4694, "supplier_id": 124,
        "quantity": Decimal("6"), "unit_price": Decimal("2400000.00"), "discount_rate": Decimal("0.05"),
        "days_ago": 20, "receipt_status": "DRAFT", "post_invoice": False, "pay": False,
    },
    {
        "location_id": 4, "warehouse_id": 10, "product_id": 4696, "supplier_id": 127,
        "quantity": Decimal("12"), "unit_price": Decimal("650000.00"), "discount_rate": ZERO,
        "days_ago": 12, "receipt_status": "POSTED", "post_invoice": True, "pay": False,
    },
]


def _database_name(url: str) -> str:
    return urlsplit(url).path.lstrip("/").split("/", 1)[0]


def _configured_training_usernames() -> set[str]:
    if not DEMO_USERNAMES_FILE.is_file():
        raise SystemExit(f"missing demo username allowlist: {DEMO_USERNAMES_FILE}")
    usernames = {
        item.strip()
        for item in DEMO_USERNAMES_FILE.read_text(encoding="utf-8").replace("\n", ",").split(",")
        if item.strip()
    }
    expected = {username for username, *_ in TRAINING_USERS}
    if len(usernames) != 20 or usernames != expected:
        raise SystemExit(
            f"{DEMO_USERNAMES_FILE} must contain exactly these 20 usernames: "
            f"{','.join(sorted(expected))}"
        )
    if any(name != name.lower() for name in usernames):
        raise SystemExit("demo usernames must be lower-case")
    return usernames


def _require_demo_target() -> str:
    url = settings.DEMO_DATABASE_URL
    if not url:
        raise SystemExit("DEMO_DATABASE_URL is required")
    if url == DATABASE_URL or _database_name(url) == _database_name(DATABASE_URL):
        raise SystemExit("DEMO_DATABASE_URL must point to a separate demo database")
    normalize_db_key(DEMO_DB_KEY)
    expected = _configured_training_usernames()
    if set(settings.demo_usernames) != expected:
        raise SystemExit(
            "DEMO_USERNAMES does not match config/demo_usernames.txt. "
            f"Expected: {','.join(sorted(expected))}"
        )
    return url


def _head(engine, label: str) -> set[str]:
    with engine.connect() as conn:
        versions = {row[0] for row in conn.execute(text("SELECT version_num FROM alembic_version"))}
    if not versions:
        raise SystemExit(f"{label} database has no Alembic head")
    return versions


def _count(engine, table: str) -> int:
    with engine.connect() as conn:
        return int(conn.execute(text(f"SELECT COUNT(*) FROM {table}")).scalar_one())


def _truncate_demo(engine) -> None:
    inspector = inspect(engine)
    tables = [name for name in inspector.get_table_names() if name != "alembic_version"]
    preparer = engine.dialect.identifier_preparer
    quoted = ", ".join(preparer.quote_identifier(name) for name in sorted(tables))
    with engine.begin() as conn:
        conn.execute(text(f"TRUNCATE TABLE {quoted} RESTART IDENTITY CASCADE"))
    print(f"demo_truncated_tables={len(tables)}")


def _master_metadata(engine) -> MetaData:
    metadata = MetaData()
    metadata.reflect(bind=engine)
    return metadata


def _copy_master_tables(primary_engine, demo_engine, tables: list[str], done: set[str]) -> None:
    src = _master_metadata(primary_engine)
    dst = _master_metadata(demo_engine)
    known = set(MASTER_TABLES) | set(USER_DEPENDENT_MASTER_TABLES) | GENERATED_TABLES

    for name in tables:
        table = dst.tables[name]
        refs = {
            fk.column.table.name
            for fk in table.foreign_keys
            if fk.column.table.name != name and fk.column.table.name in known
        }
        missing = sorted(refs - done)
        if missing:
            raise SystemExit(f"master copy order error: {name} needs {missing}")

        with primary_engine.connect() as source_conn:
            rows = [dict(row) for row in source_conn.execute(select(src.tables[name])).mappings()]
        rows = _adjust_copied_rows(name, rows)
        self_fks: dict[str, str] = {}
        for fk in table.foreign_keys:
            if fk.column.table.name == name:
                self_fks[fk.parent.name] = fk.column.name

        with demo_engine.begin() as conn:
            if rows:
                originals = []
                for row in rows:
                    originals.append({column: row[column] for column in self_fks})
                    for column in self_fks:
                        row[column] = None
                conn.execute(insert(table), rows)
                pk = next(iter(table.primary_key.columns)).name
                for row, values in zip(rows, originals):
                    if any(value is not None for value in values.values()):
                        conn.execute(
                            update(table).where(table.c[pk] == row[pk]).values(**values)
                        )
            _reset_sequence(conn, table)
        done.add(name)
        print(f"copied {name}: {len(rows)}")


def _adjust_copied_rows(table: str, rows: list[dict]) -> list[dict]:
    for row in rows:
        if table == "accounting_posting_rules":
            row["created_by_id"] = 1
        elif table == "financial_report_settings":
            row["updated_by_id"] = 1
    return rows


def _reset_sequence(conn, table) -> None:
    if "id" not in table.c:
        return
    qualified = table.fullname
    conn.execute(
        text(
            "SELECT setval(pg_get_serial_sequence(:tbl, 'id'), "
            f"COALESCE((SELECT MAX(id) FROM {qualified}), 1), "
            f"EXISTS (SELECT 1 FROM {qualified} LIMIT 1))"
        ),
        {"tbl": qualified},
    )


def _seed_users(engine, password: str) -> None:
    with Session(engine) as db:
        roles = {role.name: role for role in db.query(Role).all()}
        for index, (username, full_name, role_names, bu_id, loc_id, dep_id) in enumerate(TRAINING_USERS, 1):
            user = User(
                id=index,
                username=username,
                email=f"{username}@hmm.demo",
                full_name=full_name,
                password_hash=hash_password(password),
                is_active=True,
                default_business_unit_id=bu_id,
                default_location_id=loc_id,
                default_department_id=dep_id,
            )
            user.roles = [roles[name] for name in role_names]
            db.add(user)
        db.commit()
    print(f"seeded_users={len(TRAINING_USERS)}")


def _billing_configuration() -> dict:
    settings_model = CateringLocationSettings(
        customer_id=None,
        department_id=1,
        revenue_account_id=CATERING_REVENUE_ACCOUNT_ID,
        receivable_account_id=RECEIVABLE_ACCOUNT_ID,
        payment_term_days=30,
        service_product_ids=[CATERING_SERVICE_PRODUCT_ID],
        billing=CateringBilling(
            template="phr",
            title="INVOICE",
            company_address="PT Mutiara Merdeka Hotel - Project Catering",
            payment_instructions="Transfer to the company bank account within 30 days.",
            footer="Training demo document - not for billing.",
            signer_name="Demo Catering Manager",
            signer_position="Catering Manager",
        ),
    )
    payload = settings_model.model_dump(mode="json")
    payload["customer_id"] = None
    return payload


def _seed_catering_config(engine) -> list[int]:
    with Session(engine) as db:
        customer_ids = []
        for index, (code, name) in enumerate(DEMO_CUSTOMERS, 1):
            customer = Customer(
                customer_code=code,
                customer_name=name,
                is_active=True,
                address="Jl. Sudirman No. 1, Pekanbaru",
            )
            db.add(customer)
            db.flush()
            customer_ids.append(customer.id)

        configuration = _billing_configuration()
        configuration["customer_id"] = customer_ids[0]
        for location_id in CATERING_LOCATIONS:
            if db.get(Customer, customer_ids[0]) is None:
                raise SystemExit(f"missing demo customer {customer_ids[0]}")
            db.merge(
                CateringLocationBilling(
                    location_id=location_id,
                    configuration=configuration,
                )
            )
        db.commit()
    print(f"seeded_customers={len(customer_ids)} catering_locations={len(CATERING_LOCATIONS)}")
    return customer_ids


def _seed_hotel_pos_setup(engine) -> dict:
    with Session(engine) as db:
        parent = db.get(Department, HOTEL_FNB_PARENT_DEPARTMENT_ID)
        cashier = db.scalar(select(User).where(User.username == HOTEL_POS_CASHIER_USERNAME))
        if not parent or not parent.is_active or parent.business_unit_id != HOTEL_BUSINESS_UNIT_ID:
            raise SystemExit("Hotel Food & Beverage parent department is missing or inactive")
        if not cashier:
            raise SystemExit(f"demo cashier {HOTEL_POS_CASHIER_USERNAME} is missing")

        mapped = {
            row.setting_key: row.account_id
            for row in db.query(AccountingSetting).filter(
                AccountingSetting.setting_key.in_(
                    {"POS_CASH_ACCOUNT", "POS_CARD_ACCOUNT", "POS_TRANSFER_ACCOUNT"}
                )
            ).all()
        }
        required = ("POS_CASH_ACCOUNT", "POS_CARD_ACCOUNT", "POS_TRANSFER_ACCOUNT")
        missing = [key for key in required if not mapped.get(key)]
        if missing:
            raise SystemExit(f"missing POS payment accounting settings: {missing}")

        outlet = Department(
            code=HOTEL_POS_OUTLET_CODE,
            name=HOTEL_POS_OUTLET_NAME,
            is_active=True,
            business_unit_id=HOTEL_BUSINESS_UNIT_ID,
        )
        db.add(outlet)
        db.flush()

        product = Product(
            code=HOTEL_POS_PRODUCT_CODE,
            name="Demo F&B Set Menu",
            group_code="DEMO",
            group_name="Hotel F&B",
            subgroup_code="MEAL",
            subgroup_name="Set Menu",
            uom="SET",
            usage_uom="SET",
            conversion=Decimal("1"),
            cost_price=ZERO,
            selling_price=Decimal("150000.00"),
            catalog_type="HOTEL",
            inventory_treatment="NON_STOCK",
            item_type="SELL",
            sales_business_unit_id=HOTEL_BUSINESS_UNIT_ID,
            sales_location_id=HOTEL_LOCATION_ID,
            service_charge_rate=ZERO,
            pbjt_rate=ZERO,
            sales_ppn_rate=ZERO,
            pph23_rate=ZERO,
            tax_category="NONE",
            is_taxable=False,
            tax_rate=ZERO,
            is_active=True,
        )
        db.add(product)
        db.flush()

        configuration = CheckoutConfiguration(
            discount_presets=[
                DiscountPreset(
                    id="STAFF10",
                    name="Staff 10 percent",
                    kind="PERCENT",
                    value=Decimal("10.00"),
                )
            ],
            payment_methods=[
                PaymentMethodSetting(method="CASH", enabled=True, account_id=mapped["POS_CASH_ACCOUNT"]),
                PaymentMethodSetting(method="CARD", enabled=True, account_id=mapped["POS_CARD_ACCOUNT"]),
                PaymentMethodSetting(
                    method="BANK_TRANSFER",
                    enabled=True,
                    account_id=mapped["POS_TRANSFER_ACCOUNT"],
                ),
            ],
        ).model_dump(mode="json")

        db.add(
            DepartmentOutlet(
                department_id=outlet.id,
                parent_department_id=HOTEL_FNB_PARENT_DEPARTMENT_ID,
            )
        )
        db.add(LocationDepartment(location_id=HOTEL_LOCATION_ID, department_id=outlet.id))
        db.add(ItemDepartment(product_id=product.id, department_id=outlet.id))
        db.add(
            PosOutletPolicy(
                location_id=HOTEL_LOCATION_ID,
                department_id=outlet.id,
                order_mode="TABLE",
                checkout_settings=configuration,
            )
        )
        table = PosTable(
            location_id=HOTEL_LOCATION_ID,
            department_id=outlet.id,
            name="T01",
            seats=2,
            is_active=True,
        )
        db.add(table)
        db.add(
            PosTable(
                location_id=HOTEL_LOCATION_ID,
                department_id=outlet.id,
                name="T02",
                seats=4,
                is_active=True,
            )
        )
        session = PosCashierSession(
            location_id=HOTEL_LOCATION_ID,
            department_id=outlet.id,
            cashier_id=cashier.id,
            status="OPEN",
            opened_at=datetime.now(timezone.utc),
            opening_cash=Decimal("500000.00"),
        )
        db.add(session)
        db.commit()
        setup = {
            "department_id": outlet.id,
            "product_id": product.id,
            "table_id": table.id,
            "session_id": session.id,
            "cashier_id": cashier.id,
        }
    print(f"seeded_hotel_pos_outlet={setup['department_id']} pos_tables=2 checkout_presets=1")
    return setup


def _create_pos_documents(engine, setup: dict) -> None:
    with Session(engine) as db:
        cashier = db.get(User, setup["cashier_id"])
        if not cashier:
            raise SystemExit("demo hotel cashier is missing")
        _, _, version = pos_checkout.current(
            db, HOTEL_LOCATION_ID, setup["department_id"]
        )
        sale_date = date.today() - timedelta(days=1)
        data = SalesTransactionCreate(
            transaction_type="POS",
            sale_date=sale_date,
            location_id=HOTEL_LOCATION_ID,
            department_id=setup["department_id"],
            revenue_account_id=HOTEL_POS_REVENUE_ACCOUNT_ID,
            cashier_session_id=setup["session_id"],
            pos_table_id=setup["table_id"],
            guest_count=2,
            discount_preset_id="STAFF10",
            checkout_version=version,
            order_request_key=f"DEMO-HOTEL-POS-0001-{sale_date.isoformat()}",
            notes="Demo Hotel F&B table order",
            items=[
                SalesTransactionItemIn(
                    product_id=setup["product_id"],
                    quantity=Decimal("1"),
                    unit_price=Decimal("150000.00"),
                )
            ],
        )
        transaction = SalesTransactionService.create(db, data=data, user=cashier)
        SalesTransactionService.post(
            db,
            transaction_id=transaction.id,
            data=SalesTransactionPost(
                discount_preset_id="STAFF10",
                checkout_version=version,
                payment_method="CARD",
            ),
            user=cashier,
        )
    print(f"hotel_pos_sales_posted=1 hotel_pos_number={transaction.transaction_number}")


def _create_sales_documents(engine, customer_ids: list[int]) -> None:
    today = date.today()
    with Session(engine) as db:
        admin = db.get(User, 1)
        product = db.get(Product, CATERING_SERVICE_PRODUCT_ID)
        if not admin or not product:
            raise SystemExit("demo admin or catering SELL item is missing")

        posted = 0
        drafts = 0
        for index, (location_id, day_offset, customer_index, quantity, price, discount, should_post, notes) in enumerate(SALES_SCENARIOS, 1):
            sale_date = today - timedelta(days=day_offset)
            due_date = sale_date + timedelta(days=30)
            items = [
                SalesTransactionItemIn(
                    product_id=product.id,
                    quantity=Decimal(quantity),
                    unit_price=Decimal(str(price).replace(",", "")),
                    description="Catering service package",
                    registration_number=f"DEMO-{index:04d}",
                    service_period_from=sale_date,
                    service_period_to=sale_date + timedelta(days=14),
                    uom=product.uom,
                )
            ]
            data = SalesTransactionCreate(
                transaction_type="INVOICE",
                sale_date=sale_date,
                location_id=location_id,
                department_id=1,
                customer_id=customer_ids[customer_index - 1],
                invoice_due_date=due_date,
                receivable_account_id=RECEIVABLE_ACCOUNT_ID,
                revenue_account_id=CATERING_REVENUE_ACCOUNT_ID,
                billing_details=CateringBilling(
                    template="phr",
                    title="INVOICE",
                    footer="Training demo document - not for billing.",
                ),
                notes=notes,
                order_request_key=f"DEMO-CATERING-{index:04d}-{sale_date.isoformat()}",
                items=items,
            )
            transaction = SalesTransactionService.create(db, data=data, user=admin)
            if should_post:
                SalesTransactionService.post(
                    db,
                    transaction_id=transaction.id,
                    data=SalesTransactionPost(
                        customer_id=customer_ids[customer_index - 1],
                        invoice_due_date=due_date,
                        receivable_account_id=RECEIVABLE_ACCOUNT_ID,
                        revenue_account_id=CATERING_REVENUE_ACCOUNT_ID,
                        payment_method="BANK_TRANSFER",
                        discount_amount=Decimal(str(discount).replace(",", "")),
                    ),
                    user=admin,
                )
                posted += 1
            else:
                drafts += 1
    print(f"sales_invoices_posted={posted} sales_invoices_draft={drafts}")


def _doc_no(conn, metadata: MetaData, prefix: str, *, digits: int = 4, day: bool = False) -> str:
    table = metadata.tables["document_sequences"]
    stamp = date.today().strftime("%Y%m%d" if day else "%Y%m")
    key = f"{prefix}:{stamp}"
    current = conn.execute(
        select(table.c.current_value).where(table.c.sequence_key == key)
    ).scalar_one_or_none()
    if current is None:
        conn.execute(pg_insert(table).values(sequence_key=key, current_value=1))
        value = 1
    else:
        value = int(current) + 1
        conn.execute(
            update(table).where(table.c.sequence_key == key).values(current_value=value)
        )
    return f"{prefix}-{stamp}-{value:0{digits}d}"


def _insert(conn, metadata: MetaData, table_name: str, values: dict) -> int:
    table = metadata.tables[table_name]
    return int(conn.execute(insert(table).values(**values).returning(table.c.id)).scalar_one())


def _normalized_role_name(value: str) -> str:
    return "_".join(
        part
        for part in "".join(
            character if character.isalnum() else " " for character in value.upper()
        ).split()
        if part
    )


def _demo_user_id(username: str) -> int:
    return next(
        index
        for index, (name, *_rest) in enumerate(TRAINING_USERS, 1)
        if name == username
    )


def _demo_approver_id(role_name: str, location_id: int | None) -> int:
    normalized = _normalized_role_name(role_name)
    if normalized == "STORE":
        by_location = {
            1: "demo.store",
            2: "demo.pekanbaru",
            3: "demo.duri",
            4: "demo.zamped",
            6: "demo.rumin",
            8: "demo.hotel",
        }
        return _demo_user_id(by_location.get(location_id, "demo.store"))
    if normalized == "CHEF":
        return _demo_user_id("demo.chef")
    if normalized == "PM_CAMP_BOSS":
        return _demo_user_id("demo.pmboss")
    if normalized == "HO_PURCHASING":
        return _demo_user_id("demo.ho-purchasing")
    if normalized == "FINANCE":
        return _demo_user_id("demo.finance")
    if normalized == "GENERAL_MANAGER":
        return _demo_user_id("demo.gm")
    return _demo_user_id("demo.admin")


def _seed_pr_approval(
    conn,
    metadata: MetaData,
    *,
    requisition_id: int,
    location_id: int,
    created_by_id: int,
    created_at: datetime,
    approved: bool,
) -> int:
    workflow_id = conn.execute(
        select(metadata.tables["approval_workflows"].c.id).where(
            metadata.tables["approval_workflows"].c.code == "PR_APPROVAL"
        )
    ).scalar_one()
    location_name = conn.execute(
        select(metadata.tables["locations"].c.name).where(
            metadata.tables["locations"].c.id == location_id
        )
    ).scalar_one()
    steps = conn.execute(
        select(
            metadata.tables["approval_workflow_steps"].c.step_order,
            metadata.tables["approval_workflow_steps"].c.name,
            metadata.tables["roles"].c.name.label("role_name"),
        )
        .select_from(
            metadata.tables["approval_workflow_steps"].join(
                metadata.tables["roles"],
                metadata.tables["approval_workflow_steps"].c.approver_role_id
                == metadata.tables["roles"].c.id,
            )
        )
        .where(metadata.tables["approval_workflow_steps"].c.workflow_id == workflow_id)
        .order_by(metadata.tables["approval_workflow_steps"].c.step_order)
    ).mappings().all()
    if not steps:
        raise SystemExit("PR_APPROVAL workflow has no steps")
    first_order = min(step["step_order"] for step in steps)
    request_id = _insert(
        conn,
        metadata,
        "approval_requests",
        {
            "workflow_id": workflow_id,
            "entity_type": "PURCHASE_REQUISITION",
            "entity_id": requisition_id,
            "status": "APPROVED" if approved else "PENDING",
            "current_step_order": None if approved else first_order,
            "created_by_id": created_by_id,
            "created_at": created_at,
            "completed_at": created_at + timedelta(days=2) if approved else None,
        },
    )
    for index, step in enumerate(steps):
        _insert(
            conn,
            metadata,
            "approval_request_steps",
            {
                "approval_request_id": request_id,
                "step_order": step["step_order"],
                "name": step["name"],
                "approver_role_name": step["role_name"],
                "department_name": None,
                "location_name": location_name,
                "status": (
                    "APPROVED"
                    if approved
                    else ("PENDING" if step["step_order"] == first_order else "WAITING")
                ),
                "approved_by_id": (
                    _demo_approver_id(step["role_name"], location_id)
                    if approved
                    else None
                ),
                "decided_at": created_at + timedelta(days=1, hours=index) if approved else None,
                "decision_comment": "Approved for catering training" if approved else None,
            },
        )
    return request_id


def _journal(
    conn,
    metadata: MetaData,
    *,
    posting_date: date,
    reference_type: str,
    reference_id: int,
    reference_number: str,
    description: str,
    lines: list[tuple[int, Decimal, Decimal, str]],
    location_id: int,
    department_id: int,
    user_id: int,
    external_reference: str,
) -> int:
    journal_id = _insert(
        conn,
        metadata,
        "journal_entries",
        {
            "journal_number": _doc_no(conn, metadata, "JV", digits=4),
            "posting_date": posting_date,
            "status": "POSTED",
            "document_type": reference_type,
            "document_number": reference_number,
            "reference_type": reference_type,
            "reference_id": reference_id,
            "description": description,
            "created_by_id": user_id,
            "posted_by_id": user_id,
            "posted_at": datetime.now(timezone.utc),
            "source_type": "DEMO",
            "external_reference": external_reference,
            "fiscal_year": posting_date.year,
            "fiscal_period": posting_date.month,
            "business_unit_id": 2,
            "location_id": location_id,
            "department_id": department_id,
        },
    )
    journal_number = conn.execute(
        select(metadata.tables["journal_entries"].c.journal_number).where(
            metadata.tables["journal_entries"].c.id == journal_id
        )
    ).scalar_one()
    for number, (account_id, debit, credit, line_description) in enumerate(lines, 1):
        _insert(
            conn,
            metadata,
            "journal_lines",
            {
                "journal_entry_id": journal_id,
                "account_id": account_id,
                "debit": debit,
                "credit": credit,
                "description": line_description,
                "line_number": number,
                "business_unit_id": 2,
                "location_id": location_id,
                "department_id": department_id,
            },
        )
        conn.execute(
            insert(metadata.tables["general_ledger"]).values(
                journal_number=f"{journal_number}-{number}",
                posting_date=posting_date,
                fiscal_year=posting_date.year,
                fiscal_period=posting_date.month,
                account_id=account_id,
                debit=debit,
                credit=credit,
                journal_source="DEMO",
                document_type=reference_type,
                document_number=reference_number,
                reference_type=reference_type,
                reference_id=reference_id,
                reference_number=journal_number,
                description=line_description,
                created_by_id=user_id,
            )
        )
    return journal_id


def _ensure_inventory(conn, metadata: MetaData, *, product_id: int, warehouse_id: int, quantity: Decimal, unit_cost: Decimal) -> None:
    table = metadata.tables["inventory"]
    row = conn.execute(
        select(table.c.id, table.c.quantity, table.c.average_cost).where(
            table.c.product_id == product_id, table.c.warehouse_id == warehouse_id
        )
    ).mappings().first()
    if row is None:
        conn.execute(
            insert(table).values(
                product_id=product_id,
                warehouse_id=warehouse_id,
                quantity=quantity,
                average_cost=unit_cost,
            )
        )
        return
    old_quantity = Decimal(row["quantity"] or 0)
    old_cost = Decimal(row["average_cost"] or 0)
    new_quantity = old_quantity + quantity
    average = (
        ((old_quantity * old_cost) + (quantity * unit_cost)) / new_quantity
        if new_quantity
        else ZERO
    )
    conn.execute(
        update(table)
        .where(table.c.id == row["id"])
        .values(quantity=new_quantity, average_cost=average)
    )


def _create_training_pr(
    conn,
    metadata: MetaData,
    *,
    product: dict,
    quantity: Decimal,
    unit_price: Decimal,
    location_id: int,
    status: str,
    requested_by_id: int,
    notes: str,
    request_date: date,
    external_reference: str | None = None,
) -> int:
    gross = (quantity * unit_price).quantize(MONEY)
    requisition_id = _insert(
        conn,
        metadata,
        "purchase_requisitions",
        {
            "pr_number": _doc_no(conn, metadata, "PR", digits=5, day=True),
            "status": status,
            "request_date": request_date,
            "notes": notes,
            "total_amount": gross,
            "subtotal": gross,
            "tax_amount": ZERO,
            "source_type": "LIVE",
            "external_reference": external_reference,
            "department_id": 1,
            "location_id": location_id,
            "requested_by_id": requested_by_id,
            "business_unit_id": 2,
        },
    )
    _insert(
        conn,
        metadata,
        "purchase_requisition_items",
        {
            "purchase_requisition_id": requisition_id,
            "product_id": product["id"],
            "quantity": quantity,
            "estimated_price": unit_price,
            "total_price": gross,
            "is_taxable": False,
            "tax_rate": ZERO,
            "tax_amount": ZERO,
        },
    )
    return requisition_id


def _create_purchasing_documents(engine) -> None:
    metadata = _master_metadata(engine)
    today = date.today()
    receipts = 0
    invoices = 0
    payments = 0
    journals = 0

    with engine.begin() as conn:
        products = {
            row["id"]: dict(row)
            for row in conn.execute(select(metadata.tables["products"])).mappings()
        }
        for index, scenario in enumerate(PURCHASING_SCENARIOS, 1):
            location_id = scenario["location_id"]
            warehouse_id = scenario["warehouse_id"]
            product_id = scenario["product_id"]
            supplier_id = scenario["supplier_id"]
            product = products[product_id]
            inventory_account_id = product["inventory_account_id"]
            if not inventory_account_id:
                raise SystemExit(f"demo product {product_id} has no inventory account")

            quantity = scenario["quantity"]
            unit_price = scenario["unit_price"]
            gross = (quantity * unit_price).quantize(MONEY)
            discount = (gross * scenario["discount_rate"]).quantize(MONEY)
            net = (gross - discount).quantize(MONEY)
            posted_receipt = scenario["receipt_status"] == "POSTED"
            doc_date = today - timedelta(days=scenario["days_ago"])
            external_reference = f"CAT-DEMO-{index:04d}"

            pr_id = _create_training_pr(
                conn,
                metadata,
                product=product,
                quantity=quantity,
                unit_price=unit_price,
                location_id=location_id,
                status="APPROVED",
                requested_by_id=3,
                notes="Catering training requisition",
                request_date=doc_date,
                external_reference=external_reference,
            )
            _seed_pr_approval(
                conn,
                metadata,
                requisition_id=pr_id,
                location_id=location_id,
                created_by_id=3,
                created_at=datetime.combine(doc_date, datetime.min.time(), tzinfo=timezone.utc),
                approved=True,
            )

            po_id = _insert(
                conn,
                metadata,
                "purchase_orders",
                {
                    "po_number": _doc_no(conn, metadata, "PO", digits=5, day=True),
                    "currency": "IDR",
                    "supplier_id": supplier_id,
                    "department_id": 1,
                    "location_id": location_id,
                    "purchase_requisition_id": pr_id,
                    "status": "RECEIVED" if posted_receipt else "APPROVED",
                    "order_date": doc_date + timedelta(days=1),
                    "expected_date": doc_date + timedelta(days=6),
                    "total_amount": gross,
                    "subtotal": gross,
                    "tax_amount": ZERO,
                    "discount_amount": discount,
                    "notes": "Catering training purchase order",
                    "source_type": "LIVE",
                    "external_reference": external_reference,
                    "business_unit_id": 2,
                    "created_by_id": 3,
                },
            )
            po_item_id = _insert(
                conn,
                metadata,
                "purchase_order_items",
                {
                    "purchase_order_id": po_id,
                    "product_id": product_id,
                    "description": product["name"],
                    "uom": product["uom"],
                    "quantity": quantity,
                    "received_quantity": quantity if posted_receipt else ZERO,
                    "unit_price": unit_price,
                    "total_price": gross,
                    "is_taxable": False,
                    "tax_rate": ZERO,
                    "tax_amount": ZERO,
                },
            )

            receipt_date = doc_date + timedelta(days=7)
            receipt_id = _insert(
                conn,
                metadata,
                "goods_receipts",
                {
                    "receipt_number": _doc_no(conn, metadata, "GR", digits=5, day=True),
                    "status": scenario["receipt_status"],
                    "purchase_order_id": po_id,
                    "received_by_id": 3,
                    "received_at": datetime.combine(receipt_date, datetime.min.time(), tzinfo=timezone.utc),
                    "destination_type": "WAREHOUSE",
                    "warehouse_id": warehouse_id,
                    "receipt_type": "GOODS",
                    "notes": "Catering training receipt; total excludes purchase discount",
                    "source_type": "LIVE",
                    "external_reference": external_reference,
                    "delivery_note_number": f"SJ-CAT-DEMO-{index:04d}",
                    "business_unit_id": 2,
                    "location_id": location_id,
                    "department_id": 1,
                    "supplier_id": supplier_id,
                    "subtotal": gross,
                    "tax_amount": ZERO,
                    "total_amount": gross,
                    "supplier_document_total": gross,
                    "shipping_fee_amount": ZERO,
                    "admin_fee_amount": ZERO,
                    "other_fee_amount": ZERO,
                    "discount_amount": discount,
                    "discount_account_id": DISCOUNT_ACCOUNT_ID if discount > ZERO else None,
                },
            )
            receipt_item_id = _insert(
                conn,
                metadata,
                "goods_receipt_items",
                {
                    "goods_receipt_id": receipt_id,
                    "purchase_order_item_id": po_item_id,
                    "product_id": product_id,
                    "quantity": quantity,
                    "unit_cost": unit_price,
                    "is_taxable": False,
                    "tax_rate": ZERO,
                    "tax_amount": ZERO,
                    "destination_type": "WAREHOUSE",
                },
            )
            receipts += 1

            if not posted_receipt:
                continue

            receipt_journal_id = _journal(
                conn,
                metadata,
                posting_date=receipt_date,
                reference_type="GOODS_RECEIPT",
                reference_id=receipt_id,
                reference_number=f"GR-CAT-DEMO-{index:04d}",
                description="Catering training receiving",
                lines=[
                    (inventory_account_id, gross, ZERO, "Inventory received"),
                    (AP_SUSPENSE_ACCOUNT_ID, ZERO, gross, "AP suspense"),
                ],
                location_id=location_id,
                department_id=1,
                user_id=3,
                external_reference=external_reference,
            )
            journals += 1
            _ensure_inventory(
                conn,
                metadata,
                product_id=product_id,
                warehouse_id=warehouse_id,
                quantity=quantity,
                unit_cost=unit_price,
            )
            conn.execute(
                insert(metadata.tables["stock_movements"]).values(
                    product_id=product_id,
                    warehouse_id=warehouse_id,
                    goods_receipt_id=receipt_id,
                    movement_type="IN",
                    quantity=quantity,
                    unit_cost=unit_price,
                    reference_type="GOODS_RECEIPT",
                    reference_id=receipt_id,
                    notes="Catering training receipt",
                    goods_receipt_item_id=receipt_item_id,
                    purchase_order_id=po_id,
                    purchase_order_item_id=po_item_id,
                    business_unit_id=2,
                    location_id=location_id,
                    department_id=1,
                    inventory_account_id=inventory_account_id,
                    offset_account_id=AP_SUSPENSE_ACCOUNT_ID,
                    journal_entry_id=receipt_journal_id,
                    recorded_value=gross,
                )
            )

            if not scenario["post_invoice"]:
                continue

            invoice_date = receipt_date
            due_date = invoice_date + timedelta(days=30)
            invoice_id = _insert(
                conn,
                metadata,
                "supplier_invoices",
                {
                    "internal_invoice_number": _doc_no(conn, metadata, "INV", digits=5, day=True),
                    "supplier_invoice_number": f"CAT-SINV-{index:04d}",
                    "supplier_id": supplier_id,
                    "invoice_date": invoice_date,
                    "received_date": invoice_date,
                    "due_date": due_date,
                    "purchase_order_id": po_id,
                    "goods_receipt_id": receipt_id,
                    "department_id": 1,
                    "location_id": location_id,
                    "currency": "IDR",
                    "subtotal": gross,
                    "discount_amount": discount,
                    "tax_amount": ZERO,
                    "withholding_tax_amount": ZERO,
                    "total_amount": net,
                    "paid_amount": ZERO,
                    "balance_amount": net,
                    "payment_status": "UNPAID",
                    "status": "POSTED",
                    "notes": "Catering training supplier invoice",
                    "source_type": "LIVE",
                    "external_reference": external_reference,
                    "created_by_id": 3,
                    "posted_at": datetime.combine(invoice_date, datetime.min.time(), tzinfo=timezone.utc),
                    "business_unit_id": 2,
                    "supplier_document_total": gross,
                    "discount_account_id": DISCOUNT_ACCOUNT_ID if discount > ZERO else None,
                },
            )
            _insert(
                conn,
                metadata,
                "supplier_invoice_lines",
                {
                    "supplier_invoice_id": invoice_id,
                    "product_id": product_id,
                    "purchase_order_item_id": po_item_id,
                    "goods_receipt_item_id": receipt_item_id,
                    "description": product["name"],
                    "quantity": quantity,
                    "uom": product["uom"],
                    "unit_price": unit_price,
                    "line_amount": gross,
                    "account_id": inventory_account_id,
                    "department_id": 1,
                    "is_taxable": False,
                    "tax_rate": ZERO,
                    "tax_amount": ZERO,
                },
            )
            payable_id = _insert(
                conn,
                metadata,
                "account_payables",
                {
                    "supplier_id": supplier_id,
                    "purchase_order_id": po_id,
                    "invoice_number": f"CAT-SINV-{index:04d}",
                    "invoice_date": invoice_date,
                    "due_date": due_date,
                    "amount": net,
                    "status": "OPEN",
                    "paid_amount": ZERO,
                    "outstanding_amount": net,
                    "payment_status": "UNPAID",
                    "matched": True,
                    "match_status": "MATCHED",
                },
            )
            invoice_lines = [(inventory_account_id, net, ZERO, "Inventory net of discount")]
            if discount > ZERO:
                invoice_lines.append((DISCOUNT_ACCOUNT_ID, discount, ZERO, "Purchase discount"))
            invoice_lines.append((AP_SUSPENSE_ACCOUNT_ID, ZERO, gross, "Clear AP suspense"))
            _journal(
                conn,
                metadata,
                posting_date=invoice_date,
                reference_type="SUPPLIER_INVOICE",
                reference_id=invoice_id,
                reference_number=f"CAT-SINV-{index:04d}",
                description="Catering training supplier invoice",
                lines=invoice_lines,
                location_id=location_id,
                department_id=1,
                user_id=3,
                external_reference=external_reference,
            )
            journals += 1
            invoices += 1

            if not scenario["pay"]:
                continue

            payment_date = invoice_date + timedelta(days=14)
            payment_id = _insert(
                conn,
                metadata,
                "payments",
                {
                    "payment_number": _doc_no(conn, metadata, "PAY", digits=5, day=True),
                    "account_payable_id": payable_id,
                    "payment_date": payment_date,
                    "amount": net,
                    "payment_method": "BANK_TRANSFER",
                    "reference_number": f"CAT-TRF-{index:04d}",
                    "status": "POSTED",
                    "created_by_id": 3,
                    "supplier_id": supplier_id,
                    "payment_account_id": BANK_ACCOUNT_ID,
                    "currency": "IDR",
                    "source_type": "LIVE",
                    "external_reference": external_reference,
                    "approved_by_id": 3,
                    "posted_by_id": 3,
                    "approved_at": datetime.now(timezone.utc),
                    "posted_at": datetime.now(timezone.utc),
                    "business_unit_id": 2,
                    "location_id": location_id,
                    "department_id": 1,
                },
            )
            conn.execute(
                insert(metadata.tables["payment_allocations"]).values(
                    payment_id=payment_id,
                    supplier_invoice_id=invoice_id,
                    allocated_amount=net,
                )
            )
            payment_journal_id = _journal(
                conn,
                metadata,
                posting_date=payment_date,
                reference_type="SUPPLIER_PAYMENT",
                reference_id=payment_id,
                reference_number=f"CAT-TRF-{index:04d}",
                description="Catering training supplier payment",
                lines=[
                    (ACCOUNTS_PAYABLE_ACCOUNT_ID, net, ZERO, "Accounts payable"),
                    (BANK_ACCOUNT_ID, ZERO, net, "Bank payment"),
                ],
                location_id=location_id,
                department_id=1,
                user_id=3,
                external_reference=external_reference,
            )
            journals += 1
            payments += 1
            conn.execute(
                update(metadata.tables["payments"])
                .where(metadata.tables["payments"].c.id == payment_id)
                .values(journal_entry_id=payment_journal_id)
            )
            conn.execute(
                update(metadata.tables["supplier_invoices"])
                .where(metadata.tables["supplier_invoices"].c.id == invoice_id)
                .values(paid_amount=net, balance_amount=ZERO, payment_status="PAID")
            )
            conn.execute(
                update(metadata.tables["account_payables"])
                .where(metadata.tables["account_payables"].c.id == payable_id)
                .values(
                    paid_amount=net,
                    outstanding_amount=ZERO,
                    payment_status="PAID",
                    status="PAID",
                    last_payment_date=payment_date,
                )
            )

        pending_scenario = PURCHASING_SCENARIOS[0]
        pending_pr_id = _create_training_pr(
            conn,
            metadata,
            product=products[pending_scenario["product_id"]],
            quantity=Decimal("5"),
            unit_price=pending_scenario["unit_price"],
            location_id=pending_scenario["location_id"],
            status="PENDING_APPROVAL",
            requested_by_id=_demo_user_id("demo.department"),
            notes="Catering training approval practice at Batam",
            request_date=date.today(),
        )
        _seed_pr_approval(
            conn,
            metadata,
            requisition_id=pending_pr_id,
            location_id=pending_scenario["location_id"],
            created_by_id=_demo_user_id("demo.department"),
            created_at=datetime.now(timezone.utc),
            approved=False,
        )

    print(
        f"purchasing_receipts={receipts} supplier_invoices={invoices} "
        f"payments={payments} journals={journals} pending_approval_pr={pending_pr_id}"
    )


def _verify(primary_engine, demo_engine, primary_before: dict[str, int]) -> None:
    for table in MASTER_TABLES + USER_DEPENDENT_MASTER_TABLES:
        primary_count = _count(primary_engine, table)
        demo_count = _count(demo_engine, table)
        if table in DEMO_EXTENDED_MASTER_TABLES:
            if demo_count < primary_count:
                raise SystemExit(f"demo master lost primary rows: {table} {demo_count} < {primary_count}")
        elif primary_count != demo_count:
            raise SystemExit(f"master snapshot mismatch: {table} {demo_count} != {primary_count}")

    primary_after = {table: _count(primary_engine, table) for table in primary_before}
    if primary_after != primary_before:
        raise SystemExit(f"primary database changed unexpectedly: {primary_before} -> {primary_after}")

    with demo_engine.connect() as conn:
        usernames = set(conn.execute(select(func.lower(User.__table__.c.username))).scalars())
        expected = {name.lower() for name, *_ in TRAINING_USERS}
        if usernames != expected:
            raise SystemExit("demo user set does not match the 20 training accounts")

        unbalanced = conn.execute(
            text(
                "SELECT journal_entry_id, SUM(debit), SUM(credit) FROM journal_lines "
                "GROUP BY journal_entry_id HAVING SUM(debit) <> SUM(credit) LIMIT 5"
            )
        ).mappings().all()
        if unbalanced:
            raise SystemExit(f"unbalanced demo journals: {[dict(row) for row in unbalanced]}")

        gross = (
            "subtotal + tax_amount + COALESCE(shipping_fee_amount, 0) + "
            "COALESCE(admin_fee_amount, 0) + COALESCE(other_fee_amount, 0)"
        )
        bad_receipts = conn.execute(
            text(f"SELECT COUNT(*) FROM goods_receipts WHERE total_amount <> ({gross})")
        ).scalar_one()
        if bad_receipts:
            raise SystemExit(f"demo receiving totals still subtract discount: {bad_receipts}")

        bad_invoices = conn.execute(
            text(
                "SELECT COUNT(*) FROM supplier_invoices WHERE discount_amount > 0 "
                "AND total_amount <> subtotal - discount_amount + tax_amount + "
                "COALESCE(shipping_fee_amount,0) + COALESCE(admin_fee_amount,0) + "
                "COALESCE(other_fee_amount,0)"
            )
        ).scalar_one()
        if bad_invoices:
            raise SystemExit(f"demo supplier invoice totals are inconsistent: {bad_invoices}")

        approvals = dict(
            conn.execute(
                text("SELECT status, COUNT(*) FROM approval_requests GROUP BY status")
            ).all()
        )
        if approvals.get("APPROVED", 0) < len(PURCHASING_SCENARIOS):
            raise SystemExit(f"demo approved PR approval history is missing: {approvals}")
        if approvals.get("PENDING", 0) < 1:
            raise SystemExit(f"demo pending PR approval is missing: {approvals}")
        orphan_steps = conn.execute(
            text(
                "SELECT COUNT(*) FROM approval_request_steps s "
                "LEFT JOIN approval_requests r ON r.id = s.approval_request_id "
                "WHERE r.id IS NULL"
            )
        ).scalar_one()
        if orphan_steps:
            raise SystemExit(f"demo approval steps without a request: {orphan_steps}")

        sales = dict(
            conn.execute(
                text(
                    "SELECT status, COUNT(*) FROM sales_transactions GROUP BY status"
                )
            ).all()
        )
        print(f"verified_sales={sales}")

        expected_setup = {
            "catering_location_billing": len(CATERING_LOCATIONS),
            "pos_outlet_policies": 1,
            "pos_cashier_sessions": 1,
        }
        for table, expected in expected_setup.items():
            actual = conn.execute(text(f"SELECT COUNT(*) FROM {table}")).scalar_one()
            if actual != expected:
                raise SystemExit(f"demo setup mismatch: {table} {actual} != {expected}")
        pos_tables = conn.execute(text("SELECT COUNT(*) FROM pos_tables")).scalar_one()
        if pos_tables < 2:
            raise SystemExit(f"demo POS tables missing: {pos_tables}")
        posted_pos = conn.execute(
            text("SELECT COUNT(*) FROM sales_transactions WHERE transaction_type = 'POS' AND status = 'POSTED'")
        ).scalar_one()
        if posted_pos < 1:
            raise SystemExit("demo posted Hotel POS sale is missing")

    print("verification=PASS primary_untouched=True demo_journals_balanced=True")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--confirm-demo-reset",
        action="store_true",
        help="required acknowledgement that all demo data will be reset",
    )
    parser.add_argument(
        "--password",
        default=os.getenv("DEMO_TRAINING_PASSWORD", "12345"),
        help="password applied to all demo accounts (default: 12345)",
    )
    args = parser.parse_args()
    if not args.confirm_demo_reset:
        parser.error("pass --confirm-demo-reset after backing up the demo database")
    if len(args.password) < 5:
        parser.error("demo training password must be at least 5 characters")

    demo_url = _require_demo_target()
    primary_engine = create_engine(DATABASE_URL, future=True)
    demo_engine = create_engine(demo_url, future=True)

    primary_head = _head(primary_engine, "primary")
    demo_head = _head(demo_engine, "demo")
    if primary_head != demo_head:
        raise SystemExit(f"Alembic heads differ: primary={primary_head} demo={demo_head}")

    watched = ("users", "chart_of_accounts", "products", "goods_receipts", "supplier_invoices", "journal_entries")
    primary_before = {table: _count(primary_engine, table) for table in watched}

    _truncate_demo(demo_engine)
    done: set[str] = set()
    _copy_master_tables(
        primary_engine,
        demo_engine,
        [table for table in MASTER_TABLES if table not in USER_DEPENDENT_MASTER_TABLES],
        done,
    )
    _seed_users(demo_engine, args.password)
    _copy_master_tables(primary_engine, demo_engine, USER_DEPENDENT_MASTER_TABLES, done | GENERATED_TABLES)
    customer_ids = _seed_catering_config(demo_engine)
    _create_sales_documents(demo_engine, customer_ids)
    pos_setup = _seed_hotel_pos_setup(demo_engine)
    _create_pos_documents(demo_engine, pos_setup)
    _create_purchasing_documents(demo_engine)
    _verify(primary_engine, demo_engine, primary_before)

    print("\nDemo login accounts:")
    for username, *_ in TRAINING_USERS:
        print(f"  {username}")
    print(f"Password: {args.password}")
    print("All accounts route to DEMO_DATABASE_URL; primary data was not changed.")


if __name__ == "__main__":
    main()
