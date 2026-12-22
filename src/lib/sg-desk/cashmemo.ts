/* eslint-disable @typescript-eslint/no-explicit-any */
// Cash memos: the scanned PDF is read by Claude in claude.ai (any login).
// SG Desk gives the prompt to copy, the person attaches the PDF there and
// pastes Claude's reply back (sg/cashmemo_ai.py, manual way; no API key).
import { finalise, toDate, toNum } from "./excel";
import { paymentFromMemo } from "./clients";

export const CASH_MEMO_PROMPT = "You are reading scanned CASH MEMOS (cash sale bills) of an Indian business so that they can be entered in Tally.\nThe attached PDF contains one or more cash memos. A memo may take one page, several memos may be on one page, or one memo may continue to the next page.\n\nRead EVERY memo in the PDF, in page order, and return ONLY a JSON array (no explanation, no markdown fences). One object per memo, exactly in this shape:\n\n[\n  {\n    \"page\": 1,\n    \"bill_no\": \"CM-1234\",\n    \"date\": \"2026-04-15\",\n    \"party\": {\n      \"name\": \"customer name as written, or \\\"Cash\\\" if none\",\n      \"gstin\": \"\",\n      \"address\": \"\",\n      \"state\": \"\",\n      \"mobile\": \"\"\n    },\n    \"items\": [\n      {\n        \"name\": \"item description as written\",\n        \"hsn\": \"\",\n        \"qty\": 2,\n        \"unit\": \"Nos\",\n        \"rate\": 150.00,\n        \"discount\": 0,\n        \"amount\": 300.00,\n        \"gst_rate\": 18,\n        \"cgst\": 0,\n        \"sgst\": 0,\n        \"igst\": 0\n      }\n    ],\n    \"cgst\": 27.00,\n    \"sgst\": 27.00,\n    \"igst\": 0,\n    \"charges\": [ { \"name\": \"Freight\", \"amount\": 0 } ],\n    \"round_off\": 0,\n    \"total\": 354.00,\n    \"prices_include_gst\": false,\n    \"narration\": \"\",\n    \"confidence\": \"high\",\n    \"unclear\": [\"list any field you could not read clearly, e.g. \\\"item 2 rate\\\"\"]\n  }\n]\n\nRules:\n1. \"page\" = the PDF page number (1 = first page) where the memo starts.\n2. Dates: output as YYYY-MM-DD. Indian memos are written day-month-year (05/04/26 = 2026-04-05).\n3. Numbers: plain numbers, no commas, no ₹ sign. Use 0 when a value is absent. Never guess a number you cannot see — put 0 and add the field to \"unclear\".\n4. \"amount\" of an item is the value BEFORE GST (taxable value). If the memo shows only GST-inclusive prices, still copy the printed rate/amount, set \"prices_include_gst\": true, and put the printed grand total in \"total\".\n5. Copy the GST rate per item if printed; if only a bill-level rate or bill-level CGST/SGST is printed, put the bill-level amounts in \"cgst\"/\"sgst\"/\"igst\" and the rate on every item.\n6. \"total\" = the final amount the customer paid as printed on the memo (grand total / net amount). Take the figure, also cross-check the amount in words if present; if they differ, mention it in \"unclear\".\n7. Write names exactly as on the memo (keep spelling). Use \"Cash\" for the party name if no customer is written.\n8. Handwritten corrections: use the corrected value and mention it in \"unclear\".\n9. Do not skip cancelled memos; set \"narration\": \"CANCELLED\" for them.\n10. Set \"confidence\" to \"high\", \"medium\" or \"low\" for each memo.\n\nAbout these particular memos (S.G. Industrial Traders, yellow printed \"Cash Memo\" pad, filled by hand):\n- \"M/s ......\" line = customer name; the next dotted line = customer address/city.\n- A handwritten \"GST No.\" / \"GSTIN\" line = the CUSTOMER's GSTIN (\"N.A.\" or blank = no GSTIN). Ignore the firm's OWN GSTIN 23ADWPG3214H1ZP printed at the bottom — that is the seller, never the customer.\n- \"Cash Memo No.\" (top right) = bill_no. \"Date:\" = date.\n- Item lines: Particulars | Qty (e.g. \"5 No\", \"1 Pr\", \"10 PR\" -> qty 5 unit \"Nos\", qty 1 unit \"Pr\") | Rate (\"150/-\" = 150) | Amount (\"750=00\" = 750.00).\n- Lines like \"ADD: CGST 2.5% 19=00\" and \"ADD: SGST 2.5% 19=00\" are bill-level taxes: put 19 in \"cgst\"/\"sgst\" and gst_rate 5 (2.5 + 2.5) on each item. \"ADD: IGST 5%\" goes to \"igst\".\n- A sub-total written under the items (e.g. \"450=00\") is the total before GST; a figure under the taxes (e.g. \"472.50\") is the total with GST before rounding.\n- The \"Total\" box at bottom right is the final amount (\"total\"). If it is overwritten, use the clearer final figure and mention it in \"unclear\".\n- Ignore stamps, signatures and side notes such as \"Pt in SG-08 A/c\" or \"Recd\" — but if a side note says the memo is cancelled, mark it.\n\nReturn the JSON array only.\n";

