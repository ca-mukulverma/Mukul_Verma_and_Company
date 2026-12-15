"""Bank memory: which ledger a bank line goes to, learnt by counting (no AI). Per company.

Learnt from
  TALLY-LEDGER  every ledger used against a bank in the company's Tally (its name is then looked for in narrations)
  TALLY-NARR    the cleaned narration of those Tally vouchers -> that ledger
  DESK          every line posted from the desk (the statement's own narration)
  SUSPENSE      Sourabh's answer for a suspense entry, once cleared
Suspense ledgers are never learnt: 'we did not know' is not a rule.

Ideas taken from Gudakesa Desk's memory (proven): the party part of a narration, UPI ids and masked account numbers
as strong keys, ledger names found inside the narration.
"""
from __future__ import annotations

import collections
import re

NOISE = {
    "UPI", "NEFT", "IMPS", "RTGS", "ACH", "NACH", "ECS", "CR", "DR", "TRF", "TRANSFER", "TO", "BY", "FROM", "INB",
    "MB", "IB", "CMS", "FT", "IFT", "INF", "INFT", "BIL", "BILLPAY", "ONL", "NET", "NETBANKING", "MOBILE", "PAYMENT",
    "PAY", "PAID", "RECEIVED", "REF", "REFNO", "TXN", "UTR", "CHQ", "CHEQUE", "CLG", "CLEARING", "DEP", "DEPOSIT",
    "WDL", "WITHDRAWAL", "CREDIT", "DEBIT", "AC", "A/C", "ACCOUNT", "SENT", "USING", "VIA", "FOR", "INR", "RS",
    "HDFC", "ICICI", "SBI", "SBIN", "AXIS", "UTIB", "IDFC", "KOTAK", "KKBK", "YES", "YESB", "INDUSIND", "INDB", "UCO",
    "UCBA", "CNRB", "CANARA", "UBIN", "UNION", "BARB", "PUNB", "MAHB", "BANK", "LTD", "LIMITED", "PVT", "PRIVATE",
    "OK", "NA", "OTHERS", "MR", "MRS", "MS", "M/S", "THE", "AND", "OF", "INSTA", "QR", "P2A", "P2M", "COLLECT",
    "REQUEST", "MPAY", "MPAYIMPSPTRTR", "MPAYTRTR", "TRTR", "XX", "DIRECT", "INTER", "E", "BANKING", "OTHER", "THAN",
}
KINDS = [
    (r"SERVICE ?CHRG|\b(CHRG|CHRGS|CHARGES?|SMS ?ALERT|AMC|CARD FEE|MIN BAL|PENAL|LEDGER FOLIO|INSPECTION CHRG|"
     r"SC NEFT|IMPS SC|RTGS .* SC)\b|RENEW_CHGS|PENAL_CHARGES", "BANK CHARGES"),
    (r"\b(CGST|SGST|IGST) (FOR|ON)\b", "GST ON BANK CHARGES"),
    (r"INT\.?COLL|INTEREST RUN|INTEREST ON CC|\bINT ON CC\b", "INTEREST ON CC"),
    (r"^\s*I?O FOR \d|\bINT(EREST)? ON (FD|TD|DEPOSIT)\b|\bFD INT\b", "FD INTEREST"),
    (r"TRF TO TCD|TD PAYIN|TD INITIAL PAYIN|FD BOOK", "FD MADE"),
    (r"CLOSURE PROCEEDS|REPAYMENT CREDIT|FD CLOSURE|TD CLOSURE", "FD CLOSED"),
    (r"\b(ATM|CASH ?WDL|CASH WITHDRAWAL|SELF)\b", "CASH WITHDRAWAL"),
    (r"\b(CASH DEP|CASH DEPOSIT|BY CASH)\b", "CASH DEPOSIT"),
    (r"\bGST ?(PMT|PAYMENT|CHALLAN)|\bCBDT\b|\bOLTAS\b|\bINCOME ?TAX\b|\bCPSMS\b", "TAX PAYMENT"),
]
STOP = {"PRIVATE", "LIMITED", "PVT", "LTD", "INDIA", "THE", "AND", "COMPANY", "CO", "LLP", "INC", "SERVICES",
        "SOLUTIONS", "M/S", "OF", "&", "A/C", "AC", "BANK"}
VPA = re.compile(r"\b([a-z0-9][a-z0-9.\-_]{2,})@([a-z][a-z0-9]{1,15})\b", re.I)
MASKED_AC = re.compile(r"(?:[X*]{2,}|A/?C\s*(?:NO\.?)?\s*[X*]*)(\d{4,6})(?!\d)", re.I)


