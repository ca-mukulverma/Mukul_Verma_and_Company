"""Month-end close (docs/AUTOMATION_PLAN.md §4-K).

A month can be closed by a reviewer or Admin when every item of the checklist is green. Closing:
  1. records who closed it and when;
  2. keeps a snapshot of the month as it stands in Tally (every voucher's date / type / number / amount / ledgers,
     and each ledger's movement in the month) - the "agreed figures";
  3. makes the Desk refuse to post anything dated in that month (check_open, called by every posting path);
  4. lets the daily self-check compare Tally with the snapshot, so a voucher added or altered directly in Tally later
     raises a red exception (watch);
  5. shows in the daily report to MVC;
  6. only Admin can reopen it, with a reason (logged); closing again takes a new snapshot.
"""
from __future__ import annotations

import collections
import datetime as dt
import json

from .db import DB, is_admin, is_reviewer, user_name

MANUAL = {
    "gst": "GST: purchases matched with GSTR-2B, GSTR-1 and 3B working done (GST working screen)",
    "tds": "TDS: deducted = deposited, challans entered in Tally (TDS working screen)",
    "advtax": "Advance tax instalment paid or noted (instalment months only)",
}


def ym_of(d) -> str:
    return (d.isoformat() if isinstance(d, (dt.date, dt.datetime)) else str(d or ""))[:7]


def month_bounds(ym: str) -> tuple[dt.date, dt.date]:
    y, m = int(ym[:4]), int(ym[5:7])
    a = dt.date(y, m, 1)
    b = dt.date(y + (m == 12), m % 12 + 1, 1) - dt.timedelta(days=1)
    return a, b


def row(db: DB, ym: str) -> dict:
    r = db.one("SELECT * FROM month_close WHERE ym=?", (ym,))
    return r or {"ym": ym, "status": "OPEN", "ticks_json": None, "snapshot_json": None}


def is_closed(db: DB, d) -> bool:
    return row(db, ym_of(d))["status"] == "CLOSED"


def check_open(db: DB, d, what: str = "entry") -> None:
    """Every posting path calls this: nothing is posted into a closed month."""
    ym = ym_of(d)
    if ym and is_closed(db, ym):
        a, _ = month_bounds(ym)
        raise ValueError(f"{a:%B %Y} is closed - the {what} dated {d} cannot be posted. "
                         "Ask MV (Admin) to reopen the month if it really belongs there.")


def closed_months(db: DB) -> list[str]:
    return [r["ym"] for r in db.q("SELECT ym FROM month_close WHERE status='CLOSED' ORDER BY ym")]


