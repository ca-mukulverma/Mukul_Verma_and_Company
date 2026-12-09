"""Helpers for tests/accounts/gudakesa-engine.test.mjs (put into the engine only by the test)."""
import json
from decimal import Decimal as D

from . import billing as B


def golden(db):
    st = db.settings()
    cust = lambda n: db.one("SELECT * FROM customers WHERE ledger=?", (n,))
    res = lambda n: db.one("SELECT * FROM resources WHERE name=?", (n,))
    mg = "MICROGENESIS TECHSOFT PRIVATE LIMITED"
    cases = [
        ("044 Softmart", B.order_invoice({"customer": "SOFTMART SOLUTIONS", "po_no": "SMS/2026/74774", "bill_date": "2026-11-02",
                                         "lines_json": json.dumps([{"ledger": "SOFTWARES", "amount": 220912},
                                                                   {"ledger": "SOFTWARES", "amount": -61544}])},
                                        cust("SOFTMART SOLUTIONS"), st), "188054.00", "-0.24"),
        ("040 Matrix", B.order_invoice({"customer": "MATRIX COMSEC PVT LTD", "po_no": "1100024126", "bill_date": "2026-10-15",
                                       "lines_json": json.dumps([{"ledger": "SOFTWARES", "amount": 6352108}])},
                                      cust("MATRIX COMSEC PVT LTD"), st), "7495487.00", "-0.44"),
        ("045 Ajith Sep", B.resource_invoice({"resource": "Ajith M", "month": "2026-09", "days": 30, "ot_days": 0},
                                             res("Ajith M"), cust(mg), st), "159300.00", "0"),
        ("039 Ajith Aug", B.resource_invoice({"resource": "Ajith M", "month": "2026-08", "days": 15, "ot_days": 0,
                                              "period_from": "2026-08-17", "period_to": "2026-08-31"},
                                             res("Ajith M"), cust(mg), st), "77080.64", "0"),
        ("013 Supriya", B.resource_invoice({"resource": "Supriya Manyam", "month": "2026-05", "days": 31, "ot_days": 2},
                                           res("Supriya Manyam"), cust(mg), st), "115145.58", "0"),
    ]
    return [{"name": n, "total": str(i.total), "want": t, "round_off": str(i.round_off), "want_ro": ro,
             "ok": i.total == D(t) and i.round_off == D(ro)} for n, i, t, ro in cases]


def ready_order(db):
    return db.insert("orders", {"status": "READY", "source": "PO", "customer": "SOFTMART SOLUTIONS",
                                "po_no": "SMS/2026/74774", "po_date": "2026-10-30", "bill_date": "2026-11-16",
                                "lines_json": json.dumps([{"ledger": "SOFTWARES", "amount": 220912, "description": "Jira"},
                                                          {"ledger": "SOFTWARES", "amount": -61544,
                                                           "description": "Credits"}])})


def set_setting(db, k, v):
    db.set_setting(k, v)


def add_note(db, text):
    db.log("TEST", text)
