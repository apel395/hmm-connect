from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.api.v1.auth import SESSION_IDLE_TIMEOUT
from app.core.database import get_db
from app.core.security import hash_password
from app.dependencies.auth import get_current_user
from app.dependencies.authorization import is_superuser
from app.models.department import Department
from app.models.location import Location
from app.models.role import Role
from app.models.user import User
from app.schemas.auth import RoleSummary
from app.schemas.user import (
    DepartmentSummary,
    LocationSummary,
    UserCreate,
    UserDetailResponse,
    UserLocationsUpdate,
    UserRolesUpdate,
    UserUpdate,
)
from app.services.audit import record_audit

router = APIRouter(prefix="/users", tags=["Users"])


def has_admin_role(user: User) -> bool:
    return is_superuser(user)


def require_admin(user: User = Depends(get_current_user)) -> User:
    if not is_superuser(user):
        raise HTTPException(status_code=403, detail="Administrator access required")
    return user


def editable_user_query(db: Session):
    return db.query(User).options(
        selectinload(User.department),
        selectinload(User.location),
        selectinload(User.access_locations),
        selectinload(User.roles).selectinload(Role.permissions),
    )


def user_detail(user: User) -> dict:
    access_locations = list(user.access_locations or [])
    return {
        "id": user.id,
        "username": user.username,
        "email": user.email,
        "full_name": user.full_name,
        "is_active": user.is_active,
        "department_id": user.department_id,
        "location_id": user.location_id,
        "location_ids": [location.id for location in access_locations],
        "default_business_unit_id": user.default_business_unit_id,
        "default_location_id": user.default_location_id,
        "default_department_id": user.default_department_id,
        "department": user.department,
        "location": user.location,
        "access_locations": access_locations,
        "role_ids": [role.id for role in user.roles],
        "roles": user.roles,
        "created_at": user.created_at,
        "updated_at": user.updated_at,
    }


def _validate_access_locations(db: Session, location_ids: list[int]) -> list[Location]:
    ids = list(dict.fromkeys(location_ids))
    if not ids:
        return []
    locations = db.query(Location).filter(Location.id.in_(ids)).all() if ids else []
    existing = {location.id: location for location in locations}
    missing = sorted(set(ids) - set(existing))
    if missing:
        raise HTTPException(
            status_code=422,
            detail={"message": "One or more locations do not exist", "location_ids": missing},
        )
    return [existing[location_id] for location_id in ids]


def _sync_access_locations(db: Session, user: User, location_ids: list[int]) -> None:
    unique_ids = list(dict.fromkeys(location_ids))
    locations = _validate_access_locations(db, unique_ids)
    user.access_locations = locations
    if user.location_id is not None and user.location_id not in unique_ids:
        user.location_id = unique_ids[0] if unique_ids else None
    if user.location_id is None and unique_ids:
        user.location_id = unique_ids[0]
    if user.default_location_id is None and unique_ids:
        user.default_location_id = user.location_id or unique_ids[0]
    elif user.default_location_id is not None and user.default_location_id not in unique_ids:
        user.default_location_id = unique_ids[0] if unique_ids else None


def get_editable_user(db: Session, user_id: int) -> User:
    user = editable_user_query(db).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    return user


def _validate_roles(db: Session, role_ids: list[int]) -> list[Role]:
    roles = db.query(Role).options(selectinload(Role.permissions)).filter(Role.id.in_(role_ids)).all() if role_ids else []
    missing = sorted(set(role_ids) - {role.id for role in roles})
    if missing:
        raise HTTPException(status_code=422, detail={"message": "One or more roles do not exist", "role_ids": missing})
    return roles


