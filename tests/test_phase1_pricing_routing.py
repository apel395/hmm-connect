"""Phase 1 safety tests: per-receipt routing, COA preservation, price layering."""
from decimal import Decimal
import re
from types import SimpleNamespace
import unittest

from fastapi import HTTPException
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session

from app.api.v1.products import _apply_system_coa, _normalize_item_coa, quick_create_product
from app.models import Base
from app.models.accounting_setting import AccountingSetting
from app.models.chart_of_account import ChartOfAccount
from app.models.item_group import ItemGroup
from app.models.item_subgroup import ItemSubgroup
from app.models.product import Product
from app.schemas.product import QuickItemCreate
from app.services.direct_coa_service import DirectCoaService
from app.services.goods_receipt_service import GoodsReceiptService as Service
from app.services.item_category_policy import policy_for
from app.services.item_reference_cost import location_price_payload
from app.services.receiving_destination import (
    master_destination,
    resolve_destination,
)


class Resolver:
    def inventory_account(self, product, location):
        return "inventory"

    def expense_account(self, product):
        return "expense"

    def fixed_asset_account(self, product):
        return "fixed_asset"


def product(treatment, **extra):
    return SimpleNamespace(code="P1", inventory_treatment=treatment, **extra)


def receipt(destination, *items):
    return SimpleNamespace(
        destination_type=destination,
        location_id=6,
        items=[SimpleNamespace(product=item, destination_type=destination) for item in items],
    )


class PerReceiptRoutingTests(unittest.TestCase):
    def test_per_receipt_has_no_item_master_default(self):
        self.assertIsNone(master_destination(product("PER_RECEIPT")))

    def test_per_receipt_requires_explicit_destination_without_a_reason(self):
        with self.assertRaises(HTTPException):
            resolve_destination(product("PER_RECEIPT"))
        destination, reason = resolve_destination(product("PER_RECEIPT"), "WAREHOUSE")
        self.assertEqual(destination, "WAREHOUSE")
        self.assertIsNone(reason)
        destination, reason = resolve_destination(product("PER_RECEIPT"), "DIRECT_USE")
        self.assertEqual(destination, "DIRECT_USE")
        self.assertIsNone(reason)

    def test_inherited_stock_default_still_needs_a_reason_to_go_direct(self):
        with self.assertRaises(HTTPException):
            resolve_destination(product("STOCK"), "DIRECT_USE")
        destination, reason = resolve_destination(product("STOCK"), "DIRECT_USE", "Spoiled before storing")
        self.assertEqual(destination, "DIRECT_USE")
        self.assertEqual(reason, "Spoiled before storing")

    def test_per_receipt_lines_must_choose_a_destination_before_posting(self):
        item = SimpleNamespace(product=product("PER_RECEIPT"), destination_type=None)
        doc = SimpleNamespace(destination_type=None, location_id=6, items=[item])
        with self.assertRaises(HTTPException):
            Service._validate_item_treatments(doc)
        item.destination_type = "WAREHOUSE"
        Service._validate_item_treatments(doc)

    def test_per_receipt_debits_inventory_or_expense_by_line(self):
        stock_line = SimpleNamespace(product=product("PER_RECEIPT"), destination_type="WAREHOUSE")
        direct_line = SimpleNamespace(product=product("PER_RECEIPT"), destination_type="DIRECT_USE")
        doc = SimpleNamespace(destination_type="MIXED", location_id=6, items=[stock_line, direct_line])
        self.assertEqual(Service._receiving_debit_account(Resolver(), doc, stock_line.product, destination_type="WAREHOUSE"), "inventory")
        self.assertEqual(Service._receiving_debit_account(Resolver(), doc, direct_line.product, destination_type="DIRECT_USE"), "expense")


class CoaPreservationTests(unittest.TestCase):
    def test_editing_a_stock_item_keeps_its_dual_expense_mapping(self):
        existing = SimpleNamespace(item_type="BUY", inventory_treatment="STOCK")
        payload = {"inventory_treatment": "STOCK", "inventory_account_id": 11, "purchase_account_id": 22}
        _normalize_item_coa(payload, existing)
        self.assertEqual(payload["purchase_account_id"], 22)
        self.assertEqual(payload["inventory_account_id"], 11)

    def test_sell_items_still_drop_purchasing_offsets(self):
        payload = {"item_type": "SELL", "purchase_account_id": 22, "inventory_account_id": 11}
        _normalize_item_coa(payload)
        self.assertIsNone(payload["purchase_account_id"])
        self.assertIsNone(payload["inventory_account_id"])


