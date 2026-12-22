# Amrapali Desk (Amrapali Jewellers Ratna Showroom: sales and purchases into Tally)

Amrapali Desk enters Amrapali Jewellers Ratna Showroom's (Bhopal, GSTIN 23AOLPS5857G2ZH) sales and purchases
into their TallyPrime, and checks purchases against GSTR-2B. It works like SG Desk.

- **Same engine and screens.** It uses SG Desk's engine and screens (`src/lib/sg-desk`, `src/components/sg-desk`,
  docs/SG_DESK.md). Everything in that file holds here too: bring in bills, Check & Post, Purchases & 2B,
  Send to client, Tally & Pattern, Log.
- **Own data, people and window.** It keeps its own data, its own allotted staff and its own window.
- **Where it opens.** **Accounts → Amrapali Jewellers** (`/dashboard/accounts/amrapali`, key `g v`) →
  **Open Amrapali desk** (window `/accounts/amrapali`).

Built 21-Dec-2026. **Not yet tried on Amrapali's real Tally.** The logic is tested with made-up data, and was
checked once against the November 2026 files the client gave (see "Checked with the client's files").

## Who can open it

- **Admin** always can.
- Admin allots it on **Accounts → Amrapali Jewellers** (or the desk's Settings tab), with the same switches as
  the other Accounts desks. The setting is kept in `User.accountsDesks.amrapali`. No migration is needed: it is
  the same JSON column the other desks use.
- Every `/api/sg-desk/*` request from the Amrapali window carries the header `x-desk: amrapali`. The server
  checks that the person is allotted Amrapali, then works only in Amrapali's folder.

## Where the data is

R2, under `amrapali-desk/`, laid out exactly as SG's `sg-desk/` (docs/SG_DESK.md, "Where the data is").

- `src/lib/sg-desk/server.ts` picks the folder per request from `x-desk`.
- With no header the request is SG's, so the old SG pages work unchanged.

SG and Amrapali never see each other's files.

## What is different from SG

All of it is in `src/lib/sg-desk/clients.ts` (the client list) and `src/lib/sg-desk/amrapali.ts`.

### 1. Sales from Excel: the Party wise GSTR1 Summary (+ the GSTR-1 Excel)

Bring in bills → **Sales bills – Party wise GSTR1 Summary**:

1. **The Party wise GSTR1 Summary** from the billing software.
   - Usually `.xls` (Excel 97-2003); `.xlsx` is also accepted.
   - It is read in the browser by `src/lib/sg-desk/xls.ts`, so nobody needs to save it as .xlsx first.
   - One row per invoice: party, GSTIN, Tax Type (Local / Central), invoice date and no., bill amount, taxable
     amount, tax amount.
   - It has **no GST rate**.
2. **The month's GSTR-1 Excel of the offline tool** (the "HSN" workbook). Optional, but use it. It gives:
   - `b2b`: each B2B invoice per rate;
   - `b2cs`: the B2C value per rate;
   - `exemp`: nil-rated sales;
   - `hsn(b2b)` / `hsn(b2c)`: the software's total per rate, compared in **HSN by stock item** (see 2c). It does not
     stop bills;
   - `docs`: the invoice count.

   It is read by `src/lib/sg-desk/xlsx-lite.ts`. That reader takes about half a second, where exceljs takes
   about 2 minutes on this workbook.

**How a bill's value is split by GST rate** (`splitBills`):

1. **B2B bill found in the GSTR-1 Excel's b2b sheet:** exactly as there.
2. **Tax = one rate × value** (3, 5, 0.25, 18 or 0%, within 6 paise): that rate.
3. **Otherwise two rates.** The possible pairs, most likely first, are:
   3 + 5, 0.25 + 3, 0 + 3, 0.25 + 5, 0 + 5, 5 + 18, 3 + 18 …
   - The two values are solved from the taxable amount and the tax.
   - With the GSTR-1 Excel, the pair for each bill is chosen so that the month's B2C + nil totals per rate come
     to the `b2cs` and `exemp` figures (best single change at a time).
   - In November 2026 this found the one 0% + 3% bill (₹2,187 nil-rated). All rates then came within ₹2 of the
     GSTR-1 figures.
4. Bills split this way say so in their points to look at: **check them with the bill**.

**Tax and place of supply**

- Tax per line is at its rate. The last line takes the paise, so the bill's tax stays exactly as in the summary.
- Every bill comes in as **CGST + SGST**, whatever the summary's Tax Type says (see "The IGST tick" below).
- A buyer with another state's GSTIN billed CGST + SGST (served at the shop) keeps their state on the voucher, but
  the place of supply is Madhya Pradesh. This is shown on the bill.

The Bring in card shows, before anything is saved:

- how many bills were split each way;
- a table of B2C + nil per rate: bills vs GSTR-1 Excel (red above ₹5);
- any B2B bill whose GSTR-1 Excel rows do not agree with the summary;
- the invoice count against the GSTR-1 Excel's `docs`.

### 2. Handwritten bills (the yellow bill pad)

Same as SG's cash memos: upload the scanned PDF, **Copy prompt**, use it in claude.ai with the PDF, and paste
the reply. The prompt (`memoPrompt("amrapali")` in `src/lib/sg-desk/cashmemo.ts`) knows the pad:

- **Sr.No. and date:** Sr.No. (red) is the bill no.; the date is written d-m-yy.
- **Customer:** NAME / ADDRESS / MOB; PAYEE GSTIN is the customer's GSTIN.
- **Columns:** Particulars | Weight | HSN | HUID | Rate | Labour | Amount | CGST | SGST | Total Amount.
- **Lines:** Amount is the line value; Weight becomes the quantity (g / ct), shown on the line only.
- **Rate of a line:** worked out from CGST + SGST ÷ Amount (0.25 / 3 / 5 / 18%).
- **Old gold / silver taken in exchange** (e.g. "−25284" under the total) is **not** part of the sale. It is
  kept on the bill as `exchange` and shown as a point to look at: enter the exchange (purchase of old gold)
  separately.
- **Payment boxes:** CASH / CARD / UPI / CHEQUE / BALANCE go to the bill's **Payment received** (see 2b).

The handwritten bills are a different series from the Excel's (1119… vs A001…), so they are separate sales.

### 2a. The IGST tick (from the client, 22-Dec-2026)

Amrapali mostly charges CGST + SGST, also to customers from other states. So every bill, from the Excel or the
handwritten pad, comes in as **CGST + SGST**. A bill is IGST only when **IGST (outside state)** is ticked on it
(Check & Post → the bill, above the tax boxes).

- **Ticking** moves the whole tax to IGST (and unticking back to half CGST, half SGST). The total tax and the bill's
  total do not change. Save other changes on the bill first.
- **Place of supply:** not ticked, a buyer with another state's GSTIN gets place of supply Madhya Pradesh; ticked,
  the buyer's state.
- **Points to look at:** a bill the summary calls Tax Type **Central**, or a handwritten bill on which IGST was read,
  says so and asks whether to tick it.
- In code: `setIgst()` in `excel.ts`; `bill.igst_tick` decides `isInterState()` in `voucher.ts`.

### 2b. Payment received, with every bill (from the client, 22-Dec-2026)

Every bill (Excel and handwritten) has a **Payment received** box: type the amount in front of each way it was
paid. Any mix is fine.

| Way | Ledger debited (change in Tally & Pattern) |
|---|---|
| Cash | Cash |
| UPI | UPI Adjustment |
| Bank Transfer | Bank Transfer Adjustment |
| Credit Card | Credit Card Adjustment |
| Debit Card | Debit Card Adjustment |

- **Something received:** with the sales voucher, one **Receipt** voucher is entered. It debits each way's ledger
  with its amount and credits the party with the total received, against the bill (bill-wise Agst Ref). Both are
  shown on the bill before it is entered.
- **Part received:** the rest stays due from the party (shown on the bill).
- **Nothing received:** a credit bill. No receipt; the whole bill stays due from the party.
- **Not allowed:** more than the bill total; a payment ledger that is not in Tally (create the four adjustment
  ledgers in Tally once, e.g. under Current Assets, then Read everything from Tally); the party ledger being one of
  the payment ledgers (e.g. Cash).
- **Handwritten bills:** the pad's payment boxes are read by the prompt. CHEQUE goes to Bank Transfer (a point to
  look at). A CARD amount where the bill does not say credit or debit must be put under one of them (buttons on
  the bill) before the bill can be checked. BALANCE is the due part, not a payment.