@router.get("")
def list_users(
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=100),
    search: str | None = None,
    is_active: bool | None = None,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    query = editable_user_query(db)
    if search and search.strip():
        term = f"%{search.strip()}%"
        query = query.outerjoin(User.department).outerjoin(User.location).outerjoin(User.roles).filter(
            or_(
                User.username.ilike(term),
                User.full_name.ilike(term),
                User.email.ilike(term),
                Department.name.ilike(term),
                Location.name.ilike(term),
                Role.name.ilike(term),
            )
        ).distinct()
    if is_active is not None:
        query = query.filter(User.is_active.is_(is_active))
    total = query.order_by(None).count()
    rows = query.order_by(User.username).offset((page - 1) * page_size).limit(page_size).all()
    total_pages = (total + page_size - 1) // page_size if total else 0
    return {
        "items": [user_detail(user) for user in rows],
        "page": page,
        "page_size": page_size,
        "total_items": total,
        "total_pages": total_pages,
        "has_next": page < total_pages,
        "has_previous": page > 1,
    }


@router.post("", response_model=UserDetailResponse, status_code=201)
def create_user(data: UserCreate, db: Session = Depends(get_db), current_user: User = Depends(require_admin)):
    if db.query(User.id).filter(User.username == data.username).first():
        raise HTTPException(409, "Username is already in use")
    if db.query(User.id).filter(User.email == data.email).first():
        raise HTTPException(409, "Email is already in use")
    if data.department_id is not None and not db.get(Department, data.department_id):
        raise HTTPException(422, "Department does not exist")
    if data.location_id is not None and not db.get(Location, data.location_id):
        raise HTTPException(422, "Location does not exist")
    access_location_ids = list(data.location_ids)
    if not access_location_ids:
        primary_location = data.default_location_id or data.location_id
        if primary_location is not None:
            access_location_ids = [primary_location]
    elif data.location_id is not None and data.location_id not in access_location_ids:
        access_location_ids.append(data.location_id)
    access_locations = _validate_access_locations(db, access_location_ids)
    primary_location_id = data.location_id or data.default_location_id or (access_locations[0].id if access_locations else None)
    default_location_id = data.default_location_id or primary_location_id
    roles = _validate_roles(db, data.role_ids)
    user = User(
        username=data.username,
        email=data.email,
        full_name=data.full_name,
        password_hash=hash_password(data.password),
        is_active=data.is_active,
        department_id=data.department_id,
        location_id=primary_location_id,
        default_business_unit_id=data.default_business_unit_id,
        default_location_id=default_location_id,
        default_department_id=data.default_department_id,
    )
    user.roles = roles
    user.access_locations = access_locations
    db.add(user)
    db.flush()
    record_audit(db, current_user, "USER_CREATED", "USER", f"Created user {user.username}", entity_id=user.id, after_data={"role_ids": [r.id for r in roles], "location_ids": [r.id for r in access_locations]})
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "Username or email is already in use") from exc
    return user_detail(get_editable_user(db, user.id))


@router.get("/roles", response_model=list[RoleSummary])
def list_assignable_roles(db: Session = Depends(get_db), _: User = Depends(require_admin)):
    return db.query(Role).options(selectinload(Role.permissions)).order_by(Role.name).all()


@router.get("/departments", response_model=list[DepartmentSummary])
def list_assignable_departments(db: Session = Depends(get_db), _: User = Depends(require_admin)):
    return db.query(Department).filter(Department.is_active.is_(True)).order_by(Department.name).all()


@router.get("/locations", response_model=list[LocationSummary])
def list_assignable_locations(db: Session = Depends(get_db), _: User = Depends(require_admin)):
    return db.query(Location).filter(Location.is_active.is_(True)).order_by(Location.name).all()


def _utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


