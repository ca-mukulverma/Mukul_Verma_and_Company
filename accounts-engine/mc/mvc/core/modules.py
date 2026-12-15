"""Work modules (Sales, Bank, ...) without screens. Each follows the 4 standard steps:
  ① bring_in(path)  -> rows added as drafts of the CURRENT company (after the file guard)
  ② rows()          -> drafts with a status colour; check(row) gives the reasons
  ③ post(rows)      -> only green rows; one Tally import per row; posted rows turn grey; every post is logged
  ④ report()        -> files in the company's reports folder with the standard file name

The core module knows nothing about any client. Client packs give real readers/checks later; until then a module
shows its steps and explains what each step will do (so the screen layout is final from day one).
"""
from __future__ import annotations

from dataclasses import dataclass, field

from . import standard as S
from .session import Session


@dataclass
class StepText:
    bring_in: str = "Bring in the file for this month."
    check: str = "The app checks every row and suggests ledgers. Correct anything amber or red."
    post: str = "Only green rows are posted to Tally, after one confirm."
    report: str = "Make the report or the message for the client."


@dataclass
class PostResult:
    posted: list[dict] = field(default_factory=list)
    failed: list[tuple[dict, str]] = field(default_factory=list)


class WorkModule:
    key = ""
    texts = StepText()
    ready = False        # True once a client pack gives this module its real readers

    def __init__(self, session: Session):
        self.s = session

    @property
    def name(self) -> str:
        return S.menu_item(self.key).name

    # ① -------------------------------------------------------------------
    def bring_in(self, path: str, progress=None) -> dict:
        raise NotImplementedError(f"{self.name}: bringing in files is being built")

    # ② -------------------------------------------------------------------
    def rows(self) -> list[dict]:
        out = []
        for d in self.s.db.drafts(self.s.code, self.key):
            row = dict(d["payload"])
            row["_id"], row["_status"] = d["id"], d["status"]
            out.append(row)
        return out

    def counts(self) -> dict[str, int]:
        c = {S.GREEN: 0, S.AMBER: 0, S.RED: 0, S.GREY: 0}
        for r in self.rows():
            c[r["_status"]] = c.get(r["_status"], 0) + 1
        return c

    def month_status(self) -> str:
        c = self.counts()
        if c[S.RED]:
            return S.RED
        if c[S.AMBER]:
            return S.AMBER
        return S.GREEN

    # ③ -------------------------------------------------------------------
    def postable(self, rows: list[dict]) -> list[dict]:
        return [r for r in rows if r.get("_status") == S.GREEN]

    def voucher_xml(self, row: dict) -> str:
        return row.get("xml", "")

    def post(self, rows: list[dict], progress=None) -> PostResult:
        """Posts green rows of the CURRENT company only. Stops at once if the company is not open in Tally."""
        res = PostResult()
        rows = self.postable(rows)
        if not rows:
            return res
        t = self.s.tally()
        t.require_loaded()
        for i, r in enumerate(rows, 1):
            if progress:
                progress(f"Posting {i} of {len(rows)} to {t.company}")
            xml = self.voucher_xml(r)
            if not xml:
                res.failed.append((r, "Nothing to post for this row"))
                continue
            out = t.import_xml(xml)
            if out["ok"]:
                self.s.db.set_draft_status(r["_id"], S.GREY)
                ref = str(out.get("LASTVCHID") or "")
                self.s.db.log(self.s.code, self.key, "Posted to Tally", r.get("summary", ""), ref)
                res.posted.append(r)
            else:
                why = "; ".join(out["LINEERROR"]) or "Tally did not accept it (no reason given)"
                self.s.db.log(self.s.code, self.key, "Tally refused", f"{r.get('summary', '')}: {why}")
                res.failed.append((r, why))
        return res

    # ④ -------------------------------------------------------------------
    def report(self, progress=None) -> list[str]:
        raise NotImplementedError(f"{self.name}: reports are being built")


def make_module(key: str, session: Session, registry: dict | None = None) -> WorkModule:
    cls = (registry or {}).get(key)
    if cls is None:
        cls = type(f"{key.title()}Module", (WorkModule,), {"key": key})
    return cls(session)
