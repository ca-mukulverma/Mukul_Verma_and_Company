# GSTR-1 Workbench

The GST desk's GSTR-1 Workbench (Tally registers and e-invoice files to the
Universal Working, the 3B outward summary and the GST offline utility), opened
from a GSTR-1 period in Compliance. The work is saved against that client and
period, so staff can stop and carry on later, from any PC. It is kept until the
period's GSTR-3B is filed. After that only a compact copy of the final working
stays, for the GSTR-3B and GSTR-2B steps that will build on it.

## Using it

1. **Compliance → the client's GSTR-1 period → Open GSTR-1 Workbench**. It opens
   in a new tab with the party name, GSTIN, home state and return period filled
   in. A quarterly (QRMP) GSTR-1 opens with the quarter's last month.
2. Work as usual: e-invoicing yes or no, upload the registers, check the
   column mapping, then **Process & reconcile**, download the Universal Working
   and make the GST utility. The "Working → Utility" mode works the same way.
3. Everything is saved as you go. Each upload and removal is saved at once,
   other changes within about 30 seconds, and the bar at the top shows
   "Saved 4:12 pm by Ramesh". **Save draft** saves straight away.
4. Close the tab whenever you like. Next time, **Open GSTR-1 Workbench**
   reopens the same files, choices and column mapping, and processes again
   where it was processed.

### Two people on the same period

The first person to open it works on it. Anyone else who opens it sees
**"Ramesh is working on this since 11:40 am. You can view and download only."**
They see the files and results and can download the working and utility, but
change nothing. Once the first person closes the tab, the period is free; if
their browser just stops (a PC switched off), it frees itself after about 2
minutes. **Check again** reloads the page. There is no take-over button.

The lock belongs to the browser tab. Reloading that tab keeps it; the same
person opening the period in a second tab or on another PC sees it view-only
("You have this open in another tab"). If the first tab's browser crashed
rather than closing, the period frees itself after about 2 minutes.

If someone else gets the period while a page was left open (for example, after
its PC slept for a while), that page stops saving and says who has it.

Only the GSTR-1 team, Admins and Partners can change the work; others can view it.

### After filing

When the GSTR-1 is marked filed, the button in Compliance becomes **View final
working**. It shows the final working read-only, from the saved compact copy:
errors and warnings, the 3B summary, the HSN summary, and the GST utility to
download. **Download Universal Working** makes the Excel file again from the
saved data, with the same workbench version it was made on. If the filing is
undone, the work can be edited again (as long as the files are still kept).

## What is kept, and for how long

| What | Where | Kept until |
|---|---|---|
| Uploaded files (registers, e-invoice files, HSN and document summaries, a universal working, a utility template) | Cloudflare R2, `clients/<client>/gstr1-workbench/<period>/raw/` | The GSTR-3B covering the period is filed |
| Choices (way of working, party details, e-invoicing, column mapping, which files are in which box) | Neon, `Gstr1Workbench.state` | Always (a few KB) |
| Compact final working: the register lines, e-invoice rows, errors and warnings (gzipped JSON, not the Excel) | R2, `working.json.gz` | Always (about 30–100 KB a period) |
| GSTR-3B Table 3.1 figures and counts | Neon, `Gstr1Workbench.summary` | Always |

- A file removed or replaced in the workbench is deleted straight away.
- The daily job deletes the uploaded files once the GSTR-1 is filed **and** the
  GSTR-3B covering that period is filed (or marked not required). For a monthly
  return, that is that month's 3B. For QRMP, it is the quarterly 3B, so all
  three months' files go together. A client with no GSTR-3B work in the app
  keeps the files until 60 days after the GSTR-1 was filed.
- The Universal Working Excel and the GST utility are not stored: both are made
  again from the compact working when downloaded. A rebuilt Universal Working
  matches the one downloaded at the time, cell for cell (the test checks this).
- Deleting a compliance period deletes its saved work in Neon. Its R2 files
  stay under the client's folder (Fresh start clears them).

