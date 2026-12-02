# City Motors

**City Motors** (menu → Office → City Motors, **Admin only**) is a module for a
client, City Motors, a Maruti parts dealer with a Tally company per branch.
Each salesman has a group in Tally holding the ledgers of the parties they sell
to. The module shows, for every salesman, the **target**, the **sales** and the
**recovery**, from City Motors' Tally, and lets Admin open their parties and
their ledgers.

For now (prototype) it covers:

| Branch | Tally company | Salesman groups |
|---|---|---|
| Govindpura | City Motors Govindpura 2023 | Amar, Faizal, Rohit, Ziyab |
| Gwalior | City Motors Gwalior | AMIT, JITENDRA, MANOJ, ROHIT |

More branches and salesmen are added in **City Motors → Settings**, with no
code change. Later the module can move to its own link
(`city-motors-portal/`, the standalone version, uses the same connector and
figures).

## Screens

- **Salesmen**: choose **Day**, **Week** (Monday–Sunday), **Month**,
  **Quarter**, **Year (FY)** or your own **Dates**, and a branch or both.
  - the totals: net sales and recovery against the targets, outstanding and the
    part over 90 days, parties billed;
  - each branch;
  - each salesman: sales target, net sales, %, recovery target, recovered, %,
    outstanding, over 90 days, bills, parties billed. Columns sort on a click;
  - the last 12 months against the targets.

  The % is green when it is at least the share of the period gone by (the dark
  mark on each bar), amber when a little behind, red when well behind.
- **A salesman** (click a row): the same figures, then
  - **Parties**: opening, sales, received, other credits, outstanding by age
    (0–30, 31–60, 61–90, 90+ days), last receipt, last bill. A party with dues
    over 90 days and no receipt for 60 days is marked **chase**. Search, and
    *only parties with dues over 90 days*. Download as CSV (opens in Excel);
  - **Bills and receipts** of the period;
  - **Month by month** against the targets.
- **A party** (click a party): the ledger as in Tally (Date, Particulars, Vch
  type, Vch no., Debit, Credit, running balance; narration on request), ageing,
  month by month. Print or download.
- **Targets**: each salesman's sales and recovery target for a month (amounts
  typed as `250000`, `2.5L` or `1.2Cr`); *Copy last month's targets*. A week,
  day or any other period uses the month targets shared out by days (marked
  *pro-rata*), unless a week has its own target (optional, below).
- **Settings**: the Tally PC, how sales are counted, the update times, office
  hours, and the branches and salesman groups.

## What is counted

| Figure | From Tally |
|---|---|
| **Sales** | Debits to the party in vouchers of type *Sales* (and any voucher type made under Sales). Bill value with GST by default; Settings can switch to taxable value (the lines to ledgers under *Sales Accounts*). |
| **Returns** | Credits to the party in *Credit Note* vouchers. **Net sales = sales − returns**, and the sales target is measured on net sales. |
| **Recovery** | Credits to the party in *Receipt* vouchers (and types made under Receipt). |
| Other credits / debits | Journals (discounts, write-offs, TDS…) and anything else. Shown, not counted as recovery. |
| **Outstanding** | The party's balance, by age, taking payments against the oldest bills first. |
| Cancelled and optional vouchers | Left out. |

A salesman's parties are the ledgers in their group and in the groups under it,
whatever their depth.

## How the data gets here

City Motors' Tally PC runs the **City Motors Tally connector** (a small Node.js
program, `city-motors-portal/connector/`). It only *reads* from Tally (Export
requests over Tally's XML port 9000): the salesman groups, their ledgers with
closing balances, the voucher types, and the vouchers on those ledgers. Nothing
else leaves the PC, and nothing is written into Tally.

- It sends at **11:30 am, 1:00 pm, 4:00 pm and 7:00 pm IST** (changeable in
  Settings). If the PC was off at a time, it sends as soon as it starts.
- **Refresh now** (top of every City Motors screen): the connector checks once
  a minute in office hours (9:30 am–8:30 pm, changeable) and sends within
  about a minute. The page shows the new figures when they come.
- The first update of a day reads everything from *Read vouchers from*
  (1 Apr 2025); later ones read only last month and this month, so Tally is not
  slowed down.
- If Tally is closed or a company is not open, the branch turns red with the
  reason, and the last figures stay. Groups not found in Tally are listed.

### Setting it up (Admin, once, on City Motors' Tally PC)

1. TallyPrime: F1 → Settings → Connectivity → *TallyPrime acts as* **Both**
   (or Server), port **9000**. Open both companies and keep them open.
2. Install **Node.js** (LTS) from nodejs.org.
3. Sign in to the MVC portal on that PC → **City Motors → Settings → Download
   the Tally connector**. Unzip it and double-click **start-connector.bat**.
   Keep the window open (minimised is fine). To start it with Windows, put a
   shortcut to it in `shell:startup`.
4. Within a few minutes Settings shows each branch's update time.

The download holds a key for that PC. Downloading again makes a new key and
the connector already on the PC stops (the page asks first).

## Cost

- **Neon:** one row per branch with its party ledgers (gzipped), plus settings,
  targets and the update status: well under a few MB. The connector's
  once-a-minute check is answered from **Redis** (`citymotors:*`) and never
  wakes the database. Only the four updates a day, Refresh now, and opening
  City Motors read or write it.

## For developers

| Part | Where |
|---|---|
| Page | `/dashboard/city-motors?view=salesman\|party\|targets\|settings&p=day\|week\|month\|quarter\|fy\|custom&d=&from=&to=&b=` (`src/app/dashboard/city-motors/page.tsx`, `src/components/city-motors/*`) |
| API (Admin) | `/api/city-motors/{status,overview,salesman,party,targets,settings,sync,connector/download}` |
| API (Tally PC, `Authorization: Bearer cmk_…`) | `GET connector/poll` (Redis only), `GET connector/config`, `POST connector/upload` (gzipped JSON), `POST connector/error` |
| Code | `src/lib/city-motors/server.ts` (storage, routes), `report.ts` (figures), `shared.ts` (types, defaults), `zip.ts` |
| Connector | `city-motors-portal/connector/` (`tally.js` reads Tally; put into the download with its key; `next.config.ts` traces it) |
| Table | `CityMotorsData` (key → gzipped JSON: `settings`, `targets`, `status`, `connector`, `snap:<branch>`) |
| Tests | `tests/city-motors/e2e.test.mjs`: the connector as downloaded, beside a stand-in TallyPrime, sending to the app on a test database; `city-motors-portal`: `npm test` (reading Tally, the figures) |
