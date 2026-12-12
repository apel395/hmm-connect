import re
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models.accounting_setting import AccountingSetting
from app.models.chart_of_account import ChartOfAccount
from app.models.journal_entry import JournalEntry
from app.models.supplier_invoice import SupplierInvoice, SupplierInvoiceLine


class DirectCoaService:
    """Resolve accounting directly from master-data mappings.

    Resolved IDs are copied to transaction rows before journal creation so later
    master changes never rewrite historical accounting.
    """

    BANK_SUBTYPES = {"BANK", "CASH", "PETTY_CASH", "CASH_AND_BANK"}
    RECEIVABLE_SUBTYPES = {"ACCOUNTS_RECEIVABLE", "RECEIVABLE", "TRADE_RECEIVABLE"}
    # Words that describe the posting role rather than the category. They are
    # removed before pairing an expense account with its inventory account.
    PAIR_STOPWORDS = {
        "BEBAN", "POKOK", "BIAYA", "INV", "INVENTORY", "PERSEDIAAN", "PERSEDIAN",
        "STOCK", "COST", "OF", "GOODS", "SOLD", "ACCOUNT", "EXPENSE", "ASSET",
        "DAN", "AND", "THE", "A", "AN",
    }
    # Generic buckets do not identify a category, so they must never win a
    # pairing. They keep their existing location/global fallback instead.
    PAIR_GENERIC_WORDS = {
        "LAINNYA", "LAIN", "OTHER", "OTHERS", "MISC", "MISCELLANEOUS",
        "LANGSUNG", "DIRECT", "UMUM", "GENERAL",
    }

    def __init__(self, db: Session):
        self.db = db

    def account(self, account_id: int | None, label: str) -> ChartOfAccount:
        account = self.db.get(ChartOfAccount, account_id) if account_id else None
        if not account or not account.is_active or not account.is_posting:
            raise HTTPException(409, f"{label} requires an active direct COA mapping")
        return account

    def setting_account(self, setting_key: str, label: str) -> ChartOfAccount | None:
        setting = (
            self.db.query(AccountingSetting)
            .filter(AccountingSetting.setting_key == setting_key)
            .first()
        )
        if not setting:
            return None
        return self.account(setting.account_id, label)

    def location_account(self, location_id: int | None, role: str, label: str) -> ChartOfAccount | None:
        if not location_id:
            return None
        setting = (
            self.db.query(AccountingSetting)
            .filter(AccountingSetting.setting_key == f"LOCATION_{location_id}_{role}")
            .first()
        )
        if not setting:
            return None
        return self.account(setting.account_id, label)

    @staticmethod
    def role_for_text(text: str) -> str:
        text = str(text or "").upper()
        if any(token in text for token in ("BEVERAGE", "MINUM", "DRINK")):
            return "INVENTORY_BEVERAGE"
        if any(token in text for token in ("FOOD", "MAKAN", "GROC", "SPICE", "VEGETABLE", "MEAT", "SEAFOOD")):
            return "INVENTORY_FOOD"
        return "INVENTORY_MATERIAL"

    @classmethod
    def inventory_role(cls, product) -> str:
        return cls.role_for_text(" ".join(
            str(value or "")
            for value in (
                getattr(product, "group_code", None),
                getattr(product, "group_name", None),
                getattr(product, "subgroup_code", None),
                getattr(product, "subgroup_name", None),
                getattr(product, "name", None),
            )
        ))

    @classmethod
    def _category_tokens(cls, name: str | None) -> set[str]:
        text = re.sub(r"[^A-Z0-9 ]", " ", str(name or "").upper())
        return {
            word for word in text.split()
            if word not in cls.PAIR_STOPWORDS and word not in cls.PAIR_GENERIC_WORDS
        }

    @classmethod
    def _match_category(cls, name: str | None, accounts: list[ChartOfAccount]) -> ChartOfAccount | None:
        source = cls._category_tokens(name)
        if not source:
            return None
        best, best_score = None, 0
        for account in accounts:
            target = cls._category_tokens(account.account_name)
            shared = source & target
            if not shared:
                continue
            score = len(shared) * 100 // len(target)
            if score > best_score:
                best, best_score = account, score
        return best

    @staticmethod
    def _is_inventory_account(account: ChartOfAccount) -> bool:
        number = str(account.account_number or "")
        name = str(account.account_name or "").upper()
        return (
            number.startswith("100-3")
            or name.startswith(("INV ", "INVENTORY", "PERSEDIA", "PERSEDIAN"))
        )

    def _inventory_accounts(self) -> list[ChartOfAccount]:
        rows = (
            self.db.query(ChartOfAccount)
            .filter(
                ChartOfAccount.is_active.is_(True),
                ChartOfAccount.is_posting.is_(True),
                ChartOfAccount.account_type == "ASSET",
                ChartOfAccount.normal_balance == "DEBIT",
            )
            .order_by(ChartOfAccount.account_number)
            .all()
        )
        return [
            row for row in rows
            if row.account_subtype not in self.BANK_SUBTYPES and self._is_inventory_account(row)
        ]

    def category_rule(self, product):
        """Return the active category rule for an item, subgroup first."""
        if product is None:
            return None
        from app.models.item_category_account_rule import ItemCategoryAccountRule

        group_code = str(getattr(product, "group_code", "") or "").strip()
        subgroup_code = str(getattr(product, "subgroup_code", "") or "").strip()
        if not group_code and not subgroup_code:
            return None
        query = self.db.query(ItemCategoryAccountRule).filter(
            ItemCategoryAccountRule.is_active.is_(True),
        )
        if subgroup_code:
            rule = query.filter(
                ItemCategoryAccountRule.group_code == group_code,
                ItemCategoryAccountRule.subgroup_code == subgroup_code,
            ).first()
            if isinstance(rule, ItemCategoryAccountRule):
                return rule
        rule = query.filter(
            ItemCategoryAccountRule.group_code == group_code,
            ItemCategoryAccountRule.subgroup_code == "",
        ).first()
        return rule if isinstance(rule, ItemCategoryAccountRule) else None

    def category_defaults(self, product) -> dict:
        """Expose the category rule in a shape shared by forms and resolvers."""
        rule = self.category_rule(product)
        if rule is None:
            return {
                "source": None,
                "inventory_treatment": None,
                "expense_account_id": None,
                "inventory_account_id": None,
                "asset_account_id": None,
            }
        return {
            "source": "subgroup" if (rule.subgroup_code or "").strip() else "group",
            "inventory_treatment": rule.inventory_treatment,
            "expense_account_id": rule.expense_account_id,
            "inventory_account_id": rule.inventory_account_id,
            "asset_account_id": rule.asset_account_id,
        }

    @staticmethod
    def _account_preview(account: ChartOfAccount | None) -> dict | None:
        if account is None:
            return None
        return {
            "id": account.id,
            "account_code": account.account_number,
            "account_name": account.account_name,
        }

    def accounting_preview(self, product, location_id: int | None = None) -> dict:
        """Explain the account each receiving destination would post to.

        Read-only: it resolves exactly like posting, but never mutates a
        document. Operators see a plain account label and why it was chosen;
        Finance keeps the same resolver as the journal.
        """
        def attempt(resolver):
            try:
                account, source = resolver()
                return {"account": self._account_preview(account), "source": source, "error": None}
            except HTTPException as exc:
                return {"account": None, "source": None, "error": str(exc.detail)}

        rule = self.category_rule(product)
        category = None
        if rule is not None:
            category = {
                "group_name": rule.group_name,
                "subgroup_name": rule.subgroup_name,
                "inventory_treatment": rule.inventory_treatment,
                "expense_account": self._account_preview(rule.expense_account),
                "inventory_account": self._account_preview(rule.inventory_account),
                "asset_account": self._account_preview(rule.asset_account),
            }
        return {
            "product_id": getattr(product, "id", None),
            "code": getattr(product, "code", None),
            "inventory_treatment": getattr(product, "inventory_treatment", None),
            "category": category,
            "warehouse": attempt(lambda: self._resolve_inventory(product, location_id)),
            "direct_use": attempt(lambda: self._resolve_expense(product)),
            "fixed_asset": attempt(lambda: self._resolve_fixed_asset(product)),
        }

    def inventory_for_expense(self, expense_account_id: int | None) -> ChartOfAccount | None:
        """Derive the stock asset from the item's direct expense category.

        Finance already classifies purchasing with the expense account (for
        example Beban Pokok Makanan). The same category names the inventory
        account (Inv Makanan), so the system can pair them instead of asking for
        a second manual mapping on every item.
        """
        if not expense_account_id:
            return None
        expense = self.db.get(ChartOfAccount, expense_account_id)
        if expense is None or expense.account_type != "EXPENSE":
            return None
        return self._match_category(expense.account_name, self._inventory_accounts())

    def inventory_account(self, product, location_id: int | None = None) -> ChartOfAccount:
        # Item Master is authoritative for stock accounting. When it has no
        # mapping, derive the asset from the item's own expense classification,
        # then the category rule, then the location and global role mappings.
        account, _source = self._resolve_inventory(product, location_id)
        if account.account_type != "ASSET" or account.normal_balance != "DEBIT" or account.account_subtype in self.BANK_SUBTYPES:
            raise HTTPException(409, f"Item {product.code} inventory COA must be a debit-balance non-cash asset")
        return account

    def _resolve_inventory(self, product, location_id: int | None = None) -> tuple[ChartOfAccount, str]:
        account_id = getattr(product, "inventory_account_id", None)
        if account_id:
            return self.account(account_id, f"Item {product.code} inventory"), "item"
        expense_id = getattr(product, "purchase_account_id", None)
        rule = self.category_rule(product)
        # The category rule supplies the asset unless the item deliberately
        # uses a different expense classification. In that exception the
        # item's own expense account remains the signal, so COFFEEMATE
        # expensed as Makanan still maps to Inv Makanan.
        if (
            rule is not None
            and rule.inventory_account_id
            and (
                not expense_id
                or not rule.expense_account_id
                or expense_id == rule.expense_account_id
            )
        ):
            return self.account(rule.inventory_account_id, f"Category inventory for {product.code}"), "category"
        pair = self.inventory_for_expense(expense_id)
        if pair is not None:
            return pair, "expense_pair"
        location_account = self.location_account(
            location_id,
            self.inventory_role(product),
            f"Item {product.code} inventory for location {location_id}",
        )
        if location_account is not None:
            return location_account, "location"
        global_account = self.setting_account(
            f"{self.inventory_role(product)}_ACCOUNT",
            f"Item {product.code} inventory fallback",
        )
        if global_account is not None:
            return global_account, "global"
        raise HTTPException(409, f"Item {product.code} requires an Inventory Asset COA in Item Master")

    def fixed_asset_account(self, product) -> ChartOfAccount:
        account, _source = self._resolve_fixed_asset(product)
        if account.account_type != "ASSET" or account.normal_balance != "DEBIT" or account.account_subtype in self.BANK_SUBTYPES:
            raise HTTPException(409, f"Item {product.code} fixed asset COA must be a debit-balance non-cash asset")
        return account

    def _resolve_fixed_asset(self, product) -> tuple[ChartOfAccount, str]:
        account_id = getattr(product, "asset_account_id", None)
        if account_id:
            return self.account(account_id, f"Item {product.code} fixed asset"), "item"
        rule = self.category_rule(product)
        if rule is not None and rule.asset_account_id:
            return self.account(rule.asset_account_id, f"Category fixed asset for {product.code}"), "category"
        raise HTTPException(409, f"Item {product.code} requires a Fixed Asset COA in Item Master")

    @classmethod
    def is_purchase_debit_account(
        cls, account: ChartOfAccount, *, allow_operating_equipment: bool = False,
    ) -> bool:
        if account.normal_balance != "DEBIT":
            return False
        if account.account_type == "EXPENSE":
            return True
        return (
            allow_operating_equipment
            and account.account_type == "ASSET"
            and account.account_subtype not in cls.BANK_SUBTYPES
            and str(account.account_number or "").startswith("100-900-")
        )

    def expense_account(self, product) -> ChartOfAccount:
        account, _source = self._resolve_expense(product)
        direct_use = getattr(product, "inventory_treatment", None) in {
            "DIRECT_USE", "PER_RECEIPT", "REVIEW_REQUIRED",
        }
        if not self.is_purchase_debit_account(account, allow_operating_equipment=direct_use):
            label = "expense or operating equipment COA" if direct_use else "expense COA"
            raise HTTPException(409, f"Item {product.code} requires a debit-balance {label}")
        return account

    def _resolve_expense(self, product) -> tuple[ChartOfAccount, str]:
        account_id = getattr(product, "purchase_account_id", None)
        if account_id:
            return self.account(account_id, f"Item {product.code} consumption/expense"), "item"
        rule = self.category_rule(product)
        if rule is not None and rule.expense_account_id:
            return self.account(rule.expense_account_id, f"Category expense for {product.code}"), "category"
        raise HTTPException(409, f"Item {product.code} requires a Consumption/Expense COA in Item Master")

    def cogs_account(self, product) -> ChartOfAccount:
        account = self.account(getattr(product, "cogs_account_id", None), f"Item {product.code} COGS")
        if account.account_type != "EXPENSE" or account.normal_balance != "DEBIT":
            raise HTTPException(409, f"Item {product.code} COGS COA must be a debit-balance expense")
        return account

    def payable_account(self, supplier, location_id: int | None = None) -> ChartOfAccount:
        account = self.setting_account(
            "ACCOUNTS_PAYABLE_ACCOUNT",
            "Global Accounts Payable",
        )
        if account is None:
            account = self.location_account(
                location_id,
                "AP",
                f"Accounts Payable for location {location_id}",
            )
        if account is None:
            account = self.account(
                getattr(supplier, "payable_account_id", None),
                f"Supplier {supplier.code} payable",
            )
        if account.account_type != "LIABILITY" or account.normal_balance != "CREDIT":
            raise HTTPException(409, f"Supplier {supplier.code} payable COA must be a credit-balance liability")
        return account

    def input_vat_account(self) -> ChartOfAccount:
        account = self.setting_account("INPUT_VAT_ACCOUNT", "Input VAT")
        if account is None:
            raise HTTPException(409, "Input VAT requires an active direct COA mapping")
        if account.account_type != "ASSET" or account.normal_balance != "DEBIT":
            raise HTTPException(409, "Input VAT COA must be a debit-balance asset")
        return account

    def ap_suspense_account(self) -> ChartOfAccount:
        """Return the common Receiving -> Supplier Invoice liability bridge."""
        account = self.setting_account("AP_SUSPENSE_ACCOUNT", "AP Suspense")
        if account is None:
            raise HTTPException(409, "AP Suspense requires an active direct COA mapping")
        if account.account_type != "LIABILITY" or account.normal_balance != "CREDIT":
            raise HTTPException(409, "AP Suspense COA must be a credit-balance liability")
        return account

    def grni_account(self) -> ChartOfAccount:
        """Backward-compatible alias for the Receiving -> Invoice bridge."""
        return self.ap_suspense_account()

    def purchase_discount_account(self, account_id: int | None = None) -> ChartOfAccount:
        account = (
            self.account(account_id, "Purchase Discount")
            if account_id
            else self.setting_account("PURCHASE_DISCOUNT_ACCOUNT", "Purchase Discount")
        )
        if account is None:
            raise HTTPException(409, "Purchase Discount requires an active direct COA mapping")
        if (
            account.account_type not in {"INCOME", "EXPENSE"}
            or account.normal_balance != "CREDIT"
        ):
            raise HTTPException(
                409,
                "Purchase Discount COA must be a credit-balance income or contra-expense account",
            )
        return account

    def withholding_tax_payable_account(self) -> ChartOfAccount:
        account = self.setting_account(
            "WITHHOLDING_TAX_PAYABLE_ACCOUNT",
            "Withholding Tax Payable",
        )
        if account is None:
            raise HTTPException(
                409,
                "Withholding Tax Payable requires an active direct COA mapping",
            )
        if account.account_type != "LIABILITY" or account.normal_balance != "CREDIT":
            raise HTTPException(
                409,
                "Withholding Tax Payable COA must be a credit-balance liability",
            )
        return account

    def validate_invoice_debit(self, account: ChartOfAccount, *, inventory: bool) -> None:
        subtype = str(account.account_subtype or "").upper()
        code = str(account.account_number or "").strip()
        if subtype in self.BANK_SUBTYPES:
            raise HTTPException(409, "Supplier invoice cannot debit a cash or bank account")
        if subtype in self.RECEIVABLE_SUBTYPES or code.startswith(("100-200-", "100-210-")):
            raise HTTPException(409, "Supplier invoice cannot debit an accounts receivable account")
        fixed_asset = code.startswith("100-600-")
        if inventory and (account.account_type != "ASSET" or account.normal_balance != "DEBIT" or fixed_asset):
            raise HTTPException(409, "Warehouse supplier invoice line requires a debit-balance inventory asset COA")
        if not inventory and not (
            (account.account_type == "EXPENSE" and account.normal_balance == "DEBIT")
            or (fixed_asset and account.account_type == "ASSET" and account.normal_balance == "DEBIT")
        ):
            raise HTTPException(409, "Direct supplier invoice line requires a debit-balance expense or 100-600 fixed asset COA")

    def receipt_uses_grni(self, invoice: SupplierInvoice) -> bool:
        receipt_ids=set()
        receipt_id=getattr(invoice, "goods_receipt_id", None)
        if receipt_id:
            receipt_ids.add(receipt_id)
        for line in getattr(invoice, "lines", []) or []:
            item=getattr(line, "goods_receipt_item_id", None)
            if item:
                from app.models.goods_receipt import GoodsReceiptItem
                receipt_item=self.db.get(GoodsReceiptItem, item)
                if receipt_item:
                    receipt_ids.add(receipt_item.goods_receipt_id)
        if not receipt_ids:
            return False
        journal_count=(
            self.db.query(JournalEntry)
            .filter(
                JournalEntry.reference_type == "GOODS_RECEIPT",
                JournalEntry.reference_id.in_(receipt_ids),
                JournalEntry.status != "VOID",
            )
            .count()
        )
        return journal_count == len(receipt_ids)

    def supplier_invoice_readiness(self, invoice: SupplierInvoice) -> dict:
        """Return every accounting prerequisite without mutating the invoice."""
        blockers: list[dict[str, str]] = []

        def check(code: str, callback) -> None:
            try:
                callback()
            except HTTPException as exc:
                blockers.append({"code": code, "message": str(exc.detail)})

        check("SUPPLIER_PAYABLE", lambda: self.payable_account(invoice.supplier, invoice.location_id))
        if Decimal(invoice.tax_amount or 0) > 0:
            check("INPUT_VAT", self.input_vat_account)
        if Decimal(getattr(invoice, "discount_amount", 0) or 0) > 0:
            check(
                "PURCHASE_DISCOUNT",
                lambda: self.purchase_discount_account(getattr(invoice, "discount_account_id", None)),
            )
        if Decimal(getattr(invoice, "withholding_tax_amount", 0) or 0) > 0:
            check("WITHHOLDING_TAX", self.withholding_tax_payable_account)

        for kind in ("shipping", "admin", "other"):
            amount = Decimal(getattr(invoice, f"{kind}_fee_amount", 0) or 0)
            if amount <= 0:
                continue
            def validate_fee(kind=kind):
                account = self.account(getattr(invoice, f"{kind}_fee_account_id", None), f"{kind.title()} fee")
                if account.account_type != "EXPENSE" or account.normal_balance != "DEBIT":
                    raise HTTPException(409, f"{kind.title()} fee requires a debit-balance expense account")
                if kind == "other" and not (getattr(invoice, "other_fee_description", None) or "").strip():
                    raise HTTPException(409, "Other supplier charge requires a description")
            check(f"{kind.upper()}_FEE", validate_fee)

        uses_grni = self.receipt_uses_grni(invoice)
        if uses_grni:
            check("GRNI", self.grni_account)

        for index, line in enumerate(invoice.lines, start=1):
            if uses_grni:
                continue

            def validate_line(current=line):
                inventory = self._invoice_line_inventory(invoice, current)
                if current.account_id:
                    account = self.account(current.account_id, f"Invoice line {index}")
                elif current.product:
                    account = (
                        self.inventory_account(current.product, invoice.location_id)
                        if inventory
                        else (
                            self.fixed_asset_account(current.product)
                            if getattr(current.product, "inventory_treatment", None) == "FIXED_ASSET"
                            else self.expense_account(current.product)
                        )
                    )
                else:
                    raise HTTPException(409, f"Invoice line {index} requires a direct COA")
                self.validate_invoice_debit(account, inventory=inventory)

            check(f"INVOICE_LINE_{index}", validate_line)

        return {"is_ready": not blockers, "blockers": blockers}

    def _invoice_line_inventory(self, invoice, line):
        from app.models.goods_receipt import GoodsReceiptItem
        from app.services.receiving_destination import line_destination
        source_id = getattr(line, "goods_receipt_item_id", None)
        source = self.db.get(GoodsReceiptItem, source_id) if source_id else None
        receipt = source.goods_receipt if source else invoice.goods_receipt
        if source:
            return line_destination(receipt, source) == "WAREHOUSE"
        if receipt and receipt.destination_type == "MIXED":
            raise HTTPException(409, "Mixed receiving invoice lines require their source receiving item")
        return bool(receipt and receipt.destination_type in {"WAREHOUSE", "INVENTORY"})

    def snapshot_invoice_line(self, invoice: SupplierInvoice, line: SupplierInvoiceLine) -> ChartOfAccount:
        from app.models.goods_receipt import GoodsReceiptItem
        source_id = getattr(line, "goods_receipt_item_id", None)
        source = self.db.get(GoodsReceiptItem, source_id) if source_id else None
        receipt = source.goods_receipt if source else invoice.goods_receipt
        inventory = self._invoice_line_inventory(invoice, line)
        if source and getattr(source, "expense_account_id", None):
            from app.services.goods_receipt_service import GoodsReceiptService
            # Keep the selected Direct Use expense on the invoice snapshot too.
            account = GoodsReceiptService._receiving_debit_account(self, receipt, source.product, source.expense_account_id, "WAREHOUSE" if inventory else "DIRECT_USE")
            line.account_id = account.id
            self.validate_invoice_debit(account, inventory=False)
            return account
        if line.account_id:
            account = self.account(line.account_id, "Supplier invoice line")
        elif line.product:
            account = (
                self.inventory_account(line.product, invoice.location_id)
                if inventory
                else (
                    self.fixed_asset_account(line.product)
                    if getattr(line.product, "inventory_treatment", None) == "FIXED_ASSET"
                    else self.expense_account(line.product)
                )
            )
            line.account_id = account.id
        else:
            raise HTTPException(409, "Manual supplier invoice line requires a direct COA")
        self.validate_invoice_debit(account, inventory=inventory)
        return account
