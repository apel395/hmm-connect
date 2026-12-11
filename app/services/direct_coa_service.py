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
    def inventory_role(product) -> str:
        text = " ".join(
            str(value or "")
            for value in (
                getattr(product, "group_code", None),
                getattr(product, "group_name", None),
                getattr(product, "subgroup_code", None),
                getattr(product, "subgroup_name", None),
                getattr(product, "name", None),
            )
        ).upper()
        if any(token in text for token in ("BEVERAGE", "MINUM", "DRINK")):
            return "INVENTORY_BEVERAGE"
        if any(token in text for token in ("FOOD", "MAKAN", "GROC", "SPICE", "VEGETABLE", "MEAT", "SEAFOOD")):
            return "INVENTORY_FOOD"
        return "INVENTORY_MATERIAL"

    def inventory_account(self, product, location_id: int | None = None) -> ChartOfAccount:
        # Item Master is authoritative for stock accounting. Location mappings
        # remain a legacy fallback only for records not yet migrated.
        account_id = getattr(product, "inventory_account_id", None)
        account = self.account(account_id, f"Item {product.code} inventory") if account_id else None
        if account is None:
            account = self.location_account(
                location_id,
                self.inventory_role(product),
                f"Item {product.code} inventory for location {location_id}",
            )
        if account is None:
            raise HTTPException(409, f"Item {product.code} requires an Inventory Asset COA in Item Master")
        if account.account_type != "ASSET" or account.normal_balance != "DEBIT" or account.account_subtype in self.BANK_SUBTYPES:
            raise HTTPException(409, f"Item {product.code} inventory COA must be a debit-balance non-cash asset")
        return account

    def fixed_asset_account(self, product) -> ChartOfAccount:
        account = self.account(
            getattr(product, "asset_account_id", None),
            f"Item {product.code} fixed asset",
        )
        if account.account_type != "ASSET" or account.normal_balance != "DEBIT" or account.account_subtype in self.BANK_SUBTYPES:
            raise HTTPException(409, f"Item {product.code} fixed asset COA must be a debit-balance non-cash asset")
        return account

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
        account = self.account(
            getattr(product, "purchase_account_id", None),
            f"Item {product.code} consumption/expense",
        )
        direct_use = getattr(product, "inventory_treatment", None) in {
            "DIRECT_USE", "PER_RECEIPT", "REVIEW_REQUIRED",
        }
        if not self.is_purchase_debit_account(account, allow_operating_equipment=direct_use):
            label = "expense or operating equipment COA" if direct_use else "expense COA"
            raise HTTPException(409, f"Item {product.code} requires a debit-balance {label}")
        return account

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
