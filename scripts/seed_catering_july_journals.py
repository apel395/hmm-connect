"""Preflight and seed July Catering drafts only when source controls pass."""
import argparse
from collections import Counter
from datetime import date, datetime
import json
from pathlib import Path
import re

from seed_catering_january_journals import (
    ACCOUNTS, account, load_source, money, run_db, location_matches,
)
from seed_catering_march_journals import counterpart

TAB = "KAS HARIAN JULI"
PREFIX = "KH-CATERING-2026-07-"
START, END = date(2026, 7, 1), date(2026, 7, 31)
TOPUPS = {
    428: (100, 378, 102, 118, 80000000),
    1088: (740, 940, 102, 118, 80000000),
    1101: (953, 1065, 116, 119, 50000000),
    1631: (1295, 1580, 102, 118, 80000000),
    1843: (1689, 1831, 116, 117, 20000000),
    2177: (1950, 2158, 102, 118, 80000000),
}
PAIRS = (
    (26,35), (27,38), (61,62), (379,408), (380,409),
    (554,557), (555,556), (640,618), (641,619), (642,620),
    (739,1067), (952,941), (1117,1102), (1214,1221), (1216,1220),
    (1293,1602), (1604,1294), (1611,1277), (1640,1661),
    (1679,1687), (1688,1683), (1849,1851), (1874,1875),
    (2196,2223), (2198,2202), (2199,2224), (2228,2234),
    (2263,2348), (2269,2303), (2273,2292),
)
# This is a candidate, not an approved pair: July 3 versus July 30.
UNVERIFIED_PAIR = (2265, 417)
LOCATION_NAMES = (
    "Batam", "Pekanbaru", "Duri", "Zamped", "Rumin", "Kalimantan", "Lipet",
    "Sanga Sanga", "PHM", "DOBS", "PRCC", "Gemsmart Duri", "Hulu Cafe",
)


def bank(value):
    text = str(value or "").strip()
    if re.match(r"^MANDIRI[ ,.-]*108[ ,.-]*0*[ ,.-]*0*[ ,.-]*2521210(?!\d)", text, re.I):
        return 124
    if text.upper().startswith("KB BANK"):
        return 105
    return account(text)


