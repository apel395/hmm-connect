import re
from collections import Counter
from decimal import Decimal

from app.schemas.receiving_photo_import import PhotoPageExtraction

HEADERS = (
    "supplier_name", "document_number", "document_date", "header_delivery_date",
    "invoice_number", "invoice_date", "purchase_order_number", "delivery_note_number",
)
CENT = Decimal("0.01")


def _amount(value: str | None) -> Decimal | None:
    if value is None or not re.fullmatch(r"-?[0-9]{1,18}(?:\.[0-9]{1,6})?", value):
        return None
    return Decimal(value)


def _review_report_totals(lines: list[dict], total: str | None, tax: dict) -> list[str]:
    warnings = []
    printed_total = _amount(total)
    tax_amount = _amount(tax["amount"]) if tax["status"] == "PRINTED" else None
    amounts = [_amount(line["line_total"]) for line in lines]
    if printed_total is not None and all(amount is not None for amount in amounts):
        subtotal = sum(amount for amount in amounts if amount is not None)
        possible_totals = [subtotal]
        if tax_amount is not None and tax["included_in_total"] is not False:
            possible_totals.append(subtotal + tax_amount)
        if all(abs(candidate - printed_total) >= CENT for candidate in possible_totals):
            warnings.append("The extracted row amounts do not reconcile with the printed report total. Review the source pages.")
    elif printed_total is not None:
        warnings.append("Some row amounts could not be read, so the printed report total was not reconciled.")

    row_taxes = [_amount(line["printed_tax"]) for line in lines]
    known_row_taxes = [amount for amount in row_taxes if amount is not None]
    if tax_amount is not None and known_row_taxes and abs(sum(known_row_taxes) - tax_amount) >= CENT:
        warnings.append("The extracted row taxes differ from the printed report tax. Review the source pages before AP confirmation.")
    return warnings


def assemble_photo_pages(pages: list[PhotoPageExtraction]) -> dict:
    headers = {key: next((getattr(page, key) for page in pages if getattr(page, key)), None) for key in HEADERS}
    document_type = next((page.document_type for page in pages if page.document_type != "UNKNOWN"), "UNKNOWN")
    total = next((page.invoice_total for page in reversed(pages) if page.invoice_total is not None), None)
    tax = next((page.tax for page in reversed(pages) if page.tax.status == "PRINTED"), None)
    if tax is None:
        tax = next((page.tax for page in pages if page.tax.status == "UNREADABLE"), pages[-1].tax)
    warnings = []
    lines = []
    for index, page in enumerate(pages, 1):
        warnings.extend(f"Page {index}: {warning}" for warning in page.warnings)
        if not page.lines:
            warnings.append(f"No item rows were read from page {index}. Check the source photo.")
        lines.extend(line.model_dump() | {"page": index} for line in page.lines)
    if not lines:
        raise ValueError("No document lines were extracted")

    page_totals = {_amount(page.invoice_total) for page in pages} - {None}
    if len(page_totals) > 1:
        warnings.append("Pages show different printed document totals. Confirm the total on the final page.")
    if document_type not in ("SUPPLIER_INVOICE", "UNKNOWN"):
        headers.update(invoice_number=None, invoice_date=None)
    if document_type == "RECEIVING_REPORT":
        numbers = [line["row_number"] for line in lines if line["row_number"] is not None and line["row_number"] > 0]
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
        warnings.extend(_review_report_totals(lines, total, tax.model_dump()))

    return {
        **headers, "document_type": document_type, "invoice_total": total,
        "tax": tax.model_dump(), "lines": lines, "warnings": warnings,
    }
