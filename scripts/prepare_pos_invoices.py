#!/usr/bin/env python3
"""Read-only POS preflight for the historical catering revenue workbook.

The workbook is a revenue/service register, not a product master. This script
never writes to the database and never executes spreadsheet formulas: it only
reads pinned, cached values, groups service lines into invoices, classifies the
tax profile of every line, and reconciles each monthly control-total block.

Outputs (under --output-dir):
  pos_report.json          full report, issues, control totals and plan
  pos_invoice_groups.json  normalized invoice / cash-sale groups
  pos_invoice_lines.csv    one row per source service line
  pos_site_summary.csv     per site / service month rollup
  pos_issues.csv           every validation issue
  plan_<site>_<month>.json focused seed plan when --site and --month are given

The pin below is the SHA-256 of the approved source workbook. A different file
is refused; download the approved copy instead of guessing.
"""
import argparse
import csv
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from hashlib import sha256
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

SOURCE_SHA256 = "dc94455982adc0fc3397206a6d6f81cb7145597a836459a7c374595296a7b01f"
MONEY = Decimal("0.01")
ZERO = Decimal("0")
PB1_RATE = Decimal("10")
PPH23_RATE = Decimal("2")
# Confirmed organization mapping for this import.
SITES = {
    "LIPET": {"location_code": "010", "location_name": "Lipet"},
    "RUMIN": {"location_code": "005", "location_name": "Rumin"},
    "DURI": {"location_code": "006", "location_name": "Duri"},
}
MONTHS = {
    "JAN": 1, "JANUARI": 1, "JANUARY": 1,
    "FEB": 2, "FEBRUARI": 2, "FEBRUARY": 2,
    "MAR": 3, "MARET": 3, "MARCH": 3,
    "APR": 4, "APRIL": 4,
    "MEI": 5, "MAY": 5,
    "JUN": 6, "JUNI": 6, "JUNE": 6,
    "JUL": 7, "JULI": 7, "JULY": 7,
    "AGU": 8, "AGT": 8, "AUG": 8, "AGUSTUS": 8, "AUGUST": 8,
    "SEP": 9, "SEPT": 9, "SEPTEMBER": 9,
    "OKT": 10, "OCT": 10, "OKTOBER": 10, "OCTOBER": 10,
    "NOV": 11, "NOP": 11, "NOVEMBER": 11,
    "DES": 12, "DEC": 12, "DESEMBER": 12, "DECEMBER": 12,
}
MONTH_NAMES = ["", "Januari", "Februari", "Maret", "April", "Mei", "Juni",
               "Juli", "Agustus", "September", "Oktober", "November", "Desember"]


def money(value):
    return Decimal(str(value)).quantize(MONEY, rounding=ROUND_HALF_UP)


def number(value):
    """Literal number or None. Formula text is rejected, never evaluated."""
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        raise ValueError("Boolean is not an amount")
    if isinstance(value, str) and value.strip().startswith("="):
        raise ValueError("Formula cells are not accepted")
    try:
        parsed = Decimal(str(value))
    except InvalidOperation as exc:
        raise ValueError(f"Invalid number {value!r}") from exc
    if not parsed.is_finite():
        raise ValueError("Non-finite number")
    return parsed


def month_start(value):
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return date(value.year, value.month, 1)
    if isinstance(value, date):
        return date(value.year, value.month, 1)
    text = str(value).strip().upper()
    match = re.fullmatch(r"([A-Z]+)[\s./-]*(20\d{2}|\d{2})", text)
    if match and match[1] in MONTHS:
        year = int(match[2])
        year = year + 2000 if year < 100 else year
        return date(year, MONTHS[match[1]], 1)
    match = re.fullmatch(r"(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})", text)
    if match:
        return date(int(match[1]), int(match[2]), 1)
    raise ValueError(f"Unrecognized month {value!r}")


def literal_date(value):
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = str(value).strip()
    for fmt in ("%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y", "%d/%m/%y", "%d-%m-%y",
                "%A, %B %d, %Y", "%B %d, %Y"):
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            pass
    return None


def month_end(day):
    return date(day.year + (day.month == 12), (day.month % 12) + 1, 1) - timedelta(days=1)


