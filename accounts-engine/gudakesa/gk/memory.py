"""Bank memory: what the Desk has learnt about bank lines (docs/AUTOMATION_PLAN.md §4-D). No AI - counts only.

Where the memory comes from:
  * TALLY-LEDGER  - every ledger used against a bank in Tally's history (2 years): its name, how often, in or out.
                    A new narration that contains that name gets that ledger.
  * TALLY-NARR    - the narration typed on those Tally vouchers, cleaned to the party part.
  * DESK          - every line posted from the Desk: the bank statement's own narration, cleaned. Learnt
                    automatically on Post, so no keyword rule has to be made by hand.
  * SUSPENSE      - the client's answer for an unknown line, once cleared.

Order of suggestions (services.suggest_bank):
  customer's open bill matches (exists) > memory seen often (green) > keyword rule > memory seen once or twice
  (yellow) > name / amount guess > nothing.
"""
from __future__ import annotations

import collections
import datetime as dt
import re

from .db import DB

# words that are transaction codes, bank names or noise in a statement narration
NOISE = {
    "UPI", "NEFT", "IMPS", "RTGS", "ACH", "NACH", "ECS", "CR", "DR", "TRF", "TRANSFER", "TO", "BY", "FROM", "INB",
    "MB", "IB", "CMS", "FT", "IFT", "INF", "INFT", "BIL", "BILLPAY", "ONL", "NET", "NETBANKING", "MOBILE", "PAYMENT",
    "PAY", "PAID", "RECEIVED", "REF", "REFNO", "TXN", "UTR", "CHQ", "CHEQUE", "CLG", "CLEARING", "DEP", "DEPOSIT",
    "WDL", "WITHDRAWAL", "CREDIT", "DEBIT", "AC", "A/C", "ACCOUNT", "SENT", "USING", "VIA", "FOR", "INR", "RS",
    "HDFC", "HDFCBANK", "ICICI", "ICICIBANK", "SBI", "SBIN", "AXIS", "UTIB", "IDFC", "IDFB", "IDFCFIRST", "KOTAK",
    "KKBK", "YES", "YESB", "INDUSIND", "INDB", "BANK", "LTD", "LIMITED", "PVT", "PRIVATE", "OK", "NA", "OTHERS",
    "GUDAKESA", "TECHNOLOGIES", "TECHNOLOGIE", "TECHNOLOG", "TECH", "MR", "MRS", "MS", "M/S", "THE", "AND", "OF",
    "INSTA", "QR", "P2A", "P2M", "COLLECT", "REQUEST", "ATTN",
}
# narrations with no party: one key per kind
KINDS = [
    (r"\b(CHRG|CHRGS|CHARGES?|SMS ?ALERT|AMC|DEBIT CARD FEE|CARD FEE|SERVICE CHARGE|MIN BAL|PENAL)\b", "BANK CHARGES"),
    (r"\bGST\b.*\b(CHRG|CHARGES?)\b|\b(CGST|SGST|IGST)\b.*\bCHRG", "GST ON BANK CHARGES"),
    (r"\b(INT\.? ?PD|INT\.? ?CR|INTEREST|INT ON|SB INT|FD INT)\b", "INTEREST"),
    (r"\b(ATM|CASH ?WDL|CASH WITHDRAWAL|SELF)\b", "CASH WITHDRAWAL"),
    (r"\b(CASH DEP|CASH DEPOSIT|BY CASH)\b", "CASH DEPOSIT"),
    (r"\b(TDS|TAX DEDUCTED)\b", "TDS"),
    (r"\bGST ?(PMT|PAYMENT|CHALLAN)|\bCBDT\b|\bOLTAS\b|\bTIN ?NSDL\b|\bINCOME ?TAX\b", "TAX PAYMENT"),
    (r"\b(EPFO|EPF|PROVIDENT FUND)\b", "PF PAYMENT"),
    (r"\b(ESIC)\b", "ESIC PAYMENT"),
]


def _words(text: str) -> list[str]:
    return [w for w in re.split(r"[^A-Za-z0-9@&./]+", text.upper()) if w]


