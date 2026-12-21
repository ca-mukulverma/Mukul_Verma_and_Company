# SG Desk (S.G Industrial Traders' sales into Tally)

SG Desk enters S.G Industrial Traders' (Bhopal) sales into their TallyPrime.
It used to be a Windows desktop app (repo `ca-mukulverma/sg-desk`). It is now a
page of this portal, **Office → SG Desk** (`/dashboard/sg-desk`). The desktop
app is no longer needed.

## More than one client (from 21-Dec-2026)

The same engine and screens also serve **Amrapali Jewellers** (docs/AMRAPALI_DESK.md).

- **The client list.** `src/lib/sg-desk/clients.ts` holds each client's name, GSTIN, R2 folder, window, the
  shape of its sales Excel, its handwritten-bill prompt and Amrapali's stock rule.
- **How a request names its client.** Each request carries `x-desk: <client>`. `server.ts` then works in that
  client's folder only (`sg-desk/`, `amrapali-desk/`).
- **SG is unchanged.** A request without the header is SG's, so SG's pages and data are as before.
- **The screens** are `src/components/sg-desk/desk-page.tsx` (`<DeskScreens code="sg" | "amrapali" />`).

## Who can open it

- **Admin** always can.
- Admin allots it to one or more MVC staff: SG Desk → **Settings** → *Who works on
  SG Desk*. Each person has a switch. The person sees SG Desk in their menu within a
  minute (the session re-reads the user every minute).
- People use their own portal login. There are no separate SG IDs.
- Nobody else sees the menu item. Every `/api/sg-desk/*` route checks
  `role === ADMIN || session.user.canUseSgDesk` (column `User.canUseSgDesk`, migration
  `20261209100000_sg_desk_web`).
- Non-admins cannot change SG's firm details (GSTIN, GST registration). They can
  choose the Tally company and how many days to learn from.

## Where the data is: Cloudflare R2, not Neon

All SG data is JSON in the portal's existing R2 bucket, under `sg-desk/`:

| Key | What |
|---|---|
| `sg-desk/settings.json` | Tally company, days to learn, SG's firm details |
| `sg-desk/masters.json` | Last read of Tally: groups, ledgers, items, units, godowns, voucher types (gzipped; up and down through presigned URLs) |
| `sg-desk/masters_added.json` | Ledgers and items created from SG Desk since that read |
| `sg-desk/profile.json`, `profile_learned.json` | The pattern in use, and the pattern as learned |
| `sg-desk/memory.json` | Party, item and HSN choices remembered |
| `sg-desk/sync_info.json`, `existing.json` | What the last read found; voucher numbers already in Tally |
| `sg-desk/batches/index.json` | One line per file (month, counts, numbers, HSN lines) |
| `sg-desk/batches/<id>.json` | One file brought in (GSTR-1 Excel or cash memo scan) with its bills |
| `sg-desk/files/...` | The uploaded Excel / PDF |
| `sg-desk/log/<yyyy-mm>.json` | Everything sent to Tally: who, when, Tally's answer |
| `sg-desk/pack/<yyyy-mm>.json` | The month pack to the client: its files and every mail sent |
| `sg-desk/pack/<yyyy-mm>/...` | The pack's files: HSN summary, sales register, Tally data zip |
| `sg-desk/purchase/index.json` | One line per purchase-bill scan (month, counts, supplier GSTIN + invoice keys) |
| `sg-desk/purchase/batches/<id>.json` | One scan of suppliers' bills with its bills |
| `sg-desk/purchase/pattern.json` | How SG enters purchases (voucher type, ledgers per GST rate) |
| `sg-desk/purchase/gstr2b/<yyyy-mm>.json` | SG Desk's copy of that month's GSTR-2B (from Compliance, or a JSON uploaded here) |
| `sg-desk/purchase/reco.json` | The GSTR-2B vs Tally record: every bill open on either side, since when, and how it was cleared |

How saving works:

- Every write is conditional on the version that was read (ETag If-Match /
  If-None-Match). On a clash it is retried, so two people working at the same time
  do not overwrite each other.
- A bill being entered is held for that person for 4 minutes (`claim`), so the same
  bill is never entered twice.
- The server refuses to un-mark a bill as entered, and to delete a file or a bill
  that is in Tally.

Neon is touched only when Admin changes the allotment. SG work therefore never
wakes the database: Neon still sleeps after 5 minutes idle, and there is no polling.

