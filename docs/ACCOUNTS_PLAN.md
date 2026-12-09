# Accounts section and Gudakesa Desk in the portal: plan

Status: **plan approved by MV on 9-Dec-2026. Built the same day (all stages at once, MV: "Code everything at
once"). What was actually built, and how to run and test it: `docs/ACCOUNTS.md`.** Two changes from this plan:
(1) the engine is **not** rewritten in TypeScript: the desktop app's own Python runs unchanged in the browser
(Pyodide), so section 5.4 is replaced by ACCOUNTS.md section 2; (2) **no parallel month** (section 8): Gudakesa
has not started on the desktop app, so work starts directly on the web desk.
Covers: (A) a new **Accounts** section in the MVC portal for clients whose books MVC keeps,
(B) moving **SG Desk** into it, (C) rebuilding **Gudakesa Desk** (the Windows app, repo
`ca-mukulverma/gudakesa-desk`, version 1.4.1) inside the portal, screen for screen.

---

## 1. MV's decisions (9-Dec-2026)

| # | Question | Decision |
|---|---|---|
| 1 | Separate website or inside the portal? | Inside the portal, but each client's desk **opens in its own window** (no portal menu around it). |
| 2 | Where is Gudakesa's Tally? | On the **MVC office PC** (Bhopal). Reading Tally and posting are done from Chrome on that PC. |
| 3 | Where is the data kept? | **Cloudflare R2** (as SG Desk), not Neon. |
| 4 | Levels | Per client: **Staff** and **Reviewer** (second switch). Only **Admin** reopens a closed month. If only one staff member is allotted a client, that person is the reviewer by default. |
| 5 | First real-Tally test | Done directly on the web version (not on the desktop app first). |
| 6 | Browser differences (section 6) | Accepted. |
| 7 | Section and item names | Section **Accounts**; items are the **client names**: "SG Industrial Traders", "Gudakesa Technologies". |
| 8 | Client cards page | Yes (Claude's choice, section 3.2). |
| 9 | SG Desk | Moves to Accounts and also opens in its own window. Its screens do not change. |
| 10 | Keyboard key | SG keeps **g then j**. |
| 11 | UI | Same as the current Gudakesa Desk. Staff are used to it; no redesign. |
| 12 | Features | Every feature of Gudakesa Desk 1.4.1 carried over in full detail (section 5). |

---

## 2. Why it is built this way

- **The portal must not get heavy or slow.** Each desk is a separate page with its own small frame.
  Its program is downloaded only when someone opens that desk's window. Portal pages and people who
  never open a desk download nothing extra.
- **No Neon cost.** Desk data lives in R2. Desk work never wakes the database (see `docs/NEON_USAGE.md`).
  Neon is touched only when Admin changes an allotment.
- **Heavy work runs in the staff member's browser.** This covers reading PDFs, OCR, Excel, invoice PDFs and Tally XML,
  exactly as SG Desk does. Vercel only stores and serves files, so Vercel usage stays small.
- **One login.** Staff use their portal ID. There are no separate desk IDs or admin key.
- **Ready for more clients.** A new client is one entry in the Accounts list plus its own R2 folder
  (section 3.5). This replaces "one installed copy per client" from the Gudakesa roadmap.

---

## 3. Part A: the Accounts section

### 3.1 Menu

```
My work
Clients
Office        Billing, Debtors, Sales, Work done, Dashboard      (SG Desk taken out of here)
Accounts      SG Industrial Traders      g then j   -> its own window
              Gudakesa Technologies                 -> its own window
Admin
Settings
```

- The Accounts group is shown only to Admin and to people allotted at least one client.
- Each person sees only the clients allotted to them. Admin sees all.
- Clicking a client name opens that client's desk in a **new window**. If that desk is already open in a
  window, the click brings that window forward instead of opening a second one.
- The Accounts heading itself opens the client cards page.

### 3.2 Client cards page (`/dashboard/accounts`)

One card per allotted client:

| On the card | Read from |
|---|---|
| Client name, GSTIN, Tally company name | the Accounts list |
| Work pending, for example "3 bills to approve · 12 bank lines in suspense · payroll Nov not posted" (red/amber like the Desk's Home) | a small `summary.json` the desk writes into R2 each time it saves |
| Last entry sent to Tally: when and by whom | the same `summary.json` |
| Who is allotted, and who is reviewer | the allotment (Admin only) |
| Big button **Open desk** | opens the window |

The page reads only R2 and the session, so it does not wake Neon.

### 3.3 Allotment: who can open which client

Today SG Desk has one switch per person (`User.canUseSgDesk`). It is replaced by a per-client allotment
that works for any number of clients.

- **Admin → Users → (person) → Accounts clients**: a row per client with two switches:
  **Allotted** and **Reviewer**. The same switches are also on each client card for Admin.
- **Reviewer rule:**
  - When exactly **one** person is allotted a client, that person is the reviewer automatically. The
    switch shows on and cannot be turned off.
  - When two or more people are allotted, Admin turns on Reviewer for whoever should close months.
  - If no one is turned on, only Admin can close.
- **What each level can do:**

  | | Staff | Reviewer | Admin |
  |---|---|---|---|
  | Open the desk, do all the daily work, post to Tally (where the desk allows) | yes | yes | yes |
  | Close a month | no | yes | yes |
  | Reopen a closed month | no | no | yes |
  | Change firm details (GSTIN, Tally company, LUT), Rules marked "office", clear trial data | no | no | yes |

- **Storage:** a small table `AccountsAllotment (userId, client, reviewer)` in Neon. It is read into the
  session with the existing once-a-minute user refresh (`src/lib/auth.ts`), so a change shows within a
  minute and no extra Neon traffic is added. People already allotted SG Desk are copied across by the
  migration, so nobody loses access. `canUseSgDesk` is dropped after the copy.
- **Server checks:** every desk API route checks the session: Admin, or allotted to *this* client. The
  month-close routes also check the reviewer flag.

### 3.4 The Accounts list (clients)

A list in code, `src/lib/accounts/clients.ts`. A list in code means no database read on every page.

| Key | Name shown | Desk type | R2 folder |
|---|---|---|---|
| `sg` | SG Industrial Traders | `sg` (sales from GSTR-1 Excel / cash memos) | `sg-desk/` (kept as it is, no data move) |
| `gudakesa` | Gudakesa Technologies | `gk` (billing, bank, GST, TDS, payroll, MIS) | `accounts/gudakesa/` |

Each client's data stays in its own folder and is never mixed with another client's.

### 3.5 Adding a client later

1. Same kind of work as an existing desk: add one line to the list, set the client's Settings (Tally
   company, ledger names, invoice series, bank) in its desk, and allot staff. No new screens are needed.
   This is roughly an hour or two of set-up.
2. Different kind of work: a new desk type is built once and can then be reused for similar clients.

### 3.6 The Tally extension (one extension for all clients)

- Each desk's pages may send only that desk's message types, for example `sg-tally-*` from SG pages and
  `gk-tally-*` from Gudakesa pages. The company in the request must be that client's Tally company.
- Delete, Cancel, `ISCANCELLED`, `ISDELETED`, groups, companies and TDL are refused for every client.
  Section 5.12 has Gudakesa's exact rules.

---

## 4. Part B: SG Desk moves into Accounts

- Screens, data (`sg-desk/` in R2) and Tally rules stay exactly as they are (`docs/SG_DESK.md`).
- Changes:
  - the menu item moves from Office to Accounts and is renamed "SG Industrial Traders";
  - it opens in its own window;
  - its access check uses the new allotment;
  - its Settings → "Who works on SG Desk" moves to the new allotment screen.
- Key stays **g then j**. Gudakesa gets no shortcut for now.

---

## 5. Part C: Gudakesa Desk in the portal, everything carried over

### 5.1 The window

- It has its own frame, like the desktop app: the **left menu in the same order with the same symbols**, the
  page on the right scrolling instead of squeezing (fits MV's laptop at 1280×672), and the same
  colours (blue `#1F4E9D`, green ok / yellow check / red blocked).
- Kept as they are:
  - every button's words;
  - every hover help (English and Hinglish, from `gk/ui_text.py`);
  - the **English / Hinglish** switch, remembered per PC;
  - **Ctrl+1..9** for screens, **F5** to reload;
  - column headings kept whole;
  - dialogs sized to the screen.
- The menu, as in 1.4.1:
  Home · WhatsApp inbox · Billing · Approve & Post · WhatsApp Outbox · Bank · Suspense ·
  Purchases & RCM · Payroll · GST working · TDS working · Daily check · Month close · MIS · Masters ·
  Rules (rates) · Settings · Activity log · Users & admin.
- **Users & admin** becomes a read-only view of who is allotted (the changes are made in Admin → Users),
  plus the admin tools that stay: data editor, clear trial data, backups.
- A strip at the top shows whether Tally is reachable. Green means "Tally connected (MVC PC)". Grey means "Tally not
  reachable from this PC: you can prepare and check, posting is off".

### 5.2 Where Gudakesa's data goes (R2, `accounts/gudakesa/`)

Each of the 31 tables of `gudakesa.db` becomes a JSON document, or a set of month-wise documents for the
large ones, so that each save is small:

| R2 key | From SQLite table(s) |
|---|---|
| `settings.json` | settings (incl. ledger names, cash limit, bank double-entry days, captions, `_mis_last`, `_suspense_link_sig`, `_whats_new_pending`) |
| `masters.json` | customers, resources, bank_accounts, employees, vendor_tds, recurring_bills, bank_rules |
| `ledger_cache.json`, `tally_sales.json`, `outstanding.json` | the same tables (refreshed from Tally) |
| `orders.json`, `pos.json` | orders, resource_days, pos, po_schedule |
| `invoices/<yyyy-mm>.json` | invoices |
| `bank/<account>/<yyyy-mm>.json` | bank_lines (with splits, suggestions, tally_match, status) |
| `bank_memory.json`, `intake_memory.json` | bank_memory, intake_memory |
| `suspense.json` | suspense_items |
| `purchases/<yyyy-mm>.json` | purchases |
| `gst2b/<yyyy-mm>.json` | gst2b_rows |
| `tds_certificates.json` | tds_certificates |
| `payroll/<yyyy-mm>.json` | payroll_runs, payroll_lines |
| `checks.json`, `month_close.json` | exceptions, month_close |
| `intake.json` | intake_files |
| `rules_local.json` | local Rules (built-in rules stay in code; central rules come from the portal as now) |
| `log/<yyyy-mm>.json` | log (who, when, what, Tally's answer) |
| `files/…` | uploaded statements, PO PDFs, 26AS, invoices of suppliers |
| `outbox/<yyyy-mm>/…`, `payslips/<yyyy-mm>/…`, `reports/…` | the PDFs and Excel files the desk makes |
| `summary.json` | for the client card (section 3.2) |
| `backups/<date>.zip` | daily zip of all the above JSON (kept 60 days) |

- **Saving:** every write is conditional on the version read (ETag), with a retry on a clash, as in SG
  Desk. Two people can work at the same time without overwriting each other.
- **Locks:** the posting lock and the invoice-number lock become an R2 lock document (`locks.json`), held for a
  few minutes and released after posting. The next invoice number is still read from Tally inside the lock.
- **Bank passwords** are not stored in R2. They are typed at the time of reading, as now, or remembered in that
  browser only if the person ticks "remember on this PC".
- **One-time move:** a "Bring in from the desktop app" button on the MVC PC reads the current
  `gudakesa.db` and outbox folders and uploads them. The import is checked by counting rows per table and
  totalling amounts, and the result is shown to MV before the desktop app is switched off.

### 5.3 Where the work runs

| Work | Runs | Needs the MVC Tally PC? |
|---|---|---|
| Billing, approvals, PO reading, bank tagging, suspense answers, payroll calculation, MIS viewing, Rules, reports | in the browser | no, from any PC |
| Reading Tally (refresh bills & ledgers, sales, closing balances, 2B match, bank double-entry guard, daily check) | in the browser on the MVC PC → extension → Tally | yes |
| Posting to Tally (sales, TDS journal, bank vouchers, purchases, RCM journal, 2B purchases, salary journal, new ledgers/suppliers) | the same | yes |
| Jobs that run without a click (section 5.11) | partly on the website's existing daily job, partly when the desk is opened on the MVC PC | only the Tally parts |

### 5.4 Engine: the Python modules, rebuilt in TypeScript (`src/lib/accounts/gk/`)

| Python (gudakesa-desk) | Becomes | Notes |
|---|---|---|
| `db.py` (schema, settings defaults, setting renames, lock, backups) | `store.ts`, `settings.ts` | R2 instead of SQLite; same defaults and renames |
| `tally.py`, `txparse.py` | `tally.ts`, `txparse.ts` | via the extension; same requests, same LINEERROR handling, ledger fallback, blank-company handling |
| `billing.py` | `billing.ts` | GST, round off, TDS, payment terms, bill choices, Sales + TDS journal XML, amount in words. **Golden values must match** |
| `pdfinv.py` | `pdfinv.ts` | invoice PDF in Gudakesa's Tally print layout, same fonts, stamp + signature only on final PDFs |
| `po.py`, `claude_po.py` | `po.ts`, `claude-po.ts` | quick read (pdf.js + OCR) and the claude.ai copy/paste flow (no API) |
| `bank.py`, `bankdup.py`, `memory.py` | `bank.ts`, `bankdup.ts`, `memory.ts` | xls/xlsx/csv/pdf incl. password + scanned OCR; double-entry guard; memory with VPA/AC keys, token match, corrections, learning from Tally |
| `purchases.py` | `purchases.ts` | Atlassian/Figma reader, Purchase XML, RCM journal; sister-concern block kept |
| `gst.py`, `gst2b.py` | `gst.ts`, `gst2b.ts` | GST working, 2B rows, input ledger detection, 2B purchases; 2B read straight from the portal's compliance documents (no download step) |
| `tds.py`, `tdscheck.py` | `tds.ts`, `tdscheck.ts` | TDS working, 26AS, vendor TDS list from Tally |
| `payroll.py` | `payroll.ts` | PF/ESIC/PT/TDS new regime, payslip PDF, PF ECR 2.0, ESIC .xls, salary journal |
| `mis.py` | `mis.ts` | full MIS (P&L by month, customer × month, collections, payables, balances, GST, statutory, top suppliers, pending), PDF + Excel |
| `rules.py` | `rules.ts` | same lookup (latest date wins; local > central > built-in); missing rule = error |
| `suspense.py` | `suspense.ts` | Excel with drop-downs (hidden Lists sheet, named ranges, INDIRECT), answer file, phone link (already on the website) |
| `checks.py`, `close.py` | `checks.ts`, `close.ts` | daily self-check; month close with `check_open` called by every posting path |
| `intake.py` | `intake.ts` | WhatsApp files: read straight from the portal's WhatsApp store (no polling of `/api/desk/files`) |
| `xl.py` | `xl.ts` | Excel helper (ExcelJS) |
| `fresh.py` | `fresh.ts` | clear trial data (backup first; keeps masters, settings, rules, users) |
| `i18n.py`, `ui_text.py` | `i18n.ts`, `ui-text.ts` | same text tables, word for word |
| `services.py` | `desk-client.ts` | every operation the screens call, one for one |
| `auth.py` | not needed | portal login + allotment |
| `central.py`, `update.py` | not needed | the desk is inside the Control Centre's own website; no installer |

Libraries are loaded only on the screens that need them:
- pdf.js to read PDFs;
- tesseract.js for OCR;
- ExcelJS / SheetJS for Excel, including the old .xls for ESIC;
- pdf-lib with the bundled fonts for PDFs.

### 5.5 Screens (`src/components/accounts/gk/`), each matching the Qt page

| Desktop page (file) | Web screen | Everything on it carried over |
|---|---|---|
| HomePage (billing_pages) | Home | to-do list red/amber with due dates, one-click open, clear-trial-data reminder, update/what's new line |
| InboxPage (automation_pages) | WhatsApp inbox | files at contact slots, what each file was taken as, intake memory |
| BillingPage (billing_pages) + po_pages | Billing | orders, resource days, OT, TDS choice per bill (`TdsChoice`), payment terms, POs billed in parts, PO import, Claude PO dialog |
| ApprovePage | Approve & Post | check against Tally, PO check, post one / all, TDS journal, final PDF |
| OutboxPage | WhatsApp Outbox | PDF + caption per client group, copy caption, download PDF |
| BankPage + bank_split | Bank | import, suggestions, memory, split dialog with TDS and GST-challan helpers, double-entry guard, "Back to to-do", post |
| SuspensePage | Suspense | list, Excel with drop-downs, answer file, phone link, reminders |
| PurchasesPage | Purchases & RCM | PDF reader, Purchase + RCM journal, sister-concern block |
| payroll_page | Payroll | Monthly salary + Employees tabs, all outputs, locked posted month |
| GstPage | GST working | working Excel, 2B list, "enter missing bills" with ticks, "Get 2B from MVC" |
| TdsPage | TDS working | working, 26AS, vendor TDS list |
| ChecksPage | Daily check | results, exceptions, mark done |
| ClosePage | Month close | close (reviewer/Admin), reopen (Admin) |
| MisPage | MIS | built automatically, open PDF/Excel, build for any period |
| MastersPage | Masters | customers, resources, bank accounts, employees, vendors |
| rules_page | Rules (rates) | in force on a date, office change, history |
| SettingsPage | Settings | ledger settings as drop-downs from Tally, check ledger names, Tally check for MVC (zip downloaded, never stored in the repo), input ledgers from Tally |
| LogPage | Activity log | same columns, filter by month and person |
| admin_page | Users & admin | read-only allotment, data editor, clear trial data, backups |
| first-run dialog, Learnt dialog, what's new | same dialogs | |

### 5.6 What changes for staff (accepted by MV)

- "Open file" uses the browser's file picker. "Save" and "Open folder" become a download, or a ZIP for
  several files (for example all payslips of a month).
- Pop-up windows open as dialogs inside the desk window.
- OCR of scanned statements uses a browser reading engine. Its accuracy is checked on real scanned
  statements during the parallel month (section 8).
- The desk needs the internet and the portal. If either is down, the desk waits. Tally itself is unaffected.

### 5.7 Golden values and tests

- The same tests as `tests/test_desk.py`, `test_v140.py`, `test_v141.py`, `test_payroll.py`,
  `test_bank_splits.py`, `test_rules.py`, `test_automation.py` are ported to `tests/accounts-gk/*.test.mjs`, using
  made-up data only.
- The five golden values must come out exactly:
  - 044 Softmart: 1,88,054.00 (R/O -0.24)
  - 040 Matrix: 74,95,487.00 (R/O -0.44)
  - 045 Ajith Sep: 1,59,300.00
  - 039 Ajith Aug: 77,080.64
  - 013 Supriya: 1,15,145.58
- **Side-by-side check:** the same inputs are run through the Python app and the web version, and the Tally XML,
  amounts, PDFs (compared as images), Excel and payroll figures are compared. Any difference blocks the stage.
- A fake Tally, the port of `tests/mock_tally.py`, sits behind a fake extension so that every posting path is
  tested.
- The extension's Gudakesa rules are added to `tests/tally-extension/e2e.test.mjs`.

### 5.8 Facts and decisions that stay exactly as they are

Everything in the "Gudakesa facts and decisions" section of the gudakesa-desk `CLAUDE.md` stays as it is, including:
- invoice series `GTPL/26-27/NNN` with the number read from Tally at posting;
- Accounting Invoice mode and the PO in INVOICEORDERLIST;
- the ledger names, including the misspelt *TDS Recivable 26-27*;
- licence bills rounded to the rupee, Microgenesis bills keeping paise;
- the resource bill formula and Supriya's "Rupee down" rounding;
- the TDS journal at invoice time, never printed;
- invoices not e-mailed;
- the sister-concern block;
- RCM treatment;
- the new-regime slabs;
- "Nothing posts without a person clicking Post" and "never alter or delete existing Tally vouchers", except
  Alter of the desk's own vouchers where the desktop app already does it.

### 5.9 Tally extension: Gudakesa rules (`gk-tally-export`, `gk-tally-import`)

- Accepted only from `/accounts/gudakesa` pages. The company must match Settings → Tally company.
- **Export:** read only, up to 100 KB per request. Imports hidden inside a request are refused.
- **Import, vouchers:** exactly one voucher per request, `ACTION="Create"`. The voucher type must be Sales,
  Journal, Receipt, Payment, Contra or Purchase, or the types named in Settings (for example 2B Voucher Type).
  `Alter` is allowed only with a `REMOTEID` of a voucher this desk created.
- **Import, masters:** exactly one LEDGER per request, Create only. This covers supplier ledgers under Sundry
  Creditors from 2B and the employee salary ledgers under Salary Payable.
- **Always refused:** Delete, Cancel, `ISCANCELLED`, `ISDELETED`, groups, voucher types, companies, TDL.
- The extension version goes up by one (1.6.0). It is reloaded once on the MVC PC.

### 5.10 Links with the rest of the portal (simpler than today)

| Today (desktop) | In the portal |
|---|---|
| Rules pulled from Redis at 4 time slots | read directly from the portal's rules |
| 19:00 daily report to the Control Centre (and the missing-report alert) | the desk writes `summary.json`; the Control Centre reads it. The missing-report alert becomes "no work in 2 working days" on the client card |
| Suspense phone link via `/api/desk/suspense` | called directly (same `/s/[token]` page) |
| GSTR-2B via `/api/desk/gst2b` | read directly from the linked portal client's GSTR2B_JSON |
| WhatsApp files via `/api/desk/files` + ack | read directly from the portal's WhatsApp store |
| Updates, download links, update pop-up | not needed; "What's new" pop-up kept |

The old `/api/desk/*` routes stay until the desktop app is retired (section 8), then they are removed for
Gudakesa.

### 5.11 Jobs that run without a click

| Job (desktop `daily_jobs` and timers) | Where it runs now |
|---|---|
| Monthly drafts (recurring bills, resource months) | website's existing daily job (`/api/cron/daily`, 11:58 IST), writes R2 only |
| Suspense reminder to the client (daily once "Ask client") | same daily job |
| Phone-link answers picked up | when the Suspense or Home screen opens, and in the daily job |
| WhatsApp files taken in | when the desk opens and on the WhatsApp inbox screen |
| Daily self-check (reads Tally) | the first time each day the desk is opened on the MVC PC |
| Automatic MIS (FY to date daily, last month once) | same, after the daily check (it needs Tally balances) |
| Bank memory from Tally (weekly) | same, once a week |
| Daily backup of R2 data | website's daily job |

No new scheduled job is added, so Vercel's job count and Neon wake-ups do not change.

---

## 6. Cost

### 6.1 Monthly running cost

| Item | Extra per month | Why |
|---|---|---|
| Vercel | about ₹0 | pages inside the existing portal; heavy work runs in the browser; desk code downloaded only when the window opens (and then cached). Check the Vercel usage page after the first month. |
| Cloudflare R2 | about ₹0 | first 10 GB free; Gudakesa plus SG should stay well under 3 GB a year including PDFs and 60 days of backups; reads and writes far below the free monthly counts. Above 10 GB about ₹1.3 per GB a month. |
| Neon | ₹0 | touched only when Admin changes an allotment. (Storing desk data in Neon instead would have kept it awake during office hours. Claude's rough estimate was ₹500–2,000 a month, not checked against the current price list.) |
| Redis | about ₹0 | already in use |
| Claude | ₹0 | claude.ai copy/paste on the Pro plan; no API |
| OCR, PDF, Excel libraries | ₹0 | free |

### 6.2 Costs that stop

- Building the Windows installer and bundling Python.
- Installing and updating on PCs.
- Gudakesa download links.
- Control Centre key and slot traffic.

### 6.3 One-time cost

- **Building:** several long Claude Code sessions over about **3 to 5 weeks** in the stages of section 7.
- **MV and staff time:** checking each stage, plus **one month of parallel running** (section 8).
- **MVC PC:** reload the Tally extension once (1.6.0).

### 6.4 Other things to keep in mind

- **Data responsibility.** Gudakesa's bank statements, salaries and PANs will sit in MVC's R2. The bucket stays private,
  files are shared only through short-lived links, every route checks the allotment, and the log records
  who did what.
- **Dependence.** The desk depends on the internet, the portal, Chrome and the extension on the MVC PC.

---

## 7. Stages (each one ends with MV's check)

| Stage | What | Done when |
|---|---|---|
| 1. Accounts base | Accounts menu, client cards, allotment table + switches + reviewer rule, SG moved and opening in its own window (g j kept), Gudakesa window frame (menu, theme, Hinglish, hover help, keys), R2 store with ETag and locks, extension 1.6.0, Tally connection strip, "Bring in from desktop app", Home, Masters, Settings, Activity log, Users & admin | MV opens both desks from Accounts; staff see only their clients; Gudakesa data imported and counts match |
| 2. Billing | Billing, POs in parts, Claude PO, Approve & Post, invoice PDF, TDS journal, WhatsApp Outbox, monthly drafts | golden values exact; side-by-side XML and PDF match; one real invoice posted on the MVC PC |
| 3. Bank | Bank import (all formats, password, OCR), suggestions, memory, splits + helpers, double-entry guard, Suspense (Excel + phone link + reminder), WhatsApp inbox | one real month of statements matches the desktop result |
| 4. Tax | Purchases & RCM, GST working, GSTR-2B (list + enter missing), TDS working, 26AS, vendor TDS | side-by-side workings match |
| 5. The rest | Payroll (all outputs), MIS, Rules, Daily check, Month close (reviewer/Admin), clear trial data, backups | payroll register and ECR/ESIC files match for one month |
| 6. Switch-over | parallel month, then the desktop app is retired | section 8 |

Every stage gets its own "What's new" entry in Hinglish and English, and the staff guide in docx (made with the
same md → docx tool used for Gudakesa Desk).

---

## 8. Parallel month and retiring the desktop app

**Dropped (9-Dec-2026):** MV has not started using the desktop app for Gudakesa, so the web desk is used from
day one. The steps below are kept only for reference.

1. For one month, the daily work is done in the web desk and also in the desktop app, but **posted to Tally
   from one of them only** (the web desk). The desktop app runs in "check only" mode, with no Post clicks.
2. At month end, compare the bills, bank entries, suspense, 2B, TDS, payroll and MIS. Every difference is
   explained or fixed.
3. MV signs off. The desktop app gets a final version that shows "Gudakesa Desk has moved to the MVC portal →
   Accounts" and opens the link. The `/api/desk/*` routes for Gudakesa and its Control Centre key are then removed.
4. The last `gudakesa.db` and outbox folder are kept as a zip in R2 `accounts/gudakesa/backups/desktop-final.zip`.

---

## 9. Still open (not blocking stage 1)

- The open items with the client listed in gudakesa-desk `CLAUDE.md` stay as they are: TDS % ICICI Pru /
  Softmart, Repro SEZ, Span ledger, Ajith role, invoice /045 month, Supriya, Suseendran, ICICI ledger.
- E-invoice IRN (mandatory from 1-Apr-2027) is built in the web desk after stage 6, not in the desktop app.
- Advance tax stays on hold.
