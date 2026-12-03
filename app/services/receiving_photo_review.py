import re
from collections import Counter
from datetime import date
from decimal import Decimal, ROUND_HALF_UP

from app.schemas.receiving_photo_import import PhotoExtraction, PhotoLine, PhotoPageExtraction, PhotoQuantity


HEADERS = ("supplier_name", "document_date", "header_delivery_date", "delivery_note_number")


CENT = Decimal("0.01")


def _decimal(value: str | None) -> Decimal | None:
    if value is None or not re.fullmatch(r"[0-9]{1,18}(?:\.[0-9]{1,6})?", value):
        return None
    return Decimal(value)


def _receipt_value(value: str | None, *, precision: int, places: int) -> str | None:
    parsed = _decimal(value)
    if parsed is None or not 0 < parsed < 10 ** (precision - places):
        return None
    rounded = parsed.quantize(Decimal(1).scaleb(-places))
    return format(parsed, "f") if parsed == rounded else None


def review_photo_line(line: PhotoLine, page: int, *, receiving_report: bool = False) -> dict:
    quantities_for_receipt = line.quantities
    received = [cell for cell in line.quantities if cell.column == "RECEIVED"]
    if received:
        quantities_for_receipt = received
    elif receiving_report:
        generic = [cell for cell in line.quantities if cell.column == "QUANTITY"]
        quantities_for_receipt = generic if len(generic) == 1 and len(line.quantities) == 1 else [
            PhotoQuantity(delivery_date=None, quantity=None, column="RECEIVED")
        ]
    if receiving_report and len(received) > 1:
        dates = {cell.delivery_date for cell in received}
        if None in dates or len(dates) != len(received):
            quantities_for_receipt = [PhotoQuantity(delivery_date=None, quantity=None, column="RECEIVED")]

    amount = _decimal(line.ppn_amount)
    rate = _decimal(line.ppn_percent)
    cost = _decimal(line.unit_cost)
    quantities = [_decimal(cell.quantity) for cell in quantities_for_receipt]
    bases = [cost * quantity for quantity in quantities if cost is not None and quantity is not None]
    base = sum(bases, Decimal(0)) if len(bases) == len(quantities) else Decimal(0)
    consistent = (line.ppn_amount is None or amount is not None) and (
        line.ppn_percent is None or (rate is not None and rate <= 100)
    )
    if line.taxable is False and (amount or rate):
        consistent = False
    if rate is None and consistent:
        if amount == 0 or (line.taxable is False and amount is None):
            rate = Decimal(0)
        elif amount is not None and base > 0:
            rate = (amount * 100 / base).quantize(CENT, rounding=ROUND_HALF_UP)
    if rate is not None and amount is not None and base > 0:
        calculated = sum((row_base * rate / 100).quantize(CENT, rounding=ROUND_HALF_UP) for row_base in bases)
        consistent = consistent and calculated == amount
    if line.taxable is True and rate == 0:
        consistent = False
    if rate is not None and (rate > 100 or rate != rate.quantize(CENT)):
        consistent = False
    review = not consistent or (
        rate is None and (line.ppn_unreadable or line.taxable is True or amount is not None)
    )
    return line.model_dump() | {
        "page": page,
        "unit": line.unit if not receiving_report or line.unit_from_uom_column else None,
        "unit_cost": _receipt_value(line.unit_cost, precision=18, places=4),
        "quantities": [
            cell.model_dump() | {"quantity": _receipt_value(cell.quantity, precision=12, places=2)}
            for cell in quantities_for_receipt
        ],
        "ppn_rate": format(rate, "f") if rate is not None and not review else None,
        "ppn_needs_review": review,
    }


def _printed_dpp_supports_11(row: dict) -> bool:
    dpp = _decimal(row.get("printed_line_dpp"))
    amount = _decimal(row.get("ppn_amount"))
    if dpp is None or dpp <= 0 or amount is None or amount <= 0:
        return False
    calculated = dpp * Decimal("0.11")
    return calculated.quantize(CENT, rounding=ROUND_HALF_UP) == amount or (
        amount == amount.to_integral_value()
        and calculated.quantize(Decimal("1"), rounding=ROUND_HALF_UP) == amount
    )


