"""What the screens call: one plain function per action, the session first. Used by the desk window in the MV Company
app (web.py calls these by name) and usable by the desktop screens. Returns plain data (JSON-able)."""
from __future__ import annotations

import dataclasses

from .core import checklist as CL
from .core import masters as MS
from .core import standard as S
from .core.entries import EntryModule, HEADS, label
from .core.modules import make_module
from .modules.bank import BankModule, NeedBank
from .modules.suspense import SuspenseBook

REGISTRY = {"bank": BankModule}


def registry(s) -> dict:
    return {**REGISTRY, **s.pack.registry}


def module(s, key: str):
    return make_module(key, s, registry(s))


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
        "menu": [{**dataclasses.asdict(m), "ready": (m.key in registry(s)) if m.stepped else True}
                 for m in p.visible_menu()],
        "steps": [{"key": k, "title": t} for k, t in S.STEPS], "words": S.WORDS,
        "colours": {"bg": S.STATUS_COLOUR, "text": S.STATUS_TEXT_COLOUR, "word": S.STATUS_WORD},
        "notes": p.company_specific.get(s.code, {}),
        "star": [dataclasses.asdict(b) for b in p.star_buttons],
        "texts": {k: dataclasses.asdict(module(s, k).texts) for k in p.modules if S.menu_item(k).stepped},
        "ask_company_at_start": bool(s.db.get("ask_company_at_start", False)),
        "contact": p.contact, "contacts": [list(c) for c in p.contacts], "future": list(p.future),
        "entry_modules": [k for k, c in p.registry.items() if issubclass(c, EntryModule)],
        "tally_names": {c.code: s.db.get(f"tally_name:{c.code}") or "" for c in p.companies},
        "books_from": {c.code: s.db.get(f"books_from:{c.code}") or "" for c in p.companies},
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


def set_books_from(s, code: str, date: str) -> dict:
    """The first date the desk enters for a company (earlier years are only read to learn)."""
    import datetime as _dt
    if date:
        _dt.date.fromisoformat(date)
    s.db.set(f"books_from:{code}", date or None)
    s.db.log(code, "settings", "Work from", date or "(any date)")
    return state(s)


def set_tally_name(s, code: str, name: str) -> dict:
    s.set_tally_name(code, name)
    return state(s)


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
                    "todo": CL.todo(s, c.code), "unposted": s.db.unposted_count(c.code),
                    "pending": books_status(s, c.code)})
    return out


def books_status(s, code: str) -> list[dict]:
    """Where the books stand per screen: the pack's starting point (status sheet) and what the desk posted since."""
    out = []
    for mod, text, upto in s.pack.pending:
        posted = s.db.get(f"upto:{code}:{mod}") or ""
        done = s.db.get(f"pending_done:{code}:{mod}:{text[:40]}")
        out.append({"module": mod, "module_name": S.menu_item(mod).name, "text": text,
                    "upto": max(upto or "", posted), "posted_upto": posted, "done": bool(done)})
    return out


def pending_done(s, code: str, module_key: str, text: str, done: bool = True) -> None:
    s.db.set(f"pending_done:{code}:{module_key}:{text[:40]}", done or None)
    s.db.log(code, module_key, "Pending point closed" if done else "Pending point opened again", text)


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


# ------------------------------------------------------------------ the client's own sheets (Sales, vouchers, loans,
# salary, TDS): one set of actions for every entry module (core/entries.py)
def _entry(s, key: str) -> EntryModule:
    m = module(s, key)
    if not isinstance(m, EntryModule):
        raise ValueError(f"{key} has no sheet to bring in")
    return m


def mod_bring_in(s, key: str, path: str, confirmed: bool = False, progress=None, **kw) -> dict:
    v = s.check_file(path)
    if v.status == S.RED:
        s.db.log(s.code, key, "File blocked", v.message)
        return {"blocked": True, "message": v.message}
    if v.status == S.AMBER and not confirmed and len(s.pack.companies) > 1:
        return {"confirm": True, "message": v.message}
    return _entry(s, key).bring_in(path, progress=progress, **kw)


def mod_rows(s, key: str) -> list[dict]:
    return _entry(s, key).table()


def mod_heads(s, key: str, ids: list[int]) -> list[dict]:
    return _entry(s, key).heads(ids)


def mod_set_ledger(s, key: str, ids: list[int], head: str, ledger: str, remember: bool = True) -> int:
    return _entry(s, key).set_ledger(ids, head, ledger, remember)


def mod_accept(s, key: str, ids: list[int]) -> int:
    return _entry(s, key).accept(ids)


