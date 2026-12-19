"""Comparative financial statements backed by the recognized ledger."""
from collections import defaultdict
from datetime import date

from sqlalchemy import func
from sqlalchemy.orm import aliased

from app.models.chart_of_account import ChartOfAccount
from app.models.journal_entry import JournalEntry
from app.models.journal_line import JournalLine
from app.models.location import Location
from app.models.business_unit import BusinessUnit
from app.models.department import Department
from app.services.cash_flow_service import CashFlowService
from app.services.financial_reporting_service import shifted
from app.services.financial_statement_service import FinancialStatementService, ZERO
from app.services.journal_recognition import recognized_journal_filter
from app.services.opening_snapshot import opening_snapshot
from app.services.organization_access import effective_business_unit


TITLES = {
    "position": "Laporan Posisi Keuangan",
    "income": "Laporan Penghasilan Komprehensif dan Saldo Laba",
    "equity": "Laporan Perubahan Ekuitas",
    "cash": "Laporan Arus Kas",
}
EQUITY_COLUMNS = ("Modal Saham", "Modal Tax Amnesti", "Saldo Laba", "Ekuitas Lainnya", "Jumlah Ekuitas")
OCI_COMPONENTS = {
    "currency": ("Selisih kurs penjabaran laporan keuangan", ("selisih kurs penjabaran", "foreign currency translation")),
    "afs": ("Aset keuangan tersedia untuk dijual", ("tersedia untuk dijual", "available for sale")),
    "revaluation": ("Surplus revaluasi aset tetap", ("surplus revaluasi", "revaluation surplus")),
}
ASSET_GROUPS = {
    "CURRENT_ASSET": "Aset lancar",
    "NON_CURRENT_ASSET": "Aset tidak lancar",
    "UNCLASSIFIED_ASSET": "Aset belum diklasifikasikan",
}
BALANCE_GROUPS = {
    **ASSET_GROUPS,
    "CURRENT_LIABILITY": "Liabilitas jangka pendek",
    "NON_CURRENT_LIABILITY": "Liabilitas jangka panjang",
    "UNCLASSIFIED_LIABILITY": "Liabilitas belum diklasifikasikan",
    "EQUITY": "Ekuitas",
    "UNCLASSIFIED_EQUITY": "Ekuitas belum diklasifikasikan",
}


def account_label(row):
    return " · ".join(filter(None, (row.get("account_code"), row["account_name"])))


def account_name(row):
    return " ".join(row["account_name"].lower().split())


def equity_column(row):
    name = account_name(row)
    if ("amnesti" in name or "amnesty" in name) and ("pajak" in name or "tax" in name):
        return 1
    if row["account_code"].startswith("300-100-") or "modal saham" in name:
        return 0
    if row.get("includes_unclosed_earnings") or any(
        label in name for label in ("saldo laba", "laba ditahan", "laba rugi tahun", "retained earnings")
    ):
        return 2
    return 3


def income_category(row):
    name = account_name(row)
    if row["account_type"] == "EXPENSE":
        if "pajak tangguhan" in name or "deferred income tax" in name:
            return "deferred_tax"
        if any(label in name for label in ("pajak penghasilan badan", "beban pajak penghasilan",
                                           "beban pajak kini", "income tax expense", "beban pph badan")):
            return "current_tax"
    return row["financial_statement_group"] or "unclassified"


def comparative_rows(current, previous):
    """Align by ledger identity with current-period presentation taking precedence."""
    by_key = {row["key"]: row for row in current}
    prior = {row["key"]: row for row in previous}
    keys = list(by_key)
    prior_keys = list(prior)
    for i, key in enumerate(prior_keys):
        if key not in by_key:
            following = next((other for other in prior_keys[i + 1:] if other in by_key), None)
            if following is None:
                keys.append(key)
            else:
                keys.insert(keys.index(following), key)
    result = []
    for key in keys:
        row = by_key.get(key) or prior[key]
        result.append({
            "key": key, "label": row["label"], "kind": row["kind"],
            "values": [
                (rows.get(key) or {}).get("amount", ZERO if available else None)
                if row["kind"] != "section" else None
                for rows, available in ((by_key, bool(current)), (prior, bool(previous)))
            ],
        })
    return result


