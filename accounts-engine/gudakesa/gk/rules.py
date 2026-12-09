"""Rules: every rate / limit / slab with an effective-from date.

Where a value comes from (shown on the Rules screen):
  built-in  - shipped with the app (this file)
  central   - published by MV from the MVC Control Centre (pulled at 10/13/16/19 h)
  local     - changed on this PC by the office (wins over built-in and central, MV can see it in the daily report)

Lookup for a key on a date: among rows with effective_from <= date, the latest effective_from wins; on the same
date local beats central beats built-in. So an office change holds until MV publishes a newer dated rule.
Values are stored as JSON text: numbers, strings or lists (slabs).
"""
from __future__ import annotations

import datetime as dt
import json

SCHEMA = """
CREATE TABLE IF NOT EXISTS rules(
  id INTEGER PRIMARY KEY, key TEXT NOT NULL, value TEXT NOT NULL, effective_from TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'built-in', label TEXT, unit TEXT, notes TEXT, central_id INTEGER,
  changed_by TEXT, changed_at TEXT, active INTEGER DEFAULT 1,
  UNIQUE(key, effective_from, source));
"""

FY26 = "2026-04-01"
# (key, value, effective_from, label, unit, notes)
BUILT_IN: list[tuple] = [
    # ---------------- GST
    ("GST.RATE.SERVICES", 18, "2017-07-01", "GST rate on IT services / licences", "%", "SAC 998313 etc."),
    ("GST.RCM.IMPORT_RATE", 18, "2017-07-01", "IGST on import of services (RCM)", "%", "Atlassian, Figma"),
    ("GST.DUE.GSTR1", 11, "2017-07-01", "GSTR-1 due day (monthly filer)", "day of next month", ""),
    ("GST.DUE.GSTR3B", 20, "2017-07-01", "GSTR-3B due day (monthly filer)", "day of next month", ""),
    ("GST.EINVOICE.FROM", "2027-04-01", "2026-04-01", "E-invoice (IRN) mandatory from", "date",
     "FY 2026-27 turnover above Rs 5 crore"),
    # ---------------- TDS (non-salary) - Income-tax Act 2025 s.393 table; old section names kept for ledgers
    ("TDS.PROFESSIONAL.RATE", 10, FY26, "TDS on professional fees", "%", "old 194J(b)"),
    ("TDS.TECHNICAL.RATE", 2, FY26, "TDS on technical services / royalty (film) / call centre", "%", "old 194J(a)"),
    ("TDS.CONTRACT.COMPANY.RATE", 2, FY26, "TDS on contractor - company / firm", "%", "old 194C"),
    ("TDS.CONTRACT.INDIVIDUAL.RATE", 1, FY26, "TDS on contractor - individual / HUF", "%", "old 194C"),
    ("TDS.RENT.BUILDING.RATE", 10, FY26, "TDS on rent - land / building / furniture", "%", "old 194I(b)"),
    ("TDS.RENT.MACHINERY.RATE", 2, FY26, "TDS on rent - plant / machinery", "%", "old 194I(a)"),
    ("TDS.ROUNDING", "Rupee", FY26, "TDS rounding", "Rupee / Paise", "s.288B-style rounding to the rupee"),
    ("TDS.DUE.DEPOSIT", 7, FY26, "TDS deposit due day", "day of next month", "30 April for March"),
    # ---------------- TDS limits / interest (1.3.0 TDS checking) - CHECK BEFORE USE, MV confirms on the Rules screen
    ("TDS.PROFESSIONAL.LIMIT", 50000, FY26, "TDS professional fees - yearly limit per party", "Rs", "check before use"),
    ("TDS.TECHNICAL.LIMIT", 50000, FY26, "TDS technical services - yearly limit per party", "Rs", "check before use"),
    ("TDS.CONTRACT.SINGLE_LIMIT", 30000, FY26, "TDS contractor - one bill above", "Rs", "check before use"),
    ("TDS.CONTRACT.YEAR_LIMIT", 100000, FY26, "TDS contractor - yearly total above", "Rs", "check before use"),
    ("TDS.RENT.MONTH_LIMIT", 50000, FY26, "TDS rent - per month above", "Rs", "check before use"),
    ("TDS.COMMISSION.RATE", 2, FY26, "TDS on commission / brokerage", "%", "old 194H - check before use"),
    ("TDS.COMMISSION.LIMIT", 20000, FY26, "TDS commission - yearly limit per party", "Rs", "check before use"),
    ("TDS.NOPAN.RATE", 20, FY26, "TDS rate when the party has no PAN", "%", "higher rate - check before use"),
    ("TDS.INTEREST.LATE_DEDUCTION", 1, FY26, "Interest - TDS deducted late", "% per month or part", "check before use"),
    ("TDS.INTEREST.LATE_DEPOSIT", 1.5, FY26, "Interest - TDS deposited late", "% per month or part", "check before use"),
    ("TDS.DUE.RETURN", [[1, "07-31"], [2, "10-31"], [3, "01-31"], [4, "05-31"]], FY26,
     "TDS return due dates (quarter, MM-DD)", "dates", "check before use"),
    # ---------------- daily self-check (1.3.0)
    ("CHECK.CASH_LIMIT", 10000, FY26, "Daily check: cash payment / receipt above", "Rs", "MV 23-Nov-2026"),
    ("CHECK.ONACCOUNT_DAYS", 30, FY26, "Daily check: receipt 'On Account' older than", "days", ""),
    ("CHECK.DEBTOR_DAYS", 90, FY26, "Daily check: customer bill older than", "days", ""),
    ("CHECK.SUSPENSE_DAYS", 60, FY26, "Daily check: suspense item older than", "days", ""),
    ("WA.UNANSWERED_HOURS", 3, FY26, "WhatsApp: alert when a client request has no reply for", "hours",
     "office hours, MV 23-Nov-2026"),
    # ---------------- advance tax (on hold - MV decides the tax rate and estimate later)
    ("ADVTAX.INSTALMENTS", [["06-15", 15], ["09-15", 45], ["12-15", 75], ["03-15", 100]], FY26,
     "Advance tax instalments (date, cumulative %)", "dates", ""),
    # ---------------- Income tax on salary - new regime, tax year 2026-27 (same as FY 2025-26)
    ("IT.NEW.SLABS", [[400000, 0], [800000, 5], [1200000, 10], [1600000, 15], [2000000, 20], [2400000, 25],
                      [None, 30]], FY26, "New regime slabs (upper limit, rate %)", "slabs", "None = no upper limit"),
    ("IT.NEW.STD_DEDUCTION", 75000, FY26, "Standard deduction (new regime)", "Rs", ""),
    ("IT.NEW.REBATE_INCOME_LIMIT", 1200000, FY26, "Rebate allowed if taxable income up to", "Rs", "marginal relief above"),
    ("IT.NEW.REBATE_MAX", 60000, FY26, "Maximum rebate", "Rs", ""),
    ("IT.CESS", 4, FY26, "Health & education cess", "%", ""),
    # ---------------- PF
    ("PF.WAGE_CEILING", 15000, "2014-09-01", "PF wage ceiling", "Rs / month", "EPS and EDLI always capped"),
    ("PF.EE_RATE", 12, "1997-09-22", "PF employee share", "% of PF wages", ""),
    ("PF.EPS_RATE", 8.33, "1995-11-16", "EPS (pension) from employer share", "% of EPS wages", "employer EPF = EE share - EPS"),
    ("PF.EDLI_RATE", 0.5, "2015-04-01", "EDLI", "% of EDLI wages", ""),
    ("PF.ADMIN_RATE", 0.5, "2018-06-01", "PF admin charges", "% of EPF wages", ""),
    ("PF.ADMIN_MIN", 500, "2018-06-01", "PF admin charges - minimum per month", "Rs", ""),
    ("PF.DUE", 15, "2017-07-01", "PF / ESIC payment due day", "day of next month", ""),
    # ---------------- ESIC
    ("ESIC.EE_RATE", 0.75, "2019-07-01", "ESIC employee share", "% of gross", "rounded up to the next rupee"),
    ("ESIC.ER_RATE", 3.25, "2019-07-01", "ESIC employer share", "% of gross", "rounded up to the next rupee"),
    ("ESIC.WAGE_LIMIT", 21000, "2017-01-01", "ESIC applies if monthly gross up to", "Rs", "check contribution period rule"),
    # ---------------- Professional tax: [[monthly gross from, PT per month, PT in February]] - highest 'from' wins
    ("PT.Rajasthan", [], "2000-01-01", "Professional tax - Rajasthan", "slabs", "no PT in Rajasthan"),
    ("PT.Karnataka", [[25000, 200, 300]], "2025-04-01", "Professional tax - Karnataka", "slabs", "check before use"),
    ("PT.Maharashtra", [[7501, 175, 175], [10001, 200, 300]], "2023-04-01", "Professional tax - Maharashtra (men)",
     "slabs", "women: nil up to 25,000 - check"),
    ("PT.Telangana", [[15001, 150, 150], [20001, 200, 200]], "2020-04-01", "Professional tax - Telangana", "slabs",
     "check before use"),
]