def classify_stream(description):
    text = (description or "").upper()
    if "CASH" in text and "ROKAN" in text:
        return "CASH_ROKAN"
    if "CASH" in text and "SNACK BAR" in text:
        return "CASH_SNACK_BAR"
    if "CASH" in text and "GEM MART" in text:
        return "CASH_GEM_MART"
    if "CASH" in text and "MEDICAL" in text:
        return "CASH_MEDICAL"
    if "PENJUALAN CASH" in text:
        return "PENJUALAN_CASH"
    if "CATERING" in text:
        return "CATERING"
    if "FUNCTION" in text:
        return "FUNCTION"
    if "PANTRY" in text:
        return "PANTRY"
    if "EXTRA FOOD" in text:
        return "EXTRA_FOODING"
    if "SNACK" in text:
        return "SNACK"
    if "MANAGEMENT MENU" in text or "MANAGEMENT MEAL" in text:
        return "MANAGEMENT_MENU"
    if "EXTRA ISSUE" in text or "EXTRA ISSU" in text:
        return "EXTRA_ISSUE"
    if "ACCOMODATION" in text or "ACCOMMODATION" in text:
        return "ACCOMMODATION"
    if "INDOOR" in text:
        return "INDOOR"
    if "NEUTHALIZER" in text or "NEUTRALIZER" in text:
        return "NEUTRALIZER"
    if "OUTDOOR" in text:
        return "OUTDOOR"
    return "OTHER"


def tax_profile(service_amount, pb1, pph23):
    """Profile key is the accounting contract used by the seed Item Master."""
    if pb1 > ZERO and pph23 > ZERO:
        return "PB1_PPH23"
    if pph23 > ZERO:
        return "PPH23"
    if pb1 > ZERO:
        return "PB1"
    return "NONE"


def parse_service_period(description, default_month):
    """Return (from, to, source) using the explicit text period when present."""
    start = default_month
    end = month_end(default_month)
    text = (description or "").upper()
    month_token = next(
        (match for match in re.finditer(r"([A-Z]{3,9})\s*\.?\s*(20\d{2}|\d{2})(?!\d)", text)
         if match.group(1) in MONTHS),
        None,
    )
    if month_token:
        year = int(month_token.group(2))
        year = year + 2000 if year < 100 else year
        month = MONTHS[month_token.group(1)]
        try:
            parsed_month = date(year, month, 1)
        except ValueError:
            parsed_month = None
        if parsed_month:
            start = parsed_month
            end = month_end(parsed_month)
            before = text[:month_token.start()]
            days = re.search(r"(\d{1,2})\s*[-–—]\s*(\d{1,2})", before)
            if days:
                first, last = int(days.group(1)), int(days.group(2))
                try:
                    start = date(year, month, first)
                    end = date(year, month, last)
                except ValueError:
                    pass
            return start, end, "DESCRIPTION"
    return start, end, "BULAN_MONTH"


def block_month_label(start):
    return f"{MONTH_NAMES[start.month]} {start.year}"


def read_sheet_rows(path):
    from openpyxl import load_workbook
    workbook = load_workbook(path, data_only=True, read_only=True)
    result = {}
    for sheet in workbook.worksheets:
        rows = []
        for row_number, values in enumerate(sheet.iter_rows(values_only=True), start=1):
            rows.append((row_number, list(values[:10]) + [None] * max(0, 10 - len(values))))
        result[sheet.title] = rows
    workbook.close()
    return result