def prepare(source, previous):
    if (source[4][3:7] != ("KETERANGAN", "DEBET", "KREDIT", "SALDO")
            or not str(source[22][3]).startswith("TOTAL SALDO")
            or str(source[2351][3]).strip() != "MUTASI"):
        raise ValueError("July layout changed. Review row references before applying.")
    opening = {bank(r[3].split("(")[-1].split(")")[0]): money(r[4]) for r in source[5:22]}
    closing = {bank(r[4]): money(r[6]) for r in source[2364:2381]}
    expected = set(ACCOUNTS) | {124}
    if set(opening) != expected or set(closing) != expected:
        raise ValueError("July bank control account set changed")
    prior = {bank(r[4]): money(r[6]) for r in previous[2193:2209]}
    if set(prior) != set(ACCOUNTS):
        raise ValueError("June closing account set changed")
    prior[124] = money(0)
    differences = {f"100-110-{k}": opening[k] - prior[k] for k in expected if opening[k] != prior[k]}
    blockers, details, net = [], set(), Counter()
    for incoming, (header, end, sender, recipient, amount) in TOPUPS.items():
        a, b = source[header - 1], source[incoming - 1]
        total = sum(money(r[5]) - money(r[4]) for r in source[header:end])
        if (bank(a[3]) != sender or bank(b[3]) != recipient
                or money(a[4]) or money(a[5]) or money(b[4]) != amount
                or money(b[5]) or total != amount or a[0] != b[0]):
            raise ValueError(f"Petty cash source block changed: {header}/{incoming}")
        details.update(range(header + 1, end + 1))
        net[sender] -= total
    movements = {}
    assumptions = []
    for number, row in enumerate(source[23:2351], 24):
        stamp, _, receipt, memo, debit, credit, _ = row
        debit, credit = money(debit), money(credit)
        if number in details or not (debit or credit):
            continue
        keys = {k for k in (bank(receipt), bank(memo)) if k is not None}
        key = next(iter(keys)) if len(keys) == 1 else None
        if min(debit, credit) < 0 or bool(debit) == bool(credit):
            raise ValueError(f"Invalid July monetary cells at row {number}")
        if key is None:
            blockers.append({"row": number, "date": stamp, "amount": debit or credit,
                             "issue": "Bank or description missing or ambiguous", "description": memo})
            # These are reconciliation-only hypotheses, never seed mappings.
            hypothesis = {1682: (102,2500), 1845: (118,10000000)}.get(number)
            if not keys and hypothesis and credit == hypothesis[1] and not debit:
                key = hypothesis[0]
                assumptions.append({"row":number, "bank_for_reconciliation_only":f"100-110-{key}"})
        if key is not None:
            net[key] += debit - credit
        if not isinstance(stamp, datetime) or not START <= stamp.date() <= END:
            blockers.append({"row": number, "amount": debit or credit, "issue": "Missing or invalid transaction date"})
            continue
        if key is not None and len(keys) == 1:
            movements[number] = (number, stamp.date(), str(memo or ""), key, debit, credit)

    control = {
        f"100-110-{key}": {"opening": opening[key], "net_seed": net[key],
            "workbook_closing": closing[key],
            "workbook_minus_seed_closing": closing[key]-opening[key]-net[key]}
        for key in sorted(expected)
    }
    # Matching nominal amounts alone cannot justify a 27-day transfer pair.
    a, b = (source[n-1] for n in UNVERIFIED_PAIR)
    confirmed = (isinstance(a[0], datetime) and isinstance(b[0], datetime)
        and a[0] == b[0] and bank(a[3]) == 102 and bank(b[3]) == 104
        and money(a[5]) == money(b[4]) == 200000000
        and not money(a[4]) and not money(b[5])
        and re.search(r"BSI|700[ .,-]*372[ .,-]*4667", str(a[3]), re.I))
    pairs = PAIRS + ((UNVERIFIED_PAIR,) if confirmed else ())
    if not confirmed:
        blockers.append({"rows": list(UNVERIFIED_PAIR), "amount": "200000000.00",
            "dates": [a[0], b[0]], "issue": "Transfer destination/date not verified. Equal amount is insufficient."})
    # KB Bank shows a receipt, but the possible matching payment names Mona.
    a, b = source[2258], source[2293]
    if (re.search(r"KB BANK|BUKOPIN|100[ .,-]*3488221",str(a[3]),re.I)
            and a[0] == b[0] and bank(a[3]) == 102 and bank(b[3]) == 105
            and money(a[5]) == money(b[4]) == 1000000
            and not money(a[4]) and not money(b[5])):
        pairs += ((2259,2294),)
    else:
        blockers.append({"rows":[2259,2294], "amount":"1000000.00",
            "issue":"KB Bank receipt has no verified outgoing pair. Possible sender names Mona."})
    if not re.search(r"ADM(?:IN)?",str(source[2265][3]),re.I):
        blockers.append({"row":2266, "amount":"2500.00",
            "issue":"Memo says transfer to BSI. Verify whether this is a bank fee."})
    paired, consumed = {}, set()
    used = [n for pair in pairs for n in pair] + list(TOPUPS)
    if len(used) != len(set(used)):
        raise ValueError("A transfer source row is reused")
    for outgoing, incoming in pairs:
        if outgoing not in movements or incoming not in movements:
            blockers.append({"rows":[outgoing,incoming], "issue":"Transfer member is invalid"})
            continue
        a, b = movements[outgoing], movements[incoming]
        if (abs((a[1]-b[1]).days) > 2 or a[3] == b[3]
                or a[4] or b[5] or a[5] != b[4]):
            raise ValueError(f"July transfer source changed: {outgoing}/{incoming}")
        paired[incoming] = (outgoing, a[3])
        consumed.add(outgoing)
    for incoming, (header, _, sender, _, _) in TOPUPS.items():
        paired[incoming] = (header, sender)

    drafts, locations = [], {}
    for number, stamp, memo, key, debit, credit in movements.values():
        if number in consumed:
            continue
        sender = None
        if number in paired:
            sender, sender_bank = paired[number]
            code = f"100-110-{sender_bank}"
        else:
            code = counterpart(memo, debit, credit)
            if debit and re.search(r"TERIMA (?:TAG(?:IHAN)?|BAYAR|PERTAMINA)\b", memo, re.I):
                code = "100-200-101"
            if number == 1134 and not debit and credit == 950000:
                code = "100-210-999"  # Outgoing petty cash funding, not an expense.
        if not code or code == f"100-110-{key}":
            blockers.append({"row":number, "issue":"Counterpart missing or self-posting"})
        drafts.append((number, stamp, memo, f"100-110-{key}", debit, credit, code, sender))
        if len(location_matches(memo, LOCATION_NAMES)) > 1:
            locations[number] = "Pekanbaru"
    report = {"ready_to_apply": not blockers and not differences
                  and not any(r["workbook_minus_seed_closing"] for r in control.values()),
              "tab": TAB, "opening_differences": differences, "blockers": blockers,
              "reconciliation_assumptions_not_seeded": assumptions,
              "supporting_detail_rows_excluded": len(details),
              "candidate_drafts_not_final":len(drafts),
              "shared_location_fallback_rows": locations, "bank_control":control}
    if report["ready_to_apply"]:
        # Reconcile the actual generated journal lines, including bank counterparts.
        actual = Counter()
        for _, _, _, coa, debit, credit, contra, _ in drafts:
            actual[coa] += debit-credit
            if contra in control:
                actual[contra] += credit-debit
        if any(actual[coa] != item["net_seed"] for coa,item in control.items()):
            raise ValueError("Generated journal bank lines differ from source movements")
    return drafts, control, report, locations


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--xlsx", type=Path)
    parser.add_argument("--source-only", action="store_true")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--expected-plan")
    args = parser.parse_args()
    if args.source_only and args.apply:
        parser.error("--source-only and --apply are mutually exclusive")
    # Download exactly once so both tabs come from the same workbook snapshot.
    from tempfile import TemporaryDirectory
    from urllib.request import urlopen
    from seed_catering_january_journals import URL
    with TemporaryDirectory(prefix="kas-harian-july-") as temp:
        path = args.xlsx or Path(temp)/"kas-harian.xlsx"
        if args.xlsx is None:
            with urlopen(URL, timeout=60) as response:
                path.write_bytes(response.read())
        source = load_source(path,TAB)
        previous = load_source(path,"DONE KAS HARIAN JUNI")
    drafts, control, report, locations = prepare(source, previous)
    print(json.dumps(report,indent=2,default=str))
    if not report["ready_to_apply"]:
        parser.exit(2,"July source controls are blocked. No database writes.\n")
    if not args.source_only:
        run_db(args,drafts,control,source,start=START,end=END,tab=TAB,prefix=PREFIX,
               fees={},splits={},location_overrides=locations,supporting_details={})


if __name__ == "__main__":
    main()
