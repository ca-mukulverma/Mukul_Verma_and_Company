"""Reading the client's own sheets (Day Sheet, voucher list, salary sheet, TDS sheet, loan schedule).

The client's sheets are not in one fixed layout, so columns are found by their headings: every module gives the
names a heading may have (WANT = {field: [heading, heading, ...]}). Headings are compared without spaces, dots and
case; an exact heading beats one that only contains the word. Every sheet of a workbook is read (a Day Sheet often has
one sheet per day); a sheet with no heading row is skipped.

Each record: {field: value, "_sheet": sheet name, "_row": row number in Excel, "_date_hint": a date written above the
headings or in the sheet's name (used when the rows carry no date)}.
"""
from __future__ import annotations

import datetime as dt
import os
import re

from .bankread import _csv_rows, _html_rows, money, pdate, s


class SheetError(ValueError):
    pass


def norm(v) -> str:
    return re.sub(r"[^a-z0-9%]", "", s(v).lower())


def tables(path: str) -> list[tuple[str, list[list]]]:
    """Every sheet as (name, rows)."""
    ext = os.path.splitext(path)[1].lower()
    if ext in (".xlsx", ".xlsm"):
        from openpyxl import load_workbook
        wb = load_workbook(path, data_only=True, read_only=True)
        return [(ws.title, [list(r) for r in ws.iter_rows(values_only=True)]) for ws in wb.worksheets]
    if ext == ".xls":
        import xlrd
        try:
            book = xlrd.open_workbook(path)
        except Exception:  # noqa - an HTML table saved as .xls
            return [("Sheet1", _html_rows(path))]
        out = []
        for sh in book.sheets():
            rows = []
            for i in range(sh.nrows):
                row = []
                for j in range(sh.ncols):
                    c = sh.cell(i, j)
                    row.append(xlrd.xldate_as_datetime(c.value, book.datemode) if c.ctype == xlrd.XL_CELL_DATE
                               else c.value)
                rows.append(row)
            out.append((sh.name, rows))
        return out
    if ext in (".csv", ".txt"):
        return [(os.path.basename(path), _csv_rows(path))]
    if ext in (".htm", ".html"):
        return [(os.path.basename(path), _html_rows(path))]
    if ext == ".pdf":
        return [(os.path.basename(path), pdf_rows(path))]
    raise SheetError("Use the sheet as Excel (.xlsx / .xls), CSV or a PDF with a table (a scanned PDF must first be "
                     "turned into Excel).")


def pdf_rows(path: str) -> list[list]:
    """The tables of a text PDF (e.g. a lender's repayment schedule), all pages one after the other. Cells that
    wrap inside a table cell are joined ('4,50,60,0' + '00.00')."""
    import pdfplumber
    rows = []
    with pdfplumber.open(path) as pdf:
        for page in pdf.pages:
            for t in page.extract_tables():
                rows += [[(c or "").replace("\n", "") for c in r] for r in t]
    if not rows:
        raise SheetError("No table could be read from this PDF (a scanned PDF must first be turned into Excel).")
    return rows


def excel_date(v) -> dt.date | None:
    """A date cell: a real date, text like 01.09.2026, or an Excel day number such as 46295 (= 30-Sep-2026)."""
    if isinstance(v, (int, float)) and not isinstance(v, bool) and 30000 < v < 80000:
        return dt.date(1899, 12, 30) + dt.timedelta(days=int(v))
    d = pdate(v)
    if d is None and isinstance(v, str):
        d = pdate(v.strip().replace(".", "/")) or date_in_text(v)
    return d


def match_columns(row: list, want: dict[str, list[str]]) -> dict[str, int]:
    """field -> column. Exact headings first (for all fields), then headings that contain the word."""
    heads = [norm(c) for c in row]
    used, out = set(), {}
    for exact in (True, False):
        for field, names in want.items():
            if field in out:
                continue
            for name in names:
                n = norm(name)
                hit = next((i for i, h in enumerate(heads) if h and i not in used and
                            (h == n if exact else (len(n) >= 3 and n in h))), None)
                if hit is not None:
                    out[field] = hit
                    used.add(hit)
                    break
    return out


