# Internal Audit (formerly "Audit Desk")

What was built from `docs/INTERNAL_AUDIT_PLAN.md`, and how to set it up. The first clients are
**Advantage Marketing** (proprietorship) and **Rudra Herbals Private Limited** (company), as in their SOP. Other
clients use the same desk through their client settings.

The client does not log in and sees nothing in the app. **Nothing is sent to the client by itself**: lists, the daily
follow-up and the report go to the client's staff (or a party) only when MVC staff, the checker or Admin press Send
(email from **"Audit-CA Mukul Verma"**, the firm's mailbox, or WhatsApp, which opens with the text ready).

## 1. The parts

| Part | Where | What it does |
|---|---|---|
| Windows agent | `audit-agent/` (Go) | On every PC at the client's office. Reads Tally **read-only** (export requests on port 9000 only) and the shared documents folder, and sends both to the website. Updates itself. |
| Agent API | `src/app/api/audit/agent/[action]` | `hello`, `heartbeat`, `lock`, `masters`, `vouchers`, `sweep`, `file`, `file-done`, `changed`. Key = the client's Control Centre key (app "Audit Agent"). |
| Automatic checks | `src/lib/audit/auto.ts`, `auto-rules.ts` | After new documents or Tally entries: runs the checks and notifies the visit staff, the reviewer and Admin. |
| Build | `.github/workflows/audit-agent.yml` | Builds the agent and makes the release `audit-agent-v<version>`; started from Control Centre → Updates. |
| Check engine | `src/lib/audit/*.ts` | Pure functions: cash, bank / BRS / suspense, registers, GSTR-2B, GSTR-1 / HSN / Marg, RCM, TDS, ledgers, the two companies. Tests in `tests/audit/`. |
| Storage | Cloudflare R2, `audit/<CODE>/…` | Books, files, issues, vouching lists, cash counts, visits, reports, handover sheets. Nothing in Neon (keeps it asleep). Redis keeps the agent heartbeats and the pull lock. |
| Staff API | `src/app/api/audit/[code]/[section]` | Everything the screens do (list at the top of the file). |
| Screens | `/dashboard/audit`, `/dashboard/audit/<CODE>` | Menu "Internal Audit" (Accounts group, shortcut g i). |
| 15-day report | daily cron step `audit-15-day-reports` | Makes the report for each half-month and sends it to Admin and the reviewer. |
| Daily catch-up | daily cron step `audit-auto-checks` | Runs the automatic checks for any client whose new data was not checked yet. |

## 2. Screens

`/dashboard/audit`: a card per client allotted to you. Admin also sees clients from Control Centre not set up yet
(**Set up**) and the table of who works on which client (Staff / Reviewer).

`/dashboard/audit/<CODE>`, tabs:

- **Overview**: open points, agent health per PC (last seen, Tally open, version, data folder warning), last pull,
  **Check now** (the PCs act within about 3 minutes instead of at the hourly round), **Run checks** for a period, the SOP checklist for the month and the files still needed.
- **Visit list**: **Start today's visit**, then each point **Done** or **Not done** (with the reason), the client's
  answer, notes. The reviewer: **Reason OK / not OK**, **Push to staff** (note, date), close, reopen. Tick points
  and press **Problem list** for the Hinglish text to give the accounts team (the points are logged as asked).
  **Add a point** for something found on the visit.
- **Cash vouching**: make the list for a period from Tally's cash entries (flags first: 40A(3), 269ST, duplicates,
  no narration, round amounts). Each line **Seen** or **Problem** (type, note, photo). Marks are kept on the phone
  and sent in batches, so a weak signal loses nothing. A problem goes on the visit list; marking it Seen later closes it.
- **Cash count**: notes and coins, who was present, photo; compared with Tally's cash at the last pull. A
  difference over ₹1 goes on the visit list as high.
- **GST** (a return month at a time, monthly filer; section 3A):
  - the GSTR-2B follow-up lists, cleared by themselves;
  - the 3B working;
  - RCM;
  - the GSTR-1 working from today's Marg (else Tally);
  - the filed GSTR-1 against Marg;
  - Marg's back-dated changes;
  - mail of 2B bills to the client's staff.
- **Parties**: the debtors and creditors review, with **Check now** (section 3B).
- **Opening**: last year's finalised books against the client's Tally, plus the finalised trial balance, and the
  Claude file (section 3B-2).
