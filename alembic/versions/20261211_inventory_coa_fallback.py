"""Inventory COA: add global category fallbacks for newer locations.

Additive data only. The fallback accounts are seeded from the existing
location-level inventory mappings, so the chart used by the original locations
becomes the last resort for locations that never received their own settings.
No receipt, stock, journal or product row is rewritten.

"""

from alembic import op

revision = "20261211_inventory_coa_fallback"
down_revision = "20261210_phase1_pricing_routing"
branch_labels = None
depends_on = None

ROLES = ("BEVERAGE", "FOOD", "MATERIAL")


def upgrade():
    for role in ROLES:
        op.execute(
            f"""
            INSERT INTO accounting_settings (setting_key, account_id, description)
            SELECT 'INVENTORY_{role}_ACCOUNT', account_id,
                   'Global fallback inventory COA for {role.lower()} stock'
            FROM accounting_settings
            WHERE setting_key LIKE 'LOCATION\\_%\\_INVENTORY\\_{role}'
            ORDER BY id
            LIMIT 1
            ON CONFLICT (setting_key) DO NOTHING
            """
        )


def downgrade():
    for role in ROLES:
        op.execute(
            f"DELETE FROM accounting_settings WHERE setting_key = 'INVENTORY_{role}_ACCOUNT'"
        )
