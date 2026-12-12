from sqlalchemy import Boolean, ForeignKey, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin


class ItemCategoryAccountRule(Base, TimestampMixin):
    """Accounting defaults owned by an Item Master category.

    A rule at subgroup level overrides the rule for its group. Explicit Item
    Master mappings always win at posting time; this table only supplies the
    missing defaults so Finance does not configure the same pair on every item.
    """

    __tablename__ = "item_category_account_rules"
    __table_args__ = (
        UniqueConstraint("group_code", "subgroup_code", name="uq_item_category_account_rule_scope"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)

    group_code: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    group_name: Mapped[str] = mapped_column(String(100), nullable=False)
    subgroup_code: Mapped[str | None] = mapped_column(String(10), nullable=True, index=True)
    subgroup_name: Mapped[str | None] = mapped_column(String(100), nullable=True)

    inventory_treatment: Mapped[str] = mapped_column(
        String(24),
        nullable=False,
        default="PER_RECEIPT",
        server_default="PER_RECEIPT",
    )
    expense_account_id: Mapped[int | None] = mapped_column(
        ForeignKey("chart_of_accounts.id"), nullable=True,
    )
    inventory_account_id: Mapped[int | None] = mapped_column(
        ForeignKey("chart_of_accounts.id"), nullable=True,
    )
    asset_account_id: Mapped[int | None] = mapped_column(
        ForeignKey("chart_of_accounts.id"), nullable=True,
    )

    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    expense_account = relationship("ChartOfAccount", foreign_keys=[expense_account_id])
    inventory_account = relationship("ChartOfAccount", foreign_keys=[inventory_account_id])
    asset_account = relationship("ChartOfAccount", foreign_keys=[asset_account_id])