**Cost:** about ₹0 extra.

- SG's data is a few MB, inside R2's free 10 GB.
- The pages are part of the portal, inside the existing Vercel plan.
- Cash memos are read by Claude through the claude.ai copy-prompt / paste-reply way.
  There is no API cost.

## How it talks to Tally

The browser on SG's Tally PC (Chrome) talks to the **MV Company Tally extension
1.5.0** (`public/tally-extension`), and the extension talks to TallyPrime on
`localhost:9000` (the port can be set on Tally & Pattern).

Two message types exist, accepted only from `/dashboard/sg-desk` pages:

From 1.8.0, the Amrapali Desk window (`/accounts/amrapali`) may send these too.

- `sg-tally-export`
  - Reads only. Export requests up to 100 KB.
  - Import inside the request is refused.
- `sg-tally-import`
  - The company must match the chosen company.
  - Delete, Cancel, `ISCANCELLED` and `ISDELETED` are always refused.
  - Vouchers: exactly one per request, either `ACTION="Create"` or `ACTION="Alter"`
    with a `REMOTEID`. Alter is used only for SG Desk's own vouchers, through *Edit &
    enter again*.
  - Masters: exactly one LEDGER or STOCKITEM, Create only.
  - Groups, voucher types, companies and TDL are refused.

Nothing goes to Tally without a person clicking. Existing vouchers are never
deleted.

## What runs where

All the logic runs in the browser. It is a TypeScript port of the desktop app's
Python, in `src/lib/sg-desk/`:

| File | What |
|---|---|
| `excel.ts` | GSTR-1 Excel (sheet with *Invoice Number* / *Invoice Value*, two heading rows, continuation rows), transport, `finalise` |
| `hsn.ts` | HSN sheet reading, credit/cash HSN match, cash memo HSN rows |
| `gstr-hsn.ts` | The HSN summary as GSTR-1 Table 12 wants it (rules below), and its Excel |
| `register.ts` | The columnar sales register from Tally's vouchers, and its Excel |
| `pack.ts` | The month pack: files, mails, client's email |
| `matcher.ts` | GSTIN check, party / item matching |
| `learner.ts` | Learns SG's pattern from its vouchers (memo series, rate map, transport ledgers, receipts) |
| `voucher.ts` | The plan (ledger lines) and the Tally XML: sales with GST registration, cash receipt, ledger, item |
| `tally.ts` | Tally requests and replies (Voucher collection month by month, UDF fix, de-duplication) |
| `cashmemo.ts` | The cash memo prompt for claude.ai, and reading Claude's reply |
| `desk.ts` | Status, edits, HSN checks, months, summaries |
| `server.ts` | The R2 store, access check, log |

`src/components/sg-desk/desk-client.ts` does what the desktop app's `services.py`
did:

- read everything from Tally
- bring in bills
- save
- check
- enter in Tally (sales, then the cash receipt; a retry sends only the missing part)
- Edit & enter again / Enter again (by GUID, read back afterwards)
- Check against Tally
- create ledger / item
- HSN working
- Tally import file

The screens are in `src/components/sg-desk/*-tab.tsx`.

## Transport on credit bills

The GSTR-1 Excel's taxable value already includes the transport. On the bill,
type the transport amount and choose the GST rate it is inside (the highest rate
on the bill by default).

- The amount is taken out of that rate's goods sales ledger and goes to the
  transport ledger (Tally & Pattern → the 'Transport' column of that rate).
- Tax, bill total and the HSN sheet stay exactly as in the Excel, so the bill still
  matches.
- Transport more than the bill's value at that rate is refused.

## Party ledger on the bill

- Beside the chosen ledger, **Name match %** shows how close the bill's party name
  is to the ledger's name, aliases or mailing name in Tally. Green is 90% or more,
  amber is 70% or more, red is below that.
- Close names offered as choices show their % too.
- The ledger's GSTIN in Tally is shown beside the bill's GSTIN, with a plain answer:
  matches, does NOT match, or one of them has none.

## HSN summary for the return (GSTR-1 Table 12)

