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


def page_needs_row_check(page: PhotoPageExtraction) -> bool:
    if len(page.lines) >= 20:
        return True
    for line in page.lines:
        printed = _decimal(line.printed_line_dpp)
        cost = _decimal(line.unit_cost)
        reviewed = review_photo_line(line, 1, receiving_report=page.document_type == "RECEIVING_REPORT")
        quantities = [_decimal(cell["quantity"]) for cell in reviewed["quantities"]]
        if printed is not None and cost is not None and quantities and all(qty is not None for qty in quantities):
            calculated = sum((cost * qty).quantize(CENT, rounding=ROUND_HALF_UP) for qty in quantities)
            if calculated != printed:
                return True
    return False


def _row_key(line: PhotoLine) -> str | int | None:
    if line.row_number is not None and line.row_number > 0:
        return line.row_number
    if line.item_code:
        return "code:" + line.item_code.strip().casefold()
    if line.description:
        return "name:" + " ".join(line.description.casefold().split())
    return None


def _reviewed_line_base(line: dict) -> Decimal | None:
    cost = _decimal(line["unit_cost"])
    amounts = [_decimal(cell["quantity"]) for cell in line["quantities"]]
    if cost is None or not amounts or any(amount is None for amount in amounts):
        return None
    return sum((cost * amount).quantize(CENT, rounding=ROUND_HALF_UP) for amount in amounts)


def _numeric_conflict(first: str | None, second: str | None) -> bool:
    left, right = _decimal(first), _decimal(second)
    return left is not None and right is not None and left != right


def _compare_row_values(line: PhotoLine, other: PhotoLine, *, receiving_report: bool) -> tuple[dict, list[str]]:
    values = review_photo_line(line, 1, receiving_report=receiving_report)
    check = review_photo_line(other, 1, receiving_report=receiving_report)
    printed_dpp = _decimal(line.printed_line_dpp)
    fields = []
    updates = {}
    description_matches = not line.description or not other.description or (
        re.findall(r"\w+", line.description.casefold()) == re.findall(r"\w+", other.description.casefold())
    )
    if printed_dpp is not None and printed_dpp == _decimal(other.printed_line_dpp):
        primary_matches = _reviewed_line_base(values) == printed_dpp
        second_matches = _reviewed_line_base(check) == printed_dpp and description_matches
    else:
        primary_matches = second_matches = False
    if second_matches and not primary_matches:
        updates["unit_cost"] = other.unit_cost
        updates["quantities"] = other.quantities
    elif not primary_matches or second_matches:
        if _numeric_conflict(values["unit_cost"], check["unit_cost"]):
            updates["unit_cost"] = None
            fields.append("price")

        original = values["quantities"]
        verified = check["quantities"]
        # By position only for a single quantity. Multiple quantities need the
        # same printed date headings so a partial check cannot shift columns.
        if len(original) == len(verified) == 1 or (
            len(original) > 1 and all(cell["delivery_date"] for cell in original)
            and [cell["delivery_date"] for cell in original]
            == [cell["delivery_date"] for cell in verified]
        ):
            quantities = [
                PhotoQuantity.model_validate(
                    first | {"quantity": None} if _numeric_conflict(first["quantity"], second["quantity"]) else first
                )
                for first, second in zip(original, verified)
            ]
            if any(cell.quantity is None and original[index]["quantity"] is not None for index, cell in enumerate(quantities)):
                updates["quantities"] = quantities
                fields.append("quantity")

    tax_conflict = (
        _numeric_conflict(line.ppn_amount, other.ppn_amount)
        or _numeric_conflict(line.ppn_percent, other.ppn_percent)
        or (line.taxable is not None and other.taxable is not None and line.taxable != other.taxable)
    )
    if tax_conflict:
        updates.update(ppn_amount=None, ppn_percent=None, taxable=None, ppn_unreadable=True)
        fields.append("PPN")
    return updates, fields


def compare_photo_page_rows(page: PhotoPageExtraction, check: PhotoPageExtraction) -> PhotoPageExtraction:
    primary_counts = Counter(map(_row_key, page.lines))
    check_counts = Counter(map(_row_key, check.lines))
    matches = {key: line for line in check.lines if (key := _row_key(line)) is not None and check_counts[key] == 1}
    receiving_report = page.document_type == "RECEIVING_REPORT"
    rows = []
    disputed = []
    for index, line in enumerate(page.lines, 1):
        key = _row_key(line)
        other = matches.get(key) if primary_counts[key] == 1 else None
        if other is not None:
            updates, fields = _compare_row_values(line, other, receiving_report=receiving_report)
            if fields:
                label = str(line.row_number) if isinstance(key, int) else f"item {index}"
                disputed.append(f"{label} ({', '.join(fields)})")
            if updates:
                line = line.model_copy(update=updates)
        rows.append(line)
    warnings = list(page.warnings)
    if disputed:
        warnings.append("Conflicting values on rows " + ", ".join(disputed) + ". Check these fields against the photo.")
    return page.model_copy(update={"lines": rows, "warnings": warnings})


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
    return {
        **headers, "document_type": document_type, "lines": lines, "warnings": warnings,
        "line_ppn_read": True, "printed_totals_checked": True, "printed_totals": totals,
        "printed_page_numbers": printed_page_numbers, "receiving_quantity_checked": True,
        "field_reconciliation_checked": True,
        "suggested_receiving_date": _suggested_receiving_date(headers, document_type, lines),
    }