def mod_mark_in_tally(s, key: str, ids: list[int], note: str) -> int:
    return _entry(s, key).mark_in_tally(ids, note)


def mod_remove(s, key: str, ids: list[int]) -> int:
    return _entry(s, key).remove(ids)


def mod_post(s, key: str, ids: list[int], progress=None) -> dict:
    m = _entry(s, key)
    rows = [{"_id": r["id"], "_status": r["status"]} for r in m.table() if r["id"] in set(ids)]
    res = m.post(rows, progress)
    return {"posted": len(res.posted), "failed": [{"line": r.get("title", ""), "why": w} for r, w in res.failed]}


def mod_reports(s, key: str) -> list[dict]:
    return _entry(s, key).reports()


def mod_report(s, key: str, what: str, args: dict | None = None, progress=None) -> dict:
    return _entry(s, key).report(what, progress=progress, **(args or {}))


def sales_classify(s, draft_id: int, n: int, kind: str, cash: float = 0, upi: float = 0, party: str = "") -> str:
    return _entry(s, "sales").classify_line(draft_id, n, kind, cash, upi, party)


def sales_parties(s) -> list[str]:
    return sorted(l["name"] for l in MS.get(s)["ledgers"] if l.get("primary") == "Sundry Debtors")


def tds_challans(s) -> list[dict]:
    return _entry(s, "tds").challans()


def tds_add_challan(s, date: str, section: str, amount: float, bsr: str = "", number: str = "", note: str = "") -> int:
    return _entry(s, "tds").add_challan(date, section, amount, bsr, number, note)


def tds_remove_challan(s, i: int) -> None:
    _entry(s, "tds").remove_challan(i)


# ------------------------------------------------------------------ ledger map (head -> Tally ledger), Settings
def ledger_map(s) -> list[dict]:
    leds = MS.get(s)["ledgers"]
    probe = next((module(s, k) for k in s.pack.registry if isinstance(module(s, k), EntryModule)), None)
    if probe is None:
        return []
    m = probe._map()
    heads = list(HEADS) + sorted(h for h in m if h not in HEADS)
    out = []
    for h in heads:
        led, sure = probe.resolve(h, m, leds)
        out.append({"head": h, "label": label(h), "ledger": led, "sure": sure, "set": h in m,
                    "how": (m[h].get("how") or "chosen") if h in m else ("guessed" if led else "not set")})
    return out


def ledger_map_set(s, head: str, ledger: str = "") -> None:
    probe = next(module(s, k) for k in s.pack.registry if isinstance(module(s, k), EntryModule))
    if ledger and ledger not in MS.by_name(s):
        raise ValueError(f"'{ledger}' is not a ledger in Tally")
    probe.set_map(head, ledger or None, True)
    s.db.log(s.code, "settings", "Ledger map", f"{label(head)} -> {ledger or '(guess again)'}")
    for k, c in s.pack.registry.items():
        if issubclass(c, EntryModule):
            module(s, k).reassess()


def set_vch_type(s, kind: str, vch_type: str) -> None:
    if kind not in ("sales_cash", "sales_upi", "sales_credit") or vch_type not in ("Receipt", "Journal", "Sales"):
        raise ValueError("unknown voucher type setting")
    s.db.set(f"vchtype:{s.code}:{kind}", vch_type)
    s.db.set(f"vchtype_set:{s.code}:{kind}", True)          # chosen by staff: learning does not change it


def vch_types(s) -> dict:
    return {k: s.db.get(f"vchtype:{s.code}:{k}") or d for k, d in
            (("sales_cash", "Receipt"), ("sales_upi", "Receipt"), ("sales_credit", "Sales"))}