def _corroborated_report_cost(row: dict) -> str | None:
    quantities = row.get("quantities", [])
    if len(quantities) != 1:
        return None
    quantity = _decimal(quantities[0].get("quantity"))
    cost = _decimal(row.get("unit_cost"))
    dpp = _decimal(row.get("printed_line_dpp"))
    if not quantity or not cost or dpp is None or dpp == quantity * cost:
        return None
    # If editing the quantity alone could also reconcile DPP, leave the line to review.
    alternative_qty = dpp / cost
    if (alternative_qty.quantize(CENT, rounding=ROUND_HALF_UP) * cost).quantize(CENT, rounding=ROUND_HALF_UP) == dpp:
        return None
    candidate = (dpp / quantity).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)
    if (candidate * quantity).quantize(CENT, rounding=ROUND_HALF_UP) != dpp:
        return None
    return _receipt_value(format(candidate, "f"), precision=18, places=4)


def apply_document_ppn(extraction: dict) -> dict:
    if extraction.get("document_ppn_reconciled"):
        return extraction
    rows = extraction.get("lines", [])
    printed_rate = _decimal(extraction.get("printed_ppn_percent"))
    explicit_other_rate = any(
        _decimal(row.get("ppn_percent")) not in (None, Decimal(0), Decimal(11))
        for row in rows
    )
    if explicit_other_rate or extraction.get("mixed_printed_ppn_rates") or printed_rate not in (None, Decimal(11)):
        return extraction

    corroborated = [_printed_dpp_supports_11(row) and row.get("taxable") is not False for row in rows]
    evidence = [
        Decimal(11) if supported else rate
        for row, supported in zip(rows, corroborated)
        if supported or ((rate := _decimal(row.get("ppn_rate"))) is not None and rate > 0)
    ]
    common_rate = printed_rate == 11 or (len(evidence) >= 2 and set(evidence) == {Decimal(11)})
    if not common_rate and sum(corroborated) < 2:
        return extraction

    applied = 0
    corrected = []
    output = []
    for row, supported in zip(rows, corroborated):
        amount = _decimal(row.get("ppn_amount"))
        row_rate = _decimal(row.get("ppn_percent"))
        taxable = row.get("taxable")
        if (
            (common_rate or supported) and taxable is not False and amount != 0 and row_rate != 0
            and (taxable is True or (amount is not None and amount > 0) or row_rate == 11)
        ):
            if supported and extraction.get("document_type") == "RECEIVING_REPORT":
                cost = _corroborated_report_cost(row)
                if cost is not None:
                    corrected.append(str(row.get("row_number") or len(output) + 1))
                    row = row | {"unit_cost": cost}
            if row.get("ppn_rate") is None or (supported and _decimal(row.get("ppn_rate")) != 11):
                row = row | {"ppn_rate": "11.00", "ppn_needs_review": False}
                applied += 1
        output.append(row)
    if not applied and not corrected:
        return extraction
    warnings = list(extraction.get("warnings", []))
    if applied:
        warnings.append(
            f"Applied the document's 11% PPN rate to {applied} taxable row(s). "
            "Compare calculated PPN with the printed amounts and review any differences."
        )
    if corrected:
        warnings.append("Unit price reconciled with printed DPP and PPN on rows " + ", ".join(corrected) + ".")
    return extraction | {"lines": output, "warnings": warnings, "document_ppn_reconciled": True}


def read_printed_totals(pages: list[PhotoExtraction], warnings: list[str]) -> dict[str, str]:
    totals = {}
    for field, label in (("subtotal", "subtotal"), ("ppn", "PPN"), ("grand_total", "grand total")):
        amounts = {
            amount for page in pages if page.printed_totals is not None
            if (amount := _decimal(getattr(page.printed_totals, field))) is not None
        }
        if len(amounts) == 1:
            totals[field] = format(amounts.pop(), "f")
        elif amounts:
            warnings.append(f"The photos show different document {label} values. Review the printed totals.")
    return totals