def squash(t: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", (t or "").upper())


def fold(t: str) -> str:
    """Squashed, with doubled letters made single, so 'ISHAAN TRADERS' (ledger) = 'ISHAN TRADERS' (bank)."""
    return re.sub(r"([A-Z])\1+", r"\1", squash(t))


def _word_part(w: str) -> str:
    """'MAHB0002770ISHAN' -> 'ISHAN' (a name glued after a bank code); plain words stay."""
    if re.search(r"\d", w):
        m = re.search(r"([A-Z]{3,})$", w)
        return m.group(1) if m else ""
    return w


def kind_of(narration: str) -> str:
    up = (narration or "").upper()
    for rx, kind in KINDS:
        if re.search(rx, up):
            return kind
    return ""


def clean(narration: str) -> str:
    """The party part of a narration: 'mNEFT...-SHANTI TRADERS-UCBA..' -> 'SHANTI TRADERS'; charges -> kind."""
    up = (narration or "").upper()
    kind = kind_of(up)
    if kind in ("BANK CHARGES", "GST ON BANK CHARGES", "INTEREST ON CC", "FD INTEREST", "FD MADE", "FD CLOSED"):
        return kind
    best = ""
    for ch in re.split(r"[/\-|:;,_]+|\s{2,}", up):
        ws = [_word_part(w) for w in re.split(r"[^A-Z0-9@&.]+", ch) if w and "@" not in w]
        ws = [w for w in ws if w and w not in NOISE and len(w.strip(".&")) >= 2]
        cand = " ".join(ws)
        if len(re.sub(r"[^A-Z]", "", cand)) >= 4:
            best = cand
            break
    return best[:60] or kind


def extra_keys(narration: str) -> list[str]:
    n = narration or ""
    keys = [f"VPA:{a.lower()}@{b.lower()}" for a, b in VPA.findall(n)]
    keys += [f"AC:{m[-4:]}" for m in MASKED_AC.findall(n)]
    return list(dict.fromkeys(keys))


def name_keys(name: str) -> list[str]:
    """Pieces of a ledger name to look for inside a squashed narration (5+ letters)."""
    words = [w for w in re.split(r"[^A-Za-z0-9]+", re.sub(r"\(.*?\)", " ", name or "").upper()) if w]
    core = [w for w in words if w not in STOP and len(w) >= 3]
    keys = []
    if len(core) >= 2:
        keys.append(core[0] + core[1])
    if core and len(core[0]) >= 6:
        keys.append(core[0])
    if len(words) >= 2:
        keys.append(words[0] + words[1])
    return [k for k in dict.fromkeys(keys) if len(k) >= 5]


def tokens(t: str) -> set[str]:
    return {w for w in re.split(r"[^A-Z0-9]+", (t or "").upper()) if len(w) >= 3 and w not in NOISE
            and not w.isdigit()}


def direction_of(line: dict) -> str:
    return "IN" if (line.get("credit") or 0) > 0 else "OUT"


# ------------------------------------------------------------------ learning
def learn(db, company: str, key: str, direction: str, ledger: str, vch_type: str = "", source: str = "DESK",
          n: int = 1, last: str = "") -> None:
    if not key or not ledger:
        return
    db.x("INSERT INTO bank_memory(company,key,direction,ledger,vch_type,count,source,last) VALUES(?,?,?,?,?,?,?,?) "
         "ON CONFLICT(company,key,direction,ledger,source) DO UPDATE SET count=count+excluded.count, "
         "vch_type=excluded.vch_type, last=max(COALESCE(last,''),excluded.last)",
         (company, key, direction, ledger, vch_type, n, source, last))


def learn_line(db, company: str, line: dict, ledger: str, vch_type: str = "", source: str = "DESK") -> None:
    d = direction_of(line)
    narr = line.get("narration") or ""
    date = str(line.get("date") or "")
    k = clean(narr)
    if k:
        learn(db, company, k, d, ledger, vch_type, source, 1, date)
    for ek in extra_keys(narr):
        learn(db, company, ek, d, ledger, vch_type, source, 1, date)


def fill_from_tally(db, company: str, vouchers: list[dict], bank_ledgers: set[str], suspense: set[str]) -> dict:
    """Learn from the company's bank vouchers in Tally. Re-running replaces what was learnt from Tally."""
    seen_led = collections.defaultdict(lambda: [0, "", ""])
    narr = collections.defaultdict(lambda: [0, "", ""])
    n_v = 0
    for v in vouchers:
        bank = [(l, a) for l, a in v["lines"] if l in bank_ledgers]
        others = [(l, a) for l, a in v["lines"] if l not in bank_ledgers and l]
        if not bank or not others:
            continue
        main = max(others, key=lambda la: abs(la[1]))[0]
        if main in suspense:
            continue
        n_v += 1
        money_in = sum(a for _, a in bank) < 0          # bank debited (negative amount in Tally) = money in
        d = "IN" if money_in else "OUT"
        s_ = seen_led[(main, d)]
        s_[0] += 1
        s_[1], s_[2] = v["type"], max(s_[2], v["date"])
        k = clean(v.get("narration") or "")
        if k:                                          # kinds too ('BANK CHARGES' -> ledger BANK CHARGES)
            t = narr[(k, d, main)]
            t[0] += 1
            t[1], t[2] = v["type"], max(t[2], v["date"])
        for ek in extra_keys(v.get("narration") or ""):
            t = narr[(ek, d, main)]
            t[0] += 1
            t[1], t[2] = v["type"], max(t[2], v["date"])
    db.x("DELETE FROM bank_memory WHERE company=? AND source IN ('TALLY-LEDGER','TALLY-NARR')", (company,))
    for (led, d), (n, vt, last) in seen_led.items():
        learn(db, company, "LEDGER:" + led, d, led, vt, "TALLY-LEDGER", n, last)
    for (k, d, led), (n, vt, last) in narr.items():
        learn(db, company, k, d, led, vt, "TALLY-NARR", n, last)
    return {"vouchers": n_v, "ledgers": len(seen_led), "narrations": len(narr)}


# ------------------------------------------------------------------ suggesting
def suggest(db, company: str, line: dict, ledger_names: set[str] | None = None) -> dict | None:
    """{ledger, vch_type, confidence High|Medium, count, note} or None.
    High = seen 3+ times and 80 % of the time with the same ledger, or a UPI id / account number seen before."""
    d = direction_of(line)
    narr = line.get("narration") or ""
    key = clean(narr)
    rows = [dict(r) for r in db.q("SELECT * FROM bank_memory WHERE company=? AND direction=?", (company, d))]
    if ledger_names is not None:
        rows = [r for r in rows if r["ledger"] in ledger_names]     # a ledger deleted in Tally is not suggested
    sq = squash(narr)
    fq = fold(narr)
    ids = set(extra_keys(narr))
    exact = [r for r in rows if key and r["key"] == key and not r["key"].startswith("LEDGER:")]
    strong = [r for r in rows if r["key"] in ids]
    words = tokens(narr)
    hits = []
    for r in rows:
        if r["key"].startswith("LEDGER:"):
            ks = [k for k in name_keys(r["ledger"]) if k in sq or fold(k) in fq]
            if ks:
                hits.append((max(len(k) for k in ks), r))
        elif r["key"].startswith(("VPA:", "AC:")) or r["key"] == key:
            continue
        elif len(squash(r["key"])) >= 6 and (squash(r["key"]) in sq or fold(r["key"]) in fq):
            hits.append((len(squash(r["key"])), r))
        else:
            kw = tokens(r["key"])
            if len(kw) >= 2 and len(kw & words) / len(kw) >= 0.75:
                hits.append((sum(len(w) for w in kw & words), r))
    if hits:
        top = max(h[0] for h in hits)
        hits = [r for n_, r in hits if n_ == top]
    found = exact + [{**r, "count": (r["count"] or 0) * 3} for r in strong]
    if found:
        hits = [r for r in hits if r["ledger"] in {e["ledger"] for e in found}]
    pool = found + hits
    if not pool:
        return None
    by_led: dict[str, dict] = {}
    for r in pool:
        b = by_led.setdefault(r["ledger"], {"count": 0, "vch_type": r.get("vch_type")})
        b["count"] += r["count"] or 0
    total = sum(b["count"] for b in by_led.values())
    led, b = max(by_led.items(), key=lambda kv: kv[1]["count"])
    share = b["count"] / total if total else 0
    # green only when history agrees: 3+ times and 80 % to this ledger; an account number / UPI id counts when 2+
    # of its own entries went to this ledger and 80 % of them did (mixed history -> amber, staff decide)
    s_tot = sum(r["count"] or 0 for r in strong)
    s_led = sum(r["count"] or 0 for r in strong if r["ledger"] == led)
    strong_ok = s_tot and s_led >= 2 and s_led / s_tot >= 0.8
    conf = "High" if (b["count"] >= 3 and share >= 0.8 and (not s_tot or strong_ok)) or strong_ok else "Medium"
    how = ("same UPI id / account" if strong else f"'{key}'" if exact else "name in the narration")
    return {"ledger": led, "vch_type": b.get("vch_type") or "", "confidence": conf, "count": b["count"],
            "note": f"seen {b['count']} time(s) ({how})" + ("" if len(by_led) == 1 else
                                                           f"; {len(by_led) - 1} other ledger(s) also seen")}


def find_ledger(text: str, ledgers: list[str]) -> str | None:
    """A ledger named in free text (an answer like 'Shanti traders cement payment')."""
    sq = squash(text)
    if not sq:
        return None
    best, best_len = None, 0
    for n in ledgers:
        sn = squash(n)
        if sn and sn == sq:
            return n
        for k in name_keys(n) + ([sn] if len(sn) >= 5 else []):
            if k in sq and len(k) > best_len:
                best, best_len = n, len(k)
    if best:
        return best
    words = tokens(text)
    scored = []
    for n in ledgers:
        kw = tokens(n)
        if kw and words and len(kw & words) / len(kw) >= 0.6:
            scored.append((sum(len(w) for w in kw & words), n))
    return max(scored)[1] if scored else None