class AnnualFinancialStatements:
    def __init__(self, db):
        self.db = db
        self.ledger = FinancialStatementService(db)
        self.cash = CashFlowService(db)
        self.cash_ids = {account.id for account in self.cash.cash_accounts(active_only=False)
                         if account.is_posting and account.account_type == "ASSET"}

    def build(self, end, scope):
        previous = shifted(end, years=-1)
        periods = [self.period(day, scope) for day in (end, previous)]
        labels = [str(day.year) if (day.month, day.day) == (12, 31) else day.strftime("%d/%m/%Y")
                  for day in (end, previous)]
        reports = {}
        for key in ("position", "income", "cash"):
            reports[key] = {
                "title": TITLES[key], "columns": labels,
                "rows": comparative_rows(*(period[key] for period in periods)),
            }
        equity = periods[1]["equity"] + periods[0]["equity"]
        reports["equity"] = {"title": TITLES["equity"], "columns": list(EQUITY_COLUMNS), "rows": equity}
        scope_labels = []
        for key, model in (("business_unit_id", BusinessUnit), ("location_id", Location), ("department_id", Department)):
            if scope.get(key) is not None:
                record = self.db.get(model, scope[key])
                scope_labels.append(record.name if record else str(scope[key]))
        return {
            "as_of_date": end, "comparative_date": previous,
            "scope_label": " · ".join(scope_labels) or "Konsolidasi",
            "reports": {key: reports[key] for key in TITLES},
            "notices": [notice for period in periods for notice in period["notices"]],
        }

    def period(self, end, scope):
        start = date(end.year, 1, 1)
        balance = self.ledger.balance_sheet(as_of_date=end, include_inactive=True, **scope)
        income = self.ledger.profit_and_loss(date_from=start, date_to=end, include_inactive=True, **scope)
        sections = balance["sections"]
        balances = [row for section in sections for group in section["groups"] for row in group["accounts"]]
        income_accounts = [row for section in income["sections"] for group in section["groups"] for row in group["accounts"]]
        snapshot_date, _ = opening_snapshot(self.db, as_of=start, **scope)
        has_opening = snapshot_date == start
        activity = self.ledger.trial._activity(date_from=start, date_to=end, **scope)
        if not has_opening and not activity:
            return {
                "position": [], "income": [], "equity": [], "cash": [],
                "notices": [f"{end.year}: data buku besar untuk periode ini belum tersedia."],
            }
        notices = []
        if not has_opening:
            notices.append(f"{end.year}: saldo awal belum tersedia untuk lingkup ini. Periksa saldo awal sebelum menggunakan laporan.")
        if balance["summary"]["unclassified_account_count"]:
            notices.append(f"{end.year}: ada akun neraca yang belum diklasifikasikan.")
        if not balance["summary"]["is_balanced"]:
            notices.append(f"{end.year}: jumlah aset berbeda dari jumlah liabilitas dan ekuitas.")

        oci = self.oci_amounts(balances, start, end, scope)
        income_rows, net_income, comprehensive_income = self.income_rows(income_accounts, oci)
        cash_rows, cash_difference = self.cash_rows(start, end, scope, balances, income_accounts, net_income, has_opening)
        if cash_difference != ZERO:
            notices.append(f"{end.year}: selisih rekonsiliasi kas perlu diperiksa.")
        if any(row["key"] == "income_unclassified" for row in income_rows):
            notices.append(f"{end.year}: ada akun laba rugi yang belum diklasifikasikan.")
        if any(row["key"] == "operating_bridge" for row in cash_rows):
            notices.append(f"{end.year}: periksa penyesuaian operasi lainnya terhadap klasifikasi jurnal kas.")
        if any(row["key"] == "unclassified_cash" for row in cash_rows):
            notices.append(f"{end.year}: ada jurnal kas yang belum diklasifikasikan.")
        return {
            "position": self.position_rows(balance), "income": income_rows,
            "equity": self.equity_rows(start, end, balances, net_income, comprehensive_income, has_opening),
            "cash": cash_rows, "notices": notices,
        }

    def position_rows(self, balance):
        rows = []

        def add(key, label, amount=None, kind="detail"):
            rows.append(dict(key=key, label=label, amount=amount, kind=kind))

        for section in balance["sections"]:
            code = section["code"]
            label = {"ASSETS": "Aset", "LIABILITIES": "Liabilitas", "EQUITY": "Ekuitas"}[code]
            add(code, label, kind="section")
            for group in section["groups"]:
                group_code = group["code"]
                if group_code != "EQUITY":
                    add(group_code, BALANCE_GROUPS[group_code], kind="section")
                rollup = defaultdict(lambda: ZERO)
                for account in group["accounts"]:
                    # Display the registered parent headings, keeping unmapped leaves visible.
                    parent = account.get("parent_account_code")
                    key = parent or account["account_code"] or "unclosed_earnings"
                    name = account.get("parent_account_name") if parent else account["account_name"]
                    if account["account_id"] in self.cash_ids and group_code == "CURRENT_ASSET":
                        key, name = "cash_and_equivalents", "Kas dan setara kas"
                    if account["account_type"] == "EQUITY":
                        key = f"equity_{equity_column(account)}"
                        name = EQUITY_COLUMNS[equity_column(account)]
                    rollup[(key, name)] += account["closing_amount"]
                for (key, name), amount in sorted(rollup.items()):
                    add(f"{group_code}:{key}", name, amount)
                if code == "ASSETS":
                    add(f"{group_code}:total", f"Jumlah {BALANCE_GROUPS[group_code].lower()}", group["closing_total"], "total")
            add(code + ":total", f"Jumlah {label.lower()}", section["closing_total"], "grand" if code == "ASSETS" else "total")
        add("financing:total", "Jumlah liabilitas dan ekuitas", balance["summary"]["total_liabilities_and_equity"], "grand")
        return rows

    def oci_amounts(self, balances, start, end, scope):
        reserve_codes = {}
        for row in balances:
            if row["account_type"] != "EQUITY" or row["account_id"] is None:
                continue
            for key, (_, terms) in OCI_COMPONENTS.items():
                if any(term in account_name(row) for term in terms):
                    reserve_codes[row["account_id"]] = key
                    break
        if not reserve_codes:
            return {}

        # A transfer to retained earnings or a capital adjustment does not create
        # OCI. Recognize mapped reserve changes supported by noncash asset or
        # liability counterparties, with mixed journals left in equity movements.
        other_line = aliased(JournalLine)
        other_account = aliased(ChartOfAccount)
        mixed = self.db.query(other_line.id).join(other_account, other_account.id == other_line.account_id).filter(
            other_line.journal_entry_id == JournalEntry.id,
            other_line.account_id.notin_(reserve_codes),
            (~other_account.account_type.in_(("ASSET", "LIABILITY"))) | other_line.account_id.in_(self.cash_ids),
        ).correlate(JournalEntry).exists()
        counterpart = self.db.query(other_line.id).join(other_account, other_account.id == other_line.account_id).filter(
            other_line.journal_entry_id == JournalEntry.id,
            other_account.account_type.in_(("ASSET", "LIABILITY")),
        ).correlate(JournalEntry).exists()
        query = self.db.query(JournalLine.account_id, func.sum(JournalLine.credit - JournalLine.debit)).join(
            JournalEntry, JournalEntry.id == JournalLine.journal_entry_id,
        ).filter(
            JournalLine.account_id.in_(reserve_codes),
            recognized_journal_filter(),
            JournalEntry.posting_date.between(start, end),
            func.coalesce(JournalEntry.reference_type, "MANUAL").notin_(
                ("OPENING_BALANCE", "OPENING_BALANCE_ADJUSTMENT", "PERIOD_CLOSE", "YEAR_END")
            ),
            ~mixed, counterpart,
        )
        location = func.coalesce(JournalLine.location_id, JournalEntry.location_id)
        for field, value in scope.items():
            if value is not None:
                dimension = func.coalesce(getattr(JournalLine, field), getattr(JournalEntry, field))
                if field == "business_unit_id":
                    dimension = effective_business_unit(dimension, location)
                query = query.filter(dimension.is_(None) if field == "department_id" and value == 0 else dimension == value)
        totals = defaultdict(lambda: ZERO)
        for account_id, amount in query.group_by(JournalLine.account_id):
            totals[reserve_codes[account_id]] += amount
        return totals

    @staticmethod
    def income_rows(accounts, oci_components):
        categorized = defaultdict(lambda: ZERO)
        unclassified = []
        for row in accounts:
            category = income_category(row)
            amount = row["current_amount"] * (-1 if row["account_type"] == "EXPENSE" else 1)
            categorized[category] += amount
            if category.startswith("UNCLASSIFIED") or category == "unclassified":
                unclassified.append((row, amount))

        rows = []

        def add(key, label, amount=None, kind="detail"):
            rows.append(dict(key=key, label=label, amount=amount, kind=kind))
            return amount

        revenue = add("revenue", "Pendapatan", categorized["OPERATING_REVENUE"])
        cost = add("cost", "Beban pokok pendapatan", categorized["COST_OF_REVENUE"])
        gross = add("gross", "Laba kotor", revenue + cost, "total")
        add("expenses", "Beban usaha", kind="section")
        expense = add("operating_expense", "Beban umum dan administrasi", categorized["OPERATING_EXPENSE"])
        operating = add("operating_profit", "Laba usaha", gross + expense, "total")
        add("other", "Pendapatan (beban) lain-lain", kind="section")
        other_income = add("other_income", "Pendapatan lain-lain", categorized["OTHER_REVENUE"])
        other_expense = add("other_expense", "Beban lain-lain", categorized["OTHER_EXPENSE"])
        other = add("other_total", "Jumlah pendapatan (beban) lain-lain", other_income + other_expense, "total")
        if unclassified:
            add("income_unclassified", "Laba rugi belum diklasifikasikan", kind="section")
            for row, amount in unclassified:
                add(f"income:{row['account_id']}", account_label(row), amount)
        pretax = add("pretax", "Laba sebelum pajak penghasilan", operating + other + sum((amount for _, amount in unclassified), ZERO), "total")
        add("tax", "Pajak penghasilan", kind="section")
        current_tax = add("current_tax", "Pajak kini", categorized["current_tax"])
        deferred_tax = categorized["deferred_tax"]
        if deferred_tax:
            add("deferred_tax", "Pajak tangguhan", deferred_tax)
        net = add("net", "Laba (rugi) tahun berjalan", pretax + current_tax + deferred_tax, "total")
        add("oci", "Penghasilan komprehensif lain", kind="section")
        for key, (label, _) in OCI_COMPONENTS.items():
            amount = oci_components.get(key, ZERO)
            if amount != ZERO:
                add(key, label, amount)
        oci = sum(oci_components.values(), ZERO)
        add("oci_total", "Jumlah penghasilan komprehensif lain", oci, "total")
        comprehensive = add("comprehensive", "Laba (rugi) komprehensif tahun berjalan", net + oci, "grand")
        return rows, net, comprehensive

    @staticmethod
    def equity_rows(start, end, balances, net_income, comprehensive_income, has_opening):
        opening, closing = [ZERO] * 4, [ZERO] * 4
        for row in balances:
            if row["account_type"] == "EQUITY":
                column = equity_column(row)
                opening[column] += row["opening_amount"]
                closing[column] += row["closing_amount"]

        def make(key, label, values, kind):
            return dict(key=f"{end.year}:{key}", label=label, kind=kind,
                        values=values + [sum(values, ZERO)] if values is not None else [None] * len(EQUITY_COLUMNS))

        result = [make("opening", f"Saldo 01/01/{start.year}", opening if has_opening else None, "total")]
        result.append(make("income", "Laba (rugi) tahun berjalan", [ZERO, ZERO, net_income, ZERO], "detail"))
        oci = comprehensive_income - net_income
        if oci:
            result.append(make("oci", "Penghasilan komprehensif lain", [ZERO, ZERO, ZERO, oci], "detail"))
        if has_opening:
            movement = [end_value - start_value for start_value, end_value in zip(opening, closing)]
            movement[2] -= net_income
            movement[3] -= oci
            if any(movement):
                result.append(make("movement", "Perubahan ekuitas lainnya", movement, "detail"))
        result.append(make("closing", f"Saldo {end:%d/%m/%Y}", closing, "grand"))
        return result

    def cash_rows(self, start, end, scope, balances, income_accounts, net_income, has_opening):
        rows = []

        def add(key, label, amount=None, kind="detail"):
            rows.append(dict(key=key, label=label, amount=amount, kind=kind))

        amounts = defaultdict(lambda: ZERO)
        cash_details = defaultdict(lambda: ZERO)
        has_unclassified = False
        for movement in self.cash.movements(date_from=start, date_to=end, cash_ids=self.cash_ids, **scope):
            if movement["account"].id not in self.cash_ids:
                continue
            if movement["journal"].reference_type in {"PERIOD_CLOSE", "YEAR_END"}:
                continue
            category = movement["category"]
            amounts[category] += movement["delta"]
            if category == "UNCLASSIFIED":
                has_unclassified = True
            if category in {"INVESTING", "FINANCING"}:
                counterparts = {line.account for line in movement["journal"].lines
                                if line.account_id not in self.cash_ids and (line.debit or line.credit)}
                if len(counterparts) == 1:
                    account = next(iter(counterparts))
                    code, label = account.account_number, account.account_name
                else:
                    code, label = "multiple", "Transaksi beberapa akun"
                cash_details[category, code, label] += movement["delta"]

        opening = closing = dep = working_capital = ZERO
        add("op", "Arus kas dari aktivitas operasional", kind="section")
        add("net", "Laba (rugi) tahun berjalan", net_income)
        for account in income_accounts:
            if account["account_type"] == "EXPENSE" and any(
                label in account_name(account) for label in ("penyusutan", "depresiasi", "amortisasi", "depreciation", "amortization")
            ):
                dep += account["current_amount"]
        add("depreciation", "Penyusutan dan amortisasi", dep)
        add("before_wc", "Arus kas sebelum perubahan modal kerja", net_income + dep, "total")
        for group_code, title in (("CURRENT_ASSET", "Penurunan (kenaikan) aset lancar"),
                                  ("CURRENT_LIABILITY", "Kenaikan (penurunan) liabilitas jangka pendek")):
            add(group_code, title, kind="section")
            changes = defaultdict(lambda: ZERO)
            for row in balances:
                if row["account_id"] in self.cash_ids or row["financial_statement_group"] != group_code:
                    continue
                key = row.get("parent_account_code") or row["account_code"]
                name = row.get("parent_account_name") or row["account_name"]
                changes[(key, name)] += row["period_credit"] - row["period_debit"]
            for (key, label), amount in sorted(changes.items()):
                if amount:
                    add(f"{group_code}:{key}", label, amount)
                    working_capital += amount
        for row in balances:
            if row["account_id"] in self.cash_ids:
                opening += row["opening_amount"]
                closing += row["closing_amount"]
        # Preserve the difference between the indirect adjustments and categorized
        # cash journal evidence, rather than assigning it to an account.
        adjustment = amounts["OPERATING"] - (net_income + dep + working_capital)
        if adjustment:
            add("operating_bridge", "Penyesuaian operasi lainnya (rekonsiliasi jurnal kas)", adjustment)
        add("operating_total", "Arus kas bersih dari aktivitas operasional", amounts["OPERATING"], "total")
        for category, label in (("INVESTING", "investasi"), ("FINANCING", "pendanaan")):
            add(category, f"Arus kas dari aktivitas {label}", kind="section")
            for (group, code, name), amount in sorted(cash_details.items()):
                if group == category and amount:
                    add(f"{group}:{code}", name, amount)
            add(category + ":total", f"Arus kas bersih dari aktivitas {label}", amounts[category], "total")
        if has_unclassified:
            add("unclassified_cash", "Arus kas belum diklasifikasikan", amounts["UNCLASSIFIED"])
        if amounts["NON_CASH"]:
            add("scoped_transfer", "Transfer kas antarlingkup", amounts["NON_CASH"])
        change = sum(amounts.values(), ZERO)
        add("change", "Kenaikan (penurunan) kas dan setara kas", change, "total")
        add("opening", "Saldo awal kas dan setara kas", opening if has_opening else None, "total")
        add("closing", "Saldo akhir kas dan setara kas", closing, "grand")
        difference = closing - opening - change
        if difference:
            add("reconciliation", "Selisih terhadap saldo buku besar", difference, "total")
        return rows, difference
