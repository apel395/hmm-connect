import re
from collections import Counter
from decimal import Decimal, ROUND_HALF_UP

from app.schemas.receiving_photo_import import PhotoExtraction, PhotoLine, PhotoPageExtraction


HEADERS = ("supplier_name", "document_date", "header_delivery_date", "delivery_note_number")


CENT = Decimal("0.01")


def _decimal(value: str | None) -> Decimal | None:
    if value is None or not re.fullmatch(r"[0-9]{1,18}(?:\.[0-9]{1,6})?", value):
        return None
    return Decimal(value)


def review_photo_line(line: PhotoLine, page: int) -> dict:
    amount = _decimal(line.ppn_amount)
    rate = _decimal(line.ppn_percent)
    cost = _decimal(line.unit_cost)
    quantities = [_decimal(cell.quantity) for cell in line.quantities]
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
        "ppn_rate": format(rate, "f") if rate is not None and not review else None,
        "ppn_needs_review": review,
    }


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


def assemble_photo_pages(pages: list[PhotoPageExtraction]) -> dict:
    headers = {key: next((getattr(page, key) for page in pages if getattr(page, key)), None) for key in HEADERS}
    document_type = next((page.document_type for page in pages if page.document_type != "UNKNOWN"), "UNKNOWN")
    warnings = []
    lines = []
    for index, page in enumerate(pages, 1):
        warnings.extend(f"Page {index}: {warning}" for warning in page.warnings)
        if not page.lines:
            warnings.append(f"No item rows were read from page {index}. Check the source photo.")
        lines.extend(review_photo_line(line, index) for line in page.lines)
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
    return {
        **headers, "document_type": document_type, "lines": lines, "warnings": warnings,
        "line_ppn_read": True, "printed_totals_checked": True, "printed_totals": totals,
        "printed_page_numbers": printed_page_numbers,
    }
