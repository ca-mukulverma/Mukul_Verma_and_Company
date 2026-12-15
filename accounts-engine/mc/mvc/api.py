"""What the screens call: one plain function per action, the session first. Used by the desk window in the MV Company
app (web.py calls these by name) and usable by the desktop screens. Returns plain data (JSON-able)."""
from __future__ import annotations

import dataclasses

from .core import checklist as CL
from .core import masters as MS
from .core import standard as S
from .core.modules import make_module
from .modules.bank import BankModule, NeedBank
from .modules.suspense import SuspenseBook

REGISTRY = {"bank": BankModule}


def module(s, key: str):
    return make_module(key, s, REGISTRY)


def _bank(s) -> BankModule:
    return module(s, "bank")


# ------------------------------------------------------------------ the window
def state(s) -> dict:
    p = s.pack
    return {
        "app": p.app_name, "app_id": p.app_id, "standard": S.STANDARD_VERSION,
        "companies": [{**dataclasses.asdict(c), "allowed": c.code in s.allowed,
                       "gstin": s.db.company_info(c.code).get("gstin", "")} for c in p.companies],
        "current": s.code, "user": s.db.user,
        "menu": [{**dataclasses.asdict(m), "ready": (m.key in REGISTRY) if m.stepped else True}
                 for m in p.visible_menu()],
        "steps": [{"key": k, "title": t} for k, t in S.STEPS], "words": S.WORDS,
        "colours": {"bg": S.STATUS_COLOUR, "text": S.STATUS_TEXT_COLOUR, "word": S.STATUS_WORD},
        "notes": p.company_specific.get(s.code, {}),
        "star": [dataclasses.asdict(b) for b in p.star_buttons],
        "texts": {k: dataclasses.asdict(module(s, k).texts) for k in p.modules if S.menu_item(k).stepped},
        "ask_company_at_start": bool(s.db.get("ask_company_at_start", False)),
    }


def switch(s, code: str) -> dict:
    s.switch(code)
    return state(s)


def unposted(s, code: str | None = None) -> int:
    return s.db.unposted_count(code or s.code)


def tally_status(s) -> dict:
    st = s.tally_status()
    return {"state": st.state, "text": st.text, "loaded": st.loaded}


def read_facts(s, progress=None) -> dict:
    out = s.refresh_company_facts(progress)
    return {"result": out, "info": {c.code: s.db.company_info(c.code) for c in s.pack.companies}}


def refresh_masters(s, progress=None) -> dict:
    data = MS.refresh(s)
    return {"ledgers": len(data["ledgers"]), "at": data["at"]}


def ledgers(s) -> list[dict]:
    return [{"name": l["name"], "group": l.get("primary") or l.get("parent", "")} for l in MS.get(s)["ledgers"]]


def company_info(s) -> dict:
    return {c.code: s.db.company_info(c.code) for c in s.pack.companies}


def set_option(s, key: str, value) -> None:
    if key not in ("ask_company_at_start",):
        raise ValueError("unknown option")
    s.db.set(key, value)


# ------------------------------------------------------------------ Home and log
def module_status(s, code: str, key: str) -> str:
    drafts = s.db.drafts(code, key)
    sts = {d["status"] for d in drafts}
    return S.RED if S.RED in sts else S.AMBER if S.AMBER in sts else S.GREEN


def home(s) -> list[dict]:
    out = []
    for c in s.pack.companies:
        if c.code not in s.allowed:
            continue
        out.append({"code": c.code, "name": c.tally_name, "colour": c.colour, "current": c.code == s.code,
                    "strip": [{"key": k, "name": S.menu_item(k).name, "status": module_status(s, c.code, k)}
                              for k in s.pack.modules],
                    "todo": CL.todo(s, c.code), "unposted": s.db.unposted_count(c.code)})
    return out


def mark_done(s, code: str, i: int, done: bool = True) -> None:
    CL.mark_done(s, code, i, done)


def log_rows(s, all_companies: bool = False, limit: int = 500) -> list[dict]:
    return s.db.log_rows(None if all_companies else s.code, limit)


# ------------------------------------------------------------------ Bank
def bank_banks(s) -> list[str]:
    return MS.bank_ledgers(s)


def bank_check_file(s, path: str) -> dict:
    v = s.check_file(path)
    return {"status": v.status, "belongs_to": v.belongs_to, "message": v.message}


def bank_bring_in(s, path: str, bank_ledger: str = "", password: str = "", confirmed: bool = False,
                  progress=None) -> dict:
    v = s.check_file(path)
    if v.status == S.RED:
        s.db.log(s.code, "bank", "File blocked", v.message)
        return {"blocked": True, "message": v.message}
    if v.status == S.AMBER and not confirmed:
        return {"confirm": True, "message": v.message}
    try:
        return _bank(s).bring_in(path, bank_ledger, password, progress)
    except NeedBank as e:
        return {"need_bank": True, "banks": e.banks, "message": str(e)}


