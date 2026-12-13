"""The MVC Desk Standard in code: the one place where menu, steps, words and colours are defined.

Every client app takes these from here. A client pack may HIDE a module, never rename or move it (Standard part 2).
Change this file only with MV's approval - it changes every client's app at once.
"""
from __future__ import annotations

from dataclasses import dataclass

STANDARD_VERSION = 1


@dataclass(frozen=True)
class MenuItem:
    key: str
    name: str
    icon: str
    shortcut: str = ""          # "Ctrl+1" .. "Ctrl+9"; system screens have none
    stepped: bool = False       # True = a work module with the 4 standard steps


# Standard part 2: fixed order, names, icons and shortcuts.
MENU: tuple[MenuItem, ...] = (
    MenuItem("home", "Home", "⌂", "Ctrl+1"),
    MenuItem("sales", "Sales", "✎", "Ctrl+2", True),
    MenuItem("bank", "Bank", "₹", "Ctrl+3", True),
    MenuItem("purchases", "Purchases & 2B", "⇩", "Ctrl+4", True),
    MenuItem("loans", "Loans", "⟳", "Ctrl+5", True),
    MenuItem("gst", "GST", "%", "Ctrl+6", True),
    MenuItem("tds", "TDS", "§", "Ctrl+7", True),
    MenuItem("payroll", "Payroll", "☺", "Ctrl+8", True),
    MenuItem("reports", "Reports & Send", "▤", "Ctrl+9"),
    MenuItem("masters", "Masters", "☰"),
    MenuItem("rules", "Rules (rates)", "⚖"),
    MenuItem("settings", "Settings", "⚙"),
    MenuItem("log", "Activity log", "⏱"),
    MenuItem("admin", "Users & admin", "⚿"),
)
MENU_KEYS = tuple(m.key for m in MENU)
ALWAYS_SHOWN = ("home", "settings", "log", "admin")   # every app has these
REFRESH_KEY = "F5"                                      # always "Refresh from Tally"

# Standard part 3: the four steps inside every work module, in this order.
STEPS: tuple[tuple[str, str], ...] = (
    ("bring_in", "① Bring in"),
    ("check", "② Check"),
    ("post", "③ Post to Tally"),
    ("report", "④ Report / Send"),
)

# Standard part 5: status colours, the same everywhere.
GREEN, AMBER, RED, GREY = "green", "amber", "red", "grey"
STATUS_COLOUR = {GREEN: "#DFF3E8", AMBER: "#FFF1D6", RED: "#FBE0DE", GREY: "#EEF0F3"}
STATUS_TEXT_COLOUR = {GREEN: "#1E6B45", AMBER: "#8A5300", RED: "#A3231B", GREY: "#6B7280"}
STATUS_WORD = {GREEN: "Ready", AMBER: "Please check", RED: "Blocked", GREY: "Already in Tally"}

# Standard part 5: the only words staff see for these ideas. Use WORDS[...] in screens, never a synonym.
WORDS = {
    "bring_in": "Bring in",
    "check": "Check",
    "post": "Post to Tally",
    "report": "Report / Send",
    "suspense": "Suspense",
    "needs_answer": "Needs your answer",
    "posted": "Posted",
    "log": "Activity log",
    "refresh": "Refresh from Tally",
    "switch": "Switch company",
}
# Words that must never appear on a screen (checked by the tests).
FORBIDDEN_WORDS = ("Approve", "Verify", "Push", "Outbox", "Tally log", "Unmatched", "Send to Tally")

# Standard part 6: the only places a client's own features may go.
CLIENT_PLACES = ("extra_check", "client_field", "star_button", "rule")


def menu_item(key: str) -> MenuItem:
    for m in MENU:
        if m.key == key:
            return m
    raise KeyError(key)
