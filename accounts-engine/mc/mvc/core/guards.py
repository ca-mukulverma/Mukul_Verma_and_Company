"""File-to-company guard (Standard part 7): every file brought in is checked against the company before use.

A file 'belongs' to a company when it carries that company's GSTIN or one of its bank account numbers.
  red    the file shows ONLY another company's GSTIN / account  -> blocked, cannot be overridden
  green  the file shows this company's GSTIN / account          -> fine
  amber  nothing found, or both companies found                  -> staff must confirm
"""
from __future__ import annotations

import json
import os
import re
import zipfile
from dataclasses import dataclass

from . import standard as S

GSTIN_RE = re.compile(r"\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b")


@dataclass
class Verdict:
    status: str                 # S.GREEN / S.AMBER / S.RED
    belongs_to: str | None      # company code the file belongs to, if known
    message: str


def file_text(path: str, limit: int = 3_000_000) -> str:
    """Plain text of a statement / GST file, good enough to look for GSTINs and account numbers."""
    ext = os.path.splitext(path)[1].lower()
    try:
        if ext in (".xlsx", ".xlsm"):
            parts = []
            with zipfile.ZipFile(path) as z:
                for n in z.namelist():
                    if n.startswith("xl/sharedStrings") or n.startswith("xl/worksheets/"):
                        parts.append(re.sub(r"<[^>]+>", " ", z.read(n).decode("utf-8", "ignore")))
            return " ".join(parts)[:limit]
        if ext == ".xls":
            try:
                import xlrd
                wb = xlrd.open_workbook(path)
                return " ".join(str(c.value) for sh in wb.sheets() for r in range(sh.nrows)
                                for c in sh.row(r))[:limit]
            except Exception:
                pass
        if ext == ".pdf":
            try:
                from pypdf import PdfReader
                return " ".join((p.extract_text() or "") for p in PdfReader(path).pages[:20])[:limit]
            except Exception:
                return ""
        if ext == ".json":
            with open(path, encoding="utf-8", errors="ignore") as f:
                return json.dumps(json.load(f))[:limit]
        with open(path, "rb") as f:
            raw = f.read(limit)
        return raw.decode("utf-8", "ignore")
    except Exception:
        return ""


def _digits(s: str) -> str:
    return re.sub(r"\D", "", s or "")


def marks_in(text: str, info: dict) -> list[str]:
    """Which of a company's marks (GSTIN, account numbers) appear in the text."""
    found = []
    up = text.upper()
    g = (info.get("gstin") or "").upper()
    if g and g in up:
        found.append(f"GSTIN {g}")
    flat = _digits(text)
    for b in info.get("banks", []):
        acc = _digits(b.get("account", ""))
        if len(acc) >= 8 and (acc in flat or re.search(r"\b" + re.escape(acc) + r"\b", text)):
            found.append(f"{b.get('ledger', 'bank')} account …{acc[-4:]}")
    return found


def check_text(text: str, current: str, infos: dict[str, dict], names: dict[str, str]) -> Verdict:
    """infos: code -> company_info (gstin, banks). names: code -> company name for messages."""
    hits = {code: marks_in(text, info) for code, info in infos.items()}
    mine = hits.get(current, [])
    others = {c: h for c, h in hits.items() if c != current and h}
    if mine and not others:
        return Verdict(S.GREEN, current, f"This file belongs to {names[current]} ({mine[0]}).")
    if others and not mine:
        other = next(iter(others))
        return Verdict(S.RED, other,
                       f"This file belongs to {names[other]} ({others[other][0]}). You are working in "
                       f"{names[current]}. Switch to {names[other]} to bring it in.")
    if others and mine:
        return Verdict(S.AMBER, None, f"This file shows details of both {names[current]} and "
                                      f"{', '.join(names[c] for c in others)}. Please check it is the right file.")
    return Verdict(S.AMBER, None, f"The app could not find {names[current]}'s GSTIN or bank account number in "
                                  "this file. Please confirm it is the right file before going on.")


def check_file(path: str, current: str, infos: dict[str, dict], names: dict[str, str]) -> Verdict:
    return check_text(file_text(path), current, infos, names)


def gstins_in(text: str) -> set[str]:
    return set(GSTIN_RE.findall(text.upper()))
