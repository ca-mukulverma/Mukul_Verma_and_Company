# Internal Audit Desk: build list

Build status as of 13-Dec-2026 is in the last column. What was built and how to set it up: `docs/AUDIT_DESK.md`.

Status: **built, waiting for the test data** (section 4). This is MV's list of what to build. It covers the internal audit
and GST checking for **Advantage Marketing** (proprietorship of Vijay Deshmukh) and **Rudra Herbals Private
Limited** (company; Vijay Deshmukh is a director/shareholder), as set out in their SOP. The same desk is meant
to be reused for other audit clients with client-level settings.

MV's decisions so far (13-Dec-2026):

| # | Question | Decision |
|---|---|---|
| 1 | Cash book vouching | **Manual, by MVC staff at the client's office.** The app gives the voucher list. Staff tick each voucher and write any problem. Problems are passed to the client's staff. |
| 2 | Bank | The app checks that the bank is entered in Tally properly, with BRS and suspense. |
| 3 | Sales / purchase and other issues | Staff visit **every week**. Each open issue gets a **one-click Done / Not done**. If not done, staff write the reason. If the reason is not acceptable, Admin sees it in the **15-day report**. |
| 4 | Windows agent | Must be **very fast and light on any PC**. Otherwise the whole purpose is lost. |
| 5 | Marg | **Manual export for now.** Automating the Marg export is on this list (D-6). |
| 6 | Build order | **Build everything at once.** Test on a copy of the client's data at MVC first, then go live. |
| 7 | Client PCs | 3-4 PCs at the client's office. Any of them can hold the data. It can be kept in one fixed place if needed. |
| 8 | Tally and Marg versions | **To be checked** at the next visit. |
| 9 | GSTR-2B | **MVC downloads it** directly from the portal. |
| 10 | Talking to the client | **Only through MVC staff.** The app never messages the client by itself. |
| 11 | Other clients | Same desk, with client-level changes. |
| 12 | Agent type (13-Dec-2026) | **Native Windows agent**, not the Chrome extension. Must be fast and reliable. |
| 13 | Where Tally is open | **Any of the client's PCs** can have Tally open. The agent goes on every PC and works out which one to pull from (B-2). All PCs open **one shared Tally data folder** (MV, 13-Dec-2026), so every PC sees the same books. |
| 14 | Weekly visit staff | **The same staff member** each week. Staff change every **6-8 months**, so handover is built in (section 3A). |
| 15 | 15-day report | Goes to **Admin and the reviewer**. Either can **push** items from it to the staff member to work on (K-1). |
| 16 | Who sees reports | **Everything is internal to MVC.** Vijay Deshmukh and the client's staff see nothing directly: no login, no report, no link. Anything for the client goes through MVC staff (decision 10). |

---

## 1. What already exists in the MV app and is reused

A lot of this is already built for Gudakesa Desk and SG Desk. The audit desk should reuse it, not build it again.

| Already in the app | Where | Used for |
|---|---|---|
| Control Centre: client keys, daily reports, rules with an "applies from" date, software updates, support files | `docs/CONTROL_CENTRE.md` | Registering the two audit clients, pushing updates to the agent, checking it is alive |
| Tally extension (Chrome, reads Tally on port 9000, never alters or deletes) | `public/tally-extension`, `docs/ACCOUNTS.md` | Read-only pulls from Tally |
| Bank statement reader (Excel / CSV / PDF, incl. password PDFs) | `accounts-engine/gudakesa/gk/bank.py` | Bank checking |
| Bank double-entry guard (statement line vs Tally entry by amount, direction, date window) | `gk/bankdup.py` | "Is every bank line in Tally, and only once?" |
| Suspense items with status (UNKNOWN / ASK / ANSWERED / CLEARED) | `gk/suspense.py` | Suspense ageing and follow-up |
| Purchases vs GSTR-2B, RCM check | `gk/gst2b.py` | Purchase register vs 2B, RCM on transport |
| TDS check on the **Income-tax Act 2025** section numbers, from the Rules table | `gk/tdscheck.py` | 194J / 194C / 194A work (new numbering from FY 2026-27) |
| Daily self-check with exceptions OPEN / OK (reason) / QUERY / FIXED | `gk/checks.py` | The issue lifecycle in section 3 |
| Month close with "agreed figures" | `gk/close.py` | Freezing a period after audit |
| GSTR-2B JSON stored under the client's Compliance | `/api/desk/gst2b` | 2B is uploaded once and every check uses it |
| Staff / Reviewer access switches per client; data in R2, not Neon | `docs/ACCOUNTS_PLAN.md` | Same rules for the audit desk |

