"""separate legal invoice date and PPh 23 withholding from revenue

Revision ID: 20261215_pos_invoice_withholding
Revises: 20261214_merge_duplicate_core_roles
Create Date: 2026-12-15
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "20261215_pos_invoice_withholding"

down_revision: Union[str, Sequence[str], None] = "20261214_merge_duplicate_core_roles"

branch_labels: Union[str, Sequence[str], None] = None

depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:

    op.add_column(
        "sales_transactions",
        sa.Column("invoice_date", sa.Date(), nullable=True),
    )

    op.add_column(
        "sales_transactions",
        sa.Column(
            "pph23_amount",
            sa.Numeric(18, 2),
            nullable=False,
            server_default="0",
        ),
    )

    op.add_column(
        "sales_transaction_lines",
        sa.Column(
            "pph23_rate",
            sa.Numeric(7, 4),
            nullable=False,
            server_default="0",
        ),
    )

    op.add_column(
        "sales_transaction_lines",
        sa.Column(
            "pph23_amount",
            sa.Numeric(18, 2),
            nullable=False,
            server_default="0",
        ),
    )


def downgrade() -> None:

    op.drop_column("sales_transaction_lines", "pph23_amount")

    op.drop_column("sales_transaction_lines", "pph23_rate")

    op.drop_column("sales_transactions", "pph23_amount")

    op.drop_column("sales_transactions", "invoice_date")
