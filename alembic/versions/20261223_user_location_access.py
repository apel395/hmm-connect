"""Add multi-location access assignments for users.

Backfills every existing user with their current effective location so
single-location behavior is preserved until an administrator grants more.

Revision ID: 20261223_user_location_access
Revises: 20261221_financial_report_layout
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "20261223_user_location_access"
down_revision: Union[str, Sequence[str], None] = "20261221_financial_report_layout"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "user_location_access",
        sa.Column(
            "user_id",
            sa.Integer(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
            nullable=False,
        ),
        sa.Column(
            "location_id",
            sa.Integer(),
            sa.ForeignKey("locations.id", ondelete="CASCADE"),
            primary_key=True,
            nullable=False,
        ),
    )
    op.execute(
        """
        INSERT INTO user_location_access (user_id, location_id)
        SELECT id, COALESCE(default_location_id, location_id)
        FROM users
        WHERE COALESCE(default_location_id, location_id) IS NOT NULL
        ON CONFLICT DO NOTHING
        """
    )


def downgrade() -> None:
    op.drop_table("user_location_access")