def ensure(db) -> None:
    """Create the table and load built-in rules (new built-ins are added, old ones are never overwritten)."""
    db.con.executescript(SCHEMA)
    have = {(r["key"], r["effective_from"]) for r in db.q("SELECT key, effective_from FROM rules WHERE source='built-in'")}
    for key, val, eff, lab, unit, notes in BUILT_IN:
        if (key, eff) not in have:
            db.x("INSERT INTO rules(key,value,effective_from,source,label,unit,notes) VALUES(?,?,?,?,?,?,?)",
                 (key, json.dumps(val), eff, "built-in", lab, unit, notes))


def _d(on) -> str:
    if on is None:
        return dt.date.today().isoformat()
    return on.isoformat() if isinstance(on, dt.date) else str(on)[:10]


def row(db, key: str, on=None) -> dict | None:
    """The rule row in force for key on the date (see module doc for precedence)."""
    d = _d(on)
    return db.one("SELECT * FROM rules WHERE key=? AND active=1 AND effective_from<=? ORDER BY effective_from DESC, "
                  "CASE source WHEN 'local' THEN 0 WHEN 'central' THEN 1 ELSE 2 END, id DESC LIMIT 1", (key, d))


def get(db, key: str, on=None, default=None):
    r = row(db, key, on)
    if not r:
        if default is not None:
            return default
        raise KeyError(f"No rule '{key}' in force on {_d(on)}. Add it on the Rules screen.")
    return json.loads(r["value"])


