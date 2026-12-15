"""Home to-do (Standard part 9): the client's SOP checklist with due dates, per company."""
from __future__ import annotations

import datetime as dt

from . import standard as S


def due_date(item, today: dt.date) -> dt.date | None:
    def day_in(y, m, d):
        nxt = dt.date(y + (m == 12), m % 12 + 1, 1)
        last = (nxt - dt.timedelta(days=1)).day
        return dt.date(y, m, last if d in (0, None) or d > last else d)
    if item.every == "month":
        return day_in(today.year, today.month, item.due_day)
    if item.every == "quarter":                      # due in the month after a quarter ends (Jul, Oct, Jan, Apr)
        return day_in(today.year, today.month, item.due_day) if today.month in (1, 4, 7, 10) else None
    if item.every == "march":
        return dt.date(today.year, 3, item.due_day or 5) if today.month in (2, 3) else None
    return None


def period_key(item, today: dt.date) -> str:
    if item.every == "quarter":
        return f"{today.year}-Q{(today.month - 1) // 3 + 1}"
    if item.every == "march":
        return f"{today.year}-03"
    return f"{today:%Y-%m}"


def todo(session, code: str, today: dt.date | None = None) -> list[dict]:
    today = today or dt.date.today()
    out = []
    for i, item in enumerate(session.pack.checklist):
        if item.module not in session.pack.modules:
            continue
        due = due_date(item, today)
        if due is None:
            continue
        done = session.db.get(f"done:{code}:{period_key(item, today)}:{i}")
        status = S.GREEN if done else S.RED if due < today else S.AMBER
        out.append({"i": i, "text": item.text, "module": item.module, "module_name": S.menu_item(item.module).name,
                    "due": due.isoformat(), "status": status})
    order = {S.RED: 0, S.AMBER: 1, S.GREEN: 2}
    return sorted(out, key=lambda d: (order[d["status"]], d["due"]))


def mark_done(session, code: str, i: int, done: bool = True, today: dt.date | None = None) -> None:
    today = today or dt.date.today()
    item = session.pack.checklist[i]
    session.db.set(f"done:{code}:{period_key(item, today)}:{i}", done)
    session.db.log(code, item.module, "To-do marked done" if done else "To-do opened again", item.text)
