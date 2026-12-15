# MVC Audit Agent (Windows)

Runs on each PC at an internal-audit client's office. It reads TallyPrime **read-only** (export requests on
port 9000 only, never import/alter/delete) and the client's shared documents folder, and sends them to the
MV Company website's Audit Desk. Full description and set-up: `../docs/AUDIT_DESK.md`.

- Any PC can have Tally open; the website gives a pull lock to one PC at a time.
- First pull: last and this financial year, month by month. After that: only vouchers changed since the
  last AlterID, plus a once-a-day sweep of this year's voucher GUIDs (to catch deletions).
- Runs at below-normal priority and waits longer when Tally answers slowly (someone is working in it).
- If the internet drops, what it would send is queued on disk and sent later.
- **Documents folder**: set on the desk (client → Settings), not on the PCs. Sub-folders are made from the
  website's list. New or changed files are uploaded once (SHA-256); Excel's `~$` lock files are skipped. On the
  PC that holds the share, the share's local path is used.
- After sending changes or files it tells the desk, which runs the checks and notifies MVC staff.
- **Once an hour** it contacts the website. In between, every 3 minutes, it reads the desk's small "Check now" file
  straight from storage (a link from the last contact; no key, no website call). When MVC staff pressed
  **Check now**, it does the hourly round at once for that client.
- **Updates itself**: Admin builds and publishes a version in Control Centre → Updates; every PC installs it
  within the hour (or within about 3 minutes after MVC staff press Update now, for clients set to "ask") and
  reports its version.

## Installing (nothing to type)

Make `MVCAuditAgent.json` once (one key per client company; both companies can sit in one agent):

```json
{
  "server": "https://mvcompany.vercel.app",
  "clients": [
    { "key": "mvcd_..." },
    { "key": "mvcd_..." }
  ]
}
```

Put it next to `MVCAuditAgent.exe` (e.g. on the client's shared drive). On each PC: right-click the exe →
**Run as administrator**. It takes the settings, copies itself to `C:\Program Files\MVC Audit Agent\`, installs
the service "MVC Audit Agent" (starts with Windows) and shows "Connected: <client>".

Tally on every PC: F1 > Settings > Connectivity > "TallyPrime acts as" Both, port 9000.

## Commands (run as administrator)

```
MVCAuditAgent.exe status     is Tally open here, which companies, which data folder
MVCAuditAgent.exe once       one round now, shows what happened
MVCAuditAgent.exe setup      write the settings by hand instead of MVCAuditAgent.json
MVCAuditAgent.exe export     save the company open in Tally to a file (testing on a copy; no internet, no key)
                             (a week of vouchers at a time; when Tally is slow, smaller parts down to a day; -days 3)
MVCAuditAgent.exe uninstall  remove the service
```

Settings and log: `%ProgramData%\MVC Audit Agent\` (`config.json`, `agent.log`, `update.json`).

## Building

Normally from the admin app (Control Centre → Updates → Audit Agent → Build), which runs
`../.github/workflows/audit-agent.yml`. By hand: `./build.sh 0.2.0`.

## Not yet checked on a real Tally

The XML field names (company AltVchId/AltMstId/BooksFrom/Destination, ledger GST details, voucher type
parent) are TallyPrime's usual names but have not been tried on the client's version yet. Check with
`status` and `export` on a copy of the data first.