- **Workings**: the last run's:
  - BRS per bank, and suspense ageing and trend;
  - purchase register vs GSTR-2B;
  - TDS by month and by bill;
  - RCM;
  - the two companies ledger pair by ledger pair;
  - purchases against sales month by month.
- **Files**: upload (GSTR-2B JSON, statements, Marg exports …), fix the month / kind / bank of a file.
- **Reports**: the 15-day reports; the reviewer can make one now and send it.
- **Handover**: Admin hands the client to new staff; open points move; the earlier person reads for 30 days.
- **Settings** (Admin edits):
  - client settings, including contacts with email (name | phone | email | for);
  - **Materiality**: suggested from the books, and Admin's own figure for any area;
  - **RCM ledgers**;
  - ledger snapshot;
  - the ledger review with Claude: download the file and prompt, paste Claude's answer, and each point goes on the
    visit list. Every 10 days a reminder asks for it.

Who can do what: Staff mark and add; the reviewer and Admin also judge reasons, push, close, make reports and
snapshots; Admin changes settings and hands over. Earlier staff after a handover read only.

## 2A. Changes of December 2026 (what the firm asked for)

**Name and look.** "Audit Desk" is now **Internal Audit** everywhere. Each client page has a header with the open
queries and the last Tally pull, tabs with icons, and at the top of every tab a line saying what the tab is for.
Every working section carries a short description under its title. Balances are shown **Dr / Cr** as in Tally
(debit +, credit − inside); wherever a difference is signed, a note says what plus and minus mean.

**Tabs** (old name → new): Overview → **Dashboard**; Visit list → **Queries to Clear**; Cash vouching → **Cash Bill
Checking**; Cash count → **Physical Cash Count**; GST → **GST Returns & Reconciliation**; Parties → **Debtors &
Creditors**; Opening → **Opening Balances Check**; Workings → **Bank, Suspense & Other Workings**; new **New
Ledgers**; Files → **Client Documents**; Reports; Handover → **Staff Handover**; Settings → **Client Setup**. The
URL hashes (`#issues`, `#gst` …) are unchanged.

**Queries to Clear** (`src/lib/audit/categories.ts`)
- Queries are grouped by kind ("Cash balance negative – 120", "Bank entry put to Suspense – 35" …): pick a kind to
  see and clear only those; **Pick all** puts them on the problem list. Each query stays separate and is marked on
  its own. Long lists show 60 at a time (**Show more**).
- **Not on this list**: the GST follow-up (2B lists, purchase register vs 2B, filed GSTR-1 / 3B against the books).
  MVC staff clear those on the GST tab and they come in the 15-day report (`OFF_VISIT_LIST`).

**Daily report for the client's staff** (`followup.ts`, `followup-desk.ts`; card at the top of Queries to Clear)
- For **one date or a range of dates** (From / To on the card). Every morning (daily job step
  `audit-daily-followups`) yesterday's is prepared by itself; staff can prepare any other date or range.
- It holds **everything that affects the books of those dates, in one place**: every open point on a voucher or bill
  **dated** in the range, whenever it was found and whatever the check. Points merely found, checked or changed on
  those days but dated otherwise are not in it: a back-dated entry made later comes in the report of its own date.
- A summary by kind of point at the top, then the sections:
  - **Points to correct** (cash, bank, tax on bills …);
  - **Entries put to Suspense** (once each, even when found from the books and from the bank statement);
  - **Marg vs Tally sales – correct Tally as per Marg**: the bills of those dates Tally does not agree with,
    back-dated ones marked **BACK-DATED**, with the day each was first found;
  - **GST – bills vs GSTR-2B / filed returns**: the GST follow-up of bills of those dates (these stay off the visit
    list, but are in this report so the date is complete).
- A point asked in an earlier report shows how many times and since when; points asked before and now corrected
  are listed as done. Points of **other dates** still not done come in (as **NOT DONE YET from other dates**) only
  when staff tick "add not done of other dates".
- Excel and PDF of the report from the card. Staff must open it and press **I have read and checked this list**;
  only then the **Send by email** / **Send on WhatsApp** buttons appear. Nothing goes by itself. Sent points are
  logged on each query as "asked".

**Choosing dates on every list** (`ui.tsx` DateRange / ShareBar, `share-text.ts` docInDates)
- Every Excel / PDF / Email / WhatsApp bar whose list has a date column has a **Dates** button: one date or a range
  (either end may be left open, "one day" makes both the same). What is downloaded or sent is cut to those dates;
  the bar shows how many rows are left. The date column is found by its heading ("Date", "Bill date", "When",
  "First seen" …; a table by month is cut by its month); a table with no date column is kept whole and says so.
