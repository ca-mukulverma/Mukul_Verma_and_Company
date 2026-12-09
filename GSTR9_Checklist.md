# GSTR-9 Filing Checklist (Staff, before final review)

**Client name:** ____________________ **GSTIN:** ____________________ **Financial year:** ________
**Prepared by:** ____________________ **Date:** ____________ **Reviewed by:** ____________________

> Purpose: collect all the data and finish every possible check **before** the final review with Sir.
> Tick each point, write remarks, and attach the working file.

---

## Point 1: Download and consolidate all returns in one place

| # | Item | Data / document needed | Where to enter it (path in our GST download system) | Checks staff must do | Done ✓ / Remarks |
|---|---|---|---|---|---|
| 1.1 | GSTR-1 (JSON) | GSTR-1 JSON for all 12 months / quarters (April to March) | **Current year tab → Download** (system downloads automatically) | All periods downloaded, none missing. GSTIN and FY are correct. | |
| 1.2 | GSTR-1A | GSTR-1A for every period it was filed | **Current year tab → Download** (system downloads automatically) | Check which periods have a GSTR-1A, and download each one. | |
| 1.3 | GSTR-3B | GSTR-3B for all 12 months / quarters | **Current year tab → Download** (system downloads automatically) | All periods downloaded. Filing status = Filed. Note the filing date of each. | |
| 1.4 | GSTR-2B | GSTR-2B for all 12 months / quarters | **Current year tab → Download** (system downloads automatically) | All periods downloaded, none missing. | |
| 1.5 | Others ("everything") | *[To be confirmed: see the open questions below]* | **Current year tab → Download** (system downloads automatically) | | |
| 1.6 | Consolidation | All of the above in one place in the system | **Current year tab → Download** (system downloads automatically) | Count of periods loaded = 12 (or 4 for quarterly filers) for each return. | |

---

## Point 2: Pre-filled GSTR-9, previously filed GSTR-9 and GSTR-8A

| # | Item | Download from (GST portal) | Upload to (our system) | Checks staff must do | Done ✓ / Remarks |
|---|---|---|---|---|---|
| 2.1 | Pre-filled GSTR-9 (system computed) | GST portal → Login → **Services → Returns → Annual Return** → select FY → **GSTR-9: Prepare Online** → answer the questionnaire → **Download GSTR-9 System Computed Summary (PDF)** and/or **Download JSON** | **Return tab → GSTR-9 → Pre-filled option** | Correct GSTIN and FY. The file opens or imports without error. Download date is noted (the pre-filled data changes if any return or amendment is filed later). | |
| 2.2 | Previously filed GSTR-9 *(only if one exists)* | GST portal → **Services → Returns → Annual Return** → select FY → **GSTR-9 → View** → **Download (PDF)**. *Alternative:* Services → Returns → **Track Return Status** → Return type: GSTR-9 → FY → View | **Return tab → GSTR-9 → same location** (upload the PDF) | Note the ARN and date of filing. If there is no filed GSTR-9, write "Not applicable" in Remarks. | |
| 2.3 | GSTR-8A (Table 8A: ITC as per GSTR-2B) | GST portal → **Services → Returns → Annual Return** → select FY → **GSTR-9: Prepare Online** → **Download Table 8A Document Details** (Excel) | **Return tab → GSTR-9 → same location** (upload the 8A file) | Correct GSTIN and FY. The file opens without error. Total ITC in the 8A file = the Table 8A figure in the pre-filled GSTR-9. | |
| 2.4 | Confirmation | — | Return tab → GSTR-9 | All files (pre-filled GSTR-9, filed GSTR-9 PDF if any, and 8A) are visible in the system against the correct client and FY. | |

---

## Point 3: Download next year's returns (April to October of the following year)

> Example: for **FY 2025-26**, download returns for **April 2026 to October 2026**.
> Why: amendments, missed invoices and ITC for the current FY that were reported in next year's returns are shown in **Tables 10, 11, 12, 13 and 14** of GSTR-9.