# ------------------------------------------------------------------ checklist
def checklist(db: DB, ym: str) -> list[dict]:
    """[{key, text, ok, detail, manual}] - the Desk works out most items itself, staff tick the manual ones."""
    a, b = month_bounds(ym)
    m1, m2 = a.isoformat(), b.isoformat()
    ticks = json.loads(row(db, ym).get("ticks_json") or "{}")
    out = []

    def add(key, text, ok, detail="", manual=False):
        out.append({"key": key, "text": text, "ok": bool(ok), "detail": detail, "manual": manual})

    n = db.one("SELECT COUNT(*) n FROM orders WHERE status IN ('DRAFT','READY') AND bill_date BETWEEN ? AND ?",
               (m1, m2))["n"] + db.one("SELECT COUNT(*) n FROM resource_days WHERE status IN ('DRAFT','READY') "
                                       "AND bill_date BETWEEN ? AND ?", (m1, m2))["n"]
    add("bills", "Bills of the month posted", n == 0, f"{n} bill(s) still in draft / ready" if n else "all posted")

    n = db.one("SELECT COUNT(*) n FROM bank_lines WHERE status IN ('NEW','SUGGESTED') AND date BETWEEN ? AND ?",
               (m1, m2))["n"]
    short = []
    for acc in db.q("SELECT a.id, a.name, MAX(l.date) last FROM bank_accounts a JOIN bank_lines l ON l.account_id=a.id "
                    "GROUP BY a.id"):
        if acc["last"] and acc["last"][:10] < m2:
            short.append(f"{acc['name']} statement only up to {acc['last'][:10]}")
    add("bank", "Every bank line of the month posted (statements up to month end)", n == 0 and not short,
        "; ".join(([f"{n} line(s) not posted"] if n else []) + short) or "all posted")

    n = db.one("SELECT COUNT(*) n, COALESCE(SUM(amount),0) s FROM suspense_items WHERE date BETWEEN ? AND ? "
               "AND status NOT IN ('CLEARED','EXPLAINED')", (m1, m2))
    add("suspense", "Suspense zero or explained", n["n"] == 0,
        f"{n['n']} item(s), Rs {n['s']:,.2f} not cleared" if n["n"] else "nothing open")

    n = db.one("SELECT COUNT(*) n FROM exceptions WHERE day BETWEEN ? AND ? AND status IN ('OPEN','QUERY')",
               (m1, m2))["n"]
    add("exceptions", "Daily self-check: every exception OK or fixed", n == 0,
        f"{n} exception(s) open" if n else "none open")

    if db.one("SELECT COUNT(*) n FROM employees WHERE active=1")["n"]:
        r = db.one("SELECT status FROM payroll_runs WHERE month=?", (ym,))
        add("salary", "Salary journal posted (PF / ESIC files made)", r and r["status"] == "POSTED",
            "posted" if r and r["status"] == "POSTED" else "not posted yet")

    for key in ("gst", "tds"):
        t = ticks.get(key) or {}
        add(key, MANUAL[key], t.get("ok"), f"ticked by {t.get('by')} on {t.get('at')}" if t.get("ok") else
            "tick when done", manual=True)
    if a.month in (3, 6, 9, 12):
        t = ticks.get("advtax") or {}
        add("advtax", MANUAL["advtax"], t.get("ok"), f"ticked by {t.get('by')} on {t.get('at')}" if t.get("ok") else
            "tick when paid / noted", manual=True)
    return out


def tick(db: DB, ym: str, key: str, ok: bool) -> None:
    if key not in MANUAL:
        raise ValueError(f"'{key}' is worked out by the Desk, it cannot be ticked by hand")
    r = row(db, ym)
    if r["status"] == "CLOSED":
        raise ValueError("the month is closed")
    ticks = json.loads(r.get("ticks_json") or "{}")
    ticks[key] = {"ok": bool(ok), "by": user_name(), "at": dt.datetime.now().isoformat(timespec="minutes")}
    db.x("INSERT INTO month_close(ym, status, ticks_json) VALUES(?, 'OPEN', ?) "
         "ON CONFLICT(ym) DO UPDATE SET ticks_json=excluded.ticks_json", (ym, json.dumps(ticks)))
    db.log("MONTH-CLOSE", f"{ym}: '{key}' {'ticked' if ok else 'unticked'}")


# ------------------------------------------------------------------ snapshot of Tally
def snapshot(tables: dict) -> dict:
    """{'vouchers': {key: signature}, 'ledgers': {ledger: net Dr-Cr}, 'count': n} from Tally.vouchers() tables."""
    lines = collections.defaultdict(list)
    for le in tables.get("LedgerEntries", []):
        lines[le["VCH_KEY"]].append(le)
    vch, led = {}, collections.defaultdict(float)
    for v in tables.get("Vouchers", []):
        k = v["VCH_KEY"]
        dr = 0.0
        names = []
        for le in lines.get(k, []):
            d, c = float(le.get("DR") or 0), float(le.get("CR") or 0)
            dr += d
            led[le.get("LEDGERNAME", "")] += d - c
            names.append(le.get("LEDGERNAME", ""))
        vch[k] = (f"{v.get('DATE', '')}|{v.get('VOUCHERTYPENAME', '')}|{v.get('VOUCHERNUMBER', '')}|{dr:.2f}|"
                  + ",".join(sorted(names)))
    return {"vouchers": vch, "ledgers": {k: round(v, 2) for k, v in led.items() if abs(v) >= 0.005},
            "count": len(vch)}