- **Queries to Clear** has the same date choice on the screen: the list, the kinds, the problem list and what is
  sent are then only the queries on vouchers / bills of those dates.

**Sending and downloading on every tab** (`ui.tsx` ShareBar, `export.ts`, `share.ts`)
- Every list has **Excel**, **PDF**, **Email** and **WhatsApp**. Excel and PDF are made on the server
  (`POST export`). Email goes from the firm's mailbox (the billing Gmail, `BILLING_EMAIL_PASSWORD`) under the name
  **"Audit-CA Mukul Verma"** with the list in the mail and attached as Excel and PDF, to the client's contacts or any
  typed address (e.g. a party). WhatsApp opens with the text ready (wa.me / WhatsApp Web, as in Compliance). Every
  mail and WhatsApp is logged with the client.
- Debtors & Creditors has Email / WhatsApp on each party row (balance confirmation: opening, closing, dues by age).
- Contacts in Client Setup: `name | phone | email | for`, one per line.

**New Ledgers** (`newledgers.ts`, register in `audit/<CODE>/ledgers/known.json`)
- Every masters pull updates a register of all ledgers with when each was first seen. The first time, the ledgers
  of the last snapshot (or, with none, those in Tally then) are the baseline; anything later is new, under any group.
- For each new ledger staff mark **GST**, **RCM** and **TDS** (Applies / Does not apply / To check, TDS section) and
  a note. Hints from the name and group are shown; the decision is staff's.
- A ledger snapshot is now also kept by itself at a run of the checks when the last one is over a month old.

**Reports** (`clientreport.ts`)
- **Internal audit report for the client**: a covering letter, a summary by kind of query (found / corrected /
  pending), then every query with its status on the report date: **Corrected on <date>** (the checks no longer find
  it), Closed on <date> (closed by the checker with a note), Done – being confirmed, or Pending (with the reason
  given). PDF, Excel, or mailed with both attached.
- The 15-day report to Admin and the checker is unchanged.

