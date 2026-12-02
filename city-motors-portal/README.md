# City Motors: Sales & Recovery portal (prototype)

A web portal for the owner of City Motors (Maruti parts dealer) showing, for every
salesman, the **targets**, the **sales** and the **recovery**, read straight from
Tally. Click a salesman to see their parties, and a party to see its ledger.

Prototype scope:

| Branch (Tally company) | Salesman groups |
|---|---|
| City Motors Govindpura 2023 | Amar, Faizal, Rohit, Ziyab |
| City Motors Gwalior | AMIT, JITENDRA, MANOJ, ROHIT |

More branches and salesmen can be added later in **Settings**, with no code change.

## How it works

```
 TallyPrime (port 9000)  ──XML, read-only──►  this portal (node server.js)  ──►  browser / phone
   each branch's company                       keeps a copy in data/*.json
```

- In each branch's company, every **salesman is a group** (e.g. *Amar*) holding the
  ledgers of the parties they look after. Sub-groups under a salesman's group count
  as theirs too.
- The portal asks Tally (Export requests only; **nothing is ever written into Tally**)
  for those groups, their party ledgers and every voucher on those ledgers, from the
  *Read vouchers from* date (1 Apr 2025 by default) to today.
- Tally is read at **10:30, 13:30, 16:30 and 19:30** (changeable) and on
  **Refresh from Tally**. One company is read at a time. If Tally is closed or the
  company is not open, the top bar turns red with the reason and the last good
  figures stay on screen.

### What is counted

| Figure | From Tally |
|---|---|
| **Sales** | Debits to the party in vouchers of type *Sales* (and any voucher type made under Sales, e.g. "Sales GST"). Bill value with GST by default; can be switched to taxable value (the lines to ledgers under *Sales Accounts*) in Settings. |
| **Returns** | Credits to the party in *Credit Note* vouchers. **Net sales = Sales − Returns**, and the sales target is measured on net sales. |
| **Recovery** | Credits to the party in *Receipt* vouchers (and types made under Receipt). |
| Other credits / debits | Journals (discounts, write-offs, TDS…) and anything else. Shown, but not counted as recovery. |
| **Outstanding** | The party's balance; split by age (0–30, 31–60, 61–90, 90+ days), taking payments against the oldest bills first. |
| Cancelled and optional vouchers | Left out. |

### Targets

Targets → choose the month → enter each salesman's **sales** and **recovery**
target (you can type `250000`, `2.5L` or `1.2Cr`). *Copy last month's targets*
fills the month from the one before.

- A **month** shows the month's target.
- A **week** (Monday–Sunday), **day**, **quarter**, **year** or **dates** use the month
  targets shared out by days (marked *pro-rata*), unless a week is given its own
  target in *Week targets*.
- On every bar, the black mark shows how much of the period has gone by: green is on
  track, amber is a little behind, red is well behind.

### Screens

- **Dashboard**: totals and the two branches; the salesmen table (target, net sales, %,
  recovery target, recovered, %, outstanding, over 90 days, bills, parties billed);
  the last 12 months against targets. Day / Week / Month / Quarter / Year / Dates,
  and arrows to step back and forward.
- **Salesman**: the same figures for one salesman; their **parties** (opening, sales,
  received, outstanding with ageing, last receipt, *chase* flag for 90-day dues with no
  receipt in 60 days); every **bill and receipt**; month by month. Download to Excel (CSV).
- **Party**: the ledger as in Tally (date, particulars, vch type, vch no., debit,
  credit, running balance, narration), ageing, month by month; print or download.
- **Settings**: Tally PC and port, branches and salesman groups, read times, sales
  basis, an optional portal password, and **Check the Tally connection**.

## Running it

### See it now with made-up figures

Needs [Node.js](https://nodejs.org) 18 or later (no packages to install).

```bash
node server.js
```

Open http://localhost:8080. It starts in **Demo** mode (yellow *DEMO DATA* badge)
with invented parties and figures, so the screens can be shown without Tally.

### On the Tally PC, with the real figures

1. **TallyPrime**: F1 (Help) → Settings → Connectivity → *TallyPrime acts as*
   **Server** (or Both), port **9000**. Open both companies (*City Motors
   Govindpura 2023* and *City Motors Gwalior*), and keep them open.
2. Install Node.js (LTS) from https://nodejs.org.
3. Copy this `city-motors-portal` folder to the PC and double-click
   **`start-portal.bat`**. The portal opens in the browser. Keep the black window open.
4. **Settings** → *Figures from* **Tally** → check that the company names are
   exactly as in Tally (Gateway of Tally shows them) → **Save settings** →
   **Check the Tally connection**. Each salesman group should show ✓.
5. Press **Refresh from Tally**. The first read takes a few minutes (one month of
   vouchers at a time). Then set the **Targets**.

Other computers in the office can open `http://<Tally PC's IP>:8080`. Set a
**portal password** in Settings before doing that.

Demo figures and targets are kept apart from the real ones, so switching back and
forth loses nothing.

### Settings and data

Everything is kept in `data/` next to the app: `settings.json`, the Tally copy per
branch (`snapshot-tally-*.json`), `targets-tally.json`, `sync-status.json`. Back up
`targets-tally.json`; the rest can be read again from Tally.

Environment: `PORT` (default 8080), `CM_DATA_DIR` (default `./data`).

## Next steps (after the prototype)

- **Owner on the phone from anywhere**: put the portal on a cloud server and have the
  Tally PC send the figures up (the read part, `lib/tally.js`, stays the same), with
  a login per person.
- **Salesman logins** that show only their own parties, targets and dues.
- More branches and salesmen (Settings), and the group company.
- Item / part-wise sales, collections promised vs received, daily WhatsApp summary to
  the owner and to each salesman.

## For developers

| Part | File |
|---|---|
| Reading Tally (XML over HTTP, export only) | `lib/tally.js` |
| Figures: targets, sales, recovery, ageing, trends | `lib/report.js` |
| Storage (JSON files) and default settings | `lib/store.js` |
| Demo data | `lib/demo.js` |
| Web server, API, read schedule | `server.js` |
| Screens (plain JavaScript, no build step) | `public/` |
| Tests, against a stand-in TallyPrime | `test/tally.test.js` (`npm test`) |
