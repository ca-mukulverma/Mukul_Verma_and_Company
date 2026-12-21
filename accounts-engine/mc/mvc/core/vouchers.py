"""Tally voucher XML for bank entries and journals (one voucher per request: the extension allows only that).

Entries are [{ledger, side 'Dr'|'Cr', amount}]. Tally's sign: a Dr line has ISDEEMEDPOSITIVE Yes and a minus
amount; a Cr line has No and a plus amount (as seen in this client's own Tally vouchers).
Only ACTION="Create": nothing in Tally is ever changed or deleted.
"""
from __future__ import annotations

import datetime as dt

from .tally import x


class VoucherError(ValueError):
    pass


def r2(v) -> float:
    return round(float(v or 0) + 0.0, 2)


def check_entries(entries: list[dict]) -> None:
    if len(entries) < 2:
        raise VoucherError("A voucher needs at least two lines")
    dr = r2(sum(e["amount"] for e in entries if e["side"] == "Dr"))
    cr = r2(sum(e["amount"] for e in entries if e["side"] == "Cr"))
    if abs(dr - cr) > 0.005:
        raise VoucherError(f"Dr {dr:.2f} and Cr {cr:.2f} do not match")
    for e in entries:
        if not e.get("ledger"):
            raise VoucherError("Every line needs a ledger")
        if r2(e["amount"]) <= 0:
            raise VoucherError(f"Amount for {e['ledger']} must be more than 0")


def _line(e: dict, billwise: set[str]) -> str:
    dr = e["side"] == "Dr"
    amt = r2(e["amount"])
    signed = f"{-amt:.2f}" if dr else f"{amt:.2f}"
    bills = ""
    if e["ledger"] in billwise:
        ref = e.get("bill_ref") or ""
        bills = ("<BILLALLOCATIONS.LIST>" + (f"<NAME>{x(ref)}</NAME><BILLTYPE>Agst Ref</BILLTYPE>" if ref else
                                             "<BILLTYPE>On Account</BILLTYPE>")
                 + f"<AMOUNT>{signed}</AMOUNT></BILLALLOCATIONS.LIST>")
    return (f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{x(e['ledger'])}</LEDGERNAME>"
            f"<ISDEEMEDPOSITIVE>{'Yes' if dr else 'No'}</ISDEEMEDPOSITIVE><AMOUNT>{signed}</AMOUNT>{bills}"
            "</ALLLEDGERENTRIES.LIST>")


def voucher_xml(vch_type: str, date: dt.date | str, entries: list[dict], narration: str = "", party: str = "",
                reference: str = "", billwise: set[str] | None = None) -> str:
    check_entries(entries)
    if vch_type not in ("Payment", "Receipt", "Contra", "Journal", "Sales"):
        raise VoucherError(f"Unknown voucher type {vch_type}")
    d = date if isinstance(date, str) else date.strftime("%Y%m%d")
    d = d.replace("-", "")
    party = party or entries[0]["ledger"]
    lines = "".join(_line(e, billwise or set()) for e in entries)
    return (f'<VOUCHER VCHTYPE="{vch_type}" ACTION="Create" OBJVIEW="Accounting Voucher View">'
            f"<DATE>{d}</DATE><EFFECTIVEDATE>{d}</EFFECTIVEDATE><VOUCHERTYPENAME>{vch_type}</VOUCHERTYPENAME>"
            f"<PARTYLEDGERNAME>{x(party)}</PARTYLEDGERNAME>"
            + (f"<REFERENCE>{x(reference[:50])}</REFERENCE>" if reference else "")
            + f"<NARRATION>{x(narration[:1000])}</NARRATION>{lines}</VOUCHER>")


def bank_entries(line: dict, bank_ledger: str, ledger: str = "", splits: list[dict] | None = None) -> list[dict]:
    """The lines of a bank voucher. Money in: bank Dr / party Cr. Money out: party Dr / bank Cr.
    splits (★ split receipt): extra Dr lines (TDS, GST TDS, deposit ...) with the party credited the gross."""
    money_in = (line.get("credit") or 0) > 0
    amt = r2(line.get("credit") or line.get("debit"))
    if not splits:
        if not ledger:
            raise VoucherError("Choose a ledger first")
        return ([{"ledger": bank_ledger, "side": "Dr", "amount": amt}, {"ledger": ledger, "side": "Cr", "amount": amt}]
                if money_in else
                [{"ledger": ledger, "side": "Dr", "amount": amt}, {"ledger": bank_ledger, "side": "Cr", "amount": amt}])
    out = [{"ledger": bank_ledger, "side": "Dr" if money_in else "Cr", "amount": amt}]
    for sp in splits:
        out.append({"ledger": sp["ledger"], "side": sp["side"], "amount": r2(sp["amount"]),
                    "bill_ref": sp.get("bill_ref", "")})
    check_entries(out)
    return out


def bank_vch_type(line: dict, other_is_bank_or_cash: bool) -> str:
    if other_is_bank_or_cash:
        return "Contra"
    return "Receipt" if (line.get("credit") or 0) > 0 else "Payment"
