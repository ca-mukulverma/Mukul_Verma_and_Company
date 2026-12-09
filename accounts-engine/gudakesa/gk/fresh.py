"""Start fresh: remove the trial data before real work starts (MV, 28-Nov-2026). Admin only (Users & admin screen).

Kept:    settings (ledger names, company details, keys), users and passwords, Rules, customers, resources, bank
         accounts, keyword rules, TDS on suppliers, recurring bills, what the bank memory learnt FROM TALLY.
Removed: orders, resource days, invoices made, bank lines, purchases, POs register, suspense items, daily-check
         items, month close, WhatsApp inbox, payroll months, 2B results, the activity log, what the bank memory learnt
         from trial postings. Optional: employees.
Before anything is removed, the whole database is copied to backups\\before_fresh_start_<date-time>.db and the trial
files (outbox, drafts, reports) are moved to backups\\trial_files_<date-time>\\ - nothing is lost for good.
Tally is never touched.
"""
from __future__ import annotations

import datetime as dt
import os
import shutil
import sqlite3

from .db import DB, user_name

TRIAL_TABLES = ("orders", "resource_days", "invoices", "bank_lines", "purchases", "outstanding", "pos", "po_schedule",
                "tally_sales", "suspense_items", "exceptions", "month_close", "intake_files", "intake_memory",
                "tds_certificates", "payroll_lines", "payroll_runs", "gst2b_rows", "log", "locks")
RESET_SETTINGS = ("_monthly_drafts_ym", "_check_last_day", "_gst_summary", "_tds_summary", "_gst_unmatched",
                  "_gst2b_period", "_mis_last", "_mis_auto_day", "_mis_month_done", "_sales_refreshed",
                  "_central_last_report", "_suspense_link_sig", "_whats_new_pending")


def counts(db: DB) -> dict[str, int]:
    return {t: db.one(f"SELECT COUNT(*) n FROM {t}")["n"] for t in TRIAL_TABLES if t not in ("locks",)}


def clear(db: DB, employees: bool = False, desk_memory: bool = True) -> dict:
    stamp = f"{dt.datetime.now():%Y%m%d_%H%M%S}"
    bdir = os.path.join(db.data_dir, "backups")
    os.makedirs(bdir, exist_ok=True)
    backup = os.path.join(bdir, f"before_fresh_start_{stamp}.db")
    with sqlite3.connect(backup) as b:
        db.con.backup(b)
    before = counts(db)
    moved = os.path.join(bdir, f"trial_files_{stamp}")
    for sub in ("outbox", "drafts", "reports"):
        src = os.path.join(db.data_dir, sub)
        if os.path.isdir(src) and os.listdir(src):
            shutil.move(src, os.path.join(moved, sub))
            os.makedirs(src, exist_ok=True)
    for sub in (os.path.join("outbox", "Payslips"), os.path.join("reports", "Payroll")):
        os.makedirs(os.path.join(db.data_dir, sub), exist_ok=True)
    with db.tx():
        for t in TRIAL_TABLES:
            db.x(f"DELETE FROM {t}")
        if employees:
            db.x("DELETE FROM employees")
        if desk_memory:
            db.x("DELETE FROM bank_memory WHERE source NOT IN ('TALLY-LEDGER','TALLY-NARR')")
        for k in RESET_SETTINGS:
            db.x("DELETE FROM settings WHERE key=?", (k,))
        db.x("UPDATE recurring_bills SET last_month=NULL")
    db.set_setting("_fresh_start_done", f"{dt.datetime.now():%d-%m-%Y %H:%M} by {user_name()}")
    db.log("FRESH-START", f"trial data removed by {user_name()}; backup {os.path.basename(backup)}; "
                          + ", ".join(f"{k} {v}" for k, v in before.items() if v))
    return {"backup": backup, "files": moved if os.path.isdir(moved) else "", "removed": before}


def needed(db: DB) -> bool:
    """Home shows a reminder to Admin until the trial data has been cleared once."""
    if db.settings().get("_fresh_start_done"):
        return False
    c = counts(db)
    return any(c[t] for t in ("orders", "resource_days", "invoices", "bank_lines", "purchases", "suspense_items"))
