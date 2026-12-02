# GST chain: GSTR-1 → GSTR-2B → GSTR-3B → check after filing

The GST desk's three workbenches, connected inside Compliance so each step
takes what the earlier one produced:

1. **GSTR-1 Workbench** (see [GSTR1_WORKBENCH.md](GSTR1_WORKBENCH.md)): registers
   to Universal Working and GST utility. Filed.
2. **GSTR-2B Reconciliation**, one per month: the portal's 2B against the
   purchase register, ITC and RCM choices per bill, the lists to send, then
   **Finalise**.
3. **GSTR-3B Workbench**: fills itself from 1 and 2, adjustments with
   comments, set-off, **Finalise**.
4. **After filing**: the filed GSTR-1 and GSTR-3B (read from their PDFs, as
   before) are checked against the finalised workings, and differences are
   highlighted.

Each tool is the desk's own HTML page, served from `public/gst-tools/` (2B
and 3B) and `public/gstr1-workbench/` (GSTR-1), with the work saved the same
way as the GSTR-1 Workbench:
- saved as you go;
- one person, in one tab, edits at a time;
- uploaded files are kept until the GSTR-3B is filed;
- the finalised result is kept for good.

## Where to find it

- **Compliance → a client's GSTR-3B period**: one row per month of the period
  shows **GSTR-2B <month>** with its stage (Not started / In progress /
  Finalised) and **Open 2B reconciliation**. Below that is **Open GSTR-3B
  Workbench**. A quarterly (QRMP) 3B shows its three months.
- **Clients → a client → GSTR-2B tab**: open any month's 2B (the *same*
  reconciliation Compliance uses), see past months, and the client's bills
  record (below). Use it to reconcile a month on its own, outside the
  return. Whatever is done here is what the 3B for that month picks up.

## GSTR-2B reconciliation

1. Opens with the party and month filled in. Upload the **Tally purchase
   register** (one or more files; check the column mapping) and the
   **GSTR-2B**: the portal's **JSON** (as the GST extension downloads it) or
   its **Excel**.
2. **Reconcile**. The desk's matching works as before: GSTIN + supplier invoice
   number, then "probable" matches.
3. **ITC & RCM (prima facie)**: every bill gets a suggested choice, which staff
   can change.

   | The bill | Suggested |
   |---|---|
   | In 2B and in the books | Take ITC |
   | In 2B, not in the books | **Defer** (4B(2)) until it is entered |
   | 2B says ITC not available | Fixed: not available (4D), nothing to choose |
   | 2B reverse-charge section | Fixed: RCM (the 3B counts it) |
   | In the books, not in 2B | Fixed: no ITC (not in 2B) |
   | In the books, supplier unregistered, tax in the books | **RCM** ticked |

   The ITC choices are Take, **Ineligible** (Sec 17(5), Rule 38/42/43 → 4B(1))
   and **Defer** (→ 4B(2), reclaimed later as 4D(1)). The filters show the bills
   with a choice, those staff changed, the ineligible, deferred and RCM bills;
   a choice can be set for all bills shown.
