# City Motors: Sales & Recovery portal (prototype)

A web portal, opened with a link from any phone or computer, showing for every
salesman the **targets**, the **sales** and the **recovery**, taken from Tally.
Click a salesman to see their parties, and a party to see its ledger.

Prototype scope (more can be added in Settings, with no code change):

| Branch (Tally company) | Salesman groups |
|---|---|
| City Motors Govindpura 2023 | Amar, Faizal, Rohit, Ziyab |
| City Motors Gwalior | AMIT, JITENDRA, MANOJ, ROHIT |

## How it works

```
 Tally PC                                   Online (Vercel)                    Anyone with the link
 TallyPrime ◄── Tally connector ──HTTPS──►  portal + database (Neon)  ◄─────  owner's password
  port 9000      (read only)                 Redis (Refresh now checks)
```

- The **portal** runs on Vercel at a link like `https://citymotors-portal.vercel.app`, and
  is opened with the owner's password.
- The **Tally connector** runs on the PC where TallyPrime is open. It reads the salesman
  groups, their party ledgers and the vouchers on them (export requests only:
  **nothing is ever written into Tally**) and sends them to the portal:
  - at **11:30, 1:00, 4:00 and 7:00 pm** (changeable in Settings). If the PC was off at a
    time, it sends as soon as it is started;
  - on **Refresh now** in the portal, within about a minute (in office hours,
    9:30 am–8:30 pm, changeable). It checks Redis once a minute, so the database is not
    woken. Without Redis it checks the database every 10 minutes instead;
  - on pressing **Enter** in its window.
- The first update of the day reads everything from *Read vouchers from* (1 Apr 2025);
  later ones read only last month and this month, so Tally is not slowed down.
- If Tally is closed or a company is not open, the portal shows the branch in red with the
  reason, and keeps the last figures.

### What is counted

| Figure | From Tally |
|---|---|
| **Sales** | Debits to the party in *Sales* vouchers (and any voucher type made under Sales). Bill value with GST by default; can be switched to taxable value in Settings. |
| **Returns** | Credits to the party in *Credit Note* vouchers. **Net sales = Sales − Returns**; the sales target is measured on net sales. |
| **Recovery** | Credits to the party in *Receipt* vouchers (and types made under Receipt). |
| Other credits / debits | Journals (discounts, write-offs, TDS…). Shown, not counted as recovery. |
| **Outstanding** | The party's balance, by age (0–30, 31–60, 61–90, 90+ days), taking payments against the oldest bills first. |
| Cancelled and optional vouchers | Left out. |

### Targets

Targets → month → each salesman's **sales** and **recovery** target (`250000`, `2.5L` or
`1.2Cr`). A week, day, quarter, year or own dates use the month targets shared out by days
(*pro-rata*), unless a week is given its own target. The black mark on each bar is how
much of the period has gone by: green on track, amber a little behind, red well behind.

## Putting it online (once)

1. **Vercel** → Add New → Project → import this GitHub repository.
   - **Root Directory**: `city-motors-portal`
   - **Framework Preset**: Other
   - **Environment Variables**: `OWNER_PASSWORD` = the password for the portal
   - Deploy.
2. In the new project: **Storage** → Create → **Neon** (Postgres) → connect it to the
   project. This sets `DATABASE_URL`.
3. **Storage** → Create → **Upstash for Redis** → connect it to the project. This sets
   `KV_REST_API_URL` and `KV_REST_API_TOKEN` (for *Refresh now* within a minute).
4. **Deployments** → ⋯ on the latest → **Redeploy**, so the new settings are used.
5. Open the link Vercel shows, log in, and you see **DEMO DATA** (made-up figures).

The project deploys from the repository's production branch (normally `main`).

## Connecting the Tally PC (once)

1. TallyPrime: F1 (Help) → Settings → Connectivity → *TallyPrime acts as* **Both**
   (or Server), port **9000**. Open both companies and keep them open.
2. Install **Node.js** (LTS) from https://nodejs.org.
3. On that PC, open the portal → **Settings** → **Download the Tally connector**. Unzip
   it (e.g. to `C:\citymotors-connector`) and double-click **start-connector.bat**. Keep
   the window open (minimised is fine).
4. Within a few minutes the figures appear and *DEMO DATA* goes away. Settings shows
   each branch's last update, and any salesman group not found in Tally.
5. To start it with Windows: Win+R → `shell:startup` → put a shortcut to
   `start-connector.bat` there.

The download holds the PC's own key. Downloading again makes a new key and the old
connector stops, so only one PC sends.

## Running everything on one PC (no Vercel)

`node server.js` runs the portal at http://localhost:8080, keeping its data in `data/`
(set `OWNER_PASSWORD` to ask for a password). The connector can then be downloaded from
it the same way.

## For developers

| Part | File |
|---|---|
| API (Web `Request → Response`), used on Vercel and locally | `lib/app.js` |
| Vercel entry; static files from `public/` | `api/index.js`, `vercel.json` |
| Local server | `server.js` |
| Storage: Postgres (`cm_kv` table, gzipped JSON) or files | `lib/store.js` |
| Redis (Upstash REST) for the connector's quick checks | `lib/redis.js` |
| Figures: targets, sales, recovery, ageing, trends | `lib/report.js` |
| Demo data | `lib/demo.js` |
| Tally connector (downloaded as a zip with its key) | `connector/` (`tally.js` reads Tally) |
| Screens (plain JavaScript, no build step) | `public/` |
| Tests: Tally reading against a stand-in TallyPrime; the whole chain online | `npm test` |

Environment: `OWNER_PASSWORD`, `DATABASE_URL` (or `POSTGRES_URL`), `KV_REST_API_URL` +
`KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` + `_TOKEN`), optional `SESSION_SECRET`;
locally also `PORT`, `CM_DATA_DIR`.
