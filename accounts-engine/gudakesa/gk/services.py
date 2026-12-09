"""Business operations used by the screens: seed data, Tally sync, billing preview and posting."""
from __future__ import annotations

import datetime as dt
import json
import os
import re
from decimal import Decimal

from . import billing as B
from . import pdfinv
from . import po as PO
from .db import ASSETS, DB, user_name
from .tally import Tally, TallyError

today = dt.date.today


def tally_of(db: DB) -> Tally:
    st = db.settings()
    return Tally(st.get("Tally URL"), st.get("Tally Company"))


# ------------------------------------------------------------------ first run
def seed(db: DB) -> None:
    if db.one("SELECT COUNT(*) n FROM customers")["n"]:
        return
    data = json.load(open(os.path.join(ASSETS, "seed.json"), encoding="utf-8"))
    with db.tx():
        for c in data["customers"]:
            db.insert("customers", {k: v for k, v in c.items()})
        for r in data["resources"]:
            db.insert("resources", r)
        for b in data["banks"]:
            db.insert("bank_accounts", b)
        for r in data["rules"]:
            db.insert("bank_rules", r)
    db.log("SETUP", "customers, resources, bank accounts and bank rules loaded from the Tally extract")


def safe(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", name or "").strip("_")


# ------------------------------------------------------------------ customers from Tally
def sync_customers(db: DB, progress=None) -> str:
    t = tally_of(db)
    if progress:
        progress("Reading ledgers from Tally ...")
    m = t.masters()
    groups = {g.get("NAME"): g.get("PARENT", "") for g in m.get("GROUP", [])}

    def under(parent: str, target: str) -> bool:
        seen = set()
        while parent and parent not in seen:
            if parent == target:
                return True
            seen.add(parent)
            parent = groups.get(parent, "")
        return False

    added = updated = 0
    with db.tx():
        for l in m.get("LEDGER", []):
            if not under(l.get("PARENT", ""), "Sundry Debtors"):
                continue
            name = l.get("NAME", "").strip()
            row = {"print_name": l.get("MAIL_MAILINGNAME") or name, "address": l.get("MAIL_ADDRESS", ""),
                   "pin": l.get("MAIL_PINCODE", ""), "state": l.get("MAIL_STATE") or l.get("PRIORSTATENAME", ""),
                   "gstin": (l.get("GSTREG_GSTIN") or l.get("PARTYGSTIN") or "").upper(),
                   "reg_type": l.get("GSTREG_GSTREGISTRATIONTYPE") or "Regular"}
            ex = db.one("SELECT id FROM customers WHERE ledger=?", (name,))
            if ex:
                db.update("customers", ex["id"], row)
                updated += 1
            else:
                credit = re.findall(r"\d+", l.get("BILLCREDITPERIOD", "") or "")
                db.insert("customers", {"ledger": name, **row, "credit_days": int(credit[0]) if credit else 30,
                                        "notes": "added from Tally - set TDS %"})
                added += 1
    msg = f"Customers from Tally: {added} new, {updated} refreshed"
    db.log("SYNC", msg)
    return msg


# ------------------------------------------------------------------ billing
def build_invoice(db: DB, table: str, rid: int, st: dict | None = None) -> B.Invoice:
    st = st or db.settings()
    if table == "orders":
        o = db.one("SELECT * FROM orders WHERE id=?", (rid,))
        c = db.one("SELECT * FROM customers WHERE ledger=?", (o["customer"],))
        return B.order_invoice(o, c, st)
    d = db.one("SELECT * FROM resource_days WHERE id=?", (rid,))
    r = db.one("SELECT * FROM resources WHERE name=?", (d["resource"],))
    c = db.one("SELECT * FROM customers WHERE ledger=?", (r["customer"],)) if r else None
    return B.resource_invoice(d, r, c, st)


def ready_invoices(db: DB) -> list[B.Invoice]:
    st = db.settings()
    out = [build_invoice(db, "orders", o["id"], st)
           for o in db.q("SELECT id FROM orders WHERE status='READY' ORDER BY bill_date, id")]
    out += [build_invoice(db, "resource_days", d["id"], st)
            for d in db.q("SELECT id FROM resource_days WHERE status='READY' ORDER BY bill_date, id")]
    return out


def draft_pdf(db: DB, inv: B.Invoice) -> str:
    path = os.path.join(db.data_dir, "drafts", f"DRAFT_{safe(inv.key)}.pdf")
    keep = inv.number
    inv.number = inv.number or "(on posting)"
    try:
        pdfinv.render(inv, db.settings(), path, None, draft=True)
    finally:
        inv.number = keep
    return path


def check_against_tally(db: DB, invs: list[B.Invoice], t: Tally) -> None:
    st = db.settings()
    leds = t.ledger_names()
    fixed = [st["Ledger IGST"], st["Ledger CGST"], st["Ledger SGST"], st["Ledger Round Off"]]
    for inv in invs:
        need = fixed + ([st["Ledger TDS Receivable"]] if inv.tds and inv.tds_entry else [])
        inv.errors += [f"ledger '{l}' (Settings) not found in Tally" for l in need if l not in leds]
        if inv.customer and inv.customer not in leds:
            inv.errors.append(f"party ledger '{inv.customer}' not found in Tally")
        inv.errors += [f"sales ledger '{l.ledger}' not found in Tally" for l in inv.lines if l.ledger not in leds]
    try:
        refresh_tally_sales(db, t)
    except TallyError as e:
        for inv in invs:
            inv.errors.append(f"could not read sales bills from Tally to check the PO: {e}")
        return
    po_check(db, invs)


# ------------------------------------------------------------------ purchase orders (register, parts, duplicates)
def refresh_tally_sales(db: DB, t: Tally | None = None, progress=None) -> int:
    """Copy of every sales bill in Tally (this and last financial year) with its PO number, so the app can stop a PO
    being billed twice and show how much of a PO is billed. Value before GST = lines on Sales Accounts ledgers."""
    t = t or tally_of(db)
    if progress:
        progress("Reading sales bills and PO numbers from Tally ...")
    a, b = B.fy_bounds(today())
    rows = t.sales_index(dt.date(a.year - 1, 4, 1), b)
    sales_leds = {r["name"] for r in db.q("SELECT name FROM ledger_cache WHERE primary_group='Sales Accounts'")}
    with db.tx():
        db.x("DELETE FROM tally_sales")
        for v in rows:
            taxable = sum(amt for led, amt in v["lines"] if led in sales_leds) if sales_leds else None
            if not taxable:
                taxable = round(v["total"] / 1.18, 2) if v["total"] else 0
            d = v["date"]
            d = f"{d[:4]}-{d[4:6]}-{d[6:8]}" if len(d) == 8 else d
            for p in v["pos"] or [""]:
                db.insert("tally_sales", {"number": v["number"], "date": d, "party": v["party"], "po_no": p,
                                          "total": v["total"], "taxable": round(taxable, 2)})
    db.set_setting("_sales_refreshed", dt.datetime.now().isoformat(timespec="minutes"))
    return len(rows)


def _same_po(a: str, b: str) -> bool:
    na, nb = PO.norm(a), PO.norm(b)
    if not na or not nb:
        return False
    return na == nb or (min(len(na), len(nb)) >= 6 and (na.endswith(nb) or nb.endswith(na)))


def po_bills(db: DB, po_no: str) -> list[dict]:
    """Sales already made on this PO: from Tally (copy) plus bills posted by the app since the last Tally read."""
    out, seen = [], set()
    for r in db.q("SELECT number, date, party, po_no, taxable, total FROM tally_sales WHERE po_no<>''"):
        if _same_po(r["po_no"], po_no) and r["number"] not in seen:
            seen.add(r["number"])
            out.append({**r, "source": "Tally"})
    for r in db.q("SELECT number, date, customer AS party, po_no, taxable, total FROM invoices"):
        if _same_po(r["po_no"], po_no) and r["number"] not in seen:
            seen.add(r["number"])
            out.append({**r, "source": "this app"})
    return sorted(out, key=lambda r: (r["date"] or "", r["number"] or ""))


def po_register(db: DB, po_no: str) -> dict | None:
    for r in db.q("SELECT * FROM pos"):
        if _same_po(r["po_no"], po_no):
            return r
    return None


def po_schedule(db: DB, po: dict) -> list[dict]:
    if po.get("kind") == "SCHEDULE":
        return db.q("SELECT due, amount, note FROM po_schedule WHERE po_id=? ORDER BY due, id", (po["id"],))
    if po.get("kind") == "INSTALMENTS" and po.get("bills_planned"):
        first = B.as_date(po.get("first_bill")) or B.as_date(po.get("po_date")) or today()
        return [{"due": d.isoformat(), "amount": a, "note": f"part {i} of {po['bills_planned']}"}
                for i, (d, a) in enumerate(PO.instalments(po.get("value") or 0, po["bills_planned"], first,
                                                          po.get("frequency") or "Monthly"), 1)]
    return []


def po_list(db: DB, on: dt.date | None = None) -> list[dict]:
    on = on or today()
    out = []
    for p in db.q("SELECT * FROM pos ORDER BY status, po_date DESC, id DESC"):
        st = PO.status(p, po_schedule(db, p), po_bills(db, p["po_no"]), on)
        out.append({**p, **st, "kind_text": PO.KINDS.get(p.get("kind") or "ONE", p.get("kind"))})
    return out


def save_po(db: DB, row: dict, schedule: list[dict] | None = None) -> int:
    row = {k: v for k, v in row.items() if k in ("customer", "po_no", "po_date", "kind", "value", "bills_planned",
                                                    "frequency", "first_bill", "period_to", "ledger", "description",
                                                    "file", "notes", "status")}
    if not (row.get("po_no") or "").strip():
        raise ValueError("PO number is needed")
    with db.tx():
        old = po_register(db, row["po_no"])
        if old:
            db.update("pos", old["id"], row)
            pid = old["id"]
        else:
            row.update({"created_by": user_name(), "created_at": dt.datetime.now().isoformat(timespec="seconds")})
            pid = db.insert("pos", row)
        if schedule is not None:
            db.x("DELETE FROM po_schedule WHERE po_id=?", (pid,))
            for s_ in schedule:
                if s_.get("due") and s_.get("amount"):
                    db.insert("po_schedule", {"po_id": pid, "due": s_["due"], "amount": float(s_["amount"]),
                                              "note": s_.get("note") or ""})
        db.log("PO", f"PO {row['po_no']} saved ({PO.KINDS.get(row.get('kind') or 'ONE')})")
    return pid


def next_bill_order(db: DB, po_id: int) -> int:
    """Draft order for the next part of a PO billed in parts (amount = next instalment / what is left)."""
    p = db.one("SELECT * FROM pos WHERE id=?", (po_id,))
    st = PO.status(p, po_schedule(db, p), po_bills(db, p["po_no"]), today())
    if st["state"] == "COMPLETE":
        raise ValueError(f"PO {p['po_no']} is fully billed")
    part = f"part {st['bills_done'] + 1}" + (f" of {st['bills_planned']}" if st["bills_planned"] else "")
    amt = st["next_amount"] or 0
    desc = (p.get("description") or "").strip()
    desc = (desc + "\n" if desc else "") + f"Billing {part} against PO {p['po_no']}"
    oid = db.insert("orders", {"status": "DRAFT", "source": "PO", "customer": p["customer"], "po_no": p["po_no"],
                               "po_date": p["po_date"], "evidence": p.get("file") or "", "terms_delivery": "Immediate",
                               "lines_json": json.dumps([{"ledger": p.get("ledger") or "", "amount": amt,
                                                          "description": desc}]),
                               "remarks": f"Made from PO register: {part}", "created_by": user_name(),
                               "created_at": dt.datetime.now().isoformat(timespec="seconds")})
    db.log("PO", f"draft bill {part} made for PO {p['po_no']}")
    return oid


def import_po_files(db: DB, paths: list[str], progress=None) -> list[dict]:
    """Read PO PDFs / screenshots and make one DRAFT order each, filled with what the PO says. Staff check and
    approve (Save - ready to bill). A PO already billed in Tally is flagged at once."""
    import shutil
    customers = db.q("SELECT ledger, gstin FROM customers WHERE active=1")
    try:
        refresh_tally_sales(db, progress=progress)
    except Exception as e:  # noqa - reading POs must work even when Tally is closed
        if progress:
            progress(f"Tally not read ({e}) - duplicate check will run at posting")
    out = []
    for i, path in enumerate(paths, 1):
        name = os.path.basename(path)
        if progress:
            progress(f"Reading PO {i} of {len(paths)}: {name}")
        try:
            text, ocr = PO.file_text(path, progress)
            r = PO.read_po_text(text, customers)
        except Exception as e:  # noqa
            out.append({"file": name, "ok": False, "msg": f"could not read: {e}"})
            continue
        dest = os.path.join(db.data_dir, "evidence", name)
        if os.path.abspath(path) != os.path.abspath(dest):
            shutil.copy(path, dest)
        notes = list(r["notes"]) + (["read by OCR (scanned) - check every figure"] if ocr else [])
        if r["missing"]:
            notes.insert(0, "NOT FOUND: " + ", ".join(r["missing"]))
        dup = po_bills(db, r["po_no"]) if r["po_no"] else []
        reg = po_register(db, r["po_no"]) if r["po_no"] else None
        if dup and not (reg and reg.get("kind") != "ONE"):
            notes.insert(0, "ALREADY BILLED IN TALLY: " + ", ".join(f"{b['number']} dt {b['date']}" for b in dup))
        desc = r["description"] + (f"\nPeriod: {r['period']}" if r["period"] and r["period"] not in r["description"]
                                   else "")
        oid = db.insert("orders", {
            "status": "DRAFT", "source": "PO", "customer": r["customer"], "po_no": r["po_no"],
            "po_date": r["po_date"].isoformat() if r["po_date"] else None, "evidence": dest,
            "terms_delivery": "Immediate", "pay_terms": r.get("pay_terms") or None, "credit_days": r.get("credit_days"),
            "source_detail": "APP",
            "lines_json": json.dumps([{"ledger": "", "amount": r["taxable"] or 0, "description": desc.strip()}]),
            "remarks": "Read from PO: " + ("; ".join(notes) if notes else "all main details found - check"),
            "created_by": user_name(), "created_at": dt.datetime.now().isoformat(timespec="seconds")})
        db.log("PO-READ", f"{name} -> draft order #{oid} ({r['po_no'] or 'PO no not found'})")
        out.append({"file": name, "ok": True, "order": oid, "po_no": r["po_no"], "customer": r["customer"],
                    "taxable": r["taxable"], "missing": r["missing"], "notes": notes, "duplicate": bool(dup)})
    return out


def claude_po_start(db: DB, path: str) -> dict:
    """Step 1 of 'Read PO with Claude': keep a copy of the PO as evidence and give the instructions to paste."""
    import shutil
    from . import claude_po as CP
    dest = os.path.join(db.data_dir, "evidence", os.path.basename(path))
    if os.path.abspath(path) != os.path.abspath(dest):
        shutil.copy(path, dest)
    db.log("PO-CLAUDE", f"{os.path.basename(path)} sent for reading in Claude chat")
    return {"file": dest, "instructions": CP.INSTRUCTIONS,
            "url": db.settings().get("Claude Chat Address") or "https://claude.ai/new"}


def claude_po_import(db: DB, answer_text: str, evidence: str = "", progress=None) -> list[dict]:
    """Step 3: Claude's answer (pasted or a .json file) -> one DRAFT order per PO, checked like the in-app reader.
    A PO billed in parts (instalments / schedule / as and when) is also put in the PO register."""
    from . import claude_po as CP
    if answer_text and os.path.exists(answer_text.strip()) and answer_text.strip().lower().endswith((".json", ".txt")):
        answer_text = open(answer_text.strip(), encoding="utf-8").read()
    customers = db.q("SELECT ledger, gstin FROM customers WHERE active=1")
    pos = CP.read_answer(answer_text, customers)
    try:
        refresh_tally_sales(db, progress=progress)
    except Exception as e:  # noqa - must work with Tally closed; the PO check runs again at posting
        if progress:
            progress(f"Tally not read ({e}) - duplicate check will run at posting")
    out = []
    for r in pos:
        notes = list(r["notes"])
        if r["missing"]:
            notes.insert(0, "NOT FOUND: " + ", ".join(r["missing"]))
        dup = po_bills(db, r["po_no"]) if r["po_no"] else []
        reg = po_register(db, r["po_no"]) if r["po_no"] else None
        kind = str((r["billing"] or {}).get("kind") or "ONE").upper()
        if dup and not (reg and reg.get("kind") != "ONE") and kind == "ONE":
            notes.insert(0, "ALREADY BILLED IN TALLY: " + ", ".join(f"{b['number']} dt {b['date']}" for b in dup))
        if r["end_customer"]:
            notes.append(f"end customer: {r['end_customer']}")
        lines = r["items"]
        if kind in PO.KINDS and kind != "ONE" and r["po_no"] and r["customer"]:
            b = r["billing"]
            sched = [{"due": d.isoformat(), "amount": CP._num(x.get("amount"))} for x in (b.get("schedule") or [])
                     if isinstance(x, dict) for d in [CP._date(x.get("due"))] if d]
            desc = "\n".join(l["description"] for l in lines if l["description"])
            save_po(db, {"customer": r["customer"], "po_no": r["po_no"],
                         "po_date": r["po_date"].isoformat() if r["po_date"] else None, "kind": kind,
                         "value": r["taxable"], "bills_planned": int(b.get("parts") or 0) or (len(sched) or None),
                         "frequency": b.get("frequency") if b.get("frequency") in PO.FREQ_MONTHS else "Monthly",
                         "first_bill": sched[0]["due"] if sched else None, "description": desc, "file": evidence,
                         "notes": "read by Claude chat", "status": "OPEN"}, sched if kind == "SCHEDULE" else None)
            notes.insert(0, f"PO billed in parts ({PO.KINDS[kind]}) - added to 'POs billed in parts'; this draft is "
                            "the first part, change the amount if needed")
            st_ = PO.status(po_register(db, r["po_no"]), po_schedule(db, po_register(db, r["po_no"])),
                            po_bills(db, r["po_no"]), today())
            if st_["next_amount"]:
                lines = [{"ledger": "", "amount": st_["next_amount"], "description": desc}]
        oid = db.insert("orders", {
            "status": "DRAFT", "source": "PO", "source_detail": "CLAUDE", "customer": r["customer"],
            "po_no": r["po_no"], "po_date": r["po_date"].isoformat() if r["po_date"] else None, "evidence": evidence,
            "terms_delivery": r["terms_delivery"], "pay_terms": r["pay_terms"] or None, "credit_days": r["credit_days"],
            "consignee_name": r["consignee_name"] or None, "consignee_address": r["consignee_address"] or None,
            "consignee_state": r["consignee_state"] or None,
            "lines_json": json.dumps(lines),
            "remarks": "Read by Claude chat: " + ("; ".join(notes) if notes else "all main details found - check"),
            "created_by": user_name(), "created_at": dt.datetime.now().isoformat(timespec="seconds")})
        db.log("PO-CLAUDE", f"draft order #{oid} from Claude's answer ({r['po_no'] or 'PO no not found'})")
        out.append({"file": os.path.basename(evidence) or "Claude's answer", "ok": True, "order": oid,
                    "po_no": r["po_no"], "customer": r["customer"], "taxable": r["taxable"], "missing": r["missing"],
                    "notes": notes, "duplicate": bool(dup) and kind == "ONE", "credit_days": r["credit_days"],
                    "pay_terms": r["pay_terms"]})
    return out


def po_check(db: DB, invs: list[B.Invoice]) -> None:
    """Stop a PO being billed twice. One-bill PO already in Tally -> blocked. PO billed in parts -> allowed only
    while the PO value is not exceeded. Same PO twice in one posting -> second one blocked."""
    batch: dict[str, list[B.Invoice]] = {}
    for inv in invs:
        if inv.kind != "LICENCE" or not inv.po_no:
            continue
        key = PO.norm(inv.po_no)
        bills = po_bills(db, inv.po_no)
        reg = po_register(db, inv.po_no)
        earlier = batch.setdefault(key, [])
        if not reg or (reg.get("kind") or "ONE") == "ONE":
            if bills:
                b0 = bills[0]
                inv.errors.append(f"PO {inv.po_no} is ALREADY BILLED: {b0['number']} dt {b0['date']} "
                                  f"(Rs {B.inr(b0['total'] or 0)})"
                                  + (f" and {len(bills) - 1} more" if len(bills) > 1 else "")
                                  + ". Not posted. If this PO is billed in parts, add it in Billing > POs billed "
                                    "in parts.")
            elif earlier:
                inv.errors.append(f"PO {inv.po_no} is in this posting twice - only one bill per PO")
        else:
            st = PO.status(reg, po_schedule(db, reg), bills, today())
            this_and_batch = float(inv.taxable) + sum(float(e.taxable) for e in earlier)
            if reg.get("value") and st["billed"] + this_and_batch > float(reg["value"]) + 1:
                inv.errors.append(f"PO {inv.po_no}: value Rs {B.inr(reg['value'])}, already billed "
                                  f"Rs {B.inr(st['billed'])} - this bill would exceed the PO by "
                                  f"Rs {B.inr(st['billed'] + this_and_batch - float(reg['value']))}")
            elif st["bills_planned"] and st["bills_done"] + len(earlier) >= st["bills_planned"]:
                inv.errors.append(f"PO {inv.po_no}: all {st['bills_planned']} planned bills are already made")
            else:
                n = st["bills_done"] + len(earlier) + 1
                inv.warnings.append(f"PO billed in parts: this is bill {n}"
                                    + (f" of {st['bills_planned']}" if st["bills_planned"] else "")
                                    + (f"; Rs {B.inr(float(reg['value']) - st['billed'] - this_and_batch)} "
                                       "left after it" if reg.get("value") else ""))
        earlier.append(inv)


def post_invoices(db: DB, keys: list[tuple[str, int]], progress=None) -> list[dict]:
    """Post the chosen READY items. Numbers are given inside a lock so two PCs never take the same number."""
    st = db.settings()
    t = Tally(st.get("Tally URL"), st.get("Tally Company"))
    if not t.up():
        raise TallyError(f"Tally is not reachable at {st.get('Tally URL')}. Open TallyPrime with the company loaded.")
    results = []
    with db.lock():
        invs = [build_invoice(db, tb, rid, st) for tb, rid in keys]
        check_against_tally(db, invs, t)
        prefix, width = st["Invoice Prefix"], int(st.get("Number Width") or 3)
        a, b = B.fy_bounds(today())
        used = t.sales_numbers(a, b)
        used_app = [r["number"] for r in db.q("SELECT number FROM invoices")]
        nxt = max(B.next_number(used, prefix), B.next_number(used_app, prefix))
        from . import close as CL
        for inv in invs:
            if CL.is_closed(db, inv.date):
                inv.errors.append(f"{inv.date:%B %Y} is closed (Month close) - change the bill date or ask Admin")
        for inv in sorted(invs, key=lambda i: (i.date, i.customer)):
            if inv.errors:
                results.append({"key": inv.key, "ok": False, "msg": "; ".join(inv.errors)})
                continue
            inv.number = f"{prefix}{nxt:0{width}d}"
            if progress:
                progress(f"Posting {inv.number} - {inv.customer}")
            res = t.import_vouchers(B.sales_xml(inv, st))
            if not res["ok"]:
                msg = f"Tally rejected {inv.number}: {'; '.join(res['LINEERROR']) or res}"
                results.append({"key": inv.key, "ok": False, "msg": msg})
                db.log("POST-FAIL", msg)
                break                                   # stop: keep numbering continuous
            nxt += 1
            tds_msg = "no TDS journal" + ("" if inv.tds_entry or not inv.tds else " (you chose: no TDS entry)")
            if inv.tds and inv.tds_entry:
                r2 = t.import_vouchers(B.tds_xml(inv, st))
                tds_msg = "TDS journal posted" if r2["ok"] else f"TDS JOURNAL FAILED: {'; '.join(r2['LINEERROR'])}"
            month_dir = os.path.join(db.data_dir, "outbox", f"{inv.date:%Y-%m}")
            os.makedirs(month_dir, exist_ok=True)
            cust = safe(B.s(inv.cust.get("Print Name")) or inv.customer)[:40]
            pdf_path = os.path.join(month_dir, f"{safe(inv.number)}_{cust}.pdf")
            pdfinv.render(inv, st, pdf_path, db.stamp, draft=False)
            cap = B.caption(inv, st)
            with open(pdf_path[:-4] + "_whatsapp.txt", "w", encoding="utf-8") as f:
                f.write(cap + "\n")
            now = dt.datetime.now().isoformat(timespec="seconds")
            with db.tx():
                db.insert("invoices", {
                    "number": inv.number, "kind": inv.kind, "source_table": inv.source_sheet,
                    "source_id": inv.source_row, "date": inv.date.isoformat(), "customer": inv.customer,
                    "po_no": inv.po_no, "taxable": float(inv.taxable), "igst": float(inv.igst),
                    "cgst": float(inv.cgst), "sgst": float(inv.sgst), "round_off": float(inv.round_off),
                    "total": float(inv.total), "tds_pct": float(inv.tds_pct), "tds": float(inv.tds),
                    "net": float(inv.net_receivable), "due_date": inv.due_date.isoformat(), "pdf_path": pdf_path,
                    "caption": cap, "posted_by": user_name(), "posted_at": now,
                    "tally_result": f"sales created; {tds_msg}"})
                if inv.source_sheet == "orders":
                    db.update("orders", inv.source_row, {
                        "status": "BILLED", "invoice_no": inv.number, "taxable": float(inv.taxable),
                        "gst": float(inv.igst + inv.cgst + inv.sgst), "total": float(inv.total),
                        "tds": float(inv.tds), "posted_at": now})
                else:
                    db.update("resource_days", inv.source_row, {
                        "status": "BILLED", "invoice_no": inv.number, "amount": float(inv.taxable), "posted_at": now})
                db.log("POST", f"{inv.number} {inv.customer} Rs {B.inr(inv.total)}; {tds_msg}")
            results.append({"key": inv.key, "ok": True, "number": inv.number, "pdf": pdf_path, "caption": cap,
                            "msg": tds_msg})
    return results


WAITING = "waiting for days - made automatically on the 1st; confirm with Microgenesis"


def make_monthly_drafts(db: DB, on: dt.date | None = None) -> dict:
    """On (or after) the 1st: last month's draft bill for every active resource (full month assumed, waiting for the
    days) and the month's draft for every recurring bill. Runs once a month; never posts anything."""
    on = on or today()
    last = on.replace(day=1) - dt.timedelta(days=1)
    ym, this = last.strftime("%Y-%m"), on.strftime("%Y-%m")
    if db.settings().get("_monthly_drafts_ym") == this:
        return {"resources": 0, "recurring": 0}
    now = dt.datetime.now().isoformat(timespec="seconds")
    n_res = n_rec = 0
    with db.tx():
        for r in db.q("SELECT name FROM resources WHERE active=1"):
            if not db.one("SELECT id FROM resource_days WHERE resource=? AND month=?", (r["name"], ym)):
                db.insert("resource_days", {"month": ym, "resource": r["name"], "days": last.day, "ot_days": 0,
                                            "status": "DRAFT", "created_by": "Gudakesa Desk", "remarks": WAITING,
                                            "created_at": now})
                n_res += 1
        for rb in db.q("SELECT * FROM recurring_bills WHERE active=1"):
            if rb.get("date_from") and this < rb["date_from"][:7] or rb.get("date_to") and this > rb["date_to"][:7]:
                continue
            if rb.get("last_month"):
                ly, lm = int(rb["last_month"][:4]), int(rb["last_month"][5:7])
                gap = (on.year - ly) * 12 + on.month - lm
                if gap < (rb.get("every_months") or 1):
                    continue
            day = min(int(rb.get("bill_day") or 1), 28)
            db.insert("orders", {"status": "DRAFT", "source": "RECURRING", "customer": rb["customer"],
                                 "po_no": rb.get("po_no"), "po_date": rb.get("po_date"),
                                 "bill_date": on.replace(day=day).isoformat(), "lines_json": rb["lines_json"],
                                 "narration": rb.get("narration"), "remarks": f"recurring bill #{rb['id']} - check and "
                                                                               "mark READY",
                                 "created_by": "Gudakesa Desk", "created_at": now})
            db.update("recurring_bills", rb["id"], {"last_month": this})
            n_rec += 1
    db.set_setting("_monthly_drafts_ym", this)
    if n_res or n_rec:
        db.log("BILLING", f"monthly drafts made: {n_res} resource bill(s) for {ym} waiting for days, "
                          f"{n_rec} recurring bill(s)")
    return {"resources": n_res, "recurring": n_rec}


def po_usage(db: DB) -> list[dict]:
    """Per resource PO: value, billed (before tool + by the app), balance."""
    out = []
    for r in db.q("SELECT * FROM resources ORDER BY active DESC, name"):
        billed = (r.get("billed_before") or 0) + (db.one(
            "SELECT COALESCE(SUM(amount),0) s FROM resource_days WHERE resource=? AND status='BILLED'",
            (r["name"],))["s"] or 0)
        val = r.get("po_value") or 0
        out.append({**r, "billed": billed, "balance": (val - billed) if val else None})
    return out


def dashboard(db: DB) -> dict:
    d = {}
    d["orders_ready"] = db.one("SELECT COUNT(*) n FROM orders WHERE status='READY'")["n"]
    d["orders_draft"] = db.one("SELECT COUNT(*) n FROM orders WHERE status='DRAFT'")["n"]
    d["days_ready"] = db.one("SELECT COUNT(*) n FROM resource_days WHERE status='READY'")["n"]
    m1 = today().replace(day=1).isoformat()
    r = db.one("SELECT COUNT(*) n, COALESCE(SUM(total),0) t, COALESCE(SUM(taxable),0) tx FROM invoices "
               "WHERE date>=?", (m1,))
    d["month_invoices"], d["month_total"], d["month_taxable"] = r["n"], r["t"], r["tx"]
    d["not_shared"] = db.one("SELECT COUNT(*) n FROM invoices WHERE shared=0")["n"]
    d["bank_pending"] = db.one("SELECT COUNT(*) n FROM bank_lines WHERE status IN ('NEW','SUGGESTED')")["n"]
    d["purch_pending"] = db.one("SELECT COUNT(*) n FROM purchases WHERE status='DRAFT'")["n"]
    # resources with no row for last month
    last = (today().replace(day=1) - dt.timedelta(days=1)).strftime("%Y-%m")
    d["missing_days"] = [r["name"] for r in db.q("SELECT name FROM resources WHERE active=1")
                         if not db.one("SELECT id FROM resource_days WHERE resource=? AND month=?", (r["name"], last))]
    d["last_month"] = last
    d["recent"] = db.q("SELECT at,user,action,detail FROM log ORDER BY id DESC LIMIT 12")
    d["sales_by_month"] = db.q("SELECT substr(date,1,7) m, SUM(taxable) t FROM invoices GROUP BY m ORDER BY m DESC "
                               "LIMIT 12")
    return d


def todo_items(db: DB, on: dt.date | None = None) -> list[tuple[str, str, str]]:
    """Home checklist: everything pending or falling due, so nothing is left out. (text, screen, level) with level
    'red' (do now / overdue), 'amber' (due soon / waiting) or 'normal'. Reads only the database (fast, no Tally)."""
    on = on or today()
    st = db.settings()
    out: list[tuple[str, str, str]] = []
    add = lambda text, target, level="normal": out.append((text, target, level))
    one = lambda sql, a=(): db.one(sql, a)["n"]

    def due(key: str, default: int) -> int:
        try:
            return int(st["_rule"](key, on))
        except Exception:  # noqa - a missing rule must not break the Home screen
            return default

    def due_text(day: int, what: str, target: str, before: int = 5):
        if on.day <= day:
            left = day - on.day
            add(f"{what} - due {day:02d}-{on:%m-%Y}" + (" (TODAY)" if not left else f" ({left} day(s) left)"),
                target, "red" if left <= 1 else "amber" if left <= before else "normal")

    last = (on.replace(day=1) - dt.timedelta(days=1))
    try:
        from . import update
        u = update.available(db)
        if u:
            add(f"New version {u['version']} from MVC is ready - click 'Update - Install' (left, bottom)", "home",
                "red" if u.get("mandatory") else "amber")
    except Exception:  # noqa - the Home list must always show
        pass
    from . import fresh
    if fresh.needed(db):
        add("Trial data is still in the Desk - Admin: Users & admin → 'Clear trial data…' before real work", "admin",
            "red")
    # billing
    for r in db.q("SELECT name FROM resources WHERE active=1"):
        row_ = db.one("SELECT status, remarks FROM resource_days WHERE resource=? AND month=?", (r["name"], f"{last:%Y-%m}"))
        if not row_ or (row_["status"] == "DRAFT" and row_["remarks"] == WAITING):
            add(f"Enter {last:%b %Y} days for {r['name']} (ask Microgenesis)", "billing", "amber")
    n = one("SELECT COUNT(*) n FROM orders WHERE status='READY'") + one(
        "SELECT COUNT(*) n FROM resource_days WHERE status='READY'")
    if n:
        add(f"{n} bill(s) ready - check and post in Approve & Post", "approve", "red")
    n = one("SELECT COUNT(*) n FROM orders WHERE status='DRAFT'") + one(
        "SELECT COUNT(*) n FROM resource_days WHERE status='DRAFT'")
    if n:
        add(f"{n} bill(s) still in DRAFT - finish them or delete", "billing", "amber")
    n = one("SELECT COUNT(*) n FROM invoices WHERE shared=0")
    if n:
        add(f"{n} invoice(s) not yet shared in the WhatsApp group", "outbox", "red")
    # bank
    n = one("SELECT COUNT(*) n FROM bank_lines WHERE status IN ('NEW','SUGGESTED')")
    if n:
        add(f"{n} bank line(s) to post to Tally", "bank", "amber")
    for a in db.q("SELECT a.name, MAX(l.date) d FROM bank_accounts a LEFT JOIN bank_lines l ON l.account_id=a.id "
                  "WHERE COALESCE(a.tally_ledger,'')<>'' GROUP BY a.id"):
        if a["d"]:
            age = (on - dt.date.fromisoformat(a["d"][:10])).days
            if age > 7:
                add(f"{a['name']}: last statement line is {age} days old - import the new statement", "bank",
                    "amber")
    ref = st.get("_ledgers_refreshed") or ""
    if ref[:10] != on.isoformat():
        add("Bills & ledgers not read from Tally today - Bank > Refresh bills & ledgers", "bank")
    # purchases
    n = one("SELECT COUNT(*) n FROM purchases WHERE status='DRAFT'")
    if n:
        add(f"{n} purchase invoice(s) to post with RCM", "purchases", "amber")
    # POs billed in parts: next part due / overdue / over-billed
    for p in po_list(db, on):
        part = f"bill {p['bills_done'] + 1}" + (f" of {p['bills_planned']}" if p["bills_planned"] else "")
        amt = f"Rs {B.inr(p['next_amount'])}" if p["next_amount"] else ""
        if p["state"] == "OVERDUE":
            add(f"PO {p['po_no']} ({p['customer']}): {part} {amt} was due {p['next_due']:%d-%m-%Y} - "
                "Billing > POs billed in parts > Make next bill", "billing", "red")
        elif p["state"] == "DUE SOON":
            add(f"PO {p['po_no']} ({p['customer']}): {part} {amt} due {p['next_due']:%d-%m-%Y}", "billing", "amber")
        elif p["state"] == "OVER-BILLED":
            add(f"PO {p['po_no']} ({p['customer']}) is billed above its value - check", "billing", "red")
    # payroll (only if employees are set up)
    if one("SELECT COUNT(*) n FROM employees WHERE active=1"):
        run = db.one("SELECT status FROM payroll_runs WHERE month=?", (f"{last:%Y-%m}",))
        if not run or run["status"] != "POSTED":
            add(f"Salary for {last:%b %Y} not posted yet - Payroll", "payroll", "red" if on.day > 7 else "amber")
        due_text(due("PF.DUE", 15), f"PF / ESIC for {last:%b %Y}", "payroll")
    # taxes
    due_text(due("TDS.DUE.DEPOSIT", 7), f"TDS deposit for {last:%b %Y} (run TDS working)", "tds")
    due_text(due("GST.DUE.GSTR1", 11), f"GSTR-1 for {last:%b %Y} (run GST working)", "gst")
    due_text(due("GST.DUE.GSTR3B", 20), f"GSTR-3B + GST payment for {last:%b %Y} (run GST working)", "gst")
    # 1.3.0: suspense, daily self-check, month close, TDS vendors, WhatsApp files, bank memory
    from . import suspense as SU
    from . import checks as CK
    from . import close as CL
    sus = SU.summary(db)
    if SU.pending_reminder(db, on):
        add(f"Suspense: today's reminder to the client is not made yet ({sus['ask']} item(s)) - Suspense > Make "
            "today's message", "suspense", "red")
    if sus["open"]:
        add(f"Suspense: {sus['open']} item(s), Rs {B.inr(sus['amount'])} not cleared" +
            (f" - {sus['over60']} older than 60 days" if sus["over60"] else ""), "suspense",
            "red" if sus["over60"] else "amber")
    n = one("SELECT COUNT(*) n FROM bank_lines WHERE status='UNKNOWN'")
    ck = CK.summary(db)
    if ck["open"]:
        add(f"Daily self-check: {ck['open']} exception(s) open" + (f", {ck['red']} red" if ck["red"] else ""),
            "checks", "red" if ck["red"] else "amber")
    if not ck["last_day"] or ck["last_day"] < (on - dt.timedelta(days=1)).isoformat():
        add("Daily self-check not run for yesterday - Daily check > Run now", "checks", "amber")
    if on.day >= 12 and CL.row(db, f"{last:%Y-%m}")["status"] != "CLOSED":
        add(f"{last:%B %Y} not closed yet - Month close", "close", "amber" if on.day < 20 else "red")
    n = one("SELECT COUNT(*) n FROM vendor_tds WHERE confirmed=0 AND COALESCE(section,'')<>'NONE'")
    if n:
        add(f"TDS: {n} supplier(s) proposed from Tally, not yet confirmed - Masters > TDS on suppliers", "masters")
    n = one("SELECT COUNT(*) n FROM intake_files WHERE status='NEW'")
    if n:
        add(f"WhatsApp: {n} file(s) received, not yet used - Inbox", "inbox", "red")
    if not st.get("_memory_filled"):
        add("Bank memory not filled from Tally yet - Bank > Learn from Tally (once)", "bank")
    # ledger names in Settings that Tally does not have (from the ledger list read last time)
    have = {r["name"] for r in db.q("SELECT name FROM ledger_cache")}
    if have:
        miss = [k for k in st if k.startswith("Ledger ") and st[k] and st[k] not in have]
        if miss:
            add(f"{len(miss)} ledger name(s) in Settings not found in Tally - Settings > Check ledger names",
                "settings", "normal")
    order = {"red": 0, "amber": 1, "normal": 2}
    return sorted(out, key=lambda t: order[t[2]])


# ------------------------------------------------------------------ Tally caches
KEY_GROUPS = ("Sundry Debtors", "Sundry Creditors", "Bank Accounts", "Bank OD A/c", "Cash-in-Hand", "Duties & Taxes")


def refresh_ledgers(db: DB, progress=None) -> int:
    t = tally_of(db)
    if progress:
        progress("Reading ledgers from Tally ...")
    m = t.masters()
    gpar = {g.get("NAME"): g.get("PARENT", "") for g in m.get("GROUP", [])}

    def prim(p):
        """The group that decides how a ledger is treated: Sundry Debtors / Sundry Creditors / Bank Accounts …
        if the ledger is anywhere under one of them (in Tally they sit under Current Assets / Liabilities),
        otherwise the top group."""
        seen = set()
        while p and p not in seen:
            if p in KEY_GROUPS:
                return p
            seen.add(p)
            if not gpar.get(p) or gpar[p] in ("Primary", ""):
                return p
            p = gpar[p]
        return p
    if not m.get("LEDGER"):
        raise TallyError(f"Tally sent no ledgers for company '{t.company}'. Check: (1) that company is open in "
                         "Tally, (2) Settings → 'Tally Company' is exactly its name (Settings → Test Tally connection "
                         "lists the open companies), (3) Settings → 'Tally check for MVC' and send the file to MVC.")
    with db.tx():
        db.x("DELETE FROM ledger_cache")
        for l in m.get("LEDGER", []):
            n = l.get("NAME", "").strip()
            if n:
                db.x("INSERT OR REPLACE INTO ledger_cache(name,parent,primary_group) VALUES(?,?,?)",
                     (n, l.get("PARENT", ""), prim(l.get("PARENT", ""))))
    db.set_setting("_ledgers_refreshed", dt.datetime.now().isoformat(timespec="minutes"))
    return len(m.get("LEDGER", []))


def _squash(n: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (n or "").lower())


def ledger_settings_check(db: DB, names: set[str] | None = None, progress=None) -> list[dict]:
    """Every ledger the software may post to (Settings, bank accounts, resource sales ledgers) compared with
    Tally's ledger list. status: OK / CASE (same name, only capitals or spaces differ) / MISSING, with close names
    from Tally as a hint. Used by Settings -> 'Check ledger names' (a new client's Tally will differ)."""
    if names is None:
        names = tally_of(db).ledger_names()
    st = db.settings()
    need = [(k, st[k]) for k in st if (k.startswith("Ledger ") or k.startswith("Default Sales Ledger")) and st[k]]
    need += [(f"Bank account: {r['name']}", r["tally_ledger"])
             for r in db.q("SELECT name, tally_ledger FROM bank_accounts WHERE COALESCE(tally_ledger,'')<>''")]
    need += [(f"Resource: {r['name']}", r["sales_ledger"])
             for r in db.q("SELECT name, sales_ledger FROM resources WHERE active=1 AND COALESCE(sales_ledger,'')<>''")]
    sq = {_squash(n): n for n in names}
    out = []
    for what, led in need:
        if led in names:
            out.append({"what": what, "ledger": led, "status": "OK", "hint": ""})
            continue
        same = sq.get(_squash(led))
        if same:
            out.append({"what": what, "ledger": led, "status": "CASE", "hint": f"Tally spells it '{same}'"})
            continue
        words = [w for w in re.findall(r"[a-z]{2,}", led.lower()) if w not in ("ledger", "payable", "the", "on", "of")]
        near = sorted((n for n in names if any(w in n.lower() for w in words)),
                      key=lambda n: -sum(w in n.lower() for w in words))[:4]
        out.append({"what": what, "ledger": led, "status": "MISSING",
                    "hint": ("close names in Tally: " + ", ".join(near)) if near else "nothing similar in Tally"})
    return out


def ledger_list(db: DB) -> list[str]:
    return [r["name"] for r in db.q("SELECT name FROM ledger_cache ORDER BY name")]


def refresh_outstanding(db: DB, progress=None) -> int:
    t = tally_of(db)
    if progress:
        progress("Reading Bills Receivable from Tally ...")
    from .bank import money, pdate
    rows = t.bills_receivable()
    now = dt.datetime.now().isoformat(timespec="minutes")
    with db.tx():
        db.x("DELETE FROM outstanding")
        for b in rows:
            pend = -money(b.get("BILLCL"))
            if pend > 0.5:
                bd = pdate(b.get("BILLDATE"))
                db.insert("outstanding", {"party": b.get("BILLPARTY", ""), "bill": b.get("BILLREF", ""),
                                          "bill_date": bd.isoformat() if bd else None, "pending": pend,
                                          "due": b.get("BILLDUE", ""), "refreshed_at": now})
    return len(rows)


def open_bills(db: DB) -> list[dict]:
    from . import rules as R
    cust = {c["ledger"]: c for c in db.q("SELECT ledger, tds_pct FROM customers")}
    gst = R.num(db, "GST.RATE.SERVICES")
    out, seen = [], set()
    for i in db.q("SELECT number, customer, total, net, received FROM invoices"):
        pend = round((i["total"] or 0) - (i["received"] or 0), 2)
        if pend > 0.5:
            exp = round((i["net"] or 0) - (i["received"] or 0), 2)
            out.append({"party": i["customer"], "bill": i["number"], "pending": pend, "expected": exp})
            seen.add(i["number"])
    for o in db.q("SELECT party, bill, pending FROM outstanding"):
        if o["bill"] in seen:
            continue
        pct = (cust.get(o["party"]) or {}).get("tds_pct") or 0
        exp = round(o["pending"] - round(o["pending"] / (1 + gst / 100) * pct / 100), 2)
        out.append({"party": o["party"], "bill": o["bill"], "pending": o["pending"], "expected": exp})
    return out


# ------------------------------------------------------------------ bank
def import_statement(db: DB, account_id: int, path: str) -> tuple[int, int]:
    import shutil
    from . import bank as BK
    acc = db.one("SELECT * FROM bank_accounts WHERE id=?", (account_id,))
    rows = BK.read_statement(path, acc.get("pdf_password") or "")
    dest = os.path.join(db.data_dir, "bank_files", f"{dt.datetime.now():%Y%m%d_%H%M%S}_{os.path.basename(path)}")
    try:
        shutil.copy(path, dest)
    except OSError:
        dest = path
    new = 0
    with db.tx():
        for r in rows:
            h = BK.line_hash(account_id, r)
            if db.one("SELECT id FROM bank_lines WHERE hash=?", (h,)):
                continue
            db.insert("bank_lines", {"account_id": account_id, "date": r["date"].isoformat(),
                                     "narration": r["narration"], "ref": r["ref"], "debit": r["debit"],
                                     "credit": r["credit"], "balance": r["balance"], "hash": h, "status": "NEW",
                                     "file": dest})
            new += 1
    db.log("BANK", f"{acc['name']}: {len(rows)} lines read, {new} new from {os.path.basename(path)}")
    try:                                     # lines already entered in Tally are marked at once (never posted again)
        t = tally_of(db)
        if t.up():
            check_bank_in_tally(db, account_id, t=t)
    except Exception as e:  # noqa - import must work with Tally closed; posting checks again
        db.log("BANK-IN-TALLY-FAIL", str(e)[:200])
    suggest_bank(db)
    return len(rows), new


def _suggest_ctx(db: DB) -> dict:
    return {"customers": db.q("SELECT ledger, print_name FROM customers"),
            "rules": db.q("SELECT * FROM bank_rules ORDER BY length(keyword) DESC"),
            "creditors": [r["name"] for r in db.q("SELECT name FROM ledger_cache WHERE primary_group='Sundry Creditors' "
                                                  "OR parent='Sundry Creditors'")],
            "bills": open_bills(db), "memory": db.q("SELECT * FROM bank_memory")}


def suggest_line(db: DB, line: dict, memory_rows: list[dict] | None = None, ctx: dict | None = None) -> dict:
    """Best suggestion for one bank line (docs/AUTOMATION_PLAN.md §4-D):
    customer's open bill > memory seen often (green 'High') > keyword rule > memory seen less (yellow) >
    customer / vendor name or amount guess > nothing."""
    from . import bank as BK
    from . import memory as M
    ctx = ctx or _suggest_ctx(db)
    sg = BK.suggest(line, ctx["customers"], ctx["bills"], ctx["rules"], ctx["creditors"])
    if sg["confidence"] == "High" or (sg["confidence"] == "Medium" and sg["note"].startswith("customer found")):
        return sg
    mem = M.suggest(db, line, memory_rows if memory_rows is not None else ctx["memory"])
    if mem and mem["confidence"] == "High":
        return {k: mem[k] for k in ("ledger", "vch_type", "confidence", "note")} | {"bill_ref": ""}
    if sg["confidence"] == "Rule":
        return sg
    if mem:
        return {k: mem[k] for k in ("ledger", "vch_type", "confidence", "note")} | {"bill_ref": ""}
    return sg


def suggest_bank(db: DB, ids: list[int] | None = None) -> int:
    ctx = _suggest_ctx(db)
    sql = "SELECT * FROM bank_lines WHERE status IN ('NEW','SUGGESTED')"
    lines = db.q(sql) if ids is None else [db.one("SELECT * FROM bank_lines WHERE id=?", (i,)) for i in ids]
    n = 0
    with db.tx():
        for ln in lines:
            if ln["status"] not in ("NEW", "SUGGESTED"):
                continue
            if ln["status"] == "SUGGESTED" and ln.get("ledger") and ids is None:
                continue
            if ln.get("splits_json"):          # split by hand - never overwrite
                continue
            sg = suggest_line(db, ln, ctx=ctx)
            db.update("bank_lines", ln["id"], {**sg, "status": "SUGGESTED" if sg["ledger"] else "NEW",
                                               "suggested_ledger": sg["ledger"] or None})
            n += 1
    return n


GREEN = ("High", "Rule", "Manual")


def green_lines(db: DB, account_id: int | None = None) -> list[dict]:
    """Lines the Desk is sure about (open bill matched, seen often, keyword rule, or set by hand)."""
    sql = "SELECT * FROM bank_lines WHERE status='SUGGESTED' AND COALESCE(ledger,'')<>'' AND confidence IN " \
          "('High','Rule','Manual')"
    args: list = []
    if account_id:
        sql += " AND account_id=?"
        args.append(account_id)
    from . import bank as BK
    out = []
    for r in db.q(sql + " ORDER BY date, id", args):
        if BK.splits_of(r) and BK.check_splits(r, BK.splits_of(r))[0]:
            continue                                   # a split that does not balance is not green
        out.append(r)
    return out


def post_green(db: DB, account_id: int | None = None, progress=None) -> list[dict]:
    """'Post all green' - still a person's click; same checks as posting one line."""
    return post_bank_lines(db, [r["id"] for r in green_lines(db, account_id)], progress)


def fill_memory(db: DB, years: int = 2, progress=None) -> dict:
    """Learn 2 years of bank entries from Tally + every line already posted from the Desk."""
    from . import memory as M
    t = tally_of(db)
    if not t.up():
        raise TallyError("Tally is not reachable. Open TallyPrime with the company loaded.")
    banks = {r["tally_ledger"] for r in db.q("SELECT tally_ledger FROM bank_accounts WHERE COALESCE(tally_ledger,'')<>''")}
    banks |= {r["name"] for r in db.q("SELECT name FROM ledger_cache WHERE primary_group IN ('Bank Accounts','Bank OD A/c')")}
    d2 = today()
    d1 = dt.date(d2.year - years, d2.month, 1)
    tables = t.vouchers(d1, d2, progress)
    res = M.fill_from_tally(db, tables, banks)
    res["desk_lines"] = M.fill_from_desk(db)
    return res


def auto_memory(db: DB, every_days: int = 7) -> dict | None:
    """Bank memory kept fresh from Tally without a click: every week (and the first time) the last 2 years of bank
    entries are re-read, so entries made directly in Tally are learnt too."""
    last = db.settings().get("_memory_filled") or ""
    try:
        if last and (dt.datetime.now() - dt.datetime.fromisoformat(last)).days < every_days:
            return None
    except ValueError:
        pass
    return fill_memory(db)


def replay_statement(db: DB, account_id: int, path: str, progress=None) -> dict:
    """Honest test: what would the Desk suggest for this (already posted) statement vs what Tally has."""
    from . import bank as BK
    from . import memory as M
    acc = db.one("SELECT * FROM bank_accounts WHERE id=?", (account_id,))
    rows = BK.read_statement(path, acc.get("pdf_password") or "")
    if not rows:
        raise ValueError("no lines read from the statement")
    d1 = min(r["date"] for r in rows) - dt.timedelta(days=3)
    d2 = max(r["date"] for r in rows) + dt.timedelta(days=3)
    tables = tally_of(db).vouchers(d1, d2, progress)
    res = M.replay(db, rows, tables, acc["tally_ledger"])
    db.log("MEMORY", f"replay {os.path.basename(path)}: {res['right']} right, {res['wrong']} wrong, "
                     f"{res['unknown']} unknown, {res['unmatched']} not in Tally")
    return res


def check_bank_in_tally(db: DB, account_id: int | None = None, ids: list[int] | None = None, t: Tally | None = None,
                        progress=None) -> dict:
    """Double-entry guard (gk/bankdup.py): bank lines whose entry is already in Tally become IN TALLY (never posted
    again) and teach the bank memory which ledger Tally used. Read-only on Tally. Returns {found, checked}."""
    from . import bankdup as BD
    from . import memory as M
    t = t or tally_of(db)
    days = int(float(db.settings().get("Bank Double-Entry Days") or 4))
    accs = db.q("SELECT * FROM bank_accounts" + (" WHERE id=?" if account_id else ""), (account_id,) if account_id else ())
    found = checked = 0
    for acc in accs:
        if not (acc.get("tally_ledger") or "").strip():
            continue
        want = db.q("SELECT * FROM bank_lines WHERE account_id=? AND status IN ('NEW','SUGGESTED','UNKNOWN')"
                    " AND COALESCE(tally_match,'') NOT LIKE 'NOT SAME%'"
                    + (f" AND id IN ({','.join('?' * len(ids))})" if ids else ""), [acc["id"]] + list(ids or []))
        if not want:
            continue
        d1 = min(dt.date.fromisoformat(l["date"][:10]) for l in want) - dt.timedelta(days=days + 1)
        d2 = max(dt.date.fromisoformat(l["date"][:10]) for l in want) + dt.timedelta(days=days + 1)
        if progress:
            progress(f"{acc['name']}: checking Tally {d1:%d-%m-%Y} to {d2:%d-%m-%Y} for entries already made …")
        entries = BD.tally_entries(t.vouchers(d1, d2), acc["tally_ledger"].strip())
        near = db.q("SELECT * FROM bank_lines WHERE account_id=? AND date BETWEEN ? AND ?",
                    (acc["id"], (d1 - dt.timedelta(days=days)).isoformat(), (d2 + dt.timedelta(days=days)).isoformat()))
        want_ids = {l["id"] for l in want}
        near = [{**l, "status": "IGNORED"} if (l.get("tally_match") or "").startswith("NOT SAME") else l for l in near]
        pairs = {k: v for k, v in BD.pair(near, entries, days).items() if k in want_ids}
        checked += len(want)
        if not pairs:
            continue
        with db.tx():
            for lid, e in pairs.items():
                ln = db.one("SELECT * FROM bank_lines WHERE id=?", (lid,))
                db.update("bank_lines", lid, {"status": "IN_TALLY", "tally_match": f"{e['vch_type']} {e['number']} "
                                              f"{e['date']:%Y-%m-%d}", "note": BD.describe(e)[:250],
                                              "ledger": ln.get("ledger") or e["ledger"]})
                if e["ledger"] and len(e["ledgers"]) == 1:
                    M.learn_line(db, {**ln, "vch_type": e["vch_type"]}, e["ledger"], "TALLY-MATCH")
                sus = db.one("SELECT id, status FROM suspense_items WHERE bank_line_id=?", (lid,))
                if sus and sus["status"] in ("UNKNOWN", "ASK", "ANSWERED"):
                    db.update("suspense_items", sus["id"], {"status": "EXPLAINED", "note": BD.describe(e)[:250]})
                found += 1
        db.log("BANK-IN-TALLY", f"{acc['name']}: {len(pairs)} line(s) already in Tally - will not be posted again")
    return {"found": found, "checked": checked}


def post_bank_lines(db: DB, ids: list[int], progress=None) -> list[dict]:
    from . import bank as BK
    from . import close as CL
    t = tally_of(db)
    if not t.up():
        raise TallyError("Tally is not reachable. Open TallyPrime with the company loaded.")
    leds = t.ledger_names()
    billwise_set = {c["ledger"] for c in db.q("SELECT ledger FROM customers")} | {
        r["name"] for r in db.q("SELECT name FROM ledger_cache WHERE primary_group IN "
                                "('Sundry Creditors','Sundry Debtors')")}
    bills = {(b["party"], b["bill"]): b for b in open_bills(db)}
    out = []
    # double-entry guard: never post a line whose entry is already in Tally (MV, 28-Nov-2026)
    try:
        check_bank_in_tally(db, ids=ids, t=t, progress=progress)
    except TallyError as e:
        raise TallyError(f"Could not check Tally for entries already made, so nothing was posted: {e}") from e
    with db.lock():
        for i in ids:
            ln = db.one("SELECT * FROM bank_lines WHERE id=?", (i,))
            acc = db.one("SELECT * FROM bank_accounts WHERE id=?", (ln["account_id"],))
            err = []
            if ln["status"] == "IN_TALLY":
                out.append({"id": i, "ok": False, "msg": f"NOT POSTED - {ln.get('note') or 'already in Tally'}"})
                continue
            if ln["status"] == "POSTED":
                err.append("already posted")
            if CL.is_closed(db, ln["date"]):
                out.append({"id": i, "ok": False, "msg": f"{ln['date'][:7]} is closed (Month close)"})
                continue
            if BK.splits_of(ln):
                out.append(_post_split_line(db, t, ln, acc, leds, billwise_set, bills, progress))
                continue
            if not ln.get("ledger"):
                err.append("no ledger chosen")
            elif ln["ledger"] not in leds:
                err.append(f"ledger '{ln['ledger']}' not in Tally")
            if acc["tally_ledger"] not in leds:
                err.append(f"bank ledger '{acc['tally_ledger']}' not in Tally (Bank Accounts screen)")
            if err:
                out.append({"id": i, "ok": False, "msg": "; ".join(err)})
                continue
            amt = ln["credit"] or ln["debit"]
            allocs, left = [], amt
            for b in [x.strip() for x in (ln.get("bill_ref") or "").split(";") if x.strip()]:
                info = bills.get((ln["ledger"], b))
                a = min(left, info["expected"] if info else left)
                if a > 0:
                    allocs.append((b, round(a, 2)))
                    left = round(left - a, 2)
            if progress:
                progress(f"Posting {ln['date']} {ln['ledger']} Rs {amt:,.2f}")
            res = t.import_vouchers(BK.voucher_xml({**ln, "vch_type": ln.get("vch_type") or
                                                    ("Receipt" if ln["credit"] else "Payment")},
                                                   acc["tally_ledger"], ln["ledger"] in billwise_set, allocs))
            if not res["ok"]:
                out.append({"id": i, "ok": False, "msg": "Tally: " + ("; ".join(res["LINEERROR"]) or str(res))})
                continue
            now = dt.datetime.now().isoformat(timespec="seconds")
            with db.tx():
                db.update("bank_lines", i, {"status": "POSTED", "posted_at": now, "posted_by": user_name(),
                                            "tally_result": "created"})
                from . import memory as M
                M.learn_line(db, ln)
                for b, a in allocs:
                    inv = db.one("SELECT id, received, tds, tally_result FROM invoices WHERE number=?", (b,))
                    if inv:
                        # receipt net of TDS clears the TDS part too (only when the TDS journal was posted)
                        extra = (inv["tds"] or 0) if "TDS journal posted" in (inv["tally_result"] or "") else 0
                        db.update("invoices", inv["id"], {"received": (inv["received"] or 0) + a + extra})
                    db.x("UPDATE outstanding SET pending = pending - ? WHERE bill=? AND party=?", (a, b, ln["ledger"]))
                db.log("BANK-POST", f"{ln['date']} {ln.get('vch_type')} {ln['ledger']} Rs {amt:,.2f} {ln.get('bill_ref') or ''}")
            out.append({"id": i, "ok": True, "msg": "posted"})
    return out


def rules_num(db: DB, key: str, on=None) -> float:
    from . import rules as R
    return R.num(db, key, on)


def tds_presets(db: DB, money_in: bool, on=None) -> list[dict]:
    """Common TDS types for the split helper: label, rate % (from Rules on the date), ledger (from Settings)."""
    from . import rules as R
    st = db.settings()
    if money_in:
        led = st.get("Ledger TDS Receivable") or ""
        rates = sorted({R.num(db, k, on) for k in ("TDS.PROFESSIONAL.RATE", "TDS.TECHNICAL.RATE",
                                                   "TDS.CONTRACT.COMPANY.RATE", "TDS.CONTRACT.INDIVIDUAL.RATE")},
                       reverse=True)
        return [{"label": f"Customer deducted {r:g}%", "rate": r, "ledger": led} for r in rates]
    j, c, i = (st.get("Ledger TDS Payable 194J") or "", st.get("Ledger TDS Payable 194C") or "",
               st.get("Ledger TDS Payable 194I") or "")
    out = []
    for lab, key, led in (("Professional fees", "TDS.PROFESSIONAL.RATE", j), ("Technical services", "TDS.TECHNICAL.RATE", j),
                          ("Contractor - company/firm", "TDS.CONTRACT.COMPANY.RATE", c),
                          ("Contractor - individual/HUF", "TDS.CONTRACT.INDIVIDUAL.RATE", c),
                          ("Rent - building", "TDS.RENT.BUILDING.RATE", i), ("Rent - machinery", "TDS.RENT.MACHINERY.RATE", i)):
        r = R.num(db, key, on)
        out.append({"label": f"{lab} {r:g}%", "rate": r, "ledger": led})
    return out


def save_splits(db: DB, line_id: int, splits: list[dict]) -> tuple[list[str], list[str]]:
    """Store the split lines (empty list = remove the split). Returns (errors, warnings); saved even if not
    balanced so work is not lost, but posting is blocked until it balances."""
    from . import bank as BK
    ln = db.one("SELECT * FROM bank_lines WHERE id=?", (line_id,))
    if ln["status"] == "POSTED":
        raise ValueError("this line is already posted")
    splits = [{"side": s_.get("side") or "Dr", "ledger": (s_.get("ledger") or "").strip(),
               "amount": BK.r2(s_.get("amount")), "bill_ref": (s_.get("bill_ref") or "").strip()} for s_ in splits
              if (s_.get("ledger") or "").strip() or BK.r2(s_.get("amount"))]
    if not splits:
        db.update("bank_lines", line_id, {"splits_json": None, "ledger": None, "status": "NEW", "confidence": None,
                                          "note": None})
        return [], []
    acc = db.one("SELECT * FROM bank_accounts WHERE id=?", (ln["account_id"],))
    err, warn = BK.check_splits(ln, splits, acc["tally_ledger"])
    main = max(splits, key=lambda s_: s_["amount"])
    db.update("bank_lines", line_id, {
        "splits_json": json.dumps(splits), "ledger": main["ledger"], "status": "SUGGESTED", "confidence": "Manual",
        "vch_type": "Receipt" if ln["credit"] else "Payment",
        "bill_ref": "; ".join(s_["bill_ref"] for s_ in splits if s_["bill_ref"]),
        "note": f"SPLIT {len(splits)} lines: " + ", ".join(f"{s_['side']} {s_['ledger']} {s_['amount']:,.2f}"
                                                           for s_ in splits)[:400]})
    db.log("BANK-SPLIT", f"line {line_id}: {len(splits)} split lines" + (f"; NOT BALANCED: {err}" if err else ""))
    return err, warn


def _post_split_line(db: DB, t: Tally, ln: dict, acc: dict, leds: set[str], billwise_set: set[str],
                     bills: dict, progress=None) -> dict:
    from . import bank as BK
    splits = BK.splits_of(ln)
    err, _ = BK.check_splits(ln, splits, acc["tally_ledger"], leds)
    if acc["tally_ledger"] not in leds:
        err.append(f"bank ledger '{acc['tally_ledger']}' not in Tally (Bank Accounts screen)")
    if ln["status"] == "POSTED":
        err.insert(0, "already posted")
    if err:
        return {"id": ln["id"], "ok": False, "msg": "; ".join(err)}
    st = db.settings()
    tds_led = st.get("Ledger TDS Receivable")
    has_tds = any(s_["ledger"] == tds_led for s_ in splits)
    allocs: dict[int, list[tuple[str, float]]] = {}
    for i, s_ in enumerate(splits):
        left = BK.r2(s_["amount"])
        for b in [b.strip() for b in (s_.get("bill_ref") or "").split(";") if b.strip()]:
            info = bills.get((s_["ledger"], b))
            want = (info["pending"] if has_tds else info["expected"]) if info else left
            a = BK.r2(min(left, want))
            if a > 0:
                allocs.setdefault(i, []).append((b, a))
                left = BK.r2(left - a)
    if progress:
        progress(f"Posting split {ln['date']} Rs {(ln['credit'] or ln['debit']):,.2f}")
    res = t.import_vouchers(BK.split_voucher_xml(ln, acc["tally_ledger"], splits, billwise_set, allocs))
    if not res["ok"]:
        return {"id": ln["id"], "ok": False, "msg": "Tally: " + ("; ".join(res["LINEERROR"]) or str(res))}
    now = dt.datetime.now().isoformat(timespec="seconds")
    with db.tx():
        db.update("bank_lines", ln["id"], {"status": "POSTED", "posted_at": now, "posted_by": user_name(),
                                           "tally_result": "created (split)"})
        from . import memory as M
        M.learn_line(db, ln)
        for i, al in allocs.items():
            for b, a in al:
                inv = db.one("SELECT id, received, tds, tally_result FROM invoices WHERE number=?", (b,))
                if inv:
                    journal = "TDS journal posted" in (inv["tally_result"] or "")
                    extra = 0 if has_tds or not journal else (inv["tds"] or 0)   # TDS journal clears the TDS part
                    db.update("invoices", inv["id"], {"received": (inv["received"] or 0) + a + extra})
                db.x("UPDATE outstanding SET pending = pending - ? WHERE bill=? AND party=?", (a, b, splits[i]["ledger"]))
        db.log("BANK-POST", f"{ln['date']} split {ln.get('vch_type')} Rs {(ln['credit'] or ln['debit']):,.2f}: " +
               ", ".join(f"{s_['side']} {s_['ledger']} {s_['amount']:,.2f}" for s_ in splits))
    return {"id": ln["id"], "ok": True, "msg": f"posted (split into {len(splits)} ledgers)"}


def add_rule_from_line(db: DB, line_id: int, keyword: str) -> None:
    ln = db.one("SELECT * FROM bank_lines WHERE id=?", (line_id,))
    db.insert("bank_rules", {"keyword": keyword, "direction": "IN" if ln["credit"] else "OUT",
                             "vch_type": ln.get("vch_type"), "ledger": ln.get("ledger"),
                             "note": f"added by {user_name()}"})


# ------------------------------------------------------------------ purchases
def import_purchase_pdf(db: DB, path: str) -> int:
    import shutil
    from . import purchases as P
    info = P.parse_invoice(path)
    dest = os.path.join(db.data_dir, "purchase_files", os.path.basename(path))
    try:
        if os.path.abspath(path) != os.path.abspath(dest):
            shutil.copy(path, dest)
    except OSError:
        dest = path
    if info["inv_no"] and db.one("SELECT id FROM purchases WHERE inv_no=?", (info["inv_no"],)):
        raise ValueError(f"Invoice {info['inv_no']} is already in Purchases.")
    row = {"vendor": info["vendor"], "inv_no": info["inv_no"] or os.path.basename(path),
           "inv_date": info["inv_date"].isoformat() if info["inv_date"] else None, "currency": info["currency"],
           "fx_amount": info["fx_amount"], "rate": None, "inr_amount": None, "rcm": 1,
           "igst_rate": rules_num(db, "GST.RCM.IMPORT_RATE", info["inv_date"]),
           "end_customer": info["end_customer"], "po_no": info["po_no"], "description": info["description"],
           "billed_to_gstin": info["billed_to_gstin"], "file": dest, "status": "DRAFT",
           "remarks": " ".join(info["warnings"])}
    # guess our customer ledger + sale invoice from the PO number / end customer
    from .bank import find_party
    cust = find_party(f"{info['end_customer']} {info['po_no']}", [c["ledger"] for c in db.q("SELECT ledger FROM customers")])
    if cust:
        row["customer_ledger"] = cust
    rid = db.insert("purchases", row)
    db.log("PURCHASE", f"read {row['inv_no']} {row['vendor']} {row['currency']} {row['fx_amount']}")
    return rid


def post_purchase(db: DB, pid: int, create_missing: bool = False) -> str:
    from . import purchases as P
    st = db.settings()
    p = db.one("SELECT * FROM purchases WHERE id=?", (pid,))
    errs = []
    if p["status"] == "POSTED":
        errs.append("already posted")
    for k in ("vendor", "inv_no", "inv_date", "fx_amount", "rate"):
        if not p.get(k):
            errs.append(f"{k.replace('_', ' ')} missing")
    if p.get("inv_date"):
        from . import close as CL
        if CL.is_closed(db, p["inv_date"]):
            errs.append(f"{p['inv_date'][:7]} is closed (Month close)")
    if p.get("billed_to_gstin") and p["billed_to_gstin"] != st.get("GSTIN"):
        errs.append("invoice is billed to another GSTIN (proprietorship) - cannot book as the Pvt Ltd's import")
    if errs:
        raise ValueError("; ".join(errs))
    inr_amt = round(float(p["fx_amount"]) * float(p["rate"]), 2)
    db.update("purchases", pid, {"inr_amount": inr_amt})
    p["inr_amount"] = inr_amt
    t = tally_of(db)
    leds = t.ledger_names()
    vendor_ledger = p["vendor"]
    need = [(vendor_ledger, "Sundry Creditors"), (st["Ledger Purchase (Licences)"], "Indirect Expenses")]
    if p.get("rcm"):
        need += [(st["Ledger RCM Input IGST"], "Duties & Taxes"), (st["Ledger RCM Output IGST"], "Duties & Taxes")]
    missing = [(n, g) for n, g in need if n not in leds]
    if missing and not create_missing:
        raise LookupError("Missing in Tally: " + ", ".join(f"{n} (under {g})" for n, g in missing))
    with db.lock():
        for n, g in missing:
            extra = "<ISBILLWISEON>Yes</ISBILLWISEON>" if g == "Sundry Creditors" else (
                "<TAXTYPE>GST</TAXTYPE><GSTDUTYHEAD>IGST</GSTDUTYHEAD>" if g == "Duties & Taxes" else "")
            r = t.create_ledger(n, g, extra)
            if not r["ok"]:
                raise RuntimeError(f"Could not create ledger {n}: {r['LINEERROR']}")
            db.log("LEDGER", f"created {n} under {g}")
        res = t.import_vouchers(P.purchase_xml({**p, "vendor_ledger": vendor_ledger}, st))
        if not res["ok"]:
            raise RuntimeError("Tally rejected the purchase: " + ("; ".join(res["LINEERROR"]) or str(res)))
        msg = "purchase posted"
        if p.get("rcm"):
            r2 = t.import_vouchers(P.rcm_xml(p, st))
            msg += "; RCM journal posted" if r2["ok"] else f"; RCM JOURNAL FAILED {r2['LINEERROR']}"
        db.update("purchases", pid, {"status": "POSTED", "posted_at": dt.datetime.now().isoformat(timespec="seconds"),
                                     "posted_by": user_name(), "tally_result": msg})
        db.log("PURCHASE-POST", f"{p['inv_no']} {p['vendor']} Rs {inr_amt:,.2f}; {msg}")
    return msg


# ------------------------------------------------------------------ reports (GST / TDS / MIS)
def _pull(db: DB, d1: dt.date, d2: dt.date, progress=None):
    t = tally_of(db)
    if not t.up():
        raise TallyError("Tally is not reachable. Open TallyPrime with the company loaded.")
    if progress:
        progress("Reading masters from Tally ...")
    masters = t.masters()
    tables = t.vouchers(d1, d2, progress)
    return t, masters, tables


def report_path(db: DB, name: str) -> str:
    return os.path.join(db.data_dir, "reports", f"{name}_{dt.datetime.now():%Y%m%d_%H%M}.xlsx")


def run_gst(db: DB, d1: dt.date, d2: dt.date, progress=None) -> tuple[str, dict, dict]:
    from . import gst
    _, masters, tables = _pull(db, d1, d2, progress)
    st = db.settings()
    w = gst.build(tables, masters, db.q("SELECT * FROM customers"), db.q("SELECT * FROM purchases"), st, d1, d2)
    path = gst.write_excel(w, report_path(db, f"GST_{d1:%Y%m}-{d2:%Y%m}"), st, d1, d2)
    db.log("REPORT", f"GST working {d1} to {d2}: {len(w['issues'])} problems")
    return path, w, gst.summary(w)


def run_tds(db: DB, d1: dt.date, d2: dt.date, file26: str | None, progress=None) -> tuple[str, dict]:
    from . import tds
    _, masters, tables = _pull(db, d1, d2, progress)
    rows26 = tds.parse_26as(file26) if file26 else []
    st = db.settings()
    w = tds.build(tables, db.q("SELECT * FROM invoices"), db.q("SELECT * FROM customers"), rows26, st, d1, d2)
    path = tds.write_excel(w, report_path(db, f"TDS_{d1:%Y%m}-{d2:%Y%m}"), st, d1, d2)
    db.log("REPORT", f"TDS working {d1} to {d2}")
    return path, w


def run_gst_2b(db: DB, d1: dt.date, d2: dt.date, file2b: str | list[str], progress=None) -> tuple[str, dict]:
    """Purchases vs GSTR-2B, Desk bills vs Tally sales, RCM check and the 3B working (gk/gst2b.py)."""
    from . import gst, gst2b as G2
    t, masters, tables = _pull(db, d1, d2, progress)
    st = db.settings()
    w = gst.build(tables, masters, db.q("SELECT * FROM customers"), db.q("SELECT * FROM purchases"), st, d1, d2)
    b2b = [r for f in ([file2b] if isinstance(file2b, str) else file2b) for r in G2.parse_2b(f)]
    matched = G2.match(G2.book_purchases(tables, masters, d1, d2), b2b)
    dvt = G2.desk_vs_tally(db.q("SELECT number, date FROM invoices"), t.sales_numbers(d1, d2), d1, d2)
    rcm = G2.rcm_check(db.q("SELECT * FROM purchases"), d1, d2)
    tb = G2.threeb(gst.summary(w), matched)
    path = G2.write_excel(report_path(db, f"GST_2B_{d1:%Y%m}-{d2:%Y%m}"), st, d1, d2, matched, dvt, rcm, tb)
    summ = {"matched": sum(1 for r in matched if r["status"] == "MATCHED"),
            "at_risk": sum(1 for r in matched if r["status"].startswith("IN BOOKS")),
            "missing_in_books": sum(1 for r in matched if r["status"].startswith("IN 2B")),
            "differences": sum(1 for r in matched if r["status"] == "VALUE DIFFERENCE"),
            "desk_vs_tally": len(dvt), "rcm_problems": len(rcm), "cash": tb["cash"], "rcm_cash": tb["rcm_cash"]}
    db.set_setting("_gst_summary", json.dumps(summ))
    keep = {(r["gstin"], r["inv_no"]): r for r in json.loads(db.settings().get("_gst_unmatched") or "[]")}
    for r in matched:
        if r["status"].startswith("IN BOOKS"):
            keep[(r["gstin"], r["inv_no"])] = {"gstin": r["gstin"], "inv_no": r["inv_no"], "party": r["party"],
                                                "date": r["date"].isoformat(), "tax": r["book_tax"]}
        elif r["status"] == "MATCHED":
            keep.pop((r["gstin"], r["inv_no"]), None)
    db.set_setting("_gst_unmatched", json.dumps(list(keep.values())))
    # 1.4.0: keep every row for the screen (matched / not matched) and the ledger used before for each supplier
    period = f"{d1.isoformat()}_{d2.isoformat()}"
    by_gstin = G2.gstin_ledgers(masters)
    exp_of = {}
    for b in G2.book_purchases(tables, masters, d1, d2):
        if b.get("exp_ledger") and b.get("gstin"):
            exp_of[b["gstin"]] = b["exp_ledger"]
    for r in db.q("SELECT gstin, ledger FROM gst2b_rows WHERE posted=1 AND COALESCE(ledger,'')<>'' ORDER BY id"):
        exp_of.setdefault(r["gstin"], r["ledger"])
    with db.tx():
        db.x("DELETE FROM gst2b_rows WHERE period=? AND posted=0", (period,))
        for r in matched:
            b = r.get("b2b") or {}
            if r["status"].startswith("IN 2B") and db.one(
                    "SELECT id FROM gst2b_rows WHERE period=? AND posted=1 AND gstin=? AND inv_no=?",
                    (period, r["gstin"], r["b2b_inv"])):
                continue                     # entered from this screen already; Tally will show it next time
            db.insert("gst2b_rows", {
                "period": period, "status": r["status"], "date": r["date"].isoformat() if r.get("date") else None,
                "gstin": r["gstin"], "supplier": (b.get("supplier") or r.get("party") or ""), "inv_no": r["b2b_inv"],
                "book_inv": r.get("inv_no") or "", "voucher": r.get("voucher") or "", "taxable": r["taxable"],
                "igst": r["igst"], "cgst": r["cgst"], "sgst": r["sgst"], "cess": b.get("cess") or 0,
                "b2b_tax": r["b2b_tax"], "book_tax": r["book_tax"], "diff": r["diff"], "itc_ok": int(bool(r["itc_ok"])),
                "rcm": int(bool(b.get("rcm"))), "ledger": exp_of.get(r["gstin"], ""),
                "party_ledger": by_gstin.get(r["gstin"], "") or (r.get("party") if r.get("voucher") else "")})
    db.set_setting("_gst2b_period", period)
    db.log("REPORT", f"GST 2B match {d1} to {d2}: {summ}")
    return path, summ


def input_ledgers(db: DB, names: set[str] | None = None) -> dict[str, str]:
    """Input IGST / CGST / SGST ledgers from Tally (gst2b.detect_input_ledgers); what is found is saved in Settings."""
    from . import gst2b as G2
    if names is None:
        names = {r["name"] for r in db.q("SELECT name FROM ledger_cache")}
    found = G2.detect_input_ledgers(names, db.settings())
    for head, led in found.items():
        if led and db.settings().get(f"Ledger Input {head}") != led:
            db.set_setting(f"Ledger Input {head}", led)
            db.log("SETTINGS", f"Ledger Input {head} taken from Tally: {led}")
    return found


def mvc_2b_files(db: DB) -> dict:
    """The GSTR-2B files kept for this client in the MV Company app: {files: [{id, month, fileName}], page}."""
    from . import central as C
    st = db.settings()
    if not C.configured(st):
        raise C.CentralError("The Desk is not connected to the MV Company app yet (Settings → MVC Control Centre → "
                             "paste the key → Save & test).")
    res = C._call(st, "GET", "/api/desk/gst2b")
    if res.get("page"):
        db.set_setting("_mvc_client_page", res["page"])
    return res


def fetch_2b(db: DB, d1: dt.date, d2: dt.date, progress=None) -> list[str]:
    """Download the GSTR-2B JSON file(s) of the period from the MV Company app into gst2b\ (no browser needed).
    A quarterly 2B is filed under the quarter's last month."""
    from . import central as C
    if progress:
        progress("Asking the MV Company app for the GSTR-2B files …")
    res = mvc_2b_files(db)
    want = {f"{y:04d}-{m:02d}" for y, m in {(d.year, d.month) for d in
                                           (d1 + dt.timedelta(days=i) for i in range((d2 - d1).days + 1))}}
    files, seen = [], set()
    for f in res.get("files") or []:
        if f.get("month") in want and f["month"] not in seen:            # newest first: one file per month
            seen.add(f["month"])
            files.append(f)
    if not files:
        have = ", ".join(sorted({f["month"] for f in res.get("files") or [] if f.get("month")})[-6:]) or "none"
        raise C.CentralError(f"The MV Company app has no GSTR-2B for {d1:%b %Y}" + (f" to {d2:%b %Y}" if d2.month != d1.month
                             or d2.year != d1.year else "") + f" yet (months it has: {have}). MVC staff upload it "
                             "there first (client → Compliance → GSTR-3B of the month → GSTR-2B JSON).")
    folder = os.path.join(db.data_dir, "gst2b")
    os.makedirs(folder, exist_ok=True)
    out = []
    for f in files:
        if progress:
            progress(f"Downloading GSTR-2B {f['month']} …")
        data = C._raw(db.settings(), f"/api/desk/gst2b?id={f['id']}")
        p = os.path.join(folder, f"GSTR2B_{f['month']}.json")
        with open(p, "wb") as fh:
            fh.write(data)
        out.append(p)
    db.log("GST-2B", f"GSTR-2B {', '.join(f['month'] for f in files)} taken from the MV Company app")
    return out


def run_gst_2b_from_mvc(db: DB, d1: dt.date, d2: dt.date, progress=None) -> tuple[str, dict]:
    return run_gst_2b(db, d1, d2, fetch_2b(db, d1, d2, progress), progress)


def gst2b_rows(db: DB, period: str | None = None) -> list[dict]:
    period = period or db.settings().get("_gst2b_period") or ""
    return db.q("SELECT * FROM gst2b_rows WHERE period=? ORDER BY CASE WHEN status LIKE 'IN 2B%' THEN 0 WHEN status "
                "LIKE 'IN BOOKS%' THEN 1 WHEN status='MATCHED' THEN 3 ELSE 2 END, supplier, date", (period,))


def gst2b_download_page(db: DB) -> str:
    st = db.settings()
    url = st.get("GSTR-2B Download Page") or "https://mvcompany.vercel.app/gst/2b?gstin={GSTIN}"
    return url.replace("{GSTIN}", st.get("GSTIN") or "")


def post_2b_rows(db: DB, ids: list[int], choices: dict[int, dict] | None = None, create_parties: bool = False,
                 progress=None) -> list[dict]:
    """Enter bills that are in GSTR-2B but not in the books as Purchase vouchers (a person's click). choices =
    {row id: {"ledger": expense ledger, "party_ledger": supplier ledger}}. A missing supplier ledger is created under
    Sundry Creditors (with its GSTIN) only when create_parties is True."""
    from . import close as CL
    from . import gst2b as G2
    t = tally_of(db)
    if not t.up():
        raise TallyError("Tally is not reachable. Open TallyPrime with the company loaded.")
    leds = t.ledger_names()
    inp = input_ledgers(db, leds)                      # input tax ledgers from Tally's own list, never typed
    st = db.settings()
    out = []
    with db.lock():
        for i in ids:
            r = db.one("SELECT * FROM gst2b_rows WHERE id=?", (i,))
            ch = (choices or {}).get(i) or {}
            if ch:
                db.update("gst2b_rows", i, {k: v for k, v in ch.items() if k in ("ledger", "party_ledger")})
                r.update({k: v for k, v in ch.items() if k in ("ledger", "party_ledger")})
            name = f"{r['supplier'] or r['gstin']} {r['inv_no']}"
            err = []
            if not r["status"].startswith("IN 2B"):
                err.append("only bills 'in 2B, not in books' can be entered from here")
            if r["posted"]:
                err.append("already entered")
            if r["rcm"]:
                err.append("reverse-charge bill - enter by hand (RCM)")
            if not r["itc_ok"]:
                err.append("2B says ITC not available - enter by hand")
            if r.get("cess"):
                err.append("bill has cess - enter by hand")
            if not (r.get("ledger") or "").strip():
                err.append("choose the expense / purchase ledger")
            elif r["ledger"] not in leds:
                err.append(f"ledger '{r['ledger']}' not in Tally")
            for head in ("IGST", "CGST", "SGST"):
                if r[head.lower()] and not inp.get(head):
                    err.append(f"no input {head} ledger found in Tally - create one under Duties & Taxes "
                               f"(e.g. 'Input {head}') and try again")
            d = B.as_date(r["date"]) if r.get("date") else None
            if not d:
                err.append("bill date missing in 2B")
            elif CL.is_closed(db, d):
                err.append(f"{d:%B %Y} is closed (Month close)")
            party = (r.get("party_ledger") or "").strip()
            if not party:
                party = (r["supplier"] or "").strip()[:90]
                if not party:
                    err.append("supplier name missing")
            if party and party not in leds and not err:
                if not create_parties:
                    err.append(f"supplier ledger '{party}' not in Tally - tick 'create missing suppliers' or choose one")
                else:
                    res = t.create_ledger(party, "Sundry Creditors",
                                          f"<ISBILLWISEON>Yes</ISBILLWISEON><GSTREGISTRATIONTYPE>Regular"
                                          f"</GSTREGISTRATIONTYPE><PARTYGSTIN>{r['gstin']}</PARTYGSTIN>")
                    if not res["ok"]:
                        err.append(f"could not create supplier '{party}': {'; '.join(res['LINEERROR'])}")
                    else:
                        leds.add(party)
                        db.log("LEDGER", f"supplier '{party}' ({r['gstin']}) created in Tally from GSTR-2B")
            if err:
                out.append({"id": i, "ok": False, "msg": f"{name}: " + "; ".join(err)})
                continue
            if progress:
                progress(f"Entering {name}")
            res = t.import_vouchers(G2.purchase_xml({**r, "_date": d}, st, party, r["ledger"], d))
            if not res["ok"]:
                out.append({"id": i, "ok": False, "msg": f"{name}: Tally: {'; '.join(res['LINEERROR']) or res}"})
                continue
            db.update("gst2b_rows", i, {"posted": 1, "party_ledger": party, "posted_by": user_name(),
                                        "posted_at": dt.datetime.now().isoformat(timespec="seconds"),
                                        "tally_result": "purchase created"})
            db.log("GST-2B-POST", f"{name} Rs {r['taxable'] + r['igst'] + r['cgst'] + r['sgst']:,.2f} -> {r['ledger']}")
            out.append({"id": i, "ok": True, "msg": f"{name}: entered in Tally ({r['ledger']})"})
    return out


def run_daily_check(db: DB, days: list[dt.date] | None = None, progress=None) -> dict:
    """Daily self-check (gk/checks.py) for the days not yet checked (up to 7, ending yesterday), or the days given.
    Read-only on Tally."""
    from . import checks as CK
    from . import close as CL
    if days is None:
        last = db.settings().get("_check_last_day")
        y = today() - dt.timedelta(days=1)
        start = max(dt.date.fromisoformat(last) + dt.timedelta(days=1), y - dt.timedelta(days=6)) if last else y
        days = [start + dt.timedelta(days=i) for i in range((y - start).days + 1)]
    if not days:
        return {}
    t = tally_of(db)
    if not t.up():
        raise TallyError("Tally is not reachable. Open TallyPrime with the company loaded.")
    if progress:
        progress("Reading masters from Tally …")
    masters = t.masters()
    fy1, _ = B.fy_bounds(days[-1])
    fy_tables = t.vouchers(min(fy1, days[0]), days[-1], progress)
    try:
        changes = CL.watch(db, progress)
    except Exception as e:  # noqa - a closed-month problem must not stop the other checks
        changes = []
        db.log("CHECK-FAIL", f"closed-month watch: {e}")
    cash_banks = {r["name"] for r in db.q("SELECT name FROM ledger_cache WHERE primary_group IN "
                                          "('Bank Accounts','Cash-in-Hand','Bank OD A/c')")}
    total: dict = {}
    for d in days:
        m1 = d.replace(day=1)
        month = {"Vouchers": [v for v in fy_tables.get("Vouchers", []) if m1.strftime("%Y%m%d") <= v.get("DATE", "")
                              <= d.strftime("%Y%m%d")]}
        keys = {v["VCH_KEY"] for v in month["Vouchers"]}
        month["LedgerEntries"] = [le for le in fy_tables.get("LedgerEntries", []) if le["VCH_KEY"] in keys]
        try:
            bal = t.closing_balances(d, cash_banks) if cash_banks else {}
        except TallyError:
            bal = {}
        sales = t.sales_numbers(m1, d)
        for k, n in CK.run(db, d, month, masters, fy_tables, bal, sales, changes).items():
            total[k] = total.get(k, 0) + n
        changes = []                       # closed-month changes are raised once
    return total


def run_tds_check(db: DB, d1: dt.date, d2: dt.date, progress=None) -> tuple[str, dict]:
    """TDS checking (gk/tdscheck.py): vendor list (proposed from Tally the first time), expenses due vs deducted,
    deducted vs paid, quarterly return sheets, Form 16A. Reads Tally from the start of the financial year."""
    from . import tdscheck as TC
    fy1, _ = B.fy_bounds(d2)
    _, masters, tables = _pull(db, min(d1, fy1), d2, progress)
    if not db.one("SELECT COUNT(*) n FROM vendor_tds")["n"]:
        if progress:
            progress("Proposing the vendor list from Tally …")
        TC.propose_vendors(db, tables, masters)
    exp_rows = [r for r in TC.expense_check(db, tables, masters, fy1, d2) if d1 <= r["date"] <= d2]
    dep = [r for r in TC.deposit_check(db, tables, d2) if d1.strftime("%Y-%m") <= r["month"] <= d2.strftime("%Y-%m")]
    ret = TC.return_sheets(db, exp_rows)
    certs = TC.certificates(db, d2)
    vendors = db.q("SELECT * FROM vendor_tds ORDER BY confirmed, ledger")
    path = TC.write_excel(report_path(db, f"TDS_check_{d1:%Y%m}-{d2:%Y%m}"), db.settings(), d1, d2, exp_rows, dep, ret,
                          certs, vendors)
    summ = {"problems": sum(1 for r in exp_rows if r["flag"]), "not_paid": sum(r["short"] for r in dep),
            "interest": sum((r["interest"] or 0) for r in exp_rows) + sum(r["interest"] for r in dep),
            "vendors_unconfirmed": sum(1 for v in vendors if not v.get("confirmed")),
            "certs_missing": sum(1 for c in certs if c["status"] == "MISSING")}
    db.set_setting("_tds_summary", json.dumps(summ))
    db.log("REPORT", f"TDS checking {d1} to {d2}: {summ}")
    return path, summ


def propose_vendor_list(db: DB, progress=None) -> int:
    from . import tdscheck as TC
    fy1, fy2 = B.fy_bounds(today())
    _, masters, tables = _pull(db, dt.date(fy1.year - 1, 4, 1), today(), progress)
    return len(TC.propose_vendors(db, tables, masters))


def mis_pending(db: DB) -> list[list]:
    """Work still open in the Desk - shown in the MIS so MVC and the client see what is not done yet."""
    from . import suspense as SU
    one = lambda sql: (db.one(sql) or {}).get("n") or 0  # noqa: E731
    sus = SU.summary(db)
    return [["Orders waiting to be billed (draft + ready)", one("SELECT COUNT(*) n FROM orders WHERE status IN "
                                                                "('DRAFT','READY')")],
            ["Resource days waiting to be billed", one("SELECT COUNT(*) n FROM resource_days WHERE status IN "
                                                      "('DRAFT','READY')")],
            ["Bank lines to do", one("SELECT COUNT(*) n FROM bank_lines WHERE status IN ('NEW','SUGGESTED')")],
            ["Bank entries not known yet (suspense)", sus["open"]],
            ["  amount in suspense (Rs)", sus["amount"]],
            ["Supplier invoices not posted", one("SELECT COUNT(*) n FROM purchases WHERE status='DRAFT'")],
            ["Bills not yet shared with the client", one("SELECT COUNT(*) n FROM invoices WHERE COALESCE(shared,0)=0")]]


def run_mis(db: DB, d1: dt.date, d2: dt.date, progress=None, name: str | None = None) -> tuple[str, dict]:
    from . import mis
    t, masters, tables = _pull(db, d1, d2, progress)
    if progress:
        progress("Reading Bills Receivable and balances ...")
    bills = t.bills_receivable()
    on = min(d2, today())
    try:
        bal = t.closing_balances(on)
    except TallyError:
        bal = {}
    st = db.settings()
    w = mis.build(tables, masters, bills, db.q("SELECT * FROM invoices"), db.q("SELECT * FROM purchases"), d1, d2,
                  as_on=on, balances=bal, extras={"pending": mis_pending(db)})
    if name:                                  # automatic MIS: one file per name, kept fresh (reports\MIS)
        os.makedirs(os.path.join(db.data_dir, "reports", "MIS"), exist_ok=True)
        base = os.path.join(db.data_dir, "reports", "MIS", f"{name}.xlsx")
    else:
        base = report_path(db, f"MIS_{d1:%Y%m}-{d2:%Y%m}")
    try:
        path = mis.write_excel(w, base, st, d1, d2)
    except PermissionError:                   # the file is open in Excel: write a new one beside it
        path = mis.write_excel(w, base[:-5] + f"_{dt.datetime.now():%H%M}.xlsx", st, d1, d2)
    try:
        w["pdf"] = mis.write_pdf(w, path[:-5] + "_summary.pdf", st, d1, d2)
    except Exception as e:  # noqa - the Excel is the main output
        w["pdf"] = ""
        db.log("MIS-FAIL", f"PDF summary: {e}")
    db.set_setting("_mis_last", json.dumps({"path": path, "pdf": w["pdf"], "d1": d1.isoformat(), "d2": d2.isoformat(),
                                            "at": dt.datetime.now().isoformat(timespec="minutes"), "head": w["head"],
                                            "sales_month": w["sales_month"], "ageing": w["ageing"][:20],
                                            "pl": w["pl"]}, default=str))
    db.log("REPORT", f"MIS {d1} to {d2}")
    return path, w


def auto_mis(db: DB, on: dt.date | None = None, progress=None) -> list[str]:
    """MIS without a click (MV, 28-Nov-2026): once a day the financial year to date (one file, kept fresh), and on
    the first days of a month the full last month (kept as that month's MIS). Needs Tally open; read-only."""
    on = on or today()
    st = db.settings()
    if st.get("_mis_auto_day") == on.isoformat():
        return []
    fy1, fy2 = B.fy_bounds(on)
    made = [run_mis(db, fy1, min(fy2, on), progress, name=f"MIS_FY{fy1.year}-{str(fy1.year + 1)[2:]}_to_date")[0]]
    last2 = on.replace(day=1) - dt.timedelta(days=1)
    last1 = last2.replace(day=1)
    if st.get("_mis_month_done") != last1.strftime("%Y-%m") and last1 >= dt.date(2026, 4, 1):
        made.append(run_mis(db, last1, last2, progress, name=f"MIS_{last1:%Y-%m}")[0])
        db.set_setting("_mis_month_done", last1.strftime("%Y-%m"))
        run_mis(db, fy1, min(fy2, on), progress, name=f"MIS_FY{fy1.year}-{str(fy1.year + 1)[2:]}_to_date")
    db.set_setting("_mis_auto_day", on.isoformat())
    db.log("MIS-AUTO", "MIS made automatically: " + ", ".join(os.path.basename(p) for p in made))
    return made


# ------------------------------------------------------------------ payroll
def _emp_in_month(e: dict, ym: str) -> bool:
    from . import payroll as P
    m1, m2 = f"{ym}-01", P.month_end(ym).isoformat()
    return bool(e.get("active")) and (not e.get("doj") or e["doj"] <= m2) and (not e.get("dol") or e["dol"] >= m1)


def start_payroll(db: DB, ym: str) -> int:
    """Create the month's run (or add employees missing from it). Joining / leaving mid-month -> LOP filled in."""
    from . import payroll as P
    if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", ym or ""):
        raise ValueError("month must look like 2026-11")
    run = db.one("SELECT * FROM payroll_runs WHERE month=?", (ym,))
    if run and run["status"] == "POSTED":
        return run["id"]
    with db.tx():
        rid = run["id"] if run else db.insert("payroll_runs", {
            "month": ym, "status": "DRAFT", "created_by": user_name(),
            "created_at": dt.datetime.now().isoformat(timespec="seconds")})
        have = {r["employee_id"] for r in db.q("SELECT employee_id FROM payroll_lines WHERE run_id=?", (rid,))}
        m1, m2 = dt.date.fromisoformat(f"{ym}-01"), P.month_end(ym)
        for e in db.q("SELECT * FROM employees ORDER BY code"):
            if e["id"] in have or not _emp_in_month(e, ym):
                continue
            lop = 0
            if e.get("doj") and m1.isoformat() < e["doj"] <= m2.isoformat():
                lop += (dt.date.fromisoformat(e["doj"]) - m1).days
            if e.get("dol") and m1.isoformat() <= e["dol"] < m2.isoformat():
                lop += (m2 - dt.date.fromisoformat(e["dol"])).days
            db.insert("payroll_lines", {"run_id": rid, "employee_id": e["id"], "lop": lop,
                                        "notes": "joined/left in the month - LOP filled in" if lop else None})
    recalc_payroll(db, rid)
    return rid


def payroll_rows(db: DB, rid: int) -> list[tuple[dict, dict]]:
    out = []
    for l in db.q("SELECT * FROM payroll_lines WHERE run_id=? ORDER BY id", (rid,)):
        e = db.one("SELECT * FROM employees WHERE id=?", (l["employee_id"],))
        out.append((e, l))
    return sorted(out, key=lambda r: r[0]["code"])


def recalc_payroll(db: DB, rid: int) -> list[dict]:
    """Recalculate every line from the masters + inputs. Returns issues [(code, text, level)]."""
    from . import payroll as P
    run = db.one("SELECT * FROM payroll_runs WHERE id=?", (rid,))
    if run["status"] == "POSTED":
        raise ValueError(f"Salary for {run['month']} is already posted to Tally - it cannot be changed.")
    ym = run["month"]
    start = P.tax_year_start(ym)
    issues = []
    with db.tx():
        for e, l in payroll_rows(db, rid):
            prior = db.one("SELECT COALESCE(SUM(l.gross),0) g, COALESCE(SUM(l.tds),0) t FROM payroll_lines l "
                           "JOIN payroll_runs r ON r.id=l.run_id WHERE l.employee_id=? AND r.month>=? AND r.month<?",
                           (e["id"], start, ym))
            res = P.calc_line(db, e, l, ym, prior["g"], prior["t"])
            keep = {k: res[k] for k in res if k not in ("id", "run_id", "employee_id")}
            db.update("payroll_lines", l["id"], keep)
            for msg in P.check_employee(e, res):
                issues.append({"code": e["code"], "text": msg, "level": "red"})
            if res["net"] < 0:
                issues.append({"code": e["code"], "text": "net pay is negative", "level": "red"})
            if l.get("tds_override") not in (None, "") and abs(res["tds"] - res["tds_suggested"]) >= 1:
                issues.append({"code": e["code"], "text": f"TDS changed by hand ({res['tds']:,} vs suggested "
                                                          f"{res['tds_suggested']:,})", "level": "yellow"})
    return issues


def payroll_files(db: DB, rid: int, which: tuple = ("register", "payslips", "ecr", "esic")) -> dict:
    from . import payroll as P
    run = db.one("SELECT * FROM payroll_runs WHERE id=?", (rid,))
    ym, st = run["month"], db.settings()
    rows = payroll_rows(db, rid)
    if not rows:
        raise ValueError("no employees in this month")
    rep = os.path.join(db.data_dir, "reports", "Payroll")
    os.makedirs(rep, exist_ok=True)
    admin = P.pf_admin(db, [l for _, l in rows], ym)
    out = {}
    if "register" in which:
        out["register"] = P.register_xlsx(os.path.join(rep, f"Salary_Register_{ym}.xlsx"), st.get("Company Name", ""),
                                          ym, rows, admin, st)
    if "payslips" in which:
        d = os.path.join(db.data_dir, "outbox", "Payslips", ym)
        os.makedirs(d, exist_ok=True)
        out["payslips"] = [P.payslip_pdf(os.path.join(d, f"{safe(e['code'])}_{safe(e['name'])}_{ym}.pdf"), st, ym, e, l)
                           for e, l in rows]
        out["payslip_folder"] = d
    if "ecr" in which:
        p = os.path.join(rep, f"PF_ECR_{ym}.txt")
        with open(p, "w", encoding="utf-8", newline="\n") as f:
            f.write(P.ecr_text(rows))
        out["ecr"] = p
    if "esic" in which:
        out["esic"] = P.write_esic(os.path.join(rep, f"ESIC_Upload_{ym}.xls"), P.esic_rows(rows))
    db.log("PAYROLL", f"{ym}: files made - " + ", ".join(out))
    return out


def post_salary_journal(db: DB, rid: int, progress=None) -> str:
    from . import payroll as P
    run = db.one("SELECT * FROM payroll_runs WHERE id=?", (rid,))
    if run["status"] == "POSTED":
        raise ValueError(f"Salary for {run['month']} is already posted ({run['posted_at']}).")
    issues = [i for i in recalc_payroll(db, rid) if i["level"] == "red"]
    if issues:
        raise ValueError("Fix these first:\n" + "\n".join(f"{i['code']}: {i['text']}" for i in issues))
    st = db.settings()
    rows = payroll_rows(db, rid)
    if not rows:
        raise ValueError("no employees in this month")
    lines = [l for _, l in rows]
    admin = P.pf_admin(db, lines, run["month"])
    check_month_open(db, P.month_end(run["month"]), "salary journal")
    emp_leds = employee_ledgers(db, [e for e, _ in rows]) if P.per_employee(st) else None
    if emp_leds is not None:
        no_led = [e["name"] for e, _ in rows if not emp_leds.get(e["id"])]
        if no_led:
            raise LookupError("These employees have no salary ledger yet (Payroll > Employees > 'Find salary "
                              "ledgers in Tally', or 'Create missing salary ledgers'):\n" + "\n".join(no_led))
    t = tally_of(db)
    if not t.up():
        raise TallyError("Tally is not reachable. Open TallyPrime with the company loaded.")
    leds = t.ledger_names()
    missing = [led for led, _ in P.journal_entries(st, lines, admin, emp_leds) if led not in leds]
    if missing:
        raise LookupError("These ledgers are not in Tally (create them, or fix the names in Settings):\n" +
                          "\n".join(missing))
    with db.lock():
        if progress:
            progress(f"Posting salary journal for {run['month']}")
        res = t.import_vouchers(P.journal_xml(st, run["month"], lines, admin, emp_leds))
        if not res["ok"]:
            raise TallyError("Tally rejected the salary journal: " + ("; ".join(res["LINEERROR"]) or str(res)))
        now = dt.datetime.now().isoformat(timespec="seconds")
        db.update("payroll_runs", rid, {"status": "POSTED", "posted_by": user_name(), "posted_at": now,
                                        "tally_result": "journal created"})
    tot = P.totals(lines)
    msg = f"Salary {run['month']}: journal posted. Gross Rs {tot['gross']:,}, net Rs {tot['net']:,}, {len(lines)} employees"
    db.log("PAYROLL-POST", msg)
    return msg


def check_month_open(db: DB, d, what: str) -> None:
    """Refuse to post into a month closed in Month close (gk/close.py)."""
    from . import close
    close.check_open(db, d, what)


def employee_ledgers(db: DB, emps: list[dict] | None = None) -> dict[int, str]:
    """{employee id: salary payable ledger} from Payroll > Employees (column 'Salary ledger in Tally')."""
    emps = emps if emps is not None else db.q("SELECT * FROM employees")
    return {e["id"]: (e.get("tally_ledger") or "").strip() for e in emps if (e.get("tally_ledger") or "").strip()}


def propose_employee_ledgers(db: DB, progress=None) -> list[dict]:
    """Fill each employee's empty 'Salary ledger in Tally' with the ledger of the same name found under the group
    'Salary Payable' (Settings) in Tally. Returns [{code, name, ledger, status}] - status FOUND / ALREADY / MISSING."""
    st = db.settings()
    group = (st.get("Salary Payable Group") or "Salary Payable").strip()
    if progress:
        progress("Reading ledgers from Tally …")
    m = tally_of(db).masters()
    gpar = {g.get("NAME"): g.get("PARENT", "") for g in m.get("GROUP", [])}

    def under(p):
        seen = set()
        while p and p not in seen:
            if p == group:
                return True
            seen.add(p)
            p = gpar.get(p, "")
        return False
    cands = [l.get("NAME", "").strip() for l in m.get("LEDGER", []) if under(l.get("PARENT", ""))]
    sq = {_squash(c): c for c in cands}
    out = []
    with db.tx():
        for e in db.q("SELECT * FROM employees WHERE active=1 ORDER BY code"):
            if (e.get("tally_ledger") or "").strip():
                out.append({"code": e["code"], "name": e["name"], "ledger": e["tally_ledger"], "status": "ALREADY"})
                continue
            hit = sq.get(_squash(e["name"]))
            if not hit:     # 'Asha Rao Salary', 'Salary - Asha Rao' …
                hit = next((c for c in cands if _squash(e["name"]) in _squash(c)), None)
            if hit:
                db.update("employees", e["id"], {"tally_ledger": hit})
            out.append({"code": e["code"], "name": e["name"], "ledger": hit or "", "status": "FOUND" if hit else "MISSING"})
    db.log("PAYROLL", "salary ledgers looked up in Tally: " +
           ", ".join(f"{r['code']} {r['status']}" for r in out))
    return out


def create_employee_ledgers(db: DB, progress=None) -> list[str]:
    """Create '<employee name>' under the Salary Payable group for every active employee without a ledger in Tally,
    and store it on the employee. Returns the ledgers created."""
    st = db.settings()
    group = (st.get("Salary Payable Group") or "Salary Payable").strip()
    t = tally_of(db)
    have = t.ledger_names()
    made = []
    with db.lock():
        for e in db.q("SELECT * FROM employees WHERE active=1 ORDER BY code"):
            led = (e.get("tally_ledger") or "").strip() or e["name"].strip()
            if led not in have:
                if progress:
                    progress(f"Creating {led} under {group}")
                r = t.create_ledger(led, group)
                if not r["ok"]:
                    raise TallyError(f"Tally did not create ledger {led}: {'; '.join(r['LINEERROR']) or r}")
                made.append(led)
                db.log("LEDGER", f"created {led} under {group} (employee {e['code']})")
            if not (e.get("tally_ledger") or "").strip():
                db.update("employees", e["id"], {"tally_ledger": led})
    return made


# ------------------------------------------------------------------ ledgers the software needs: create the missing ones
# Settings key -> group to create it under, if Tally does not have it (REAL_TALLY_TEST.md table; MV 23-Nov: create).
LEDGER_GROUPS = {
    "Ledger RCM Input IGST": ("Duties & Taxes", "<TAXTYPE>GST</TAXTYPE><GSTDUTYHEAD>IGST</GSTDUTYHEAD>"),
    "Ledger RCM Output IGST": ("Duties & Taxes", "<TAXTYPE>GST</TAXTYPE><GSTDUTYHEAD>IGST</GSTDUTYHEAD>"),
    "Ledger GST Pay RCM IGST": ("Duties & Taxes", "<TAXTYPE>GST</TAXTYPE><GSTDUTYHEAD>IGST</GSTDUTYHEAD>"),
    "Ledger GST Interest": ("Indirect Expenses", ""),
    "Ledger GST Late Fee": ("Indirect Expenses", ""),
    "Ledger TDS Payable 194C": ("Duties & Taxes", "<TAXTYPE>Others</TAXTYPE>"),
    "Ledger TDS Payable 194I": ("Duties & Taxes", "<TAXTYPE>Others</TAXTYPE>"),
    "Ledger TDS Payable 194J": ("Duties & Taxes", "<TAXTYPE>Others</TAXTYPE>"),
    "Ledger TDS Payable Salary": ("Duties & Taxes", "<TAXTYPE>Others</TAXTYPE>"),
    "Ledger Employer PF": ("Indirect Expenses", ""),
    "Ledger PF Admin & EDLI": ("Indirect Expenses", ""),
    "Ledger Employer ESIC": ("Indirect Expenses", ""),
    "Ledger ESIC Payable": ("@Salary Payable Group", ""),
    "Ledger PF Payable": ("@Salary Payable Group", ""),
    "Ledger Other Salary Deductions": ("@Salary Payable Group", ""),
    "Ledger PT Payable": ("Duties & Taxes", ""),
    "Ledger Staff Advance": ("Loans & Advances (Asset)", ""),
    "Ledger Salary": ("Indirect Expenses", ""),
    "Ledger Suspense": ("Suspense A/c", ""),
}
ONLY_IF_USED = {"Ledger PT Payable": "pt", "Ledger ESIC Payable": "esic", "Ledger Employer ESIC": "esic"}


def missing_ledgers(db: DB, names: set[str] | None = None) -> list[dict]:
    """Ledgers the software posts to that Tally does not have and that the Desk can create: [{key, ledger, group}].
    PT / ESIC ledgers only when an employee needs them (Rajasthan has no PT)."""
    st = db.settings()
    names = names if names is not None else tally_of(db).ledger_names()
    emps = db.q("SELECT * FROM employees WHERE active=1")
    used = {"pt": any((e.get("pt_state") or "").strip().lower() not in ("", "rajasthan") for e in emps),
            "esic": any(e.get("esic") for e in emps)}
    sqn = {_squash(n) for n in names}
    out = []
    for key, (group, extra) in LEDGER_GROUPS.items():
        led = (st.get(key) or "").strip()
        if not led or led in names or _squash(led) in sqn:
            continue
        if key in ONLY_IF_USED and not used[ONLY_IF_USED[key]]:
            continue
        if group.startswith("@"):
            group = (st.get(group[1:]) or "Salary Payable").strip()
        out.append({"key": key, "ledger": led, "group": group, "extra": extra})
    for b in db.q("SELECT name, tally_ledger FROM bank_accounts WHERE COALESCE(tally_ledger,'')<>''"):
        if b["tally_ledger"] not in names and _squash(b["tally_ledger"]) not in sqn:
            out.append({"key": f"Bank account: {b['name']}", "ledger": b["tally_ledger"], "group": "Bank Accounts",
                        "extra": ""})
    seen, uniq = set(), []
    for r in out:
        if r["ledger"] not in seen:
            seen.add(r["ledger"])
            uniq.append(r)
    return uniq


def create_missing_ledgers(db: DB, ledgers: list[str] | None = None, progress=None) -> list[str]:
    """Create the missing ledgers (all, or only the names given) in Tally. Nothing else is changed in Tally."""
    t = tally_of(db)
    if not t.up():
        raise TallyError("Tally is not reachable. Open TallyPrime with the company loaded.")
    todo = [r for r in missing_ledgers(db, t.ledger_names()) if ledgers is None or r["ledger"] in ledgers]
    made = []
    with db.lock():
        for r in todo:
            if progress:
                progress(f"Creating {r['ledger']} under {r['group']}")
            res = t.create_ledger(r["ledger"], r["group"], r["extra"])
            if not res["ok"]:
                raise TallyError(f"Tally did not create {r['ledger']} under {r['group']}: "
                                 f"{'; '.join(res['LINEERROR']) or res}. Created so far: {', '.join(made) or 'none'}")
            made.append(r["ledger"])
            db.log("LEDGER", f"created {r['ledger']} under {r['group']} ({r['key']})")
    return made


def is_test_copy(db: DB, st: dict | None = None) -> bool:
    """True while the Desk points at a test copy: Settings 'Test Copy' = YES, or the company name says so."""
    st = st or db.settings()
    if (st.get("Test Copy") or "").strip().upper().startswith("Y"):
        return True
    return bool(re.search(r"\b(test|copy|pilot|dummy|trial)\b", (st.get("Tally Company") or "").lower()))


# ------------------------------------------------------------------ Tally check (for MVC)
def tally_check(db: DB, progress=None) -> tuple[str, str]:
    """Asks Tally the same questions the app asks and saves the exact replies in one zip file for MVC.
    Returns (zip path, plain summary). Contains the company's ledger names and bills: send privately."""
    import zipfile
    from .db import VERSION
    t = tally_of(db)
    stamp = dt.datetime.now().strftime("%Y%m%d_%H%M")
    path = os.path.join(db.data_dir, "reports", f"Tally_check_{stamp}.zip")
    lines = [f"Gudakesa Desk {VERSION} - Tally check {stamp}",
             f"Tally URL: {t.url}", f"Company in Settings: '{t.company}'"]
    from .tally import d_mon, x as tx
    co = f"<SVCURRENTCOMPANY>{tx(t.company)}</SVCURRENTCOMPANY>"

    def coll(cid, typ, fetch, sv="", formula=""):
        flt = f"<FILTER>{cid}F</FILTER>" if formula else ""
        sysf = f"<SYSTEM TYPE='Formulae' NAME='{cid}F'>{formula}</SYSTEM>" if formula else ""
        return t.raw("<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE>"
                     f"<ID>{cid}</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML"
                     f"</SVEXPORTFORMAT>{sv}</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME='{cid}' ISMODIFY='No'>"
                     f"<TYPE>{typ}</TYPE><FETCH>{fetch}</FETCH>{flt}</COLLECTION>{sysf}</TDLMESSAGE></TDL></DESC>"
                     "</BODY></ENVELOPE>")

    def exp(report, sv=""):
        return t.raw("<ENVELOPE><HEADER><TALLYREQUEST>Export Data</TALLYREQUEST></HEADER><BODY><EXPORTDATA>"
                     f"<REQUESTDESC><REPORTNAME>{tx(report)}</REPORTNAME><STATICVARIABLES><SVEXPORTFORMAT>"
                     f"$$SysName:XML</SVEXPORTFORMAT>{co}{sv}</STATICVARIABLES></REQUESTDESC></EXPORTDATA>"
                     "</BODY></ENVELOPE>")
    fy1, fy2 = B.fy_bounds(today())
    dates = f"<SVFROMDATE TYPE='Date'>{d_mon(fy1)}</SVFROMDATE><SVTODATE TYPE='Date'>{d_mon(fy2)}</SVTODATE>"
    asks = [
        ("1_companies", "Open companies", lambda: coll("MVCCompanyList", "Company", "Name")),
        ("2_ledger_names", "Ledger names", lambda: coll("MVCLedP", "Ledger", "Name, Parent", co)),
        ("3_list_of_accounts", "List of Accounts (all masters)",
         lambda: exp("List of Accounts", "<ACCOUNTTYPE>All Masters</ACCOUNTTYPE>")),
        ("4_bills_receivable", "Bills Receivable", lambda: exp("Bills Receivable")),
        ("5_sales_numbers", f"Sales voucher numbers {fy1:%d-%m-%Y} to {fy2:%d-%m-%Y}",
         lambda: coll("MVCSalesNos", "Voucher", "VoucherNumber, Date, VoucherTypeName", co + dates,
                      "$$IsSales:$VoucherTypeName")),
    ]
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for fname, what, fn in asks:
            if progress:
                progress(f"Asking Tally: {what} …")
            try:
                text = fn()
                z.writestr(f"{fname}.xml", text)
                errs = re.findall(r"<LINEERROR>(.*?)</LINEERROR>", text, re.S)
                counts = {tag: len(re.findall(f"<{tag}[ >]", text)) for tag in ("COMPANY", "LEDGER", "GROUP",
                                                                                  "BILLFIXED", "VOUCHER")}
                found = ", ".join(f"{v} {k.lower()}" for k, v in counts.items() if v) or "nothing recognised"
                lines.append(f"{what}: {len(text):,} characters; {found}" +
                             (f"; TALLY ERROR: {'; '.join(e.strip() for e in errs[:3])}" if errs else ""))
                if fname == "1_companies":
                    names = re.findall(r'<COMPANY NAME="([^"]*)"', text) or re.findall(r"<NAME>([^<]*)</NAME>", text)
                    lines.append("   open companies: " + (" | ".join(f"'{n}'" for n in names) or "none"))
                    lines.append("   Settings company " + ("MATCHES" if t.company in names else
                                                           "DOES NOT MATCH - copy the exact name into Settings"))
            except Exception as e:  # noqa - record and go on
                lines.append(f"{what}: FAILED - {e}")
        z.writestr("summary.txt", "\n".join(lines) + "\n")
    db.log("TALLY-CHECK", f"saved {path}")
    return path, "\n".join(lines)
