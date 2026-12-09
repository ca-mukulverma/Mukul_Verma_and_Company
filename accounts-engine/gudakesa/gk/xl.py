"""Small helper to write neat, formatted Excel workings."""
from __future__ import annotations

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

NAVY = "1F3864"
THIN = Side(style="thin", color="BFBFBF")


class Book:
    def __init__(self, title: str, subtitle: str = ""):
        self.wb = Workbook()
        self.wb.remove(self.wb.active)
        self.title, self.subtitle = title, subtitle

    def sheet(self, name: str, headers: list[str], rows: list[list], widths: list[int] | None = None,
              money_cols: tuple = (), note: str = "", total_cols: tuple = ()):
        ws = self.wb.create_sheet(name[:31])
        ws["A1"] = self.title
        ws["A1"].font = Font(bold=True, size=13, color=NAVY)
        ws["A2"] = f"{name} {('- ' + self.subtitle) if self.subtitle else ''}"
        ws["A2"].font = Font(italic=True, color="595959")
        r0 = 4
        if note:
            ws["A3"] = note
            ws["A3"].font = Font(size=9, color="7F7F7F")
        for j, h in enumerate(headers, 1):
            c = ws.cell(r0, j, h)
            c.fill = PatternFill("solid", fgColor=NAVY)
            c.font = Font(color="FFFFFF", bold=True)
            c.alignment = Alignment(wrap_text=True, vertical="center")
        for i, row in enumerate(rows, r0 + 1):
            for j, v in enumerate(row, 1):
                c = ws.cell(i, j, v)
                c.border = Border(bottom=THIN)
                if j - 1 in money_cols and isinstance(v, (int, float)):
                    c.number_format = "#,##,##0.00"
        if total_cols and rows:
            tr = r0 + len(rows) + 1
            ws.cell(tr, 1, "TOTAL").font = Font(bold=True)
            for j in total_cols:
                col = get_column_letter(j + 1)
                c = ws.cell(tr, j + 1, f"=SUM({col}{r0 + 1}:{col}{tr - 1})")
                c.font = Font(bold=True)
                c.number_format = "#,##,##0.00"
        for j, h in enumerate(headers, 1):
            w = (widths[j - 1] if widths and j <= len(widths) else max(10, min(45, len(str(h)) + 4)))
            ws.column_dimensions[get_column_letter(j)].width = w
        ws.freeze_panes = ws.cell(r0 + 1, 2)
        ws.row_dimensions[r0].height = 30
        return ws

    def kv(self, name: str, pairs: list[tuple], note: str = ""):
        """Two/three column summary sheet: (label, value[, remark]); label starting with '#' = section."""
        ws = self.wb.create_sheet(name[:31], 0)
        ws["A1"] = self.title
        ws["A1"].font = Font(bold=True, size=13, color=NAVY)
        ws["A2"] = self.subtitle
        ws["A2"].font = Font(italic=True, color="595959")
        if note:
            ws["A3"] = note
            ws["A3"].font = Font(size=9, color="7F7F7F")
        r = 5
        for p in pairs:
            label = p[0]
            if label.startswith("#"):
                c = ws.cell(r, 1, label[1:].strip())
                c.font = Font(bold=True, color="FFFFFF")
                for j in range(1, 7):
                    ws.cell(r, j).fill = PatternFill("solid", fgColor=NAVY)
                r += 1
                continue
            ws.cell(r, 1, label)
            for j, v in enumerate(p[1:], 2):
                c = ws.cell(r, j, v)
                if isinstance(v, (int, float)):
                    c.number_format = "#,##,##0.00"
            r += 1
        ws.column_dimensions["A"].width = 52
        for col in "BCDEF":
            ws.column_dimensions[col].width = 18
        return ws

    def save(self, path: str) -> str:
        self.wb.save(path)
        return path
