from collections import Counter

from app.schemas.receiving_photo_import import PhotoPageExtraction


HEADERS = ("supplier_name", "document_date", "header_delivery_date", "delivery_note_number")


def assemble_photo_pages(pages: list[PhotoPageExtraction]) -> dict:
    headers = {key: next((getattr(page, key) for page in pages if getattr(page, key)), None) for key in HEADERS}
    document_type = next((page.document_type for page in pages if page.document_type != "UNKNOWN"), "UNKNOWN")
    warnings = []
    lines = []
    for index, page in enumerate(pages, 1):
        warnings.extend(f"Page {index}: {warning}" for warning in page.warnings)
        if not page.lines:
            warnings.append(f"No item rows were read from page {index}. Check the source photo.")
        lines.extend(line.model_dump() | {"page": index} for line in page.lines)
    if not lines:
        raise ValueError("No document lines were extracted")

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
    return {**headers, "document_type": document_type, "lines": lines, "warnings": warnings}