**Workings**
- **Purchase register vs GSTR-2B** moved to the GST tab.
- **The two companies, ledger by ledger**: click a pair that differs to see, entry by entry (all vouchers, not only
  bills), what to **add in our ledger** (in the other's, not ours), what the other company must **add in its
  ledger** (in ours, not theirs) and **same entry, different amount**; each can be sent (`more.ts` pairEntries).
- **"Ledgers that do not agree with Tally"** is now **Data check: app vs Tally balances**, with what it means: an
  internal check that the app received all of Tally's entries, not a client query.
- **TDS** is shown as before with a note: the method is being set up again with the firm; not changed.

## 2B. Audit from 1 April 2026, and the documents register

**Audit from** (Client Setup; default **2026-04-01**, `settings.auditFrom`, `issues.ts` inFocus). The books before it
were pulled only to learn the software. From this day:
- the checks raise queries only on vouchers / bills **dated** on or after it (a run asked for earlier dates starts
  there); points of earlier dates already stored are kept but never shown, sent, counted, reported, handed over or
  closed / reopened by later runs. Moving the day back in Client Setup brings them back;
- Queries to Clear, the daily report, the client report, the 15-day report, the counts on the cards, the
  notifications and Marg vs Tally on the GST tab all follow it;
- always shown: points with no date or month (a ledger in the wrong group …), points added by hand or on a visit,
  and the **Opening Balances Check** (dated 31 March, but it is this year's opening).

**Documents register** (Client Documents tab; `report.ts` docRegister, `server.ts` loadInputs → `files/read.json`)
- Month by month from the audit start: each document the client should keep in the shared folder (a statement for
  each bank, Marg sales, final sales, HSN, GSTR-1 sheet, GSTR-2B …) with the files received for it, or **Not
  received**. "Only not received" narrows it; the not-received list goes to the client's staff by Email / WhatsApp
  for the follow-up; the whole register as Excel / PDF.
- **Every file read**: each file with the sub-folder of the client's folder it was found in, the PC, when it came,
  when the client saved it, and what the checks made of it at their last run ("Read: 245 statement line(s)",
  "Read: 1,203 bill(s)", "Not used: a newer statement of 2026-05 is read instead", "Not read: …" in red, "Kept: not
  read by the checks"). The same file found again under another name or folder is noted on it. Files of months
  before the audit start are hidden unless ticked. Excel / PDF / Email / WhatsApp of the list.

## 3. Setting up a client

1. **Control Centre** → add the client with the app **Audit Agent** (code e.g. `ADVANTAGE`, `RUDRA`). Note the key.
2. **Internal Audit** → **Set up**. The two SOP clients start with their kind, contacts and partner company.
3. **Settings** tab: the Tally company name (exactly as in Tally), GSTIN, limits, transport ledgers, and the
   **shared documents folder** as the client's PCs see it, e.g. `\\ACCOUNTS-PC\MVC Audit\Advantage`. The agent
   makes the sub-folders there (Bank Statements\<each bank>, GSTR-2B, Marg Sales, Final Sales, HSN Summary,
   GSTR-1 Sheet, BRS, Vouchers, TDS Declarations, Other).
4. Allot staff and the reviewer on the Internal Audit page.
5. Once, MVC makes `MVCAuditAgent.json` (the website and the keys of the client's companies, see
   `audit-agent/README.md`) and puts it with `MVCAuditAgent.exe` (Control Centre → Updates → Built on GitHub) in
   one folder, e.g. on the client's shared drive.
6. On **every** PC at the client's office:
   - In Tally: F1 → Settings → Connectivity → acts as **Both**, port **9000**.
   - Right-click `MVCAuditAgent.exe` → **Run as administrator**. It takes the settings file, copies itself to
     Program Files, installs the Windows service and says "Connected: <client>". Nothing to type.
7. The first pull brings last year and this year month by month; the Overview shows "first full pull not
   finished" until then. After that only changes come, plus one sweep a day for deleted vouchers.

### The shared documents folder

The client's staff put the day's documents in the sub-folders (bank statements, Marg sales book, final sales,
HSN summary, GSTR-1 sheet …). Every hour (or on **Check now**) one PC (a lock makes it one at a time) uploads new
or changed files; a file already sent is not sent again (SHA-256). Each PC reports whether it can open the folder; the
Overview warns when none can.

A Windows service cannot always open a network path. So on the PC that holds the shared folder, the agent finds
the share's own local path (Windows' share list) and reads it there. Other PCs read it over the network when
they can. The agent is on every PC, so the PC holding the share always reads it.

### Once an hour, and "Check now"

Each PC contacts the website **once an hour** by itself: whether Tally is open, new Tally entries (pulled by the PC
that has the company open), the documents folder, and updates. Nothing is checked in between unless MVC staff ask.

**Check now** (Overview) is the only way to make the PCs act sooner. The website cannot reach a PC at the client's
office, so the button writes a small file in R2 (`audit/<CODE>/ask.json`: when and who). Every 3 minutes each PC
reads that file straight from R2, through a link it got at its last hourly contact (valid 3 hours, no key needed).
This costs nothing on Vercel, Redis or Neon. When the file shows a new press, the PC does the hourly round at once:
the PC with the company open in Tally pulls, the documents are picked up, and the desk runs the checks straight
away (no hourly wait). New points come as notifications as usual. The Overview shows "Asked hh:mm by X" and which
PCs have answered. A press from before a PC started is not acted on again. A **Check now** also makes the PCs pick
up a newly published version within about 3 minutes.

**Re-check the data already here** (on the Run the checks card) runs the checks on what the desk already has,
without asking the PCs.

### Automatic checks and who is told

When a pull brings new Tally entries or files come in from the folder, the agent tells the desk (`changed`) and
the desk runs every check for the financial year (April and May: also the last year), at most once an hour
per client (the agent asks again at the next round when it is too soon); after **Check now** at once (at most 10
times an hour). A daily job catches anything missed. New points, and points back again, go to the **visit staff, the reviewer and Admin** as a
notification with the first five (high first) and a link to the visit list. A file that could not be read is
told once, so the staff can ask the client's staff to put it again. The client is never messaged.

### Updates

1. Admin: Control Centre → Updates → **Audit Agent** → **Build a new version** (e.g. 0.2.0). GitHub tests and
   builds it in about 3 minutes (`.github/workflows/audit-agent.yml`).
2. **Publish** it (all clients, or chosen ones; "mandatory" if it must go everywhere).
3. Every PC learns of it at its next hourly contact, downloads it with its key, checks the SHA-256,
   replaces itself and restarts. **Always automatic**: there is no setting to hold an update, and nobody at the
   client's office or at MVC presses anything.
4. Control Centre → Updates shows **every PC's version** (green: latest, amber: not yet) and the reason of a
   failed try; the client's Overview shows the same. A failed try is repeated every hour; the old program is
   kept as `.old` and stays in place if anything goes wrong.

One-time set-up for the Build button: `GITHUB_DESK_TOKEN` must be able to read releases **and** start Actions
("Actions: write", "Contents: read") on this repository, and the workflow must be on `master` (it arrives when
this work is merged). Without it, run the workflow from GitHub → Actions → Build Audit Agent → Run workflow.

### Testing on a copy (before installing at the client)

On a PC with the client's Tally backup restored and the company open: `MVCAuditAgent.exe export` (no internet,
no key). It saves `<Company> - Tally export <date>.json.gz` on the Desktop for each company open. On the desk:
client → **Settings** → **Load a Tally export** (Admin). Then **Run checks** on the Overview.

### Both companies on one PC (agent 0.1.5)

- **One Tally with both companies loaded** (F3 → Select Company):
  - The agent reads both.
  - If Tally's list of loaded companies shows only the active one, the agent asks Tally for each client's company
    by its exact name, so the other is still found and pulled.
  - The companies told to the desk include it, so the Overview's Data received card shows it.
- **First pulls take turns**: about 10 minutes of one company, then the next. Each continues where it stopped
  (kept in `state-clientN.json`), so both fill in together instead of the second waiting an hour or more.
- **Check now on either client's page** wakes the agent for every client on that PC.
- **Two separate Tally windows**: only one can serve port 9000, so the agent sees only the first. Load both
  companies in one Tally.

## 3A. GST (monthly filers)

**GSTR-2B follow-up**
- **No separate download for the audit.**
  - The desk takes every GSTR-2B JSON already kept in **Compliance**, whether it came from the download queue, an
    upload or the extension.
  - It finds them by the client's link in Control Centre (Portal client) or by its GSTIN in the desk's Settings.
  - A 2B on the Files tab is used too; for each month the newest file wins.
  - The list of Compliance files is cached for two hours, so a 2B saved there is picked up within two hours, and by
    the daily job at the latest.
  - On the 14th the reminder only says to save the 2B in Compliance as usual.
- All months of the year so far are covered at once, as long as Compliance has them.
- Two lists come out:
  - **In 2B, not in books**: a bill to enter.
  - **In books, not in 2B**: the supplier has to file. A bill dated after the last 2B loaded is left out.
- **Every day, and after every pull**, both lists are matched again against Tally.
  - A bill entered on the 15th is marked **cleared on the 15th**, with "entered in Tally: voucher … of …" (or
    "appeared in the 2B of …").
  - Cleared bills stay on the list for two months, then drop off.
  - Open ones are queries of the GST tab (not on the visit list); older than 30 days, they become high.
- **Mail**: tick bills (or **Pick all**), tick the client's staff (contacts with an email) and press **Send**.
  - It goes from the firm's mailbox as **"Audit-CA Mukul Verma"**, with the list attached as Excel and PDF.
  - Each bill keeps when it was mailed, and the desk keeps who sent what to whom.
  - Nothing goes to the client unless MVC staff press Send.

**Purchase register vs GSTR-2B** (moved here from Workings)
- The month's purchase bills against the month's 2B, row by row: matched, differs (what), only in the books, only in
  2B, ITC not available; taxable and tax in the books and in 2B with the difference (2B − books).

**GSTR-3B working**
- Outward supplies as per the books: Tally's sales less credit notes (taxable value and tax).
- Input tax **as per GSTR-2B in full**: every bill of the month's 2B with input tax available is taken, whether or
  not it is entered in Tally yet. **Nothing is held back.** For information the card shows how many 2B bills are not
  in Tally yet (get them entered), books' bills not in 2B (not taken) and 2B tax marked not available.
- RCM is paid in cash and taken back as credit.
- **Filed 3B against the working**: the figures Compliance read from the 3B PDF saved there (3.1(a), 3.1(d), 4A(5),
  4A(3), total ITC) head by head; difference = filed − working. A month with a difference needs a written reason
  (kept in `gst/gstr3b-remarks.json`); differences are also queries (`gst:3b:`), refreshed daily. When the 3B of the
  month is not in Compliance yet, the card says so with a button to Compliance → Downloads.
- Set-off in the GST order:
  - IGST credit to IGST, then CGST, then SGST;
  - CGST credit to CGST, then IGST;
  - SGST credit to SGST, then IGST.

**RCM**
- Only on the ledgers chosen in Settings. The GST tab suggests them from the books' names (transport, rent,
  godown, advocate, legal); Admin confirms.
