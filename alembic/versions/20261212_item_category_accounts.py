"""Item category accounting defaults.

Creates an explicit category -> accounting rule table. The rule is seeded from
the categories and the accounts already used by production, so the system can
derive inventory, expense and fixed-asset defaults from the Item Master category
instead of matching account names at posting time.

Additive only: no product, receipt, stock or journal row is rewritten. Existing
items keep their explicit mappings; the category supplies only missing defaults.

Revision ID: 20261212_item_category_accounts
Revises: 20261211_inventory_coa_fallback
"""

import sqlalchemy as sa
from alembic import op

revision = "20261212_item_category_accounts"
down_revision = "20261211_inventory_coa_fallback"
branch_labels = None
depends_on = None


# group_code, subgroup_code ('' = group default), treatment, expense, inventory, asset
RULES = [
    ("1", "", "DIRECT_USE", "500-100-100", "100-300-100", None),
    ("1", "1-8", "STOCK", "500-100-100", "100-300-100", None),
    ("2", "", "DIRECT_USE", "500-100-102", "100-300-500", None),
    ("2", "2-1", "STOCK", "500-100-102", "100-300-500", None),
    ("2", "2-8", "STOCK", "500-100-102", "100-300-500", None),
    ("3", "", "STOCK", "500-100-101", "100-300-700", None),
    ("3", "3-2", "STOCK", "700-500-104", "100-300-700", None),
    ("3", "3-3", "STOCK", "700-500-103", "100-300-700", None),
    ("3", "3-4", "DIRECT_USE", "700-500-103", "100-300-700", None),
    ("3", "3-5", "DIRECT_USE", "500-100-999", "100-300-700", None),
    ("3", "3-6", "DIRECT_USE", "700-500-114", "100-300-800", None),
    ("3", "3-7", "STOCK", "700-500-114", "100-300-800", None),
    ("3", "3-8", "STOCK", "500-100-101", "100-300-700", None),
    ("3", "3-9", "DIRECT_USE", "500-100-101", "100-300-700", None),
    ("3", "3-10", "STOCK", "500-100-101", "100-300-700", None),
    ("4", "", "FIXED_ASSET", None, None, "100-600-104"),
    ("4", "4-1", "FIXED_ASSET", None, None, "100-600-101"),
    ("4", "4-2", "FIXED_ASSET", None, None, "100-600-104"),
    ("4", "4-3", "FIXED_ASSET", None, None, "100-600-102"),
    ("4", "4-4", "FIXED_ASSET", None, None, "100-600-105"),
    ("4", "4-5", "FIXED_ASSET", None, None, "100-600-103"),
]


def upgrade():
    op.create_table(
        "item_category_account_rules",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("group_code", sa.String(length=10), nullable=False),
        sa.Column("group_name", sa.String(length=100), nullable=False),
        sa.Column("subgroup_code", sa.String(length=10), nullable=True),
        sa.Column("subgroup_name", sa.String(length=100), nullable=True),
        sa.Column("inventory_treatment", sa.String(length=24), nullable=False, server_default="PER_RECEIPT"),
        sa.Column("expense_account_id", sa.Integer(), sa.ForeignKey("chart_of_accounts.id"), nullable=True),
        sa.Column("inventory_account_id", sa.Integer(), sa.ForeignKey("chart_of_accounts.id"), nullable=True),
        sa.Column("asset_account_id", sa.Integer(), sa.ForeignKey("chart_of_accounts.id"), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("group_code", "subgroup_code", name="uq_item_category_account_rule_scope"),
    )
    op.create_index(
        "ix_item_category_account_rules_group_code",
        "item_category_account_rules",
        ["group_code"],
    )
    op.create_index(
        "ix_item_category_account_rules_subgroup_code",
        "item_category_account_rules",
        ["subgroup_code"],
    )

    bind = op.get_bind()
    statement = sa.text(
        """
        INSERT INTO item_category_account_rules (
            group_code, group_name, subgroup_code, subgroup_name,
            inventory_treatment, expense_account_id, inventory_account_id,
            asset_account_id, is_active, notes, created_at, updated_at
        )
        SELECT g.code, g.name, :subgroup_code,
               (SELECT s.name FROM item_subgroups s WHERE s.code = :subgroup_code LIMIT 1),
               :treatment,
               (SELECT a.id FROM chart_of_accounts a WHERE a.account_number = :expense LIMIT 1),
               (SELECT a.id FROM chart_of_accounts a WHERE a.account_number = :inventory LIMIT 1),
               (SELECT a.id FROM chart_of_accounts a WHERE a.account_number = :asset LIMIT 1),
               true, :notes, now(), now()
        FROM item_groups g
        WHERE g.code = :group_code
        ON CONFLICT (group_code, subgroup_code) DO NOTHING
        """
    )
    for group_code, subgroup_code, treatment, expense, inventory, asset in RULES:
        bind.execute(
            statement,
            {
                "group_code": group_code,
                "subgroup_code": subgroup_code,
                "treatment": treatment,
                "expense": expense,
                "inventory": inventory,
                "asset": asset,
                "notes": "Seeded from the accounts already used by this category.",
            },
        )


def downgrade():
    op.drop_index("ix_item_category_account_rules_subgroup_code", table_name="item_category_account_rules")
    op.drop_index("ix_item_category_account_rules_group_code", table_name="item_category_account_rules")
    op.drop_table("item_category_account_rules")