- **Setup:** Tally & Pattern → each side → **Payment received: a receipt with each bill** (receipt voucher type,
  the five ledgers, narration, bill reference). It replaces the old "cash receipt with each memo" for Amrapali.
- **Edits and Check against Tally:** the receipt is found in Tally by the party and the amount received.
- In code: `PAY_MODES`, `activePayments()`, `paymentOf()`, `paymentFromMemo()` in `clients.ts`; the receipt in
  `plan()` and `receiptXml()` in `voucher.ts`.

### 2c. HSN by stock item, and Clear HSN (from the client, 22-Dec-2026)

Check & Post → **HSN by stock item**. It replaces, for Amrapali only, SG's HSN sheet gate and the HSN rows on each
handwritten bill. SG Desk is unchanged (`hsnByItem` in `clients.ts`).

- **One HSN per stock item for the month:** Gems, Jewellery, Gift 5%, Gift 18% (and Nil-rated when a bill has it).
  Type it and **Save**. A new month starts with the last saved month's HSNs, to be looked at and saved.
- **Figures come from the bills**, Excel and handwritten, split B2B / B2C by the buyer's GSTIN. So the working always
  ties to the bills. Open a stock item to see its bills.
- **Quantity:** typed on each bill (on the bill itself, or in the stock item's list of bills), also after the bill is
  in Tally; it does not go to Tally. A handwritten line's weight is used when it is in the stock item's unit. A total
  typed for the stock item (B2B, B2C) is used instead of the bills' sum. Missing quantity is a point to look at and
  does not stop bills.
- **Part under another HSN** (coins, silver articles): add it under the stock item with its value and quantity; the
  rest stays under the stock item's HSN.
- **Software's taxable:** the total of the billing software, typed or from the GSTR-1 Excel of Bring in bills. It is
  compared with the Excel bills only (the software does not have the handwritten ones). A difference above ₹5 is
  shown in red and does not stop bills.
- **Estimated split:** bills whose two GST rates were worked out from the tax are marked until they are checked.
- **Entering in Tally** (one bill, all checked, or the import file) needs a saved HSN for each stock item on the bills.
- **Clear HSN** takes out the month's loaded HSN sheet, the HSNs and totals typed, and the HSN file under Send to
  client. Bills, their quantities and payments, and vouchers in Tally stay. Then type the HSNs again and Save.
- **Excel:** hsn(b2b), hsn(b2c), Check, Stock items, Bills by stock item. Send to client uses the same. After changing
  HSNs or quantities, make the file there again.
- In code: `item-hsn.ts` (the working), `item-hsn-dialog.tsx` (the screen), `amrapali-desk/hsn_items.json` (R2, one
  entry per month), `hsn_qty` on the bill.

### 3. Purchases and GSTR-2B

As SG (docs/SG_DESK.md, "Purchase bills and GSTR-2B").

- The purchase prompt names Amrapali (23AOLPS5857G2ZH) as the buyer.
- It adds two jewellers' rules: making / labour inside the line value, and old gold against the bill left out.
- The GSTR-2B is the one MVC keeps in Compliance for Amrapali's GSTIN, or a 2B JSON / Excel uploaded on the tab.

### 4. The stock rule (until Amrapali stops keeping stock in Tally)

Amrapali enters bills stock-wise in Tally. Until they stop, **every sales and purchase bill is entered as an
item invoice with one stock item per GST rate**:

| GST rate | Stock item |
|---|---|
| 3% | Jewellery |
| 0.25% | Gems |
| 5% | Gift 5% |
| 18% | Gift 18% |

- **Value only.** The bill's value at each rate goes to that rate's stock item, with no quantity or rate (the
  Excel has none).
- **Ledgers.** The accounting allocation goes to that rate's sales / purchase ledger from the pattern.
- **Unchanged.** Tax, party, bill-wise reference and total stay as on the bill.
- **Item description.** A handwritten line's description and weight go into the item's description on the
  voucher (`BASICUSERDESCRIPTION`).
- **Where it is set:**
  - sales: Tally & Pattern → each side (Sales bills / Handwritten bills) → **Stock rule**;
  - purchases: Purchases & 2B → Pattern → **Stock rule**.
- **Changing it.** The item names, a new rate (e.g. 12%), the unit and stock group of items created from the
  desk can all be changed. Then **Save pattern**.
- **Creating the items.** **Create in Tally** beside an item that is not there makes it (Tally PC; one stock
  item, Create only).
- **Nil-rated (0%) value:** no item is set in the rule, so such a bill says "no stock item for GST 0%". Add a
  0% row (e.g. "Exempt goods") if Amrapali's Tally has one.
- **When Amrapali stops stock-wise entry:** untick **Stock rule** on both sides and in the purchase pattern.
  Bills then go as accounting invoices (sales / purchase ledger per GST rate), as SG's do.

In code:

- `activeRule()` / `ruleItem()` are in `clients.ts`;
- `plan()` in `voucher.ts` (sales) and `purchase.ts` (purchases) use it;
- the XML leaves out `RATE` / `ACTUALQTY` / `BILLEDQTY` for value-only lines.

### 5. Customers without GSTIN

Most Excel bills are walk-in customers (no GSTIN).

- **One walk-in ledger.** Tally & Pattern → Sales bills → **Customers without GSTIN (no ledger of their own)
  to** names one ledger for them all (e.g. "Cash Sales" or "Walk-in Customers", as Amrapali's Tally does). The
  customer's name still goes on the voucher as the buyer.
- **A customer's own ledger** (by name match ≥ 92%, or a remembered choice) is used first.
- **Left blank:** each such bill needs its ledger chosen, as for SG.

## Learning from Amrapali's Tally

On Amrapali's Tally PC:

1. Chrome, with the **MV Company Tally extension 1.8.0**. 1.8.0 lets the `/accounts/amrapali` window read and
   enter. Older versions refuse it with "Only the SG Desk pages can ask this".
2. TallyPrime with Amrapali's company open, acting as server on port 9000 (F1 → Settings → Connectivity).
3. Open Accounts → Amrapali Jewellers → **Open Amrapali desk** → Tally & Pattern → **Look for companies** →
   **Read everything from Tally**.

   This reads groups, ledgers, stock items, units and voucher types, then learns from Amrapali's sales vouchers:
   - voucher type;
   - ledgers per GST rate (0.25 / 3 / 5 / 18% included);
   - round off;
   - how the handwritten bills (cash) are entered.

   The stock rule is added to the learned pattern.
4. Purchases & 2B → Pattern → **Learn from Tally's purchases**. The purchase ledgers per rate are suggested
   with the jeweller's rates (0, 0.25, 3, 5, 18%).
5. Check the pattern:
   - set the walk-in customers' ledger;
   - **Create in Tally** any of Jewellery / Gems / Gift 5% / Gift 18% that are missing;
   - **Save pattern**.
6. First run, in this order:
   1. Bring in one month's summary + GSTR-1 Excel.
   2. Enter one Local B2C bill, one B2B bill and one Central bill.
   3. Compare them in Tally line by line (stock items, ledgers, tax, place of supply) before entering the rest.

## Checked with the client's files (21-Dec-2026, not kept in the repository)

November 2026: Party wise GSTR1 Summary (.xls) and the GSTR-1 offline-tool workbook.

| What | Result |
|---|---|
| Bills read | 103 |
| B2B bills with rates from the b2b sheet | 9 |
| Bills of one rate | 77 |
| Bills worked out as two rates | 17 |
| B2C + nil per rate vs GSTR-1 (0 / 0.25 / 3 / 5%) | −0.03 / −1.22 / +1.94 / −0.69 |
| Bills vs `hsn(b2b)` + `hsn(b2c)` | taxable exact; tax within paise |

The 4 sample handwritten bills (Sr. 1119–1122) were used to write the prompt.

## Tests

`node --test tests/sg-desk/*.test.mjs` uses made-up data only. `tests/sg-desk/amrapali.test.mjs` covers:

- the .xls reader, the same as the audit desk's reader on the same file;
- the quick .xlsx reader;
- the summary, with and without the GSTR-1 Excel;
- the split, including the nil-rated bill chosen by the month's totals;
- the HSN gate;
- the stock rule in sales and purchase vouchers (value-only XML);
- the walk-in ledger and place of supply;
- a handwritten bill with old gold exchanged;
- the prompts;
- the IGST tick (import, bill edit, HSN gate message) and the receipt for payments received (each way, part paid,
  credit bill, wrong amounts, the handwritten pad's boxes).

`tests/sg-desk/item-hsn.test.mjs` covers HSN by stock item: ties to the bills, quantity, parts, the software's total,
the stop before Tally, Clear.

Fixture: `tests/sg-desk/files/party-summary.xls` (made-up parties and GSTINs).

`tests/tally-extension/desk-windows.test.mjs` checks the extension's rules for the Amrapali window: it may read
and enter one voucher or stock item for its own company; it may not write to another company, delete, or use
the desk-window messages.
