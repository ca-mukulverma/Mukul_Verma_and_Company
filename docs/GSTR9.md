# GSTR 9 & 9C module: plan

Status: **planned, not built** (Dec 2026). This document is the brief for the
sessions that build the module. It records what was agreed with the partners
and what was learnt from the firm's own GSTR-9 working and the portal's
offline tools. Nothing here is built yet.

## Contents

1. [What it is for](#1-what-it-is-for)
2. [Decisions already taken](#2-decisions-already-taken)
3. [How it works for staff](#3-how-it-works-for-staff)
4. [Parties and jobs](#4-parties-and-jobs)
5. [Logins and safety](#5-logins-and-safety)
6. [Data: months, files and where they come from](#6-data-months-files-and-where-they-come-from)
7. [The working](#7-the-working)
8. [GSTR-9 screen (portal layout)](#8-gstr-9-screen-portal-layout)
9. [GSTR-9C screen](#9-gstr-9c-screen)
10. [Excel output](#10-excel-output)
11. [Statuses, locking and filing](#11-statuses-locking-and-filing)
12. [Billing](#12-billing)
13. [Later: portal JSON in and out](#13-later-portal-json-in-and-out)
14. [Data the app keeps](#14-data-the-app-keeps)
15. [Database cost](#15-database-cost)
16. [Build stages](#16-build-stages)
17. [Risks and open questions](#17-risks-and-open-questions)
18. [Reference material](#18-reference-material)

---

## 1. What it is for

The annual return (GSTR-9) and the reconciliation statement (GSTR-9C) are
prepared once a year, for regular clients and for parties who come to the firm
only for this work. Today staff fill an Excel working by hand
(*GSTR-9 Working Format*, see §18) from the monthly returns and the books,
then type the result into the portal.

The module:

- keeps a list of **GSTR-9 jobs** (one party, one GSTIN, one financial year);
- takes the monthly returns **already saved** for regular clients, and
  downloads the missing ones (and everything for outside parties) with the
  **existing GST portal extension**;
- builds the firm's working automatically from those files, with the books
  figures typed in;
- shows GSTR-9 and GSTR-9C **in the portal's own table layout**, so staff can
  type them into the portal, and gives the same as **Excel**;
- raises **one MVC bill per GSTIN** once everything is filed.

First year: **FY 2025-26** (GSTR-9 / 9C due 31 Dec 2026).

## 2. Decisions already taken

| Topic | Decision |
|---|---|
| Outside parties | Kept in the module's own party list, **not** in Clients (no compliance, reminders, Tally sync or client lists). A party can be converted to a regular client later |
| Regular clients | Picked from the existing client list; their details, logins and saved returns are used |
| Below ₹2 crore | GSTR-9 is optional there; the firm adds such a party **only when it is filing**, so every job is a filing job |
| GSTR-9C | **Compulsory above ₹5 crore** aggregate turnover (PAN-wide); **optional** at or below, chosen per job |
| Financial year | FY 2025-26 only for now |
| Access | Everyone (all staff) |
| Downloads | GSTR-1, 1A, 2B and 3B (JSON and PDF) through the **existing** extension set-up; anything else uploaded by hand for now, automated later |
| Books figures | **Typed** on screen |
| GSTR-9C figures | **Filled** from the books and the GSTR-9 of the working; adjustments and reasons typed (§9) |
| HSN (table 17) | Starts from the GSTR-1 HSN summary, corrected on screen |
| Output | On-screen **portal layout** + **Excel** in the firm's working format, with portal-layout sheets added |
| Portal auto-filled column | **Later**, from the portal's GSTR-9 JSON (§13) |
| Upload JSON (9 and 9C) | **Later** (§13) |
| Billing | Normal billing cycle, company **MVC**, **one bill per GSTIN**, raised **when everything is filed** (GSTR-9, and 9C if being filed) |

## 3. How it works for staff

1. **GSTR 9 & 9C** (own menu item) → list of jobs for FY 2025-26 with party,
   GSTIN, turnover, 9C (compulsory / optional filing / optional not filing),
   status, assigned to, and what is missing.
2. **New job** → *Regular client* (search the client list) or *Outside party*
   (short form, §4). One job per GSTIN.
3. The job page shows **nine steps** in order across the top, each a tab (or
   tabs), ticked by itself from the working; the first step not done is
   marked amber:
   1. **Returns & files**: the month grid (April 2025 to October 2026) of
      GSTR-1, 1A, 3B and 2B, downloaded with the extension or uploaded, and
      the year's files (system-computed GSTR-9, Table 8A, last year's GSTR-9).
   2. **Next year**: the year's items shown in next year's returns (tables
      10 to 14, 8C).
   3. **Rate-wise & HSN**: rate-wise sales and the HSN summary (tables 17, 18).
   4. **Books**: read from Tally (or typed, §7.3).
   5. **Differences**: month-wise differences, and the books against the
      returns bill by bill (Books from Tally tab).
   6. **GSTR-9**: tables 4 to 18 in the portal's layout; the checks.
   7. **Summary & final**: the GSTR 9 summary with a comment against each
      difference, *Mark final*, HSN by Claude and Claude's final review.
   8. **GSTR-9C** (§9): is it needed (the firm's turnover), its tables, the
      reasons, *Mark GSTR-9C final*, its PDF.
   9. **Filing**: ARN, dates, bill.
4. **Everything is read by itself** (§6.7): staff never press a read button
   for a single return. **Read everything again** at the top reads all of
   it once more, in one go.
5. Downloads at any time: **Excel** (the summary linked by formulas, with
   bill-wise sheets, §10), **Summary PDF** (with the comments),
   **GSTR-9 PDF** and **GSTR-9C PDF** (the forms, to type on the portal from).
6. Order: **GSTR-9 final → GSTR-9C final → file both on the portal**, GSTR-9
   first. Then mark **GSTR-9 filed** (ARN, date) and **GSTR-9C filed** (ARN, date). When
   everything due is filed, the draft bill is raised automatically.

## 4. Parties and jobs

### 4.1 Outside party

Fields: legal name, trade name, **GSTIN** (checked with the existing
`lib/client-gstin.ts` rules; state taken from it), **PAN** (from the GSTIN),
address (for the bill), contact person, phone, email, **referred by**
(an existing Connector, or none), **Tally ledger name** (optional; defaults to
the name), GST portal **username and password** (§5).

- **Same GSTIN as a regular client:** the form says so and offers to use the
  client instead. A GSTIN is in the party list at most once.
- **Several GSTINs of one PAN:** each GSTIN is its own party and its own job
  and bill. The PAN links them for the turnover rule (§4.3).
- **Next year:** the party stays; a new job is made for the new year with its
  details and login already there.
- **Convert to regular client:** creates the Client (details and login copied)
  and moves the party's jobs and files to it. Only when the firm takes the
  party on for monthly work.

### 4.2 Regular client

Picked from Clients. Nothing is copied: the job points at the client, its
GST login is the client's Credential (the same rule the extension uses), and
its monthly files are the client's `ComplianceDocument`s. Another-state
registrations (`Client.parentClientId`) are separate GSTINs, so separate jobs.

### 4.3 Turnover and 9C

- **Aggregate turnover** for the 9C limit is PAN-wide: all GSTINs of the PAN.
  The GSTR-9C tab lists every GSTIN of the PAN found here (jobs, clients,
  outside parties; `src/lib/gstr9-pan.ts`) with its turnover: 5N + 10 - 11 of
  its GSTR-9, or worked out from its saved returns when no GSTR-9 is started.
  GSTINs with returns missing are said to be short. *Use this total* confirms
  it; nothing confirmed yet and the total above ₹5 crore, it is kept by
  itself. A GSTIN not with us is not in the list: then the full figure is
  typed on the Filing tab.
- The confirmed figure is kept on the firm's other GSTINs of the year too
  (not those billed), with their 9C setting; each job's history says so.
- **9C setting** on the job:
  - above ₹5 crore: **Compulsory** (set automatically, cannot be switched off);
  - otherwise **Optional: filing** or **Optional: not filing** (staff choose;
    default *not filing*).
- The offline tool also asks for the **AATO of the previous year**; the job
  keeps it (typed, or from last year's job when there is one).

## 5. Logins and safety

1. **Encrypt passwords first.** `Credential.password` is stored in plain text
   today (listed as a follow-up in
   [GST_PORTAL_EXTENSION_PLAN.md](GST_PORTAL_EXTENSION_PLAN.md) §11). Before any
   outside party's password is saved, encrypt all saved passwords at rest
   (AES-GCM with a key from the environment, existing rows migrated once). The
   module's party passwords use the same code.
2. **Everyone has access**, so every *Show password* and every portal login
   started from the module is written to the activity log (who, which party,
   when).
3. **After filing:** an option on the job, *Remove the GST password when
   filed* (default on for outside parties). The username stays.
4. **Portal safety rules** are the extension's existing ones: a person always
   types the captcha and OTP; the extension never files, submits, resets or
   signs. For the GSTR-9 page (when it is automated, §13) the never-click list
   gets **Compute Liabilities, Proceed to File, File GSTR-9 / 9C, Save, Reset,
   Initiate filing, DSC / EVC**.
5. The firm's DSC signing tool (`wsweb.html`, emSigner) is not used by the app.

## 6. Data: months, files and where they come from

### 6.1 Months

**April 2025 to October 2026.** The year itself plus the "specified period"
of the next year, which ends on **30 November 2026** for FY 2025-26: items of
FY 2025-26 declared in returns filed up to then go into tables **8C, 10, 11,
12, 13 and 14**. October 2026's GSTR-3B (due 20 Nov) is the last return that
counts; November 2026's is not needed. Quarterly (QRMP) filers have quarter
returns; the grid shows them on the quarter's last month, as Compliance does.

### 6.2 Files per month

| File | Used for | Source |
|---|---|---|
| GSTR-1 JSON | Sales (B2B, B2CL, B2CS, exports, SEZ, exempt), CDNR/CDNUR, amendments, advances, HSN | Existing extension download |
| GSTR-1 PDF | Check figures; fallback when JSON is not there | Existing extension download |
| GSTR-1A PDF | Amendments through 1A | Existing extension download |
| IMS outward file (GSTR-1A) | The 1A's B2B documents one by one: read into the GSTR-9 register after their month's GSTR-1 (rate from tax ÷ value); the rest of the 1A PDF (B2C, exempt) goes at the 1A rate chosen | Uploaded (Upload files) |
| GSTR-1A JSON | Same, in detail | **Upload** (not in the extension yet) |
| GSTR-3B PDF | Output, RCM, ITC (4A), reversals (4B), tax paid (6.1), interest and late fee | Existing extension download |
| GSTR-3B JSON | Same, if wanted | **Upload** |
| GSTR-2B JSON | ITC available (8A cross-check), invoice lists | Existing extension download |
| GSTR-2B PDF / Excel | Reading only | **Upload** |

Whatever the existing download set-up supports (`FileCheck` kinds in
`src/lib/gst-read/working.ts`, states in `src/lib/gst-portal.ts`) is
downloaded; the rest are upload slots. When the extension learns a new file
later, the slot fills by itself.

### 6.3 Regular clients: use what is saved

The grid reads the client's `ComplianceDocument`s (by `gstMonth` and kind).
Missing files are downloaded the normal way and **saved into the client's
compliance periods** (the existing upload path), so the monthly record is
completed too. The GSTR-9 job does not copy them.

### 6.4 Outside parties: same extension, the module's storage

The extension is "the hands" and the app page "the brain" (extension plan §5),
so the extension needs **no change**: the module's page asks for the same
files with the party's login, and saves what comes back into the module's own
file table (§14) in R2, not into `ComplianceDocument`. The "missing / not
filed" logic is the same function, run against the module's files. For FY
2025-26 every month's due date has passed, so a file is either saved, missing
or *not filed / not available*.

### 6.5 Annual and other files (upload now, automate later)

**Upload files** (Returns tab, every job): any files, several at once, ZIPs
opened (each return file in them taken on its own). Each is read in the
browser for what it is (`src/components/gstr9/identify.ts`): a month's return
(GSTR-1 / IFF / 1A JSON or PDF, GSTR-3B PDF, GSTR-2B JSON) by its GSTIN and
month; the portal's GSTR-9 PDFs (system-computed; filed GSTR-9 / 9C, this
year's or last year's by its financial year); the Table 8A Excel. A file of
another GSTIN, or a month outside the year and April – October next year, is
refused with the reason. **Every file is checked for its GSTIN** by the server
too, whichever button it came by (`src/lib/gstin-check.ts`; see
[COMPLIANCE.md](COMPLIANCE.md)); a JSON of another GSTIN saved before this is
left out of the working, and named on the Rate-wise tab. A regular client's monthly returns go to its
Compliance documents (by GSTIN and period, as the GST download saves them);
everything else, and an outside party's returns, to the job. A GSTR-1 / 1A
JSON in parts keeps every part. Files it doesn't recognise go under the slots
below, with their kind.

A **nil GSTR-1** (its PDF shows nil, or the period is marked nil) has no JSON
on the portal: its month is not asked for, on the Returns tab, the checks or
the Rate-wise tab.

**Take the books from the returns** (Books tab): where the books match the
returns, one click fills them (every period, or the year's total when typed
for the year): sales, notes and exempt from GSTR-1 + 1A (earlier years'
invoices and amendments left out), ITC other than RCM (4A less 4B), ITC reversed (4B),
RCM output (3.1(d), taxable value and tax) and RCM input (4A(2) + 4A(3))
from GSTR-3B. The books typed before are replaced (asked first); the books
are marked as taken from the returns.

**Added to the books separately** (Books tab): a figure the books have beyond
what is typed or taken from the returns (a sale entered later, an expense's
ITC, RCM not in the return…) is added as its own line: period (or the year),
line (sales, notes, exempt, ITC, ITC reversed, RCM output, RCM input), the
amounts and the **reason, required**. The typed books are left as they are;
the additions come on top of them in the totals, the differences, the GSTR 9
summary (an "of which added to the books separately" line under the books'
figure, with the reasons) and the Excel (sheet *Added to books*). Additions of
the other way of typing (month by month / for the year) are kept but not
counted. Refilling the books from Tally asks whether to keep them.

**Books' ITC adjusted for 6A1 and 8C / 13** (Next year tab): books typed by
hand or taken from the returns hold the ITC as claimed in this year's
GSTR-3B. A tick on each list adjusts them: *take the ticked earlier years'
bills (6A1) out of the books' ITC* (in the month of this year's 2B), and
*add the ticked bills of this year claimed next year (8C / 13) to the books'
ITC* (in the month of the bill). The lines are worked out afresh from the
ticks (`autoBookAdds`, never saved), shown on the Books tab as *ITC adjusted*
on each period, in a banner and in the *added separately* list, each with
*Why?* listing the bills; they reach the differences, the GSTR 9 summary and
the Excel like any figure added to the books. Untick to undo.

Upload slots on the job, each optional:

- portal **GSTR-9 JSON** (Prepare Offline → Download) and system-computed
  **GSTR-9 PDF**;
- **Table 8A** Excel;
- **previous year's filed GSTR-9 and GSTR-9C** PDFs (FY 2024-25): kept for
  carry-forwards and for the this-year/last-year comparison (*Sheet1* of the
  working). For regular clients they are also saved to the client's Documents
  (yearly document, FY 2024);
- anything else (notices, the client's own working).

### 6.6 The year's GSTR-9 files from the portal

Returns tab → **From the GST portal: the year's GSTR-9 files**: this year's
system-computed GSTR-9 PDF and Table 8A file, and last year's GSTR-9 as
filed, ticked when not saved yet. They go through the same GST download
queue and login as the monthly returns (`R9_SYSTEM_PDF`, `R9_TABLE_8A`,
`R9_FILED_PDF` in `YEAR_PORTAL_FILES`, asked with the financial year's March
as their month) and are kept on the job under their kind (system PDF,
TABLE_8A, PREV_R9_PDF). Last year's comes only if the portal's GSTR-9 box
says Filed (else "Not filed on the portal"). A newer Table 8A than the one
read is read by itself in its place.

All three are **read by themselves**: on opening the GSTR-9, and when one is
saved (by the queue or uploaded, ZIP or Excel for 8A), each file not read yet
or saved after the last read is read in the browser and the working is saved
(unless there is unsaved typing: then it is only marked to save). A file of
another GSTIN, or with none in it, is **never used** (a warning says so). One
of another financial year is not used by itself; **Read everything again**
reads it and asks before using it.

The portal steps for these three are **not taught yet**: until the admin has
recorded them on the real portal (Chrome Recorder after login + a sanitised
HAR, as in stage 0 of docs/GST_PORTAL_EXTENSION_PLAN.md), each comes back as
"Download by hand" and is uploaded under Files for the year. The recipes
then go in `src/lib/gst-portal-settings.ts` (tile `GSTR9`); the extension
needs to learn an annual period (financial year only) and, inside the
GSTR-9 box only, the button that opens the GSTR-9 page, which today's
never-click list refuses.

### 6.7 Reading: by itself, and Read everything again

On opening a GSTR-9, and whenever a file is saved (download queue or
upload), the page reads in the browser (`readEverything` in the job page,
`src/components/gstr9/read-all.ts`):

1. every **return file** of the year and of April – October next year
   (GSTR-1 / 1A / 3B PDFs and JSONs, 2B JSONs; `returnFiles` in
   `gstr9-server.ts`) not read yet, or a GSTR-3B PDF read before tax paid
   (6.1) was read: figures, tax paid through ITC and cash, interest and late
   fee. A regular client's files are kept through the client's documents
   (as on the GST working); an outside party's through
   `POST /api/gstr9/jobs/[id]/reads`;
2. the **JSONs invoice by invoice** (§7.5) when none is read or a JSON was
   saved after the last read;
3. the portal's **GSTR-9 PDFs and Table 8A file** (§6.6), then the working is
   saved. A GSTR-9 PDF of another year (by the year in it, else by the portal's
   file name) is never used: last year's PDF read as this year's
   system-computed one gave last year's 6A. One read before this check is left
   out when the working opens, and the right file is read in its place; without
   one, 6A is the GSTR-3Bs' 4A.

**Read everything again** (top of the page) does all three for every file,
whether read before or not. There is no read button per return or per tab.

## 7. The working

The page follows the firm's Excel working sheet for sheet, so it looks
familiar and the Excel output (§10) matches it. Like the GSTR-1 workbench and
the GST tools, the calculation runs in the browser; the job keeps the typed
input and the final summary.

### 7.1 Sheets filled from the returns

| Working sheet | Filled from |
|---|---|
| GSTR 1 SALES / GSTR 1A SALES | GSTR-1 / 1A JSON (PDF as fallback): month-wise B2B, B2C, tax-free/exempt; rate-wise with *as per calculation* vs *difference* tax check |
| GSTR 1 CDNR / GSTR 1A CDNR | Credit and debit notes, same layout |
| Amendment 1 & 1A previous year | Amendments made in Apr 2025 – Mar 2026 to FY 2024-25 supplies |
| Amendment 1 & 1A current year | Amendments made in Apr – Oct 2026 to FY 2025-26 supplies (tables 10 / 11) |
| GSTR 3B | Output, RCM, ITC, reversals, late fee and interest, challans; ITC ledger working (opening and closing balance and DRC-03 are typed) |
| LOB: ITC taken in next year | Bills of FY 2025-26 whose ITC was claimed in Apr – Oct 2026 (8C / 13). Regular clients: from the GST chain's purchase bills (`PurchaseBill`, *deferred* and reclaimed, [GST_CHAIN.md](GST_CHAIN.md)); otherwise from 2B JSON + typed |
| LOB: ITC taken of previous year | Bills of FY 2024-25 claimed in FY 2025-26 (6A1). Same sources |
| RATE WISE DETAILS OF SALES | GSTR-1 & 1A by rate vs books by rate vs HSN (portal) by rate; net adjustment to make in HSN |
| HSN CODE SHEET | GSTR-1 table 12 (HSN), merged across months; error check, corrected tax (§8, table 17) |

### 7.2 Calculated sheets

- **DIFF. SALES & CDNR SEPARATE**: GSTR-1 (+1A) vs books, sales and CDNR.
- **DIFFERENCE SALES total**: GSTR-1 vs 3B (with amendments), GSTR-1 vs books,
  GSTR-3B vs books.
- **DIFFERENCE ITC**: GSTR-3B vs books (ITC other than RCM), with previous
  year's ITC taken this year and this year's ITC taken next year, to the net
  difference.
- **RCM, output and input apart, everywhere** (returns, books, differences,
  GSTR 9 summary, Excel): *RCM output* is the liability on reverse charge,
  with its **taxable value** (GSTR-3B 3.1(d), GSTR-9 4G, the books' RCM
  payable); *RCM input* is the ITC taken on it, tax only (GSTR-3B 4A(2) +
  4A(3), GSTR-9 6C + 6D + 6F, the books' input tax debited in the RCM
  entry). RCM input is kept out of the ITC other than RCM. Books saved before
  the split keep their RCM as RCM output.
- **GSTR 9 BASE WORKING**: adjusted output and input (3B ± previous-year
  adjustments) vs books; the input part also shows 6B by inputs, capital
  goods and input services, their total (= 8B) and the difference 6B – books.
- **GSTR 9 SUMMARY / GSTR 9C SUMMARY**: replaced by the full portal-layout
  screens (§8, §9); the Excel keeps the firm's summary sheets as well.

Positive / negative meaning is shown on each difference, as in the working
("positive difference means sales larger in GSTR-1").

**8A against the year's 2Bs.** The Differences tab adds up the twelve monthly
GSTR-2Bs; 8A goes by the bill's date (April to October next year's 2Bs). The
summary goes from one to the other (`bridge2b`): less last year's bills in this
year's 2B, add this year's bills in next year's 2B, and what is left (imports,
ISD, amended bills…). "Bills" or "Why?" lists them with their tick on the Next
year tab, and says what 8D would be with all of them ticked.

**Last year's 8C** is read from the start of its (wrapped) label. Where 8D's
figure was read in its place it is put right as 8A – 8B – 8D, also in a working
already saved. Table 13 not read: the check on 6A1 goes by 8C.

**Red or green** (`lib/gstr9-tone.ts`), from the department's eye, on every
difference of ₹1 or more (screens, *How this figure comes up*, Summary PDF and
Excel):

| Difference | Green | Red |
|---|---|---|
| GSTR-3B against GSTR-1 | 3B has more | 3B has less |
| GSTR-1 / 3B / GSTR-9 sales against the books, bills too | More declared | Less declared |
| ITC in 3B / GSTR-9 against the 2B or books; books' bills against the 2B | Less taken | More taken |
| ITC reversed | More reversed | Less reversed |
| RCM liability; RCM tax paid against its ITC | More paid | Less paid |
| 8D | Positive (2B ITC not taken) | Negative |
| Tax at rate – charged | More charged | Short |
| GSTR-9C 5R, 7G, 9R (GSTR-9 – books) | More declared / paid | Less |
| GSTR-9C 12F, 14T (GSTR-9 – books) | Less ITC | More ITC |
| Our GSTR-9 row against the portal's (tables 4, 6, 7) | More tax, less ITC | Otherwise |

Head by head, so one line can have both. Red either way, as the two should
agree: HSN against GSTR-1, GSTR-1A's zip against its PDF, last year's GSTR-9
10 – 11 against this year's GSTR-1, and the portal's other rows (5, 8, 9
onwards).

### 7.3 Books (typed)

Month-wise (default) or **once for the year** (a toggle on the Books tab; it
asks before switching), in the working's layout (*BOOKS - SALES*,
*BOOKS - CDNR*, *BOOKS ITC*):

- sales and CDNR: B2B, B2C, tax-free/exempt, by rate (taxable value, IGST,
  CGST, SGST);
- ITC: purchases, expenses, capital goods, RCM, tax-free purchases.

Typing helps: SGST copies CGST unless changed; paste a block straight from
Excel (rows × columns) into the grid; totals and the tax-at-rate check show as
you type.

**Books by rate** (needed for 9C table 9): per month (or for the year) either
tick **Same as GSTR-1** (not the default: only where the turnover fully
matches, to save typing twice; a check warns if the totals then differ) or
type the rates (start from GSTR-1's and change). Filled from Tally (§7.5)
they come in by rate already.

### 7.4 Tax rates

FY 2025-26 straddles the rate change of **22 September 2025** (new **40%**
rate). The working's blocks (5%, 12%, 18%, 28%, 3%) are not enough. Rates used
everywhere (rate-wise, HSN, 9C table 9 / 11, Part V) are the 9C tool's list:
**5%, 6%, 12%, 18%, 28%, 40%, 3%, 0.25%, 0.10%, Others**, each with an RCM
line where the form has one. A rate block with no figures is hidden.

### 7.5 Books from Tally, rate-wise, HSN and next year

**The JSONs read** (by itself when none has been read or a JSON was saved
after the last read, and by Read everything again, §6.7): the server reads every
stored GSTR-1 / 1A / 2B JSON of the year and of the next year up to the
October return (`src/lib/gstr9-detail-server.ts`, `src/lib/gst-read/detail.ts`)
into a register of documents: a later return or amendment replaces the
earlier one. Kept on the job (`Gstr9Job.detail`; the documents themselves in
storage, `gstr9/{job}/detail-docs.json.gz`). From it:

- **Rate-wise** GSTR-1 as filed in the year and as corrected up to October;
  books by rate beside it; tax-at-rate check; differences of ₹10 or less are
  round off.
- **Table 17 (HSN)** from GSTR-1's table 12, corrected by staff (adjust to
  the books' rate figures, add a line, reset); checks: 6 digits above ₹5 crore
  AATO else 4, UQC, tax at rate, CGST = SGST. Copy as TSV for the offline tool.
- **9C table 9** by rate from the books is on the GSTR-9C tab (§9).
- **Next year** tab: tables 10 / 11 from the changes in Apr–Oct GSTR-1;
  2B documents of the year in next year's 2B, ticked when claimed (8C / 13);
  earlier years' documents in this year's 2B, ticked (6A1); later-dated
  documents listed. Missing Apr–Oct files are shown with a download (2B
  and GSTR-1 JSON, a party's too: collected with the party's login).

**Books from Tally** tab (`src/lib/gstr9-books.ts`, `src/components/gstr9/tally-*.tsx`):

1. **Read a Tally company**: on the PC where TallyPrime has it open, with the
   Tally extension **1.4.0** or later (masters, then vouchers month by month;
   can be stopped), or an XML exported by hand (Day Book + All Masters).
   Saved as one file on the job (kind *Books from Tally*). One line per Tally
   company: several Tallys for one GSTIN are several lines; a company with
   several GSTINs takes *only this GSTIN's* vouchers or chosen voucher types.
   Reading again replaces the company's file and keeps its mapping.
2. **Mapping** (per company): what each ledger is for GST (sales by rate,
   export, exempt / nil / non-GST, output CGST / SGST / IGST / cess with the
   whole GST rate if kept rate-wise, input tax, RCM, purchases of goods /
   services, capital goods, blocked 17(5), branch transfer, not for GST).
   Claude proposes it without an API: **download the file for Claude**, give
   it to Claude with the **prompt** shown, bring back Claude's
   `mapping.json` (upload or paste); staff check and change it, then save.
   No fixed rules. The client's name goes in the file for Claude only.
   **One tax ledger for both sides** (e.g. a single *CGST A/c* credited on
   sales and debited on purchases): mapped *CGST (output and ITC)*
   (`gst_cgst`, likewise IGST / SGST / cess). Voucher by voucher it is output
   tax on the sales side and ITC on the purchase side. The side: a sales
   ledger in the voucher makes it sales; else a purchase, expense, capital
   goods or blocked ledger makes it purchase; else the party (the voucher's
   party, or the one debtor / creditor in a journal's lines) under Sundry
   Debtors is sales and under Sundry Creditors is purchase (a supplier's
   credit note for a discount, a debit note to a customer for interest);
   else the voucher type (Sales / Credit Note sales, Purchase / Debit Note
   purchase). Sales returns reduce output tax as notes; purchase returns and
   suppliers' credit notes reduce ITC (in any note or invoice type: not shown
   as *ITC reversed by journal*, which is for journals). A payment from the
   bank is left out as a set-off as before. Mapped as output tax only, each
   purchase's tax would cut the output tax (negative output) and lose the ITC.
   So the file for Claude gives each tax ledger's debits and credits on
   sales-side and purchase-side vouchers (`bySide`); Claude's answer that maps
   such a ledger one way only is corrected on reading (with a warning); and a
   saved mapping like that is shown in red on the Books from Tally tab and in
   the mapping, with a one-click fix, and asked about before filling.
   **Scheme, discount and credit note ledgers with GST in some entries only**
   (*Credit Note Scheme*, *RTS Qtr-1*, coupons, rate difference): mapped
   *Scheme / discount / credit note (GST entry by entry)* (`sales_if_gst`).
   A voucher with output tax takes them in its taxable value; without, they
   are a financial credit note, in no figure, listed in the *Review* panel
   (staff can take one). Where a voucher has both kinds of lines, the lines
   that agree with the tax are taken; where one line covers both, the value
   its tax is on (flagged). Ledgers that need it but are mapped as sales or
   not for GST are found from the vouchers (`partGstLedgers`), shown in red
   with a one-click fix, asked about before filling, and corrected on reading
   Claude's answer.
   **CGST and SGST in one ledger** (*GST 12% OUTPUT*, *GST 12% INPUT* with the
   whole 12%): mapped *CGST + SGST (one ledger)* (`out_local`, `in_local`,
   `gst_local` when it is also for output tax and ITC both, `rcm_local`). Each
   entry is halved between CGST and SGST; an odd paisa does not pile up on one
   of them. Mapped as CGST alone, all the tax would show as CGST with no SGST.
   A ledger mapped so, whose name is for neither head and whose vouchers have
   no ledger for the other half, is shown in red with a button that maps it
   right; Claude's answer is corrected on reading (with a warning).
3. **Worked out**: month by month (sales, notes, exempt, ITC, RCM output,
   RCM input), by rate,
   ITC by type (6B; capital goods and input services of bills found in the
   year's GSTR-2B go to 6B, the balance is inputs), HSN from stock items where stock is kept; unmapped
   ledgers and vouchers to look at (tax matching no rate, tax with no sale,
   ITC on blocked items). Each month, and the year, opens to its bills with
   **sales, credit / debit notes and purchases apart** (purchases: ITC and RCM; set-offs and entries
   in no figure on a third list), totals by line, and a **search** (bill or
   voucher number, party, GSTIN, amount, date, ledger, item, narration; every
   word must match); each voucher opens to its ledger lines with their mapping. The rate per voucher comes from the
   sales ledger's rate, else from rate-wise tax ledgers, else from tax ÷ value.
4. **Fill the Books tab with these** (asks before replacing typed books):
   the months and their rates; the Books tab says it was filled from Tally.
   Not possible until every company's file is loaded, or the books would be a
   part only. The working keeps the figures as filled: when a company is
   read, mapped, added or removed, or an entry decided, after that
   (`booksWaiting`), the Differences, Summary and 9C tabs say in red which
   companies are missing, with **Update the books now** (fills, asks what fill
   asks, and comes back). The Books from Tally tab also compares the figures
   themselves (`booksDiffer`), so a change in how the app takes an entry shows.
5. **Match** invoice by invoice: B2B sales and notes with GSTR-1 as
   corrected (party GSTIN + number); ITC with the year's 2B (supplier GSTIN +
   bill number). Each difference gets a reason, a note, the person it is
   given to and done; kept with the working.

6. **Journals and other vouchers touching GST ledgers** are all taken, not
   only sales, purchases and notes. A credit to input tax outside a purchase
   or debit note (for example the journal reversing ITC) reduces the books'
   ITC and is shown as *ITC reversed by journal*, compared with GSTR-3B 4B
   and table 7. **A journal with GST is taken
   only where it shows what the tax is on**: at least half of it against a
   supplier or customer, a sales, purchase or expense ledger, or a ledger under
   the income, expense or fixed asset groups (`taxExplained`). Against anything
   else (*GST Matching to Portal*, duties and taxes, suspense), output tax, ITC
   or a reversal is often an old balance or set-off being closed: it is
   **held**, in no figure, listed under *GST journals to confirm (not taken)*,
   until staff take it or leave it out; filling the Books tab asks first.
   **RCM through a clearing ledger** (*GST Payable on RCM* debited to the
   ordinary output tax ledgers, then credited to the input tax ledgers): never
   output tax on sales or ITC on purchases. Where the RCM ledgers have the RCM
   too, it is left out as booked twice; otherwise it is taken as RCM output and
   RCM input. The liability and the ITC are judged apart, for the company's
   year. Listed under *RCM through the ordinary tax ledgers*, where staff can
   take one as RCM or as the ledgers say.
   A sale, credit or debit note passed as a journal is taken as
   one. In a voucher with RCM payable, the RCM payable is *RCM output*, its
   taxable value the voucher's purchase / expense lines (else worked out from
   the RCM ledger's rate, else flagged), and the input tax debited in it is
   *RCM input* (ITC on RCM), not ITC on purchases or 6B. A set-off or
   tax payment (GST ledgers only, against each other or bank) is left out.
   The *Review* panel lists the journals, the set-offs left out and the
   decisions; staff can take, leave or retake a voucher as a sale or a note.
   **Purchase returns entered in sales ledgers**: a debit or credit note that
   debits a supplier (under Sundry Creditors) and credits a sales ledger and
   output tax is taken as a purchase return: ITC down, output tax and *Credit
   less debit notes* untouched. It is flagged and listed in the *Review* panel,
   where staff can take it as the ledgers say. So is a note to a party under
   Sundry Debtors when it says it is a purchase return (voucher type, number,
   reference, narration or the ledger credited: *PUR RETURN/GWL/1*).
   **Output tax increased by a journal**: a journal that debits a scheme or
   sales ledger and credits output tax at the rate on it (Dr *Credit Note
   Scheme* 11,000, Cr party 9,020, Cr CGST 990, Cr SGST 990) is not a credit
   note. It is taken as a supply of 11,000 with output tax of 1,980, flagged, and
   listed with the journals. The reverse entry reduces both. Taken as a credit /
   debit note by staff, it goes as the ledgers say.
   **Credit notes not given in GST** (a scheme, coupon, RTS or rate-difference
   note entered in Tally with CGST and SGST, but not in the returns): in the
   opened period or year, under *Credit / debit notes*, tick them and *Keep out
   of GST* (`leaveOut`, the same decision as *Leave out*). They are in no
   figure, value or tax: neither taken off sales nor added. They are never told
   from the ledger, as other notes on the same ledger may be in GSTR-1. They are
   then under *Not in the figures*, where they can be taken back.
   **A sale not for GST** is kept out the same way, under *Sales*, after a
   confirmation: a journal that increases the output tax (Dr *Credit Note
   Scheme*, Cr party and output tax) is listed there. Its value and its tax both
   go. Mapping its ledger *not for GST* instead takes out the value only (the
   tax is on the tax ledgers), and does so for every entry on that ledger. A
   voucher with ITC or RCM too can't be ticked there.
   **Vouchers Tally does not post to the ledgers** (delivery and receipt notes,
   rejections, stock journals, orders, memorandum, reversing journals) are left
   out even when they carry a sales ledger and tax, as a delivery note to a
   branch does; they are counted and listed with the set-offs, where staff can
   take one.
7. **CGST / SGST / IGST corrections**: where the books charge CGST + SGST on
   an inter-state supply (place of supply from the party's GSTIN, else the
   voucher's state), IGST within the state, or unequal CGST and SGST, a
   correction is suggested. Staff accept it (or edit it) or keep the entry;
   only accepted corrections go into the books working. On a purchase only the
   supplier's GSTIN tells the state (Tally's place of supply there is the
   buyer's own), so IGST on a bank's charges is left alone. The sale and the
   ITC of one voucher are corrected apart (`VoucherReview.sides`). **ITC
   reversed or reduced** (a journal or note crediting input tax) is asked about
   only when CGST and SGST are not equal, as when it is posted to CGST alone:
   half goes to each, the total stays. **Tax posted
   to the wrong side's ledger** (SGST of a purchase in Output SGST, CGST of a
   sale in Input CGST) is one suggestion that takes all the voucher's tax to
   its own side (`VoucherReview.move`). A correction accepted before these
   rules (`fix`) is still used where the voucher has tax on one side; where it
   was wrong it is dropped, flagged and asked again. The books show the
   three heads separately everywhere (summary, by rate, ITC type, vouchers,
   matching), as do the returns.

8. **One Tally company for several GSTINs** (`src/lib/gstr9-states.ts`). Each
   GSTIN has its own GSTR-9, so its books take only its own vouchers:
   - registrations kept in Tally: *Only this GSTIN's* (the voucher's GSTIN);
   - one registration in Tally and the states kept apart by ledgers
     (*OUTPUT CGST@9%*, *… GJ*, *… (U.P)*): **By state ledgers**. Each GST,
     sales and purchase ledger is given a state, or *used by several states*
     (suggested from its name, its groups and the tax it is posted with; staff
     check and save). The **tax ledgers decide** a voucher; without tax, its
     sales or purchase ledger. Ledgers of two states in one voucher: it goes
     with its tax and is listed for staff to give to a state. A ledger with no
     state is said so and never guessed.
     Ledgers with **no state in their name** are suggested as Madhya Pradesh's
     when the firm is registered there, whichever GSTIN's GSTR-9 is open; else
     as those of the GSTIN on most vouchers. Changing that state in the split
     moves them at once, except ledgers staff changed by hand.
   - **One mapping for all the states**: the ledgers of every state are mapped by
     what they are (the prompt says so); the split keeps them apart. A mapping
     made for one GSTIN with the others' ledgers *not for GST* leaves the others'
     books empty: such tax and sales ledgers of this GSTIN are shown in red
     (`ignoredLedgers`), with a one-click mapping as the same ledger of another
     state, else by name. An answer of Claude made for another GSTIN is warned of.
   - A company with other states' tax ledgers taken whole is shown in red,
     asked about before filling, and never filled by itself.
   - **One read for the firm**: *Use it here too* takes the file, mapping and
     split already on another GSTIN of the PAN (books route, `take`). A change
     of the split goes to every GSTIN of the firm that splits that company
     (not those billed), so a voucher is in one GSTIN only. A company read from
     Tally again (or removed and read) takes the split the firm's other
     GSTR-9s have for it (`firmSplit`), never all the vouchers.
   - **Branches**: supplies to parties of the firm's own PAN, or listed as
     branches in the split, are supplies of the GSTIN (GSTR-1, GSTR-9) but not
     turnover of the firm. Their total goes with the books when filled
     (`booksSource.branch`) for the firm's statement (§9).

### 7.6 Quarterly returns, portal PDFs, previous year and GSTR-1A

- **Quarterly** (QRMP) periods are shown as one row per quarter
  (books, rates, returns); a quarter's books are kept on its first month. No
  missing-GSTR-1 check for the first two months of a quarter; next year's
  quarterly returns needed are June and September only.
- **GSTR-9 PDFs** (GSTR-9 screen): the *system computed* GSTR-9 PDF is read
  row by row (`src/lib/gst-read/gstr9.ts`); 6A and 8A take its figures (else
  3B / 2B); the portal's figure is shown under each row. Rows not read can
  be typed. **Last year's GSTR-9** PDF gives tables 10, 11, 12, 13 (and 8C):
  last year's table 13 is this year's 6A1 unless ticked from the 2B; tables
  10–11 and 12 go into the GSTR 9 WORKING and are checked.
- **GSTR-1A** is read from its PDF into tables 4 / 5. **Rate-wise it is
  worked month by month**, for each month a 1A was filed, B2B and B2C apart
  (`oneAPeriods`, `state.oneAMonths`):
  - **B2B** comes from the portal's 1A zip or its Excel (IMS outward file):
    new invoices, notes, and **amended invoices and notes** (9A / 9C: the
    change from what was filed before), by rate, **compared with the 1A PDF**;
    a difference is flagged in the checks and on the Rate-wise tab. A month's
    B2B can be typed by rate instead; it then replaces the zip's.
  - **B2C and the rest** (exempt, exports) are only in the PDF, without rates:
    typed by rate for the month, or all at one rate, against the PDF's figure.
  - A full 1A JSON has everything by rate: nothing to type.
  - Older workings: one rate for all of the 1A (`oneARate`) still applies to
    what is not typed; 1A typed for the whole year (`oneAByRate`) is used
    until staff press *Enter it month by month*.
  - An amended document whose original is in no GSTR-1 read has no known
    change: it is said so, and only the PDF has it.
  - The IMS Excel names the supplier only in its file name (or its ZIP's).

### 7.7 GSTR 9 WORKING, Claude's HSN and final review

- **Summary & final** tab (GSTR 9 summary): the familiar summary sheet for
  the final check: output tax (3B; GSTR-1 + 1A; less last year's 10–11, add
  next year's 10–11; against the books; turnover), input tax (6A less 4B,
  less 6A1, add back last year's 12, less 12, add 13; against the books;
  reversed by journal; 6B by inputs, capital goods and input services, its
  total, less 12, add 13 = **6B of the year**, against the books; 8A, 8D),
  RCM output (3.1(d) and 4G against the books, with the taxable value), RCM
  input (4A(2) + 4A(3) and 6C + 6D + 6F against the books; the input above is
  other than RCM) and tax paid (table 9, 14). Head by head. Each line knows what it is
  made of (`baseWorkingFull`: sources and terms), which the Excel turns into
  formulas. A **comment** box against every difference (amber while a
  difference has none) is kept with the working (`baseNotes`) and printed on
  the **Summary PDF** and in the Excel. Also an
  Excel sheet *GSTR 9 WORKING*, with *RATE WISE DETAILS OF SALES* and *HSN
  CODE SHEET*.
- **Final**: staff mark the working final (everything other than HSN).
  Only then **HSN by Claude** (Rate-wise & HSN tab): download the file
  (GSTR-1 HSN, books' HSN from stock items, the final rate-wise and GSTR-9
  figures), give it to Claude with the prompt, bring back `hsn.json`; it
  replaces table 17 with Claude's notes. HSN is adjusted nowhere else.
- **Claude's final review** (GSTR-9 screen, after HSN): one file with the
  company's whole working (returns by period, books, rates, HSN, every
  GSTR-9 row with what was changed, checks, differences, portal PDFs, next
  year, open matching differences); Claude's `review.json` lists the points
  (error / check / info) with the table, amount and action; each point gets
  a note, a person and done.


## 8. GSTR-9 screen (portal layout)

Every table and row of the current form (offline tool **v2.2**, read-me for
FY 2025-26), in the portal's order and numbering, with columns *Taxable value
/ Central tax / State tax / Integrated tax / Cess* as the form has them. Each
row shows **Our working**; a cell can be overridden (the override and who made
it are kept, and the cell is marked). Later a **Portal auto-filled** and a
**Difference** column are added (§13).

| Table | Rows | Our working comes from |
|---|---|---|
| 4 | A B2C, B B2B, C exports with tax, D SEZ with tax, E deemed exports, F advances, G RCM inward, **G1** e-commerce 9(5), H; I credit notes, J debit notes, K / L amendments (+/−), M, N | GSTR-1 / 1A (tables 4, 5, 6, 7, 9, 11) and GSTR-3B 3.1(d) |
| 5 | A exports without tax, B SEZ without tax, C RCM supplies, **C1** 9(5) by supplier, D exempt, E nil, F non-GST; H–K notes and amendments; L, M, N total turnover | GSTR-1 / 1A (tables 4B, 6, 8, 9, 14) |
| 6 | A (3B total), **A1** previous year's ITC, **A2** net; B inward (inputs / capital goods / input services), C RCM unregistered, D RCM registered, E imports of goods, F imports of services, G ISD, H reclaimed; I, J; K–M transition / ITC-01/02; N, O | GSTR-3B 4A; A1 from the previous year's bills ticked as claimed (else last year's GSTR-9 table 13); B inputs is 3B 4A(5) **less A1** (net of the previous year's ITC taken this year, so J stays nil), **less H**, less capital goods and input services. **H reclaimed**: ITC reversed in an earlier 3B (4B(2)) and taken back, as per 3B **4D(1)**; it is part of 4A(5), so it comes out of B, and the reversal stays in table 7. Where 4D(1) is nil (or not read yet) and a month's 4A is more than its 2B by exactly what an earlier month reversed, it is worked out and the checks say so. The Differences tab and the GSTR 9 summary show it on its own lines, and compare the reversal with the books net of it. 3Bs read before 4D(1) was are read again when the GSTR-9 is opened. **Capital goods and input services** come from the books (Tally): the ITC booked on capital-goods and input-services ledgers, **only bills found in the GSTR-2B of April to March of the year** (by GSTIN and bill number; not RCM, ISD or imports), filled when the books are filled. The **total of 6B is always the 3B's**; the books only split it. Guards: (1) capital goods + input services more than the 3B ITC less A1 are scaled down head by head to fit, inputs nil, with a check; (2) a bill of the year's 2B ticked *claimed in next year's 3B* (Books from Tally tab, bill-wise) leaves 6B and goes to **8C / 13** as one figure, no split. Bills booked but only in the 2B of **April – October next year** take the normal Next year route (ticked there, or from the same bill-wise list: 8C / 13), with a check while not ticked; bills in no 2B stay in inputs and are listed. Inputs is the balance |
| 7 | A rule 37, A1 37A, A2 38, B 39, C 42, D 43, E 17(5), F / G TRAN, H1 others; I, J | GSTR-3B 4B total **less the previous year's ITC reversed this year** (last year's GSTR-9 table 12); the split by rule is **typed** (checked against the 3B total) |
| 8 | A ITC as per GSTR-2B, B (= 6B), C ITC of the year taken next year (the Next year tab's ticks, plus capital goods / input services bills of the year's 2B ticked as claimed next year), D, E not availed, F ineligible, G IGST on imports, H, **H1** import ITC taken next year, I, J, K | A from the portal's **Table 8A file** (GSTR-9 → Table 8A → download; the ZIP or its Excel, uploaded under Files for the year and read on the GSTR-9 tab): the sum of its *Actual ITC amount considered for 8A* columns over B2B, B2BA, CDNR (credit notes taken off), CDNRA, ECO and ECOA, with the parts and the documents shown not available. Not read yet: the system-computed PDF's 8A, else worked out from the 2B JSONs read invoice by invoice: bills **dated in the year** in the 2Bs of **April of the year to October next year**, ITC available, table 3(I) only (B2B invoices and debit notes less credit notes, amendments taken; not RCM, ISD or imports). Before the JSONs are read: the system-computed PDF's 8A, else the year's 2B totals. A 2B month of that range not read is listed in the checks; C from *LOB: ITC taken in next year*; E / F typed (should explain D) |
| 9 | Integrated, Central, State, Cess, Interest, Late fee, Penalty, Other: payable, paid in cash, paid through ITC | **Payable: the tax of 4N**, head by head (4N and not 5N, which leaves out reverse charge and 9(5)). A checkbox on the table opens the payable boxes to type other figures; unticked, they are 4N's. No difference from the tax paid is shown. A GSTR-9 filed up to 29-12-2026 keeps GSTR-3B's payable, as filed (`filedWith3b`); every other one, marked final or not, has 4N's. **Paid**: GSTR-3B 6.1 read from each 3B PDF as the portal prints it now (ten cells a head: payable, negative-liability adjustment, **net payable**, ITC used by credit, cash, interest, late fee; names and long amounts wrap to the next line) or the older eight-cell layout: net payable, paid in cash, paid through ITC by the credit used (central, state / UT, integrated, cess); interest and late fee paid in cash; (B) reverse charge added. An all-nil 6.1 on a 3B with tax on it is not trusted (read again). 3Bs saved before 6.1 was read are read again from their PDFs when the GSTR-9 is opened (or with *Read everything again*). A 3B whose 6.1 can't be read counts its 3.1 as payable and is listed in the checks. Payable **net of the negative-liability ledger** (rule from FY 2024-25) |
| 10–13 | 10 supplies added (+), 11 reduced (−), 12 ITC reversed next year, 13 ITC availed next year | Amendments Apr – Oct 2026; 3B 4B / 4A of Apr – Oct 2026 for FY 2025-26 items |
| 14 | Differential tax and interest paid on 10 & 11 | Typed (payable calculated from 10 − 11) |
| 15 | Refunds and demands | Typed (optional) |
| 16 | Composition supplies, deemed supply (s. 143), goods on approval | 16A from 3B table 5; others typed |
| 17 | HSN outward: HSN, description, UQC, quantity, taxable value, concessional rate (Y/N), rate, taxes | GSTR-1 table 12 summed over the year, corrected as in the working's HSN sheet |
| 18 | HSN inward | Typed (optional) |

**GSTR-1A amendments go into 4A / 4B, not 4K / 4L**, as the portal does:
the 1A PDF's B2C amendments (9A to unregistered persons, table 10) are netted
into 4A, the rest (9A, 9C) into 4B (`oneAAmend`). 4K / 4L hold only the
amendments made through GSTR-1. A 1A PDF read before the B2C part was kept
counts in 4B, with a check to read it again.

**The portal's combined GSTR-1 + 1A PDF (`GSTR1and1A_…`) is not a GSTR-1A**: it
has the whole GSTR-1 in it, which would count the month twice. It is refused at
upload; one already saved (known by its name, or by repeating the month's
GSTR-1 B2B and B2C) is left out, with an error in the checks until the GSTR-1A
alone (`GSTR1A_…`) is uploaded.

**Tax heads are always shown IGST, CGST, SGST, cess** (screens, Excel and the
GSTR-9 PDF), though the portal's own PDF is read in its order.

**Amendments (4K / 4L) by the year of the document amended.** An amendment
belongs to the year of the invoice or note it amends. This year's go to 4K (+)
/ 4L (−), net by head; an earlier year's stay out of table 4, as the portal
fills it: they are that year's GSTR-9 tables 10 / 11. The GSTR-1 PDF gives only
a period's net differential (tables 9A, 9C, 10); the JSONs give each document
amended (B2BA, B2CLA, EXPA, CDNRA, CDNURA, B2CSA) with the original's date, and
its change where the original's return is read (always so for this year's). So
4K / 4L take this year's change, and the earlier years' change is the PDF less
that (`amendSplit`). The GSTR-1 vs 3B working still takes every amendment: the
tax on an earlier year's invoice is paid through this year's 3B, so table 9 is
more than table 4 by it; the checks name the invoices and the amount, and the
GSTR 9 summary shows it under GSTR-1. Without the month's PDF this year's
change comes from the JSONs and the earlier years' isn't known (a check asks
for the PDF); without a JSON the period isn't split (all in 4K / 4L, with a
check). A detail read before this was kept needs "Read everything again". Against the books
(Differences tab and the GSTR 9 working) GSTR-1 and GSTR-3B are taken less the
earlier years' entries, as those are not in this year's books; GSTR-1 vs
GSTR-3B stays as filed.

**Earlier years' invoices declared late.** An earlier year's invoice can also be
declared for the first time in this year's GSTR-1, in the ordinary tables
(B2B, CDNR…) and not as an amendment. The JSONs show it by the document's date.
It is treated as the amendments are: out of tables 4 / 5 and of the comparison
with the books, on its own line (`earlierItems`, `g1_prev_late`,
`oPrevLate`). It needs the month's GSTR-1 JSON.

**Taking them out, or not.** The Differences and Next year tabs list these
entries by month and kind with their documents, ticked: taken out. Staff untick
one only when this year's books hold it; it then stays in GSTR-1 and in table 4,
with who did it and when (`WorkingState.earlierKeep`).

**Last year's tables 10 / 11 with no trace in the returns.** Last year's sales
can be in this year's GSTR-1 with nothing to show it: in B2C small, or in a bill
with this year's date. Only last year's GSTR-9 tells of them. Table 10 less 11
as filed, less the entries found above (`EarlierItems.rest`), is **reduced by
default** from GSTR-1 and GSTR-3B in the year's differences with the books, from
the GSTR 9 working and from table 4A (4B where B2C is smaller; 5D if it has no
tax; no row if none can hold it, with a check). Table 11 more than 10 adds back.
Its month is not known, so monthly differences are not changed. Staff untick it
on the Differences or Next year tab (or under "Why?") when this year's books
have those sales; who and when is kept (`WorkingState.prevKeep`). Only the rest
is reduced, so nothing is taken out twice; where some entries are found, last
year's 10 – 11 as filed is also compared with them.

**How a figure comes up** (`src/lib/gstr9-why.ts`, `src/components/gstr9/why.tsx`):
on the Differences tab an underlined figure, or "Why?" beside a line (also in the
GSTR 9 working), shows the figure it starts from, what is taken off or added,
the result, and the invoices behind it. It says so when the books seem to hold
an earlier year's entry already.

**The bills behind a sales figure** (`src/lib/gstr9-bills.ts`,
`src/components/gstr9/bills.tsx`): the same window lists the GSTR-1 / IFF /
GSTR-1A bills of the period (or the year) as filed, in four parts: Sales, Debit
notes, Credit notes and Amendments (the change made), each with its return. The
Returns tab's GSTR-1 and GSTR-3B sales figures and the GSTR 9 summary's sales
lines open it too. B2C small and exempt sales are filed as totals, so they are
shown by state / month. The parts always add up to the figure: what no saved
file gives bill by bill (a GSTR-1A known only from its PDF, advances, an
amendment whose original isn't read) is a line "Not bill by bill" with the
reason. The bills (`FiledBill`) are kept with the matching documents in storage;
a detail read before that is read again when the GSTR-9 is opened.

Checks on screen (the same idea as the tool's *Validate*): 4N and 5N add up;
6J and 8D explained; table 7 split equals the 3B reversal; CGST = SGST where
the form needs it; HSN totals = taxable value of tables 4 and 5 (by rate).

**GSTR-9 PDF**: the GSTR-9 tab's figures in the form's layout (Part I basic
details, tables 4–18, verification), made in the browser
(`src/lib/gstr9-pdf.ts`). Stamped DRAFT until the working is marked final.

Exact row labels and validations are taken from the offline tool during the
build (the tool is in §18), not from memory.

## 9. GSTR-9C screen

Step 8, `src/lib/gstr9c.ts` (rows, figures, checks) and
`src/components/gstr9/r9c-tab.tsx`. Layout, rows and signs of the 9C offline
tool **v2.9** (FY 2025-26). It reconciles the **books** of the working with
the **GSTR-9** of the working. When 9C is not being filed the tab shows the
firm's turnover and a button to prepare it optionally.

| Part / table | Filled from | Typed |
|---|---|---|
| II (5) Gross turnover | A: books' sales – notes + exempt + other income entered; O: that income taken off; C: GSTR-9 4F; Q: GSTR-9 5N + 10 – 11; **R = Q – P** | B, D–N (optional for FY 2025-26: may be put together in O) |
| II (7) Taxable turnover | B: books' exempt; C: exports without tax in the books by rate, else GSTR-9 5A + 5B; D, D1: 5C, 5C1; F: 4N – 4G – 4G1 + 10 – 11; G = F – E | |
| III (9) Tax by rate | A–K1: books by rate (other rates in Others%); RC rows: books' RCM output (or what is entered above the table), each period at the rate its tax gives; K-2: 4G1; L, M: GSTR-3B 6.1; Q: GSTR-9 table 9 payable + table 14 + interest and late fee; **R = Q – P** | N, O |
| III (11) Payable, not paid | | All (a decision) |
| IV (12) Net ITC | A: books' ITC net of reversals + RCM input (or what is ticked above the table); C: GSTR-9 table 13 (not when the books are taken from the returns, unless next year's ITC was added); E: 7J; F = E – D | B |
| IV (14) ITC by expense | S: 7J; T = S – R. A–Q: from the books by a click (below). Closed until clicked; wanted for every client, though optional for FY 2025-26 | Changes to A–Q, up to 8 more rows |
| IV (16) ITC to give back | | All (a decision) |
| V | Tables 11 and 16 | L–N; interest / penalty of 16 by head |

- A filled figure can be changed (amber; clear it to go back). Figures from
  GSTR-9 and totals can't be: they are changed in GSTR-9.
- **Table 14 from the books** (`src/lib/gstr9c-expenses.ts`): it is closed
  below table 12; a click opens it filled with the books' ITC, and *Take ITC
  from the books again* does it over. Not filled is an error in the checks. Books
  from Tally: each voucher's ITC goes to its expense ledgers (by value where
  there are several), and each ledger to one of two rows by its group, mapping
  and name: goods bought (imported too) in A, Purchases; everything else
  (expenses, services, freight, capital goods) in P, described as "Others".
  Rows B–O are left empty, to be typed if wanted. ITC on blocked 17(5) ledgers is in the
  total ITC, not in the eligible. ITC of 12A in no Tally voucher (additions,
  RCM ticked) is in P too, so the total ITC is always 12A. Books typed or taken from
  the returns have no ledgers: GSTR-9's capital goods and services
  imported are in P, the rest in A; the value is typed. The figures are kept as typed: the checks
  say so when 12A changes later.
- **RCM of more than one rate** in a period is split between 5% and 18% so
  that the tax agrees; the checks ask staff to verify it.
- **Other income** (above table 5): income of the profit & loss account that
  is not in GSTR-9, each with its description. It goes into 5A and off again
  in 5O, so 5P stays the turnover to match with GSTR-9. The list is in the PDF
  (a note) and the Excel.
- **RCM not entered in the books**: above table 9 the reverse charge is
  entered by rate, and above table 12 the ITC on it is ticked into 12A. Both
  are taken as the books' own figures *in place of* any RCM the books have,
  on this tab only (`r9c.rcm`). GSTR-3B's figures are suggested: 3.1(d) of
  each return at the rate its tax gives, and 4A(2) + 4A(3).
- **12B**: 7J leaves out earlier years' ITC (6A1), so a figure in 12B comes
  back in 12F: it is explained in table 13.
- **Reasons** (6, 8, 10, 13, 15): up to 10 each, 1000 characters, only the
  letters the portal accepts (₹, %, quotes… are changed to words). *Suggest*
  brings next year's items and the comments of the GSTR 9 summary; staff read
  and keep them. A difference of ₹1 or more without a reason is an error.
- **Final**: only after GSTR-9 is final. Its figures and reasons are locked;
  any change after it (in GSTR-9, the books or here) shows "mark it final
  again" and the PDF goes back to DRAFT. Opening GSTR-9 again opens 9C too.
- **GSTR-9C PDF** (`src/lib/gstr9c-pdf.ts`): every table in the portal's
  order with the reasons as they are to be typed. Tax columns are in the
  firm's order (IGST, CGST, SGST, cess); the portal's own order is Central,
  State, Integrated, Cess: the PDF says so.
- Also in the Excel (sheet *GSTR-9C*) and in Claude's review file.

### 9.1 All GSTINs of the firm together

The portal takes **one GSTR-9C for each GSTIN**: the form asks for the turnover
of the State / UT, "derived from" the firm's audited accounts. The accounts
are one for the firm, so the GSTR-9C tab of a PAN with several GSTINs also
shows (`src/lib/gstr9-firm.ts`, `firm-9c.tsx`; figures as last saved, from
the `pan` route) tables 5, 7, 9, 12 and 16 with a column for each GSTIN and
their total, and the tie to the accounts: 5A of all GSTINs, less supplies
between them, against the audited turnover (typed). A difference is put in 5B
to 5O of the GSTIN it belongs to. Tax charged between the GSTINs is compared
with the ITC taken of it. The PDF of all GSTINs together is always stamped
DRAFT: it is a working, not to be filed.

## 10. Excel output

One workbook per job, **Excel** (top of the page, or on the summary), made in
the browser (`src/lib/gstr9-linked-excel.ts`), to keep or send to the client:

1. **GSTR 9 Summary**: every figure is a **formula** linked to the sheets
   below (and to the summary's own lines for totals and differences), with
   the comments and the points still open. Excel works them out on opening.
2. **Returns by period** and **Books by period**: each figure the summary
   uses, period by period, with a SUM total the summary links to.
3. **GSTR-9**: tables 4–18 as on screen (the summary links to its rows), and
   **Last year GSTR-9** (8C, 10–13) when read or typed.
4. **Bill-wise** (filters on, totals of the rows shown (SUBTOTAL) on top):
   - Sales (GSTR-1 / 1A, as corrected): *B2B invoices*, *Credit-debit notes*,
     *B2C large*, *Exports*, *B2C rate-wise* (B2C small is not bill-wise in
     GSTR-1), *Sales changed next yr (10-11)* and *Earlier yrs sales in GSTR-1*.
   - ITC: *ITC bills (GSTR-2B)* (with the bill's year and "In 8A"), *Prev yr
     ITC taken (6A1)* and *ITC taken next yr (8C-13)* with the Next year tab's
     "Claimed" ticks (the latter also has the capital goods / input services
     bills of this year's 2B claimed next year), and *6B CG & IS (books)*.
   - When the books are from Tally, *Books vs GSTR-1 / GSTR-2B bill-wise* with
     the reason, note and status of each difference.
   - The books themselves, when from Tally (`src/lib/gstr9-books-excel.ts`):
     *Books sales*, *Books ITC* and *Books RCM bill-wise*, and *Books entries
     (Tally)*: every voucher of the year that touches GST ledgers, ledger by
     ledger with stock items and narration, those left out of the figures too.
     Each bill's *Entry* opens its voucher there. *Books by period* is SUMIFS
     on these sheets (plus what staff added by hand); a figure the bills do not
     add up to (typed or changed later) is kept and marked in column G.
   - **Linked**: the GSTR-9 sheet's 6A1, 6B capital goods / input services,
     8A (when from the 2Bs), 8C, 10, 11 and 13 are SUMIF / SUMIFS formulas on
     these sheets (e.g. the rows with "Claimed" Y), so the summary links
     through to the bills. A figure is linked only where it is what the sheet
     adds up to; otherwise it stays as a figure and its Source says it differs.
5. **GSTR-9C**, when it is filed: its tables and reasons (§9).
6. The working's other sheets: returns month-wise line by line, books,
   differences, rate-wise, HSN.

File name: `GSTR-9 2025-26 <party> <GSTIN>.xlsx`.

The firm's blank working is kept in the repo as the reference for the layout
(a blank copy, never a client's filled file).

## 11. Statuses, locking and filing

Statuses: **Data pending → Data ready → Working → Sent to client → Approved →
GSTR-9 filed → GSTR-9C filed** (or *Done* when 9C is not being filed).

- *Data ready* is shown automatically when no needed file is missing; the
  others are set by staff.
- **Assigned to**: one staff member (anyone can open any job).
- **Locking**: as the GSTR-1 workbench and GST tools: the first person to open
  the working edits, others view; the lock belongs to the browser tab and
  frees itself about 2 minutes after the tab stops.
- **Filed**: ARN and date for GSTR-9 and for GSTR-9C (GSTR-9's first, as on
  the portal; the page says when one is not marked final yet). The filed GSTR-9 / 9C PDF
  can be uploaded to the job (and, for regular clients, to the client's
  Documents).
- **Due date** 31 Dec 2026 on the list; overdue jobs in red. No reminders to
  outside parties.

## 12. Billing

Through the normal billing cycle ([BILLING.md](BILLING.md)); nothing new in
Billing except the link to the job.

- **When**: once *GSTR-9 filed* and, when 9C is compulsory or *optional:
  filing*, *GSTR-9C filed*. One draft bill per job (per GSTIN). If staff
  record the filings in the other order, it waits for both.
- **Company**: MVC. **Description**: "Preparation and filing of GSTR-9 and
  GSTR-9C for FY 2025-26" (without "and GSTR-9C" when 9C is not filed).
  **Work date**: the later filing date. The billing manager enters the amount
  as for any bill.
- **To whom**:
  - regular client: a bill on the client (its connector and ledger rules apply);
  - outside party with a connector: the connector's ledger, as for the
    connector's clients;
  - outside party without one: an *Other (not a saved client)* bill with
    `billToName`, `billToAddress`, `billToGstin` from the party, and its
    Tally ledger name.
- `Bill.gstr9JobId` (unique) links bill and job, so a bill is never raised
  twice; the job shows the bill's stage.
- Created the same way as a task's bill, so the usual notifications to the
  billing manager and Admin follow.

## 13. Later: portal JSON in and out

Learnt from the offline tools (§18). Both are planned after the first season's
build.

### 13.1 Portal auto-filled figures (GSTR-9 JSON download)

On the GSTR-9 tile, **Prepare Offline → Download** gives the auto-drafted
GSTR-9 as JSON, ready in about 20 minutes (the tool's read-me). This is the
same *ask now, collect later* pattern the extension already handles for
GSTR-1 JSON (extension plan, stage 5). Steps:

1. Record the download once on the real portal (as in the extension plan's
   discovery, §16 there) and add it to the portal settings.
2. The app reads the JSON directly (field names below) and fills the
   **Portal auto-filled** and **Difference** columns of §8.

Until then, the JSON can be **uploaded** (§6.5) and read the same way, so the
reading code can come first.

### 13.2 Upload JSON instead of typing

The tool's upload file is plain JSON:

```
{ "gstin": "...", "fp": "0326",            // 03 + YY of start + YY of end
  "table4":  { "b2c": {txval, iamt, camt, samt, csamt}, "b2b", "exp", "sez",
               "deemed", "at", "rchrg", "ecom", "cr_nt", "dr_nt", "amd_pos", "amd_neg" },
  "table5":  { "zero_rtd", "sez", "rchrg", "ecom_14", "exmt", "nil", "non_gst",
               "cr_nt", "dr_nt", "amd_pos", "amd_neg" },
  "table6":  { "itc_3b", "supp_non_rchrg": [ {itc_typ: "ip"|"cg"|"is", ...} ],
               "supp_rchrg_unreg", "supp_rchrg_reg", "iog", "ios", "isd",
               "itc_clmd", "tran1", "tran2", "other" },
  "table7":  { "rule37", "rule38", "rule39", "rule42", "rule43", "sec17",
               "revsl_tran1", "revsl_tran2", "other": [ {desc, ...} ] },
  "table8":  { "itc_2b", "itc_inwd_supp", "itc_nt_availd", "itc_nt_eleg",
               "iog_taxpaid", "iog_nxt_yr" },
  "table9":  { "iamt"|"camt"|"samt"|"csamt"|"intr"|"fee"|"pen"|"other":
               {txpyble, txpaid_cash, tax_paid_itc_iamt, ...} },
  "table10": { "dbn_amd", "cdn_amd", "itc_rvsl", "itc_availd", "total_turnover" },
  "table14", "table15", "table16", "table17": { "items": [ {hsn_sc, desc, uqc,
               qty, txval, isconcesstional, rt, iamt, camt, samt, csamt} ] },
  "table18" }
```

(Taken from the tool's own export code; the keys of the newest rows, e.g.
6A1 / rule 37A / 8H1 / 4G1, are to be confirmed against a real downloaded JSON
before use.)

The app would write this file from the GSTR-9 screen; staff upload it under
**Prepare Offline**, preview and file on the portal themselves. The tool only
lets this happen after the portal's downloaded JSON has been opened, so 13.1
comes first. GSTR-9C has the same kind of file (`gstr9cdata`, tables 5–16,
Part V, signatory details) and follows the same way.

### 13.3 Other annual downloads

Previous year's filed GSTR-9 / 9C PDFs, Table 8A Excel, system-computed PDF:
recorded on the portal and added to the extension's portal settings one at a
time; until then they are uploads (§6.5).

## 14. Data the app keeps

New tables (names indicative):

- **Gstr9Party**: outside party (§4.1): names, GSTIN (unique), PAN, address,
  contact, `connectorId?`, `tallyLedgerName?`, GST username, **encrypted**
  password, `convertedClientId?`, created / updated by.
- **Gstr9Job**: `financialYear` (2025 = FY 2025-26), exactly one of
  `clientId` / `partyId` (unique per year), status, `assignedToId`,
  turnover of this GSTIN, PAN-wide turnover (confirmed), previous year's AATO,
  9C setting, `state` (JSON: books typed, overrides, corrections, 9C typed,
  remarks), `summary` (JSON: final GSTR-9 / 9C tables), edit lock fields (as
  `GstTool`), GSTR-9 / 9C ARN and dates, remove-password-when-filed flag,
  timestamps.
- **Gstr9File**: the job's files (outside parties' monthly files, annual and
  previous-year files, uploads): kind, month (if monthly), name, R2 key,
  sha256, size, figures read (JSON), uploaded flag. Regular clients' monthly
  files stay in `ComplianceDocument` and are only read.
- **Bill.gstr9JobId** (unique, nullable).
- Password views and portal logins: the existing activity log.

## 15. Database cost

As for the GST tools ([NEON_USAGE.md](NEON_USAGE.md)): nothing runs in the
background, no polling. The working is calculated in the browser; the job
saves its `state` about every 30 seconds while someone edits (as the
workbench does) and once on *Save*. Files go to R2, not the database.

## 16. Build stages

Each stage is usable on its own. Dates aim at the 31 Dec 2026 due date.

| Stage | What | Done when |
|---|---|---|
| 1 | **Encrypt saved passwords** (Credential + module), password-view log | All passwords encrypted; logins still fill on the portal |
| 2 | Parties and jobs: menu item, list, new job (regular / outside), GSTIN check, 9C setting, statuses, assignment | Jobs for FY 2025-26 can be made and tracked |
| 3 | **Data grid** (Apr 2025 – Oct 2026) from saved files; extension downloads for outside parties into the module; upload slots | A job shows every month's files; missing ones download or upload |
| 4 | Working: returns sheets (§7.1), books typing (§7.3), differences (§7.2), all rates (§7.4) | The working matches the firm's Excel for a test client |
| 5 | **GSTR-9 screen** (§8) with checks, and **Excel** (§10) | Staff can type a GSTR-9 into the portal from the screen |
| 6 | Filing and **billing** (§11, §12) | Marking filed raises one MVC bill per GSTIN |
| 7 | **GSTR-9C screen** (§9) and its Excel sheet | 9C prepared and typed from the screen |
| Later | 13.1 GSTR-9 JSON (upload, then download) → auto-filled column; 13.2 upload JSON for 9 and 9C; 13.3 annual downloads; convert party to client | Each on its own |

Stages 1–6 are the target before the due date; stage 7 can follow, since 9C
is filed after GSTR-9.

**Testing**: the firm's working filled for one test client (figures from its
saved returns) is the expected result: each sheet's totals must match. Unit
tests for the calculations (rate-wise tax check, 4N / 5N, 6J, 8D, specified
period cut-off, 9C differences); the existing extension e2e test covers
downloads.

### Progress (first pull request)

Built: stages 1, 2, 5 and 6, and most of 3 and 4.

- **Stage 1**: `src/lib/secret-box.ts` (AES-256-GCM, key in `CREDENTIALS_KEY`);
  client logins and party passwords are saved encrypted; old plain passwords
  still work and are encrypted by `scripts/encrypt-credentials.mjs` (run once
  after the key is set on the server). Party password views and portal logins
  are logged (`Gstr9Event`).
- **Stage 2**: menu item *GSTR 9 & 9C* (shortcut G 9), `/dashboard/gstr9`
  list with stages, *New GSTR-9* (regular client, saved party, new party;
  a client's GSTIN can't be added again as a party), assignment, status,
  turnover and the 9C setting (compulsory above ₹5 crore).
- **Stage 3**: the year's periods with their files and figures. Regular
  clients use their Compliance files; outside parties' files are kept on the
  job (`Gstr9File`), uploaded (each read and placed in its month) or fetched
  by the extension through the same download queue (its own login route and
  save). Annual files: upload slots. *Not yet*: the months April – October of
  the next year in the grid (tables 10–14 and 8C are typed for now); the
  GSTR-1 JSON for parties (asked for and collected later on the portal: the
  PDF is used, so the JSON shows as missing).
- **Stage 4**: books typed month by month; differences GSTR-1 / 3B / books,
  ITC 3B / 2B / books, RCM. *Not yet*: rate-wise sheets (§7.4) and the HSN
  summary.
- **Stage 5**: tables 4–16 in the portal's layout (`src/lib/gstr9-working.ts`,
  rows as data): returns' figures can be changed (marked, with a reset),
  typed rows, worked-out totals, checks (6J nil, 8D, 4B CGST = SGST, missing
  returns, turnover vs books). Excel: Summary, GSTR-9, returns month-wise,
  books, differences. Saving checks the version, so two people can't
  overwrite each other silently.
- **Stage 6**: ARN and date; once everything due is filed one draft MVC bill
  goes to billing (to the client, or "Other" to the party), the billing
  managers are told, the party's password is removed if ticked. A party's
  connector or own Tally ledger is used at final approval.
- **Tests**: `node --test tests/gstr9/*.test.mjs`.

### Progress (books, rate-wise and HSN)

- Books once for the year or month by month; books by rate with *Same as
  GSTR-1* per period; full JSON read (year + next year to October): rate-wise,
  table 17, 9C table 9, tables 6A1 / 8C / 10 / 11 / 13 worked out; books from
  Tally (extension 1.4.0 or XML) with Claude's mapping by file, drill-down
  and invoice matching with reasons and assignment (§7.5). Migration
  `20261208100000_gstr9_detail_books` (detail, books on the job).
- *Not yet*: Excel sheets for rate-wise / HSN / next year; audited figures
  are checked by hand.

### Progress (journals, quarterly, portal PDFs, Claude review)

- Journals touching GST ledgers, ITC reversed, set-offs left out, CGST /
  SGST / IGST corrections confirmed by staff; heads shown separately;
  quarterly periods; system-computed and last year's GSTR-9 PDFs; GSTR-1A in
  rate-wise; GSTR 9 WORKING tab and Excel sheets; Claude's HSN after final
  and Claude's final review (§7.5–7.7). No migration (kept in the working).
- *To check*: the PDF reader on real portal PDFs; the GSTR 9 WORKING layout
  against the office's Excel.

### Progress (monthly quarters, GSTR-2A files)

- A quarter ticked as quarterly by hand whose first or second month has its own
  GSTR-3B is taken as monthly, and the page says so: as a quarter, those
  months' 3Bs were left out of the year (sales, ITC, tax paid).
- GSTR-2A JSONs (the party's purchases, same shape as a GSTR-1's) are refused
  on upload. Those saved before are left out by their portal name, or where
  the month also has its IFF; the bill-wise detail is read again once.
- A quarter's only GSTR-2B (on its last month) is the quarter's, also when the
  file was renamed on saving. Tests: `tests/gstr9/monthly-in-quarter.test.mjs`.
- Books with exempt sales only: no ITC is nil in the differences, not blank.
  Once any month of the year has books (typed or from Tally), a period without
  them is nil too, so the year's difference is the returns' total less the
  books' total. With no books at all the differences stay blank. Books from Tally that are mapped
  with nothing left to decide go into the working by themselves the first time
  step 4 is opened; otherwise the Differences, Summary and 9C tabs say they are
  waiting, or were mapped again after they were filled.

### Progress (GSTR-9C)

- Stage 7: the GSTR-9C tab, reasons, own final mark, PDF, Excel sheet, the
  firm's turnover over all GSTINs, 9C in Claude's review. No migration (kept
  in the working as `r9c`). Tests: `tests/gstr9/r9c.test.mjs`.
- *Later*: the 9C upload JSON (§13.2).

## 17. Risks and open questions

- **Time**: the season is short; stages 1–6 must stay small. If needed, the
  first season uses the Excel output only and the screen follows.
- **GSTR-1 JSON coverage**: months whose JSON could not be collected fall back
  to the PDF (totals only, no rate or HSN detail); the grid says which.
- **Portal rules move** (labels, new rows, rates): the tables are kept as data
  (row codes, labels, sources) so a new tool version is a data change. Check
  the portal's offline tool release notes each season.
- **Table 7 split and 8E / 8F** are judgement calls: typed, never guessed.
- **PAN-wide turnover** for outside parties depends on what the party tells
  us; the confirmed figure and who confirmed it are kept.
- **Outside parties' data**: kept like clients' data; passwords removed after
  filing by default.

## 18. Reference material

Shared by the partners in Dec 2026 (not in the repo; a blank copy of the
working is to be added when stage 4 starts):

- **GSTR-9 Working Format (updated 16.12.2025)**: the firm's working. Sheets:
  BASE FOR YEAR, GSTR 1 SALES, GSTR 1A SALES, GSTR 1 CDNR, GSTR 1A CDNR,
  Amendment 1 & 1A previous / current year, GSTR 3B, LOB ITC taken in next
  year / of previous year, BOOKS SALES / CDNR / ITC, DIFF. SALES & CDNR
  SEPARATE, DIFFERENCE SALES total, Sheet1, DIFFERENCE ITC, GSTR 9 BASE
  WORKING, GSTR 9 SUMMARY, GSTR 9C SUMMARY, RATE WISE DETAILS OF SALES, HSN
  CODE SHEET.
- **GSTR-9 Offline Tool v2.2** (release 14 Aug 2026) and its release notes:
  tables 4–18; 6A1 / 6A2, 7A1 / 7A2, 8H1, new columns in 9 and 14 from v2.1;
  8% and 40% rates from v2.0; 4G1 / 5C1 from v1.9; 8A from GSTR-2B from FY
  2023-24.
- **GSTR-9C Offline Utility v2.9** (release 28 Sep 2026: FY 2025-26 added,
  table 7F logic changed) with read-me and release notes; self-certified since
  FY 2020-21 (no auditor).
- **wsweb.html**: the 9C tool's emSigner DSC signing page; not used by the app.
- Related docs: [GST_PORTAL_EXTENSION_PLAN.md](GST_PORTAL_EXTENSION_PLAN.md),
  [GST_CHAIN.md](GST_CHAIN.md), [GSTR1_WORKBENCH.md](GSTR1_WORKBENCH.md),
  [GST_WORKING.md](GST_WORKING.md), [BILLING.md](BILLING.md),
  [COMPLIANCE.md](COMPLIANCE.md).