---

## 2. Build list

Every item starts as **To build**. MV ticks items off here as they are approved, built and tested.

### A. Set-up

| # | Item | Notes | Status |
|---|---|---|---|
| A-1 | New app **Audit Desk** in Control Centre (next to Gudakesa Desk and SG Desk) | Own code, e.g. `AUDIT_DESK` | Built |
| A-2 | Two **separate** audit clients: Advantage Marketing and Rudra Herbals Pvt Ltd | Separate GSTIN, Tally company, data folder in R2, contacts (Manish / Rashmi Sahoney), issues and reports. Nothing mixes, even when both companies sit on the same PC. | Built |
| A-3 | Staff / Reviewer access per audit client | As Accounts | Built |
| A-4 | **Client settings** (so other clients can use the desk) | Which checks are on; cash limit; BRS / suspense ageing days; TDS sections in use; RCM rate; accounts software (Tally / Marg / both); contacts | Built |
| A-5 | Consent letter / engagement letter for the agent and the data transfer, one per company | DPDP Act 2023 and ICAI confidentiality. Paperwork, not code. | To do |

### B. Windows agent ("Audit Agent")

The agent has to be fast on any PC: old Windows, low RAM, slow internet. Rules for it:

| # | Item | Notes | Status |
|---|---|---|---|
| B-1 | **Native Windows agent** (decided 13-Dec-2026) | Single small exe (about 10-15 MB), no Python or .NET to install. Runs as a Windows service: starts with Windows, no one has to open anything, restarts itself if it stops. | Built (exe about 7 MB) |
| B-2 | **Tally can be open on any PC** | The agent is on all 3-4 PCs. Once an hour (within 3 minutes after "Check now" on the desk) each copy checks, quietly, whether Tally is open on that PC with port 9000 on and which companies are loaded, and tells the server. | Built |
| B-2a | **Only one PC pulls at a time** | The server hands out a short "pull lock" per company. If Tally is open on two PCs, only one pulls; the other waits. If that PC shuts down mid-pull, the lock runs out in a few minutes and another PC carries on from the last saved point. | Built |
| B-2b | **No double data** | Every voucher is stored by Tally's own ID (GUID) and AlterID, so the same voucher pulled from two PCs is stored once, and an edited voucher replaces the old copy (the old copy is kept in history). | Built |
| B-2c | **Port 9000 set-up** | Tally on each PC needs F1 → Settings → Connectivity → acts as Server/Both, port 9000. The agent tells staff if a PC's Tally is open without it. | Built (`status` command; heartbeat shows Tally open or not) |
| B-3 | **Only pull what changed** | First pull is full. After that only vouchers and masters changed since the last pull, using Tally's AlterID. That keeps it fast. | Built (vouchers by AlterID; masters are sent whole each pull, small) |
| B-4 | **Never slow the client's work** | Low priority. Pulls in small batches. Stops if Tally is busy or the user is typing in Tally. Runs hourly, at set times (for example 13:30 and 18:30) and on "Check now". | Built, partly: low priority, waits when Tally answers slowly, hourly, set times and Check now. Does not detect typing. |
| B-5 | **Read-only** | Only Tally Export requests. No create, alter or delete, ever. | Built |
| B-6 | **Works offline** | Keeps a queue on the PC. Sends compressed and encrypted when the internet is back. | Built (queue on disk; gzip over HTTPS) |
| B-7 | **Drop folder** per company | For example `D:\MVC Audit\Advantage\` and `D:\MVC Audit\Rudra\`, with sub-folders: Marg Sales, Bank Statements, BRS, Vouchers (scans), TDS Declarations, Other. A file put there is uploaded and tagged to that company and month. | Built: one shared-drive folder per company, set on the desk (14-Dec-2026) |
| B-8 | **Missing-file alert** | "March bank statement for SBI not received" shows on the staff checklist (the staff member tells the client) | Built |
| B-9 | Heartbeat, auto-update, logs through Control Centre | Already exists for the other desks | Built: heartbeat; updates by themselves from Control Centre (or after MVC staff OK); every PC's version shown. Logs stay on the PC. |
| B-10 | Installer and first set-up | Key pasted once. Choose company → Tally company name and drop folder. | Built: settings file next to the exe, Run as administrator; nothing to type |
| B-11 | **Speed test** before going live | Target: incremental pull under 1 minute; CPU under 10%; under 100 MB RAM; on the slowest client PC | To test |
| B-12 | **Reliability** | Agent health per PC in Control Centre: last seen, last successful pull per company, errors. Alert to Admin if no successful pull for a company in 2 working days. A support log can be sent from the PC with one click. | Built, partly: health per PC on the client's Overview; 15-day report alerts. No one-click support log. |
| B-13 | **Same Tally data on every PC** | Answered (V-1): one shared data folder, so the books are the same on every PC and any PC's pull is valid. No comparison between PCs is needed. The agent only notes the data folder path each PC uses and warns if one PC ever opens a different folder (e.g. a local copy made by mistake). | Built |

### C. Cash book (staff visit)

| # | Item | Notes | Status |
|---|---|---|---|
| C-1 | **Voucher list for the period**, from Tally | Receipts and payments separately. Date, voucher no., party, ledger, amount, narration. | Built |
| C-2 | **Staff checklist on phone or tablet** | Each line: **Tick (OK)** or **Problem**. A problem has a type (no voucher / amount differs / no signature / wrong party / wrong expense / duplicate) and a note. A photo of the voucher is optional. | Built |
| C-3 | Works with poor internet at the client's office | Ticks are saved on the phone and sent later | Built |
| C-4 | **Auto flags before the visit** so staff check these first | Cash payments over Rs 10,000 (40A(3)); cash receipts of Rs 2 lakh or more (269ST); the same voucher no. or the same amount, party and date twice; negative cash on any day; opening balance not equal to the last audit's closing | Built |
| C-5 | **Cash count form** | Notes and coins by denomination, total, client staff present (name), time, photo. Compared with Tally's cash balance at that moment. Difference → issue. | Built |
| C-6 | **Problem list for the client's staff** | One list, ready to show or send (PDF / WhatsApp text in Hinglish), to Manish or Rashmi. **MVC staff send it**, the app does not (decision 10). | Built (Hinglish text to copy; no PDF) |
| C-7 | Progress | "312 of 340 vouchers checked, 9 problems" per period | Built |

### D. Bank

| # | Item | Notes | Status |
|---|---|---|---|
| D-1 | Statement line vs Tally bank ledger | Reuse the double-entry guard. Result per line: in Tally / not in Tally / in Tally twice / wrong ledger. | Built |
| D-2 | **Entry delay** | Days between the bank date and the Tally entry date. Flag over the limit in client settings. | Built |
| D-3 | **BRS from the data** | Book balance vs bank balance, with the open items: cheques issued not cleared, deposits not credited | Built |
| D-4 | **Ageing of BRS items** | Over 30 / 60 / 90 days flagged with the reason asked | Built |
| D-5 | **Suspense** | Every entry in the Suspense ledger, how old, and whether the total is going down or up month by month. A rising total is an observation for MV. | Built |
| D-6 | Bank statements arrive as Excel / PDF in the drop folder | Or net-banking download by the client's staff | Built, partly: Excel / CSV read; PDF statements not read |

### E. Sales and purchase registers, and weekly follow-up

| # | Item | Notes | Status |
|---|---|---|---|
| E-1 | Sales register checks | Taxable × rate = tax; CGST = SGST; inter-state only IGST (state code from the GSTIN); no CGST/SGST + IGST mix | Built |
| E-2 | Purchase register checks | Same tax checks | Built |
| E-3 | **Purchase register vs GSTR-2B** | Invoice no. (fuzzy match for typos), date, GSTIN, taxable value, tax. Lists: in 2B not in books; in books not in 2B; amount, tax, date or GSTIN different. **Reason shown for each**, not only the amount. ITC claimed on an invoice not in 2B is flagged. | Built |
| E-4 | **Weekly visit screen** | Every open issue (sales, purchase, bank, cash, GST, TDS, RCM, ledgers) in one list. Each has **one click: Done / Not done**. Not done → reason (short list + free text). | Built |
| E-5 | **"Done" is re-checked from the data** where possible | If staff mark a 2B difference as done, the next pull checks that it really cleared in Tally. If it didn't, it reopens. | Built (on the next run of the checks) |
| E-6 | **Reason accepted or not** | The reviewer marks a reason **OK** or **Not OK**. Not OK, or the same issue not done for 2 weeks, goes into the 15-day report. | Built |
| E-7 | Follow-up log per issue | Who asked whom, when, the answer (SOP: "kisse kya puchha, kab puchha, jawab aaya ya nahi") | Built |

### F. GST checking (MVC office)

| # | Item | Notes | Status |
|---|---|---|---|
| F-1 | Upload slots per month | Final sales, HSN summary, GSTR-1 sheet, Marg sales book. A tick shows when each has arrived. | Built |
| F-2 | **GSTR-2B download by MVC** | Through the GST extension / Compliance upload, as today. Stored once, used by E-3 and G-1. | Built, partly: uploaded on the Files tab; not yet taken from Compliance |
| F-3 | Final sales vs Marg sales book | Total, taxable, tax | Built |
| F-4 | HSN summary | B2B and B2C separately, rate by rate (5%, 12%, 18% …), against the books | Built |
| F-5 | GSTR-1 sheet | B2B invoices and credit notes one by one against the books; B2C against net sales (sales minus credit notes) | Built |
| F-6 | **Marg export: automate** (later; manual for now) | Options to check on their Marg version: Marg's scheduled Excel export; reading Marg's own data files; or the agent clicking through Marg's export screen at a set time. Needs the Marg version first. | Later |

### G. RCM and TDS

| # | Item | Notes | Status |
|---|---|---|---|
| G-1 | RCM on transport | Transport expenses from Tally vs 2B. In 2B → forward charge, just noted. Not in 2B → RCM working (party, amount, rate, RCM amount). Past months: paid or not. | Built |
| G-2 | TDS working | 194J (professional / technical), 194C (transport, with PAN and the declaration under 194C(6)), 194A (NBFC interest). New Income-tax Act 2025 section numbers kept next to the old names. Month, party, amount, section, rate, TDS, deposit date, challan. Due date the 7th of the next month. TDS Payable balance vs working. Deducted but not deposited and the reverse. | Built |
| G-3 | **FY 2026-27 TDS and RCM working (pending)** | First real job for the desk once the data copy is in | To do first |
| G-4 | Transporter PAN / declaration register | Scans in the drop folder, read by Claude, kept per transporter with the FY | Built, partly: list in client settings; scans not read |

### H. Balance Sheet and P&L ledger review

| # | Item | Notes | Status |
|---|---|---|---|
| H-1 | **Snapshot** of every ledger, its group and balance, at each audit | | Built |
| H-2 | Compare with the last snapshot | New ledgers; ledgers moved to another group; large changes in balance | Built |
| H-3 | **Wrong-group check by Claude** | For example a deposit, loan or personal expense sitting under Expenses. Claude only suggests; staff confirm. | Built (file exchange with Claude, no API) |

### I. Between the two companies (new; not in the SOP yet)

| # | Item | Notes | Status |
|---|---|---|---|
| I-1 | Balance of Advantage in Rudra's books vs Rudra in Advantage's books | Must agree; a difference becomes an issue | Built |
| I-2 | Sales / purchases between them, matched on both sides | | Built |
| I-3 | Related-party flags | Rudra: section 188, section 185 (loans to a director's concern), related-party disclosure. Advantage: 40A(2)(b). | Built |
| I-4 | Add a section to the SOP | Paperwork | To do |

### J. Claude's part

Claude does **not** do the arithmetic or the matching; the code does, so every result can be repeated. Claude:

| # | Item | Status |
|---|---|---|
| J-1 | Reads scanned vouchers, bills, bank PDFs and declarations | Not built |
| J-2 | Explains each difference in plain words ("invoice number typed as 1123 instead of 1132") | Built by the desk itself (reason shown per difference) |
| J-3 | Suggests TDS section, expense type and ledger group from the narration | Partly: TDS section from ledger names by rules |
| J-4 | Drafts the problem list for client staff (Hinglish) and the observation report for MV | Built as a template (not by Claude) |
| J-5 | Judges whether a reason given is believable, as a hint to the reviewer (the reviewer decides) | Not built |
| J-6 | Uses the API on terms where client data is not kept or used for training | Not needed: file exchange, no API |

### K. Reports

| # | Item | Notes | Status |
|---|---|---|---|
| K-1 | **15-day report to Admin and the reviewer** | Per company: issues opened / closed; reasons marked Not OK; issues open over 2 weeks; suspense trend; cash count result; BRS old items; agent health (last pull, missing files). Shown in the app and sent as a notification. | Built |
| K-1a | **Push to staff** from the report | Admin or the reviewer ticks items in the report → **Push to staff** with an optional note and a target date. The staff member gets a notification; the items go to the top of the next visit list, marked "pushed". The report shows whether pushed items were done. | Built |
| K-2 | Visit report | After each visit: what was checked, problems found, pending | Built (on the visit list and in the 15-day report) |
| K-3 | Observation report for MV | Every observation with voucher no., date, amount, the client's answer (SOP rule) | Partly: the issue list keeps answers; no separate report |
| K-4 | SOP checklist screen | The 11 checklist items of the SOP, ticked automatically when the check is complete for the period | Built |

### L. Testing and going live

| # | Item | Status |
|---|---|---|
| L-1 | Get the test data (section 4) | To do |
| L-2 | Restore the Tally copy on an MVC PC; run every check; compare with what staff found by hand | To do |
| L-3 | Speed test of the agent on the slowest client PC (B-11) | To do |
| L-4 | One month in parallel: staff do it the old way and the desk shows its result; differences explained | To do |
| L-5 | Install on the client's PCs; first full pull; switch on the 15-day report | To do |

---

## 3. How an issue moves (every section uses this)

```
Found (by a check, or by staff on a visit)
  → OPEN  → shown on the next weekly visit
      → staff: Done          → re-checked from the next data pull → CLOSED (or back to OPEN)
      → staff: Not done + reason
            → reviewer: reason OK      → stays open, next visit
            → reviewer: reason Not OK  → in the 15-day report to Admin
      → open for 2+ weeks              → in the 15-day report to Admin
