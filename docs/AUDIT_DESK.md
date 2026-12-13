# Audit Desk (internal audit of clients)

What was built from `docs/INTERNAL_AUDIT_PLAN.md`, and how to set it up. The first clients are
**Advantage Marketing** (proprietorship) and **Rudra Herbals Private Limited** (company), as in their SOP. Other
clients use the same desk through their client settings.

Everything is internal to MVC. The client (and Vijay Deshmukh) sees nothing. The app never messages the client:
staff copy the problem list and give it to the accounts team themselves.

## 1. The parts

| Part | Where | What it does |
|---|---|---|
| Windows agent | `audit-agent/` (Go) | On every PC at the client's office. Reads Tally **read-only** (export requests on port 9000 only) and the drop folder, and sends both to the website. |
| Agent API | `src/app/api/audit/agent/[action]` | `hello`, `heartbeat`, `lock`, `masters`, `vouchers`, `sweep`, `file`, `file-done`. Key = the client's Control Centre key (app "Audit Agent"). |
| Check engine | `src/lib/audit/*.ts` | Pure functions: cash, bank / BRS / suspense, registers, GSTR-2B, GSTR-1 / HSN / Marg, RCM, TDS, ledgers, the two companies. Tests in `tests/audit/`. |
| Storage | Cloudflare R2, `audit/<CODE>/…` | Books, files, issues, vouching lists, cash counts, visits, reports, handover sheets. Nothing in Neon (keeps it asleep). Redis keeps the agent heartbeats and the pull lock. |
| Staff API | `src/app/api/audit/[code]/[section]` | Everything the screens do (list at the top of the file). |
| Screens | `/dashboard/audit`, `/dashboard/audit/<CODE>` | Menu "Audit Desk" (Accounts group, shortcut g i). |
| 15-day report | daily cron step `audit-15-day-reports` | Makes the report for each half-month and sends it to Admin and the reviewer. |

## 2. Screens

`/dashboard/audit`: a card per client allotted to you. Admin also sees clients from Control Centre not set up yet
(**Set up**) and the table of who works on which client (Staff / Reviewer).

`/dashboard/audit/<CODE>`, tabs:

- **Overview**: open points, agent health per PC (last seen, Tally open, version, data folder warning), last pull,
  **Pull now**, **Run checks** for a period, the SOP checklist for the month and the files still needed.
- **Visit list**: **Start today's visit**, then each point **Done** or **Not done** (with the reason), the client's
  answer, notes. The reviewer: **Reason OK / not OK**, **Push to staff** (note, date), close, reopen. Tick points
  and press **Problem list** for the Hinglish text to give the accounts team (the points are logged as asked).
  **Add a point** for something found on the visit.
- **Cash vouching**: make the list for a period from Tally's cash entries (flags first: 40A(3), 269ST, duplicates,
  no narration, round amounts). Each line **Seen** or **Problem** (type, note, photo). Marks are kept on the phone
  and sent in batches, so a weak signal loses nothing. A problem goes on the visit list; marking it Seen later closes it.
- **Cash count**: notes and coins, who was present, photo; compared with Tally's cash at the last pull. A
  difference over ₹1 goes on the visit list as high.
- **Workings**: the last run's BRS per bank, suspense ageing and trend, purchase register vs GSTR-2B, TDS by month
  and by bill, RCM on transport, the two companies' accounts.
- **Files**: upload (GSTR-2B JSON, statements, Marg exports …), fix the month / kind / bank of a file.
- **Reports**: the 15-day reports; the reviewer can make one now and send it.
- **Handover**: Admin hands the client to new staff; open points move; the earlier person reads for 30 days.
- **Settings**: client settings (Admin), ledger snapshot, and the ledger review with Claude (download file +
  prompt, paste Claude's answer: each point goes on the visit list).

Who can do what: Staff mark and add; the reviewer and Admin also judge reasons, push, close, make reports and
snapshots; Admin changes settings and hands over. Earlier staff after a handover read only.

## 3. Setting up a client

1. **Control Centre** → add the client with the app **Audit Agent** (code e.g. `ADVANTAGE`, `RUDRA`). Copy the key.
2. **Audit Desk** → **Set up**. The two SOP clients start with their kind, contacts and partner company.
3. **Settings** tab: check the Tally company name (exactly as in Tally), GSTIN, limits, transport ledgers.
4. Allot staff and the reviewer on the Audit Desk page.
5. On **every** PC at the client's office (as administrator), with `MVCAuditAgent.exe` from Control Centre → Updates:
   - In Tally: F1 → Settings → Connectivity → acts as **Both**, port **9000**.
   - `MVCAuditAgent.exe setup` (website, the key of each company, the drop folder of each company),
     `MVCAuditAgent.exe status` (Tally seen?), `MVCAuditAgent.exe once` (one round now),
     `MVCAuditAgent.exe install` (Windows service, starts with Windows).
6. The first pull brings last year and this year month by month; the Overview shows "first full pull not
   finished" until then. After that only changes come, plus one sweep a day for deleted vouchers.

Building and publishing the agent: `audit-agent/README.md` (`./build.sh 0.1.0`, then publish the exe as a
release asset of the agent repo, `GITHUB_AUDIT_AGENT_REPO`, default `ca-mukulverma/audit-agent`).

## 4. Not checked on real data yet

Built and tested on **made-up data only**. Before going live (plan L-1 to L-5):

- **Tally XML field names**: company `AltVchId`, `AltMstId`, `BooksFrom`, `Destination` (data folder), ledger GST
  details, voucher type parent. These are TallyPrime's usual names but are not tried on the client's version.
  Run `status` and `once` on a restored copy first.
- **Bank statement and Marg layouts**: the readers find header rows by their words; each bank's and Marg's real
  export must be tried.
- **GSTR-2B JSON**: tried on the portal's documented layout, not on the clients' own files.
- Speed on the slowest client PC (B-11) and the Windows / RAM of the PCs (visit question V-3).

## 5. Known limits

- The agent waits when Tally answers slowly, but does not detect someone typing in Tally.
- PDF bank statements and old `.xls` files are not read (save as `.xlsx` / CSV).
- No installer wizard: set-up is the console `setup` command.
- Logs stay on the PC (`%ProgramData%\MVC Audit Agent\agent.log`).
- Voucher scans and transporter declarations are stored, not read.
- The problem list is a template in Hinglish, not written by Claude.

## 6. Tests

```bash
node --test tests/audit/engine.test.mjs tests/audit/issues.test.mjs
```

```bash
cd audit-agent && go test ./...
```

The agent's tests run it against a fake Tally and a fake website: first full pull, changes only, daily sweep,
another PC holding the lock, the website down (queue), the drop folder, UTF-16 answers from Tally, and that only
export requests ever reach Tally.
