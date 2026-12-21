"""Add customizable Profit & Loss report layout configuration.

Stores presentation-only layout choices (section labels, parent groups,
visibility and order) on the existing financial report setup row. No journal,
ledger or account classification is rewritten.

Revision ID: 20261221_financial_report_layout
Revises: 20261215_pos_invoice_withholding
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "20261221_financial_report_layout"
down_revision: Union[str, Sequence[str], None] = "20261215_pos_invoice_withholding"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "financial_report_settings",
        sa.Column("layout", sa.JSON(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("financial_report_settings", "layout")