// Amrapali Jewellers' handwritten sale bills (yellow "Amrapali Jewellers Ratna Showroom" pad): the same JSON, with
// what their pad holds (docs/AMRAPALI_DESK.md)
const AMRAPALI_NOTES = `About these particular bills (Amrapali Jewellers Ratna Showroom, Bhopal, yellow printed bill pad, filled by hand):
- The firm's OWN GSTIN 23AOLPS5857G2ZH printed at the top left is the SELLER, never the customer.
- "Sr.No." (red printed number, top right) = bill_no. "Date:" = date (written day-month-year, e.g. "6-11-26" = 2026-11-06).
- "NAME" = customer name (keep "Mr" / "Mrs" as written), "ADDRESS" = address, "MOB" = mobile. "PAYEE GSTIN" = the CUSTOMER's GSTIN (blank = none).
- Columns: PARTICULARS | Weight | H.S.N. CODE | H.U.I.D. | Rate | Labour | Amount | CGST | SGST | Total Amount.
  "amount" = the Amount column (value before GST). Put the Weight in "qty" with "unit" "g" (or "ct" when carats are written) and copy the HSN and HUID if written.
  A line with an Amount but no particulars of its own continues the item above it: still give it as its own item (name it as the item above).
- GST: copy each line's CGST and SGST. The rate of a line = (CGST + SGST) ÷ Amount × 100 and is one of 0.25, 3, 5 or 18 (e.g. 6.87 + 6.87 on 5500 = 0.25%; 99 + 99 on 6600 = 3%; 2354 + 2354 on 94190 = 5%). Put it in "gst_rate".
- "total" = the bill's Grand Total = the sum of the Total Amount column (write it even if the Grand Total box is empty).
- OLD-GOLD / SILVER / OTHERS taken from the customer in exchange (e.g. "old gold 2.170", a minus figure such as "-25284" under the total) is NOT part of the sale: do not deduct it from "total"; put it in "exchange" as { "what": "old gold 2.170 g", "amount": 25284 }.
- The payment boxes (CASH / CARD / UPI / CHEQUE / BALANCE) go in "payment" as { "cash": 0, "card": 0, "upi": 0, "cheque": 0, "bank_transfer": 0, "balance": 0 }; they may be less than the total when old gold was exchanged. When the bill says which card, use "credit_card" or "debit_card" in place of "card"; a written NEFT / RTGS / IMPS / bank transfer goes in "bank_transfer".
- Ignore the printed "Exchange 95%", "Certified by IGI", BIS logo, "Uphaar" box, the 750 / 84 / 916 tick boxes, signatures and "Customer Signature".
- Handwritten corrections or overwritten figures: use the final figure and name it in "unclear".

Return the JSON array only.
`;

/** The prompt for a client's handwritten bills (SG: cash memos; Amrapali: its bill pad). */
export function memoPrompt(code: string): string {
  if (code !== "amrapali") return CASH_MEMO_PROMPT;
  const at = CASH_MEMO_PROMPT.indexOf("About these particular memos");
  return CASH_MEMO_PROMPT.slice(0, at).replace("CASH MEMOS (cash sale bills)", "handwritten SALE BILLS") + AMRAPALI_NOTES;
}

