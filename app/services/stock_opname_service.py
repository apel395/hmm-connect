from app.models.journal_entry import JournalEntry
from app.models.journal_line import JournalLine
from app.models.general_ledger import GeneralLedger
from app.services.inventory_posting import post_inventory_journal
from app.services.direct_coa_service import DirectCoaService
from app.services.fiscal_period_service import FiscalPeriodService
from app.services.location_access import enforce_location_access
from datetime import date, datetime, timezone
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.inventory import Inventory
from app.models.location import Location
from app.models.product import Product
from app.models.stock_movement import StockMovement
from app.models.stock_opname import StockOpname, StockOpnameItem
from app.models.user import User
from app.models.warehouse import Warehouse
from app.schemas.approval import ApprovalDecisionRequest
from app.schemas.stock_opname import StockOpnameCountUpdate, StockOpnameCreate
from app.services.activity_service import AuditService
from app.services.approval import (
    approve_current_step,
    get_request,
    normalize_stock_opname_approval,
    reject_current_step,
    reset_approval,
    start_approval,
)
from app.services.document_number import next_document_number
from app.services.organization_dimensions import validate_dimensions

ZERO = Decimal("0")


class StockOpnameService:
    @staticmethod
    def _get(db: Session, opname_id: int, *, lock: bool = False) -> StockOpname:
        q = db.query(StockOpname).filter(StockOpname.id == opname_id)
        q = q.with_for_update() if lock else q
        row = q.first()
        if not row:
            raise HTTPException(404, "Stock Opname not found")
        return row

    @staticmethod
    def _resolve_dimensions(
        db: Session, *, data: StockOpnameCreate, current_user: User
    ) -> tuple[int, int, int | None]:
        location_id = (
            data.location_id
            or current_user.default_location_id
            or current_user.location_id
        )
        if not location_id:
            raise HTTPException(422, "Location is required for Stock Opname")

        location = db.get(Location, location_id)
        if not location or not location.is_active:
            raise HTTPException(422, "Active Location is required for Stock Opname")

        # Location is the authoritative operational dimension.
        business_unit_id = location.business_unit_id
        if not business_unit_id:
            raise HTTPException(
                422, "Selected Location is not assigned to a Business Unit"
            )

        department_id = data.department_id
        if not department_id:
            raise HTTPException(422, "Select a department for Stock Opname")

        validate_dimensions(
            db,
            business_unit_id,
            location_id,
            department_id,
            True,
        )
        return business_unit_id, location_id, department_id

    @staticmethod
    def create(
        db: Session, *, data: StockOpnameCreate, current_user: User
    ) -> StockOpname:
        wh = db.get(Warehouse, data.warehouse_id)
        if not wh or not wh.is_active:
            raise HTTPException(404, "Active warehouse not found")

        bu, loc, dep = StockOpnameService._resolve_dimensions(
            db, data=data, current_user=current_user
        )

        if wh.location_id is None:
            raise HTTPException(409, "Warehouse must be assigned to a Location before Stock Opname")
        if wh.location_id != loc:
            raise HTTPException(
                422,
                f"Warehouse {wh.code} belongs to Location {wh.location.name if wh.location else wh.location_id}, "
                "not the selected Stock Opname Location",
            )

        active_opname = (
            db.query(StockOpname)
            .filter(
                StockOpname.warehouse_id == wh.id,
                StockOpname.status.in_(["DRAFT", "PENDING_APPROVAL", "APPROVED"]),
            )
            .order_by(StockOpname.id.desc())
            .first()
        )
        if active_opname:
            raise HTTPException(
                409,
                detail={
                    "code": "ACTIVE_STOCK_OPNAME",
                    "message": (
                        f"Warehouse {wh.code} already has active Stock Opname "
                        f"{active_opname.opname_number} ({active_opname.status})."
                    ),
                    "opname_id": active_opname.id,
                    "opname_number": active_opname.opname_number,
                    "status": active_opname.status,
                },
            )
        op = StockOpname(
            opname_number=next_document_number(db, "SO"),
            status="DRAFT",
            count_date=data.count_date or date.today(),
            warehouse_id=wh.id,
            business_unit_id=bu,
            location_id=loc,
            department_id=dep,
            created_by_id=current_user.id,
            notes=data.notes,
        )
        for inv in (
            db.query(Inventory)
            .filter(Inventory.warehouse_id == wh.id)
            .order_by(Inventory.product_id)
            .all()
        ):
            product = db.get(Product, inv.product_id)
            if product and product.is_active:
                op.items.append(
                    StockOpnameItem(
                        product_id=product.id,
                        system_quantity=Decimal(inv.quantity or 0),
                        unit_cost=Decimal(inv.average_cost or 0),
                        uom=product.uom,
                    )
                )
        if not op.items:
            raise HTTPException(
                409,
                detail={
                    "code": "EMPTY_STOCK_SNAPSHOT",
                    "message": (
                        f"Warehouse {wh.code} has no active inventory lines. "
                        "Stock Opname cannot be created from an empty snapshot."
                    ),
                    "warehouse_id": wh.id,
                    "warehouse_code": wh.code,
                },
            )

        db.add(op)
        try:
            db.flush()
        except IntegrityError as exc:
            db.rollback()
            conflict = (
                db.query(StockOpname)
                .filter(
                    StockOpname.warehouse_id == wh.id,
                    StockOpname.status.in_(["DRAFT", "PENDING_APPROVAL", "APPROVED"]),
                )
                .order_by(StockOpname.id.desc())
                .first()
            )
            if conflict:
                raise HTTPException(
                    409,
                    detail={
                        "code": "ACTIVE_STOCK_OPNAME",
                        "message": (
                            f"Warehouse {wh.code} already has active Stock Opname "
                            f"{conflict.opname_number} ({conflict.status})."
                        ),
                        "opname_id": conflict.id,
                        "opname_number": conflict.opname_number,
                        "status": conflict.status,
                    },
                ) from exc
            raise
        AuditService.log(
            db=db,
            user=current_user,
            action="CREATE",
            entity_type="STOCK_OPNAME",
            entity_id=op.id,
            summary=f"Created {op.opname_number}",
            document_type="SO",
            document_number=op.opname_number,
            document_status=op.status,
        )
        db.commit()
        db.refresh(op)
        return op

    @staticmethod
    def update_counts(
        db: Session, *, opname_id: int, data: StockOpnameCountUpdate, current_user: User
    ) -> StockOpname:
        op = StockOpnameService._get(db, opname_id, lock=True)
        if op.status == "POSTED":
            raise HTTPException(
                409, "Stock Opname counts cannot be edited once posted"
            )
        by_id = {i.id: i for i in op.items}
        seen = set()
        for incoming in data.items:
            if incoming.item_id in seen:
                raise HTTPException(
                    409, f"Duplicate Stock Opname item {incoming.item_id}"
                )
            seen.add(incoming.item_id)
            item = by_id.get(incoming.item_id)
            if not item:
                raise HTTPException(
                    404, f"Stock Opname item {incoming.item_id} not found"
                )
            physical = Decimal(incoming.physical_quantity)
            item.physical_quantity = physical
            item.variance_quantity = physical - Decimal(item.system_quantity)
        if data.notes is not None:
            op.notes = data.notes
        AuditService.log(
            db=db,
            user=current_user,
            action="COUNT",
            entity_type="STOCK_OPNAME",
            entity_id=op.id,
            summary=f"Updated physical count {op.opname_number}",
            document_type="SO",
            document_number=op.opname_number,
            document_status=op.status,
        )
        db.commit()
        db.refresh(op)
        return op

    @staticmethod
    def submit(db: Session, *, opname_id: int, current_user: User) -> StockOpname:
        op = StockOpnameService._get(db, opname_id, lock=True)
        if op.status not in ("DRAFT", "REJECTED"):
            raise HTTPException(409, "Only draft or rejected Stock Opname can be submitted")
        if not op.items:
            raise HTTPException(409, "Stock Opname has no inventory snapshot")
        missing = [i.product.code for i in op.items if i.physical_quantity is None]
        if missing:
            raise HTTPException(
                409, "Physical count is incomplete: " + ", ".join(missing[:10])
            )
        if op.status == "REJECTED":
            reset_approval(db, entity_type="STOCK_OPNAME", entity_id=op.id)
        start_approval(
            db,
            entity_type="STOCK_OPNAME",
            entity_id=op.id,
            workflow_code="SO_APPROVAL",
            user=current_user,
        )
        op.status = "PENDING_APPROVAL"
        op.submitted_at = datetime.now(timezone.utc)
        AuditService.log(
            db=db,
            user=current_user,
            action="SUBMIT",
            entity_type="STOCK_OPNAME",
            entity_id=op.id,
            summary=f"Submitted {op.opname_number}",
            document_type="SO",
            document_number=op.opname_number,
            document_status=op.status,
        )
        db.commit()
        db.refresh(op)
        return op

    @staticmethod
    def approve(
        db: Session,
        *,
        opname_id: int,
        data: ApprovalDecisionRequest | None,
        current_user: User,
    ) -> StockOpname:
        op = StockOpnameService._get(db, opname_id, lock=True)
        if op.status != "PENDING_APPROVAL":
            raise HTTPException(409, "Stock Opname does not have pending approval")
        if not op.items:
            raise HTTPException(409, "Stock Opname has no inventory snapshot and cannot be approved")
        req = normalize_stock_opname_approval(db, get_request(db, "STOCK_OPNAME", op.id, for_update=True))
        if not req:
            raise HTTPException(500, "Approval workflow not found")
        # Legacy in-flight chain may already satisfy the new single-level rule.
        if req.status != "APPROVED":
            approve_current_step(
                db, request=req, user=current_user, comment=data.comment if data else None
            )
        db.flush()
        db.refresh(req)
        if req.status == "APPROVED":
            op.status = "APPROVED"
        AuditService.log(
            db=db,
            user=current_user,
            action="APPROVE",
            entity_type="STOCK_OPNAME",
            entity_id=op.id,
            summary=f"Approved stage for {op.opname_number}",
            document_type="SO",
            document_number=op.opname_number,
            document_status=op.status,
        )
        db.commit()
        db.refresh(op)
        return op

    @staticmethod
    def reject(
        db: Session,
        *,
        opname_id: int,
        data: ApprovalDecisionRequest | None,
        current_user: User,
    ) -> StockOpname:
        op = StockOpnameService._get(db, opname_id, lock=True)
        if op.status != "PENDING_APPROVAL":
            raise HTTPException(409, "Stock Opname does not have pending approval")
        req = normalize_stock_opname_approval(db, get_request(db, "STOCK_OPNAME", op.id, for_update=True))
        if not req:
            raise HTTPException(500, "Approval workflow not found")
        reject_current_step(
            db, request=req, user=current_user, comment=data.comment if data else None
        )
        op.status = "REJECTED"
        AuditService.log(
            db=db,
            user=current_user,
            action="REJECT",
            entity_type="STOCK_OPNAME",
            entity_id=op.id,
            summary=f"Rejected {op.opname_number}",
            document_type="SO",
            document_number=op.opname_number,
            document_status=op.status,
        )
        db.commit()
        db.refresh(op)
        return op

    @staticmethod
    def post(db: Session, *, opname_id: int, current_user: User) -> StockOpname:
        op = StockOpnameService._get(db, opname_id, lock=True)
        if op.status != "APPROVED":
            raise HTTPException(409, "Only approved Stock Opname can be posted")
        if not op.items:
            raise HTTPException(409, "Stock Opname has no inventory snapshot and cannot be posted")
        if op.posted_at is not None:
            raise HTTPException(409, "Stock Opname is already posted")
        prepared = []
        for item in sorted(op.items, key=lambda r: (r.product_id, r.id)):
            if item.physical_quantity is None:
                raise HTTPException(
                    409, "Stock Opname contains an incomplete physical count"
                )
            inv = (
                db.query(Inventory)
                .filter(
                    Inventory.warehouse_id == op.warehouse_id,
                    Inventory.product_id == item.product_id,
                )
                .with_for_update()
                .first()
            )
            if not inv:
                raise HTTPException(
                    409, f"Inventory row for {item.product.code} no longer exists"
                )
            if Decimal(inv.quantity or 0) != Decimal(item.system_quantity):
                raise HTTPException(
                    409,
                    f"Stock changed after snapshot for {item.product.code}; create a new Stock Opname",
                )
            if Decimal(item.physical_quantity) != Decimal(item.system_quantity) and Decimal(inv.average_cost or 0) != Decimal(item.unit_cost or 0):
                raise HTTPException(409, f"Stock cost changed after snapshot for {item.product.code}; create a new Stock Opname")
            prepared.append((item, inv))
        enforce_location_access(current_user, op.location_id)
        FiscalPeriodService.validate_posting_date(db, op.count_date)
        grouped = {}
        accounts = {}
        resolver = DirectCoaService(db)
        for item, inv in prepared:
            variance = Decimal(item.physical_quantity) - Decimal(item.system_quantity)
            if variance == ZERO:
                continue
            if Decimal(item.unit_cost or 0) <= 0:
                raise HTTPException(409, f"Item {item.product.code} has no positive stock cost")
            inventory_account = resolver.inventory_account(item.product)
            expense_account = resolver.cogs_account(item.product)
            accounts[item.product_id] = (inventory_account.id, expense_account.id)
            amount = (abs(variance) * Decimal(item.unit_cost)).quantize(Decimal('0.01'))
            key = (inventory_account.id, expense_account.id, variance > 0)
            grouped[key] = grouped.get(key, ZERO) + amount
        journal = None
        if any(grouped.values()):
            journal = db.query(JournalEntry).filter_by(reference_type='STOCK_OPNAME', reference_id=op.id).with_for_update().one_or_none()
            if journal and journal.status == 'POSTED':
                raise HTTPException(409, 'Stock Opname journal is already posted')
            if journal is None:
                journal = JournalEntry(journal_number=next_document_number(db, 'SOJ'),
                    reference_type='STOCK_OPNAME', reference_id=op.id, document_type='STOCK_OPNAME',
                    document_number=op.opname_number, created_by_id=current_user.id)
                db.add(journal)
            journal.posting_date = op.count_date
            journal.business_unit_id = op.business_unit_id
            journal.location_id = op.location_id
            journal.department_id = op.department_id
            journal.description = f'Stock count adjustment {op.opname_number}'
            journal.status = 'DRAFT'
            journal.lines.clear()
            for (inv_id, expense_id, surplus), amount in grouped.items():
                if amount == ZERO:
                    continue
                debit_id, credit_id = (inv_id, expense_id) if surplus else (expense_id, inv_id)
                for account_id, debit, credit in [(debit_id, amount, ZERO), (credit_id, ZERO, amount)]:
                    journal.lines.append(JournalLine(account_id=account_id, debit=debit, credit=credit,
                        line_number=len(journal.lines)+1, business_unit_id=op.business_unit_id,
                        location_id=op.location_id, department_id=op.department_id,
                        description=journal.description))
            db.flush()
            post_inventory_journal(db, journal, current_user)
        for item, inv in prepared:
            physical = Decimal(item.physical_quantity)
            variance = physical - Decimal(item.system_quantity)
            item.variance_quantity = variance
            inv.quantity = physical
            if variance != ZERO:
                db.add(
                    StockMovement(
                        product_id=item.product_id,
                        warehouse_id=op.warehouse_id,
                        business_unit_id=op.business_unit_id,
                        location_id=op.location_id,
                        department_id=op.department_id,
                        movement_type="IN" if variance > 0 else "OUT",
                        created_at=datetime.combine(op.count_date, datetime.min.time(), tzinfo=timezone.utc),
                        inventory_account_id=accounts[item.product_id][0],
                        offset_account_id=accounts[item.product_id][1],
                        journal_entry_id=journal.id if journal else None,
                        quantity=variance,
                        unit_cost=Decimal(item.unit_cost or 0),
                        reference_type="STOCK_OPNAME",
                        reference_id=op.id,
                        notes=f"Stock Opname adjustment {op.opname_number}",
                    )
                )
        op.status = "POSTED"
        op.posted_at = datetime.now(timezone.utc)
        op.posted_by_id = current_user.id
        AuditService.log(
            db=db,
            user=current_user,
            action="POST",
            entity_type="STOCK_OPNAME",
            entity_id=op.id,
            summary=f"Posted {op.opname_number}",
            document_type="SO",
            document_number=op.opname_number,
            document_status=op.status,
        )
        db.commit()
        db.refresh(op)
        return op

    @staticmethod
    def void(db: Session, *, opname_id: int, current_user: User, reason: str | None = None) -> StockOpname:
        op = StockOpnameService._get(db, opname_id, lock=True)
        if op.status == "POSTED":
            raise HTTPException(409, "Posted Stock Opname must be unposted before voiding")
        if op.status == "VOID":
            raise HTTPException(409, "Stock Opname is already void")
        if reason is None or not reason.strip():
            raise HTTPException(422, "A void reason is required")
        req = normalize_stock_opname_approval(db, get_request(db, "STOCK_OPNAME", op.id, for_update=True))
        if req and req.status in ("PENDING", "IN_PROGRESS"):
            reset_approval(db, entity_type="STOCK_OPNAME", entity_id=op.id)
        op.status = "VOID"
        op.notes = (op.notes or "") + f"\nVoided ({datetime.now(timezone.utc).isoformat()}). Reason: {reason.strip()}"
        AuditService.log(
            db=db,
            user=current_user,
            action="VOID",
            entity_type="STOCK_OPNAME",
            entity_id=op.id,
            summary=f"Voided {op.opname_number}",
            document_type="SO",
            document_number=op.opname_number,
            document_status=op.status,
        )
        db.commit()
        db.refresh(op)
        return op

    @staticmethod
    def unpost(db: Session, *, opname_id: int, current_user: User) -> StockOpname:
        op = StockOpnameService._get(db, opname_id, lock=True)
        if op.status != "POSTED":
            raise HTTPException(409, "Only posted Stock Opname can be unposted")
        if op.posted_at is None:
            raise HTTPException(409, "Stock Opname is not posted")
        enforce_location_access(current_user, op.location_id)
        FiscalPeriodService.validate_posting_date(db, op.count_date)
        # Validate the complete reversal before changing any stock row.
        for item in op.items:
            movement = db.query(StockMovement).filter_by(reference_type='STOCK_OPNAME', reference_id=op.id, product_id=item.product_id).order_by(StockMovement.id.desc()).first()
            if movement and db.query(StockMovement).filter(StockMovement.product_id==item.product_id,
                    StockMovement.warehouse_id==op.warehouse_id, StockMovement.id>movement.id).first():
                raise HTTPException(409, f'Later stock activity exists for {item.product.code}; reverse that activity first')
            inv = db.query(Inventory).filter_by(warehouse_id=op.warehouse_id,product_id=item.product_id).with_for_update().first()
            if not inv or Decimal(inv.quantity or 0)-Decimal(item.variance_quantity or 0)<0:
                raise HTTPException(409, f'Cannot reverse stock for {item.product.code}')
        journal = db.query(JournalEntry).filter_by(reference_type='STOCK_OPNAME',reference_id=op.id).with_for_update().one_or_none()
        if journal:
            db.query(GeneralLedger).filter_by(reference_type='STOCK_OPNAME',reference_id=op.id,
                reference_number=journal.journal_number).delete(synchronize_session=False)
            journal.status='DRAFT'
            journal.posted_at=None
            journal.posted_by_id=None
        for item in op.items:
            inv = (
                db.query(Inventory)
                .filter(
                    Inventory.warehouse_id == op.warehouse_id,
                    Inventory.product_id == item.product_id,
                )
                .with_for_update()
                .first()
            )
            if not inv:
                raise HTTPException(
                    409, f"Inventory row for {item.product.code} no longer exists"
                )
            variance = Decimal(item.variance_quantity or 0)
            matched = (
                db.query(StockMovement)
                .filter(
                    StockMovement.reference_type == "STOCK_OPNAME",
                    StockMovement.reference_id == op.id,
                    StockMovement.product_id == item.product_id,
                )
                .order_by(StockMovement.id.desc())
                .first()
            )
            if matched:
                db.delete(matched)
            if variance != ZERO:
                inv.quantity = Decimal(inv.quantity or 0) - variance
            item.variance_quantity = None
        op.status = "APPROVED"
        op.posted_at = None
        op.posted_by_id = None
        AuditService.log(
            db=db,
            user=current_user,
            action="UNPOST",
            entity_type="STOCK_OPNAME",
            entity_id=op.id,
            summary=f"Unposted {op.opname_number}",
            document_type="SO",
            document_number=op.opname_number,
            document_status=op.status,
        )
        db.commit()
        db.refresh(op)
        return op