class PriceLayeringTests(unittest.TestCase):
    def test_location_receipt_beats_wider_history_and_master(self):
        item = SimpleNamespace(cost_price=Decimal("500"))
        payload = location_price_payload(
            item,
            {"last_purchase_price": Decimal("1200"), "last_purchase_receipt_number": "GR-1",
             "last_purchase_date": "2026-12-01", "last_purchase_location_id": 7},
            {"last_purchase_price": Decimal("1000"), "last_purchase_receipt_number": "GR-OLD"},
        )
        self.assertEqual(payload["suggested_unit_cost"], Decimal("1200"))
        self.assertEqual(payload["suggested_price_source"], "LOCATION_RECEIPT")
        self.assertEqual(payload["location_last_purchase_price"], Decimal("1200"))

    def test_wider_history_is_used_when_location_has_no_receipt(self):
        item = SimpleNamespace(cost_price=Decimal("500"))
        payload = location_price_payload(
            item,
            {},
            {"last_purchase_price": Decimal("1000"), "last_purchase_receipt_number": "GR-OLD"},
        )
        self.assertEqual(payload["suggested_unit_cost"], Decimal("1000"))
        self.assertEqual(payload["suggested_price_source"], "RECEIPT_HISTORY")

    def test_master_cost_is_only_a_fallback(self):
        item = SimpleNamespace(cost_price=Decimal("500"))
        payload = location_price_payload(item)
        self.assertEqual(payload["suggested_unit_cost"], Decimal("500"))
        self.assertEqual(payload["suggested_price_source"], "ITEM_MASTER")

    def test_no_price_stays_blank(self):
        item = SimpleNamespace(cost_price=Decimal("0"))
        payload = location_price_payload(item)
        self.assertIsNone(payload["suggested_unit_cost"])
        self.assertIsNone(payload["suggested_price_source"])


class CategoryPolicyTests(unittest.TestCase):
    def test_dominant_history_suggests_but_does_not_force(self):
        payload = policy_for(None, subgroup_name="VEGETABLES", group_name="CATERING FOOD")
        self.assertEqual(payload["suggested_treatment"], "DIRECT_USE")
        self.assertFalse(payload["requires_choice"])

    def test_split_subgroup_asks_for_choice(self):
        payload = policy_for(None, subgroup_name="UTENSILS")
        self.assertTrue(payload["requires_choice"])
        self.assertEqual(payload["suggested_treatment"], "PER_RECEIPT")

    def test_unknown_subgroup_stays_review_required(self):
        payload = policy_for(None, subgroup_name="MYSTERY")
        self.assertIsNone(payload["suggested_treatment"])
        self.assertFalse(payload["requires_choice"])


class QuickCreateTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://")

        @event.listens_for(self.engine, "connect")
        def _sqlite_regexp_replace(connection, _record):
            connection.create_function(
                "regexp_replace", 4,
                lambda value, pattern, replacement, _flags: re.sub(pattern, replacement, value or ""),
            )

        Base.metadata.create_all(self.engine)
        self.db = Session(self.engine, autoflush=False)
        inventory = ChartOfAccount(
            account_number="100-300-100", account_name="Inventory",
            account_type="ASSET", normal_balance="DEBIT", is_posting=True, is_active=True,
        )
        expense = ChartOfAccount(
            account_number="500-100-100", account_name="Food cost",
            account_type="EXPENSE", normal_balance="DEBIT", is_posting=True, is_active=True,
        )
        group = ItemGroup(id=1, code="1", name="FOOD", item_type="BUY", is_active=True)
        subgroup = ItemSubgroup(id=1, code="1-1", name="VEGETABLES", group_id=1, is_active=True)
        self.db.add_all([inventory, expense, group, subgroup])
        self.db.flush()
        self.inventory_id, self.expense_id = inventory.id, expense.id
        self.user = SimpleNamespace(
            id=1, full_name="QA", username="qa", department=None, location=None, roles=[],
        )

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def _payload(self, name="QA TOMATO"):
        return QuickItemCreate(
            name=name, group_code="1", subgroup_code="1-1", uom="KG",
            inventory_treatment="DIRECT_USE", purchase_account_id=self.expense_id,
        )

    def test_quick_create_returns_a_minimal_buy_item(self):
        product = quick_create_product(self._payload(), self.db, self.user)
        self.assertTrue(product.code.startswith("1-1"))
        self.assertEqual(product.item_type, "BUY")
        self.assertEqual(product.catalog_type, "CATERING")
        self.assertEqual(product.inventory_treatment, "DIRECT_USE")
        self.assertEqual(product.tax_category, "REVIEW_REQUIRED")
        self.assertEqual(product.selling_price, Decimal("0"))
        self.assertEqual(product.cost_price, Decimal("0"))

    def test_quick_create_rejects_duplicate_names(self):
        quick_create_product(self._payload(), self.db, self.user)
        with self.assertRaises(HTTPException) as raised:
            quick_create_product(self._payload("  qa   tomato "), self.db, self.user)
        self.assertEqual(raised.exception.status_code, 409)


class InventoryFallbackTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://")
        Base.metadata.create_all(self.engine)
        self.db = Session(self.engine)
        self.beverage_inventory = ChartOfAccount(
            account_number="100-300-500", account_name="Inv Minuman",
            account_type="ASSET", normal_balance="DEBIT", is_posting=True, is_active=True,
        )
        self.food_inventory = ChartOfAccount(
            account_number="100-300-100", account_name="Inv Makanan",
            account_type="ASSET", normal_balance="DEBIT", is_posting=True, is_active=True,
        )
        self.food_expense = ChartOfAccount(
            account_number="500-100-100", account_name="Beban Pokok Makanan",
            account_type="EXPENSE", normal_balance="DEBIT", is_posting=True, is_active=True,
        )
        self.db.add_all([
            self.beverage_inventory, self.food_inventory, self.food_expense,
        ])
        self.db.flush()
        self.db.add(AccountingSetting(
            setting_key="INVENTORY_BEVERAGE_ACCOUNT", account_id=self.beverage_inventory.id,
        ))
        self.db.flush()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    @staticmethod
    def beverage(**extra):
        values = dict(
            code="2-700063", inventory_account_id=None, purchase_account_id=None,
            group_code="2", group_name="BEVERAGE",
            subgroup_code="2-7", subgroup_name="PACKAGED BEVERAGE",
            name="COFFEEMATE 450 GR NESTLE",
        )
        values.update(extra)
        return SimpleNamespace(**values)

    def test_global_fallback_resolves_for_a_location_without_mapping(self):
        account = DirectCoaService(self.db).inventory_account(self.beverage(), 6)
        self.assertEqual(account.id, self.beverage_inventory.id)

    def test_item_mapping_still_wins_over_the_fallback(self):
        other = ChartOfAccount(
            account_number="100-300-999", account_name="Item-specific inventory",
            account_type="ASSET", normal_balance="DEBIT", is_posting=True, is_active=True,
        )
        self.db.add(other)
        self.db.flush()
        item = self.beverage(inventory_account_id=other.id)
        self.assertEqual(DirectCoaService(self.db).inventory_account(item, 6).id, other.id)

    def test_missing_everywhere_still_asks_for_a_mapping(self):
        self.db.query(AccountingSetting).delete()
        self.db.flush()
        with self.assertRaises(HTTPException):
            DirectCoaService(self.db).inventory_account(self.beverage(), 6)

    def test_expense_category_wins_over_the_item_name(self):
        # COFFEEMATE is grouped as a beverage, but its direct expense account is
        # Makanan. The system must follow the posted expense classification.
        item = self.beverage(purchase_account_id=self.food_expense.id)
        account = DirectCoaService(self.db).inventory_account(item, 6)
        self.assertEqual(account.id, self.food_inventory.id)

    def test_explicit_inventory_mapping_wins_over_the_expense_pair(self):
        item = self.beverage(
            purchase_account_id=self.food_expense.id,
            inventory_account_id=self.beverage_inventory.id,
        )
        account = DirectCoaService(self.db).inventory_account(item, 6)
        self.assertEqual(account.id, self.beverage_inventory.id)

    def test_item_save_fills_the_inventory_mapping(self):
        payload = {
            "item_type": "BUY", "inventory_treatment": "STOCK",
            "inventory_account_id": None, "purchase_account_id": self.food_expense.id,
        }
        _apply_system_coa(self.db, payload)
        self.assertEqual(payload["inventory_account_id"], self.food_inventory.id)

    def test_item_save_never_replaces_an_explicit_mapping(self):
        payload = {
            "item_type": "BUY", "inventory_treatment": "STOCK",
            "inventory_account_id": self.beverage_inventory.id,
            "purchase_account_id": self.food_expense.id,
        }
        _apply_system_coa(self.db, payload)
        self.assertEqual(payload["inventory_account_id"], self.beverage_inventory.id)
        self.assertEqual(payload["purchase_account_id"], self.food_expense.id)


if __name__ == "__main__":
    unittest.main()