Check & Post → **HSN summary (B2B + B2C)**, and the month pack. One Excel with
the sheets `hsn(b2b)`, `hsn(b2c)` (the GST offline tool's layout) and `Check`.
The rules (`src/lib/sg-desk/gstr-hsn.ts`):

1. Two tables. B2B = bills to a GSTIN, B2C = all others. Cash memos go by the
   memo's GSTIN. When the GSTR-1 Excel's HSN sheet is one table, each of its
   lines is shared B2B / B2C by the credit bills' lines of that HSN and rate
   (else by their value at that rate); the totals stay the sheet's.
2. **One line per HSN + rate** in each table, whatever units or descriptions
   the bills used. The description of the biggest part is kept.
3. Units become GST UQC (Nos → NOS, Kg → KGS, Mtr → MTR ...); a unit not on
   the GST list becomes OTH. When one HSN + rate was sold in more than one unit,
   the line takes the unit with the most value and its quantity, and the other
   quantity is listed to convert by hand.
4. Services (HSN starting 99): UQC NA, quantity 0.
5. HSN digits only, 4, 6 or 8 long. At least 4 digits in B2B (turnover up to
   ₹5 crore), or 6 in both tables above ₹5 crore (Send to client → *SG's
   turnover last year*).
6. The rate must be a GST rate; tax about taxable × rate and CGST = SGST are
   checked (points to look at).
7. B2B and B2C totals are compared with their bills.

Things that must be corrected before filing are shown in red; the rest are
points to look at. Both are on the Check sheet too.

## Month pack to the client (Send to client tab)

When the month is complete from our side, SG gets three files:

| File | How it is made |
|---|---|
| HSN summary (B2B + B2C) | From the month's bills, as above. Any computer. |
| Columnar sales register | Read from Tally through the extension: one row per sales voucher (not cancelled / optional), one column per ledger (sales ledgers, then duties & taxes, then the rest), Gross Total, a total row. Tally PC. |
| Tally data (zip) | SG's Tally company folder (e.g. `...\TallyPrime\data\10000`), zipped in Chrome. The folder is chosen once and remembered on that PC; Chrome asks for permission again after a restart. Tally PC. If Tally holds a file, close the company in Tally and try again. |

- **Prepare all** makes the three, each one that can be made on that computer.
  Each can also be made on its own, or replaced with **Choose a ready file**
  (e.g. a register exported from Tally by hand).
- The files are kept in R2, so the pack can be downloaded or mailed later from
  any computer.
- **Download all (zip)**: one zip with the three files.
- **Mail to client**: from the firm's MVC mailbox (`BILLING_EMAIL_PASSWORD`),
  to the address saved on the tab (copy-to optional), subject and text
  editable. Files up to 18 MB together are attached; a larger one (usually the
  Tally data) goes as a download link that works 7 days. Every mail is recorded
  in the pack.
- Staff can change the client's email and the HSN digit rule; firm details stay
  Admin's.

## Purchase bills and GSTR-2B (Purchases & 2B tab)

SG's suppliers give their bills on paper; MVC scans them into one PDF (many
suppliers, printed and handwritten, some over two pages, some scanned twice as
Original / Duplicate). Logic: `src/lib/sg-desk/purchase.ts`; browser side
`src/components/sg-desk/purchase-client.ts`; screens `purchase-tab.tsx`;
storage `purchase-server.ts`; routes `/api/sg-desk/purchase/*`.

**Bring in bills.** Upload the PDF, *Copy prompt*, in claude.ai attach the PDF
and paste the prompt, copy back Claude's whole reply, *Add bills*. As with the
cash memos there is no API cost. The prompt asks for one bill per invoice
(copies joined, pages listed), the seller as supplier (never SG), the invoice
value and not the previous / net balance, freight with or without GST, TCS, and
what could not be read. A repeat of a bill already in the scan is left out.

**Check & enter.** Each bill beside its page of the scan, with the points to
look at:

- items × rate (also when the printed rate includes GST), tax at the line's
  rate, CGST = SGST, taxable + tax + TCS + round off = bill total;
