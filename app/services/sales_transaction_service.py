from datetime import date, datetime, timezone
from decimal import Decimal, ROUND_HALF_UP

from fastapi import HTTPException
from sqlalchemy import inspect
from sqlalchemy.orm import Session

from app.dependencies.authorization import has_permission
from app.models.chart_of_account import ChartOfAccount
from app.models.location import Location
from app.models.product import Product
from app.models.sales_transaction import SalesTransaction, SalesTransactionLine
from app.models.user import User
from app.models.warehouse import Warehouse
from app.schemas.sales_transaction import (
    SalesTransactionCreate,
    SalesTransactionItemIn,
    SalesTransactionPost,
    SalesTransactionUpdate,
    SalesTransactionVoid,
)
from app.services.ar_invoice_service import invoice_party, create_receivable
from app.services.pos_tax import pbjt_account, pph23_account, pph23_profile, tax_profile
from app.services.pos_revenue import validate_revenue
from app.services.activity_service import ActivityService
from app.services.direct_coa_service import DirectCoaService
from app.services.document_number import next_document_number
from app.services.general_ledger import GeneralLedgerService
from app.services.location_access import apply_warehouse_scope, resolve_location_id, require_location_access
from app.models.business_unit import BusinessUnit
from app.models.department import Department
from app.services.organization_dimensions import validate_dimensions
from app.services.organization_access import business_unit_scope, department_scope, resolve_organization_access
from app.services.location_access import apply_location_scope
from app.models.journal_entry import JournalEntry
from app.models.journal_line import JournalLine

ZERO = Decimal("0")
MONEY = Decimal("0.01")

PAYMENT_ACCOUNT_SETTINGS = {
    "CASH": "POS_CASH_ACCOUNT",
    "CARD": "POS_CARD_ACCOUNT",
    "BANK_TRANSFER": "POS_TRANSFER_ACCOUNT",
}


