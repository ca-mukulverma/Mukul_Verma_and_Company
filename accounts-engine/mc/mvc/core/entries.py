"""Work modules that turn the client's sheets into Tally vouchers (Sales from the Day Sheet, expense vouchers, loan
interest, salary, TDS). Same four standard steps as Bank; this is their common part.

A draft (one per day / voucher / month …) carries the vouchers it will make:
  payload = {key, date, title, amount, vouchers: [{vch_type, date, narration, entries: [{head, ledger?, side,
             amount}], posted?}], problems: [{level, text}], notes: [..], checked, ...module's own fields}
  problem levels: red (blocked), ask (needs an answer – Accept does not clear it), amber (cleared by Accept)

Ledgers are named by HEAD ("CASH", "SALES", "PARTY:Madhuban Hospital", "TDS:194J" …), not by Tally name. The desk
keeps a ledger map (head -> Tally ledger) per company: staff choose a ledger once ("Remember") and it is used every
month after. Until then the desk guesses from the Tally ledger names and shows the line amber ("Please check").

Every voucher carries a tag in its narration, "[MVC sales:2026-10-03#1]". When a file is brought in again, vouchers
whose tag is already in Tally are grey (never posted twice, even from another PC).
"""
from __future__ import annotations

import datetime as dt
import json
import re

from . import masters as MS
from . import standard as S
from .bankmemory import find_ledger, squash
from .learn import match_name
from .db import now
from .modules import PostResult, WorkModule
from .vouchers import VoucherError, check_entries, r2, voucher_xml

TAG = re.compile(r"\[MVC ([a-z]+):([^\]#]+)#(\d+)\]")

# head -> (label for staff, [needles: all words of one tuple must be in the ledger name], [preferred primary groups])
HEADS: dict[str, tuple[str, list[tuple[str, ...]], tuple[str, ...]]] = {
    "CASH": ("Cash", [("CASH",)], ("Cash-in-Hand",)),
    "UPI": ("UPI A/c (money taken on Paytm / UPI)", [("UPI",), ("PAYTM",)], ()),
    "SALES": ("Sales", [("SALES",), ("INCOME", "DIAGNOS"), ("RECEIPT", "PATIENT")], ("Sales Accounts", "Direct Incomes")),
    "CREDIT_SALES": ("Credit sales (Madhuban Hospital …)", [("RECEIPT", "CREDIT"), ("CREDIT", "SALE")],
                     ("Sales Accounts", "Direct Incomes")),
    "UPI_CHARGES": ("UPI charges", [("UPI", "CHARGE"), ("PAYTM", "CHARGE"), ("MDR",), ("BANK", "CHARGE")],
                    ("Indirect Expenses",)),
    "CONSUMABLES": ("Consumables purchase", [("CONSUMABLE",)], ("Purchase Accounts", "Direct Expenses")),
    "SALARY": ("Salary (expense)", [("SALARY",), ("WAGES",)], ("Indirect Expenses", "Direct Expenses")),
    "SALARY_PAYABLE": ("Salary payable / staff A/c", [("SALARY", "PAYABLE")],
                       ("Current Liabilities",)),
    "SALARY_ADVANCE": ("Staff advance (recovered from salary)", [("ADVANCE", "STAFF"), ("SALARY", "ADVANCE")], ()),
    "EPF_EE_PAYABLE": ("EPF payable (employee contribution)", [("EPF", "EMPLOYEE"), ("PF", "EMPLOYEE"),
                                                               ("EPF", "PAYABLE"), ("PF", "PAYABLE")],
                       ("Current Liabilities", "Duties & Taxes")),
    "EPF_ER_EXP": ("EPF (employer contribution) expense", [("EPF", "EMPLOYER"), ("PF", "EMPLOYER"),
                                                           ("PROVIDENT", "FUND")], ("Indirect Expenses",)),
    "EPF_ER_PAYABLE": ("EPF payable (employer contribution)", [("EPF", "EMPLOYER", "PAYABLE"),
                                                               ("PF", "EMPLOYER", "PAYABLE"), ("EPF", "PAYABLE")],
                       ("Current Liabilities", "Duties & Taxes")),
    "LOAN_INTEREST": ("Interest on loan", [("INTEREST", "LOAN"), ("INTEREST", "FINANCE"), ("INTEREST",)],
                      ("Indirect Expenses",)),
}
EXPENSE_GROUPS = ("Indirect Expenses", "Direct Expenses", "Purchase Accounts")


def tag(module: str, key: str, i: int) -> str:
    return f"[MVC {module}:{key}#{i}]"


