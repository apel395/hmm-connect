from types import SimpleNamespace

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.api.v1.auth import _user_summary
from app.api.v1.users import (
    create_user,
    replace_user_locations,
    update_user,
)
from app.models import Base
from app.models.business_unit import BusinessUnit
from app.models.department import Department
from app.models.location import Location
from app.models.role import Role
from app.models.user import User
from app.schemas.user import UserCreate, UserLocationsUpdate, UserUpdate
from app.services.location_access import (
    assigned_location_id,
    assigned_location_ids,
    enforce_location_access,
    require_location_access,
    resolve_location_id,
)
from app.services.organization_access import resolve_organization_access


def _db(monkeypatch):
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    db = factory()
    monkeypatch.setattr("app.api.v1.users.record_audit", lambda *args, **kwargs: None)
    unit = BusinessUnit(code="BU2", name="Project Catering", is_active=True)
    department = Department(code="01", name="Operasional", business_unit=unit, is_active=True)
    locations = [
        Location(code="017", name="SEPINGGAN", business_unit=unit, location_type="OPERATIONAL", is_active=True),
        Location(code="018", name="LAWE - LAWE", business_unit=unit, location_type="OPERATIONAL", is_active=True),
        Location(code="019", name="MCDERMOTT", business_unit=unit, location_type="OPERATIONAL", is_active=True),
    ]
    role = Role(name="SYSTEM_ADMINISTRATOR", description="Admin")
    admin = User(
        username="admin", email="admin@example.test", full_name="Admin", password_hash="x",
        is_active=True, roles=[role],
    )
    db.add_all([unit, department, *locations, role, admin])
    db.commit()
    return db, admin, locations


def test_location_helpers_allow_multiple_assigned_locations():
    locations = [SimpleNamespace(id=2), SimpleNamespace(id=1)]
    user = SimpleNamespace(
        roles=[SimpleNamespace(name="STORE", permissions=[])],
        location_id=2,
        default_location_id=2,
        access_locations=locations,
    )
    assert assigned_location_ids(user) == [1, 2]
    assert assigned_location_id(user) == 2
    assert resolve_location_id(user, None) == 2
    assert resolve_location_id(user, 1) == 1
    try:
        resolve_location_id(user, 9)
    except HTTPException as error:
        assert error.status_code == 404
    else:
        raise AssertionError("outside location must be hidden")
    require_location_access(1, user)
    try:
        require_location_access(9, user)
    except HTTPException as error:
        assert error.status_code == 404
    else:
        raise AssertionError("cross-location access must be hidden")


def test_admin_user_api_supports_multiple_locations_and_clearing(monkeypatch):
    db, admin, locations = _db(monkeypatch)
    one, two, three = locations
    created = create_user(
        UserCreate(
            username="multi.user",
            email="multi@example.test",
            full_name="Multi User",
            password="password123",
            department_id=1,
            location_ids=[one.id, two.id],
            role_ids=[admin.roles[0].id],
        ),
        db=db,
        current_user=admin,
    )
    assert created["location_id"] == one.id
    assert created["default_location_id"] == one.id
    assert set(created["location_ids"]) == {one.id, two.id}

    user = db.query(User).filter(User.username == "multi.user").one()
    assert set(item.id for item in user.access_locations) == {one.id, two.id}
    summary = _user_summary(db, user)
    assert set(summary.location_ids) == {one.id, two.id}

    updated = replace_user_locations(
        user.id,
        UserLocationsUpdate(location_ids=[two.id, three.id]),
        db=db,
        current_user=admin,
    )
    assert updated["location_id"] == two.id
    assert updated["default_location_id"] == two.id
    assert set(updated["location_ids"]) == {two.id, three.id}

    rejected = None
    try:
        replace_user_locations(
            user.id,
            UserLocationsUpdate(location_ids=[999]),
            db=db,
            current_user=admin,
        )
    except HTTPException as error:
        rejected = error
    assert rejected is not None and rejected.status_code == 422

    cleared = update_user(
        user.id,
        UserUpdate(location_ids=[], location_id=None, default_location_id=None),
        db=db,
        current_user=admin,
    )
    assert cleared["location_id"] is None
    assert cleared["default_location_id"] is None
    assert cleared["location_ids"] == []
    db.close()


def test_organization_access_exposes_allowed_location_ids(monkeypatch):
    db, admin, locations = _db(monkeypatch)
    one, two, three = locations
    user = User(
        username="pm", email="pm@example.test", full_name="PM", password_hash="x",
        is_active=True, location_id=two.id, default_location_id=two.id,
    )
    user.access_locations = [one, two, three]
    db.add(user)
    db.commit()
    scope = resolve_organization_access(db, user)
    assert scope["location_id"] == one.id
    assert set(scope["location_ids"]) == {one.id, two.id, three.id}
    requested = resolve_organization_access(db, user, location_id=three.id)
    assert requested["location_id"] == three.id
    assert requested["location_ids"] == [three.id]
    db.close()
