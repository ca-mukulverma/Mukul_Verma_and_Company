"""Bank (SOP section 4): statement -> Payment / Receipt / Contra entries in Tally, unclear lines to Suspense.

① Bring in   the bank's statement (Excel / CSV / PDF). It must belong to the open company: its account number must be
              one of this company's bank ledgers (from Tally). Lines already in Tally are found and shown grey.
              The statement's opening balance is compared with Tally's balance for that bank on that day.
② Check      every line gets a ledger from the bank memory (learnt from this company's Tally and from earlier
              posts). Green = sure. Amber = please check / choose a ledger, or send it to Suspense (SOP: a line whose
              narration is not clear goes to Suspense). ★ Split receipt: BMC / DFO payments with TDS, GST TDS,
              security deposit, withheld ... deducted.
③ Post       one voucher per line, narration = the bank's narration (with the UTR), so it can be searched later.
④ Report     the balance tie-up, and the Suspense list for Sourabh Dixit (see modules/suspense.py).
"""
from __future__ import annotations

import datetime as dt
import hashlib
import os
import re

from ..core import bankmemory as M
from ..core import masters as MS
from ..core import standard as S
from ..core.bankread import read_statement
from ..core.db import now
from ..core.modules import PostResult, StepText, WorkModule
from ..core.tally import TallyError
from ..core.vouchers import VoucherError, bank_entries, bank_vch_type, r2, voucher_xml

DUP_DAYS = 4


class NeedBank(Exception):
    """The statement does not say which bank account it is: staff choose the bank ledger."""
    def __init__(self, banks: list[str]):
        self.banks = banks
        super().__init__("Which bank is this statement for? Choose the bank ledger.")


def fy_start(d: dt.date) -> dt.date:
    return dt.date(d.year if d.month >= 4 else d.year - 1, 4, 1)


def line_id(bank_ledger: str, ln: dict) -> str:
    key = f"{bank_ledger}|{ln['date']}|{M.squash(ln['narration'])[:60]}|{ln['debit']:.2f}|{ln['credit']:.2f}|" \
          f"{ln.get('balance')}"
    return hashlib.sha1(key.encode()).hexdigest()[:16]


def kind_ledger(kind: str, narration: str, names: list[str]) -> str | None:
    """A ledger for narrations with no party (charges, interest, FD) when the memory has nothing yet."""
    up = [(n, n.upper()) for n in names]

    def first(*needles_any):
        for needles in needles_any:
            for n, u in up:
                if all(k in u for k in needles):
                    return n
        return None
    if kind == "BANK CHARGES":
        return first(("BANK", "CHARGE"))
    if kind == "GST ON BANK CHARGES":
        tax = "CGST" if "CGST" in narration.upper() else "SGST" if "SGST" in narration.upper() else "IGST"
        return first(("INPUT", tax, "9"), ("INPUT", tax))
    if kind == "INTEREST ON CC":
        return first(("BANK INTEREST",), ("INTEREST", "CC"))
    if kind == "FD INTEREST":
        return first(("INTEREST", "FD"), ("INTEREST", "DEPOSIT"))
    if kind in ("FD MADE", "FD CLOSED"):
        return first(("FDR",), ("FIXED DEPOSIT",), ("FD",))
    if kind in ("CASH DEPOSIT", "CASH WITHDRAWAL"):        # a Contra with the cash ledger
        return next((n for n, u in up if u in ("CASH", "CASH A/C", "CASH IN HAND", "CASH-IN-HAND")), None)
    if kind == "UPI COLLECTION":                          # UPI sales settled to the bank: Bank Dr / UPI A/c Cr
        return next((n for n, u in up if "UPI" in u and "CHARGE" not in u), None)
    return None