| # | Item | Data / document needed | Where to enter it (our system) | Checks staff must do | Done ✓ / Remarks |
|---|---|---|---|---|---|
| 3.1 | Next-year returns | GSTR-1 / GSTR-1A, GSTR-3B and GSTR-2B for April to October of the next FY | **Next year tab → Download** (system downloads automatically) | All 7 months (April to October) are downloaded, none missing. FY on the tab = next FY. | |
| 3.2 | Confirmation | — | Next year tab | Count of periods loaded = 7 for each return (or the matching quarters for quarterly filers). | |

---

## Point 4: Import books data from Tally *(only if the client's books are in Tally)*

> If the client's books are **not** in Tally, write "Not applicable – books in ________" in Remarks and move on.

| # | Step | Where (our system) | What to do | Checks staff must do | Done ✓ / Remarks |
|---|---|---|---|---|---|
| 4.1 | Connect the company | **Books → Tally → Add a company → Connect company** | Tally must be open, with the client's company loaded. | The company name and GSTIN match the client. The FY in Tally = the FY being filed. Books for the year are complete (all entries passed). | |
| 4.2 | Read the data | **Books → Tally → Read from company** | Wait until reading is complete. | No error message. The period read covers the full FY (April to March). | |
| 4.3 | Mapping | **Books → Tally → Mapping** | Click and follow the steps the app shows. | Every ledger / head is mapped and nothing is left unmapped. | |
| 4.4 | Process through Claude | *[Step to be confirmed]* | The mapped figures go to Claude, and Claude returns a **JSON file**. | The JSON file is received and saved in the client's folder. | |
| 4.5 | Upload the JSON | *[Path to be confirmed]* | Upload the JSON file returned by Claude back into the software. | The software reads the file without error. The books figures are visible in the system. | |

---

## Point 5: Verify the books summary against Tally

> After the JSON from Claude is uploaded, go to the **same tab (Books → Tally)** and scroll down to the **Summary** section.
> Match each figure in the Summary with Tally. Any difference must be found and corrected (or explained in Remarks) **before** the final review.

| # | Figure in Summary | Compare with (in Tally) | Tally path *(TallyPrime)* | Summary amount | Tally amount | Difference | Done ✓ / Remarks |
|---|---|---|---|---|---|---|---|
| 5.1 | Total sales / turnover (taxable value) | Sales register / Sales accounts | Gateway → Display More Reports → Account Books → Sales Register | | | | |
| 5.2 | Output tax: IGST, CGST, SGST, Cess (separately) | Output GST ledger balances | Gateway → Trial Balance → Duties & Taxes | | | | |
| 5.3 | Exempt / nil-rated / non-GST sales | The respective sales ledgers | Gateway → Display More Reports → Account Books → Ledger | | | | |
| 5.4 | Credit notes and debit notes (sales side) | Credit / debit note registers | Display More Reports → Account Books → Credit Note / Debit Note Register | | | | |
| 5.5 | Total purchases / expenses with GST | Purchase register | Display More Reports → Account Books → Purchase Register | | | | |
| 5.6 | Input tax credit: IGST, CGST, SGST, Cess (separately) | Input GST ledger balances | Gateway → Trial Balance → Duties & Taxes | | | | |
| 5.7 | ITC on capital goods / inputs / input services (split) | The respective ledgers / groups | Gateway → Display More Reports → Account Books → Ledger | | | | |
| 5.8 | RCM (reverse charge) liability and ITC | RCM ledgers | Gateway → Display More Reports → Account Books → Ledger | | | | |
| 5.9 | Ineligible / blocked ITC and reversals | The respective ledgers | Gateway → Display More Reports → Account Books → Ledger | | | | |
| 5.10 | Overall cross-check | Tally's own GST reports | Display More Reports → GST Reports → GSTR-1 / GSTR-3B (for the full FY) | | | | |

**Sign-off:** All Summary figures match Tally (or the differences are explained above) ☐

---

## Point 6: *(awaiting details)*
