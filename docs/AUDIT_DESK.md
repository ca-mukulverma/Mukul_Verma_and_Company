# Audit Desk (internal audit of clients)

What was built from `docs/INTERNAL_AUDIT_PLAN.md`, and how to set it up. The first clients are
**Advantage Marketing** (proprietorship) and **Rudra Herbals Private Limited** (company), as in their SOP. Other
clients use the same desk through their client settings.

Everything is internal to MVC. The client (and Vijay Deshmukh) sees nothing. The app never messages the client:
staff copy the problem list and give it to the accounts team themselves.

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
| Screens | `/dashboard/audit`, `/dashboard/audit/<CODE>` | Menu "Audit Desk" (Accounts group, shortcut g i). |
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

## 3. Setting up a client

1. **Control Centre** → add the client with the app **Audit Agent** (code e.g. `ADVANTAGE`, `RUDRA`). Note the key.
2. **Audit Desk** → **Set up**. The two SOP clients start with their kind, contacts and partner company.
3. **Settings** tab: the Tally company name (exactly as in Tally), GSTIN, limits, transport ledgers, and the
   **shared documents folder** as the client's PCs see it, e.g. `\\ACCOUNTS-PC\MVC Audit\Advantage`. The agent
   makes the sub-folders there (Bank Statements\<each bank>, GSTR-2B, Marg Sales, Final Sales, HSN Summary,
   GSTR-1 Sheet, BRS, Vouchers, TDS Declarations, Other).
4. Allot staff and the reviewer on the Audit Desk page.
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
  - Open ones stay on the visit list; older than 30 days, they become high.
- **Mail**: tick bills, tick the client's staff (contacts with an email) and press **Send**.
  - It goes from the firm's existing Gmail (`EMAIL_USER`) as **"Audit - Mukul Verma"**.
  - Each bill keeps when it was mailed, and the desk keeps who sent what to whom.
  - Nothing goes to the client unless MVC staff press Send.

**GSTR-3B working**
- Output tax from Tally's sales less credit notes.
- Input tax:
  - the month's 2B for bills that are in the books;
  - plus earlier 2B bills entered this month (cleared);
  - bills in 2B but not in the books are **held back**.
- RCM is paid in cash and taken back as credit.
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
- After filing, the **GSTR-1 JSON kept in Compliance** for the month is used by itself (or one loaded on Files →
  GSTR-1 filed (JSON)). It is compared with Marg bill by bill (B2B, credit notes) and in total (B2C). Every
  difference is a point.
- A 2B or filed GSTR-1 in Compliance also counts as "there" in the Overview's list of files still needed.

**Marg's back-dated changes**
- Every Marg sales book that comes in is compared with the one before. Bills of earlier dates **added, changed or
  removed** become high points, and the visit staff, reviewer and Admin are told.
- The client's staff then correct Tally, and the GSTR-1 if it is filed.
- Ways to get Marg's data without the daily export: section 5.

## 3B. Debtors and creditors (Parties tab)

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

## 3B-2. Opening check (Opening tab)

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
- PDF bank statements and old `.xls` files are not read (save as `.xlsx` / CSV).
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
node --test tests/audit/engine.test.mjs tests/audit/issues.test.mjs tests/audit/auto.test.mjs
```

```bash
cd audit-agent && go test ./...
```

The agent's tests run it against a fake Tally and a fake website: first full pull, changes only, daily sweep,
another PC holding the lock, the website down (queue), the documents folder (set on the desk, one PC at a time,
reported when it cannot be opened), the share's local path, updates (a wrong SHA-256 refused and reported, the
right one installed, never an older one), the export file, UTF-16 answers from Tally, and that only export
requests ever reach Tally.
