"""The working session: which client pack, which company is open, and the Tally link for it.

Rules from the Standard:
  * staff always work in ONE company at a time; switching is explicit (never automatic from a file);
  * every Tally call is made for the current company by name;
  * switching while drafts are unposted keeps them as drafts of their own company.
"""
from __future__ import annotations

import dataclasses
from dataclasses import dataclass

from . import guards
from .db import DB
from .pack import ClientPack, CompanySpec
from .tally import CompanyNotLoaded, Tally, TallyError, TallyNotReachable, loaded_companies, same_company


@dataclass
class TallyStatus:
    state: str          # "loaded" | "not_loaded" | "no_tally"
    text: str
    loaded: list[str]


class Session:
    def __init__(self, pack: ClientPack, db: DB):
        self.base_pack, self.db = pack, db
        self.pack = self._with_names(pack)
        codes = [c.code for c in pack.companies]
        for c in codes:
            db.company_dir(c)          # Standard part 8: every company has its folders
        allowed = db.allowed_companies(db.user, codes)
        if not allowed:
            raise PermissionError(f"{db.user} is not allowed to open any company of {pack.app_name}")
        self.allowed = allowed
        for c in codes:                # the pack's starting date, until Settings changes it
            if pack.books_from and not db.get(f"books_from:{c}"):
                db.set(f"books_from:{c}", pack.books_from)
        last = db.get("last_company")
        self.code = last if last in allowed else allowed[0]

    # ----------------------------------------------------------------- the company name as it is in Tally
    def _with_names(self, pack: ClientPack) -> ClientPack:
        """Settings may give the exact company name as Tally has it (when it differs from the pack's)."""
        comps = tuple(dataclasses.replace(c, tally_name=(self.db.get(f"tally_name:{c.code}") or c.tally_name))
                      for c in pack.companies)
        return dataclasses.replace(pack, companies=comps)

    def set_tally_name(self, code: str, name: str) -> None:
        self.base_pack.company(code)                      # must be a company of this desk
        name = " ".join((name or "").split())
        self.db.set(f"tally_name:{code}", name or None)
        self.pack = self._with_names(self.base_pack)
        self.db.log(code, "settings", "Company name in Tally set", name or "(the desk's own name)")

    # ----------------------------------------------------------------- company
    @property
    def company(self) -> CompanySpec:
        return self.pack.company(self.code)

    @property
    def tally_url(self) -> str:
        return self.db.get("tally_url", "http://localhost:9000")

    def names(self) -> dict[str, str]:
        return {c.code: c.tally_name for c in self.pack.companies}

    def switch(self, code: str) -> None:
        if code not in self.allowed:
            raise PermissionError(f"{self.db.user} may not open {self.pack.company(code).tally_name}")
        if code == self.code:
            return
        old = self.code
        self.code = code
        self.db.set("last_company", code)
        self.db.log(code, None, "Switched company", f"from {self.pack.company(old).tally_name}")

    # ----------------------------------------------------------------- Tally
    def tally(self, code: str | None = None) -> Tally:
        """The Tally link for a company, named exactly as Tally has it loaded (e.g. with '- (from 1-Apr-25)')."""
        t = Tally(self.tally_url, self.pack.company(code or self.code).tally_name)
        try:
            hit = next((n for n in loaded_companies(self.tally_url, timeout=15) if same_company(n, t.company)), None)
            if hit:
                t.company = hit
        except TallyError:
            pass
        return t

    def tally_status(self, code: str | None = None) -> TallyStatus:
        name = self.pack.company(code or self.code).tally_name
        try:
            names = loaded_companies(self.tally_url, timeout=15)
        except TallyNotReachable:
            return TallyStatus("no_tally", "Tally not open", [])
        except TallyError as e:
            return TallyStatus("no_tally", f"Tally problem: {e}", [])
        if any(same_company(n, name) for n in names):
            return TallyStatus("loaded", "Tally: ✓ loaded", names)
        return TallyStatus("not_loaded", "Tally: ✖ not loaded", names)

    def refresh_company_facts(self, progress=None) -> dict[str, str]:
        """Read GSTIN + bank accounts for every company that is open in Tally. Returns code -> result text."""
        out = {}
        for c in self.pack.companies:
            if progress:
                progress(f"Reading {c.tally_name} from Tally")
            try:
                t = Tally(self.tally_url, c.tally_name)
                t.require_loaded()
                f = t.company_facts()
                self.db.save_company_info(c.code, f["gstin"], f["banks"])
                out[c.code] = f"read: GSTIN {'found' if f['gstin'] else 'not found'}, {len(f['banks'])} bank ledger(s)"
            except CompanyNotLoaded:
                out[c.code] = "not open in Tally - kept the details read earlier"
            except TallyError as e:
                out[c.code] = f"could not read: {e}"
        self.db.log(None, "settings", "Read company details from Tally", "; ".join(f"{k}: {v}" for k, v in out.items()))
        return out

    # ----------------------------------------------------------------- file guard
    def check_file(self, path: str) -> guards.Verdict:
        infos = {c.code: self.db.company_info(c.code) for c in self.pack.companies}
        return guards.check_file(path, self.code, infos, self.names())