def build(path, source_bytes):
    digest = sha256(source_bytes).hexdigest()
    if digest != SOURCE_SHA256:
        raise SystemExit(
            f"Source workbook SHA-256 {digest} does not match the approved "
            f"{SOURCE_SHA256}. Refusing to read an unapproved copy."
        )
    report = {
        "source": {"file": str(path), "sha256": digest, "sites": list(SITES)},
        "control": {"blocks": [], "totals": {}},
        "issues": [],
        "groups": [],
    }
    issues = report["issues"]

    def issue(severity, code, detail, *, site=None, month=None, invoice=None, row=None):
        issues.append({
            "severity": severity, "code": code, "detail": detail,
            "site": site, "month": month, "invoice_number": invoice, "row": row,
        })

    raw_sheets = read_sheet_rows(path)
    expected_sheets = {"LIPET", "RUMIN", "DURI"}
    if set(raw_sheets) != expected_sheets:
        raise SystemExit(f"Expected sheets {sorted(expected_sheets)}, found {sorted(raw_sheets)}")

    all_lines = []
    block_summary = []
    for site in ("LIPET", "RUMIN", "DURI"):
        info = SITES[site]
        rows = raw_sheets[site]
        current_month = None
        block_rows = []
        for row_number, row in rows:
            bulan, no_cell, invoice_cell, description, total_cell, pb1_cell, pph_cell, grand_cell, invoice_date_cell, payment_cell = row
            if row_number == 1:
                continue
            is_blank = all(value in (None, "") for value in row)
            if is_blank:
                continue
            # Monthly control-total row: column A (or No.) literally says "Total".
            if "total" in {str(bulan or "").strip().lower(), str(no_cell or "").strip().lower()}:
                if not block_rows:
                    issue("warning", "EMPTY_BLOCK_TOTAL", "Total row without data rows",
                          site=site, row=row_number)
                    continue
                declared_total = number(total_cell)
                declared_grand = number(grand_cell)
                computed_total = sum(line["total"] for line in block_rows)
                computed_grand = sum(line["grand"] for line in block_rows if line["grand"] is not None)
                missing_grand = any(line["grand"] is None for line in block_rows)
                reconciles_total = declared_total is not None and money(declared_total) == money(computed_total)
                reconciles_grand = (not missing_grand) and (declared_grand is None or money(declared_grand) == money(computed_grand))
                block = {
                    "site": site, "month": current_month.isoformat() if current_month else None,
                    "month_label": block_month_label(current_month) if current_month else None,
                    "rows": len(block_rows),
                    "declared_total": str(money(declared_total)) if declared_total is not None else None,
                    "computed_total": str(money(computed_total)),
                    "declared_grand": str(money(declared_grand)) if declared_grand is not None else None,
                    "computed_grand": None if missing_grand else str(money(computed_grand)),
                    "grand_declared": declared_grand is not None,
                    "reconciles_total": reconciles_total,
                    "reconciles_grand": reconciles_grand,
                }
                block_summary.append(block)
                if not block["reconciles_total"]:
                    issue("error", "BLOCK_TOTAL_MISMATCH",
                          f"Block Total {block['declared_total']} != line sum {block['computed_total']}",
                          site=site, month=block["month"], row=row_number)
                if not block["reconciles_grand"]:
                    issue("warning" if missing_grand else "error", "BLOCK_GRAND_MISMATCH",
                          f"Block Grand Total {block['declared_grand']} != line sum {block['computed_grand']}",
                          site=site, month=block["month"], row=row_number)
                block_rows = []
                continue

            month_value = None
            if bulan not in (None, ""):
                try:
                    month_value = month_start(bulan)
                except ValueError:
                    if number(total_cell) is None:
                        issue("warning", "STRAY_NOTE_ROW",
                              f"Text outside a monthly block: {bulan!r}", site=site, row=row_number)
                        continue
                    issue("error", "MISSING_MONTH",
                          f"Unrecognized month header {bulan!r}", site=site, row=row_number)
                    continue
            if month_value is not None:
                current_month = month_value
            if current_month is None:
                # Note rows (e.g. "MITIGASI ...") have no amount and are ignored.
                if number(total_cell) is None:
                    issue("warning", "STRAY_NOTE_ROW", f"Text outside a monthly block: {bulan!r}",
                          site=site, row=row_number)
                    continue
                issue("error", "MISSING_MONTH", "Amount row precedes any month header",
                      site=site, row=row_number)
                continue
            total = number(total_cell)
            if total is None:
                issue("warning", "STRAY_NOTE_ROW", f"Row without an amount: {description or bulan!r}",
                      site=site, row=row_number)
                continue
            pb1 = number(pb1_cell) or ZERO
            pph23 = number(pph_cell) or ZERO
            grand = number(grand_cell)
            invoice_number = str(invoice_cell).strip() if invoice_cell not in (None, "") else None
            description = str(description).strip() if description not in (None, "") else ""
            line = {
                "site": site, "month": current_month.isoformat(), "row": row_number,
                "no": no_cell, "invoice_number": invoice_number,
                "description": description, "stream": classify_stream(description),
                "total": money(total), "pb1": money(pb1), "pph23": money(pph23),
                "grand": money(grand) if grand is not None else None,
                "invoice_date": literal_date(invoice_date_cell),
                "payment_date": literal_date(payment_cell),
            }
            if total <= ZERO:
                issue("warning", "ZERO_OR_NEGATIVE_LINE", f"Line amount {line['total']}",
                      site=site, month=line["month"], invoice=invoice_number, row=row_number)
            if grand is None:
                issue("warning", "MISSING_GRAND_TOTAL",
                      "Grand Total is blank; the line is held for source correction",
                      site=site, month=line["month"], invoice=invoice_number, row=row_number)
            else:
                expected = total + pb1 - pph23
                if money(grand) != money(expected):
                    issue("error", "GRAND_MISMATCH",
                          f"Grand Total {money(grand)} != Total + PB1 - PPh23 {money(expected)}",
                          site=site, month=line["month"], invoice=invoice_number, row=row_number)
            if pb1 > ZERO and money(pb1) != money(total * PB1_RATE / 100):
                issue("error", "PB1_RATE_MISMATCH",
                      f"PB1 {line['pb1']} is not 10% of {line['total']}",
                      site=site, month=line["month"], invoice=invoice_number, row=row_number)
            if pph23 > ZERO and money(pph23) != money(total * PPH23_RATE / 100):
                issue("error", "PPH23_RATE_MISMATCH",
                      f"PPh 23 {line['pph23']} is not 2% of {line['total']}",
                      site=site, month=line["month"], invoice=invoice_number, row=row_number)
            block_rows.append(line)
            all_lines.append(line)
        if block_rows:
            issue("error", "UNCLOSED_BLOCK", f"{len(block_rows)} rows after the last Total row",
                  site=site, month=current_month.isoformat() if current_month else None)

    # Group numbered lines by their external invoice number; each unnamed row is
    # its own cash/source group because it represents one outlet or stream.
    groups = []
    numbered = {}
    for line in all_lines:
        invoice = line["invoice_number"]
        if invoice and invoice.upper() not in {"CASH SALES"}:
            key = (line["site"], invoice)
            if key not in numbered:
                numbered[key] = {**line, "lines": []}
            numbered[key]["lines"].append(line)
        else:
            groups.append({
                "site": line["site"], "month": line["month"],
                "invoice_number": invoice, "invoice_date": line["invoice_date"],
                "payment_date": line["payment_date"], "lines": [line],
            })
    for (site, invoice), group in numbered.items():
        months = {line["month"] for line in group["lines"]}
        if len(months) > 1:
            issue("error", "INVOICE_MONTH_CONFLICT",
                  f"Invoice {invoice} spans months {sorted(months)}", site=site, invoice=invoice)
        groups.append({
            "site": site, "month": min(months), "invoice_number": invoice,
            "invoice_date": group["invoice_date"], "payment_date": group["payment_date"],
            "lines": group["lines"],
        })

    # Finalize each group and fold group-level issues into the report.
    for group in groups:
        site = group["site"]
        month = date.fromisoformat(group["month"])
        group["kind"] = "INVOICE" if group["invoice_number"] and group["invoice_number"].upper() not in {"CASH SALES"} else "POS_CASH"
        group["month_label"] = block_month_label(month)
        group["sale_date"] = month_end(month).isoformat()
        invoice_dates = {line["invoice_date"] for line in group["lines"] if line["invoice_date"]}
        payment_dates = {line["payment_date"] for line in group["lines"] if line["payment_date"]}
        if len(invoice_dates) > 1:
            issue("error", "INVOICE_DATE_CONFLICT",
                  f"Conflicting invoice dates {sorted(str(d) for d in invoice_dates)}",
                  site=site, month=group["month"], invoice=group["invoice_number"])
        if len(payment_dates) > 1:
            issue("warning", "PAYMENT_DATE_CONFLICT",
                  f"Conflicting source payment dates {sorted(str(d) for d in payment_dates)}",
                  site=site, month=group["month"], invoice=group["invoice_number"])
        group["invoice_date"] = next(iter(invoice_dates), None)
        group["source_payment_date"] = next(iter(payment_dates), None)
        if group["kind"] == "INVOICE":
            if group["invoice_date"] is None:
                issue("warning", "MISSING_INVOICE_DATE",
                      "Numbered invoice has no Tgl Invoice; legal invoice date must be confirmed",
                      site=site, month=group["month"], invoice=group["invoice_number"])
                group["due_date"] = (date.fromisoformat(group["sale_date"]) + timedelta(days=30)).isoformat()
            else:
                group["due_date"] = (group["invoice_date"] + timedelta(days=30)).isoformat()
            if len(group["invoice_number"]) > 50:
                issue("error", "INVOICE_NUMBER_TOO_LONG",
                      f"{len(group['invoice_number'])} characters", site=site,
                      month=group["month"], invoice=group["invoice_number"])
        else:
            group["due_date"] = None
        group["invoice_date"] = group["invoice_date"].isoformat() if group["invoice_date"] else None
        group["source_payment_date"] = group["source_payment_date"].isoformat() if group["source_payment_date"] else None

        reasons = []
        seed_lines = []
        for line in group["lines"]:
            line_reasons = []
            if line["grand"] is None:
                line_reasons.append("MISSING_GRAND_TOTAL")
            if line["total"] <= ZERO:
                line_reasons.append("ZERO_OR_NEGATIVE_LINE")
            if line_reasons:
                reasons.extend(line_reasons)
                continue
            service_from, service_to, period_source = parse_service_period(line["description"], month)
            profile = tax_profile(line["total"], line["pb1"], line["pph23"])
            line["profile"] = profile
            line["service_period_from"] = service_from.isoformat()
            line["service_period_to"] = service_to.isoformat()
            line["period_source"] = period_source
            if period_source == "DESCRIPTION" and service_from.replace(day=1) != month:
                issue("info", "SERVICE_PERIOD_DIFFERS_FROM_BULAN",
                      f"Description period {service_from}..{service_to} differs from Bulan {group['month']}",
                      site=site, month=group["month"], invoice=group["invoice_number"], row=line["row"])
            seed_lines.append(line)
        group["lines"] = group["lines"]
        group["seed_lines"] = seed_lines
        group["subtotal"] = money(sum(line["total"] for line in group["lines"]))
        group["pb1"] = money(sum(line["pb1"] for line in group["lines"]))
        group["pph23"] = money(sum(line["pph23"] for line in group["lines"]))
        group["gross"] = money(group["subtotal"] + group["pb1"])
        group["net"] = money(group["subtotal"] + group["pb1"] - group["pph23"])
        group["blocked"] = bool(reasons) or not seed_lines
        group["block_reasons"] = sorted(set(reasons)) if reasons else (["NO_SEEDABLE_LINES"] if not seed_lines else [])
        if group["kind"] == "INVOICE" and group["invoice_date"] is None:
            group["block_reasons"] = sorted(set(group["block_reasons"] + ["MISSING_INVOICE_DATE"]))
            group["blocked"] = True
        if group["kind"] == "INVOICE" and not group["invoice_number"]:
            group["block_reasons"] = sorted(set(group["block_reasons"] + ["MISSING_INVOICE_NUMBER"]))
            group["blocked"] = True

    # Cross-site uniqueness of external invoice numbers.
    owners = defaultdict(list)
    for group in groups:
        if group["kind"] == "INVOICE":
            owners[group["invoice_number"]].append((group["site"], group["month"]))
    for invoice, uses in owners.items():
        if len(uses) > 1:
            issue("error", "DUPLICATE_INVOICE_NUMBER",
                  f"{invoice} appears on {uses}", invoice=invoice)

    groups.sort(key=lambda g: (g["site"], g["month"], g["invoice_number"] or "", g["lines"][0]["row"]))
    report["groups"] = groups
    report["control"]["blocks"] = block_summary
    report["control"]["totals"] = {
        "rows": len(all_lines),
        "groups": len(groups),
        "invoices": sum(1 for g in groups if g["kind"] == "INVOICE"),
        "cash_groups": sum(1 for g in groups if g["kind"] == "POS_CASH"),
        "subtotal": str(money(sum(g["subtotal"] for g in groups))),
        "pb1": str(money(sum(g["pb1"] for g in groups))),
        "pph23": str(money(sum(g["pph23"] for g in groups))),
        "gross": str(money(sum(g["gross"] for g in groups))),
        "net": str(money(sum(g["net"] for g in groups))),
        "blocked_groups": sum(1 for g in groups if g["blocked"]),
    }
    report["sites"] = site_summary(groups)
    return report


