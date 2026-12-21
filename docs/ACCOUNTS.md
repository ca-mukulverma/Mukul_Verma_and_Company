# Accounts section and the Gudakesa Desk window: how it works

Built 9-Dec-2026 on branch `claude/gudakesa-desk-mvc-portal-xttwfx`. The plan MV approved is in
`docs/ACCOUNTS_PLAN.md`; this note says what was actually built and how to run and test it.

**Not yet tried on the real Tally / MVC PC.** Everything below was tested on this computer against a fake Tally
made from made-up data (see "Tests").

---

## 1. What staff see

- Menu **Accounts** (key `g y`): one card per client: **SG Industrial Traders** (`g j`),
  **Gudakesa Technologies** (`g g`), **Mangalnath & Clump** (`g n`) and **Amrapali Jewellers** (`g v`,
  docs/AMRAPALI_DESK.md). Staff see only the clients the Admin gave them.
- A card's **Open** button opens the desk in **its own browser window**, so the MVC app itself stays light.
  - SG: `/accounts/sg`, the same SG Desk screens as before. The old page still works.
  - Gudakesa: `/accounts/gudakesa`, the desktop Gudakesa Desk (v1.4.1): the same dark menu with the same 19
    screens, buttons, colours, English / Hinglish switch, hover help, Ctrl+1…9 and F5.
- **Admin gives access** on the Accounts page or the client's page. There are two switches per person:
  - **Staff**;
  - **Reviewer** (can close a month).
  If only one person is given a client, that person counts as the reviewer.
  The Admin always has full rights (Admin-only items: reopen a month, data editor, clear trial data).
- The first opening on a computer loads the engine (about 30 MB, then cached by Chrome). Use **Chrome 137 or
  later**.

## 2. How the Gudakesa window works (design actually built)

The plan said the Python engine would be rewritten in TypeScript. Instead, the **desktop app's own Python code
runs unchanged inside the browser** using Pyodide (Python compiled for the browser). This way every rule, golden
value, PDF layout and Tally XML is exactly the desktop app's: there is no second copy to keep in step.

| Part | Where | What it does |
|---|---|---|
| Engine | `accounts-engine/gudakesa/gk/` | copy of desktop `gk/*.py` (all except the Qt screens, `app.py` and `i18n.py`) + assets. Served only to signed-in, allotted users as a zip (`/api/accounts/gudakesa/engine`). Customer list and stamp never sit in `public/`. |
| Bridge | `gk/web.py` | connects the engine to the browser: Tally requests, website requests, files, the database, OCR |
| Screen helpers | `gk/webui.py` | the small steps each Qt screen did (read lists, save a dialog, mark, …), one function each, written from the Qt code |
| Runtime | `public/accounts/gudakesa/gk-runtime.mjs` + `gk-worker.mjs` | starts Pyodide in a background worker (the window never freezes), installs the pinned libraries, saves and loads |
| Screens | `src/components/accounts/gudakesa/` (`desk.tsx`, `ui.tsx`, `pages/*`) | React copies of the Qt screens, same layout and words |
| Window page | `src/app/accounts/gudakesa/page.tsx` | |

**Data: Cloudflare R2, never Neon.** Under `accounts/gudakesa/`:
- `gudakesa.db.gz`: the whole SQLite database.
- `files/…`: outbox PDFs + captions, drafts, reports, statements, POs, payslips.
- `backups/YYYYMMDD.db.gz`: one per day, kept 60 days.

**Two people at once.** Every save says which copy it started from. If someone else saved in between, the
desk takes their copy and replays only its own changes on top, so nothing is lost (tested). The Tally posting
lock is saved at once, so two people cannot post the same invoice number.

**Tally.** Through the **MV Company Tally extension 1.6.0** on the MVC PC: the window asks the extension, the
extension asks Tally on port 9000.
- From the Gudakesa window the extension allows only:
  - reading (Export);
  - creating **one** voucher or **one** ledger.
- Alter, delete, cancel and every other master are refused.
- Nothing posts without a person clicking Post.

**OCR** (scanned statements, PO screenshots): done in the browser with tesseract.js (`ocr.ts`).

