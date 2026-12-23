from fastapi import HTTPException
from sqlalchemy.orm import Query

from app.dependencies.authorization import is_superuser
from app.models.user import User
from app.models.warehouse import Warehouse


def assigned_location_ids(user: User) -> list[int]:
    """Return every row-level location scope assigned to an operational user."""
    if is_superuser(user):
        return []
    locations = getattr(user, "access_locations", None) or []
    ids = sorted({location.id for location in locations if location is not None})
    if ids:
        return ids
    # Legacy callers/tests may construct a lightweight user without the
    # relationship loaded; fall back to the historical single-location fields.
    fallback = getattr(user, "default_location_id", None) or getattr(user, "location_id", None)
    return [fallback] if fallback is not None else []


def assigned_location_id(user: User) -> int | None:
    """Return the default/primary location scope for backward compatibility."""
    ids = assigned_location_ids(user)
    if not ids:
        return None
    primary = getattr(user, "default_location_id", None) or getattr(user, "location_id", None)
    return primary if primary in ids else ids[0]


def apply_location_scope(query: Query, location_column, user: User) -> Query:
    """Restrict a query to the user's assigned locations when any are set.

    location_column accepts either a SQLAlchemy column or a mapped model for
    backward compatibility with endpoints merged before the centralized API.
    """
    location_ids = assigned_location_ids(user)
    if not location_ids:
        return query
    column = getattr(location_column, "location_id", location_column)
    if column is None:
        raise RuntimeError("Location scope requires a location column")
    if len(location_ids) == 1:
        return query.filter(column == location_ids[0])
    return query.filter(column.in_(location_ids))


def require_location_access(document_location_id: int | None, user: User) -> None:
    """Hide documents outside the user's assigned locations."""
    location_ids = assigned_location_ids(user)
    if location_ids and document_location_id not in location_ids:
        raise HTTPException(status_code=404, detail="Document not found")


# Compatibility alias for endpoints already using the previous helper name.
def enforce_location_access(user: User, location_id: int | None) -> None:
    require_location_access(location_id, user)


def resolve_location_id(user: User, requested_location_id: int | None) -> int | None:
    """Resolve a location while allowing any location in the user's scope.

    Unscoped users keep the requested value. A scoped user requesting another
    allowed location gets that location; an omitted location resolves to the
    user's primary/default location.
    """
    location_ids = assigned_location_ids(user)
    if not location_ids:
        return requested_location_id
    if requested_location_id is None:
        return assigned_location_id(user)
    if requested_location_id not in location_ids:
        raise HTTPException(status_code=404, detail="Location not found")
    return requested_location_id


def apply_warehouse_scope(query: Query, user: User) -> Query:
    location_ids = assigned_location_ids(user)
    if not location_ids:
        return query
    if len(location_ids) == 1:
        return query.filter(Warehouse.location_id == location_ids[0])
    return query.filter(Warehouse.location_id.in_(location_ids))


def enforce_warehouse_access(user: User, warehouse: Warehouse) -> None:
    require_location_access(warehouse.location_id, user)