// The JSON array out of Claude's reply (tolerates ``` fences or other text)
export function parseJsonReply(text: string): any[] {
  let s = (text || "").trim();
  const m = /```(?:json)?\s*([\s\S]*?)```/.exec(s);
  if (m) s = m[1].trim();
  if (!s.startsWith("[")) {
    const a = s.indexOf("["),
      b = s.lastIndexOf("]");
    if (a !== -1 && b > a) s = s.slice(a, b + 1);
  }
  let data = JSON.parse(s);
  if (data && !Array.isArray(data) && typeof data === "object") data = data.memos ?? data.bills ?? [data];
  if (!Array.isArray(data)) throw new Error("The reply is not a list of memos");
  return data;
}

// Claude's JSON for one memo -> a bill (same shape as the Excel bills)
export function memoToBill(m: any): any {
  let p = m.party ?? {};
  if (typeof p === "string") p = { name: p };
  const items = (m.items ?? []).map((i: any) => ({
    name: String(i.name ?? ""),
    hsn: String(i.hsn ?? ""),
    qty: toNum(i.qty),
    unit: String(i.unit ?? ""),
    rate: toNum(i.rate),
    discount: toNum(i.discount),
    amount: toNum(i.amount),
    gst_rate: toNum(i.gst_rate),
    cgst: toNum(i.cgst),
    sgst: toNum(i.sgst),
    igst: toNum(i.igst),
  }));
  const incl = !!m.prices_include_gst;
  if (incl) {
    // GST-inclusive amounts to taxable value
    for (const i of items) {
      const r = i.gst_rate || 0;
      if (r && i.amount) {
        i.amount = Math.round(((i.amount * 100) / (100 + r)) * 100) / 100;
        if (i.qty) i.rate = Math.round((i.amount / i.qty + (i.discount || 0) / i.qty) * 100) / 100;
      }
    }
  }
  const b: any = {
    kind: "cash",
    bill_no: String(m.bill_no ?? "").trim(),
    date: toDate(m.date),
    party: {
      name: String(p.name || "Cash").trim(),
      gstin: String(p.gstin ?? "").toUpperCase().trim(),
      address: String(p.address ?? ""),
      state: String(p.state ?? ""),
      pincode: "",
      mobile: String(p.mobile ?? ""),
    },
    items,
    cgst: incl ? 0 : toNum(m.cgst),
    sgst: incl ? 0 : toNum(m.sgst),
    igst: incl ? 0 : toNum(m.igst),
    cess: 0,
    charges: (m.charges ?? [])
      .filter((c: any) => toNum(c?.amount))
      .map((c: any) => ({ key: "other", name: String(c.name || "Charges"), amount: toNum(c.amount), ledger: "" })),
    round_off: null,
    total: toNum(m.total) || null,
    narration: String(m.narration ?? ""),
    extra: {},
    source: { page: Number(m.page) || 1 },
    ...(m.exchange && toNum(m.exchange.amount) ? { exchange: { what: String(m.exchange.what ?? ""), amount: toNum(m.exchange.amount) } } : {}),
    ...(m.payment && typeof m.payment === "object" ? { payment: paymentFromMemo(Object.fromEntries(Object.entries(m.payment).map(([k, v]) => [k, toNum(v)]))).payment } : {}),
    ai: { confidence: m.confidence ?? "", unclear: m.unclear ?? [], prices_include_gst: incl },
  };
  finalise(b);
  if (m.payment && typeof m.payment === "object") b.warnings.push(...paymentFromMemo(Object.fromEntries(Object.entries(m.payment).map(([k, v]) => [k, toNum(v)]))).notes);
  if (b.exchange) b.warnings.push(`Old gold / silver taken in exchange: ${b.exchange.what || "?"} ${b.exchange.amount.toFixed(2)} – not part of this sale bill; enter the exchange (purchase of old gold) separately.`);
  if (b.ai.unclear.length) b.warnings.unshift("Claude could not read clearly: " + b.ai.unclear.map(String).join("; "));
  if (String(b.ai.confidence).toLowerCase() === "low") b.warnings.unshift("Claude marked this memo LOW confidence — check every figure.");
  return b;
}
