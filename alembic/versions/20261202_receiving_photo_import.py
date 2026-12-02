"""Add historical Receiving photo import jobs."""

import sqlalchemy as sa
from alembic import op

revision = "20261202_receiving_photo_import"
down_revision = "20261128_receiving_discount_account"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "receiving_photo_imports",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("photos", sa.JSON(), nullable=False),
        sa.Column("extraction", sa.JSON(), nullable=True),
        sa.Column("supplier_id", sa.Integer(), sa.ForeignKey("suppliers.id", ondelete="SET NULL"), nullable=True),
        sa.Column("invoice_number", sa.String(100), nullable=True),
        sa.Column("receipt_ids", sa.JSON(), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_receiving_photo_imports_status", "receiving_photo_imports", ["status"])
    op.create_index("ix_receiving_photo_imports_supplier_id", "receiving_photo_imports", ["supplier_id"])
    op.create_index("ix_receiving_photo_imports_user_id", "receiving_photo_imports", ["user_id"])


def downgrade():
    op.drop_table("receiving_photo_imports")