**Bank PDF passwords** are never saved in the portal.
- The Bank screen asks for the password the first time and keeps it only in that browser on that computer.
- The password column is gone from Masters → Bank accounts.

**Control Centre, WhatsApp files, GSTR-2B from the MV Company app, suspense phone link**: the engine's existing
calls go to this same website, signed in as the person, with no key to paste.

**Jobs without a click** (desktop `daily_jobs`) run when a Gudakesa window is open:
- 8 seconds after opening: monthly drafts and the suspense message;
- while Tally answers: the daily check, MIS and bank memory;
- every minute while open: the Control Centre slots.
Each job keeps its own "done today" mark.

### Differences from the desktop app (as agreed in the plan, 5.6)

- "Open folder" / "Copy PDF" become a **download**. All payslips of a month come as one ZIP. The "Tally check for
  MVC" file is downloaded.
- File pickers are the browser's. PO, statement and other files can also be dragged onto the Billing screen.
- Sign-in and passwords are the portal's. Users & admin shows the portal allotment, plus the data editor and
  "Clear trial data…" (Admin).
- "Read PO with Claude": the instructions are copied and claude.ai opens in a new tab. The PO file is dragged in
  from the computer, as it was chosen there.
- Data folder / "This PC" settings are gone (the data is in the portal).

### Known limits

- Staff / Reviewer / Admin rules inside the desk are checked in the browser. The server checks that the person
  is allotted Gudakesa at all before giving any data. That is enough for MVC's own staff, but it is not a guard
  against a staff member who tampers with the browser.
- If the internet or the portal is down, the desk waits. Tally is not affected.

## 3. MVC PC: one-time steps

1. Chrome → `chrome://extensions` → reload the **MV Company Tally** extension (version **1.6.0**; download link on
   the Gudakesa Technologies page in Accounts).
2. TallyPrime open with Gudakesa's company loaded, F1 → Settings → Connectivity → acts as **Both**, port 9000.
3. Open Accounts → Gudakesa Technologies → **Open**. The menu shows "● Tally connected".
4. Settings → **Test Tally connection**, then **Check ledger names**.
5. First real use: Users & admin → **Clear trial data…** is not needed (the portal database starts empty and is
   filled from the built-in customer list). Bank → **Refresh bills & ledgers from Tally**, then
   **Learn from Tally (2 years)**.

## 4. Tests

Pyodide 0.27.7 and the pinned wheels must be on disk (made-up data only; no client data anywhere):

```
GK_PYODIDE_DIR=/path/pyodide GK_WHEELS_DIR=/path/wheels \
  node --experimental-wasm-jspi --test tests/accounts/gudakesa-engine.test.mjs
GK_PYODIDE_DIR=… GK_WHEELS_DIR=… node --experimental-wasm-jspi tests/accounts/window-ui.mjs [screenshots-folder]
```

- `gudakesa-engine.test.mjs`:
  - golden invoice values exact;
  - posting to the fake Tally (number from Tally, PDF + caption saved and read back by a second person);
  - two people saving at once;
  - every screen helper (`webui.*`) against the fake Tally (GST, TDS and MIS workings, settings checks,
    payroll, rules, admin).
- `window-ui.mjs`:
  - the real window screens in Chromium (engine in Node, reached over HTTP);
  - every one of the 19 screens and the main dialogs opens with no error;
  - an invoice is posted from Approve & Post and shows in the Outbox.
- Pyodide download: GitHub release `pyodide-0.27.7.tar.bz2`. The wheels are the `WHEELS` list in
  `gk-runtime.mjs` (pure Python, from PyPI).

**Updating the engine** when the desktop app changes: copy the changed `gk/*.py` into
`accounts-engine/gudakesa/gk/`, and add or adjust the screen helper in `webui.py` and the React screen. Then run
both tests.

---

## 5. Mangalnath & Clump Desk (added 13-Dec-2026, branch `claude/mc-desk-bank`)

Card **Mangalnath & Clump** in Accounts (key `g n`). One desk for both of the client's companies, Shri
Mangalnath Constructions and Clump & Coppice Pvt Ltd, which share one SOP. It opens in its own window at
`/accounts/mc`.