def label(head: str) -> str:
    if head in HEADS:
        return HEADS[head][0]
    kind, _, rest = head.partition(":")
    return {"PARTY": "Party", "EXP": "Expense", "STAFF": "Staff", "TDS": "TDS payable", "LOAN": "Loan",
            "INTEREST": "Interest"}.get(kind, kind.title()) + f": {rest}"


class EntryModule(WorkModule):
    ready = True

    # ------------------------------------------------------------------ ledger map
    def _map(self) -> dict:
        return self.s.db.get(f"ledgermap:{self.s.code}") or {}

    def set_map(self, head: str, ledger: str | None, sure: bool = True, how: str = "chosen") -> None:
        m = self._map()
        if ledger:
            m[head] = {"ledger": ledger, "sure": sure, "how": how}
        else:
            m.pop(head, None)
        self.s.db.set(f"ledgermap:{self.s.code}", m)

    def guess(self, head: str, leds: list[dict]) -> str | None:
        names = [l["name"] for l in leds]
        kind, _, rest = head.partition(":")
        if head in HEADS:
            _, needles, groups = HEADS[head]
            for want_group in (True, False):
                for need in needles:
                    for l in leds:
                        u = l["name"].upper()
                        if want_group and groups and l.get("primary") not in groups and l.get("parent") not in groups:
                            continue
                        if all(w in u for w in need) and not (head == "UPI" and "CHARGE" in u):
                            return l["name"]
            return None
        if kind == "PARTY":                        # a party is never an expense / income / sales ledger
            not_party = EXPENSE_GROUPS + ("Sales Accounts", "Direct Incomes", "Indirect Incomes")
            names = [l["name"] for l in leds if l.get("primary") not in not_party and l.get("parent") not in not_party]
        if kind in ("PARTY", "STAFF", "LOAN"):
            exact = next((n for n in names if squash(n) == squash(rest)), None)
            if exact:
                return exact
            lt = self.learnt()                     # first among the ledgers the books use for such entries
            pool = lt.get("staff", []) if kind == "STAFF" else sorted({l for v in lt.get("tds_parties", {}).values()
                                                                       for l in v})
            hit = match_name(rest, [n for n in pool if n in set(names)], fuzzy=True) or match_name(rest, names)
            return hit or (None if kind == "STAFF" else find_ledger(rest, names))
        if kind == "EXP":
            exp = [l["name"] for l in leds if l.get("primary") in EXPENSE_GROUPS]
            words = [w for w in re.split(r"[^A-Z]+", rest.upper()) if len(w) >= 3 and w not in ("AND", "EXP", "EXPENSE", "EXPENSES", "CHARGES", "OTHER", "OTHERS")]
            hits = [n for n in exp if any(re.search(r"\b" + re.escape(w[:6]), n.upper()) for w in words)]
            if hits:                               # the ledger the client used most this year, then last year
                recent = self.learnt().get("recent", {})
                uses = self.learnt().get("uses", {})
                return max(hits, key=lambda n: (recent.get(n, 0), uses.get(n, 0), -hits.index(n)))
            return find_ledger(rest, exp)
        if kind == "TDS":
            sec = rest.upper()
            tds = [n for n in names if "TDS" in n.upper()]
            return next((n for n in tds if sec in n.upper().replace(" ", "")), None) or \
                next((n for n in tds if sec[3:] and re.search(rf"194\s*{re.escape(sec[3:])}\b", n.upper())), None)
        if kind == "INTEREST":
            lender = rest.upper().split()[0] if rest else ""
            ints = [l["name"] for l in leds if "INTEREST" in l["name"].upper() and l.get("primary") in EXPENSE_GROUPS]
            return next((n for n in ints if lender and lender in n.upper()), None)
        return None

    def resolve(self, head: str, m: dict, leds: list[dict]) -> tuple[str, bool]:
        """(ledger, sure) for a head; ('', False) when nothing is known."""
        if head in m:
            return m[head]["ledger"], bool(m[head].get("sure"))
        g = self.guess(head, leds)
        if g:
            return g, (head.startswith(("STAFF:", "PARTY:", "LOAN:")) and
                       match_name(head.split(":", 1)[1], [g]) == g)
        fb = self.fallback(head)
        if fb and fb in m:
            return m[fb]["ledger"], False
        if fb and not head.startswith("STAFF:"):     # a person without a ledger is asked, never guessed
            g = self.guess(fb, leds)
            if g:
                return g, False
        return "", False

    def fallback(self, head: str) -> str | None:
        """A head to use when a person's own ledger is not in Tally (e.g. staff -> salary payable)."""
        if head == "CREDIT_SALES":
            return "SALES"
        return "SALARY_PAYABLE" if head.startswith("STAFF:") else None

    def learnt(self) -> dict:
        return self.s.db.get(f"learnt:{self.s.code}") or {}

    # ------------------------------------------------------------------ drafts
    def add(self, payload: dict, posted_tags: set[str]) -> str:
        """Add or replace the draft with this key. Returns 'added' | 'replaced' | 'posted' (already in Tally)."""
        db, code = self.s.db, self.s.code
        key = payload["key"]
        start = db.get(f"books_from:{code}") or ""
        if start and payload.get("date") and payload["date"] < start:
            return "old"                                  # before the year the desk works on (Settings)
        for i, v in enumerate(payload["vouchers"], 1):
            v["tag"] = tag(self.key, key, i)
            if v["tag"] in posted_tags:
                v["posted"] = "in Tally already"
        old = [d for d in db.drafts(code, self.key) if d["payload"].get("key") == key]
        if any(d["status"] == S.GREY for d in old):
            return "posted"
        for d in old:
            db.x("DELETE FROM drafts WHERE id=?", (d["id"],))
        payload.setdefault("problems", [])
        payload.setdefault("notes", [])
        payload["checked"] = False
        st = self.assess(payload)
        db.add_draft(code, self.key, payload.get("kind", "entry"), payload, st)
        return "replaced" if old else "added"

    def posted_tags(self, d1: dt.date, d2: dt.date, progress=None) -> tuple[set[str], list[dict]]:
        vs = self.s.tally().vouchers(d1, d2, progress)
        tags = {m.group(0) for v in vs for m in TAG.finditer(v.get("narration") or "")}
        return tags, vs

    def entries_of(self, v: dict, m: dict | None = None, leds: list[dict] | None = None) -> list[dict]:
        m = self._map() if m is None else m
        leds = MS.get(self.s)["ledgers"] if leds is None else leds
        out: dict[tuple[str, str], dict] = {}
        for e in v["entries"]:                            # one line per ledger and side (e.g. staff -> salary payable)
            led = e.get("ledger") or self.resolve(e["head"], m, leds)[0]
            k = (led, e["side"])
            if k in out:
                out[k]["amount"] = r2(out[k]["amount"] + e["amount"])
            else:
                out[k] = {"ledger": led, "side": e["side"], "amount": r2(e["amount"])}
        return list(out.values())

    def assess(self, row: dict) -> str:
        """Status colour and reason (Standard part 5)."""
        vs = row.get("vouchers") or []
        if vs and all(v.get("posted") for v in vs):
            row["reason"] = "Posted to Tally" if any(v["posted"] != "in Tally already" for v in vs) else \
                "Already in Tally"
            return S.GREY
        if row.get("dup"):
            row["reason"] = f"Already in Tally: {row['dup']}"
            return S.GREY
        reds = [p["text"] for p in row.get("problems", []) if p["level"] == "red"]
        if reds:
            row["reason"] = reds[0]
            return S.RED
        if not vs:
            row["reason"] = "Nothing to post"
            return S.AMBER
        leds = MS.get(self.s, fetch=False)["ledgers"]
        names = {l["name"] for l in leds}
        m = self._map()
        unknown, guessed, missing = [], [], []
        for v in vs:
            if v.get("posted"):
                continue
            for e in v["entries"]:
                if e.get("ledger"):
                    if names and e["ledger"] not in names:
                        missing.append(e["ledger"])
                    continue
                led, sure = self.resolve(e["head"], m, leds)
                if not led:
                    unknown.append(e["head"])
                elif names and led not in names:
                    missing.append(led)
                elif not sure:
                    guessed.append((e["head"], led))
            try:
                check_entries([{"ledger": "x", "side": e["side"], "amount": e["amount"]} for e in v["entries"]])
            except VoucherError as err:
                row["reason"] = f"Does not add up: {err}"
                return S.RED
        if missing:
            row["reason"] = f"Not in Tally: {', '.join(dict.fromkeys(missing))} – create the ledger in Tally (then " \
                            "F5) or choose another"
            return S.RED
        if unknown:
            row["reason"] = f"{S.WORDS['needs_answer']}: choose the ledger for " + \
                            ", ".join(label(h) for h in dict.fromkeys(unknown))
            return S.AMBER
        asks = [p["text"] for p in row.get("problems", []) if p["level"] == "ask"]   # Accept does not clear these
        if asks:
            row["reason"] = f"{S.WORDS['needs_answer']}: {asks[0]}"
            return S.AMBER
        ambers = [p["text"] for p in row.get("problems", []) if p["level"] == "amber"]
        if ambers and not row.get("checked"):
            row["reason"] = "Please check: " + ambers[0]
            return S.AMBER
        if guessed and not row.get("checked"):
            row["reason"] = "Please check the ledger: " + "; ".join(f"{label(h)} → {l}" for h, l in
                                                                       dict.fromkeys(guessed))
            return S.AMBER
        row["reason"] = "Ready" + (f" ({row['notes'][0]})" if row.get("notes") else "")
        return S.GREEN

    def save_row(self, draft_id: int, row: dict) -> str:
        st = self.assess(row)
        self.s.db.x("UPDATE drafts SET payload=?, status=?, updated=? WHERE id=?",
                    (json.dumps(row), st, now(), draft_id))
        return st

    def reassess(self) -> None:
        for d in self.s.db.drafts(self.s.code, self.key):
            if d["status"] != S.GREY:
                self.save_row(d["id"], d["payload"])

    def _each(self, ids: list[int], change) -> int:
        n = 0
        for d in self.s.db.drafts(self.s.code, self.key):
            if d["id"] in ids and d["status"] != S.GREY:
                change(d["payload"])
                self.save_row(d["id"], d["payload"])
                n += 1
        return n

    # ------------------------------------------------------------------ ② check: staff actions
    def heads(self, ids: list[int]) -> list[dict]:
        """The heads in these drafts with the ledger each goes to now (for 'Choose ledger')."""
        m, leds = self._map(), MS.get(self.s)["ledgers"]
        out = {}
        for d in self.s.db.drafts(self.s.code, self.key):
            if d["id"] not in ids:
                continue
            for v in d["payload"].get("vouchers", []):
                for e in v["entries"]:
                    h = e["head"]
                    if h not in out:
                        led, sure = (e["ledger"], True) if e.get("ledger") else self.resolve(h, m, leds)
                        out[h] = {"head": h, "label": label(h), "ledger": led, "sure": sure}
        return list(out.values())

    def set_ledger(self, ids: list[int], head: str, ledger: str, remember: bool = True) -> int:
        if ledger not in MS.by_name(self.s):
            raise ValueError(f"'{ledger}' is not a ledger in {self.s.company.tally_name}'s Tally")
        if remember:
            self.set_map(head, ledger, True)
            self.s.db.log(self.s.code, self.key, "Ledger chosen (remembered)", f"{label(head)} -> {ledger}")
            self.reassess()
            return len(ids)

        def ch(row):
            for v in row.get("vouchers", []):
                for e in v["entries"]:
                    if e["head"] == head:
                        e["ledger"] = ledger
        n = self._each(ids, ch)
        self.s.db.log(self.s.code, self.key, "Ledger chosen", f"{n} entr(ies): {label(head)} -> {ledger}")
        return n

    def accept(self, ids: list[int]) -> int:
        """Staff checked: guessed ledgers are right (remembered) and the amber points are seen."""
        m, leds = self._map(), MS.get(self.s)["ledgers"]
        for d in self.s.db.drafts(self.s.code, self.key):
            if d["id"] in ids:
                for v in d["payload"].get("vouchers", []):
                    for e in v["entries"]:
                        if not e.get("ledger"):
                            led, sure = self.resolve(e["head"], m, leds)
                            if led and not sure:
                                self.set_map(e["head"], led, True)
                                m = self._map()
        n = self._each(ids, lambda row: row.update(checked=True))
        self.reassess()
        self.s.db.log(self.s.code, self.key, "Checked", f"{n} entr(ies)")
        return n

    def mark_in_tally(self, ids: list[int], note: str) -> int:
        n = self._each(ids, lambda row: row.update(dup=f"entered by hand ({note})"))
        self.s.db.log(self.s.code, self.key, "Marked as already in Tally", f"{n}: {note}")
        return n

    def remove(self, ids: list[int]) -> int:
        n = 0
        for i in ids:
            n += self.s.db.n("DELETE FROM drafts WHERE id=? AND company=? AND module=? AND status!=?",
                             (i, self.s.code, self.key, S.GREY))
        if n:
            self.s.db.log(self.s.code, self.key, "Removed from the desk", f"{n} entr(ies) (nothing in Tally changed)")
        return n

    # ------------------------------------------------------------------ ③ post
    def post(self, rows: list[dict], progress=None) -> PostResult:
        res = PostResult()
        rows = self.postable(rows)
        if not rows:
            return res
        t = self.s.tally()
        t.require_loaded()
        MS.refresh(self.s)
        names = MS.by_name(self.s)
        billwise = {n for n, l in names.items() if l.get("billwise")}
        m, leds = self._map(), MS.get(self.s)["ledgers"]
        for i, r in enumerate(rows, 1):
            d = next((x for x in self.s.db.drafts(self.s.code, self.key) if x["id"] == r["_id"]), None)
            if not d or d["status"] != S.GREEN:
                continue
            row = d["payload"]
            failed = None
            for v in row["vouchers"]:
                if v.get("posted"):
                    continue
                if progress:
                    progress(f"Posting {i} of {len(rows)} to {t.company}: {row.get('title', '')}")
                try:
                    entries = self.entries_of(v, m, leds)
                    narr = (v.get("narration") or row.get("title") or "") + " " + v["tag"]
                    party = next((e["ledger"] for e in entries if e["ledger"] in billwise), "") or entries[0]["ledger"]
                    xml = voucher_xml(v["vch_type"], v.get("date") or row["date"], entries, narr, party,
                                      v.get("reference", ""), billwise)
                    out = t.import_xml(xml)
                except (VoucherError, ValueError) as e:
                    out = {"ok": False, "LINEERROR": [str(e)]}
                if out["ok"]:
                    v["posted"] = now()[:16]
                    self.s.db.log(self.s.code, self.key, "Posted to Tally", f"{row.get('title', '')}: "
                                  f"{v['vch_type']} {sum(e['amount'] for e in entries if e['side'] == 'Dr'):,.2f}",
                                  str(out.get("LASTVCHID") or ""))
                    self.after_post(row, v)
                else:
                    failed = "; ".join(out["LINEERROR"]) or "Tally did not accept it (no reason given)"
                    self.s.db.log(self.s.code, self.key, "Tally refused", f"{row.get('title', '')}: {failed}")
                    break
            self.save_row(d["id"], row)
            if failed:
                res.failed.append((row, failed))
            else:
                res.posted.append(row)
                upto = self.s.db.get(f"upto:{self.s.code}:{self.key}") or ""
                if row.get("date", "") > upto:
                    self.s.db.set(f"upto:{self.s.code}:{self.key}", row["date"])
        return res

    def after_post(self, row: dict, v: dict) -> None:
        """A module may remember something once a voucher is in Tally."""

    # ------------------------------------------------------------------ for the screen
    def table(self) -> list[dict]:
        out = []
        m, leds = self._map(), MS.get(self.s, fetch=False)["ledgers"]
        for d in self.s.db.drafts(self.s.code, self.key):
            r = d["payload"]
            vs = []
            for v in r.get("vouchers", []):
                es = []
                for e in v["entries"]:
                    led, sure = (e["ledger"], True) if e.get("ledger") else self.resolve(e["head"], m, leds)
                    es.append({**e, "ledger": led, "sure": sure, "label": label(e["head"])})
                vs.append({**v, "entries": es})
            out.append({"id": d["id"], "status": d["status"], **{k: v for k, v in r.items() if k != "vouchers"},
                        "vouchers": vs, "count": len(vs)})
        return out

    # ------------------------------------------------------------------ ④ report
    def reports(self) -> list[dict]:
        """[{key, title, tip, ask?: [{name, title, kind: month|quarter|text, default}]}]"""
        return []

    def report(self, what: str = "", progress=None, **kw) -> dict:
        raise ValueError(f"{self.name}: no report '{what}'")

    # ------------------------------------------------------------------ helpers for modules
    def old_note(self, res) -> str:
        """Words for entries left out because they are before the year the desk works on."""
        n = res.get("old", 0) if hasattr(res, "get") else 0
        start = self.s.db.get(f"books_from:{self.s.code}") or ""
        return f" {n} dated before {start} left out (the desk works from {start})." if n else ""

    def books_upto(self) -> str:
        return self.s.db.get(f"upto:{self.s.code}:{self.key}") or ""

    @staticmethod
    def voucher(vch_type: str, date: str, narration: str, entries: list[dict], reference: str = "") -> dict:
        return {"vch_type": vch_type, "date": date, "narration": narration[:900], "reference": reference,
                "entries": [{"head": e["head"], **({"ledger": e["ledger"]} if e.get("ledger") else {}),
                             "side": e["side"], "amount": r2(e["amount"])} for e in entries if r2(e["amount"]) > 0]}
