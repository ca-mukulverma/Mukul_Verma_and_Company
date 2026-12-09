"""Double-entry guard for bank lines (MV, 28-Nov-2026: 'bank entries already in the books were entered again').

Before any bank line is posted - and right after a statement is imported - the Desk reads Tally's entries on that
bank ledger and pairs each statement line with an entry of the same amount, same direction (money in / out), within
a few days (Settings 'Bank Double-Entry Days', 4). A paired line is marked IN TALLY and is never posted again.

Pairing is one-to-one: two Rs 500 charges on the statement and one in Tally -> one line is IN TALLY, the other
stays to do. Lines the Desk itself posted claim their own Tally entries first, so they are not counted twice.
The ledger Tally used is learnt into the bank memory (the statement's narration -> that ledger).
"""
from __future__ import annotations

import collections
import datetime as dt
import re


def _d(s: str) -> dt.date | None:
    s = (s or "").strip()
    if len(s) == 8 and s.isdigit():
        return dt.date(int(s[:4]), int(s[4:6]), int(s[6:8]))
    try:
        return dt.date.fromisoformat(s[:10])
    except ValueError:
        return None


def tally_entries(tables: dict, bank_ledger: str) -> list[dict]:
    """Every Tally voucher that touches the bank ledger: date, signed amount (+ money in / - money out), the other
    ledger(s), voucher type and number, narration."""
    lines = collections.defaultdict(list)
    for le in tables.get("LedgerEntries", []):
        lines[le["VCH_KEY"]].append(le)
    out = []
    for v in tables.get("Vouchers", []):
        if v.get("ISCANCELLED") == "Yes" or v.get("ISOPTIONAL") == "Yes":
            continue
        ls = lines.get(v["VCH_KEY"], [])
        bank = [le for le in ls if (le.get("LEDGERNAME") or "").strip() == bank_ledger]
        if not bank:
            continue
        others = [le for le in ls if (le.get("LEDGERNAME") or "").strip() != bank_ledger]
        d = _d(v.get("DATE", ""))
        for le in bank:            # a voucher can hit the bank twice (rare): each line is one bank movement
            amt = round(float(le.get("DR") or 0) - float(le.get("CR") or 0), 2)
            if not amt or not d:
                continue
            main = max(others, key=lambda o: abs(float(o.get("DR") or 0) - float(o.get("CR") or 0))) if others else {}
            out.append({"key": f"{v['VCH_KEY']}#{le.get('LINE', '')}", "date": d, "amount": amt,
                        "vch_type": v.get("VOUCHERTYPENAME", ""), "number": v.get("VOUCHERNUMBER", ""),
                        "narration": v.get("NARRATION") or "", "ledger": (main.get("LEDGERNAME") or "").strip(),
                        "ledgers": [(o.get("LEDGERNAME") or "").strip() for o in others]})
    return out


def _signed(line: dict) -> float:
    return round((line.get("credit") or 0) - (line.get("debit") or 0), 2)


def _ref_hit(line: dict, e: dict) -> bool:
    ref = re.sub(r"\D", "", str(line.get("ref") or ""))
    if len(ref) >= 5 and ref in re.sub(r"\D", "", e["narration"] + " " + e["number"]):
        return True
    return False


def pair(lines: list[dict], entries: list[dict], days: int = 4) -> dict[int, dict]:
    """{line id: Tally entry}. One-to-one; the nearest date wins, a reference number seen in the Tally narration
    wins over the date. Lines already POSTED by the Desk (or already paired) claim entries first."""
    used: set[str] = set()
    out: dict[int, dict] = {}

    def best(line):
        d = _d(str(line.get("date") or ""))
        if not d:
            return None
        amt = _signed(line)
        cands = [e for e in entries if e["key"] not in used and abs(e["amount"] - amt) < 0.01
                 and abs((e["date"] - d).days) <= days]
        if not cands:
            return None
        return min(cands, key=lambda e: (not _ref_hit(line, e), abs((e["date"] - d).days), e["key"]))
    # 1) lines that are in Tally for sure: posted from the Desk, or paired before
    for ln in sorted(lines, key=lambda l: (l.get("status") not in ("POSTED", "IN_TALLY"), l.get("date") or "", l["id"])):
        if ln.get("status") not in ("POSTED", "IN_TALLY"):
            continue
        e = best(ln)
        if e:
            used.add(e["key"])
    # 2) open lines
    for ln in sorted(lines, key=lambda l: (l.get("date") or "", l["id"])):
        if ln.get("status") in ("POSTED", "IN_TALLY", "IGNORED"):
            continue
        e = best(ln)
        if e:
            used.add(e["key"])
            out[ln["id"]] = e
    return out


def describe(e: dict) -> str:
    led = e["ledger"] + (f" (+{len(e['ledgers']) - 1} more)" if len(e["ledgers"]) > 1 else "")
    return f"Already in Tally: {e['vch_type']} {e['number']} dt {e['date']:%d-%m-%Y} -> {led}".strip()
