"""Prepare or seed June 2026 Project Catering from Kas Harian."""
import argparse
from collections import Counter
from datetime import date, datetime
from decimal import Decimal
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from urllib.request import urlopen

from seed_catering_january_journals import (
    ACCOUNTS, URL, account, load_source, money, run_db,
)

from seed_catering_march_journals import counterpart
from seed_catering_may_journals import TAB as MAY_TAB

TAB = "DONE KAS HARIAN JUNI"
PREFIX = "KH-CATERING-2026-06-"
START, END = date(2026, 6, 1), date(2026, 6, 30)
TOPUPS = {
    537: (93, 329, 102, 118, 80000000),
    548: (356, 506, 116, 119, 50000000),
    1236: (846, 1136, 102, 118, 80000000),
    1493: (1327, 1467, 116, 119, 50000000),
    1827: (1537, 1810, 102, 118, 80000000),
    2028: (1912, 2005, 116, 119, 50000000),
}
PAIRS = (
    (32,49), (33,50), (34,45), (90,514), (91,515), (92,516),
    (333,509), (334,510), (338,511), (339,512), (542,340),
    (507,517), (508,518), (659,680), (663,672), (761,762),
    (1146,827), (836,1165), (1147,1166), (1238,1163),
    (1249,1251), (1250,1256), (1271,1276), (1277,1274),
    (1309,1310), (1469,1314), (1813,1535), (1811,1815), (1830,1812),
    (1898,1907), (1899,2010), (1901,2029), (2030,2033), (2031,2034),
    (2032,2035), (2099,2079), (2100,2080), (2082,2134),
    (2101,2141), (2106,2140),
)
LOCATIONS = {703: "Gemsmart Duri"}
COUNTERPARTS = {641: "200-400-100", 1846: "200-300-999"}


def prepare(source):
    if (source[4][3:7] != ("KETERANGAN", "DEBET", "KREDIT", "SALDO")
            or not str(source[21][3]).startswith("TOTAL SALDO")
            or str(source[2180][3]).strip() != "MUTASI"):
        raise ValueError("June source layout changed")
    opening = {account(r[3].split("(")[-1].split(")")[0]): money(r[4]) for r in source[5:21]}
    closing = {120 if r[4] == "BTN" else account(r[4]): money(r[6]) for r in source[2193:2209]}
    if set(opening) != set(ACCOUNTS) or set(closing) != set(ACCOUNTS):
        raise ValueError("June bank controls changed")

    details = set()
    for receiver, (header, end, sender, recipient, amount) in TOPUPS.items():
        header_row = source[header - 1]
        receipt = source[receiver - 1]
        if (account(header_row[3]) != sender or abs((header_row[0] - receipt[0]).days) > 1
                or money(header_row[4]) or money(header_row[5])
                or account(receipt[3]) != recipient or money(receipt[4]) != amount
                or money(receipt[5])
                or sum(money(r[5]) - money(r[4]) for r in source[header:end]) != amount):
            raise ValueError(f"June petty cash block changed: {header}/{receiver}")
        details.update(range(header + 1, end + 1))

    movements = {}
    for number, row in enumerate(source[23:2180], 24):
        stamp, _, receipt, memo, debit, credit, _ = row
        debit, credit = money(debit), money(credit)
        if number in details or not (debit or credit):
            continue
        keys = {key for key in (account(receipt), account(memo)) if key is not None}
        if (len(keys) != 1 or not isinstance(stamp, datetime) or not START <= stamp.date() <= END
                or min(debit, credit) < 0 or bool(debit) == bool(credit)):
            raise ValueError(f"Invalid June movement at row {number}")
        movements[number] = (number, stamp.date(), str(memo or ""), keys.pop(), debit, credit)

    paired = {}
    consumed = set()
    transfer_rows = [number for pair in PAIRS for number in pair]
    if len(transfer_rows) != len(set(transfer_rows)):
        raise ValueError("Transfer rows are used more than once")
    for outgoing, incoming in PAIRS:
        a, b = movements[outgoing], movements[incoming]
        if (abs((b[1] - a[1]).days) > 1 or a[3] == b[3] or a[4] or b[5] or a[5] != b[4]):
            raise ValueError(f"June transfer changed: {outgoing}/{incoming}")
        paired[incoming] = (outgoing, a[3])
        consumed.add(outgoing)
    for incoming, (header, _, sender, _, _) in TOPUPS.items():
        paired[incoming] = (header, sender)

    journals = []
    net = Counter()
    for number, stamp, memo, bank, debit, credit in movements.values():
        if number in consumed:
            continue
        net[bank] += debit - credit
        sender = None
        if number in paired:
            sender, sender_bank = paired[number]
            code = f"100-110-{sender_bank}"
            net[sender_bank] -= debit
        else:
            code = COUNTERPARTS.get(number) or counterpart(memo, debit, credit)
            if debit and re.search(r"TERIMA (?:TAG(?:IHAN)?|BAYAR)\b", memo, re.I):
                code = "100-200-101"
        if code == f"100-110-{bank}":
            raise ValueError(f"Self-posting counterpart at row {number}")
        journals.append((number, stamp, memo, f"100-110-{bank}", debit, credit, code, sender))
    control = {
        f"100-110-{key}": {"opening": opening[key], "net_seed": net[key],
                          "workbook_closing": closing[key],
                          "workbook_minus_seed_closing": closing[key] - opening[key] - net[key]}
        for key in sorted(opening)
    }
    return journals, control


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--xlsx", type=Path, help="Use a local XLSX export instead of Google Sheets")
    parser.add_argument("--source-only", action="store_true")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--expected-plan")
    args = parser.parse_args()
    if args.source_only and args.apply:
        parser.error("--source-only and --apply are mutually exclusive")

    if args.xlsx is None:
        with TemporaryDirectory(prefix="kas-harian-june-") as temp:
            workbook = Path(temp) / "kas-harian.xlsx"
            with urlopen(URL, timeout=60) as response:
                workbook.write_bytes(response.read())
            source = load_source(workbook, TAB)
            may = load_source(workbook, MAY_TAB)
    else:
        source = load_source(args.xlsx, TAB)
        may = load_source(args.xlsx, MAY_TAB)
    drafts, control = prepare(source)
    prior = {
        f"100-110-{120 if row[4] == 'BTN' else account(row[4])}": money(row[6])
        for row in may[2327:2343]
    }
    if set(prior) != set(control):
        raise ValueError("May closing accounts changed")
    opening_differences = {
        code: item["opening"] - prior[code]
        for code, item in control.items() if item["opening"] != prior[code]
    }
    closing_differences = {
        code: item["workbook_minus_seed_closing"]
        for code, item in control.items() if item["workbook_minus_seed_closing"]
    }
    print(json.dumps({
        "drafts": len(drafts),
        "transfer_journals": sum(row[7] is not None for row in drafts),
        "opening_differences": opening_differences,
        "closing_differences": closing_differences,
        "mapped_counterparts": Counter(row[6] for row in drafts),
    }, indent=2, default=str))
    if opening_differences or closing_differences:
        parser.error("June bank controls do not reconcile")
    if not args.source_only:
        run_db(args, drafts, control, source, start=START, end=END, tab=TAB, prefix=PREFIX,
               fees={}, splits={}, location_overrides=LOCATIONS, supporting_details={})


if __name__ == "__main__":
    main()
