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
