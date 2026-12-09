"""Tax-invoice PDF in the same layout as the TallyPrime print used by Gudakesa."""
from __future__ import annotations

import os

from reportlab.lib.colors import Color, black
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.lib.utils import simpleSplit
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

from .billing import STATE_CODES, Invoice, inr, num, s, words_inr  # noqa: F401

F, FB, FI = "Helvetica", "Helvetica-Bold", "Helvetica-Oblique"
RUPEE = "Rs."
for reg, bold in (("DejaVuSans.ttf", "DejaVuSans-Bold.ttf"),):
    for base in (os.path.join(os.path.dirname(__file__), "assets"), "/usr/share/fonts/truetype/dejavu"):
        if os.path.exists(os.path.join(base, reg)):
            try:
                pdfmetrics.registerFont(TTFont("DV", os.path.join(base, reg)))
                pdfmetrics.registerFont(TTFont("DVB", os.path.join(base, bold)))
                RUPEE = "\u20b9"
            except Exception:
                pass
            break


def _txt(c, x, y, t, font=F, size=8):
    c.setFont(font, size)
    c.drawString(x, y, t)


def _rtxt(c, x, y, t, font=F, size=8):
    c.setFont(font, size)
    c.drawRightString(x, y, t)


def _wrap(c, x, y, t, width, font=F, size=8, lead=9.5):
    for line in simpleSplit(t, font, size, width):
        _txt(c, x, y, line, font, size)
        y -= lead
    return y


