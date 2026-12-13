"""Suspense (SOP section 4): the monthly list for Sourabh Dixit, his answers, and clearing.

Where the entries come from: this company's Tally. Every Payment / Receipt / Contra with a line in a ledger under
'Suspense A/c' is an entry (whether the desk or a person posted it). Each gets a reference S<n>.

How Sourabh answers (either way):
  * the Excel list (or its PDF) on WhatsApp: he writes 'what it is' against each line and sends it back -> Bring in;
  * the phone link from the MV Company app (/s/...): he taps the kind of entry and the party / ledger.

Clearing (SOP: 'shift the entry to the right party ledger'): a NEW journal, never a change to the old voucher
(the Tally extension refuses changes):
  money went out (Suspense Dr):  <ledger> Dr / Suspense Cr
  money came in  (Suspense Cr):  Suspense Dr / <ledger> Cr
dated the same day as the bank entry, narration '[MVC S12] Suspense cleared: ...'. The answer is also remembered, so
the next statement's same party is suggested at once.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re

from ..core import bankmemory as M
from ..core import central
from ..core import masters as MS
from ..core.db import now
from ..core.vouchers import r2, voucher_xml

OPEN = ("OPEN", "ASKED", "ANSWERED")
TAG = re.compile(r"\[MVC S(\d+)\]")


def fy_start(d: dt.date) -> dt.date:
    return dt.date(d.year if d.month >= 4 else d.year - 1, 4, 1)


class SuspenseBook:
    def __init__(self, session):
        self.s = session

    @property
    def code(self) -> str:
        return self.s.code

    # ------------------------------------------------------------------ entries from Tally
    def refresh(self, since: dt.date | None = None, progress=None) -> dict:
        today = dt.date.today()
        since = since or fy_start(today)
        MS.refresh(self.s)
        sus = set(MS.suspense_ledgers(self.s))
        banks = set(MS.bank_ledgers(self.s)) | set(MS.cash_ledgers(self.s))
        if not sus:
            return {"found": 0, "message": "No ledger under 'Suspense A/c' in Tally."}
        vouchers = self.s.tally().vouchers(since, today, progress)
        db = self.s.db
        found, cleared = 0, 0
        seen_keys = set()
        for v in vouchers:
            lines = [(l, a) for l, a in v["lines"] if l in sus]
            if not lines:
                continue
            m = TAG.search(v.get("narration") or "")
            if v["type"] not in ("Payment", "Receipt", "Contra") or m:
                if m:                                        # a desk clearing journal (maybe by someone else)
                    cleared += db.n("UPDATE suspense_items SET status='CLEARED', cleared_ref=COALESCE(cleared_ref,?) "
                                    "WHERE id=? AND company=? AND status!='CLEARED'",
                                    (f"{v['type']} {v['number']}", int(m.group(1)), self.code))
                continue
            amt = sum(a for _, a in lines)
            bank = next((l for l, _ in v["lines"] if l in banks), "")
            seen_keys.add(v["key"])
            found += 1
            db.x("INSERT INTO suspense_items(company,tally_key,date,vch_type,vch_no,bank,sus_ledger,narration,amount,"
                 "direction) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(company,tally_key) DO UPDATE SET "
                 "date=excluded.date, vch_no=excluded.vch_no, bank=excluded.bank, sus_ledger=excluded.sus_ledger, "
                 "narration=excluded.narration, amount=excluded.amount, direction=excluded.direction",
                 (self.code, v["key"], v["date"], v["type"], v["number"], bank, lines[0][0], v.get("narration", ""),
                  r2(abs(amt)), "OUT" if amt < 0 else "IN"))
        # an entry no longer in Tally (deleted / changed there by hand) is not asked any more
        for r in db.q("SELECT id, tally_key FROM suspense_items WHERE company=? AND status IN ('OPEN','ASKED','ANSWERED')"
                      " AND date>=?", (self.code, since.isoformat())):
            if r["tally_key"] not in seen_keys:
                db.x("UPDATE suspense_items SET status='GONE', note='not in Tally any more' WHERE id=?", (r["id"],))
        db.log(self.code, "bank", "Suspense entries read from Tally", f"{found} entries")
        return {"found": found, "message": f"{found} Suspense entries in Tally since {since:%d-%b-%Y}."}

    def items(self, status: tuple = OPEN) -> list[dict]:
        marks = ",".join("?" * len(status))
        rows = self.s.db.q(f"SELECT * FROM suspense_items WHERE company=? AND status IN ({marks}) ORDER BY date, id",
                           (self.code, *status))
        out = []
        for r in rows:
            d = dict(r)
            d["ref"] = f"S{d['id']}"
            out.append(d)
        return out

    def summary(self) -> dict:
        rows = self.s.db.q("SELECT status, COUNT(*) n, SUM(amount) amt FROM suspense_items WHERE company=? "
                           "GROUP BY status", (self.code,))
        return {r["status"]: {"count": r["n"], "amount": r2(r["amt"])} for r in rows}

    # ------------------------------------------------------------------ the list for Sourabh
    def make_list(self, progress=None) -> dict:
        from openpyxl import Workbook
        from openpyxl.styles import Alignment, Font, PatternFill
        items = [i for i in self.items(("OPEN", "ASKED"))]
        comp = self.s.company
        info = self.s.db.company_info(self.code)
        wb = Workbook()
        ws = wb.active
        ws.title = "Suspense"
        ws.append([comp.tally_name])
        ws.append([f"GSTIN {info.get('gstin') or ''}"])
        ws.append([f"Bank entries we could not identify – please write what each one is (party / purpose) in the "
                   f"yellow column and send this file back. Made on {dt.date.today():%d-%b-%Y}."])
        ws.append([])
        head = ["Ref", "Date", "Bank", "Narration (as in the bank statement)", "Amount", "In / Out",
                "What is it? (party / purpose)"]
        ws.append(head)
        for c in ws[5]:
            c.font = Font(bold=True)
        ws["A1"].font = Font(bold=True, size=13)
        yellow = PatternFill("solid", fgColor="FFF4C2")
        total_in = total_out = 0.0
        for i in items:
            ws.append([i["ref"], dt.date.fromisoformat(i["date"]), i["bank"], i["narration"], i["amount"],
                       "Money in" if i["direction"] == "IN" else "Money out", ""])
            ws.cell(ws.max_row, 2).number_format = "DD-MMM-YYYY"
            ws.cell(ws.max_row, 5).number_format = "#,##0.00"
            ws.cell(ws.max_row, 7).fill = yellow
            ws.cell(ws.max_row, 4).alignment = Alignment(wrap_text=True, vertical="top")
            if i["direction"] == "IN":
                total_in += i["amount"]
            else:
                total_out += i["amount"]
        ws.append([])
        ws.append(["", "", "", "Total money out", r2(total_out)])
        ws.append(["", "", "", "Total money in", r2(total_in)])
        for col, w in zip("ABCDEFG", (8, 13, 22, 60, 14, 11, 40)):
            ws.column_dimensions[col].width = w
        month = dt.date.today().strftime("%Y-%m")
        xlsx = self.s.db.out_path(self.code, "Suspense", month, "xlsx")
        wb.save(xlsx)
        pdf = self._pdf(items, month)
        stamp = now()
        for i in items:
            self.s.db.x("UPDATE suspense_items SET status='ASKED', note=COALESCE(note,'') WHERE id=? AND status='OPEN'",
                        (i["id"],))
        self.s.db.set(f"suspense_list_at:{self.code}", stamp)
        self.s.db.log(self.code, "bank", "Suspense list made", f"{len(items)} entries: {os.path.basename(xlsx)}")
        caption = (f"{comp.tally_name}: {len(items)} bank entries could not be identified "
                   f"(money out {total_out:,.2f}, money in {total_in:,.2f}). Please write against each one what it "
                   f"is and send the file back.")
        return {"xlsx": xlsx, "pdf": pdf, "count": len(items), "caption": caption}

    def _pdf(self, items: list[dict], month: str) -> str | None:
        try:
            from reportlab.lib import colors
            from reportlab.lib.pagesizes import A4, landscape
            from reportlab.lib.styles import getSampleStyleSheet
            from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
        except ImportError:
            return None
        path = self.s.db.out_path(self.code, "Suspense", month, "pdf")
        st = getSampleStyleSheet()
        doc = SimpleDocTemplate(path, pagesize=landscape(A4), leftMargin=28, rightMargin=28, topMargin=28,
                                bottomMargin=28)
        info = self.s.db.company_info(self.code)
        body = [Paragraph(f"<b>{self.s.company.tally_name}</b>", st["Title"]),
                Paragraph(f"GSTIN {info.get('gstin') or ''} · Suspense entries – please tell what each one is · "
                          f"{dt.date.today():%d-%b-%Y}", st["Normal"]), Spacer(1, 10)]
        data = [["Ref", "Date", "Bank", "Narration", "Amount", "In/Out", "What is it?"]]
        for i in items:
            data.append([i["ref"], dt.date.fromisoformat(i["date"]).strftime("%d-%b-%Y"), Paragraph(i["bank"] or "",
                         st["BodyText"]), Paragraph(i["narration"] or "", st["BodyText"]), f"{i['amount']:,.2f}",
                         "In" if i["direction"] == "IN" else "Out", ""])
        t = Table(data, colWidths=[36, 62, 90, 300, 70, 40, 180], repeatRows=1)
        t.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.4, colors.grey),
                               ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#EEF2F8")),
                               ("VALIGN", (0, 0), (-1, -1), "TOP"), ("ALIGN", (4, 1), (4, -1), "RIGHT"),
                               ("FONTSIZE", (0, 0), (-1, -1), 8)]))
        body.append(t)
        doc.build(body)
        return path

    # ------------------------------------------------------------------ answers
    def _answer(self, item_id: int, text: str, ledger: str | None, by: str) -> bool:
        names = MS.names(self.s)
        led = ledger if ledger in names else M.find_ledger(text, names)
        n = self.s.db.n("UPDATE suspense_items SET status='ANSWERED', answer=?, ledger=?, answered_by=?, answered_at=? "
                        "WHERE id=? AND company=? AND status IN ('OPEN','ASKED','ANSWERED')",
                        (text, led or "", by, now(), item_id, self.code))
        return bool(n)

    def read_reply(self, path: str) -> dict:
        """Sourabh's filled Excel: the 'What is it?' column against each Ref."""
        from openpyxl import load_workbook
        ws = load_workbook(path, data_only=True).worksheets[0]
        rows = [list(r) for r in ws.iter_rows(values_only=True)]
        hi = next((i for i, r in enumerate(rows[:30]) if r and str(r[0] or "").strip().lower() == "ref"), None)
        if hi is None:
            raise ValueError("This is not the Suspense list made by the desk (no 'Ref' column).")
        head = [str(c or "").lower() for c in rows[hi]]
        ac = next((j for j, c in enumerate(head) if "what" in c), len(head) - 1)
        got = matched = 0
        mine = {i["ref"]: i for i in self.items()}
        for r in rows[hi + 1:]:
            ref = str((r or [None])[0] or "").strip().upper()
            text = str(r[ac] or "").strip() if r and len(r) > ac else ""
            if not re.fullmatch(r"S\d+", ref) or not text:
                continue
            got += 1
            if ref in mine and self._answer(mine[ref]["id"], text, None, "reply sheet"):
                matched += 1
        self.s.db.log(self.code, "bank", "Suspense answers brought in", f"{matched} of {got} answers")
        return {"answers": got, "matched": matched,
                "message": f"{matched} answers taken" + (f" ({got - matched} were for entries already cleared or of "
                                                         f"another company)" if got > matched else "") + "."}

    def answer(self, item_id: int, text: str, ledger: str = "") -> bool:
        ok = self._answer(item_id, text, ledger or None, self.s.db.user)
        self.s.db.log(self.code, "bank", "Suspense answer typed", f"S{item_id}: {text} -> {ledger}")
        return ok

    def set_ledger(self, item_id: int, ledger: str) -> None:
        if ledger not in MS.names(self.s):
            raise ValueError(f"'{ledger}' is not a ledger in Tally")
        self.s.db.x("UPDATE suspense_items SET ledger=?, status='ANSWERED', answer=COALESCE(answer,?) WHERE id=? "
                    "AND company=? AND status IN ('OPEN','ASKED','ANSWERED')", (ledger, "chosen", item_id, self.code))

    def explain(self, ids: list[int], note: str) -> int:
        """Cleared by hand in Tally / parked by Mukul Sir: no longer asked."""
        n = 0
        for i in ids:
            n += self.s.db.n("UPDATE suspense_items SET status='EXPLAINED', note=? WHERE id=? AND company=?",
                             (note, i, self.code))
        self.s.db.log(self.code, "bank", "Suspense explained", f"{n} entries: {note}")
        return n

    # ------------------------------------------------------------------ phone link (MV Company app)
    def publish_link(self) -> dict:
        items = self.items(("OPEN", "ASKED"))
        body = {"company": self.s.company.tally_name,
                "items": [{"ref": i["ref"], "date": i["date"], "amount": i["amount"], "direction": i["direction"],
                           "narration": (i["narration"] or "")[:200], "bank": (i["bank"] or "")[:60]}
                          for i in items[:300]],
                "natures": MS.natures(self.s)}
        res = central.call(self.s, "POST", "/api/desk/suspense", body)
        self.s.db.set(f"suspense_link:{self.code}", res.get("url", ""))
        self.s.db.log(self.code, "bank", "Suspense phone link sent", f"{len(body['items'])} entries")
        return {"url": res.get("url", ""), "count": len(body["items"])}

    def fetch_link_answers(self) -> dict:
        res = central.call(self.s, "GET", "/api/desk/suspense/answers")
        got = []
        for a in res.get("answers", []):
            m = re.fullmatch(r"S(\d+)", a.get("ref", ""))
            if not m:
                continue
            text = " – ".join(x for x in (a.get("nature"), a.get("ledger"), a.get("note")) if x)
            if self._answer(int(m.group(1)), text, a.get("ledger") or None, "phone link"):
                got.append(a["ref"])
        if got:
            central.call(self.s, "POST", "/api/desk/suspense/ack", {"refs": got})
            self.s.db.log(self.code, "bank", "Suspense answers from the phone link", f"{len(got)} answers")
        return {"answers": len(got)}

    # ------------------------------------------------------------------ clearing
    def journal_xml(self, item: dict, ledger: str, suspense_ledger: str) -> str:
        amt = r2(item["amount"])
        if item["direction"] == "OUT":
            entries = [{"ledger": ledger, "side": "Dr", "amount": amt},
                       {"ledger": suspense_ledger, "side": "Cr", "amount": amt}]
        else:
            entries = [{"ledger": suspense_ledger, "side": "Dr", "amount": amt},
                       {"ledger": ledger, "side": "Cr", "amount": amt}]
        names = MS.by_name(self.s)
        billwise = {n for n, l in names.items() if l.get("billwise")}
        narr = (f"[MVC S{item['id']}] Suspense cleared: {item['vch_type']} {item['vch_no']} dt "
                f"{dt.date.fromisoformat(item['date']):%d-%b-%Y} {item['bank']} – {(item['narration'] or '')[:150]}"
                f" – as told: {(item.get('answer') or '')[:120]}")
        return voucher_xml("Journal", item["date"], entries, narr, ledger, "", billwise)

    def clear(self, ids: list[int], progress=None) -> dict:
        t = self.s.tally()
        t.require_loaded()
        names = MS.by_name(self.s)
        sus_names = set(MS.suspense_ledgers(self.s))
        done, failed = [], []
        for it in [i for i in self.items(("ANSWERED",)) if i["id"] in ids]:
            if progress:
                progress(f"Clearing {it['ref']}")
            led = it.get("ledger") or ""
            if led not in names:
                failed.append((it["ref"], "choose a ledger that is in Tally"))
                continue
            if led in sus_names:
                failed.append((it["ref"], "the answer is a Suspense ledger"))
                continue
            sus = self._suspense_of(it) or MS.suspense_ledger(self.s)
            out = t.import_xml(self.journal_xml(it, led, sus))
            if out["ok"]:
                self.s.db.x("UPDATE suspense_items SET status='CLEARED', cleared_at=?, cleared_ref=? WHERE id=?",
                            (now(), f"Journal {out.get('LASTVCHID') or ''}".strip(), it["id"]))
                M.learn_line(self.s.db, self.code, {"narration": it["narration"], "date": it["date"],
                                                    "credit": it["amount"] if it["direction"] == "IN" else 0,
                                                    "debit": it["amount"] if it["direction"] == "OUT" else 0},
                             led, "Receipt" if it["direction"] == "IN" else "Payment", "SUSPENSE")
                self.s.db.log(self.code, "bank", "Suspense cleared", f"{it['ref']} {it['amount']:,.2f} -> {led}",
                              str(out.get("LASTVCHID") or ""))
                done.append(it["ref"])
            else:
                why = "; ".join(out["LINEERROR"]) or "Tally did not accept it"
                self.s.db.log(self.code, "bank", "Tally refused", f"{it['ref']}: {why}")
                failed.append((it["ref"], why))
        return {"cleared": done, "failed": failed}

    @staticmethod
    def _suspense_of(item: dict) -> str | None:
        """The suspense ledger the original entry used (a company may have more than one)."""
        return item.get("sus_ledger") or None