def date_in_text(t: str) -> dt.date | None:
    t = s(t)
    for m in re.finditer(r"\d{1,2}[./\-]\d{1,2}[./\-]\d{2,4}|\d{1,2}[\s\-][A-Za-z]{3,9}[\s\-,]+\d{2,4}|\d{4}-\d{2}-\d{2}", t):
        txt = m.group(0).replace(".", "/")
        d = pdate(txt) or pdate(re.sub(r"\s+", "-", txt)) or pdate(txt.replace("-", " "))
        if not d:
            for f in ("%d-%B-%Y", "%d %B %Y", "%d-%B-%y", "%d %B, %Y"):
                try:
                    d = dt.datetime.strptime(txt, f).date()
                    break
                except ValueError:
                    pass
        if d:
            return d
    return None


def records(path: str, want: dict[str, list[str]], need: tuple[str, ...] = (), any_of: tuple[str, ...] = ()) \
        -> list[dict]:
    """Rows under every heading row of every sheet. A sheet may hold more than one table (e.g. a salary sheet with
    a table for staff without PF and another for EPF staff): each new heading row starts a new table, and its
    records carry the title written above it ('_title') and the table's number ('_table')."""
    out = []
    found_header = False

    def is_header(row):
        if any(isinstance(x, (int, float, dt.date)) and not isinstance(x, bool) for x in row):
            return None                                   # a heading row has words only
        if sum(1 for x in row if x not in (None, "")) < 2:
            return None
        c = match_columns(row, want)
        exact = {f for f, i in c.items() if norm(row[i]) in {norm(n) for n in want[f]}}
        if not exact:                                     # at least one heading must be a heading word exactly
            return None
        ok = all(k in c for k in need) and (not any_of or any(k in c for k in any_of)) and len(c) >= 2
        return c if ok else None
    for name, rows in tables(path):
        hint = date_in_text(name)
        cols, title, table, last_text = None, "", 0, ""
        for j, row in enumerate(rows, start=1):
            if not any(c not in (None, "") for c in row):
                continue
            c = is_header(row)
            if c:
                cols, title, table = c, last_text, table + 1
                found_header = True
                continue
            filled = [x for x in row if x not in (None, "")]
            if cols is None:
                for cell in filled:
                    if isinstance(cell, (dt.date, dt.datetime)):
                        hint = pdate(cell)
                    elif not hint:
                        hint = date_in_text(str(cell))
                if len(filled) == 1 and isinstance(filled[0], str):
                    last_text = s(filled[0])
                continue
            if len(filled) == 1 and isinstance(filled[0], str) and len(filled[0].strip()) > 3:
                last_text = s(filled[0])                      # a title line between two tables
                continue
            rec = {f: (row[k] if k < len(row) else None) for f, k in cols.items()}
            rec["_sheet"], rec["_row"], rec["_date_hint"] = name, j, hint
            rec["_title"], rec["_table"] = title, table
            rec["_text"] = " ".join(s(x) for x in filled)
            out.append(rec)
    if not found_header:
        names = ", ".join(f"'{v[0]}'" for v in want.values() if v)
        raise SheetError(f"No heading row found. The sheet needs headings like {names}.")
    return out


def num(v) -> float:
    return round(money(v), 2)


def is_total(rec: dict) -> bool:
    return bool(re.search(r"\b(GRAND\s*)?TOTAL\b", (rec.get("_text") or "").upper()))


def fy_quarter(d: dt.date) -> str:
    """Financial-year quarter: Apr-Jun Q1 … Jan-Mar Q4, e.g. '2026-27 Q3'."""
    fy = d.year if d.month >= 4 else d.year - 1
    q = (d.month - 4) % 12 // 3 + 1
    return f"{fy}-{str(fy + 1)[2:]} Q{q}"


def quarter_range(q: str) -> tuple[dt.date, dt.date]:
    m = re.match(r"(\d{4})-\d{2} Q([1-4])$", q.strip())
    if not m:
        raise ValueError("Quarter like '2026-27 Q3'")
    fy, n = int(m.group(1)), int(m.group(2))
    start_month = (3 + 3 * (n - 1)) % 12 + 1
    y = fy if start_month >= 4 else fy + 1
    d1 = dt.date(y, start_month, 1)
    end_m = start_month + 2
    d2 = dt.date(y + (end_m == 12), end_m % 12 + 1, 1) - dt.timedelta(days=1)
    return d1, d2


def month_range(ym: str) -> tuple[dt.date, dt.date]:
    y, m = (int(v) for v in ym.split("-"))
    d1 = dt.date(y, m, 1)
    return d1, dt.date(y + (m == 12), m % 12 + 1, 1) - dt.timedelta(days=1)