def bank_rows(s) -> list[dict]:
    out = []
    for r in _bank(s).rows():
        out.append({"id": r["_id"], "status": r["_status"], **{k: v for k, v in r.items() if not k.startswith("_")}})
    return out


def bank_counts(s) -> dict:
    return _bank(s).counts()


def bank_set_ledger(s, ids: list[int], ledger: str, remember: bool = True) -> int:
    return _bank(s).set_ledger(ids, ledger, remember)


def bank_accept(s, ids: list[int]) -> int:
    return _bank(s).accept(ids)


def bank_suspense(s, ids: list[int]) -> int:
    return _bank(s).to_suspense(ids)


def bank_split(s, draft_id: int, party: str, gross: float, deductions: dict) -> int:
    row = next(r for r in _bank(s).rows() if r["_id"] == draft_id)
    if not row["credit"]:
        raise ValueError("A split receipt is for money that came in")
    gross = float(gross)
    total_ded = sum(float(v or 0) for v in deductions.values())
    if abs(gross - total_ded - row["credit"]) > 0.005:
        raise ValueError(f"Gross {gross:,.2f} less deductions {total_ded:,.2f} = {gross - total_ded:,.2f}, but the "
                         f"bank received {row['credit']:,.2f}")
    return _bank(s).set_split(draft_id, BankModule.split_template(row, party, gross, deductions))


def bank_split_ledgers(s) -> dict:
    """Ledgers usually deducted by BMC / DFO (from Tally names), for the split screen."""
    names = MS.names(s)

    def pick(*words):
        return [n for n in names if all(w in n.upper() for w in words)]
    return {"tds": pick("TDS"), "gst_tds": pick("GST", "TDS"), "deposit": pick("SECURITY") + pick("DEPOSIT"),
            "withheld": pick("WITHHELD"), "all": names,
            "parties": [l["name"] for l in MS.get(s)["ledgers"] if l.get("primary") == "Sundry Debtors"]}


def bank_mark_in_tally(s, ids: list[int], note: str) -> int:
    return _bank(s).mark_in_tally(ids, note)


def bank_remove(s, ids: list[int]) -> int:
    return _bank(s).remove_lines(ids)


def bank_post(s, ids: list[int], progress=None) -> dict:
    b = _bank(s)
    rows = [r for r in b.rows() if r["_id"] in set(ids)]
    res = b.post(rows, progress)
    return {"posted": len(res.posted), "failed": [{"line": r.get("narration", "")[:80], "why": w}
                                                  for r, w in res.failed]}


def bank_tie_up(s, statement_id: int | None = None) -> dict:
    return _bank(s).tie_up(statement_id)


def bank_statements(s) -> list[dict]:
    return [dict(r) for r in s.db.q("SELECT * FROM statements WHERE company=? ORDER BY id DESC LIMIT 24", (s.code,))]


# ------------------------------------------------------------------ Suspense (inside Bank, step ④)
def sus_refresh(s, progress=None) -> dict:
    return SuspenseBook(s).refresh(progress=progress)


def sus_items(s, all_items: bool = False) -> list[dict]:
    st = ("OPEN", "ASKED", "ANSWERED", "CLEARED", "EXPLAINED") if all_items else ("OPEN", "ASKED", "ANSWERED")
    return SuspenseBook(s).items(st)


def sus_summary(s) -> dict:
    return SuspenseBook(s).summary()


def sus_make_list(s, progress=None) -> dict:
    return SuspenseBook(s).make_list(progress)


def sus_read_reply(s, path: str) -> dict:
    v = s.check_file(path)
    if v.status == S.RED:
        return {"blocked": True, "message": v.message}
    return SuspenseBook(s).read_reply(path)


def sus_answer(s, item_id: int, text: str, ledger: str = "") -> bool:
    return SuspenseBook(s).answer(item_id, text, ledger)


def sus_set_ledger(s, item_id: int, ledger: str) -> None:
    SuspenseBook(s).set_ledger(item_id, ledger)


def sus_explain(s, ids: list[int], note: str) -> int:
    return SuspenseBook(s).explain(ids, note)


def sus_publish(s) -> dict:
    return SuspenseBook(s).publish_link()


def sus_fetch(s) -> dict:
    return SuspenseBook(s).fetch_link_answers()


def sus_clear(s, ids: list[int], progress=None) -> dict:
    return SuspenseBook(s).clear(ids, progress)
