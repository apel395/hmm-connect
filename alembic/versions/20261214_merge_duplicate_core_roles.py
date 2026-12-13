"""Merge the legacy space-named approval roles into their canonical roles.

Older approval migrations created role names with spaces while the standard
operational matrix, the frontend legacy guards and the seeded workflow steps use
underscores. Approval matching already normalizes both spellings, so the two
rows are the same business role with different assignments.

This migration unions permissions and users into the underscore role, moves any
workflow step reference, and removes the empty legacy row. Nothing is dropped
from the canonical role; every user and permission that existed before still
exists after.

Downgrade intentionally does nothing: role membership is live administrator
configuration and re-creating a duplicate would not restore a meaningful state.

Revision ID: 20261214_merge_duplicate_core_roles
Revises: 20261213_quick_create_roles
"""

import sqlalchemy as sa
from alembic import op

revision = "20261214_merge_duplicate_core_roles"
down_revision = "20261213_quick_create_roles"
branch_labels = None
depends_on = None


# (legacy name, canonical name, canonical description)
ROLE_PAIRS = (
    (
        "GENERAL MANAGER",
        "GENERAL_MANAGER",
        "Executive monitoring and final approval access.",
    ),
    (
        "HO PURCHASING",
        "HO_PURCHASING",
        "Head Office purchasing approval and procurement operations.",
    ),
    (
        "PM/CAMP BOSS",
        "PM/CAMP_BOSS",
        "Location senior approver for PR, Market List, and Receiving workflows.",
    ),
)


def _scalar(bind, sql, **params):
    return bind.execute(sa.text(sql), params).scalar()


def upgrade():
    bind = op.get_bind()

    for legacy, canonical, description in ROLE_PAIRS:
        legacy_id = _scalar(bind, "SELECT id FROM roles WHERE name = :name", name=legacy)
        if legacy_id is None:
            # Already merged or never seeded; keep the migration idempotent.
            continue

        bind.execute(
            sa.text(
                "INSERT INTO roles (name, description) "
                "SELECT :canonical, :description "
                "WHERE NOT EXISTS (SELECT 1 FROM roles WHERE name = :canonical)"
            ),
            {"canonical": canonical, "description": description},
        )
        canonical_id = _scalar(
            bind, "SELECT id FROM roles WHERE name = :name", name=canonical
        )

        # Union the grants and memberships before deleting the legacy row.
        bind.execute(
            sa.text(
                "INSERT INTO role_permissions (role_id, permission_id) "
                "SELECT :canonical_id, permission_id FROM role_permissions "
                "WHERE role_id = :legacy_id "
                "ON CONFLICT DO NOTHING"
            ),
            {"canonical_id": canonical_id, "legacy_id": legacy_id},
        )
        bind.execute(
            sa.text(
                "INSERT INTO user_roles (user_id, role_id) "
                "SELECT user_id, :canonical_id FROM user_roles "
                "WHERE role_id = :legacy_id "
                "ON CONFLICT DO NOTHING"
            ),
            {"canonical_id": canonical_id, "legacy_id": legacy_id},
        )
        bind.execute(
            sa.text(
                "UPDATE approval_workflow_steps SET approver_role_id = :canonical_id "
                "WHERE approver_role_id = :legacy_id"
            ),
            {"canonical_id": canonical_id, "legacy_id": legacy_id},
        )
        bind.execute(
            sa.text("DELETE FROM roles WHERE id = :legacy_id"),
            {"legacy_id": legacy_id},
        )


def downgrade():
    # Role membership is live administrator-managed configuration. Do not
    # recreate a duplicate role or split assignments during a rollback.
    pass