- The rules:
  - transport (5%): unless the transporter's bill (with GST) is in 2B;
  - rent (18%): when the landlord has no GSTIN;
  - advocate (18%): always.
- When the 3B is filed, the reviewer presses **close the month**: its entries are taken. Anything of that month
  entered or changed later comes in the next month's RCM, marked **late**.

**GSTR-1**
- The working (B2B, B2C small by rate, credit notes, document series) comes from **today's Marg sales book**.
  "Latest" means a file from today or yesterday.
- When Marg is not latest, it comes from Tally, with a warning to get today's file. On the 8th a reminder asks for
  it.
- A bill with items at more than one rate (each sales ledger names its rate) is **split rate by rate**, so B2C small
  shows only real GST rates (no 5.22% or 10.63%). A bill whose tax is not taxable value x a valid rate is listed
  under **Wrong GST rates** (bill by bill, with the tax it should carry) to send to the client's staff; Tally's are
  queries from the main checks, Marg's are added by the daily GST step (`sales:gstrate:`).
- After filing, the **GSTR-1 JSON kept in Compliance** for the month is used by itself (or one loaded on Client
  Documents → GSTR-1 filed (JSON)). It is compared with **the books** (Marg when there, else Tally): a summary (B2B,
  B2C, credit notes, net; difference = filed − books) and bill by bill. When it is not downloaded yet, the card says
  so with a button to Compliance → Downloads.
