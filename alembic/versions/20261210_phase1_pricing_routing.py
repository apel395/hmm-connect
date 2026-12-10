"""Phase 1 pricing/routing: tax-review queue, price indexes, quick-create permission.

Additive only. No historical receipt, inventory, journal, product or invoice rows
are rewritten. The tax-review columns default to false, so every existing Market
List keeps its current behaviour.

"""

import sqlalchemy as sa
from alembic import op

revision = "20261210_phase1_pricing_routing"
down_revision = "20261202_receiving_photo_import"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "market_lists",
        sa.Column("tax_review_flagged", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.add_column(
        "market_lists",
        sa.Column("tax_review_note", sa.String(length=255), nullable=True),
    )
    # Location-aware price lookup filters by product then joins the receipt.
    op.create_index(
        "ix_goods_receipt_items_product_receipt",
        "goods_receipt_items",
        ["product_id", "goods_receipt_id"],
    )
    # Receiving history is the primary price source; scope it by document location.
    op.create_index(
        "ix_goods_receipts_location_received_at",
        "goods_receipts",
        ["location_id", "received_at"],
    )
    # New permission is granted to no role by default. SYSTEM_ADMINISTRATOR
    # already bypasses permission checks; admins can grant it explicitly.
    op.execute(
        "INSERT INTO permissions (code, description) "
        "VALUES ('products.quick_create', 'Create a restricted Item Master record while receiving') "
        "ON CONFLICT (code) DO NOTHING"
    )


def downgrade():
    op.execute(
        "DELETE FROM permissions WHERE code = 'products.quick_create' "
        "AND NOT EXISTS (SELECT 1 FROM role_permissions rp "
        "JOIN permissions p ON p.id = rp.permission_id "
        "WHERE p.code = 'products.quick_create')"
    )
    op.drop_index("ix_goods_receipts_location_received_at", table_name="goods_receipts")
    op.drop_index("ix_goods_receipt_items_product_receipt", table_name="goods_receipt_items")
    op.drop_column("market_lists", "tax_review_note")
    op.drop_column("market_lists", "tax_review_flagged")