- supplier GSTIN check digit; IGST from another state, CGST/SGST from MP; SG's
  own GSTIN printed on the bill (a bill without it will not reach SG's 2B);
- handwritten bills and Claude's unclear fields;
- the same supplier + invoice already brought in, or already in Tally.

The supplier ledger is found by GSTIN, then name (remembered once chosen);
*New in Tally* creates it under Sundry Creditors. In item mode each line gets
a stock item (or *Create in Tally*).

**Match with GSTR-2B before entering.** *Match with GSTR-2B* looks for every bill
not yet in Tally in the 2B months chosen (the bills' months and later, as
suppliers file late), by supplier GSTIN + invoice no. (also when written
differently), and compares taxable, tax and IGST vs CGST/SGST. Each bill then
shows *In 2B (month)*, *2B differs* (and what) or *Not in 2B*. *Enter all
checked* warns how many are not matched.

**Entering.** One purchase voucher per bill: supplier credited (bill-wise New
Ref = invoice no.), purchase ledger per GST rate (the IGST one for other
states), input CGST/SGST/IGST, freight (own ledger or into purchase), TCS, round
off. The supplier's invoice no. and date go in Tally's Supplier Invoice No. /
Date; the voucher number is the invoice no. or Tally's own, per the pattern;
the voucher date is the invoice date unless changed. Tally's purchases of the
month are read first so the same invoice is never entered twice.

**Purchase pattern.** *Learn from Tally's purchases* reads SG's purchase vouchers
(Tally PC) and takes the voucher type, accounting / item invoice, numbering and
the ledgers per GST rate; before that, they are suggested from ledger names.
Everything can be changed and saved.

**GSTR-2B vs Tally.** The GSTR-2B is the one MVC already keeps in Compliance
(found by SG's GSTIN; the list is cached two hours, so Neon is touched at most
once in two hours, plus once each time someone presses the refresh button by the
2B months, which looks in Compliance at once for a 2B downloaded meanwhile), copied once into `sg-desk/purchase/gstr2b/`. When Compliance does not have it,
*Upload 2B (JSON or Excel)* takes the portal's 2B JSON, or the **2B Excel** as the
party often gives it: sheets B2B, B2BA, B2B-CDNR, B2B-CDNRA are read by their
'GSTIN of supplier' heading row (so a re-saved or trimmed sheet works), credit
notes as minus, rejected documents left out; the month is taken from the
'Read me' sheet, else the person chooses it. An uploaded 2B stays that month's
2B until another is uploaded. *Check now* (Tally PC):

1. reads Tally's purchases and debit notes from the oldest invoice date in the
   chosen 2Bs to today;
2. looks for each 2B bill in all of them, so a bill of an earlier month entered
   late, or entered in another month, is found (and shown under *Entered in
   another month*);
3. reports a Tally purchase with input tax as *not in 2B* only when its month's
   2B is among those checked;
4. lists *In 2B, not in Tally*, *In Tally, not in 2B*, *Figures differ*,
   *Matched*;
5. updates the record: a bill still open keeps the day it was first seen (its
   age is shown); a bill open last time and now found is **cleared**, with how
   (entered in Tally as voucher X dated Y / now in the 2B of month M); bills of
   months not checked this time are left as they were.

A bill entered from SG Desk clears its *In 2B, not in Tally* line at once; the
next check confirms it from Tally (and opens it again if it is not there).
*Excel* gives Summary, In 2B not in Tally, In Tally not in 2B, Differences,
Matched and Cleared sheets.

## Working on SG's PC

1. Chrome with the MV Company Tally extension 1.5.0. Download it from SG Desk →
   Tally & Pattern, unzip it, then load it unpacked or copy it over the old folder.
2. TallyPrime open with SG's company.
3. Sign in to the portal, then SG Desk → Tally & Pattern → **Look for companies** →
   **Read everything from Tally**.
4. Bring in bills:
   - the GSTR-1 Excel;
   - the cash memo PDF, then *Copy prompt*. In claude.ai attach the PDF, paste the
     prompt, and copy back Claude's whole reply.
5. Check & Post: check each bill against the hard copy, **Mark as checked & next**,
   then **Enter in Tally** (one bill) or **Enter all checked in Tally**.

Checking bills can be done from any computer. Reading Tally and entering bills must
be done on the Tally PC.

## Tests

`node --test tests/sg-desk/*.test.mjs` uses made-up data only:

- GSTR-1 reading
- HSN match with transport
- the learner (cash memos by number series)
- plan and XML (GST registration, Alter by GUID)
- Tally replies with undeclared UDF tags
- GSTIN check digit
- Claude's reply
- Excel round trip
- purchase bills: reading, checks, pattern, voucher XML, 2B status, the
  reconciliation and its record (`purchase.test.mjs`)

The extension's SG rules are covered in `tests/tally-extension/e2e.test.mjs`.

**Not yet tried on SG's real Tally from the web page.** Do the first run on SG's PC
in this order:

1. Read everything.
2. Compare the learned pattern with the desktop app's.
3. Enter one credit bill and one cash memo.
4. Compare them in Tally line by line.
