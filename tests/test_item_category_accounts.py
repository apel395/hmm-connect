"""Item category accounting rules: category defaults, precedence and item fill."""
import unittest
from types import SimpleNamespace

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api.v1.products import _apply_system_coa
from app.models import Base
from app.models.accounting_setting import AccountingSetting
from app.models.chart_of_account import ChartOfAccount
from app.models.item_category_account_rule import ItemCategoryAccountRule
from app.models.item_group import ItemGroup
from app.models.item_subgroup import ItemSubgroup
from app.services.direct_coa_service import DirectCoaService
from app.services.item_category_policy import policy_for


class CategoryAccountRuleTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://")
        Base.metadata.create_all(self.engine)
        self.db = Session(self.engine)

        self.food_expense = self._account("500-100-100", "Beban Pokok Makanan", "EXPENSE")
        self.food_inventory = self._account("100-300-100", "Inv Makanan", "ASSET")
        self.beverage_expense = self._account("500-100-102", "Beban Pokok Minuman", "EXPENSE")
        self.beverage_inventory = self._account("100-300-500", "Inv Minuman", "ASSET")
        self.fixed_asset = self._account("100-600-104", "Furniture, Fixture and Equipment", "ASSET")

        group = ItemGroup(id=1, code="1", name="FOOD", item_type="BUY", is_active=True)
        self.db.add(group)
        self.db.flush()
        self.db.add(ItemSubgroup(id=11, code="1-8", name="GROCERIES", group_id=group.id, is_active=True))
        self.db.flush()

        self.db.add_all([
            ItemCategoryAccountRule(
                group_code="1", group_name="FOOD", subgroup_code="",
                inventory_treatment="DIRECT_USE",
                expense_account_id=self.food_expense.id,
                inventory_account_id=self.food_inventory.id,
            ),
            ItemCategoryAccountRule(
                group_code="1", group_name="FOOD", subgroup_code="1-8", subgroup_name="GROCERIES",
                inventory_treatment="STOCK",
                expense_account_id=self.food_expense.id,
                inventory_account_id=self.food_inventory.id,
            ),
            ItemCategoryAccountRule(
                group_code="4", group_name="ASSET", subgroup_code="",
                inventory_treatment="FIXED_ASSET",
                asset_account_id=self.fixed_asset.id,
            ),
        ])
        self.db.flush()

    def _account(self, number, name, account_type):
        row = ChartOfAccount(
            account_number=number, account_name=name, account_type=account_type,
            normal_balance="DEBIT", is_posting=True, is_active=True,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    @staticmethod
    def item(group_code="1", subgroup_code="1-1", **extra):
        values = dict(
            code="1-100001", inventory_account_id=None, purchase_account_id=None,
            asset_account_id=None, group_code=group_code, subgroup_code=subgroup_code,
            group_name="FOOD", subgroup_name="MEAT", inventory_treatment="DIRECT_USE",
            name="BEEF",
        )
        values.update(extra)
        return SimpleNamespace(**values)

    def test_group_rule_supplies_inventory_with_no_item_or_location_mapping(self):
        account = DirectCoaService(self.db).inventory_account(self.item(), 6)
        self.assertEqual(account.id, self.food_inventory.id)

    def test_subgroup_rule_wins_over_the_group_rule(self):
        subgroup = self.item(subgroup_code="1-8", subgroup_name="GROCERIES")
        self.assertEqual(DirectCoaService(self.db).category_rule(subgroup).inventory_treatment, "STOCK")

    def test_explicit_item_mapping_wins_over_the_category(self):
        item = self.item(inventory_account_id=self.beverage_inventory.id)
        account = DirectCoaService(self.db).inventory_account(item, 6)
        self.assertEqual(account.id, self.beverage_inventory.id)

    def test_item_expense_classification_beats_a_conflicting_category(self):
        # COFFEEMATE is grouped as Beverage but expensed as Makanan. The item's
        # own expense classification remains the signal for its inventory asset.
        item = self.item(purchase_account_id=self.beverage_expense.id)
        account = DirectCoaService(self.db).inventory_account(item, 6)
        self.assertEqual(account.id, self.beverage_inventory.id)

    def test_category_supplies_the_expense_account(self):
        account = DirectCoaService(self.db).expense_account(self.item())
        self.assertEqual(account.id, self.food_expense.id)

    def test_explicit_expense_still_wins(self):
        item = self.item(purchase_account_id=self.beverage_expense.id)
        account = DirectCoaService(self.db).expense_account(item)
        self.assertEqual(account.id, self.beverage_expense.id)

    def test_fixed_asset_category_supplies_the_asset_account(self):
        item = self.item(
            group_code="4", subgroup_code="4-2", group_name="ASSET",
            subgroup_name="FURNITURE", inventory_treatment="FIXED_ASSET",
        )
        account = DirectCoaService(self.db).fixed_asset_account(item)
        self.assertEqual(account.id, self.fixed_asset.id)

    def test_location_and_global_fallbacks_still_work_without_a_rule(self):
        self.db.query(ItemCategoryAccountRule).delete()
        self.db.add(AccountingSetting(
            setting_key="INVENTORY_FOOD_ACCOUNT", account_id=self.food_inventory.id,
        ))
        self.db.flush()
        account = DirectCoaService(self.db).inventory_account(self.item(), 6)
        self.assertEqual(account.id, self.food_inventory.id)

    def test_missing_rule_and_mappings_still_asks_for_a_mapping(self):
        self.db.query(ItemCategoryAccountRule).delete()
        self.db.flush()
        with self.assertRaises(HTTPException):
            DirectCoaService(self.db).inventory_account(self.item(), 6)

    def test_new_item_fills_treatment_and_accounts_from_the_category(self):
        payload = {
            "item_type": "BUY", "inventory_treatment": "REVIEW_REQUIRED",
            "group_code": "1", "subgroup_code": "1-8",
            "inventory_account_id": None, "purchase_account_id": None,
        }
        _apply_system_coa(self.db, payload)
        self.assertEqual(payload["inventory_treatment"], "STOCK")
        self.assertEqual(payload["purchase_account_id"], self.food_expense.id)
        self.assertEqual(payload["inventory_account_id"], self.food_inventory.id)

    def test_explicit_item_values_are_never_replaced(self):
        payload = {
            "item_type": "BUY", "inventory_treatment": "STOCK",
            "group_code": "1", "subgroup_code": "1-1",
            "inventory_account_id": self.beverage_inventory.id,
            "purchase_account_id": self.beverage_expense.id,
        }
        _apply_system_coa(self.db, payload)
        self.assertEqual(payload["inventory_account_id"], self.beverage_inventory.id)
        self.assertEqual(payload["purchase_account_id"], self.beverage_expense.id)

    def test_conflicting_expense_uses_its_own_inventory_pair_on_save(self):
        payload = {
            "item_type": "BUY", "inventory_treatment": "STOCK",
            "group_code": "1", "subgroup_code": "1-1",
            "inventory_account_id": None,
            "purchase_account_id": self.beverage_expense.id,
        }
        _apply_system_coa(self.db, payload)
        self.assertEqual(payload["inventory_account_id"], self.beverage_inventory.id)

    def test_category_policy_returns_the_rule_and_accounts(self):
        policy = policy_for(self.db, group_name="FOOD", subgroup_name="GROCERIES")
        self.assertEqual(policy["source"], "category")
        self.assertEqual(policy["suggested_treatment"], "STOCK")
        self.assertEqual(policy["suggested_expense_account"]["id"], self.food_expense.id)
        self.assertEqual(policy["suggested_inventory_account"]["id"], self.food_inventory.id)

    def test_accounting_preview_explains_the_source(self):
        preview = DirectCoaService(self.db).accounting_preview(
            self.item(purchase_account_id=self.beverage_expense.id), 6,
        )
        self.assertEqual(preview["warehouse"]["source"], "expense_pair")
        self.assertEqual(preview["warehouse"]["account"]["account_code"], "100-300-500")
        self.assertEqual(preview["direct_use"]["source"], "item")
        self.assertEqual(preview["category"]["group_name"], "FOOD")

    def test_accounting_preview_reports_a_missing_mapping(self):
        self.db.query(ItemCategoryAccountRule).delete()
        self.db.flush()
        preview = DirectCoaService(self.db).accounting_preview(self.item(), 6)
        self.assertIsNone(preview["warehouse"]["account"])
        self.assertIn("Inventory Asset COA", preview["warehouse"]["error"])


if __name__ == "__main__":
    unittest.main()