def clean(narration: str) -> str:
    """The party part of a statement narration, e.g.
    'UPI/534512345678/ACKO GENERAL/acko@hdfc/Payment' -> 'ACKO GENERAL'
    'NEFT CR-HDFC0000001-MICROGENESIS TECHSOFT PVT LTD-GUDAKESA TECH-N123' -> 'MICROGENESIS TECHSOFT'
    'Chrg: SMS alerts Qtr' -> 'BANK CHARGES'."""
    up = (narration or "").upper()
    for rx, kind in KINDS:
        if re.search(rx, up):
            # a person's / company's name beats the kind ('NEFT CR-ACME-INTEREST ON FD' is rare): only for no-name
            break
    else:
        kind = ""
    chunks = re.split(r"[/\-|:;,_]+|\s{2,}", up)
    best = ""
    for ch in chunks:
        ws = [w for w in _words(ch) if "@" not in w and not re.search(r"\d", w) and w not in NOISE
              and len(w.strip(".&")) >= 2]
        if not ws:
            continue
        cand = " ".join(ws)
        if len(re.sub(r"[^A-Z]", "", cand)) >= 3:
            best = cand
            break
    if kind and (not best or len(best) <= 3 or best in ("SMS ALERTS", "SMS", "ALERTS")):
        return kind
    if kind and kind in ("BANK CHARGES", "GST ON BANK CHARGES", "INTEREST") and not re.search(
            r"\b(UPI|NEFT|IMPS|RTGS)\b", up):
        return kind
    return best[:60] or kind


