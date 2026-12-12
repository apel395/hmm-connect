"""Grant quick-create to the roles that already create goods receipts.

`products.quick_create` exists so receiving operators can add a restricted BUY
item without an Administrator. The permission was created ungranted while the
in-receiving dialog was still being finished. The dialog now applies the item
category defaults, so the operational receiving roles can use it.

Additive and idempotent. Custom roles are not changed; administrators can still
grant or revoke the permission from the Roles screen.

Revision ID: 20261213_quick_create_roles
Revises: 20261212_item_category_accounts
"""

from alembic import op

revision = "20261213_quick_create_roles"
down_revision = "20261212_item_category_accounts"
branch_labels = None
depends_on = None

RECEIVING_ROLES = ("PURCHASING", "WAREHOUSE", "STORE")


def upgrade():
    # Match the exact role names that currently hold receiving.create in the
    # standard matrix. If a role is renamed or missing, the INSERT simply skips
    # it; no other role mapping is touched.
    op.execute(
        """
        INSERT INTO role_permissions (role_id, permission_id)
        SELECT r.id, p.id
        FROM roles r
        JOIN permissions p ON p.code = 'products.quick_create'
        WHERE r.name IN ('PURCHASING', 'WAREHOUSE', 'STORE')
        ON CONFLICT DO NOTHING
        """
    )


def downgrade():
    # Role mappings are live administrator-managed configuration. Downgrade
    # intentionally leaves them intact, matching the standard-role migration.
    pass