**Size, 200 clients:** about 1–2 GB of uploaded files at any time (only
periods whose 3B isn't filed yet), plus about 100–250 MB a year of compact
workings. Both fit in R2's free 10 GB for many years. The Neon tables grow by
a few tens of MB a year.

## Neon usage

The open page renews its lock every 45 seconds and saves at most every 30
seconds while someone is typing. That keeps the database awake while a
workbench is open, but only during office work, when it is usually awake
anyway. A page that is closed sends one last request. Viewing someone else's
work writes nothing.

## A new workbench version

When the GST desk makes a new version (say v7):

```bash
node scripts/gstr1-workbench-patch.mjs path/to/GSTR-1_Workbench_v7.html v7
```

This writes `public/gstr1-workbench/v7.html` with the save hooks and the bridge
script added. If the new version changed code the patch relies on, the script
stops and names the patch to update. Then:

- set `CURRENT_WORKBENCH_VERSION` to `"v7"` and add `"v7"` to
  `WORKBENCH_VERSIONS` in `src/lib/gstr1-workbench.ts`;
- **keep `v6.html`**: periods started on v6 keep opening in v6, and their
  saved workings are rebuilt with it;
- add a test case to `tests/gstr1-workbench/e2e.test.mjs` if needed.

The saved choices and the compact working are read only by the version that
made them, so a new version can change its internals freely. A period started
on v6 stays on v6 until it is filed.

## For developers

- Page: `public/gstr1-workbench/<version>.html` (the desk's file, patched by
  `scripts/gstr1-workbench-patch.mjs`), loading `public/gstr1-workbench/bridge-2.js`
  (bridge-1.js stays for browsers that still have the old page; bridge-2 also opens training tools and the hidden `?embed=1` mode).
  The patch adds `window.WBHook` calls (`fileAdded`, `fileRemoved`, `processed`),
  keeps the register lines in `A.result.lines`, and exposes the workbench's
  functions as `window.WB`. Static `.js` files are cached for a year
  (`src/middleware.ts`), so a changed bridge gets a new name (`bridge-2.js`) and
  `BRIDGE` in the patch script.
- Server: `src/lib/gstr1-workbench.ts` (lock, view, files, the daily clean-up
  `purgeFiledWorkbenchFiles`); API `src/app/api/compliance/gstr1-workbench/[itemId]`
  (GET to open; POST `lock`, `release`, `save`, `file`, `file_done`,
  `file_remove`, `working_url`, `working`) and `[itemId]/open` (redirects to the
  period's version). Every change needs the edit lock (409 `lockLost` otherwise).
  The lock is the user plus a token the page keeps in `sessionStorage` for the
  tab (`lockToken`), sent as `?token=` when opening and in every POST.
- Files go between the browser and R2 directly with signed links (no Vercel
  4.5 MB limit). The compact working is uploaded gzipped, or plain if the
  bucket's CORS policy doesn't allow `Content-Encoding`.
- Tables: `Gstr1Workbench` (one per GSTR-1 period) and `Gstr1WorkbenchFile`.
- Button: `src/components/compliance/item-dialog.tsx` (GSTR-1 items that aren't
  past periods).
- Test: `node --test tests/gstr1-workbench/` (Chromium, with stand-ins for the
  API and R2).

## For the GSTR-3B and GSTR-2B steps

These are built: see [GST_CHAIN.md](GST_CHAIN.md). The GSTR-3B rebuilds the Universal Working from the compact working below.


They read `Gstr1Workbench.summary` for the GSTR-1 period(s) of the 3B period:
`table31` is the workbench's `summary3B` (B2B, B2C, credit and debit notes, net
3.1(a), nil/exempt, non-GST, Table 3.2 by state), with `month`, `einv`, `lines`,
`documents`, `errors` and `warnings`. For line-level detail they can read the
compact working (`working.json.gz`: `lines`, `einvRows`, `ecdnrRows`, `issues`,
`home`, `party`, `period`, `aato`).