def squash(t: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", (t or "").upper())


VPA = re.compile(r"\b([a-z0-9][a-z0-9.\-_]{2,})@([a-z][a-z0-9]{1,15})\b", re.I)
MASKED_AC = re.compile(r"\b(?:[X*]{2,}|A/?C\s*(?:NO\.?)?\s*[X*]*)(\d{4,6})\b", re.I)


def extra_keys(narration: str) -> list[str]:
    """Stable ids in a narration besides the name (1.4.0): the UPI id ('VPA:acko@hdfc') and a masked account number
    ('AC:1234'). The same payee keeps them even when the bank spells the name differently."""
    n = narration or ""
    keys = [f"VPA:{a.lower()}@{b.lower()}" for a, b in VPA.findall(n)]
    keys += [f"AC:{m[-4:]}" for m in MASKED_AC.findall(n)]
    return list(dict.fromkeys(keys))


def tokens(t: str) -> set[str]:
    return {w for w in re.split(r"[^A-Z0-9]+", (t or "").upper()) if len(w) >= 3 and w not in NOISE
            and not w.isdigit()}


def direction_of(line: dict) -> str:
    return "IN" if (line.get("credit") or 0) > 0 else "OUT"


# ------------------------------------------------------------------ learning
def learn(db: DB, key: str, direction: str, ledger: str, vch_type: str = "", source: str = "DESK", n: int = 1,
          when: str | None = None) -> None:
    if not key or not ledger:
        return
    db.x("INSERT INTO bank_memory(key, direction, ledger, vch_type, count, last_used, source) VALUES(?,?,?,?,?,?,?) "
         "ON CONFLICT(key, direction, ledger) DO UPDATE SET count=count+excluded.count, "
         "last_used=MAX(COALESCE(last_used,''), excluded.last_used), vch_type=COALESCE(excluded.vch_type, vch_type)",
         (key, direction, ledger, vch_type or None, n, when or dt.date.today().isoformat(), source))


def learn_line(db: DB, line: dict, ledger: str | None = None, source: str = "DESK", n: int = 1) -> str:
    """Called after a bank line is posted, found already in Tally, or a suspense item cleared. Learns the name part
    and the UPI id / masked account (1.4.0). When staff changed what the Desk suggested, the new ledger counts double
    and the wrong one loses a count, so the memory corrects itself. Returns the name key learnt."""
    narr = line.get("narration") or ""
    key = clean(narr)
    led = ledger or line.get("ledger") or ""
    d = direction_of(line)
    when = (str(line.get("date") or ""))[:10] or None
    wrong = (line.get("suggested_ledger") or "").strip()
    if wrong and led and wrong != led:
        n = max(n, 2)
        for k in [key] + extra_keys(narr):
            db.x("UPDATE bank_memory SET count=count-1 WHERE key=? AND direction=? AND ledger=?", (k, d, wrong))
        db.x("DELETE FROM bank_memory WHERE count<=0")
    for k in [key] + extra_keys(narr):
        learn(db, k, d, led, line.get("vch_type") or "", source, n=n, when=when)
    return key


def forget(db: DB, key: str, direction: str, ledger: str) -> None:
    db.x("DELETE FROM bank_memory WHERE key=? AND direction=? AND ledger=?", (key, direction, ledger))
    db.log("MEMORY", f"forgot {key} ({direction}) -> {ledger}")


def correct(db: DB, key: str, direction: str, old_ledger: str, new_ledger: str) -> None:
    r = db.one("SELECT * FROM bank_memory WHERE key=? AND direction=? AND ledger=?", (key, direction, old_ledger))
    if not r:
        return
    forget(db, key, direction, old_ledger)
    learn(db, key, direction, new_ledger, r.get("vch_type") or "", "CORRECTED", r["count"] or 1)
    db.log("MEMORY", f"corrected {key} ({direction}): {old_ledger} -> {new_ledger}")


def fill_from_tally(db: DB, tables: dict, bank_ledgers: set[str]) -> dict:
    """Learn from Tally's bank vouchers (tables from Tally.vouchers()). Re-running replaces the TALLY part."""
    lines = collections.defaultdict(list)
    for le in tables.get("LedgerEntries", []):
        lines[le["VCH_KEY"]].append(le)
    seen_led: dict[tuple[str, str], list] = collections.defaultdict(lambda: [0, "", ""])
    narr: dict[tuple[str, str, str], list] = collections.defaultdict(lambda: [0, "", ""])
    n_v = 0
    for v in tables.get("Vouchers", []):
        ls = lines.get(v["VCH_KEY"], [])
        bank = [le for le in ls if le.get("LEDGERNAME") in bank_ledgers]
        if not bank:
            continue
        others = [le for le in ls if le.get("LEDGERNAME") not in bank_ledgers]
        if not others:
            continue                                       # contra between two banks: nothing to learn
        n_v += 1
        money_in = sum(float(le.get("DR") or 0) - float(le.get("CR") or 0) for le in bank) > 0
        d = "IN" if money_in else "OUT"
        main = max(others, key=lambda le: abs(float(le.get("DR") or 0) - float(le.get("CR") or 0)))
        led = main.get("LEDGERNAME", "")
        vt = v.get("VOUCHERTYPENAME", "")
        date = v.get("DATE", "")
        date = f"{date[:4]}-{date[4:6]}-{date[6:8]}" if len(date) == 8 else ""
        s = seen_led[(led, d)]
        s[0] += 1
        s[1], s[2] = vt, max(s[2], date)
        k = clean(v.get("NARRATION") or "")
        if k and squash(k) != squash(led):
            t = narr[(k, d, led)]
            t[0] += 1
            t[1], t[2] = vt, max(t[2], date)
    with db.tx():
        db.x("DELETE FROM bank_memory WHERE source IN ('TALLY-LEDGER','TALLY-NARR')")
        for (led, d), (n, vt, last) in seen_led.items():
            learn(db, "LEDGER:" + led, d, led, vt, "TALLY-LEDGER", n, last)
        for (k, d, led), (n, vt, last) in narr.items():
            learn(db, k, d, led, vt, "TALLY-NARR", n, last)
    db.set_setting("_memory_filled", dt.datetime.now().isoformat(timespec="minutes"))
    msg = {"vouchers": n_v, "ledgers": len(seen_led), "narrations": len(narr)}
    db.log("MEMORY", f"filled from Tally: {msg}")
    return msg


def fill_from_desk(db: DB) -> int:
    """Learn from every bank line already posted from the Desk (first start of 1.3.0)."""
    n = 0
    with db.tx():
        db.x("DELETE FROM bank_memory WHERE source='DESK'")
        for ln in db.q("SELECT * FROM bank_lines WHERE status='POSTED' AND COALESCE(ledger,'')<>''"):
            learn_line(db, {**ln, "suggested_ledger": None})
            n += 1
    return n


# ------------------------------------------------------------------ suggesting
def suggest(db: DB, line: dict, rows: list[dict] | None = None) -> dict | None:
    """{ledger, vch_type, confidence 'High'|'Medium', note, count} or None.
    High = seen 3+ times and 80 % of the time with the same ledger."""
    d = direction_of(line)
    narr = line.get("narration") or ""
    key = clean(narr)
    rows = [r for r in rows if r["direction"] == d] if rows is not None else \
        db.q("SELECT * FROM bank_memory WHERE direction=?", (d,))
    sq = squash(narr)
    ids = set(extra_keys(narr))
    exact = [r for r in rows if key and r["key"] == key and not r["key"].startswith("LEDGER:")]
    exact += [{**r, "count": (r["count"] or 0) * 2} for r in rows if r["key"] in ids]     # UPI id / account: strong
    words = tokens(narr)
    hits = []
    for r in rows:
        if r["key"].startswith("LEDGER:"):
            from .bank import name_keys
            ks = [k for k in name_keys(r["ledger"]) if k in sq]
            if ks:
                hits.append((max(len(k) for k in ks), r))
        elif r["key"].startswith(("VPA:", "AC:")) or r["key"] == key:
            continue
        elif len(squash(r["key"])) >= 5 and squash(r["key"]) in sq:
            hits.append((len(squash(r["key"])), r))
        else:                         # same words in another order / with extra words ('KUMAR RAMESH' = 'RAMESH KUMAR')
            kw = tokens(r["key"])
            if len(kw) >= 2 and len(kw & words) / len(kw) >= 0.75:
                hits.append((sum(len(w) for w in kw & words), r))
    if hits:
        top = max(h[0] for h in hits)
        hits = [r for ln_, r in hits if ln_ == top]
    if exact:
        how = "same UPI id / account" if any(r["key"] in ids for r in exact) else f"'{key}'"
        hits = [r for r in hits if r["ledger"] in {e["ledger"] for e in exact}]   # same ledger: counts add up
    else:
        how = "name in narration"
    exact = exact + hits
    if not exact:
        return None
    by_led: dict[str, dict] = {}
    for r in exact:
        b = by_led.setdefault(r["ledger"], {"count": 0, "vch_type": r.get("vch_type")})
        b["count"] += r["count"] or 0
    total = sum(b["count"] for b in by_led.values())
    led, b = max(by_led.items(), key=lambda kv: kv[1]["count"])
    share = b["count"] / total if total else 0
    conf = "High" if b["count"] >= 3 and share >= 0.8 else "Medium"
    vt = b.get("vch_type") or ("Receipt" if d == "IN" else "Payment")
    if vt not in ("Receipt", "Payment", "Contra", "Journal"):
        vt = "Receipt" if d == "IN" else "Payment"
    others = "" if len(by_led) == 1 else f" (also {len(by_led) - 1} other ledger(s))"
    return {"ledger": led, "vch_type": vt, "confidence": conf, "count": b["count"],
            "note": f"seen {b['count']} time(s): {how} -> {led}{others}"}


def listing(db: DB) -> list[dict]:
    return db.q("SELECT key, direction, ledger, vch_type, count, last_used, source FROM bank_memory "
                "ORDER BY source='TALLY-LEDGER', count DESC, key")


# ------------------------------------------------------------------ honest test
def replay(db: DB, statement: list[dict], tables: dict, bank_ledger: str) -> dict:
    """Compare what the Desk would suggest for a statement with what was really posted in Tally.
    statement = rows from bank.read_statement; tables = Tally.vouchers() for the same dates.
    Returns {right, wrong, unknown, unmatched, rows:[...]}. The memory is NOT changed."""
    from . import services as S
    lines = collections.defaultdict(list)
    for le in tables.get("LedgerEntries", []):
        lines[le["VCH_KEY"]].append(le)
    posted = []                                   # (date, amount signed into bank, ledger)
    for v in tables.get("Vouchers", []):
        ls = lines.get(v["VCH_KEY"], [])
        bank = [le for le in ls if le.get("LEDGERNAME") == bank_ledger]
        others = [le for le in ls if le.get("LEDGERNAME") != bank_ledger]
        if not bank or not others:
            continue
        amt = round(sum(float(le.get("DR") or 0) - float(le.get("CR") or 0) for le in bank), 2)
        main = max(others, key=lambda le: abs(float(le.get("DR") or 0) - float(le.get("CR") or 0)))
        d = v.get("DATE", "")
        posted.append({"date": dt.date(int(d[:4]), int(d[4:6]), int(d[6:8])) if len(d) == 8 else None,
                       "amount": amt, "ledger": main.get("LEDGERNAME", ""), "used": False})
    rows = db.q("SELECT * FROM bank_memory")
    out = {"right": 0, "wrong": 0, "unknown": 0, "unmatched": 0, "rows": []}
    for r in statement:
        amt = round((r.get("credit") or 0) - (r.get("debit") or 0), 2)
        cand = [p for p in posted if not p["used"] and abs(p["amount"] - amt) < 0.01 and p["date"] and r.get("date")
                and abs((p["date"] - r["date"]).days) <= 3]
        actual = cand[0] if cand else None
        if actual:
            actual["used"] = True
        line = {"narration": r.get("narration"), "credit": r.get("credit") or 0, "debit": r.get("debit") or 0,
                "date": r["date"].isoformat() if r.get("date") else ""}
        sg = S.suggest_line(db, line, memory_rows=rows)
        res = ("UNMATCHED" if not actual else "UNKNOWN" if not sg.get("ledger") else
               "RIGHT" if sg["ledger"] == actual["ledger"] else "WRONG")
        out[{"UNMATCHED": "unmatched", "UNKNOWN": "unknown", "RIGHT": "right", "WRONG": "wrong"}[res]] += 1
        out["rows"].append({**line, "suggested": sg.get("ledger") or "", "actual": actual["ledger"] if actual else "",
                            "confidence": sg.get("confidence") or "", "result": res})
    return out