class BankModule(WorkModule):
    key = "bank"
    ready = True
    @property
    def texts(self) -> StepText:                 # the client's person and ★ buttons come from the client pack
        who = self.s.pack.contact or "the client"
        split = any(b.module == "bank" for b in self.s.pack.star_buttons)
        return StepText(
            bring_in="Bring in the bank statement for the month, as the bank gives it (Excel, CSV or PDF). The app "
                     "checks it is this company's bank, finds lines already in Tally, and compares the opening balance.",
            check="Green lines are sure. Amber: check the suggested ledger, choose one, or send the line to Suspense "
                  "when the narration is not clear." + (" ★ Split receipt for BMC / DFO payments with deductions."
                                                        if split else ""),
            post="Green lines are posted as Payment / Receipt / Contra with the bank's narration and UTR.",
            report=f"Balance tie-up with the statement, and the Suspense list for {who} (Excel / PDF / phone link). "
                   "Answers come back here and are cleared by a journal.")

    # ------------------------------------------------------------------ helpers
    def _masters(self):
        return MS.by_name(self.s)

    def _vouchers(self, d1: dt.date, d2: dt.date, progress=None) -> list[dict]:
        return self.s.tally().vouchers(d1, d2, progress)

    def _bank_for(self, accounts: list[str], chosen: str = "") -> str:
        """The bank ledger of THIS company for the statement's account number."""
        banks = MS.bank_ledgers(self.s)
        if chosen:
            if chosen not in banks:
                raise ValueError(f"{chosen} is not a bank ledger of {self.s.company.tally_name}")
            return chosen
        info = self.s.db.company_info(self.s.code)
        for acc in accounts:
            for b in info.get("banks", []):
                a = b.get("account") or ""
                if len(a) >= 8 and (acc.endswith(a) or a.endswith(acc)) and b["ledger"] in banks:
                    return b["ledger"]
        # another company's account? (the screen's file guard blocks this earlier; checked here too)
        for c in self.s.pack.companies:
            if c.code == self.s.code:
                continue
            for b in self.s.db.company_info(c.code).get("banks", []):
                a = b.get("account") or ""
                if len(a) >= 8 and any(acc.endswith(a) or a.endswith(acc) for acc in accounts):
                    raise ValueError(f"This statement is {c.tally_name}'s {b['ledger']}. Switch to {c.tally_name}.")
        raise NeedBank(banks)

    # ------------------------------------------------------------------ ① bring in
    def bring_in(self, path: str, bank_ledger: str = "", password: str = "", progress=None) -> dict:
        db, code = self.s.db, self.s.code
        if progress:
            progress("Reading the statement")
        st = read_statement(path, password)
        if progress:
            progress("Reading the ledgers from Tally")
        MS.refresh(self.s)
        bank = self._bank_for(st["accounts"], bank_ledger)
        first, last = st["period"]
        start = min(fy_start(first), fy_start(first) - dt.timedelta(days=365))
        if self.s.db.get(f"books_from:{code}"):
            start = max(start, dt.date.fromisoformat(self.s.db.get(f"books_from:{code}")))
        vouchers = self._vouchers(start, last + dt.timedelta(days=DUP_DAYS), progress)
        # memory from Tally (this company only)
        names = MS.by_name(self.s)
        banks_cash = set(MS.bank_ledgers(self.s)) | set(MS.cash_ledgers(self.s))
        learnt = M.fill_from_tally(db, code, vouchers, set(MS.bank_ledgers(self.s)), set(MS.suspense_ledgers(self.s)))
        # Tally balance for this bank on the day before the statement
        fy = fy_start(first)
        opening = names.get(bank, {}).get("opening", 0.0)
        moved = sum(a for v in vouchers if fy.isoformat() <= v["date"] < first.isoformat()
                    for l, a in v["lines"] if l == bank)
        tally_opening = r2(-(opening + moved))        # money in the bank = +, overdraft = -
        # lines already in Tally (same bank, same amount and direction, within a few days)
        entries = []
        for v in vouchers:
            amt = sum(a for l, a in v["lines"] if l == bank)
            if amt and (first - dt.timedelta(days=DUP_DAYS)).isoformat() <= v["date"] <= \
                    (last + dt.timedelta(days=DUP_DAYS)).isoformat():
                entries.append({**v, "amt": r2(-amt), "used": False})       # + = money into the bank
        have = {d["payload"].get("line_id") for d in db.drafts(code, self.key)}
        sid = db.x("INSERT INTO statements(company,bank_ledger,file,first,last,opening,closing,tally_opening,lines,at,by)"
                   " VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                   (code, bank, os.path.basename(path), first.isoformat(), last.isoformat(), st["opening"],
                    st["closing"], tally_opening, len(st["lines"]), now(), db.user))
        added = dup = skipped = 0
        for ln in st["lines"]:
            lid = line_id(bank, ln)
            if lid in have:
                skipped += 1
                continue
            signed = r2(ln["credit"] - ln["debit"])
            match = self._pair(ln, signed, entries)
            row = {
                "line_id": lid, "statement": sid, "bank_ledger": bank, "date": ln["date"].isoformat(),
                "narration": ln["narration"], "ref": ln.get("ref", ""), "debit": ln["debit"], "credit": ln["credit"],
                "balance": ln.get("balance"), "balance_ok": ln.get("balance_ok", True),
                "direction": "IN" if ln["credit"] else "OUT", "amount": ln["credit"] or ln["debit"],
                "ledger": "", "vch_type": "", "confidence": "", "note": "", "to_suspense": False, "splits": [],
                "remember": True, "dup": "",
            }
            if match:
                row["dup"] = f"{match['type']} {match['number']} dt {match['date']}"
                dup += 1
            else:
                self._suggest(row, names, banks_cash)
            st_ = self._assess(row, names)
            db.add_draft(code, self.key, "line", row, st_)
            added += 1
        ok_open = st["opening"] is not None and abs(abs(st["opening"]) - abs(tally_opening)) < 1
        db.x("UPDATE statements SET lines=? WHERE id=?", (added, sid))
        msg = (f"{added} lines from {first:%d-%b-%Y} to {last:%d-%b-%Y} for {bank}. "
               f"{dup} already in Tally (grey)." + (f" {skipped} were brought in before." if skipped else ""))
        if st["opening"] is not None:
            msg += (f"\nOpening balance: statement {st['opening']:,.2f}, Tally {tally_opening:,.2f} – "
                    + ("matches." if ok_open else "DOES NOT MATCH: check entries before this statement."))
        db.log(code, self.key, "Statement brought in", f"{os.path.basename(path)}: {msg}")
        return {"message": msg, "added": added, "duplicates": dup, "bank": bank, "opening_ok": ok_open,
                "opening": st["opening"], "tally_opening": tally_opening, "learnt": learnt, "statement": sid}

    @staticmethod
    def _pair(ln: dict, signed: float, entries: list[dict]) -> dict | None:
        best, score = None, -1
        d = ln["date"]
        for e in entries:
            if e["used"] or abs(e["amt"] - signed) > 0.005:
                continue
            gap = abs((dt.date.fromisoformat(e["date"]) - d).days)
            if gap > DUP_DAYS:
                continue
            sc = 10 - gap
            ref = (ln.get("ref") or "").upper()
            if ref and len(ref) >= 8 and ref in (e.get("narration") or "").upper().replace(" ", ""):
                sc += 20
            if sc > score:
                best, score = e, sc
        if best:
            best["used"] = True
        return best

    def _suggest(self, row: dict, names: dict, banks_cash: set[str]) -> None:
        sg = M.suggest(self.s.db, self.s.code, row, set(names))
        if not sg:
            k = M.kind_of(row["narration"])
            if not k and row["direction"] == "IN" and re.search(r"PAYTM|\bUPI\b|PHONEPE|BHARATPE|GPAY|SETTL",
                                                                 row["narration"].upper()):
                k = "UPI COLLECTION"
            led = kind_ledger(k, row["narration"], list(names)) if k else None
            if led:
                sg = {"ledger": led, "vch_type": "", "confidence": "Medium", "note": f"looks like {k.lower()}"}
        if sg:
            row["ledger"], row["confidence"], row["note"] = sg["ledger"], sg["confidence"], sg["note"]
        row["vch_type"] = bank_vch_type(row, row["ledger"] in banks_cash) if row["ledger"] else ""

    def _assess(self, row: dict, names: dict) -> str:
        """Status colour + reason (Standard part 5)."""
        if row.get("posted"):
            row["reason"] = f"Posted to Tally {row.get('posted')}"
            return S.GREY
        if row.get("dup"):
            row["reason"] = f"Already in Tally: {row['dup']}"
            return S.GREY
        if row.get("splits"):
            missing = [sp["ledger"] for sp in row["splits"] if sp["ledger"] not in names]
            if missing:
                row["reason"] = f"Not in Tally: {', '.join(missing)}"
                return S.RED
            try:
                bank_entries(row, row["bank_ledger"], splits=row["splits"])
            except VoucherError as e:
                row["reason"] = f"Split does not add up: {e}"
                return S.RED
            row["reason"] = "Split receipt ready"
            return S.GREEN
        if row["ledger"] and row["ledger"] not in names:
            row["reason"] = f"Ledger '{row['ledger']}' is not in Tally"
            return S.RED
        if not row.get("balance_ok", True) and not row.get("checked"):
            row["reason"] = "Amount does not explain the balance change on the statement – check the statement"
            return S.AMBER
        if row.get("to_suspense"):
            row["reason"] = f"To Suspense (not clear) – will be on the list for {self.s.pack.contact or 'the client'}"
            return S.GREEN
        if not row["ledger"]:
            row["reason"] = f"{S.WORDS['needs_answer']}: choose a ledger, or send to Suspense"
            return S.AMBER
        if row.get("confidence") == "High" or row.get("checked"):
            row["reason"] = row.get("note") or "Checked"
            return S.GREEN
        row["reason"] = f"Please check: {row.get('note') or 'suggested'}"
        return S.AMBER

    # ------------------------------------------------------------------ ② check: staff actions
    def _update(self, ids: list[int], change) -> int:
        names = self._masters()
        banks_cash = set(MS.bank_ledgers(self.s)) | set(MS.cash_ledgers(self.s))
        n = 0
        for d in self.s.db.drafts(self.s.code, self.key):
            if d["id"] not in ids or d["status"] == S.GREY:
                continue
            row = d["payload"]
            change(row)
            if row.get("ledger"):
                row["vch_type"] = bank_vch_type(row, row["ledger"] in banks_cash)
            st = self._assess(row, names)
            self.s.db.x("UPDATE drafts SET payload=?, status=?, updated=? WHERE id=?",
                        (__import__("json").dumps(row), st, now(), d["id"]))
            n += 1
        return n

    def set_ledger(self, ids: list[int], ledger: str, remember: bool = True) -> int:
        if ledger not in self._masters():
            raise ValueError(f"'{ledger}' is not a ledger in {self.s.company.tally_name}'s Tally")

        def ch(row):
            row.update(ledger=ledger, confidence="Chosen", note="chosen by " + self.s.db.user, checked=True,
                       to_suspense=False, splits=[], remember=remember)
        n = self._update(ids, ch)
        self.s.db.log(self.s.code, self.key, "Ledger chosen", f"{n} line(s) -> {ledger}")
        return n

    def accept(self, ids: list[int]) -> int:
        """Staff agree with the amber suggestion / checked the statement amount."""
        return self._update(ids, lambda row: row.update(checked=True))

    def to_suspense(self, ids: list[int]) -> int:
        sus = MS.suspense_ledger(self.s)
        if not sus:
            raise ValueError("No Suspense ledger found in Tally (a ledger under 'Suspense A/c'). Create it first.")

        def ch(row):
            row.update(ledger=sus, to_suspense=True, splits=[], confidence="", note="", remember=False)
        n = self._update(ids, ch)
        self.s.db.log(self.s.code, self.key, "Sent to Suspense", f"{n} line(s)")
        return n

    def set_split(self, draft_id: int, splits: list[dict]) -> int:
        """★ Split receipt: splits = [{ledger, side, amount, bill_ref?}] besides the bank line."""
        clean = [{"ledger": sp["ledger"], "side": sp.get("side", "Cr"), "amount": r2(sp["amount"]),
                  "bill_ref": sp.get("bill_ref", "")} for sp in splits if r2(sp.get("amount")) > 0]

        def ch(row):
            row.update(splits=clean, to_suspense=False, checked=True,
                       ledger=next((sp["ledger"] for sp in clean if sp["side"] == ("Cr" if row["credit"] else "Dr")),
                                   row.get("ledger", "")))
        n = self._update([draft_id], ch)
        self.s.db.log(self.s.code, self.key, "Split receipt", f"line {draft_id}: {len(clean)} parts")
        return n

    @staticmethod
    def split_template(row: dict, party: str, gross: float, deductions: dict[str, float]) -> list[dict]:
        """Receipt from a department: party Cr gross; each deduction ledger Dr its amount; bank gets the net."""
        out = [{"ledger": party, "side": "Cr", "amount": r2(gross)}]
        for led, amt in deductions.items():
            if r2(amt) > 0:
                out.append({"ledger": led, "side": "Dr", "amount": r2(amt)})
        return out

    def mark_in_tally(self, ids: list[int], note: str) -> int:
        """Staff found the entry made by hand in Tally: nothing will be posted for it."""
        n = self._update(ids, lambda row: row.update(dup=f"entered by hand ({note})"))
        self.s.db.log(self.s.code, self.key, "Marked as already in Tally", f"{n} line(s): {note}")
        return n

    def remove_lines(self, ids: list[int]) -> int:
        n = 0
        for i in ids:
            n += 1
            self.s.db.x("DELETE FROM drafts WHERE id=? AND company=? AND module=? AND status!=?",
                        (i, self.s.code, self.key, S.GREY))
        return n

    # ------------------------------------------------------------------ ③ post
    def voucher_xml(self, row: dict) -> str:
        names = self._masters()
        billwise = {n for n, l in names.items() if l.get("billwise")}
        entries = bank_entries(row, row["bank_ledger"], row.get("ledger", ""), row.get("splits") or None)
        party = next((e["ledger"] for e in entries if e["ledger"] != row["bank_ledger"]), "")
        vt = row.get("vch_type") or bank_vch_type(row, False)
        if row.get("splits"):
            vt = "Receipt" if row["credit"] else "Payment"
        narr = row["narration"]
        if row.get("ref") and row["ref"] not in narr.replace(" ", ""):
            narr += f" | UTR {row['ref']}"
        return voucher_xml(vt, row["date"], entries, narr, party, row.get("ref", ""), billwise)

    def post(self, rows: list[dict], progress=None) -> PostResult:
        res = super().post(rows, progress)
        for r in res.posted:
            d = next((x for x in self.s.db.drafts(self.s.code, self.key) if x["id"] == r["_id"]), None)
            if not d:
                continue
            row = d["payload"]
            row["posted"] = now()[:10]
            row["reason"] = f"Posted to Tally {row['posted']}"
            self.s.db.x("UPDATE drafts SET payload=? WHERE id=?", (__import__("json").dumps(row), d["id"]))
            if row.get("remember") and not row.get("to_suspense") and row.get("ledger"):
                M.learn_line(self.s.db, self.s.code, row, row["ledger"], row.get("vch_type", ""), "DESK")
        return res

    # ------------------------------------------------------------------ ④ report
    def tie_up(self, statement_id: int | None = None) -> dict:
        """Statement closing vs Tally's balance for that bank on the statement's last day."""
        db = self.s.db
        r = db.q("SELECT * FROM statements WHERE company=? " + ("AND id=? " if statement_id else "")
                 + "ORDER BY id DESC LIMIT 1", (self.s.code, statement_id) if statement_id else (self.s.code,))
        if not r:
            return {"ok": False, "message": "No statement brought in yet."}
        st = dict(r[0])
        last = dt.date.fromisoformat(st["last"])
        MS.refresh(self.s)
        names = self._masters()
        fy = fy_start(last)
        vouchers = self._vouchers(fy, last)
        moved = sum(a for v in vouchers for l, a in v["lines"] if l == st["bank_ledger"])
        tally_close = r2(-(names.get(st["bank_ledger"], {}).get("opening", 0.0) + moved))
        pend = [d for d in db.drafts(self.s.code, self.key)
                if d["payload"].get("statement") == st["id"] and d["status"] != S.GREY]
        ok = st["closing"] is not None and abs(abs(st["closing"]) - abs(tally_close)) < 1
        msg = (f"{st['bank_ledger']} on {last:%d-%b-%Y}: statement {st['closing'] or 0:,.2f}, Tally {tally_close:,.2f}"
               f" – {'matches' if ok else 'does not match'}. Lines not yet posted: {len(pend)}.")
        db.log(self.s.code, self.key, "Balance tie-up", msg)
        return {"ok": ok, "message": msg, "statement": st, "tally_closing": tally_close, "pending": len(pend)}

    def report(self, progress=None) -> list[str]:
        from . import suspense
        out = suspense.SuspenseBook(self.s).make_list(progress=progress)
        return [out["xlsx"]] + ([out["pdf"]] if out.get("pdf") else [])