- **Every month with a difference needs a reason**, written on the GST tab (kept in `gst/gstr1-remarks.json`). Staff
  are warned to write the differences bill by bill (bill no., amount, why); saving without any bill number asks to
  confirm. **Show the year** lists every month: tax in the books, tax filed, the difference and whether the reason is
  written.
- A 2B or filed GSTR-1 in Compliance also counts as "there" in the Overview's list of files still needed.

**Marg's back-dated changes**
- Every Marg sales book that comes in is compared with the one before. Bills of earlier dates **added, changed or
  removed** become high points, and the visit staff, reviewer and Admin are told.
- The client's staff then correct Tally, and the GSTR-1 if it is filed. The point **closes by itself** once Tally
  agrees with Marg for that bill (Marg vs Tally below).
- Ways to get Marg's data without the daily export: section 5.

**Marg vs Tally, bill by bill** (`marg.ts`, `margtally-desk.ts`; GST tab → **Marg vs Tally**)
- The client bills in Marg; the next day the accounts team enters Marg's bills in Tally. Their staff save Marg's
  **Sales-Tax Account Register** (Marg → Excel, the `.xls` Marg makes, the year so far) in **Marg Sales** every day.
- The desk reads that file as Marg writes it: the old `.xls` (no need to re-save as `.xlsx`, `xls.ts`), the day
  headings, the rate columns (CS-GST = inter-state IGST; LS-GST 5 / 12 / 18 % = CGST + SGST), page breaks, credit
  notes (negative bill value), bill numbers Marg prints as numbers, and the cells where Marg runs two amounts
  together (`-207392.13-5184.80`, `419012.9610475`). The register's own period sets the file's month.
- The **whole register** is compared with Tally's sales and credit notes of those days every time, so a bill Marg
  changed or made later with an old date is caught as well as yesterday's:
  - **not in Tally**: once its day for entry has passed (Client Setup → "Marg bill to be in Tally within", default
    1 day after the bill: on the 18th, bills up to the 16th). Yesterday's and today's are only "waiting";
  - **in Tally, not in Marg** (removed in Marg, never made there, or **entered twice** in Tally);
  - **differs**: bill value, taxable value, GST, GSTIN or date; a bill whose number differs is matched by its date
    and value and shown with both numbers.
  - A day Tally has in one or two entries for many Marg bills is compared as the **day's total**.
- Each difference is kept from the day it was first found (`gst/marg-tally.json`) until Tally agrees; then it is
  **corrected on <day>** and stays a month. **Back-dated** = Marg changed / added / removed the bill after its day
  (from the file before), or the difference turned up 7+ days after the bill's date. The first comparison is the
  baseline (nothing in it is called back-dated).
- Open differences are queries (`marg:tally:…`, area Sales register) on Queries to Clear and in the daily follow-up
  every day until corrected.