def site_summary(groups):
    rows = []
    for site in ("LIPET", "RUMIN", "DURI"):
        site_groups = [g for g in groups if g["site"] == site]
        months = sorted({g["month"] for g in site_groups})
        rows.append({
            "site": site, "location_code": SITES[site]["location_code"],
            "location_name": SITES[site]["location_name"],
            "months": len(months), "first_month": months[0] if months else None,
            "last_month": months[-1] if months else None,
            "rows": sum(len(g["lines"]) for g in site_groups),
            "invoices": sum(1 for g in site_groups if g["kind"] == "INVOICE"),
            "cash_groups": sum(1 for g in site_groups if g["kind"] == "POS_CASH"),
            "subtotal": str(money(sum(g["subtotal"] for g in site_groups))),
            "pb1": str(money(sum(g["pb1"] for g in site_groups))),
            "pph23": str(money(sum(g["pph23"] for g in site_groups))),
            "gross": str(money(sum(g["gross"] for g in site_groups))),
            "net": str(money(sum(g["net"] for g in site_groups))),
            "blocked_groups": sum(1 for g in site_groups if g["blocked"]),
        })
    return rows


def plan_for(report, site, month):
    groups = [g for g in report["groups"] if g["site"] == site and g["month"] == month]
    if not groups:
        raise SystemExit(f"No groups for {site} {month}")
    plan_groups = []
    cash_keys = {
        "CASH_ROKAN": "CASH_ROKAN",
        "CASH_SNACK_BAR": "CASH_SNACK_BAR",
        "CASH_GEM_MART": "CASH_GEM_MART",
        "CASH_MEDICAL": "CASH_MEDICAL",
        "PENJUALAN_CASH": "CASH_PENJUALAN",
        "OTHER": "CASH_OTHER",
    }
    for group in groups:
        lines = []
        for line in group["seed_lines"]:
            product = (cash_keys.get(line["stream"], "CASH_OTHER")
                       if group["kind"] == "POS_CASH" else line["profile"])
            lines.append({
                "source_row": line["row"], "description": line["description"],
                "stream": line["stream"], "product_key": product,
                "quantity": "1", "unit_price": str(line["total"]),
                "tax_profile": line["profile"], "pb1": str(line["pb1"]),
                "pph23": str(line["pph23"]), "expected_grand": str(line["grand"]),
                "service_period_from": line["service_period_from"],
                "service_period_to": line["service_period_to"],
            })
        plan_groups.append({
            "kind": group["kind"], "site": group["site"],
            "location_code": SITES[group["site"]]["location_code"],
            "month": group["month"], "month_label": group["month_label"],
            "sale_date": group["sale_date"], "invoice_number": group["invoice_number"],
            "invoice_date": group["invoice_date"], "due_date": group["due_date"],
            "source_payment_date": group["source_payment_date"],
            "subtotal": str(group["subtotal"]), "pb1": str(group["pb1"]),
            "pph23": str(group["pph23"]), "gross": str(group["gross"]),
            "net": str(group["net"]), "blocked": group["blocked"],
            "block_reasons": group["block_reasons"], "lines": lines,
        })
    seedable = [g for g in plan_groups if not g["blocked"]]
    return {
        "site": site, "month": month,
        "month_label": block_month_label(date.fromisoformat(month)),
        "source_sha256": report["source"]["sha256"],
        "group_count": len(plan_groups), "seedable_count": len(seedable),
        "blocked_count": len(plan_groups) - len(seedable),
        "totals": {
            "subtotal": str(money(sum(Decimal(g["subtotal"]) for g in plan_groups))),
            "pb1": str(money(sum(Decimal(g["pb1"]) for g in plan_groups))),
            "pph23": str(money(sum(Decimal(g["pph23"]) for g in plan_groups))),
            "net": str(money(sum(Decimal(g["net"]) for g in plan_groups))),
            "seedable_subtotal": str(money(sum(Decimal(g["subtotal"]) for g in seedable))),
            "seedable_pb1": str(money(sum(Decimal(g["pb1"]) for g in seedable))),
            "seedable_pph23": str(money(sum(Decimal(g["pph23"]) for g in seedable))),
            "seedable_net": str(money(sum(Decimal(g["net"]) for g in seedable))),
        },
        "groups": plan_groups,
    }