**Built to the MVC Desk Standard.** This is the first desk built to the standard that every MVC desk will follow
(SG and Gudakesa move onto it later):
- the company bar at the top, in the company's colour (Mangalnath blue, Clump green), with the GSTIN, the Tally
  status and **Switch company**;
- the standard menu, with the same order, names and Ctrl+1…9 keys as every desk; screens the client does not use
  are hidden;
- four steps in every work screen: ① Bring in, ② Check, ③ Post to Tally, ④ Report / Send;
- green / amber / red / grey for every line;
- the client's own buttons marked ★.

Switching company asks first when work is not posted, shows the company name full screen, and opens Home.

**What works now: Bank + Suspense** (SOP section 4).
1. **① Bring in.** The bank statement as the bank gives it (Excel, CSV or PDF). It must be the open company's
   bank: the account number on the statement is matched to that company's bank ledgers in Tally, so Clump's Canara
   statement is refused in Mangalnath. Lines already in Tally turn grey. The opening balance is compared with
   Tally's balance on that day.
2. **② Check.** Each line gets a ledger from the bank memory, learnt from that company's own Tally, from earlier
   posts and from Sourabh's answers.
   - Green means the history agrees. Measured on the real 2025-27 history, about 3 % of green lines were wrong for
     Mangalnath, mostly where the books themselves were inconsistent.
   - Amber means staff check the line, choose a ledger, or **send it to Suspense** (the SOP's rule for a narration
     that is not clear).
   - **★ Split receipt** is for BMC / DFO payments with deductions: the party is credited the gross, and TDS, GST
     TDS, security deposit and withheld amounts are debited.
3. **③ Post.** One Payment / Receipt / Contra per line, with the bank narration and UTR.
4. **④ Report / Send.**
   - The closing balance is tied up with Tally.
   - The Suspense entries are read from Tally (refs S1, S2 …). The list for Sourabh Dixit is made as Excel + PDF
     (`SMC_Suspense_2026-12.xlsx`), with the WhatsApp message copied, or sent as the **phone link**.
   - His answers come back from the filled sheet or the link. **Clear answered** posts a NEW journal on the bank
     entry's date (`[MVC S12] Suspense cleared …`); old vouchers are never changed. The answer is remembered for
     next month.

The other screens (Sales, Purchases & 2B, Loans, GST) are in the menu with their four steps and say "being built".

**How it is made.** The same design as the Gudakesa window:

| Part | Where |
|---|---|
| Engine | `accounts-engine/mc/mvc/`, a copy of the `mvc/` package of repo **ca-mukulverma/mvc-desk** (without the desktop screens). Any engine change is made there first, tested (`tests/test_core.py`, `tests/test_bank.py`), then copied here. |
| Bridge | `mvc/web.py`: Tally through the extension, R2 saving with replay when two people save at once, a posting lock (one person posts at a time), the Control Centre with the person's sign-in |
| Runtime | `public/accounts/mc/mc-runtime.mjs` + `mc-worker.mjs` (copies of the Gudakesa ones: engine `mvc.web`, data file `desk.db`) |
| API | `/api/accounts/mc/{me,engine,db,files,fetch}` (copies of the Gudakesa routes; data under `accounts/mc/` in R2) |
| Screens | `src/components/accounts/mc/` (`desk.tsx`, `bank.tsx`), reusing the Gudakesa window's building blocks |

**Tally extension 1.7.0** lets the `/accounts/mc` window use the same desk requests as Gudakesa: reading, and one
new voucher or ledger after a person clicks; never Alter / Delete / Cancel; only the company the request names.
Test: `node --test tests/tally-extension/desk-windows.test.mjs`.

**Control Centre (suspense phone link).** Each company is its own Control Centre client, so each has its own link:
Admin → Control Centre → Clients → **Add**:
- code `MC_SMC`, name Shri Mangalnath Constructions, app *Mangalnath & Clump Desk*;
- code `MC_CNC`, name Clump & Coppice Private Limited, app *Mangalnath & Clump Desk*.

The window calls the Control Centre with `X-Accounts-Desk: mc-smc` / `mc-cnc` and the person's sign-in (no key).