def num(db, key: str, on=None) -> float:
    return float(get(db, key, on))


def set_local(db, key: str, value, effective_from, notes: str = "", user: str = "") -> int:
    """Office override (e.g. a rate changed before MV published it)."""
    base = row(db, key, effective_from) or {}
    db.x("DELETE FROM rules WHERE key=? AND effective_from=? AND source='local'", (key, _d(effective_from)))
    return db.x("INSERT INTO rules(key,value,effective_from,source,label,unit,notes,changed_by,changed_at) "
                "VALUES(?,?,?,?,?,?,?,?,?)",
                (key, json.dumps(value), _d(effective_from), "local", base.get("label") or key, base.get("unit") or "",
                 notes, user, dt.datetime.now().isoformat(timespec="seconds")))


def remove_local(db, rule_id: int) -> None:
    db.x("DELETE FROM rules WHERE id=? AND source='local'", (rule_id,))


def in_force(db, on=None) -> list[dict]:
    """One row per key: the value in force on the date, with its source."""
    keys = [r["key"] for r in db.q("SELECT DISTINCT key FROM rules ORDER BY key")]
    out = []
    for k in keys:
        r = row(db, k, on)
        if r:
            out.append(r)
    return out


def slab_tax(income: float, slabs: list) -> float:
    """Tax on income with [[upper, rate%], ...] slabs (upper None = no limit)."""
    tax, lower = 0.0, 0.0
    for upper, rate in slabs:
        top = income if upper is None else min(income, float(upper))
        if top > lower:
            tax += (top - lower) * float(rate) / 100
        if upper is None or income <= float(upper):
            break
        lower = float(upper)
    return tax