def render(inv: Invoice, st: dict, path: str, stamp: str | None = None, draft: bool = False) -> str:
    c = canvas.Canvas(path, pagesize=A4)
    W, H = A4
    L, R, T = 15 * mm, W - 15 * mm, H - 18 * mm
    MID = L + (R - L) * 0.52
    COL3 = MID + (R - MID) / 2
    c.setLineWidth(0.6)
    c.setTitle(f"Tax Invoice {inv.number}")

    _txt(c, W / 2 - 30, T + 6, "Tax Invoice", FB, 13)
    top = T
    # ---------------- company block
    y = top - 10
    _txt(c, L + 3, y, s(st["Company Name"]), FB, 9.5)
    y -= 10
    for line in s(st["Company Address"]).split("|"):
        _txt(c, L + 3, y, line.strip(), F, 7.5); y -= 8.5
    for line in (f"LUT {s(st['LUT No'])}", f"GSTIN/UIN: {s(st['GSTIN'])}",
                 f"State Name : {s(st['State'])}, Code : {s(st['State Code']).zfill(2)}",
                 f"CIN: {s(st['CIN'])}", f"E-Mail : {s(st['Company Email'])}"):
        _txt(c, L + 3, y, line, F, 7.5); y -= 8.5
    comp_bottom = y - 2

    # ---------------- right header grid (4 rows)
    rows_h = [24, 30, 22, 22]
    ry = top
    cells = [
        (("Invoice No.", inv.number), ("Dated", f"{inv.date.day}-{inv.date:%b-%y}")),
        (("", ""), ("Mode/Terms of Payment", inv.terms_text)),        # TDS is never printed (MV, 28-Nov-2026)
        (("Reference No. & Date.", _po_line(inv)), ("Other References", s(inv.cust.get("Other Reference")))),
    ]
    for i, h in enumerate(rows_h[:3]):
        c.line(MID, ry, R, ry)
        for j, cell in enumerate(cells[i]):
            x0 = MID if j == 0 else COL3
            lab, val = cell
            if lab:
                _txt(c, x0 + 3, ry - 8, lab, F, 7)
                size = 7.5                       # long words (e.g. the PO's payment terms) shrink to fit 2 lines
                while size > 5.5 and len(simpleSplit(val, FB, size, COL3 - MID - 6)) > 2:
                    size -= 0.5
                lines = simpleSplit(val, FB, size, COL3 - MID - 6)
                if len(lines) > 2:
                    lines = [lines[0], lines[1][:-1] + "…"]
                _wrap(c, x0 + 3, ry - 17, " ".join(lines), COL3 - MID - 6, FB, size, size + 1)
            else:
                _wrap(c, x0 + 3, ry - 8, val, COL3 - MID - 6, FB, 7, 8)
        ry -= h
    c.line(COL3, top, COL3, ry)
    header_bottom = min(comp_bottom, ry)
    c.line(L, header_bottom, R, header_bottom)

    # ---------------- consignee / buyer + terms of delivery
    cust = inv.cust
    gstin = s(cust.get("GSTIN")).upper()
    state = s(cust.get("State")) or STATE_CODES.get(gstin[:2], "")
    code = gstin[:2] if gstin else s(cust.get("State Code"))
    name = s(cust.get("Print Name")) or inv.customer
    addr = [a.strip() for a in s(cust.get("Address")).split("|") if a.strip()]
    if s(cust.get("PIN")):
        addr.append(s(cust.get("PIN")))
    y = header_bottom - 9
    _txt(c, L + 3, y, "Consignee (Ship to)", F, 7)
    _txt(c, MID + 3, y, "Terms of Delivery", F, 7)
    _txt(c, MID + 3, y - 10, inv.terms_delivery, FB, 8)
    y -= 10
    if inv.consignee.get("name"):
        cname = inv.consignee["name"]
        caddr = [a.strip() for a in s(inv.consignee.get("address")).split("|") if a.strip()]
        cstate = inv.consignee.get("state") or state
        cgst = ""
    else:
        cname, caddr, cstate, cgst = name, addr, state, gstin
    _txt(c, L + 3, y, cname, FB, 8.5); y -= 9.5
    for a in caddr:
        y = _wrap(c, L + 3, y, a, MID - L - 8, F, 7.5, 8.5)
    if cgst:
        _txt(c, L + 3, y, f"GSTIN/UIN       :  {cgst}", F, 7.5); y -= 8.5
    ccode = next((k for k, v in STATE_CODES.items() if v == cstate), code)
    _txt(c, L + 3, y, f"State Name      :  {cstate}, Code : {ccode}", F, 7.5); y -= 4
    c.line(L, y, MID, y)
    y -= 8
    _txt(c, L + 3, y, "Buyer (Bill to)", F, 7); y -= 10
    _txt(c, L + 3, y, name, FB, 8.5); y -= 9.5
    for a in addr:
        y = _wrap(c, L + 3, y, a, MID - L - 8, F, 7.5, 8.5)
    if gstin:
        _txt(c, L + 3, y, f"GSTIN/UIN       :  {gstin}", F, 7.5); y -= 8.5
    _txt(c, L + 3, y, f"State Name      :  {state}, Code : {code}", F, 7.5); y -= 6
    party_bottom = y
    c.line(MID, header_bottom, MID, party_bottom)
    c.line(L, party_bottom, R, party_bottom)

    # ---------------- particulars table
    cx = [L, L + 9 * mm, R - 64 * mm, R - 44 * mm, R - 32 * mm, R]
    y = party_bottom - 8
    for (a, b), lab in zip(zip(cx, cx[1:]), ("Sl No.", "Particulars", "HSN/SAC", "GST Rate", "Amount")):
        _txt(c, a + 2, y, lab, F, 7)
    y -= 5
    c.line(L, y, R, y)
    table_top = party_bottom
    y -= 11
    sac = s(st.get("SAC")) or "998313"
    for i, ln in enumerate(inv.lines, 1):
        _txt(c, cx[0] + 3, y, str(i), F, 8)
        _txt(c, cx[1] + 6, y, ln.ledger, FB, 8.5)
        _txt(c, cx[2] + 3, y, ln.sac or sac, F, 8)
        _txt(c, cx[3] + 3, y, "18 %", F, 8)
        _rtxt(c, R - 3, y, inr(ln.amount), FB, 8.5)
        y -= 10
        for d in ln.desc:
            y = _wrap(c, cx[1] + 10, y, d, cx[2] - cx[1] - 14, FI, 7.5, 8.8)
        y -= 6
    y -= 6
    for lab, val in ((s(st["Ledger IGST"]), inv.igst), (s(st["Ledger CGST"]), inv.cgst),
                     (s(st["Ledger SGST"]), inv.sgst)):
        if val:
            _rtxt(c, cx[2] - 4, y, lab, FB, 8.5)
            _rtxt(c, R - 3, y, inr(val), FB, 8.5)
            y -= 11
    if inv.supply != "Taxable":
        y = _wrap(c, cx[1] + 6, y, f"Supply meant for {inv.supply.replace('-LUT','')} under LUT "
                  f"{s(st['LUT No'])} without payment of IGST", cx[2] - cx[1] - 10, FI, 7.5)
    if inv.round_off:
        _txt(c, cx[1] + 6, y, "Round Off", FB, 8.5)
        _rtxt(c, R - 3, y, inr(inv.round_off), FB, 8.5)
        y -= 11
    tot_y = min(y - 10, 255)
    for xx in cx[1:-1]:
        c.line(xx, table_top, xx, tot_y)
    c.line(L, tot_y, R, tot_y)
    _rtxt(c, cx[2] - 4, tot_y - 10, "Total", F, 8)
    _rtxt(c, R - 3, tot_y - 11, f"{RUPEE} {inr(inv.total)}", "DVB" if RUPEE != "Rs." else FB, 10)
    c.line(L, tot_y - 15, R, tot_y - 15)

    # ---------------- footer
    y = tot_y - 23
    _txt(c, L + 3, y, "Amount Chargeable (in words)", F, 7)
    _rtxt(c, R - 3, y, "E. & O.E", FI, 7)
    y = _wrap(c, L + 3, y - 10, words_inr(inv.total), MID - L - 10, FB, 8.5, 10)
    by = tot_y - 50
    _txt(c, MID - 10, by, "Company's Bank Details", F, 7.5)
    for lab, val in (("A/c Holder's Name", s(st["Company Name"])), ("Bank Name", s(st["Bank Name"])),
                     ("A/c No.", s(st["Bank Account"])), ("Branch & IFS Code", s(st["Bank Branch & IFSC"]))):
        by -= 9
        _txt(c, MID - 10, by, lab, F, 7.5)
        _txt(c, MID + 62, by, ":  " + val, FB, 7.5)
    ry2 = tot_y - 62                     # no TDS line on the bill: TDS is for our books only (MV, 28-Nov-2026)
    remarks = s(inv.cust.get("Attn"))
    if remarks:
        _txt(c, L + 3, ry2, "Remarks:", F, 7); ry2 -= 9
        _txt(c, L + 3, ry2, remarks, F, 7.5); ry2 -= 9
    _txt(c, L + 3, ry2 - 2, "Company's PAN", F, 7.5)
    _txt(c, L + 70, ry2 - 2, ":  " + s(st["PAN"]), FB, 7.5)
    sig_top = by - 6
    c.line(MID - 12, sig_top, R, sig_top)
    _rtxt(c, R - 3, sig_top - 9, f"for {s(st['Company Name'])}", FB, 8)
    if stamp and os.path.exists(stamp) and not draft:
        c.drawImage(stamp, MID + 10, sig_top - 58, width=150, height=150 * 160 / 647, mask="auto")
    _rtxt(c, R - 3, sig_top - 62, "Authorised Signatory", F, 7.5)
    bottom = sig_top - 68
    c.rect(L, bottom, R - L, top - bottom)
    c.line(MID - 12, tot_y - 15, MID - 12, bottom)
    _txt(c, W / 2 - 55, bottom - 12, "This is a Computer Generated Invoice", F, 7.5)

    if draft:
        c.saveState()
        c.setFillColor(Color(0.85, 0.1, 0.1, alpha=0.18))
        c.translate(W / 2, H / 2)
        c.rotate(35)
        c.setFont(FB, 90)
        c.drawCentredString(0, 0, "DRAFT")
        c.restoreState()
    c.showPage()
    c.save()
    return path


def _po_line(inv: Invoice) -> str:
    if not inv.po_no:
        return ""
    return inv.po_no + (f" dt. {inv.po_date.day}-{inv.po_date:%b-%y}" if inv.po_date else "")