- **Automatic**: when a Marg file comes in, after every Tally pull that runs the checks, and every morning before
  the follow-up is made. **Check Marg vs Tally now** on the GST tab runs it on one click (with the Tally data as last
  pulled: press Check now on the Dashboard first for this minute's entries).
- Lists: To correct, Back-dated, Waiting, Day totals, Corrected; each with Excel / PDF / Email / WhatsApp.

## 3B. Debtors and creditors (Debtors & Creditors tab)

Runs by itself on the 1st of every month; **Check now** runs it any time. For every party ledger of the year:
- **only the opening balance**: no billing, no money;
- **money moves but no billing**;
- **billed but not paid for over 90 days**;
- **dues older than 180 days**, worked out bill by bill with the oldest settled first;
- **balance on the wrong side**;
- **balance above overall materiality** (get a confirmation);
- **loans or advances kept among parties**;
- **the same party in more than one ledger** (same GSTIN, or the same name without HO / BR / brand prefixes);
- **dead ledgers**.

The points, except dead ledgers and duplicates, go on the visit list for Admin and the checker. The whole list
downloads as CSV.

## 3B-2. Opening check (Opening Balances Check tab)

Makes the client's closing of last year, which is this year's opening, agree with the books MVC finalised in the
audit.

**Step 1 – finalised data against the client's Tally, entry by entry**
- At MVC's office, restore the finalised backup in Tally, open the company and run
  `MVCAuditAgent.exe export "Company" -from 2025-04-01`.
- The reviewer or Admin loads the `.json.gz` it saves on the Opening tab. Every entry of that year is compared
  with the client's Tally as the agent pulls it:
  - **same GUID**: the same entry, compared field by field;
  - **same date, ledgers and amounts**: the same entry made again;
  - **same date, type and number**: changed.
- What's left is **to add** (in the audited books only) or **to delete** (in the client's Tally only). Each change
  says what differs, e.g. "Alpha 5000 → 5900".
- **Ledgers**:
  - balance-sheet ledgers are compared by their closing on 31 March;
  - income and expense ledgers by the year's total (Tally starts them at nil each year);
  - ledgers to create or move to another group are listed.
- **Re-check now**, and the daily job while anything differs, compare again with the client's Tally as pulled.
  The counts come down as the client's staff make the entries.
- Balance-sheet ledgers that differ stay on the visit list and close by themselves once they agree.
- Everything downloads as CSV for the client's staff.

**Step 2 – the finalised trial balance or balance sheet (Excel)**
- Load it after the entries are made. Each row is a ledger or a group (its total from the ledgers under it) and
  is compared with the client's Tally on the year's last day.
- The sheet can have Debit and Credit columns, or one Closing / Balance column ("Dr" / "Cr").
- Ledgers with a balance that the sheet doesn't show are listed too.

**Claude (no API)**
- **File + prompt for Claude** downloads every difference and copies the prompt.
- Claude groups the differences into the entries to pass, says why each ledger still differs, and writes it in
  Hinglish for the client's staff.
- Its answer is pasted back and kept with the check.

## 3C. Materiality

Worked out from the books each time:
- **turnover**: last full year's sales, else this year's so far made up to twelve months;
- **overall**: 0.5% of turnover;
- **working level**: 75% of overall;
- **a single entry worth looking at**: 5% of overall.

The areas follow from these: cash, bank, expenses, debtors, creditors, GST, journals, and the Claude file. Admin
can set any area in Settings. A figure Admin set stays; a blank area follows the books.

## 3D. Reminders (daily job, to the visit staff, reviewer and Admin)