def read_photo_date(value: str | None) -> str | None:
    if value:
        try:
            return date.fromisoformat(value).isoformat()
        except ValueError:
            pass
    return None


def _suggested_receiving_date(headers: dict, document_type: str, lines: list[dict]) -> str | None:
    actual_date = read_photo_date(headers["header_delivery_date"])
    if actual_date or document_type == "PURCHASE_ORDER":
        return actual_date
    dates = {
        parsed for line in lines for cell in line["quantities"]
        if (parsed := read_photo_date(cell["delivery_date"])) is not None
    }
    if len(dates) == 1:
        return dates.pop()
    if not dates and document_type != "RECEIVING_REPORT":
        return read_photo_date(headers["document_date"])
    return None


def assemble_photo_pages(pages: list[PhotoPageExtraction]) -> dict:
    headers = {key: next((getattr(page, key) for page in pages if getattr(page, key)), None) for key in HEADERS}
    document_type = next((page.document_type for page in pages if page.document_type != "UNKNOWN"), "UNKNOWN")
    warnings = []
    lines = []
    for index, page in enumerate(pages, 1):
        warnings.extend(f"Page {index}: {warning}" for warning in page.warnings)
        if not page.lines:
            warnings.append(f"No item rows were read from page {index}. Check the source photo.")
        lines.extend(
            review_photo_line(line, index, receiving_report=document_type == "RECEIVING_REPORT")
            for line in page.lines
        )
    if not lines:
        raise ValueError("No document lines were extracted")

    numbers = [line["row_number"] for line in lines if line["row_number"] is not None and line["row_number"] > 0]
    if numbers or document_type == "RECEIVING_REPORT":
        counts = Counter(numbers)
        duplicates = sorted(number for number, count in counts.items() if count > 1)
        if duplicates:
            warnings.append("Duplicate printed row numbers: " + ", ".join(map(str, duplicates)) + ". Review before saving.")
        missing = []
        previous = 0
        for number in sorted(counts):
            if number > previous + 1:
                first, last = previous + 1, number - 1
                missing.append(str(first) if first == last else f"{first}–{last}")
            previous = number
        if missing:
            warnings.append("Printed row numbers missing from extraction: " + ", ".join(missing) + ". Review before saving.")
        if not numbers:
            warnings.append("No printed row numbers were captured. Check row completeness against the photos.")
        elif len(numbers) < len(lines):
            warnings.append("Some printed row numbers were unreadable. Check the row sequence against the photos.")
    printed_page_numbers = [page.printed_page_number for page in pages]
    printed_pages = Counter(number for number in printed_page_numbers if number is not None and number > 0)
    duplicates = sorted(number for number, count in printed_pages.items() if count > 1)
    if duplicates:
        warnings.append("Repeated printed page numbers: " + ", ".join(map(str, duplicates)) + ". Check for overlapping photos.")
    totals = read_printed_totals(pages, warnings)
    printed_rates = {
        rate for page in pages if (rate := _decimal(page.printed_ppn_percent)) is not None
    }
    printed_rate = format(next(iter(printed_rates)), "f") if len(printed_rates) == 1 else None
    return apply_document_ppn({
        **headers, "document_type": document_type, "lines": lines, "warnings": warnings,
        "line_ppn_read": True, "printed_totals_checked": True, "printed_totals": totals,
        "printed_page_numbers": printed_page_numbers, "receiving_quantity_checked": True,
        "single_pass_read": True,
        "printed_ppn_percent": printed_rate, "mixed_printed_ppn_rates": len(printed_rates) > 1,
        "suggested_receiving_date": _suggested_receiving_date(headers, document_type, lines),
    })