def compare(old: dict, new: dict) -> list[dict]:
    """What changed in Tally since the month was closed: [{kind, ref, detail}]."""
    out = []
    ov, nv = old.get("vouchers", {}), new.get("vouchers", {})
    for k in sorted(set(nv) - set(ov)):
        out.append({"kind": "ADDED", "ref": k, "detail": "voucher added after close: " + nv[k].split("|", 4)[:4].__str__()})
    for k in sorted(set(ov) - set(nv)):
        out.append({"kind": "DELETED", "ref": k, "detail": "voucher deleted after close: " + ov[k].split("|", 4)[:4].__str__()})
    for k in sorted(set(ov) & set(nv)):
        if ov[k] != nv[k]:
            out.append({"kind": "ALTERED", "ref": k, "detail": f"voucher altered after close: was {ov[k][:120]} "
                                                               f"now {nv[k][:120]}"})
    return out


def _pull(db: DB, ym: str, progress=None) -> dict:
    from .services import tally_of
    a, b = month_bounds(ym)
    t = tally_of(db)
    if not t.up():
        from .tally import TallyError
        raise TallyError("Tally is not reachable. Open TallyPrime with the company loaded.")
    return snapshot(t.vouchers(a, b, progress))


def close_month(db: DB, ym: str, progress=None, tables: dict | None = None) -> str:
    if not is_reviewer():
        raise PermissionError("Only a reviewer or Admin can close a month.")
    r = row(db, ym)
    if r["status"] == "CLOSED":
        raise ValueError(f"{ym} is already closed")
    bad = [i for i in checklist(db, ym) if not i["ok"]]
    if bad:
        raise ValueError("Not everything is green:\n" + "\n".join(f"✖ {i['text']} - {i['detail']}" for i in bad))
    snap = snapshot(tables) if tables is not None else _pull(db, ym, progress)
    now = dt.datetime.now().isoformat(timespec="seconds")
    db.x("INSERT INTO month_close(ym, status, ticks_json, snapshot_json, closed_by, closed_at) "
         "VALUES(?, 'CLOSED', ?, ?, ?, ?) ON CONFLICT(ym) DO UPDATE SET status='CLOSED', "
         "snapshot_json=excluded.snapshot_json, closed_by=excluded.closed_by, closed_at=excluded.closed_at",
         (ym, r.get("ticks_json"), json.dumps(snap), user_name(), now))
    msg = f"{ym} closed by {user_name()}: {snap['count']} vouchers, {len(snap['ledgers'])} ledgers in the snapshot"
    db.log("MONTH-CLOSE", msg)
    return msg


def reopen(db: DB, ym: str, reason: str) -> None:
    if not is_admin():
        raise PermissionError("Only Admin (MV) can reopen a closed month.")
    if not (reason or "").strip():
        raise ValueError("give the reason for reopening")
    if row(db, ym)["status"] != "CLOSED":
        raise ValueError(f"{ym} is not closed")
    db.x("UPDATE month_close SET status='REOPENED', reopened_by=?, reopened_at=?, reason=? WHERE ym=?",
         (user_name(), dt.datetime.now().isoformat(timespec="seconds"), reason.strip(), ym))
    db.log("MONTH-REOPEN", f"{ym} reopened by {user_name()}: {reason.strip()}")


def watch(db: DB, progress=None, pulls: dict | None = None) -> list[dict]:
    """Compare every closed month (last 12) with its snapshot. pulls={ym: tables} for tests."""
    out = []
    for ym in closed_months(db)[-12:]:
        old = json.loads(row(db, ym).get("snapshot_json") or "{}")
        new = snapshot(pulls[ym]) if pulls and ym in pulls else _pull(db, ym, progress)
        for c in compare(old, new):
            out.append({"ym": ym, **c})
    return out


def status_summary(db: DB) -> dict:
    """For the daily report: last closed month and months not closed since."""
    closed = closed_months(db)
    return {"last_closed": closed[-1] if closed else None,
            "reopened": [r["ym"] for r in db.q("SELECT ym FROM month_close WHERE status='REOPENED'")]}