**MVC PC, one time:**
1. Reload the MV Company Tally extension (**1.7.0**; download link on the desk's page in Accounts).
2. TallyPrime with the company open. Both companies have company number 100000: load one, shut it (F3 → Shut)
   before loading the other, or give one a new number.
3. Accounts → Mangalnath & Clump → **Open** → Settings → **Read company details from Tally** (once per company).
   This reads the GSTIN and the bank account numbers the file check uses.
4. Bank → ① Bring in a month's statement. The first post should be one line, compared in Tally.

**Tests** (made-up data only; the fake Tally `tests/accounts/mc_mock_tally.py` uses the client pack's company names):
- `node --test tests/accounts/mc-engine.test.mjs` runs the engine through the window's own runtime, in Pyodide. It
  covers the menu, Tally through the extension, refusing another company's statement, bring in / split / Suspense /
  post / tie-up, the Suspense list saved to R2, the phone link with the sign-in header, two people saving at once,
  and the company switch. 7 tests.
- `node tests/accounts/mc-window-ui.mjs [shots-dir]` drives the real window in Chromium like staff would: every
  screen, read company details, bring in a statement, Suspense, choose a ledger, ★ split receipt, Post, tie-up,
  the Suspense list download, and the company switch.
- Both need `GK_PYODIDE_DIR` and `GK_WHEELS_DIR`, as the Gudakesa tests do. The npm package `pyodide@0.27.7`
  works as `GK_PYODIDE_DIR`. They also need `PYTHON` (with openpyxl) for the fake Tally, and Playwright for the
  window test. Node 26 needs no `--experimental-wasm-jspi`.
- First run on 13-Dec-2026: 7/7 engine tests, and the window test end to end with no problem. Not yet tried on the
  MVC PC with the real extension and the real Tally.

---

## 6. Advitiya Imaging Desk (added 21-Dec-2026, branch `claude/festive-brahmagupta-orh2x9`)

Card **Advitiya Imaging** in Accounts (key `g x`). One company: Advitiya Imaging & Medical Systems Private Limited.
It opens in its own window at `/accounts/advitiya`. Built from the client's SOP
(`SOP_Advitiya_Imaging__Medical_Systems_Private_Limited.docx`) on the **MVC Desk Standard**: the same window,
menu, four steps and colours as Mangalnath & Clump.

**One engine, two clients.** Advitiya does not get a copy of the engine. The Mangalnath & Clump engine
(`accounts-engine/mc/mvc`) already had *client packs*; Advitiya is a second pack (`packs/advitiya.py`). The window
names the pack when it starts (`web.start(..., pack_name)`), and each desk keeps its own data in R2
(`accounts/advitiya/…`). Things a pack can now give: `registry` (its own readers for menu screens), `contact`
(the client's person for Suspense and questions), `contacts`, `pending` (the status sheet MVC started from) and
`future` (points for later). The Mangalnath & Clump pack is unchanged apart from `contact="Sourabh Dixit"`, so its
screens read as before.

**SOP → screen.** GST is hidden because this client has no GST. The other screens follow the Standard names.

| SOP | Screen | What the desk does |
|---|---|---|
| 3 Monthly visit | Reports & Send | Data-to-collect list for the month, ticked as it comes. Copies the WhatsApp message for Dr. Rajeev Misra with only what is still to come. Contacts. |
| 4 Sales (Day Sheet) | Sales | Reads every sheet of the Day Sheet (one sheet per day works too; the date can be in the sheet name). Remark blank = **cash**; Paytm / UPI = **UPI**; both written = **split** by the amounts written; Madhuban = **credit** sale (Party Dr / Sales Cr). One line per day. A bill it does not understand blocks the day until staff say how it was paid (Accept does not clear it). A sheet Total row that does not agree turns the day **red** (SOP: stop). ④ **UPI tie-up**: UPI A/c Dr (sales) against Cr (bank UPI credits); the difference becomes a UPI-charges journal to check. It waits until bank UPI credits are entered. |
| 5 Expense / consumable vouchers | Purchases & 2B | Excel made from the scanned vouchers (① gives the template and a Claude prompt for the scan). Cash expense → Payment. Party + cash → Journal (Expense Dr / Party Cr) + Payment. Consumables by bank → Journal only, because the payment comes from Bank. The head comes from the description (repairs, stationery, courier, petrol & diesel, ambulance, consumables …). A description the desk does not know is asked once and remembered. Fees / rent / contract give a TDS reminder. |
| 6 Bank | Bank | The Mangalnath & Clump Bank screen, with Suspense for Dr. Rajeev Misra. New fallbacks: money in with Paytm / UPI → UPI A/c; cash deposit / withdrawal → Cash (Contra). |
| 7 Loans | Loans | Repayment schedule → per instalment **Interest Dr / Loan Cr**. The EMI itself is booked in Bank as Loan Dr / Bank Cr. Instalments whose interest is already in Tally show grey (Bajaj Finance this year). The desk never guesses a break-up. ④ shows the loan balance against the schedule and the year's interest for 194A. |
| 8 Salary + EPF | Payroll | Salary sheet → Salary Dr gross / Staff Cr net (the person's own ledger if Tally has one, else Salary Payable) / EPF payable (employee) Cr / staff advance Cr. A second journal books the employer EPF. Gross − EPF − deductions ≠ net → red. No PF → amber "stipend?" (pending SOP point). |
| 9 TDS sheet | TDS | Party Dr / TDS payable (section ledger) Cr, exactly as in the sheet. PAN form and unusual rates are shown amber; the desk changes nothing. |
| 10 Quarterly return | TDS ④ | The challans the client paid itself are written here. The Excel for the quarter has deductees, section totals vs challans, and the books check (TDS ledgers in Tally vs the sheet). |
| 11 Checklist | Home | Monthly to-do with due dates. **Where the books stand** (MVC status sheet of 21-Dec-2026, updated by what the desk posts). The "later" points: advance tax, data twice a month, PF for stipend staff. |

**Ledger map.** Entries name *parts* (Cash, UPI A/c, Sales, a party, an expense head, TDS 194J …), not Tally
names. The desk guesses the Tally ledger from the names (amber "guessed") until someone confirms it with **Accept**
or **Choose ledger → Remember**. Settings → Ledger map shows and changes them.
Settings → **Company name in Tally**: if the company has another name in Tally, write it here.
Settings → **Voucher types** for cash / UPI / credit sales (default Receipt / Journal / Journal; keep what earlier
months used).

**Never twice.** Every voucher carries `[MVC <screen>:<key>#n]` in its narration. Bringing a file in again shows
anything already in Tally as grey, even when it was posted from another PC. Days, months and instalments that were
entered by hand show amber "Tally already has entries" (or grey for loan interest of the same amount), so the
months already done (status sheet) are not entered again.

**Tally extension 1.9.0** adds `/accounts/advitiya` to the desk windows. It has the same rules: reading, and one new
voucher after a person clicks; never Alter / Delete; only the company named.

**MVC PC, one time:**
1. Reload the MV Company Tally extension (**1.9.0**; download link on the desk's page in Accounts).
2. Admin → Accounts → Advitiya Imaging → allot staff.
3. TallyPrime with Advitiya open → open the desk → Settings → **Read company details from Tally**. Check the
   company name (F3 list) and the **Ledger map**.
4. Suspense phone link (optional): Admin → Control Centre → Clients → Add: code `ADVITIYA`, app *MVC Desk*.
5. First post: one day of the Day Sheet. Compare it in Tally with a day entered earlier, then post the rest.

**Tests** (made-up data only; fake Tally = `tests/accounts/mc_mock_tally.py` with `MOCK_CLIENT=advitiya`):
- `python3 tests/accounts/advitiya_engine_test.py` runs the whole SOP logic in plain CPython (12 tests; no Pyodide
  needed).
- `node --experimental-wasm-jspi --test tests/accounts/advitiya-engine.test.mjs` runs the same engine through the
  window's Pyodide runtime (4 tests).
- `node --experimental-wasm-jspi tests/accounts/advitiya-window-ui.mjs [shots]` drives the real window in Chromium.
- The Pyodide tests need `GK_PYODIDE_DIR` = the **full** Pyodide 0.27.7 release
  (`github.com/pyodide/pyodide/releases/download/0.27.7/pyodide-0.27.7.tar.bz2`, unpacked). The npm package has
  no `micropip`. They also need `GK_WHEELS_DIR` and Node 24.
- `node --test tests/tally-extension/desk-windows.test.mjs` covers the 1.9.0 rule.
- First run on 21-Dec-2026: all of the above passed, and the Mangalnath & Clump tests still pass (7 engine tests,
  window end to end). Not yet tried on the MVC PC with Advitiya's real Tally, Day Sheet or vouchers.

### 6.1 Fitted to the client's real files (September 2026 pack, 21-Dec-2026)

The September pack from the client (Day Sheet, salary sheet, TDS sheet, Bajaj Finance repayment schedule and the
scanned cash vouchers) was run through the engine. The client's files are not in this repository; the tests use
made-up copies of the same layouts. What the files showed, and what the desk now does:

| File | Layout | Desk |
|---|---|---|
| `DAY SHEET <MONTH> M.xls` | One sheet: DATE (as `01.09.2026`), R.NO, PT. NAME, PAID, REMARK. Remarks are blank or PAYTM; a few are `PAYTMN`, `CARD PAYMENT`, `PAYTM +CARD PAYMENT`, `4600 DUE`. | All read (September: 1,324 bills, 30 days). Card is taken with UPI and says so. "x DUE" means the PAID amount came now (cash or UPI as written) and the balance is booked when it is paid. A patient name containing a heading word (e.g. MAMTA has "amt") can no longer be mistaken for a heading row. |
| `SALARY SHEET <MONTH> … NEFT+EPF.xls` | Two tables in one sheet. (1) Staff without PF: GROSS = month's rate, DAYS, NET = rate × days / 30, `CASH` written beside some. (2) EPF staff: SALARY AMOUNT, employer and employee contribution, ADVANCE (spelt ADAVNCE), Net Salary (after both PF shares), PAYABLE SALARY (after the employee's share and advance), `HOLD`. | Both tables read; the month comes from the title. Salary expense = payable + employee PF + advance; the employer PF is a second journal. Staff marked CASH get a cash Payment; HOLD is booked as payable and flagged. The sheet's own arithmetic is checked per person. Lines to the same ledger are merged into one. |
| `AIMS PVT-LTD TDS <Month> - 2026.xls` | No Section column. A heading row per section (`94A-10% COMPANY`, `194I-10%`, `94J-10%`, `94C - 2% COMPANY`) with the parties below. DATE is an Excel day number (46295 = 30-Sep-2026). Some PANs are blank. | Read by section headings. The client's `94A` / `94J` / `94C` are 194A / 194J / 194C. Blank PANs are amber. September: 8 lines, all at the usual rates. The 194A line (Bajaj, ₹1,86,802) is instalment 42's interest in the schedule. |
| `RPS FY 25-26.pdf` (Bajaj Finance) | Text PDF, 84 instalments: Due Date, Instl.Amt, Principal, Interest, Closing Principal. | Loans reads the PDF directly (also in the window). |
| `Expense vouchers.pdf` | 82 scanned, handwritten "SANKET IMAGING CENTER – CASH VOUCHER" slips, sideways (the ones seen are August 2026, e.g. cash paid to Gabbar Ambulance for a patient). | They cannot be read by machine. The Claude prompt on Purchases ① is written for this slip (date, debit line, Total Rs., "By cash paid", party, page no.). Check the Excel against the paper, then bring it in. |

**Work from 1-Apr-2026.** The work is on FY 2026-27 only. The desk enters nothing dated before Settings → **Work
from** (pack default 2026-04-01). Earlier lines in a file are counted and left out; for example, a loan schedule
brings in only this year's instalments. FY 2025-26 in Tally is still read to learn: the bank memory and the
"already in Tally" checks.

Tests: `advitiya_engine_test.py` now has 16 tests (the four client layouts added). `advitiya-engine.test.mjs` has 5
(a PDF schedule read inside Pyodide). Both windows still work end to end.

### 6.2 Learnt from the client's Tally (Day Book FY 2025-26 → 2026-27, 21-Dec-2026)

MVC sent the Day Book (XML, 3,873 vouchers, 200 ledgers). The company is called
**"ADVITIYA IMAGING AND MEDICAL SYSTEMS P Ltd 2024-2025 - (from 1-Apr-25)"**. The pack now uses that name. The
"- (from 1-Apr-25)" part is matched by itself, and every request names the company exactly as Tally has it loaded.

**Settings → Learn from Tally** reads the company's vouchers from a year before *Work from* up to today
(`core/learn.py`). It sets the ledger map ("learnt from Tally") and the sales voucher types; a ledger staff chose
themselves is kept. On the real books it learns:

| Part | Client's way |
|---|---|
| Cash sales | Receipt, one a day: Cash Dr / RECEIPT-MRI/CT/USG/OTHERS-CASH Cr |
| UPI sales | Receipt: UPI/PHONE PAY Dr / the same sales ledger Cr |
| Madhuban credit | **Sales** voucher, **one a bill**: Madhuban Hospital Dr / RECEIPT-MRI/CT/USG/OTHERS-CREDIT Cr (the desk now does the same; new head "Credit sales") |
| UPI charges | PHONE PAY CHARGES/COMMISSION Dr / UPI/PHONE PAY Cr |
| Salary | Journal at month end: Salary to Staff Dr / each person's own ledger Cr. There are no EPF ledgers in FY 2025-26. |
| Staff advance | Paid during the month to the person's own ledger. So the salary journal credits the person payable + advance recovered (no separate advance ledger). |
| Loan interest | Journal: Interest-Bajaj Dr / Bajaj Finance-476413828 Cr. All of FY 2026-27 is already entered, so the desk shows all 9 instalments grey. |
| TDS | TDS Payable-94 A / TDS Payable-94 J / TDS-Payable-94 I / Tds-Payable-94C. On Bajaj interest the party is **Bajaj Finance-TDS Receivable**. |
| Expenses | AMBULANCE EXPENSES, CONSUMABLE, Printing and Stationery Exp, Repair and Maintanance Exp, Diesel Petrol Exp (this year), COURIER EXPENSES, Tea Exp., Water Expenses, Sanitation and Cleaning, TELEPHONE EXP. … When more than one ledger fits, the desk takes the one used most this year. |

**Names in the sheets vs ledgers.** Staff ("MR SOURABH NINAVE" → Saurabh Ninave, "MRS VINEETA CHANDALIYA" → Vineeta
Bai Chandaliya) and TDS parties ("PRADEEP AGRAWAL" → Pradeep Kumar Agrawal-Rent Payable) are matched within the
ledgers the books use for them. Titles, "-Salary" tails and small spelling slips are allowed. A person with no ledger
is **asked about, never guessed**. September has six new staff without a ledger: create them in Tally, or choose. A
party is never matched to an expense or income ledger. A cash voucher whose party has no ledger (e.g. an ambulance
driver) is a plain cash expense, as in the books.

**Where the books really stand.** MVC confirmed on 21-Dec-2026 that this Day Book *is* the current Tally, so the status
sheet overstated the work done. The pack's Home list (`pending`) now follows the Tally:

| Item | In Tally | To enter |
|---|---|---|
| Day Sheet sales (cash, UPI, Madhuban) | Apr–May 2026 | Jun–Nov |
| UPI charges | none in 2026-27 | Apr–Nov (UPI tie-up per month) |
| IDFC bank | to 31-Jul-2026 | Aug–Nov |
| Cash expense vouchers / party bills | to May / to 23-Jul | Jun–Nov |
| Salary | none in 2026-27; no EPF ledgers | Apr–Nov; create the EPF ledgers |
| TDS entries | Apr–Jun | Jul–Nov (Q3 return due 31-Jan-2027) |
| Bajaj interest / EMI | interest all year; EMI to Jul | EMI with the bank |
| New loan | not in Tally | schedule + sanction letter needed |

Dry run (not committed; client data stays out of the repository): a fake Tally loaded with the real Day Book, then
Learn from Tally, then the September files. Result: all 30 sales days green on the client's own ledgers, Bajaj
interest grey, TDS on the right party and section ledgers (amber only for blank PANs), salary asking only for the
six new staff and the EPF ledgers. Tests: `advitiya_engine_test.py` 18 (the learner on made-up vouchers in the
client's style, and Learn from Tally through the desk).