def learn_from_tally(s, years: int = 1, progress=None) -> dict:
    """Read this company's books from the start of last year (Work from − 1 year) up to today and learn the ledgers
    and voucher types the client uses (core/learn.py). A ledger staff already chose is never changed."""
    import datetime as _dt
    from .core.learn import learn
    start = s.db.get(f"books_from:{s.code}") or f"{_dt.date.today().year - 1}-04-01"
    d1 = _dt.date.fromisoformat(start).replace(year=_dt.date.fromisoformat(start).year - years)
    MS.refresh(s)
    vs = s.tally().vouchers(d1, _dt.date.today(), progress)
    names = set(MS.names(s))
    r = learn(vs, start)
    probe = next(module(s, k) for k in s.pack.registry if isinstance(module(s, k), EntryModule))
    m = probe._map()
    applied, kept = [], []
    for head, led in r["map"].items():
        if led not in names:
            continue
        if head in m and m[head].get("how") != "learnt":
            kept.append(head)
            continue
        m[head] = {"ledger": led, "sure": True, "how": "learnt"}
        applied.append(f"{label(head)} → {led}")
    s.db.set(f"ledgermap:{s.code}", m)
    for k, v in r["vch_types"].items():
        if v in ("Receipt", "Journal", "Sales") and not s.db.get(f"vchtype_set:{s.code}:{k}"):
            s.db.set(f"vchtype:{s.code}:{k}", v)
    s.db.set(f"learnt:{s.code}", {"staff": [l for l in r["staff"] if l in names],
                                  "tds_parties": {k: [l for l in v if l in names] for k, v in r["tds_parties"].items()},
                                  "notes": r["notes"], "at": _dt.datetime.now().isoformat(timespec="seconds"),
                                  "recent": {k: v for k, v in r["recent"].items() if k in names},
                                  "uses": {k: v for k, v in r["uses"].items() if k in names},
                                  "from": d1.isoformat(), "vouchers": len(vs)})
    for k, c in s.pack.registry.items():
        if issubclass(c, EntryModule):
            module(s, k).reassess()
    msg = (f"Read {len(vs)} vouchers from {d1:%d-%b-%Y}.\n" + "\n".join(r["notes"]) +
           (f"\n\nLedger map: {len(applied)} set from the books" + (f", {len(kept)} kept as staff chose them"
                                                                       if kept else "") + "."))
    s.db.log(s.code, "settings", "Learnt from Tally", msg)
    return {"message": msg, "applied": applied, "kept": kept}


def learnt_info(s) -> dict:
    return s.db.get(f"learnt:{s.code}") or {}


# ------------------------------------------------------------------ Reports & Send: visit list and questions
VISIT = ("Day sheet (sales: UPI and cash, credit to Madhuban Hospital)", "Daily expense vouchers (with description)",
         "Consumable purchase vouchers (paid from the bank)", "Statements of all bank accounts",
         "Loan statement / EMI details (Bajaj Finance and the new loan)", "Salary sheet and EPF sheet",
         "TDS sheet (amount, TDS, whose, section) and the TDS challans paid")


def visit_list(s, month: str = "") -> dict:
    import datetime as _dt
    if not month:
        last = _dt.date.today().replace(day=1) - _dt.timedelta(days=1)
        month = f"{last:%Y-%m}"
    got = s.db.get(f"visit:{s.code}:{month}") or {}
    items = [{"text": t, "got": bool(got.get(t))} for t in VISIT]
    mon = _dt.date.fromisoformat(month + "-01").strftime("%B %Y")
    wait = [i["text"] for i in items if not i["got"]]
    msg = (f"Namaste {s.pack.contact or ''} ji, MVC se. {mon} ke accounts ke liye hum office aana chahte hain. "
           "Kripya ye data ready rakhein:\n" + "\n".join(f"- {t}" for t in (wait or VISIT)) + "\nDhanyavaad.")
    return {"month": month, "items": items, "message": msg}


def visit_mark(s, month: str, text: str, got: bool = True) -> None:
    d = s.db.get(f"visit:{s.code}:{month}") or {}
    d[text] = got
    s.db.set(f"visit:{s.code}:{month}", d)
    s.db.log(s.code, "reports", "Data received" if got else "Data not received", f"{month}: {text}")


def questions(s, all_items: bool = False) -> list[dict]:
    qs = s.db.get(f"questions:{s.code}") or []
    return [dict(q, i=i) for i, q in enumerate(qs) if all_items or not q.get("answer")]


def question_add(s, text: str, module_key: str = "") -> int:
    from .core.db import now
    qs = s.db.get(f"questions:{s.code}") or []
    qs.append({"text": " ".join(text.split()), "module": module_key, "by": s.db.user, "at": now(), "answer": ""})
    s.db.set(f"questions:{s.code}", qs)
    return len(qs)


def question_answer(s, i: int, answer: str) -> None:
    from .core.db import now
    qs = s.db.get(f"questions:{s.code}") or []
    qs[i].update(answer=answer, answered_at=now())
    s.db.set(f"questions:{s.code}", qs)
    s.db.log(s.code, qs[i].get("module") or "reports", "Question answered", f"{qs[i]['text']} -> {answer}")


def questions_message(s) -> str:
    open_ = [q for q in (s.db.get(f"questions:{s.code}") or []) if not q.get("answer")]
    if not open_:
        return ""
    return (f"Namaste {s.pack.contact or ''} ji, MVC se. Accounts ke kuch sawaal (sab ek saath):\n"
            + "\n".join(f"{n}. {q['text']}" for n, q in enumerate(open_, 1)) + "\nKripya bata dein. Dhanyavaad.")
