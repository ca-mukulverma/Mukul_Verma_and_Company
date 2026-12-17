# Internal Audit (formerly "Audit Desk"): change notes

Status: collecting points only. Nothing has been built yet.

## 1. Rename
- Rename **"Audit Desk"** to **"Internal Audit"** everywhere in the app.

## 2. UI redesign
- The current UI looks plain and a little dull. It needs to look more professional and attractive.
- Staff and users should be able to move around the whole app easily.

## 3. Top tabs: clearer names and short descriptions
- Current tabs: Overview, Visit List, Cash Vouching, Cash Count, Parties, Opening, Workings, Files, Reports, and others.
- The names are short but too generic. Users can't always tell what a tab is for or what it will show.
- Rename the tabs so their purpose is clear.
- Show a short explanation at the top of each tab describing what it does and what happens there.

## 4. Visit List: group similar queries
- Example: Advantage Marketing currently shows **4,052 queries**. Many of them are the same kind of query repeated, for example:
  - Cash balance negative on 6 April, then on 3 April, and so on.
  - GST 2B vs books difference: bills in books but not in 2B, and bills in 2B but not in books, listed one by one.
- **Keep:** each query listed separately and marked separately. This works well.
- **Add:** a filter or category tabs that group similar queries. Clicking a category shows only that type of query.
- Goal: staff can clear one type of query at a time, and the screen shows a few categories with counts instead of a single list of 4,000+ items.

## 5. GST queries: remove from the Visit List
- The GST section already shows everything: in 2B but not in books, in books but not in 2B, and cleared.
- These are handled by staff only and should be cleared as soon as possible. Anything still open goes into the report every 15 days.
- **Change:** don't show these GST mismatch queries in the Visit List as well. Remove them from there.

## 6. GSTR-3B working: redo the logic
- **Current (wrong):** bills in 2B but not in books are held back until entered.
- **Required:**
  1. Prepare the 3B working **as per books**: sales, taxable value, tax, everything.
  2. Take the **input tax credit as per GSTR-2B**, everything in 2B, with nothing held back.
  3. Compare this working with the **3B actually filed**.
  4. Show the differences between filed 3B and books clearly, so staff can resolve them quickly.

## 7. GSTR-1: odd B2C Small rates
- B2C Small shows effective rates of **5.22%** and **10.63%**. These aren't valid GST rates.
- To check: are these wrong tax rates on bills, or a blended figure (bills mixing 5%, 12% and 18%, or rounding)?
- **Required:** flag every bill with an invalid or wrong tax rate as a query, listed bill by bill, so the bills can be corrected quickly.

## 8. GSTR-1: books vs filed return
- Match the GSTR-1 working from books against the **GSTR-1 actually filed**, month by month.
- Show the differences. Staff must find out the reason and record a remark for **every month** that has a difference.
- The remark should ideally list the bill-wise differences, but a plain comment is allowed. Show staff a prompt or warning asking them to put the bill-wise differences in the remark.

## 9. Send and download from every tab
- Every tab (Debtors and all the others) needs buttons to:
  - **Email** the party.
  - **Download** as Excel and as PDF.
  - **Share on WhatsApp** when needed.
- ⚠ This changes an earlier design decision. The code currently says "nothing ever goes to the client, everything is internal to MVC" (`src/lib/audit/notify.ts`, decision 16).

## 10. Dr / Cr everywhere
- Show every opening and closing balance as **Dr / Cr**, not as plus / minus figures.

## 11. New ledgers tab
- One tab listing **every new ledger created in Tally**, under any group.
- Purpose: check whether GST, RCM, TDS and similar apply to each new ledger.
- Build on the existing ledger snapshot comparison ("New ledger since the last audit").

## 12. Explain plus and minus
- In any tab that still uses plus and minus figures, say at the top what minus means and what plus means.

## 13. Move Purchase register vs GSTR-2B
- Move it from Workings into the **GST** section as its own tab, with proper difference columns, so all GST work happens in one place.

## 14. TDS working
- The user thinks the current TDS working is picking up wrong figures. An explanation of how it works today was given in chat.
- **Do not change the TDS working yet.** The user will set up the right method first.

## 15. Two companies, ledger by ledger: drill-down
- When a ledger pair shows a difference, clicking it should open an entry-wise summary:
  - entries to **add to / remove from our ledger**;
  - entries to **add to / remove from Rudra's ledger**.
- Goal: action can be taken on each ledger and it can be corrected.

## 16. Explain sections
- Explain what "Ledgers that do not agree with Tally" means (done in chat).
- Every working section should carry a short description of what it does.

## 17. Professional report format
- Use a clean, professional format for creating and sending reports.
- The report lists the queries found. Any query **corrected by the report date is marked as corrected**.

## 18. Questions answered in chat
- What the ledger snapshot is for, and what "Ledger review with Claude" does.

## 19. Daily follow-up of the previous day's work (new feature)
- Each day the app checks the **previous day's entries** and lists what needs correcting (suspense entries, other issues).
- The list goes to the **client's staff** by email or WhatsApp, asking them to fix it.
- The next day the app checks whether those items were fixed. Anything still open is included again, **escalated**.

---
## Status (17 Dec 2026)
Built and pushed: points 1-13 and 15-19 (see docs/AUDIT_DESK.md section 2A).
Decisions from the user: filed returns come from Compliance (button to Compliance → Downloads when not there);
email from the app's mailbox as "Audit-CA Mukul Verma"; WhatsApp by the simple method; nothing sent without a
click; the daily follow-up is read by staff before sending; escalation = "not done again" with the count, not to
the owner.
Not done: point 14 (TDS working), waiting for the firm's method.
