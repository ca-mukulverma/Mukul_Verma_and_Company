"""The open company's ledgers from Tally, kept on the desk (refreshed with F5 / 'Refresh from Tally')."""
from __future__ import annotations

from .db import now

BANK_GROUPS = ("Bank Accounts", "Bank OD A/c", "Bank OCC A/c")
CASH_GROUPS = ("Cash-in-Hand",)
SUSPENSE_GROUP = "Suspense A/c"
NATURES = [  # (label shown to the client on the phone link / reply sheet, primary groups)
    ("Payment to a supplier / contractor", ("Sundry Creditors",)),
    ("Money from a customer / department", ("Sundry Debtors",)),
    ("Expense", ("Indirect Expenses", "Direct Expenses", "Purchase Accounts")),
    ("Loan / advance / owner's money", ("Loans (Liability)", "Loans & Advances (Asset)", "Capital Account",
                                         "Current Liabilities", "Current Assets", "Deposits (Asset)")),
    ("Income", ("Indirect Incomes", "Direct Incomes", "Sales Accounts")),
    ("Tax / GST / TDS", ("Duties & Taxes",)),
    ("Bank / cash / FD / asset", BANK_GROUPS + CASH_GROUPS + ("Investments", "Fixed Assets")),
]


def refresh(session, code: str | None = None) -> dict:
    code = code or session.code
    m = session.tally(code).masters()
    data = {"ledgers": m["ledgers"], "at": now()}
    session.db.set(f"masters:{code}", data)
    return data


def get(session, code: str | None = None, fetch: bool = True) -> dict:
    code = code or session.code
    data = session.db.get(f"masters:{code}")
    if not data and fetch:
        data = refresh(session, code)
    return data or {"ledgers": [], "at": None}


def names(session, code: str | None = None) -> list[str]:
    return [l["name"] for l in get(session, code)["ledgers"]]


def by_name(session, code: str | None = None) -> dict[str, dict]:
    return {l["name"]: l for l in get(session, code)["ledgers"]}


def _under(l: dict, groups) -> bool:
    return l.get("primary") in groups or l.get("parent") in groups


def bank_ledgers(session, code: str | None = None) -> list[str]:
    return [l["name"] for l in get(session, code)["ledgers"] if _under(l, BANK_GROUPS)]


def cash_ledgers(session, code: str | None = None) -> list[str]:
    return [l["name"] for l in get(session, code)["ledgers"] if _under(l, CASH_GROUPS)]


def suspense_ledgers(session, code: str | None = None) -> list[str]:
    return [l["name"] for l in get(session, code)["ledgers"] if _under(l, (SUSPENSE_GROUP,))]


def suspense_ledger(session, code: str | None = None) -> str:
    """The ledger unclear bank lines go to: the one under Suspense A/c named 'Suspense...'."""
    sus = suspense_ledgers(session, code)
    named = [n for n in sus if "SUSPENSE" in n.upper()]
    return (named or sus or [""])[0]


def natures(session, code: str | None = None) -> list[dict]:
    leds = get(session, code)["ledgers"]
    used = set()
    out = []
    for label, groups in NATURES:
        names_ = sorted(l["name"] for l in leds if _under(l, groups) and l["name"] not in used
                        and not _under(l, (SUSPENSE_GROUP,)))
        used.update(names_)
        if names_:
            out.append({"label": label, "ledgers": names_})
    rest = sorted(l["name"] for l in leds if l["name"] not in used and not _under(l, (SUSPENSE_GROUP,)))
    if rest:
        out.append({"label": "Something else", "ledgers": rest})
    return out
