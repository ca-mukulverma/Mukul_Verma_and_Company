"""Local config + shared SQLite database (kept in a shared office folder so several PCs work on the same data)."""
from __future__ import annotations

import contextlib
import datetime as dt
import getpass
import json
import os
import shutil
import socket
import sqlite3
import sys
import time

APP_NAME = "Gudakesa Desk"
VERSION = "1.4.1"
HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.join(HERE, "assets")


# ------------------------------------------------------------------ per-PC config
def _cfg_dir() -> str:
    base = os.environ.get("APPDATA") or os.path.join(os.path.expanduser("~"), ".config")
    d = os.path.join(base, "GudakesaDesk")
    os.makedirs(d, exist_ok=True)
    return d


CFG_FILE = os.path.join(_cfg_dir(), "config.json")


def load_cfg() -> dict:
    try:
        with open(CFG_FILE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_cfg(cfg: dict) -> None:
    with open(CFG_FILE, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)


def default_data_dir() -> str:
    return os.path.join(os.path.expanduser("~"), "Documents", "GudakesaDesk")


SESSION: dict = {}          # filled by the sign-in screen: {"login", "name", "role"} - who is working right now


def user_name() -> str:
    """Name written in the log for every action: the signed-in person (or this PC's name before sign-in)."""
    return SESSION.get("name") or load_cfg().get("user") or getpass.getuser()


def is_admin() -> bool:
    return SESSION.get("role") == "admin"


def is_reviewer() -> bool:
    """Reviewers and Admin may close a month (MV, 23-Nov-2026). Only Admin may reopen one."""
    return SESSION.get("role") in ("reviewer", "admin")


# ------------------------------------------------------------------ schema
SCHEMA = """
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS customers(
  id INTEGER PRIMARY KEY, ledger TEXT UNIQUE NOT NULL, print_name TEXT, address TEXT, pin TEXT, state TEXT,
  gstin TEXT, reg_type TEXT DEFAULT 'Regular', supply_type TEXT DEFAULT 'Taxable', tds_pct REAL,
  credit_days INTEGER DEFAULT 30, round_off TEXT DEFAULT 'YES', attn TEXT, other_ref TEXT, notes TEXT,
  active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS resources(
  id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, customer TEXT, po_no TEXT, po_date TEXT, date_from TEXT,
  date_to TEXT, rate REAL, po_value REAL, billed_before REAL DEFAULT 0, role TEXT, sales_ledger TEXT,
  rounding TEXT DEFAULT 'Paise', active INTEGER DEFAULT 1, notes TEXT);
CREATE TABLE IF NOT EXISTS orders(
  id INTEGER PRIMARY KEY, ref TEXT, status TEXT DEFAULT 'DRAFT', source TEXT DEFAULT 'PO', evidence TEXT,
  customer TEXT, po_no TEXT, po_date TEXT, bill_date TEXT, terms_delivery TEXT DEFAULT 'Immediate',
  consignee_name TEXT, consignee_address TEXT, consignee_state TEXT, narration TEXT, lines_json TEXT,
  invoice_no TEXT, taxable REAL, gst REAL, total REAL, tds REAL, posted_at TEXT, remarks TEXT,
  created_by TEXT, created_at TEXT, purchase_id INTEGER);
CREATE TABLE IF NOT EXISTS resource_days(
  id INTEGER PRIMARY KEY, month TEXT, resource TEXT, days REAL, ot_days REAL DEFAULT 0, period_from TEXT,
  period_to TEXT, told_by TEXT, bill_date TEXT, status TEXT DEFAULT 'DRAFT', invoice_no TEXT, amount REAL,
  posted_at TEXT, remarks TEXT, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS invoices(
  id INTEGER PRIMARY KEY, number TEXT UNIQUE, kind TEXT, source_table TEXT, source_id INTEGER, date TEXT,
  customer TEXT, po_no TEXT, taxable REAL, igst REAL, cgst REAL, sgst REAL, round_off REAL, total REAL,
  tds_pct REAL, tds REAL, net REAL, due_date TEXT, pdf_path TEXT, caption TEXT, posted_by TEXT, posted_at TEXT,
  tally_result TEXT, shared INTEGER DEFAULT 0, received REAL DEFAULT 0);
CREATE TABLE IF NOT EXISTS bank_accounts(
  id INTEGER PRIMARY KEY, name TEXT UNIQUE, tally_ledger TEXT, account_no TEXT, pdf_password TEXT);
CREATE TABLE IF NOT EXISTS bank_lines(
  id INTEGER PRIMARY KEY, account_id INTEGER, date TEXT, narration TEXT, ref TEXT, debit REAL DEFAULT 0,
  credit REAL DEFAULT 0, balance REAL, hash TEXT UNIQUE, status TEXT DEFAULT 'NEW', vch_type TEXT, ledger TEXT,
  bill_ref TEXT, confidence TEXT, note TEXT, posted_at TEXT, posted_by TEXT, file TEXT, tally_result TEXT);
CREATE TABLE IF NOT EXISTS bank_rules(
  id INTEGER PRIMARY KEY, keyword TEXT, direction TEXT DEFAULT 'ANY', vch_type TEXT, ledger TEXT, note TEXT);
CREATE TABLE IF NOT EXISTS purchases(
  id INTEGER PRIMARY KEY, vendor TEXT, inv_no TEXT UNIQUE, inv_date TEXT, currency TEXT DEFAULT 'USD',
  fx_amount REAL, rate REAL, inr_amount REAL, rcm INTEGER DEFAULT 1, igst_rate REAL DEFAULT 18, end_customer TEXT,
  customer_ledger TEXT, sale_invoice_no TEXT, po_no TEXT, description TEXT, billed_to_gstin TEXT, file TEXT,
  status TEXT DEFAULT 'DRAFT', posted_at TEXT, posted_by TEXT, tally_result TEXT, remarks TEXT);
CREATE TABLE IF NOT EXISTS outstanding(
  id INTEGER PRIMARY KEY, party TEXT, bill TEXT, bill_date TEXT, pending REAL, due TEXT, refreshed_at TEXT);
CREATE TABLE IF NOT EXISTS ledger_cache(name TEXT PRIMARY KEY, parent TEXT, primary_group TEXT);
CREATE TABLE IF NOT EXISTS pos(
  id INTEGER PRIMARY KEY, customer TEXT, po_no TEXT UNIQUE, po_date TEXT, kind TEXT DEFAULT 'ONE', value REAL,
  bills_planned INTEGER, frequency TEXT, first_bill TEXT, period_to TEXT, ledger TEXT, description TEXT, file TEXT,
  notes TEXT, status TEXT DEFAULT 'OPEN', created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS po_schedule(id INTEGER PRIMARY KEY, po_id INTEGER, due TEXT, amount REAL, note TEXT);
CREATE TABLE IF NOT EXISTS tally_sales(number TEXT, date TEXT, party TEXT, po_no TEXT, total REAL, taxable REAL);
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, login TEXT UNIQUE NOT NULL, name TEXT, pw TEXT, role TEXT DEFAULT 'staff',
  active INTEGER DEFAULT 1, created_by TEXT, created_at TEXT, last_login TEXT);
CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY, at TEXT, user TEXT, pc TEXT, action TEXT, detail TEXT);
CREATE TABLE IF NOT EXISTS locks(name TEXT PRIMARY KEY, holder TEXT, at REAL);
CREATE TABLE IF NOT EXISTS employees(
  id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, designation TEXT, doj TEXT, dol TEXT,
  pan TEXT, uan TEXT, esic_ip TEXT, bank_ac TEXT, ifsc TEXT, email TEXT,
  basic REAL DEFAULT 0, hra REAL DEFAULT 0, special REAL DEFAULT 0, other REAL DEFAULT 0,
  pf INTEGER DEFAULT 1, pf_capped INTEGER DEFAULT 1, eps INTEGER DEFAULT 1, esic INTEGER DEFAULT 1,
  pt_state TEXT DEFAULT 'Rajasthan', regime TEXT DEFAULT 'New', tds_prev_employer REAL DEFAULT 0,
  income_prev_employer REAL DEFAULT 0, active INTEGER DEFAULT 1, notes TEXT);
CREATE TABLE IF NOT EXISTS payroll_runs(
  id INTEGER PRIMARY KEY, month TEXT UNIQUE NOT NULL, status TEXT DEFAULT 'DRAFT', created_by TEXT, created_at TEXT,
  posted_by TEXT, posted_at TEXT, tally_result TEXT, notes TEXT);
CREATE TABLE IF NOT EXISTS payroll_lines(
  id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
  days_in_month INTEGER, lop REAL DEFAULT 0, arrears REAL DEFAULT 0, bonus REAL DEFAULT 0,
  advance REAL DEFAULT 0, other_ded REAL DEFAULT 0, tds_override REAL, pt_override REAL,
  paid_days REAL, basic REAL, hra REAL, special REAL, other REAL, gross REAL,
  epf_wages REAL, eps_wages REAL, edli_wages REAL, ee_pf REAL, er_eps REAL, er_epf REAL, edli REAL,
  esic_wages REAL, ee_esic REAL, er_esic REAL, pt REAL, tds REAL, tds_suggested REAL, net REAL,
  notes TEXT, UNIQUE(run_id, employee_id));
-- 1.3.0 (docs/AUTOMATION_PLAN.md)
CREATE TABLE IF NOT EXISTS bank_memory(
  key TEXT NOT NULL, direction TEXT NOT NULL, ledger TEXT NOT NULL, vch_type TEXT, count INTEGER DEFAULT 0,
  last_used TEXT, source TEXT, PRIMARY KEY(key, direction, ledger));
CREATE TABLE IF NOT EXISTS suspense_items(
  id INTEGER PRIMARY KEY, source TEXT DEFAULT 'BANK', bank_line_id INTEGER UNIQUE, tally_key TEXT UNIQUE, date TEXT,
  amount REAL, direction TEXT, narration TEXT, bank TEXT, status TEXT DEFAULT 'UNKNOWN', asked_at TEXT,
  last_reminder TEXT, reminders INTEGER DEFAULT 0, answer TEXT, answered_at TEXT, ledger TEXT, cleared_at TEXT,
  cleared_by TEXT, tally_result TEXT, note TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS vendor_tds(
  id INTEGER PRIMARY KEY, ledger TEXT UNIQUE NOT NULL, section TEXT, nature TEXT, pan TEXT, rate REAL, ldc_no TEXT, ldc_rate REAL,
  ldc_limit REAL, ldc_from TEXT, ldc_to TEXT, tds_ledger TEXT, source TEXT, confirmed INTEGER DEFAULT 0, notes TEXT);
CREATE TABLE IF NOT EXISTS exceptions(
  id INTEGER PRIMARY KEY, day TEXT, check_key TEXT, ref TEXT, detail TEXT, amount REAL, status TEXT DEFAULT 'OPEN',
  reason TEXT, done_by TEXT, done_at TEXT, created_at TEXT, UNIQUE(check_key, ref));
CREATE TABLE IF NOT EXISTS month_close(
  ym TEXT PRIMARY KEY, status TEXT DEFAULT 'OPEN', ticks_json TEXT, snapshot_json TEXT, closed_by TEXT, closed_at TEXT,
  reopened_by TEXT, reopened_at TEXT, reason TEXT);
CREATE TABLE IF NOT EXISTS recurring_bills(
  id INTEGER PRIMARY KEY, customer TEXT, po_no TEXT, po_date TEXT, lines_json TEXT, narration TEXT,
  every_months INTEGER DEFAULT 1, bill_day INTEGER DEFAULT 1, date_from TEXT, date_to TEXT, last_month TEXT,
  active INTEGER DEFAULT 1, notes TEXT);
CREATE TABLE IF NOT EXISTS intake_files(
  id INTEGER PRIMARY KEY, wa_id TEXT UNIQUE, received_at TEXT, sender TEXT, sender_name TEXT, caption TEXT,
  file_name TEXT, path TEXT, kind TEXT, target TEXT, status TEXT DEFAULT 'NEW', ref_table TEXT, ref_id INTEGER,
  note TEXT, done_by TEXT, done_at TEXT);
CREATE TABLE IF NOT EXISTS tds_certificates(
  id INTEGER PRIMARY KEY, customer TEXT, quarter TEXT, received_on TEXT, file TEXT, amount REAL, notes TEXT,
  UNIQUE(customer, quarter));
CREATE TABLE IF NOT EXISTS intake_memory(
  pattern TEXT PRIMARY KEY, kind TEXT, count INTEGER DEFAULT 0, last_used TEXT);
-- 1.4.0: GSTR-2B matching results (one row per bill, per return period) - shown on the GST screen
CREATE TABLE IF NOT EXISTS gst2b_rows(
  id INTEGER PRIMARY KEY, period TEXT, status TEXT, date TEXT, gstin TEXT, supplier TEXT, inv_no TEXT, book_inv TEXT,
  voucher TEXT, taxable REAL, igst REAL, cgst REAL, sgst REAL, cess REAL, b2b_tax REAL, book_tax REAL, diff REAL,
  itc_ok INTEGER, rcm INTEGER, ledger TEXT, party_ledger TEXT, posted INTEGER DEFAULT 0, posted_by TEXT,
  posted_at TEXT, tally_result TEXT);
"""

# columns added after v1.0.1: (table, column, type) - added to old databases on start
MIGRATIONS = [
    ("bank_lines", "splits_json", "TEXT"),
    ("employees", "tally_ledger", "TEXT"),          # 1.3.0: salary payable ledger of this employee (Salary Payable group)
    # 1.4.0 (MV, 28-Nov-2026)
    ("orders", "credit_days", "INTEGER"),           # payment terms in days from the PO (blank = customer's days)
    ("orders", "pay_terms", "TEXT"),                # payment terms in the PO's words, printed on the bill
    ("orders", "tds_pct", "REAL"),                  # TDS the customer will deduct on this bill (blank = customer's %)
    ("orders", "tds_entry", "INTEGER"),             # 1 = make the TDS receivable journal, 0 = no entry (blank = Settings)
    ("orders", "source_detail", "TEXT"),            # how the PO was read: CLAUDE / APP / TYPED
    ("resource_days", "tds_pct", "REAL"),
    ("resource_days", "tds_entry", "INTEGER"),
    ("bank_lines", "suggested_ledger", "TEXT"),     # what the Desk suggested (to learn from staff's corrections)
    ("bank_lines", "tally_match", "TEXT"),          # the Tally entry this line is already in (double-entry guard)
]

# 1.3.0: Settings ledger names changed to the names in Gudakesa's real Tally (MV, 23-Nov-2026). Changed on start only
# when the old built-in name is still there - a name typed by staff is never overwritten.
SETTING_RENAMES = [
    ("Ledger GST Interest", "Interest on GST", "GST Interest"),
    ("Ledger PF Payable", "PF Payable", "EPF Payable"),
    ("Ledger Other Salary Deductions", "Salary Deductions Recovered", "Other  Deduction"),
    # 1.4.0: TDS is not shown to the client (not on the bill, not in the WhatsApp caption) - MV 28-Nov-2026
    ("WhatsApp Caption", "Invoice {number} dt {date} | {customer} | {po} | Taxable Rs {taxable} + GST Rs {gst} = "
                         "Rs {total} | TDS {tds_pct}% Rs {tds} | Net receivable Rs {net} | Due {due}",
     "Invoice {number} dt {date} | {customer} | {po} | Taxable Rs {taxable} + GST Rs {gst} = Rs {total} | Due {due}"),
    ("GSTR-2B Download Page", "https://mvcompany.vercel.app/gst/2b?gstin={GSTIN}",
     "https://mvcompany.vercel.app/dashboard/clients"),
]

DEFAULT_SETTINGS = {
    "Company Name": "GUDAKESA TECHNOLOGIES PRIVATE LIMITED",
    "Company Address": "PLot No 148, B6 Omaxe City,|Bagru Khurd, Sarangpura, Thikariya|Sanganer, Jaipur",
    "GSTIN": "08AALCG7394K1ZT",
    "Tally GST Registration": "Rajasthan Registration",
    "State": "Rajasthan",
    "State Code": "08",
    "PAN": "AALCG7394K",
    "CIN": "U62099RJ2025PTC099668",
    "Company Email": "ankit@gudakesa.co.in",
    "LUT No": "ZD080626007208E",
    "Bank Name": "HDFC BANK LTD.",
    "Bank Account": "99997829464045",
    "Bank Branch & IFSC": "BHANKROTA & HDFC0001848",
    "SAC": "998313",
    "Invoice Prefix": "GTPL/26-27/",
    "Number Width": "3",
    "Next Invoice No (fallback)": "46",
    "Tally URL": "http://localhost:9000",
    "Tally Company": "Gudakesa Technologies Private Limited",
    "Ledger IGST": "Output IGST@18%",
    "Ledger CGST": "OUTPUT CGST@ 9%",
    "Ledger SGST": "OUTPUT SGST @9%",
    "Ledger Round Off": "Round Off",
    "Ledger TDS Receivable": "TDS Recivable 26-27",
    "Post TDS Journal": "YES",
    "Ledger Purchase (Licences)": "Software Licence Purchase",
    "Ledger RCM Input IGST": "Input IGST RCM 18%",
    "Ledger RCM Output IGST": "IGST RCM Payable",
    "Ledger TDS Payable 194J": "Tds 194J",
    "Ledger TDS Payable Salary": "Tds- Salary",
    "Default Sales Ledger (Licence)": "SOFTWARES",
    "Default Sales Ledger (Resource)": "Consulting Services Receipt",
    "Ledger TDS Payable 194C": "Tds 194C",
    "Ledger TDS Payable 194I": "Tds 194I",
    "Ledger GST Pay IGST": "Output IGST@18%",
    "Ledger GST Pay CGST": "OUTPUT CGST@ 9%",
    "Ledger GST Pay SGST": "OUTPUT SGST @9%",
    "Ledger GST Pay Cess": "",
    "Ledger GST Pay RCM IGST": "IGST RCM Payable",
    "Ledger GST Interest": "GST Interest",
    "Ledger GST Late Fee": "Late Fee on GST",
    "Ledger Salary": "Salary Expenses",
    "Ledger Employer PF": "Employer PF Contribution",
    "Ledger PF Admin & EDLI": "EPF Administration Charges",
    "Ledger Employer ESIC": "Employer ESIC Contribution",
    "Ledger Salary Payable": "Salary Payable",
    "Ledger PF Payable": "EPF Payable",
    "Ledger ESIC Payable": "ESIC Payable",
    "Ledger PT Payable": "Professional Tax Payable",
    "Ledger Staff Advance": "Staff Advance",
    "Ledger Other Salary Deductions": "Other  Deduction",
    "Ledger Suspense": "Suspense",                  # only for clearing old Suspense entries already in Tally
    "Salary Payable Mode": "PER EMPLOYEE",          # PER EMPLOYEE (one ledger each, MV 23-Nov) or COMMON
    "Salary Payable Group": "Salary Payable",       # group in Tally that holds the employees' ledgers
    "Test Copy": "NO",                              # YES while Settings point at a test copy of the company
    "Salary Journal Voucher Type": "Journal",
    "WhatsApp Caption": "Invoice {number} dt {date} | {customer} | {po} | Taxable Rs {taxable} + GST Rs {gst} = "
                        "Rs {total} | Due {due}",
    # 1.4.0
    "Ledger Input IGST": "Input IGST@18%",             # input tax ledgers for bills entered from GSTR-2B
    "Ledger Input CGST": "Input CGST@9%",
    "Ledger Input SGST": "Input SGST@9%",
    "2B Voucher Type": "Purchase",                  # voucher type for bills entered from GSTR-2B
    "GSTR-2B Download Page": "https://mvcompany.vercel.app/dashboard/clients",   # only for the guide; 2B comes by API
    "Claude Chat Address": "https://claude.ai/new",  # PO reading in Claude chat (no API, no cost per PO)
    "Bank Double-Entry Days": "4",                  # a Tally entry within this many days with the same amount = same
}


class DB:
    """Thin wrapper. Uses rollback-journal mode (safe on Windows network shares) and short transactions."""

    def __init__(self, data_dir: str):
        self.data_dir = data_dir
        for sub in ("outbox", "evidence", "bank_files", "purchase_files", "reports", "backups", "drafts", "inbox",
                    os.path.join("outbox", "Payslips"), os.path.join("reports", "Payroll")):
            os.makedirs(os.path.join(data_dir, sub), exist_ok=True)
        self.path = os.path.join(data_dir, "gudakesa.db")
        fresh = not os.path.exists(self.path)
        self.con = sqlite3.connect(self.path, timeout=30, isolation_level=None, check_same_thread=False)
        self.con.row_factory = sqlite3.Row
        self.con.execute("PRAGMA journal_mode=DELETE")
        self.con.execute("PRAGMA busy_timeout=30000")
        self.con.executescript(SCHEMA)
        for table, col, typ in MIGRATIONS:
            have = {r[1] for r in self.con.execute(f"PRAGMA table_info({table})")}
            if col not in have:
                self.con.execute(f"ALTER TABLE {table} ADD COLUMN {col} {typ}")
        from . import rules
        rules.ensure(self)
        for k, v in DEFAULT_SETTINGS.items():
            self.con.execute("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)", (k, v))
        for k, old, new in SETTING_RENAMES:
            self.con.execute("UPDATE settings SET value=? WHERE key=? AND value=?", (new, k, old))
        stamp = os.path.join(data_dir, "stamp_sign.png")
        if not os.path.exists(stamp):
            shutil.copy(os.path.join(ASSETS, "stamp_sign.png"), stamp)
        if fresh:
            self.log("SETUP", f"new database created in {data_dir}")
        else:
            self._daily_backup()

    # ---------------------------------------------------------- basics
    def q(self, sql: str, args: tuple | list = ()) -> list[dict]:
        return [dict(r) for r in self.con.execute(sql, args).fetchall()]

    def one(self, sql: str, args: tuple | list = ()) -> dict | None:
        r = self.con.execute(sql, args).fetchone()
        return dict(r) if r else None

    def x(self, sql: str, args: tuple | list = ()) -> int:
        cur = self.con.execute(sql, args)
        return cur.lastrowid

    @contextlib.contextmanager
    def tx(self):
        self.con.execute("BEGIN IMMEDIATE")
        try:
            yield self
            self.con.execute("COMMIT")
        except Exception:
            self.con.execute("ROLLBACK")
            raise

    def insert(self, table: str, row: dict) -> int:
        cols = [k for k in row if k != "id"]
        return self.x(f"INSERT INTO {table}({','.join(cols)}) VALUES({','.join('?' * len(cols))})",
                      [row[c] for c in cols])

    def update(self, table: str, rid: int, row: dict) -> None:
        cols = [k for k in row if k != "id"]
        if cols:
            self.x(f"UPDATE {table} SET {','.join(c + '=?' for c in cols)} WHERE id=?", [row[c] for c in cols] + [rid])

    def upsert(self, table: str, row: dict) -> int:
        if row.get("id"):
            self.update(table, row["id"], row)
            return row["id"]
        return self.insert(table, row)

    def delete(self, table: str, rid: int) -> None:
        self.x(f"DELETE FROM {table} WHERE id=?", (rid,))

    # ---------------------------------------------------------- settings / log
    def settings(self) -> dict:
        """Settings + '_rule'(key, date) to read the Rules table (rates/limits by effective date)."""
        from . import rules
        st = {r["key"]: r["value"] for r in self.q("SELECT key,value FROM settings")}
        st["_rule"] = lambda key, on=None: rules.get(self, key, on)
        return st

    def set_setting(self, key: str, value) -> None:
        self.x("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (key, "" if value is None else str(value)))

    def log(self, action: str, detail: str) -> None:
        self.x("INSERT INTO log(at,user,pc,action,detail) VALUES(?,?,?,?,?)",
               (dt.datetime.now().isoformat(timespec="seconds"), user_name(), socket.gethostname(), action, detail))

    # ---------------------------------------------------------- posting lock (one PC posts at a time)
    @contextlib.contextmanager
    def lock(self, name: str = "tally_post", wait: float = 20):
        me = f"{user_name()}@{socket.gethostname()}"
        t0 = time.time()
        while True:
            with self.tx():
                r = self.one("SELECT holder, at FROM locks WHERE name=?", (name,))
                if not r or time.time() - (r["at"] or 0) > 300 or r["holder"] == me:
                    self.x("INSERT OR REPLACE INTO locks(name,holder,at) VALUES(?,?,?)", (name, me, time.time()))
                    break
            if time.time() - t0 > wait:
                raise RuntimeError(f"{r['holder']} is posting to Tally right now. Try again in a minute.")
            time.sleep(1)
        try:
            yield
        finally:
            self.x("DELETE FROM locks WHERE name=? AND holder=?", (name, me))

    def _daily_backup(self) -> None:
        d = os.path.join(self.data_dir, "backups")
        target = os.path.join(d, f"gudakesa_{dt.date.today():%Y%m%d}.db")
        if not os.path.exists(target):
            try:
                with sqlite3.connect(target) as b:
                    self.con.backup(b)
                old = sorted(f for f in os.listdir(d) if f.startswith("gudakesa_"))[:-30]
                for f in old:
                    os.remove(os.path.join(d, f))
            except Exception:
                pass

    @property
    def stamp(self) -> str:
        return os.path.join(self.data_dir, "stamp_sign.png")


def frozen() -> bool:
    return getattr(sys, "frozen", False)
