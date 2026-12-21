"""Client pack: what makes one client different. It may only hide modules and fill the four client places
(Standard part 6). It holds NO client data (GSTINs, account numbers, balances) - those are read from Tally at run
time and kept on the office PC only."""
from __future__ import annotations

from dataclasses import dataclass, field

from . import standard as S


@dataclass(frozen=True)
class CompanySpec:
    code: str              # short code used in file names, e.g. "SMC" (Standard part 8)
    tally_name: str        # exact company name in Tally (case does not matter to Tally)
    short: str             # name on buttons, e.g. "Mangalnath"
    colour: str            # top-bar / accent colour for this company
    bank_hint: str = ""    # plain words for staff, e.g. "UCO Bank CC"


@dataclass(frozen=True)
class ChecklistItem:
    module: str            # a MENU key
    text: str              # what staff must do, in SOP words
    due_day: int = 0       # day of the month it is due (0 = month end)
    every: str = "month"   # month | quarter | march


@dataclass(frozen=True)
class StarButton:
    module: str
    key: str
    text: str              # shown with a ★ in front
    tip: str = ""


@dataclass
class ClientPack:
    app_id: str                    # e.g. "MC_DESK" (Control Centre id)
    app_name: str                  # e.g. "Mangalnath & Clump Desk"
    data_dir_name: str             # folder under Documents
    companies: tuple[CompanySpec, ...]
    modules: tuple[str, ...]       # MENU keys this client uses (others are hidden)
    checklist: tuple[ChecklistItem, ...] = ()
    star_buttons: tuple[StarButton, ...] = ()
    company_specific: dict = field(default_factory=dict)   # company code -> {module: [notes shown on screen]}
    contact: str = ""              # the client's person who answers Suspense questions (e.g. "Sourabh Dixit")
    registry: dict = field(default_factory=dict)            # module key -> WorkModule class (the client's readers)
    contacts: tuple = ()           # (name, phone, what for) shown on Reports & Send
    pending: tuple = ()            # (module, text) where the books stood when MVC took the work over
    future: tuple = ()             # points to take up with the client later (shown on Home)
    books_from: str = ""           # 'YYYY-MM-DD': the desk enters nothing dated before this (earlier years only teach)

    def __post_init__(self):
        bad = [m for m in self.modules if m not in S.MENU_KEYS]
        if bad:
            raise ValueError(f"Client pack uses menu items outside the Standard: {bad}")
        if not self.companies:
            raise ValueError("A client pack needs at least one company")
        codes = [c.code for c in self.companies]
        if len(set(codes)) != len(codes):
            raise ValueError("Company codes must be different")
        for k in self.registry:
            if k not in self.modules:
                raise ValueError(f"Module '{k}' has a reader but the client does not use it")
        for b in self.star_buttons:
            if b.module not in self.modules:
                raise ValueError(f"★ button '{b.text}' is on a module the client does not use: {b.module}")

    def visible_menu(self) -> list[S.MenuItem]:
        """Standard order always; only hiding is allowed."""
        shown = set(self.modules) | set(S.ALWAYS_SHOWN)
        return [m for m in S.MENU if m.key in shown]

    def company(self, code: str) -> CompanySpec:
        for c in self.companies:
            if c.code == code:
                return c
        raise KeyError(code)

    @property
    def multi_company(self) -> bool:
        return len(self.companies) > 1