@router.get("/sessions")
def list_active_sessions(db: Session = Depends(get_db), _: User = Depends(require_admin)):
    rows = (
        db.query(User)
        .options(
            selectinload(User.department),
            selectinload(User.location),
            selectinload(User.roles),
        )
        .filter(User.active_session_id.is_not(None))
        .order_by(User.session_last_activity_at.desc().nulls_last(), User.username)
        .all()
    )
    now = datetime.now(timezone.utc)
    items: list[dict[str, Any]] = []
    for user in rows:
        last_activity = _utc(user.session_last_activity_at)
        idle_seconds = int((now - last_activity).total_seconds()) if last_activity else None
        is_idle = idle_seconds is not None and idle_seconds > SESSION_IDLE_TIMEOUT.total_seconds()
        items.append(
            {
                "id": user.id,
                "username": user.username,
                "full_name": user.full_name,
                "email": user.email,
                "is_active": user.is_active,
                "department": user.department_id and {"id": user.department.id, "code": user.department.code, "name": user.department.name},
                "location": user.location_id and {"id": user.location.id, "code": user.location.code, "name": user.location.name},
                "roles": [{"id": role.id, "name": role.name} for role in user.roles],
                "session_id": user.active_session_id,
                "session_last_activity_at": last_activity,
                "idle_seconds": idle_seconds,
                "is_idle": is_idle,
            }
        )
    return {"items": items, "total_active_sessions": len(items)}


@router.post("/{user_id}/clear-session", status_code=204)
def clear_session(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    user = get_editable_user(db, user_id)
    if not user.active_session_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User has no active session")
    session_id = user.active_session_id
    last_activity = user.session_last_activity_at
    user.active_session_id = None
    user.session_last_activity_at = None
    record_audit(
        db,
        current_user,
        "USER_SESSION_CLEARED",
        "USER",
        f"Cleared active session for user {user.username}",
        entity_id=user.id,
        before_data={
            "session_id": session_id,
            "session_last_activity_at": last_activity.isoformat() if last_activity else None,
        },
    )
    db.commit()
    return None


@router.get("/{user_id}", response_model=UserDetailResponse)
def get_user(user_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    return user_detail(get_editable_user(db, user_id))


@router.patch("/{user_id}", response_model=UserDetailResponse)
def update_user(user_id: int, data: UserUpdate, db: Session = Depends(get_db), current_user: User = Depends(require_admin)):
    user = get_editable_user(db, user_id)
    changes = data.model_dump(exclude_unset=True)
    new_password = changes.pop("password", None)
    requested_location_ids = changes.pop("location_ids", None)
    for field in ("username", "email", "full_name", "is_active"):
        if field in changes and changes[field] is None:
            raise HTTPException(status_code=422, detail=f"{field} must not be null")
    if user.id == current_user.id and changes.get("is_active") is False and user.is_active:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="You cannot deactivate your own account")
    if user.id == current_user.id and "username" in changes and changes["username"] != user.username:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="You cannot change your own username while signed in; ask another administrator")
    if "username" in changes and db.query(User.id).filter(User.username == changes["username"], User.id != user_id).first():
        raise HTTPException(status_code=409, detail="Username is already in use")
    if "email" in changes and db.query(User.id).filter(User.email == changes["email"], User.id != user_id).first():
        raise HTTPException(status_code=409, detail="Email is already in use")
    if changes.get("department_id") is not None and not db.get(Department, changes["department_id"]):
        raise HTTPException(422, detail="Department does not exist")
    if changes.get("location_id") is not None and not db.get(Location, changes["location_id"]):
        raise HTTPException(422, detail="Location does not exist")
    if changes.get("default_location_id") is not None and not db.get(Location, changes["default_location_id"]):
        raise HTTPException(422, detail="Location does not exist")
    business_unit_id = changes.get("default_business_unit_id", user.default_business_unit_id)
    default_location_id = changes.get("default_location_id", user.default_location_id)
    default_department_id = changes.get("default_department_id", user.default_department_id)
    if business_unit_id:
        from app.models.business_unit import BusinessUnit
        if not db.get(BusinessUnit, business_unit_id):
            raise HTTPException(422, detail="Business Unit does not exist")
        if default_location_id and db.get(Location, default_location_id).business_unit_id != business_unit_id:
            raise HTTPException(422, detail="Default Location does not belong to Business Unit")
        if default_department_id:
            selected_department = db.get(Department, default_department_id)
            if selected_department and selected_department.business_unit_id not in (None, business_unit_id):
                raise HTTPException(422, detail="Default Department does not belong to Business Unit")
    before_location_ids = sorted(location.id for location in (user.access_locations or []))
    before_data = {field: getattr(user, field) for field in changes}
    if requested_location_ids is None and ("location_id" in changes or "default_location_id" in changes):
        new_location = changes["location_id"] if "location_id" in changes else user.location_id
        new_default = changes["default_location_id"] if "default_location_id" in changes else user.default_location_id
        new_primary = new_location or new_default
        requested_location_ids = [new_primary] if new_primary is not None else []
    if requested_location_ids is not None:
        before_data["location_ids"] = before_location_ids
    for field, value in changes.items():
        setattr(user, field, value)
    if requested_location_ids is not None:
        _sync_access_locations(db, user, requested_location_ids)
    if new_password is not None:
        user.password_hash = hash_password(new_password)
    after_data = {field: getattr(user, field) for field in changes}
    if requested_location_ids is not None:
        after_data["location_ids"] = sorted(location.id for location in (user.access_locations or []))
    if new_password is not None:
        after_data["password_changed"] = True
    if changes or new_password is not None or requested_location_ids is not None:
        record_audit(db, current_user, "USER_UPDATED", "USER", f"Updated user {user.username}", entity_id=user.id, before_data=before_data, after_data=after_data)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail="Username or email is already in use") from exc
    return user_detail(get_editable_user(db, user_id))


