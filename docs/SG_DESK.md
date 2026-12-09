# SG Desk (S.G Industrial Traders' sales into Tally)

SG Desk enters S.G Industrial Traders' (Bhopal) sales into their TallyPrime.
It used to be a Windows desktop app (repo `ca-mukulverma/sg-desk`). It is now a
page of this portal, **Office → SG Desk** (`/dashboard/sg-desk`). The desktop
app is no longer needed.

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

The extension's SG rules are covered in `tests/tally-extension/e2e.test.mjs`.

**Not yet tried on SG's real Tally from the web page.** Do the first run on SG's PC
in this order:

1. Read everything.
2. Compare the learned pattern with the desktop app's.
3. Enter one credit bill and one cash memo.
4. Compare them in Tally line by line.
