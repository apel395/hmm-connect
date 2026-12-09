"""Copy uses fresh ORM identities and normal creation, without touching its source."""
import os
os.environ.setdefault("SECRET_KEY", "copy-pr-tests-only-secret-key-00000000")

from datetime import date
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import purchase_requisitions as api
from app.models.purchase_requisition import PurchaseRequisition
from app.models.purchase_requisition_item import PurchaseRequisitionItem
from app.services.purchase_requisition_service import PurchaseRequisitionService


@pytest.fixture
def setup(monkeypatch):
    product = SimpleNamespace(code="ITEM-1", name="Rice")
    source = PurchaseRequisition(
        id=5, pr_number="PR-OLD", status="CONVERTED", requested_by_id=99,
        business_unit_id=1, location_id=2, department_id=3,
        request_date=date(2026, 10, 1), expiry_date=date(2026, 10, 31),
        notes="Weekly stock", source_type="HISTORICAL_IMPORT", external_reference="IMPORT-5",
        import_batch_id=7,
        items=[PurchaseRequisitionItem(id=8, product_id=4, quantity=Decimal("3"),
            estimated_price=Decimal("10"), is_taxable=True, tax_rate=Decimal("11"))],
    )
    user = SimpleNamespace(id=12, default_location_id=2, location_id=2,
        default_business_unit_id=1, default_department_id=3, department_id=3)
    monkeypatch.setattr("app.services.location_access.is_superuser", lambda user: False)
    dimensions = Mock()
    monkeypatch.setattr("app.services.organization_dimensions.validate_dimensions", dimensions)
    monkeypatch.setattr(PurchaseRequisitionService, "generate_pr_number", lambda db: "PR-NEW")
    audit = Mock()
    monkeypatch.setattr(api.AuditService, "log", audit)
    db = Mock()
    db.get.return_value = source
    db.query.return_value.filter.return_value.first.return_value = product
    def add(draft):
        draft.id = 10
        for item in draft.items:
            item.product = product
    db.add.side_effect = add
    return db, user, source, dimensions, audit


@pytest.mark.parametrize("status", ["DRAFT", "PENDING_APPROVAL", "APPROVED", "CONVERTED", "CANCELLED"])
def test_copy_creates_independent_draft(setup, status):
    db, user, source, dimensions, audit = setup
    source.status = status
    draft = api.copy_requisition(source.id, db, user, user)
    assert (draft.id, draft.pr_number, draft.status, draft.requested_by_id) == (10, "PR-NEW", "DRAFT", 12)
    for field in ["business_unit_id", "location_id", "department_id", "request_date", "expiry_date", "notes"]:
        assert getattr(draft, field) == getattr(source, field)
    assert draft.source_type == "LIVE"
    assert draft.external_reference is None and draft.import_batch_id is None
    assert draft.purchase_orders == []
    assert draft.items[0] is not source.items[0] and draft.items[0].id is None
    assert draft.items[0].quantity == 3 and draft.items[0].estimated_price == 10
    assert draft.subtotal == 30 and draft.tax_amount == Decimal("3.3") and draft.total_amount == Decimal("33.3")
    assert source.status == status and source.items[0].id == 8
    dimensions.assert_called_once_with(db, 1, 2, 3, True)
    assert audit.call_args.kwargs["details"]["copied_from_id"] == source.id


def test_copy_hides_other_locations(setup):
    db, user, source, _, _ = setup
    user.default_location_id = 6
    with pytest.raises(api.HTTPException) as error:
        api.copy_requisition(source.id, db, user, user)
    assert error.value.status_code == 404
    db.add.assert_not_called()


def test_copy_missing_source(setup):
    db, user, _, _, _ = setup
    db.get.return_value = None
    with pytest.raises(api.HTTPException) as error:
        api.copy_requisition(999, db, user, user)
    assert error.value.status_code == 404


def test_copy_empty_source_does_not_create(setup):
    db, user, source, _, _ = setup
    source.items.clear()
    with pytest.raises(api.HTTPException) as error:
        api.copy_requisition(source.id, db, user, user)
    assert error.value.status_code == 400
    db.add.assert_not_called()


@pytest.mark.parametrize("denied", [api.pr_view_user, api.pr_create_user])
def test_copy_requires_both_permissions(setup, denied):
    db, user, _, _, _ = setup
    app = FastAPI()
    app.include_router(api.router)
    app.dependency_overrides[api.get_db] = lambda: db
    app.dependency_overrides[api.pr_create_user] = lambda: user
    app.dependency_overrides[api.pr_view_user] = lambda: user
    def forbidden():
        raise api.HTTPException(403, "Permission denied")
    app.dependency_overrides[denied] = forbidden
    assert TestClient(app).post("/purchase-requisitions/5/copy").status_code == 403
    db.add.assert_not_called()