@router.put("/{user_id}/locations", response_model=UserDetailResponse)
def replace_user_locations(user_id: int, data: UserLocationsUpdate, db: Session = Depends(get_db), current_user: User = Depends(require_admin)):
    user = get_editable_user(db, user_id)
    before_data = {"location_ids": sorted(location.id for location in (user.access_locations or []))}
    _sync_access_locations(db, user, data.location_ids)
    after_data = {"location_ids": sorted(location.id for location in (user.access_locations or []))}
    if before_data["location_ids"] != after_data["location_ids"]:
        record_audit(db, current_user, "USER_LOCATIONS_UPDATED", "USER", f"Updated location access for user {user.username}", entity_id=user.id, before_data=before_data, after_data=after_data)
        db.commit()
    return user_detail(get_editable_user(db, user_id))


@router.put("/{user_id}/roles", response_model=UserDetailResponse)
def replace_user_roles(user_id: int, data: UserRolesUpdate, db: Session = Depends(get_db), current_user: User = Depends(require_admin)):
    user = get_editable_user(db, user_id)
    roles = _validate_roles(db, data.role_ids)
    current_role_ids = {role.id for role in user.roles}
    current_is_admin = is_superuser(user)
    next_is_admin = any(
        role.name.strip().upper().replace("_", " ") == "SYSTEM ADMINISTRATOR"
        for role in roles
    )
    if user.id == current_user.id and current_is_admin and not next_is_admin:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="You cannot remove your own administrator role")
    if current_role_ids != {role.id for role in roles}:
        before_data = {"role_ids": sorted(current_role_ids)}
        user.roles = roles
        db.flush()
        record_audit(db, current_user, "USER_ROLES_UPDATED", "USER", f"Updated roles for user {user.username}", entity_id=user.id, before_data=before_data, after_data={"role_ids": sorted(role.id for role in roles)})
        db.commit()
    return user_detail(get_editable_user(db, user_id))


@router.delete("/{user_id}", status_code=204)
def delete_user(user_id: int, db: Session = Depends(get_db), current_user: User = Depends(require_admin)):
    user = get_editable_user(db, user_id)
    if user.id == current_user.id:
        raise HTTPException(409, "You cannot delete your own account")
    if is_superuser(user):
        active_admins = [candidate for candidate in editable_user_query(db).filter(User.is_active.is_(True)).all() if is_superuser(candidate)]
        if len(active_admins) <= 1:
            raise HTTPException(409, "The final active administrator cannot be deleted")
    username = user.username
    record_audit(db, current_user, "USER_DELETED", "USER", f"Deleted user {username}", entity_id=user.id)
    db.delete(user)
    db.commit()