```

The app never contacts the client. The problem lists are for MVC staff to show or send.

## 3A. Staff handover (every 6-8 months)

Issues belong to the **client**, not to a person. When Admin changes the staff member for a client:

- every open issue moves to the new person with its full history (what was found, asked, answered, reasons);
- the app makes a **handover sheet**: open issues by section, oldest first; pending work (e.g. TDS months not
  done); the client's contacts and habits noted by the old staff member; the last cash count and last visit;
- the old staff member can add notes to the sheet before leaving; the new one marks it read;
- for the first 2 visits the reviewer sees both names on the visit report;
- the old staff member keeps read-only access for 30 days (Admin can switch it off earlier).

---

## 4. What MVC needs for the test

From the client (through staff):

1. **Tally backup** of both companies (Gateway → Data → Backup), FY 2025-26 and FY 2026-27 to date.
2. **Tally version** (Help / F1 → About, e.g. TallyPrime 7.1) and **Marg version** (Help → About).
3. **Marg exports** for 2-3 months: sales book, final sales, HSN summary, the GSTR-1 sheet they send us.
4. **Bank statements** (Excel or CSV if possible, else PDF) of every bank account, and their BRS, for the same months.
5. **Scans of 20-30 vouchers** (receipts and payments), including a few bad ones, to test the reading.
6. **Transporter PAN / declarations** and the **NBFC loan** details (lender, rate, interest per month).
7. **About the PCs**: how many, Windows version, RAM, which PC holds the Tally data, whether Tally runs as a server
   for the others, where Marg is installed, internet type. Is Chrome on them?
8. Signed consent for the agent (A-5).

From MVC:

9. **GSTR-2B JSON** of both GSTINs for the same months (downloaded by MVC).
10. The **last audit**: closing cash, observation list, the ledger list with groups (for H-2).
11. **What staff found by hand** for the test months, to compare against the desk.
12. MV's numbers for the client settings: cash limit, BRS / suspense ageing days, entry-delay days, when a
    "not done" counts as stuck (2 weeks?), who gets the 15-day report.

---

## 5. Open points for MV

Decided 13-Dec-2026: native agent; Tally on any PC; same staff, changed every 6-8 months; 15-day report to
Admin and reviewer with push to staff; everything internal (Vijay Deshmukh sees nothing directly).

### To ask at the next client visit

Staff note the answers here; Claude asks MV again until they are filled in.

| # | Question | Why it matters | Answer |
|---|---|---|---|
| V-1 | Do all PCs open **one shared Tally data folder**, or does **each PC keep its own copy** of the company? If own copies, which PC's books are the final ones? | B-13: with separate copies the books can differ between PCs, and the agent must know which one counts | **Shared folder on all PCs** (13-Dec-2026) |
| V-2 | Tally version on each PC (F1 → About) and Marg version | Agent set-up, F-6 | *pending: at the visit* |
| V-3 | Windows version and RAM of each PC; is internet always on? | B-11 speed target | Internet: **always on** (13-Dec-2026). Windows and RAM: *pending: at the visit* |
| V-4 | Can port 9000 be switched on in Tally on every PC? | B-2c | **Yes**, the agent can be set up on every PC (13-Dec-2026) |
