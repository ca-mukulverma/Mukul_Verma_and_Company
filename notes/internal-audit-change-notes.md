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