| Day | Reminder |
|---|---|
| 8th | GSTR-1 working (ask for today's Marg) |
| 14th | load the 2B |
| 17th | 3B working |
| 1st, 11th, 21st | give the data to Claude |
| 1st | parties review is in |

The same job re-matches the 2B lists every day.

## 3E. Checks added after the first real books

- Cash loans of ₹20,000 or more, taken (269SS) or repaid (269T).
- 40A(3) per payee per day (several vouchers to one supplier on one day).
- Purchases ÷ sales by month against last year's ratio.
- The two group companies matched **ledger pair by ledger pair**.
  - Pairs are found by equal and opposite opening balances, then by brand words (KAL ↔ KERLA, SANDU, MW …).
    Admin can fix pairs in the settings file.
  - Each pair checks that the balances cancel out and that each side's bills are in the other's books.
- **The books agree with Tally**: every ledger's balance worked out from the vouchers received is compared with
  Tally's own closing. Ledgers that differ mean entries are missing on the desk.
- Fixes from real data:
  - **Tally's ledger opening is at the start of the current year**; earlier years run backwards from it.
  - "Primary" is Tally's top of the group tree, not a group.
  - Discounts given after tax on purchase bills are neither taxable value nor taxed.
  - Bills with two rates are checked rate ledger by rate ledger.
  - Renamed built-in voucher types ("Receipt BR") are read by their built-in name (agent 0.1.3).

## 4. Not checked on real data yet

Built and tested on **made-up data only**. Before going live (plan L-1 to L-5):

- **Tally XML field names**: company `AltVchId`, `AltMstId`, `BooksFrom`, `Destination` (data folder), ledger GST
  details, voucher type parent. These are TallyPrime's usual names but are not tried on the client's version.
  Run `status` and `once` on a restored copy first.
- **Bank statement and Marg layouts**: the readers find header rows by their words; each bank's and Marg's real
  export must be tried.
- **GSTR-2B JSON**: tried on the portal's documented layout, not on the clients' own files.
- Speed on the slowest client PC (B-11) and the Windows / RAM of the PCs (visit question V-3).
- The shared folder read by the Windows service on the client's network (workgroup or domain), and the
  automatic update on a real Windows PC (the swap and the service restart are tested only on Linux here).
- Loading a very large export: the import runs in one request (60 seconds on the website); a year of a busy
  company may need splitting with `-from`.

## 5. Known limits

**Marg's data.** Marg has no port like Tally's 9000. Today it comes from the daily export the client's staff put in
the shared folder. Ways to make it automatic, to be tried on the visit:
- Marg's own "export to Tally" (XML), scheduled if their version allows;
- reading Marg's data folder or its backup read-only (older Marg versions keep FoxPro tables);
- Marg's partner API, through the dealer.
Each needs the client's Marg version and one copy of the data folder or backup.


- The agent waits when Tally answers slowly, but does not detect someone typing in Tally.
- PDF bank statements are not read (save as `.xlsx` / CSV). Old `.xls` files are read (Excel 97-2003, as Marg saves
  them); a password-protected or older (Excel 5) `.xls` is not.
- Logs stay on the PC (`%ProgramData%\MVC Audit Agent\agent.log`).
- Voucher scans and transporter declarations are stored, not read.
- The problem list is a template in Hinglish, not written by Claude.

## 6. Running cost (estimate, 15-Dec-2026)

Two clients, 4 PCs each running the agent for both companies. Per month:

| Item | Extra | Why |
|---|---|---|
| Neon | about ₹0 | Audit data is in R2, not Neon. Agents never touch Neon: the key check is cached in Redis for 30 days (cleared at once when a client is switched off). Neon is used only for notifications (new points, 15-day report), a PC's version changing after an update, and staff opening pages — almost all inside office hours when Neon is awake anyway. |
| Cloudflare R2 | ₹0 | under 1 GB a year for both companies (books gzipped, documents); about 2–3 lakh reads (most of them the PCs reading the small "Check now" file every 3 minutes) and 30,000 writes a month, far under the free 10 million / 1 million. |
| Redis | ₹0 | about 9 commands per hourly contact: 25,000–55,000 commands a month (PCs on 12 or 24 hours), within free plans. |
| Vercel | ₹0 | 3,000–6,000 short hourly calls a month, plus the calls when staff press Check now, and at most ~20 automatic check runs a day; inside the included usage. |
| GitHub Actions | ₹0 | a build takes 2–3 minutes, only when Admin builds a version. |
| Claude | ₹0 | file exchange on claude.ai; no API. |

What would raise it: more clients (each adds about the same) or PCs left on all night (doubles the hourly
contacts). Pressing Check now often costs a few website calls each time, nothing more.

## 7. Tests

```bash
node --test tests/audit/engine.test.mjs tests/audit/issues.test.mjs tests/audit/auto.test.mjs tests/audit/marg.test.mjs
```

```bash
cd audit-agent && go test ./...
```

The agent's tests run it against a fake Tally and a fake website: first full pull, changes only, daily sweep,
another PC holding the lock, the website down (queue), the documents folder (set on the desk, one PC at a time,
reported when it cannot be opened), the share's local path, updates (a wrong SHA-256 refused and reported, the
right one installed, never an older one), the export file, UTF-16 answers from Tally, and that only export
requests ever reach Tally.