class SalesTransactionService:
    @staticmethod
    def _require(user: User, permission_code: str) -> None:
        if not has_permission(user, permission_code):
            raise HTTPException(403, f"{permission_code} permission required")

    @staticmethod
    def scoped_query(db, user):
        query = apply_location_scope(db.query(SalesTransaction), SalesTransaction.location_id, user)
        unit = business_unit_scope(db, user)
        department = department_scope(user)
        if unit is not None:
            query = query.filter(SalesTransaction.business_unit_id == unit)
        if department is not None:
            query = query.filter(SalesTransaction.department_id == department)
        return query

    @staticmethod
    def _get(db: Session, transaction_id: int, *, lock: bool = False, user=None) -> SalesTransaction:
        query = SalesTransactionService.scoped_query(db, user).filter(SalesTransaction.id == transaction_id)
        query = query.with_for_update() if lock else query
        row = query.first()
        if not row:
            raise HTTPException(404, "POS sale not found")
        return row

    @staticmethod
    def _scoped_warehouse(db: Session, warehouse_id: int, user: User) -> Warehouse:
        warehouse = (
            apply_warehouse_scope(db.query(Warehouse), user)
            .filter(Warehouse.id == warehouse_id, Warehouse.is_active.is_(True))
            .first()
        )
        if not warehouse:
            raise HTTPException(404, "Active warehouse not found or outside your scope")
        if warehouse.location_id is None:
            raise HTTPException(409, "Warehouse must be assigned to a work location")
        return warehouse

    @classmethod
    def _master_dimensions(cls, db, data):
        from app.services import item_departments
        products = [db.get(Product, line.product_id) for line in data.items]
        if any(not p or p.item_type != "SELL" or not p.is_active for p in products):
            raise HTTPException(422, "Choose active SELL Item Master items")
        owners = item_departments.payloads(db, [p.id for p in products])
        from app.services.catering_billing import explicitly_shared
        shared = {p.id for p in products if data.transaction_type == "INVOICE" and data.location_id and explicitly_shared(db, p, data.location_id)}
        update = {}
        for field, values in (
            ("location_id", {p.sales_location_id for p in products if p.sales_location_id and p.id not in shared}),
            ("business_unit_id", {p.sales_business_unit_id for p in products if p.sales_business_unit_id}),
            ("department_id", {owners[p.id]["department_id"] for p in products if p.id in owners and p.id not in shared}),
        ):
            if len(values) > 1:
                raise HTTPException(422, "Menus from different sales locations, business units or departments require separate orders")
            if values:
                value = next(iter(values))
                if getattr(data, field) not in (None, value):
                    raise HTTPException(422, "Order sales context must follow SELL Item Master")
                update[field] = value
        return data.model_copy(update=update)

    @staticmethod
    def _dimensions(db: Session, warehouse: Warehouse | None, data, user=None) -> tuple[int, int, int | None]:
        location_id = resolve_location_id(user, data.location_id or (warehouse.location_id if warehouse else None))
        location = db.get(Location, location_id) if location_id else None
        if not location or not location.is_active:
            raise HTTPException(422, "Select an active sales location")
        if warehouse and warehouse.location_id != location.id:
            raise HTTPException(422, "Warehouse does not belong to the sales location")
        business_unit_id = data.business_unit_id or location.business_unit_id
        if not business_unit_id:
            raise HTTPException(422, "Sales location requires a business unit")
        scope = resolve_organization_access(db, user, location_id=location.id, business_unit_id=business_unit_id, department_id=data.department_id)
        validate_dimensions(db, business_unit_id, location.id, scope["department_id"], False)
        return business_unit_id, location.id, scope["department_id"]

    @staticmethod
    def _sell_item(db, product, transaction):
        if not product or not product.is_active or product.item_type != "SELL":
            raise HTTPException(422, "POS accepts active SELL Item Master items only")
        if product.inventory_treatment != "NON_STOCK":
            raise HTTPException(422, "SELL items must use NON_STOCK treatment")
        from app.services.catering_billing import explicitly_shared
        shared = transaction.transaction_type == "INVOICE" and explicitly_shared(db, product, transaction.location_id)
        if (not shared and product.sales_location_id not in (None, transaction.location_id)) or product.sales_business_unit_id not in (None, transaction.business_unit_id):
            raise HTTPException(422, "SELL item is unavailable at this sales location")
        unit = db.get(BusinessUnit, transaction.business_unit_id)
        catalog = "HOTEL" if unit and "hotel" in unit.name.casefold() else "CATERING"
        if product.catalog_type != catalog:
            raise HTTPException(422, "SELL item belongs to another item catalog")
        from app.services import item_departments
        department = item_departments.payloads(db, [product.id]).get(product.id, {}).get("department_id")
        if not shared and department is not None and department != transaction.department_id:
            raise HTTPException(422, "Choose the item's sales department / outlet")

    @staticmethod
    def _discount(subtotal: Decimal, discount: Decimal) -> Decimal:
        if discount < ZERO:
            raise HTTPException(422, "Discount cannot be negative")
        return min(Decimal(discount or 0), Decimal(subtotal or 0))

    @classmethod
    def _materialize_items(
        cls,
        db: Session,
        transaction: SalesTransaction,
        *,
        incoming: list[SalesTransactionItemIn],
    ) -> list[SalesTransactionLine]:
        seen: dict[int, set[tuple]] = {}
        materialized: list[SalesTransactionLine] = []
        for index, line in enumerate(incoming, start=1):
            product = db.get(Product, line.product_id)
            cls._sell_item(db, product, transaction)
            catering_invoice = transaction.transaction_type == "INVOICE" and product.catalog_type == "CATERING"
            if not catering_invoice and any(getattr(line, f) is not None for f in ("description", "registration_number", "service_period_from", "service_period_to", "uom")):
                raise HTTPException(422, "Custom service details are supported for Catering invoices only")
            tax_type, tax_rate = tax_profile(product)
            withholding_rate = pph23_profile(product)
            if transaction.transaction_type != "INVOICE" and withholding_rate > 0:
                raise HTTPException(422, "PPh 23 withholding applies to customer invoices only")
            tax_account = pbjt_account(db) if tax_type == "PBJT" else None
            quantity = Decimal(line.quantity)
            unit_price = (
                Decimal(line.unit_price)
                if line.unit_price is not None
                else Decimal(product.selling_price or 0)
            )
            if unit_price <= ZERO:
                raise HTTPException(400, f"Unit price for {product.code} must be greater than zero")
            comparison_price = unit_price.quantize(MONEY, rounding=ROUND_HALF_UP)
            comparison = (comparison_price, line.description or '', line.registration_number or '', line.service_period_from, line.service_period_to, line.uom or product.uom)
            if line.product_id in seen:
                catering_invoice = transaction.transaction_type == "INVOICE" and product.catalog_type == "CATERING"
                if not catering_invoice or comparison in seen[line.product_id]:
                    raise HTTPException(400, "Use quantity for matching-price items; separate prices are supported for Catering invoices")
            seen.setdefault(line.product_id, set()).add(comparison)
            gross = (quantity * unit_price).quantize(MONEY, rounding=ROUND_HALF_UP)
            tax_amount = (gross * tax_rate / Decimal("100")).quantize(MONEY, rounding=ROUND_HALF_UP) if tax_rate > 0 else ZERO
            withholding_amount = (gross * withholding_rate / Decimal("100")).quantize(MONEY, rounding=ROUND_HALF_UP) if withholding_rate > 0 else ZERO
            materialized.append(
                SalesTransactionLine(
                    product_id=product.id,
                    line_number=index,
                    quantity=quantity,
                    unit_price=unit_price,
                    service_charge_rate=Decimal(product.service_charge_rate or 0),
                    service_charge_amount=(gross * Decimal(product.service_charge_rate or 0) / 100).quantize(MONEY, rounding=ROUND_HALF_UP),
                    tax_type=tax_type,
                    tax_account_id=tax_account.id if tax_account else None,
                    tax_rate=tax_rate,
                    tax_amount=tax_amount,
                    pph23_rate=withholding_rate,
                    pph23_amount=withholding_amount,
                    line_amount=gross,
                    unit_cost=ZERO,
                    uom=line.uom if catering_invoice and line.uom else product.uom,
                    description=(line.description or product.name) if catering_invoice else None,
                    registration_number=line.registration_number if catering_invoice else None,
                    service_period_from=line.service_period_from if catering_invoice else None,
                    service_period_to=line.service_period_to if catering_invoice else None,
                )
            )
        return materialized

    @staticmethod
    def _totals(lines: list[SalesTransactionLine], discount: Decimal, is_invoice: bool = False) -> dict:
        subtotal = sum((Decimal(line.line_amount or 0) for line in lines), ZERO)
        discount = min(discount, subtotal)
        # PBJT follows the amount charged: item value after allocated discount,
        # plus service charge. The saved rate/account are never read from the
        # current Item Master when an existing draft is posted.
        # PPh 23 is customer withholding on the same discounted service value;
        # it reduces the receivable, never the revenue or the tax charged.
        allocated = ZERO
        for index, line in enumerate(lines):
            share = ((discount * Decimal(line.line_amount or 0) / subtotal).quantize(MONEY, rounding=ROUND_HALF_UP)
                     if subtotal else ZERO)
            share = min(max(ZERO, share), discount - allocated)
            if index == len(lines) - 1:
                share = discount - allocated
            allocated += share
            withheld_base = max(ZERO, Decimal(line.line_amount or 0) - share)
            if line.tax_type == "PBJT":
                base = withheld_base + Decimal(line.service_charge_amount or 0)
                line.tax_amount = (base * Decimal(line.tax_rate or 0) / 100).quantize(MONEY, rounding=ROUND_HALF_UP)
            if is_invoice:
                line.pph23_amount = (withheld_base * Decimal(line.pph23_rate or 0) / 100).quantize(MONEY, rounding=ROUND_HALF_UP)
            else:
                line.pph23_amount = ZERO
        tax_amount = sum((Decimal(line.tax_amount or 0) for line in lines), ZERO)
        pph23_amount = sum((Decimal(line.pph23_amount or 0) for line in lines), ZERO)
        service_charge = sum((Decimal(getattr(line, "service_charge_amount", 0) or 0) for line in lines), ZERO)
        total = (subtotal - discount + tax_amount + service_charge - pph23_amount).quantize(MONEY)
        return {
            "subtotal": subtotal,
            "discount": discount,
            "service_charge_amount": service_charge,
            "tax_amount": tax_amount,
            "pph23_amount": pph23_amount,
            "total": total,
        }

    @classmethod
    def create(cls, db: Session, *, data: SalesTransactionCreate, user: User,
               document_number: str | None = None) -> SalesTransaction:
        cls._require(user, "pos.sell")
        if document_number is not None:
            document_number = document_number.strip()
            if not document_number or len(document_number) > 50:
                raise HTTPException(422, "Document number must be 1-50 characters")
            if db.query(SalesTransaction).filter_by(transaction_number=document_number).first():
                raise HTTPException(409, "Document number already exists")
        if data.invoice_date and data.transaction_type != "INVOICE":
            raise HTTPException(422, "Invoice date applies to customer invoices only")
        if data.cashier_session_id:
            from app.services.pos_operations import shift_access
            shift_access(db, data.cashier_session_id, user, lock=True, owner=True)
        if data.order_request_key:
            existing = db.query(SalesTransaction).filter_by(order_request_key=data.order_request_key).with_for_update().first()
            if existing:
                cls._get(db, existing.id, user=user)
                incoming = [(r.product_id, Decimal(r.quantity), Decimal(r.unit_price) if r.unit_price is not None else None) for r in data.items]
                saved = [(r.product_id, Decimal(r.quantity), Decimal(r.unit_price)) for r in existing.lines]
                same_lines = len(incoming)==len(saved) and all(a[:2]==b[:2] and (a[2] is None or a[2]==b[2]) for a,b in zip(incoming,saved))
                if data.checkout_version is not None and ((existing.checkout_snapshot or {}).get('version') != data.checkout_version or ((existing.checkout_snapshot or {}).get('discount_preset') or {}).get('id') != data.discount_preset_id):
                    raise HTTPException(409, 'Order retry key belongs to different checkout choices')
                if existing.guest_count != data.guest_count or existing.created_by_id != user.id or not same_lines or (data.sale_date is not None and existing.sale_date != data.sale_date) or existing.customer_id != data.customer_id or (data.revenue_account_id is not None and existing.revenue_account_id != data.revenue_account_id) or existing.notes != data.notes or (existing.location_id,existing.department_id,existing.cashier_session_id,existing.pos_table_id,existing.event_name,existing.transaction_type)!=(data.location_id,data.department_id,data.cashier_session_id,data.pos_table_id,(data.event_name or '').strip() or None,data.transaction_type):
                    raise HTTPException(409, 'Order retry key belongs to different order details')
                return existing
        requested_department_id = data.department_id
        if not data.warehouse_id:
            nullable = next(c["nullable"] for c in inspect(db.connection()).get_columns("sales_transactions") if c["name"] == "warehouse_id")
            if not nullable:
                raise HTTPException(503, "Apply the 20261021_pos_sell_catalog migration on EC2 before creating a location-based sale")
        data = cls._master_dimensions(db, data)
        warehouse = cls._scoped_warehouse(db, data.warehouse_id, user) if data.warehouse_id else None
        business_unit_id, location_id, department_id = cls._dimensions(db, warehouse, data, user)
        # Hotel revenue centers must be explicitly chosen rather than inferred
        # from an Item Master assignment, including when the location is inferred.
        from app.models.department_outlet import DepartmentOutlet
        from app.models.location_department import LocationDepartment
        from app.services import department_outlets
        hotel_unit = db.get(BusinessUnit, business_unit_id)
        if hotel_unit and "hotel" in hotel_unit.name.casefold() and department_outlets.available(db):
            outlets = (db.query(DepartmentOutlet.department_id)
                .join(LocationDepartment, LocationDepartment.department_id == DepartmentOutlet.department_id)
                .join(Department, Department.id == DepartmentOutlet.department_id)
                .filter(LocationDepartment.location_id == location_id, Department.is_active.is_(True)).all())
            if outlets and requested_department_id not in {row.department_id for row in outlets}:
                raise HTTPException(422, "Choose the hotel outlet before starting a POS order")
        if hotel_unit and "hotel" in hotel_unit.name.casefold() and data.transaction_type == "POS":
            # No fallback to an overhead department when no outlets have been set up.
            from app.services.pos_operations import outlet
            outlet(db, user, location_id, requested_department_id)
        revenue = validate_revenue(db, db.get(ChartOfAccount, data.revenue_account_id), business_unit_id) if data.revenue_account_id else None
        transaction = SalesTransaction(
            revenue_account_id=revenue.id if revenue else None,
            invoice_due_date=data.invoice_due_date,
            receivable_account_id=data.receivable_account_id,
            transaction_number=document_number or next_document_number(db, "INV" if data.transaction_type == "INVOICE" else "POS", digits=5, day=True),
            status="DRAFT",
            transaction_type=data.transaction_type,
            table_number=data.table_number if data.transaction_type == "POS" else None,
            sale_date=data.sale_date or date.today(),
            invoice_date=data.invoice_date if data.transaction_type == "INVOICE" else None,
            warehouse_id=warehouse.id if warehouse else None,
            customer_id=data.customer_id,
            business_unit_id=business_unit_id,
            location_id=location_id,
            department_id=department_id,
            notes=data.notes,
            created_by_id=user.id,
        )
        from app.services.catering_billing import snapshot
        transaction.billing_details = snapshot(db, transaction, data.billing_details)
        from app.services.pos_operations import bind_order
        bind_order(db, transaction, data, user)
        if data.items:
            transaction.lines = cls._materialize_items(db, transaction, incoming=data.items)
            from app.services.pos_checkout import draft_discount
            discount = draft_discount(db,transaction,data,sum((Decimal(line.line_amount) for line in transaction.lines),ZERO))
            transaction.discount_amount = discount
            totals = cls._totals(transaction.lines, discount, transaction.transaction_type == "INVOICE")
            transaction.subtotal = totals["subtotal"]
            transaction.service_charge_amount = totals["service_charge_amount"]
            transaction.tax_amount = totals["tax_amount"]
            transaction.pph23_amount = totals["pph23_amount"]
            transaction.total_amount = totals["total"]
        db.add(transaction)
        db.flush()
        ActivityService.log(
            db=db,
            user=user,
            action="CREATE",
            entity_type="SALES_TRANSACTION",
            entity_id=transaction.id,
            summary=f"Created {transaction.transaction_number}",
            document_type="POS",
            document_number=transaction.transaction_number,
            document_status=transaction.status,
            reference_document=warehouse.code if warehouse else None,
            details={"warehouse_id": warehouse.id if warehouse else None, "item_count": len(transaction.lines), "guest_count":transaction.guest_count},
        )
        db.commit()
        db.refresh(transaction)
        return transaction

    @classmethod
    def update(
        cls,
        db: Session,
        *,
        transaction: SalesTransaction,
        data: SalesTransactionUpdate,
        user: User,
    ) -> SalesTransaction:
        cls._require(user, "pos.sell")
        if transaction.status != "DRAFT":
            raise HTTPException(409, "Only draft POS sales can be edited")
        from app.services.pos_operations import assert_open_order
        assert_open_order(db, transaction, user)
        old_location = transaction.location_id
        old_department = transaction.department_id
        old_billing = transaction.billing_details
        if "location_id" in data.model_fields_set or "department_id" in data.model_fields_set:
            from app.services.catering_billing import catering_location
            if transaction.transaction_type != "INVOICE" or transaction.cashier_session_id or transaction.warehouse_id or transaction.journal_entry_id:
                raise HTTPException(409, "Only unposted Catering invoice drafts can change location")
            catering_location(db, user, old_location, old_department)
            target = catering_location(db, user, data.location_id or old_location, data.department_id)
            from app.models.account_receivable import AccountReceivable
            if db.query(AccountReceivable).filter_by(source_sale_id=transaction.id).first():
                raise HTTPException(409, "An invoice with an AR entry cannot change location")
            context = SalesTransactionCreate(transaction_type="INVOICE", location_id=target.id, department_id=data.department_id, items=data.items)
            context = cls._master_dimensions(db, context)
            unit_id, loc_id, dept_id = cls._dimensions(db, None, context, user)
            transaction.business_unit_id, transaction.location_id, transaction.department_id = unit_id, loc_id, dept_id
        before = {"guest_count":transaction.guest_count,"location_id":old_location,"department_id":old_department,"billing_details":old_billing,"checkout_snapshot":transaction.checkout_snapshot,"customer_id":transaction.customer_id,"invoice_due_date":str(transaction.invoice_due_date) if transaction.invoice_due_date else None,"revenue_account_id":transaction.revenue_account_id,
            "items":[{"product_id":r.product_id,"quantity":str(r.quantity),"unit_price":str(r.unit_price),"description":r.description,"registration_number":r.registration_number,"service_period_from":str(r.service_period_from) if r.service_period_from else None,"service_period_to":str(r.service_period_to) if r.service_period_to else None,"uom":r.uom,"tax_rate":str(r.tax_rate),"service_charge_rate":str(r.service_charge_rate)} for r in transaction.lines]}
        from app.services.pos_operations import update_guest_count
        update_guest_count(db, transaction, data)
        if data.invoice_due_date is not None:
            transaction.invoice_due_date=data.invoice_due_date
        if data.receivable_account_id is not None:
            transaction.receivable_account_id=data.receivable_account_id
        if data.revenue_account_id is not None:
            transaction.revenue_account_id = validate_revenue(db, db.get(ChartOfAccount, data.revenue_account_id), transaction.business_unit_id).id
        if data.sale_date is not None:
            transaction.sale_date = data.sale_date
        if data.invoice_date is not None and transaction.transaction_type == "INVOICE":
            transaction.invoice_date = data.invoice_date
        if data.customer_id is not None:
            transaction.customer_id = data.customer_id
        if data.notes is not None:
            transaction.notes = data.notes
        from app.services.catering_billing import snapshot
        supplied = data.billing_details
        if supplied is not None or transaction.customer_id != before['customer_id'] or transaction.location_id != old_location or transaction.billing_details is None:
            transaction.billing_details = snapshot(db, transaction, supplied)
        if not data.items:
            raise HTTPException(422, "A sale must contain at least one item")
        new_lines = cls._materialize_items(db, transaction, incoming=data.items)
        # Replace draft lines under the existing sale lock; retain invoice identity.
        transaction.lines.clear()
        db.flush()
        transaction.lines = new_lines
        from app.services.pos_checkout import draft_discount
        discount = draft_discount(db,transaction,data,sum((Decimal(line.line_amount) for line in transaction.lines),ZERO))
        transaction.discount_amount = discount
        totals = cls._totals(transaction.lines, discount, transaction.transaction_type == "INVOICE")
        transaction.subtotal = totals["subtotal"]
        transaction.service_charge_amount = totals["service_charge_amount"]
        transaction.tax_amount = totals["tax_amount"]
        transaction.pph23_amount = totals["pph23_amount"]
        transaction.total_amount = totals["total"]
        ActivityService.log(
            db=db,
            user=user,
            action="UPDATE",
            entity_type="SALES_TRANSACTION",
            entity_id=transaction.id,
            summary=f"Updated {transaction.transaction_number}",
            document_type="POS",
            document_number=transaction.transaction_number,
            document_status=transaction.status,
            before_data=before,
            after_data={"guest_count":transaction.guest_count,"location_id":transaction.location_id,"department_id":transaction.department_id,"billing_details":transaction.billing_details,"checkout_snapshot":transaction.checkout_snapshot,"customer_id":transaction.customer_id,"invoice_due_date":str(transaction.invoice_due_date) if transaction.invoice_due_date else None,"revenue_account_id":transaction.revenue_account_id,
                "items":[{"product_id":r.product_id,"quantity":str(r.quantity),"unit_price":str(r.unit_price),"description":r.description,"registration_number":r.registration_number,"service_period_from":str(r.service_period_from) if r.service_period_from else None,"service_period_to":str(r.service_period_to) if r.service_period_to else None,"uom":r.uom,"tax_rate":str(r.tax_rate),"service_charge_rate":str(r.service_charge_rate)} for r in transaction.lines]},
            details={"item_count": len(transaction.lines)},
        )
        db.commit()
        db.refresh(transaction)
        return transaction

    @staticmethod
    def _debit_account(db: Session, account: ChartOfAccount | None, label: str) -> ChartOfAccount:
        if account is None:
            raise HTTPException(409, f"{label} requires an active direct COA mapping")
        if account.account_type != "ASSET" or account.normal_balance != "DEBIT":
            raise HTTPException(409, f"{label} must be a debit-balance asset account")
        return account

    @staticmethod
    def _revenue_account(db: Session, account: ChartOfAccount | None) -> ChartOfAccount:
        if account is None:
            raise HTTPException(409, "Sales revenue requires an active direct COA mapping")
        if not account.is_active or not account.is_posting or account.account_type not in {"REVENUE", "INCOME"} or account.normal_balance != "CREDIT":
            raise HTTPException(409, "Sales revenue must use an active credit-balance revenue posting account")
        return account

    @staticmethod
    def _tax_account(db: Session, account: ChartOfAccount | None) -> ChartOfAccount | None:
        if not account or not account.is_active or not account.is_posting or account.account_type != "LIABILITY" or account.normal_balance != "CREDIT":
            raise HTTPException(409, "Sales tax COA must be an active credit-balance liability posting account")
        return account

    @classmethod
    def _cogs_account(cls, db: Session, product: Product) -> ChartOfAccount:
        if product.cogs_account_id:
            account = db.get(ChartOfAccount, product.cogs_account_id)
            if account and account.account_type != "EXPENSE":
                account = None
            if account and account.normal_balance != "DEBIT":
                account = None
            if account:
                return account
        fallback = DirectCoaService(db).setting_account("POS_COGS_ACCOUNT", "Point of Sale COGS")
        if fallback is None:
            raise HTTPException(
                409,
                f"Item {product.code} COGS requires a direct COA mapping or a POS COGS account",
            )
        if fallback.account_type != "EXPENSE" or fallback.normal_balance != "DEBIT":
            raise HTTPException(409, "POS COGS COA must be a debit-balance expense account")
        return fallback

    @classmethod
    def post(
        cls,
        db: Session,
        *,
        transaction_id: int,
        data: SalesTransactionPost,
        user: User,
    ) -> SalesTransaction:
        cls._require(user, "pos.sell")
        transaction = cls._get(db, transaction_id, lock=True, user=user)
        require_location_access(transaction.location_id, user)
        if transaction.status != "DRAFT":
            raise HTTPException(409, "Only draft POS sales can be posted")
        if not transaction.lines:
            raise HTTPException(409, "POS sale has no items to post")

        from app.services.pos_operations import assert_open_order
        assert_open_order(db, transaction, user)
        from app.services.pos_operations import update_guest_count
        update_guest_count(db, transaction)
        subtotal = Decimal(transaction.subtotal or 0)
        from app.services import pos_checkout
        outlet_payment_account = None
        if pos_checkout.applies(db, transaction):
            discount, outlet_payment_account = pos_checkout.settlement(db,transaction,data,subtotal)
        else:
            if data.discount_preset_id is not None or data.checkout_version is not None:
                raise HTTPException(422,"Outlet checkout settings apply only to Hotel F&B POS")
            discount = cls._discount(subtotal, data.discount_amount or ZERO)
        totals = cls._totals(transaction.lines, discount, transaction.transaction_type == "INVOICE")
        tax_amount, service_charge, total = totals["tax_amount"], totals["service_charge_amount"], totals["total"]
        pph23_amount = totals["pph23_amount"]

        is_invoice = transaction.transaction_type == "INVOICE"
        if not is_invoice and pph23_amount > ZERO:
            raise HTTPException(422, "PPh 23 withholding applies to customer invoices only")
        previous_customer = transaction.customer_id
        ar_account = invoice_party(db, transaction, data.customer_id, data.invoice_due_date, data.receivable_account_id) if is_invoice else None
        if is_invoice and (transaction.billing_details is None or transaction.customer_id != previous_customer):
            from app.services.catering_billing import snapshot
            transaction.billing_details = snapshot(db, transaction)
        payment_received = Decimal(data.payment_received or ZERO)
        if is_invoice:
            payment_received=ZERO
            change=ZERO
        elif data.payment_method == "CASH":
            if payment_received <= ZERO:
                raise HTTPException(422, "Cash payment requires an amount received")
            if payment_received < total:
                raise HTTPException(422, "Cash received is less than the sale total")
            change = (payment_received - total).quantize(MONEY)
        else:
            payment_received = total
            change = ZERO

        for line in transaction.lines:
            cls._sell_item(db, line.product or db.get(Product, line.product_id), transaction)
            if line.tax_type == "LEGACY" and any(Decimal(getattr(line.product, field, 0) or 0) > 0 for field in ("pbjt_rate", "sales_ppn_rate", "pph23_rate")):
                raise HTTPException(409, "Update this legacy draft to save its SELL tax profile before posting")
            if Decimal(line.unit_price or 0) <= ZERO:
                raise HTTPException(422, "SELL price must be greater than zero")
            line.unit_cost = ZERO

        resolver = DirectCoaService(db)
        cash_account = ar_account if is_invoice else outlet_payment_account or cls._debit_account(
            db,
            resolver.setting_account(PAYMENT_ACCOUNT_SETTINGS[data.payment_method], f"POS {data.payment_method}"),
            f"POS {data.payment_method}",
        )
        revenue_id = data.revenue_account_id or transaction.revenue_account_id
        revenue_account = cls._revenue_account(db, db.get(ChartOfAccount, revenue_id) if revenue_id
            else resolver.setting_account("POS_SALES_REVENUE_ACCOUNT", "POS Revenue"))
        validate_revenue(db, revenue_account, transaction.business_unit_id)
        transaction.revenue_account_id = revenue_account.id
        withholding_account = pph23_account(db) if pph23_amount > ZERO else None
        tax_entries = {}
        for line in transaction.lines:
            amount = Decimal(line.tax_amount or 0)
            if amount <= ZERO:
                continue
            if line.tax_type == "PBJT":
                account = cls._tax_account(db, db.get(ChartOfAccount, line.tax_account_id) if line.tax_account_id else None)
            else:
                account = cls._tax_account(db, resolver.setting_account("POS_TAX_PAYABLE_ACCOUNT", "Output VAT Payable"))
            line.tax_account_id = account.id
            label = "PBJT" if line.tax_type == "PBJT" else "Output VAT"
            key = (account.id, label)
            tax_entries[key] = tax_entries.get(key, ZERO) + amount

        journal = JournalEntry(
            journal_number=next_document_number(db, "JV", digits=4),
            posting_date=transaction.sale_date,
            status="POSTED",
            document_type="SALES",
            document_number=transaction.transaction_number,
            reference_type="SALES_TRANSACTION",
            reference_id=transaction.id,
            description=f"Point of sale {transaction.transaction_number}",
            created_by_id=user.id,
            posted_by_id=user.id,
            business_unit_id=transaction.business_unit_id,
            location_id=transaction.location_id,
            department_id=transaction.department_id,
        )
        db.add(journal)
        db.flush()

        line_number = 1
        lines: list[tuple[int, Decimal, Decimal, str]] = []
        lines.append((cash_account.id, total, ZERO, f"{'Customer invoice receivable' if is_invoice else 'Payment received'} {transaction.transaction_number}"))
        if withholding_account is not None:
            lines.append((withholding_account.id, pph23_amount, ZERO, f"PPh 23 withholding {transaction.transaction_number}"))
        for (account_id, label), amount in tax_entries.items():
            lines.append((account_id, ZERO, amount, f"{label} {transaction.transaction_number}"))
        lines.append((revenue_account.id, ZERO, subtotal - discount + service_charge, f"Sales revenue {transaction.transaction_number}"))
        total_debit = sum((debit for _, debit, _, _ in lines), ZERO)
        total_credit = sum((credit for _, _, credit, _ in lines), ZERO)
        if total_debit != total_credit:
            raise HTTPException(409, "POS journal is not balanced; contact support")

        for account_id, debit, credit, description in lines:
            journal_line = JournalLine(
                journal_entry_id=journal.id,
                account_id=account_id,
                debit=debit,
                credit=credit,
                description=description,
                business_unit_id=transaction.business_unit_id,
                department_id=transaction.department_id,
                location_id=transaction.location_id,
            )
            db.add(journal_line)
            GeneralLedgerService.post(
                db=db,
                account_id=account_id,
                debit=debit,
                credit=credit,
                posting_date=transaction.sale_date,
                journal_source="POS",
                document_type="SALES",
                document_number=transaction.transaction_number,
                reference_type="SALES_TRANSACTION",
                reference_id=transaction.id,
                reference_number=journal.journal_number,
                description=description,
                user_id=user.id,
            )

        transaction.subtotal = subtotal
        transaction.discount_amount = discount
        transaction.tax_amount = tax_amount
        transaction.pph23_amount = pph23_amount
        transaction.service_charge_amount = service_charge
        transaction.total_amount = total
        transaction.payment_method = None if is_invoice else data.payment_method
        transaction.payment_received = payment_received
        transaction.change_amount = change
        transaction.status = "POSTED"
        transaction.posted_at = datetime.now(timezone.utc)
        transaction.posted_by_id = user.id
        transaction.journal_entry_id = journal.id
        if is_invoice:
            create_receivable(db, transaction, ar_account)
        ActivityService.log(
            db=db,
            user=user,
            action="POST",
            entity_type="SALES_TRANSACTION",
            entity_id=transaction.id,
            summary=f"Posted {transaction.transaction_number}",
            document_type="POS",
            document_number=transaction.transaction_number,
            document_status=transaction.status,
            details={
                "checkout_snapshot": transaction.checkout_snapshot,
                "payment_method": data.payment_method,
                "total": str(total),
                "journal_number": journal.journal_number,
            },
        )
        db.commit()
        db.refresh(transaction)
        return transaction

    @classmethod
    def void(
        cls,
        db: Session,
        *,
        transaction_id: int,
        data: SalesTransactionVoid,
        user: User,
    ) -> SalesTransaction:
        cls._require(user, "pos.sell")
        transaction = cls._get(db, transaction_id, lock=True, user=user)
        require_location_access(transaction.location_id, user)
        if transaction.status == "POSTED":
            raise HTTPException(
                409,
                "Posted POS sales cannot be voided; use a reversing entry to correct posted sales",
            )
        if transaction.status == "VOID":
            raise HTTPException(409, "POS sale is already voided")
        from app.services.pos_operations import assert_open_order
        if transaction.cashier_session_id: assert_open_order(db,transaction,user)
        transaction.status = "VOID"
        transaction.void_reason = data.reason
        transaction.voided_at = datetime.now(timezone.utc)
        transaction.voided_by_id = user.id
        ActivityService.log(
            db=db,
            user=user,
            action="VOID",
            entity_type="SALES_TRANSACTION",
            entity_id=transaction.id,
            summary=f"Voided {transaction.transaction_number}",
            document_type="POS",
            document_number=transaction.transaction_number,
            document_status=transaction.status,
            details={"reason": data.reason},
        )
        db.commit()
        db.refresh(transaction)
        return transaction

