"""MVC Control Centre link (inside MV's office website).

When:  weekdays only, at 11:30, 13:00, 16:00 and 19:00 India time (all clients use the same times so MV's
       database wakes up as little as possible). If the PC is off or offline at a time, nothing is retried
       until the next time ("catch up next slot").
What:  every time - pull the rules MV published (rates by date) into the local Rules table;
       19:00     - send the day's report (and any earlier days not yet sent, up to 7 days back).
How:   HTTPS to the website with this client's secret key (Settings → MVC Control Centre). No database
       password is kept on this PC.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import socket

import requests

from .db import VERSION, user_name

SLOTS = ((11, 30), (13, 0), (16, 0), (19, 0))
REPORT_SLOT = (19, 0)
WINDOW_MIN = 30          # a slot is "now" for 30 minutes after its time
CATCH_UP_DAYS = 7
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
DEFAULT_URL = "https://mvcompany.vercel.app"

HTTP = requests.Session()          # uses the office proxy if Windows has one (unlike the Tally session)


class CentralError(Exception):
    pass


def now_ist() -> dt.datetime:
    return dt.datetime.now(IST).replace(tzinfo=None)


def configured(st: dict) -> bool:
    return bool((st.get("_central_key") or "").strip())


# ------------------------------------------------------------------ timing
def current_slot(now: dt.datetime) -> dt.datetime | None:
    """The slot we are inside now (weekdays only), else None."""
    if now.weekday() >= 5:
        return None
    for h, m in SLOTS:
        s = now.replace(hour=h, minute=m, second=0, microsecond=0)
        if s <= now < s + dt.timedelta(minutes=WINDOW_MIN):
            return s
    return None


def jitter_seconds() -> int:
    """0-119 s, fixed per PC, so clients do not all arrive in the same second."""
    return int(hashlib.sha1(socket.gethostname().encode()).hexdigest(), 16) % 120


def report_dates(now: dt.datetime, slot: dt.datetime, last_sent: str | None, has_activity) -> list[dt.date]:
    """Days whose report should go now: missed days (up to 7 back) and today if this is the 19:00 slot.
    Weekend days are sent only if something was done that day."""
    end = now.date() if (slot.hour, slot.minute) == REPORT_SLOT else now.date() - dt.timedelta(days=1)
    start = end - dt.timedelta(days=CATCH_UP_DAYS - 1)
    if not last_sent:                                  # never reported yet: start with the first 19:00
        return [end] if (slot.hour, slot.minute) == REPORT_SLOT else []
    start = max(start, dt.date.fromisoformat(last_sent) + dt.timedelta(days=1))
    out, d = [], start
    while d <= end:
        if d.weekday() < 5 or has_activity(d):
            out.append(d)
        d += dt.timedelta(days=1)
    return out


# ------------------------------------------------------------------ HTTP
def _call(st: dict, method: str, path: str, body: dict | None = None) -> dict:
    url = (st.get("Control Centre URL") or DEFAULT_URL).rstrip("/") + path
    try:
        r = HTTP.request(method, url, json=body, timeout=25, headers={
            "Authorization": f"Bearer {st['_central_key'].strip()}", "User-Agent": f"GudakesaDesk/{VERSION}"})
    except requests.RequestException as e:
        raise CentralError(f"Control Centre not reachable: {e}") from e
    if r.status_code == 401:
        raise CentralError("The Control Centre did not accept this PC's key (switched off or wrong key). Ask MV.")
    if not r.ok:
        raise CentralError(f"Control Centre answered {r.status_code}: {r.text[:200]}")
    try:
        return r.json()
    except ValueError as e:
        raise CentralError("Control Centre sent an unreadable answer") from e


def _raw(st: dict, path: str) -> bytes:
    """A file from the Control Centre (e.g. a GSTR-2B JSON), as bytes."""
    url = (st.get("Control Centre URL") or DEFAULT_URL).rstrip("/") + path
    try:
        r = HTTP.get(url, timeout=60, headers={"Authorization": f"Bearer {st['_central_key'].strip()}",
                                               "User-Agent": f"GudakesaDesk/{VERSION}"})
    except requests.RequestException as e:
        raise CentralError(f"Control Centre not reachable: {e}") from e
    if r.status_code == 401:
        raise CentralError("The Control Centre did not accept this PC's key (switched off or wrong key). Ask MV.")
    if not r.ok:
        try:
            msg = r.json().get("error") or r.text[:200]
        except ValueError:
            msg = r.text[:200]
        raise CentralError(f"Control Centre answered {r.status_code}: {msg}")
    return r.content


# ------------------------------------------------------------------ rules
def pull_rules(db) -> int:
    """Replace the local 'central' rules with what MV has published for this client."""
    st = db.settings()
    res = _call(st, "GET", "/api/desk/rules")
    rows = res.get("rules") or []
    with db.tx():
        db.x("DELETE FROM rules WHERE source='central'")
        for r in rows:
            if r.get("withdrawn"):
                continue
            db.x("INSERT OR REPLACE INTO rules(key,value,effective_from,source,label,unit,notes,central_id,changed_by,"
                 "changed_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                 (r["key"], json.dumps(r["value"]), str(r["effectiveFrom"])[:10], "central", r.get("label") or r["key"],
                  r.get("unit") or "", r.get("notes") or "", r.get("id"), r.get("publishedBy") or "MV",
                  r.get("publishedAt")))
    db.set_setting("_central_last_pull", now_ist().strftime("%d-%m-%Y %H:%M"))
    if res.get("client"):
        db.set_setting("_central_client", f"{res['client'].get('name')} ({res['client'].get('code')})")
    db.log("CENTRAL", f"{len(rows)} rule(s) from MVC Control Centre")
    return len(rows)


# ------------------------------------------------------------------ daily report
def _day(col: str) -> str:
    return f"substr({col},1,10)=?"


def build_report(db, d: dt.date) -> dict:
    ds = d.isoformat()
    inv = db.q(f"SELECT number, customer, date, total, tds, net, posted_by, shared FROM invoices WHERE {_day('posted_at')}"
               " ORDER BY number", (ds,))
    bank = db.q(f"SELECT b.date, b.debit, b.credit, b.ledger, b.vch_type, b.splits_json, b.posted_by, a.name acc "
                f"FROM bank_lines b LEFT JOIN bank_accounts a ON a.id=b.account_id WHERE {_day('b.posted_at')}", (ds,))
    pur = db.q(f"SELECT vendor, inv_no, inr_amount, posted_by FROM purchases WHERE {_day('posted_at')}", (ds,))
    pay = db.q(f"SELECT id, month, posted_by FROM payroll_runs WHERE {_day('posted_at')}", (ds,))
    for p in pay:
        t = db.one("SELECT COUNT(*) n, COALESCE(SUM(gross),0) gross, COALESCE(SUM(net),0) net, COALESCE(SUM(tds),0) tds "
                   "FROM payroll_lines WHERE run_id=?", (p["id"],))
        p.update(t)
        p.pop("id")
    logs = db.q(f"SELECT at, user, pc, action, detail FROM log WHERE {_day('at')} ORDER BY id", (ds,))
    errors = [l for l in logs if "FAIL" in l["action"] or "FAILED" in (l["detail"] or "") or "rejected" in (l["detail"] or "")]
    who: dict[str, dict[str, int]] = {}
    for l in logs:
        who.setdefault(l["user"] or "?", {}).setdefault(l["action"], 0)
        who[l["user"] or "?"][l["action"]] += 1
    from . import bank as BK
    todo_bank = db.q("SELECT * FROM bank_lines WHERE status IN ('NEW','SUGGESTED')")
    pending = {
        "orders_ready": db.one("SELECT COUNT(*) n FROM orders WHERE status='READY'")["n"],
        "resource_days_ready": db.one("SELECT COUNT(*) n FROM resource_days WHERE status='READY'")["n"],
        "orders_draft": db.one("SELECT COUNT(*) n FROM orders WHERE status='DRAFT'")["n"],
        "bank_lines_to_do": len(todo_bank),
        "bank_splits_not_balanced": sum(1 for b in todo_bank if b.get("splits_json") and BK.check_splits(b, BK.splits_of(b))[0]),
        "purchases_draft": db.one("SELECT COUNT(*) n FROM purchases WHERE status='DRAFT'")["n"],
        "payroll_months_draft": [r["month"] for r in db.q("SELECT month FROM payroll_runs WHERE status='DRAFT' ORDER BY month")],
        "invoices_not_shared": db.one("SELECT COUNT(*) n FROM invoices WHERE COALESCE(shared,0)=0")["n"],
    }
    # 1.3.0 figures (docs/AUTOMATION_PLAN.md §4-L)
    import json as _json
    from . import checks as CK, close as CL, suspense as SU
    sus, ck = SU.summary(db), CK.summary(db)
    st = db.settings()
    pending.update({
        "suspense_open": sus["open"], "suspense_amount": sus["amount"], "suspense_over_60_days": sus["over60"],
        "exceptions_open": ck["open"], "exceptions_red": ck["red"], "self_check_last_day": ck["last_day"],
        "month_close": CL.status_summary(db),
        "tds": _json.loads(st.get("_tds_summary") or "{}"), "gst": _json.loads(st.get("_gst_summary") or "{}"),
        "whatsapp_files_new": db.one("SELECT COUNT(*) n FROM intake_files WHERE status='NEW'")["n"],
        "bank_lines_unknown": db.one("SELECT COUNT(*) n FROM bank_lines WHERE status='UNKNOWN'")["n"],
    })
    local_rules = db.q("SELECT key, value, effective_from, notes, changed_by, changed_at FROM rules WHERE source='local'")
    summary = {
        "bills": len(inv), "billsTotal": round(sum(i["total"] or 0 for i in inv), 2),
        "bankLines": len(bank), "bankIn": round(sum(b["credit"] or 0 for b in bank), 2),
        "bankOut": round(sum(b["debit"] or 0 for b in bank), 2), "purchases": len(pur),
        "payrollPosted": len(pay), "errors": len(errors),
        "pending": sum(v if isinstance(v, int) else len(v) for k, v in pending.items()
                       if isinstance(v, (int, list)) and k not in ("suspense_amount",)),
        "suspenseOpen": sus["open"], "suspenseAmount": sus["amount"], "exceptionsOpen": ck["open"],
        "lastClosedMonth": CL.status_summary(db)["last_closed"],
        "localRuleChanges": len(local_rules), "users": sorted(who),
    }
    for b in bank:
        b["split"] = bool(b.pop("splits_json"))
    return {"reportDate": ds, "appVersion": VERSION, "pc": socket.gethostname(), "sentBy": user_name(),
            "summary": summary,
            "payload": {"bills": inv, "bank": bank, "purchases": pur, "payroll": pay, "errors": errors[:50],
                        "pending": pending, "who": who, "localRules": local_rules,
                        "lastRulesPull": db.settings().get("_central_last_pull")}}


def has_activity(db, d: dt.date) -> bool:
    return bool(db.one(f"SELECT 1 FROM log WHERE {_day('at')} LIMIT 1", (d.isoformat(),)))


def send_report(db, d: dt.date) -> dict:
    res = _call(db.settings(), "POST", "/api/desk/report", build_report(db, d))
    db.set_setting("_central_last_report", d.isoformat())
    db.log("CENTRAL", f"daily report for {d:%d-%m-%Y} sent to MVC Control Centre")
    return res


# ------------------------------------------------------------------ the timer (called every minute by the app)
def tick(db, now: dt.datetime | None = None) -> str | None:
    """Does the slot's work once per slot. Returns what was done (None = nothing due)."""
    st = db.settings()
    if not configured(st):
        return None
    now = now or now_ist()
    slot = current_slot(now)
    if not slot or now < slot + dt.timedelta(seconds=jitter_seconds()):
        return None
    if st.get("_central_last_slot") == slot.isoformat(timespec="minutes"):
        return None
    db.set_setting("_central_last_slot", slot.isoformat(timespec="minutes"))   # one try per slot
    done = []
    try:
        done.append(f"{pull_rules(db)} rules")
        try:                                            # new version of the app published by MVC?
            from . import update
            if update.check(db):
                done.append("update available")
        except Exception as e:  # noqa - an update problem must never stop the daily report
            db.log("UPDATE-FAIL", str(e)[:200])
        try:                                            # 1.4.1: client's answers on the suspense phone link
            from . import suspense
            got = suspense.fetch_link_answers(db)
            if got:
                done.append(f"{len(got)} suspense answer(s)")
            suspense.publish_link(db)
        except Exception as e:  # noqa - must never stop the rules / report
            db.log("SUSPENSE-LINK-FAIL", str(e)[:200])
        try:                                            # WhatsApp files waiting for this client (1.3.0)
            from . import intake
            r = intake.fetch(db)
            if r["received"]:
                done.append(f"{r['received']} WhatsApp item(s)")
        except Exception as e:  # noqa - must never stop the rules / report
            db.log("INTAKE-FAIL", str(e)[:200])
        for d in report_dates(now, slot, st.get("_central_last_report"), lambda x: has_activity(db, x)):
            send_report(db, d)
            done.append(f"report {d:%d-%m}")
        db.set_setting("_central_last_error", "")
    except CentralError as e:
        db.set_setting("_central_last_error", f"{now:%d-%m %H:%M} {e}")
        db.log("CENTRAL-FAIL", str(e))
        return f"failed: {e}"
    return ", ".join(done)


def test_connection(db) -> str:
    """For the Settings button: pulls rules only (served from the website's cache, does not wake the database)."""
    n = pull_rules(db)
    st = db.settings()
    return f"Connected as {st.get('_central_client') or 'this client'}. {n} rule(s) received from MV."