4. **Lists**:
   - **In 2B, not in the books**: to be entered in Tally.
   - **In the books, not in 2B**: the supplier hasn't shown the bill in its
     GSTR-1.

   Each list can be:
   - **downloaded** (Excel);
   - **emailed to the client** (from the firm's Gmail, with the Excel);
   - sent on **WhatsApp to the client** (the list as text; WhatsApp opens with
     it, press Send);
   - **pushed to the Desk**, when the client has one linked in Control Centre.
     The Excel arrives in the Desk's feed with the WhatsApp files, so the
     Desk needs no update.

   The not-in-2B list can also go to **each supplier** by WhatsApp or email.
   Type the number or email once and it is remembered for that client. Each
   send is noted in the GSTR-3B period's history.
5. **Finalise 2B → GSTR-3B**: keeps the result and the choices' totals for the
   3B, and updates the client's bills record. Changing it later needs
   **un-finalise** (then finalise again).

## The bills record

On the client's GSTR-2B tab, kept across months:

- **To enter in Tally**: in a 2B, not in the books. It closes by itself when a
  later finalised reconciliation finds it in the purchase register. Next time,
  give the purchase register from the start of the year, so bills entered
  since are found.
- **Not in GSTR-2B yet**: in the books, not reported by the supplier. It closes
  by itself when a later 2B shows it (a supplier reporting late).
- **ITC deferred**: closes when a GSTR-3B reclaims it.
- **Done (6 months)**: what closed, how ("found", "reclaimed", "by hand"),
  when and by whom.

Bills are matched by GSTIN + document type + invoice number without spaces,
symbols or leading zeros. A bill whose number was changed shows up as a
"probable match" and stays open: **Mark done** closes it by hand, and **Open
again** undoes that. Lists can be downloaded as CSV.

## GSTR-3B workbench

The first time it opens, it fills itself:
- **Universal Working**: rebuilt from the saved GSTR-1 working(s) of the
  period. For QRMP with monthly IFF, the months are joined. If the GSTR-1 was
  not done in the workbench, upload the Universal Working by hand.
- **GSTR-2B**: each month's 2B files from its reconciliation.
- **From the 2B choices**:
  - ineligible bills → 4B(1);
  - deferred bills → 4B(2);
  - RCM bills from the books → "Other RCM" (tax and taxable).
- **Opening balances**: the previous finalised GSTR-3B's closing credit and
  cash.
- **GSTR-1A**: if one was filed for the period, its total is shown. Fill its
  change head-wise in the new **GSTR-1A** rows; it adjusts the output tax and
  the 3.1(a) taxable value.
- **Deferred ITC from earlier months**: tick the bills to reclaim now. Their
  tax goes to 4D(1), and they close in the bills record when the 3B is
  finalised.

**Pichhle steps se dobara bharo** fills again if the 2B or GSTR-1 changed later.

**Comments**: every figure entered or changed needs a comment before
Finalise. That covers opening balances, reversals, reclaim, other ITC and
RCM, GSTR-1A, and options switched from their default. Figures filled from
the chain come with a comment already written, which can be edited. The
comments are kept with the finalised 3B.

**Finalise GSTR-3B** keeps:
- the summary: 3.1 liability, Table 4, payment and closing balances;
- the figures the filed return is checked against;
- every adjustment with its comment.

The closing balances become the next 3B's opening.

## Check after filing

When the GSTR-1 or GSTR-3B is marked filed and its PDF is uploaded (Compliance
reads the figures from the PDF, as before), the item's window shows **Filed
return vs working**:

| Return | Compared |
|---|---|
| GSTR-1 | taxable value and total tax, against the GSTR-1 workbench |
| GSTR-3B | 3.1(a) taxable, outward tax, ITC claimed (4C), RCM tax, tax paid in cash, against the finalised 3B |

Any difference above ₹1 is highlighted.

## Who can do what

- **2B**: the GSTR-3B team (or Admins and Partners) edit; everyone with
  Compliance access can view. It becomes view-only when the GSTR-3B covering
  the month is filed.
- **3B**: the GSTR-3B team; view-only once filed.
- One person, in one tab, edits at a time; anyone else sees who is working on
  it. This is the same lock as the GSTR-1 Workbench.

## Files and storage

- **While working**: uploaded files are in R2 under
  `clients/<client>/gst-tools/<tool>/raw/`.
- **After the 3B is filed**: the daily job deletes the 2B months' and the 3B's
  uploaded files. What stays:
  - each finalised result: `summary` in Neon, plus `working.json.gz` in R2
    (the 2B reconciliation rows and choices; the 3B summary and inputs);
  - the bills record.
- **Size**: a 2B's compact result is tens of KB; the bills record adds a few
  MB a year for 200 clients.

## Training

**Compliance → Training** is shown to Admin, and to anyone who is the trainer
of a session.

1. **Admin** creates a session: title, topic (GSTR-1, GSTR-2B, GSTR-3B or all
   three), the **trainer**, and notes.
2. **The trainer** opens a **practice period**: the party as in the files,
   optional GSTIN, the month, and Quarterly for QRMP. They then open its GSTR-1,
   each month's GSTR-2B and the GSTR-3B, uploading real files and doing the
   whole process in front of the others. The steps chain exactly as in
   Compliance, within the session (same party and period).
3. Practice work is **separate**: it doesn't touch the client's real periods,
   the bills record, reminders or billing. **Nothing is sent**: the lists can
   only be downloaded.
4. **Complete & delete** (the trainer or Admin) deletes the session with all
   its work and files.

## A new version of a tool

```bash
node scripts/gst-tools-patch.mjs gstr2b path/to/GSTR-2B_Reconciliation.html v2
```

```bash
node scripts/gst-tools-patch.mjs gstr3b path/to/GSTR-3B_Workbench_v3.html v3
```

- These write `public/gst-tools/gstr2b-v2.html` or `gstr3b-v3.html`. If the
  new version changed code a patch relies on, the script stops and names that
  patch.
- Then add the version to `PAGES` and `CURRENT_VERSION` in `src/lib/gst-tools.ts`.
- **Keep the old pages**: work started on a version keeps opening in it.

## For developers

- **Tables**:
  - `GstTool`: one per 2B month (scope `c:<client>:2B:<YYYY-MM>`), per 3B
    period (`i:<item>`), and per training tool (`t:…`).
  - `GstToolFile`.
  - `PurchaseBill`: the bills record.
  - `SupplierContact`.
  - `TrainingSession`.
- **Server**:
  - `src/lib/gst-tools.ts`: find or create, access, lock (user + tab token, as
    for GSTR-1), files, the page's view, the chain, the daily clean-up,
    deleting a training session.
  - `src/lib/purchase-bills.ts`: the bills record.
  - `pushDeskFile` in `src/lib/wa-intake.ts`.
- **API**:
  - `/api/gst-tools/open` (redirects to the page; `?tool=` for an existing one).
  - `/api/gst-tools/[id]`: GET to open; POST `lock`, `release`, `save`, `file`,
    `file_done`, `file_remove`, `working_url`, `working`, `finalise`,
    `unfinalise`.
  - `/api/gst-tools/[id]/chain`.
  - `/api/gst-tools/[id]/send`.
  - `/api/gst-tools/status?item=` (the item window).
  - `/api/clients/[id]/gst2b`.
  - `/api/training`, `/api/training/[id]`.
- **Pages**:
  - `public/gst-tools/gstr2b-v1.html` and `gstr3b-v2.html`, patched by
    `scripts/gst-tools-patch.mjs`.
  - `core-1.js`: saving, lock, uploads, read-only, the portal's 2B JSON → the
    rows the pages read.
  - `gstr2b-1.js`: restore, choices, lists, send, finalise.
  - `gstr3b-1.js`: restore, chain auto-fill, comments, finalise, filed summary.
  - The 3B patch adds the GSTR-1A rows and a `liabAdj` input to the 3B
    calculation.
  - The GSTR-1 page uses `bridge-2.js`. It also takes `?tool=` (training, via
    `/api/gst-tools`), and `?embed=1` loads it silently so the 3B page can
    rebuild a saved GSTR-1 working with that version's own engine and
    template.
  - All `.js` files there are cached for a year: a changed one gets a new name.
- **UI**:
  - `src/components/compliance/gst-chain.tsx`: the item window's 2B/3B block
    and filed-vs-working check.
  - `src/components/clients/client-gst2b-tab.tsx`.
  - `src/components/compliance/training-panel.tsx`.
- **Test**: `node --test tests/gst-tools/e2e.test.mjs` (Chromium, with
  stand-ins for the API and R2).
