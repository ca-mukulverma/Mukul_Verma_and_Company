# MVC Audit Agent (Windows)

Runs on each PC at an internal-audit client's office. It reads TallyPrime **read-only** (export requests on
port 9000 only, never import/alter/delete) and the client's drop folder, and sends them to the MV Company
website's Audit Desk. Full design: `../docs/INTERNAL_AUDIT_PLAN.md`, set-up: `../docs/AUDIT_DESK.md`.

- Any PC can have Tally open; the website gives a pull lock to one PC at a time.
- First pull: last and this financial year, month by month. After that: only vouchers changed since the
  last AlterID, plus a once-a-day sweep of this year's voucher GUIDs (to catch deletions).
- Runs at below-normal priority, waits longer when Tally answers slowly (someone is working in it).
- If the internet drops, what it would send is queued on disk and sent later.
- Drop folder: sub-folders made from the website's list (Bank Statements/<bank>, GSTR-2B, Marg Sales, ...).
  A new or changed file is uploaded once (SHA-256), Excel's `~$` lock files are skipped.
- Updates itself from Control Centre > Updates (checks every 3 hours, SHA-256 checked).

## Build

```bash
./build.sh 0.1.0
```

## On the client PC (as administrator)

```
MVCAuditAgent.exe setup      website, the client key(s) from Control Centre (app "Audit Agent"), drop folder
MVCAuditAgent.exe status     is Tally open here, which companies, which data folder
MVCAuditAgent.exe once       one round now, shows what happened
MVCAuditAgent.exe install    install the service "MVC Audit Agent" (starts with Windows)
```

Settings and log: `%ProgramData%\MVC Audit Agent\` (`config.json`, `agent.log`).

Example `config.json` (one key per client company; both companies can sit in one agent):

```json
{
  "server": "https://mvcompany.vercel.app",
  "tallyUrl": "http://localhost:9000",
  "clients": [
    { "key": "mvcd_...", "dropFolder": "D:\\MVC Audit\\Advantage Marketing" },
    { "key": "mvcd_...", "dropFolder": "D:\\MVC Audit\\Rudra Herbals" }
  ]
}
```

Tally: F1 > Settings > Connectivity > "TallyPrime acts as" Both / Server, port 9000.

## Not yet checked on a real Tally

The XML field names (company AltVchId/AltMstId/BooksFrom/Destination, ledger GST details, voucher type
parent) are TallyPrime's usual names but have not been tried on the client's version yet. Check with
`status` and `once` on a copy of the data first.