def write_outputs(report, output_dir, plan=None):
    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "pos_report.json").write_text(
        json.dumps(report, indent=2, default=str), encoding="utf-8")
    (output_dir / "pos_invoice_groups.json").write_text(
        json.dumps(report["groups"], indent=2, default=str), encoding="utf-8")
    with (output_dir / "pos_invoice_lines.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(["site", "month", "invoice_number", "invoice_date", "row", "no",
                         "description", "stream", "total", "pb1", "pph23", "grand",
                         "profile", "service_period_from", "service_period_to"])
        for group in report["groups"]:
            for line in group["lines"]:
                writer.writerow([group["site"], group["month"], group["invoice_number"] or "",
                                 group["invoice_date"] or "", line["row"], line["no"],
                                 line["description"], line["stream"], line["total"],
                                 line["pb1"], line["pph23"],
                                 "" if line["grand"] is None else line["grand"],
                                 line.get("profile", ""), line.get("service_period_from", ""),
                                 line.get("service_period_to", "")])
    with (output_dir / "pos_site_summary.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(report["sites"][0]))
        writer.writeheader()
        writer.writerows(report["sites"])
    with (output_dir / "pos_issues.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=["severity", "code", "site", "month",
                                                     "invoice_number", "row", "detail"])
        writer.writeheader()
        writer.writerows(report["issues"])
    if plan is not None:
        name = f"plan_{plan['site']}_{plan['month']}.json"
        (output_dir / name).write_text(json.dumps(plan, indent=2, default=str), encoding="utf-8")
        return name
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--file", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--site", choices=sorted(SITES))
    parser.add_argument("--month", help="Service month YYYY-MM (the sheet's Bulan)")
    args = parser.parse_args()
    if bool(args.site) != bool(args.month):
        parser.error("--site and --month must be used together")
    month = None
    if args.month:
        try:
            month = date.fromisoformat(args.month + "-01" if re.fullmatch(r"20\d{2}-\d{2}", args.month) else args.month).replace(day=1).isoformat()
        except ValueError:
            parser.error("--month must be YYYY-MM or YYYY-MM-DD")
    source_bytes = args.file.read_bytes()
    report = build(args.file, source_bytes)
    plan = None
    if args.site:
        plan = plan_for(report, args.site, month)
    name = write_outputs(report, args.output_dir, plan)
    severity = Counter(issue["severity"] for issue in report["issues"])
    codes = Counter(issue["code"] for issue in report["issues"])
    print(json.dumps({
        "source_sha256": report["source"]["sha256"],
        "rows": report["control"]["totals"]["rows"],
        "groups": report["control"]["totals"]["groups"],
        "invoices": report["control"]["totals"]["invoices"],
        "cash_groups": report["control"]["totals"]["cash_groups"],
        "blocked_groups": report["control"]["totals"]["blocked_groups"],
        "blocks": len(report["control"]["blocks"]),
        "blocks_reconciled": sum(1 for b in report["control"]["blocks"]
                                 if b["reconciles_total"] and b["reconciles_grand"]),
        "totals": {key: report["control"]["totals"][key]
                   for key in ("subtotal", "pb1", "pph23", "gross", "net")},
        "issues": dict(severity),
        "issue_codes": dict(codes),
        **({"plan": name, "plan_totals": plan["totals"],
            "plan_seedable": plan["seedable_count"],
            "plan_blocked": plan["blocked_count"]} if plan else {}),
    }, indent=2))
    if plan is not None:
        print(f"DRY RUN: no database writes. Focused plan written to {args.output_dir / name}")


if __name__ == "__main__":
    main()
