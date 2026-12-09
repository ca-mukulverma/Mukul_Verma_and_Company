"""Screen words in English and Hinglish, and the help shown when the mouse rests on a button (MV, 28-Nov-2026).

BUTTONS: English button text -> (Hinglish text, help in English, help in Hinglish). The help says what happens on
         click. Every button of the app must be here (tests/test_v140.py checks it).
WORDS:   English label / title / tab text -> Hinglish. A text not listed stays in English.
Keys use a single '&' (the screen shows 'Approve & Post').
"""

BUTTONS: dict[str, tuple[str, str, str]] = {
    # ---- menu
    "⌂   Home": ("⌂   Home", "Today's to-do list and quick buttons.", "Aaj ke kaam ki list aur jaldi wale buttons."),
    "⇲   WhatsApp inbox": ("⇲   WhatsApp inbox", "Files the client sent on WhatsApp (POs, bills, statements).",
                          "Client ne WhatsApp par jo files bheji (PO, bill, statement)."),
    "✎   Billing": ("✎   Billing", "Enter what has to be billed: POs, orders, resource days.",
                   "Jo bill banana hai woh yahan daalo: PO, order, resource ke din."),
    "✔   Approve & Post": ("✔   Approve & Post", "Check the bills that are ready and post them to Tally.",
                         "Ready bills check karo aur Tally mein post karo."),
    "✉   WhatsApp Outbox": ("✉   WhatsApp Outbox", "Posted bills (PDF + message) to share in the client's group.",
                          "Post hue bill (PDF + message) jo client ke group mein bhejne hain."),
    "₹   Bank": ("₹   Bank", "Bank statement lines: check the suggested entry and post.",
                "Bank statement ki lines: suggest hui entry check karo aur post karo."),
    "?   Suspense": ("?   Suspense", "Bank entries nobody knows - ask the client and clear.",
                    "Jo bank entries samajh nahi aayi - client se poocho aur clear karo."),
    "⇩   Purchases & RCM": ("⇩   Purchases & RCM", "Atlassian / Figma bills and the RCM entry.",
                          "Atlassian / Figma ke bill aur RCM ki entry."),
    "☺   Payroll": ("☺   Payroll", "Monthly salary, payslips, PF / ESIC files, salary journal.",
                   "Mahine ki salary, payslip, PF / ESIC file, salary journal."),
    "%   GST working": ("%   GST working", "GST working for the return and the GSTR-2B match.",
                       "Return ke liye GST working aur GSTR-2B matching."),
    "§   TDS working": ("§   TDS working", "TDS receivable vs 26AS, TDS payable and checking.",
                       "TDS receivable vs 26AS, TDS payable aur checking."),
    "✓   Daily check": ("✓   Daily check", "What the Desk found wrong in Tally yesterday.",
                       "Kal Tally mein Desk ko kya galat mila."),
    "▣   Month close": ("▣   Month close", "Checklist and closing of a month (no more entries after).",
                       "Mahine ki checklist aur month close (uske baad entry nahi)."),
    "▤   MIS": ("▤   MIS", "Sales, profit, receivables and more - made automatically.",
               "Sales, profit, receivable aur bahut kuch - apne aap banta hai."),
    "☰   Masters": ("☰   Masters", "Customers, resources, bank accounts, TDS on suppliers.",
                   "Customers, resources, bank accounts, suppliers ka TDS."),
    "⚖   Rules (rates)": ("⚖   Rules (rates)", "GST / TDS / PF rates and limits by date.",
                         "GST / TDS / PF ke rate aur limit, date ke hisaab se."),
    "⚙   Settings": ("⚙   Settings", "Company details, Tally connection, ledger names, language.",
                    "Company details, Tally connection, ledger names, bhasha."),
    "⏱   Activity log": ("⏱   Activity log", "Who did what, and when.", "Kisne kya kiya, kab kiya."),
    "⚿   Users & admin": ("⚿   Users & admin", "Staff user IDs, admin work, clear trial data.",
                        "Staff ke user ID, admin ka kaam, trial data saaf karna."),
    "Install now": ("Abhi install karo", "Downloads and installs the new version now (about a minute; your data "
                    "is not touched).", "Naya version abhi download aur install (lagbhag ek minute; data surakshit)."),
    "Remind me later": ("Baad mein yaad dilao", "Closes this message; the blue 'Update - Install' button stays at the "
                        "bottom left.", "Ye message band; neeche baayein neela 'Update - Install' button rahega."),
    "Sign out / switch user": ("Sign out / user badlo", "Sign out so the next person signs in with their own ID.",
                               "Sign out karo taaki agla vyakti apni ID se aaye."),
    "English / Hinglish": ("English / Hinglish", "Change the language of the screens (English or Hinglish).",
                           "Screen ki bhasha badlo (English ya Hinglish)."),
    # ---- home / billing
    "Read PO with Claude": ("Claude se PO padhwao", "Claude chat reads the PO (free, no API) and the Desk makes a "
                            "draft order from its answer. Nothing is posted.",
                            "Claude chat PO padhta hai (free, API nahi) aur uske jawab se draft order banta hai. "
                            "Kuch post nahi hota."),
    "Quick read (in app)…": ("Jaldi padho (app mein)…", "The Desk reads the PO itself (quick, may miss things) and "
                             "makes draft orders.", "Desk khud PO padhta hai (jaldi, kuch chhoot sakta hai) aur "
                             "draft order banata hai."),
    "+ Type an order": ("+ Order khud likho", "Opens an empty order to type a bill by hand.",
                        "Khaali order khulta hai, bill haath se likho."),
    "+ Resource days": ("+ Resource ke din", "Enter the days a resource worked in a month.",
                        "Resource ne mahine mein kitne din kaam kiya, woh daalo."),
    "Import bank statement": ("Bank statement daalo", "Opens Bank and asks for the statement file.",
                              "Bank khulta hai aur statement file maangta hai."),
    "Read Atlassian / Figma invoice": ("Atlassian / Figma bill padho", "Reads a vendor invoice PDF into Purchases.",
                                       "Vendor ka bill PDF padh kar Purchases mein daalta hai."),
    "Edit": ("Badlo", "Opens the selected row to change it.", "Chuni hui line kholo aur badlo."),
    "Copy as new": ("Copy karke naya", "Makes a new draft that is a copy of the selected order.",
                    "Chune hue order ki copy se naya draft banta hai."),
    "Mark READY": ("READY karo", "Marks the selected rows ready - they then wait in Approve & Post.",
                   "Chuni hui lines READY - phir Approve & Post mein aayengi."),
    "Put on HOLD": ("HOLD par rakho", "Keeps the selected order aside (not billed until taken off hold).",
                    "Order ko side mein rakho (hold hatane tak bill nahi banega)."),
    "Delete": ("Hatao", "Deletes the selected rows (only those not billed / posted).",
               "Chuni hui lines hata do (sirf jo bill / post nahi hui)."),
    "+ Days for a month": ("+ Mahine ke din", "Enter days worked for one resource and month.",
                           "Ek resource ke ek mahine ke din daalo."),
    "Add last month for all active resources": ("Sab resources ka pichhla mahina", "Adds last month for every active "
                                                "resource with full-month days, to correct as told by Microgenesis.",
                                                "Har active resource ka pichhla mahina poore din ke saath judta hai, "
                                                "Microgenesis ke bataye hisaab se sahi karo."),
    "Attach…": ("Lagao…", "Attach the PO PDF or WhatsApp screenshot as evidence.",
                "PO PDF ya WhatsApp screenshot saboot ke roop mein lagao."),
    "+ Add line": ("+ Line jodo", "Adds another item line to the bill.", "Bill mein ek aur item line jodo."),
    "Remove line": ("Line hatao", "Removes the selected item line.", "Chuni hui item line hatao."),
    "Preview invoice": ("Bill dekho", "Shows the bill as a DRAFT PDF (nothing posted).",
                        "Bill DRAFT PDF mein dikhta hai (post nahi hota)."),
    "Cancel": ("Rehne do", "Closes without saving.", "Bina save kiye band karo."),
    "Save as draft": ("Draft save karo", "Saves the bill as DRAFT - you can finish it later.",
                      "Bill DRAFT mein save - baad mein poora kar sakte ho."),
    "Save - ready to bill": ("Save - bill ke liye ready", "Checks the bill and saves it READY - it then waits in "
                             "Approve & Post.", "Bill check hota hai aur READY save hota hai - phir Approve & Post "
                             "mein aata hai."),
    "Full month": ("Poora mahina", "Fills the number of days in the month.", "Mahine ke poore din bhar deta hai."),
    "Choose PO file…": ("PO file chuno…", "Choose the PO (PDF or screenshot) for Claude to read.",
                        "Claude ko padhne ke liye PO (PDF ya screenshot) chuno."),
    "Copy instructions & open Claude": ("Instructions copy + Claude kholo", "Copies the instructions, opens Claude "
                                        "chat in the browser and the folder with the PO. Drag the PO into the chat, "
                                        "press Ctrl+V and Enter.", "Instructions copy hoti hain, browser mein Claude "
                                        "chat aur PO wala folder khulta hai. PO chat mein kheencho, Ctrl+V aur Enter "
                                        "dabao."),
    "Copy instructions only": ("Sirf instructions copy", "Copies the instructions for Claude to the clipboard.",
                               "Claude ki instructions clipboard par copy hoti hain."),
    "Load Claude's file…": ("Claude ki file lao…", "Loads Claude's answer saved as a .json / .txt file.",
                            "Claude ka jawab jo .json / .txt file mein save hai, woh lao."),
    "Make draft order": ("Draft order banao", "Checks Claude's answer and makes the DRAFT order(s) for you to check.",
                         "Claude ka jawab check karke DRAFT order banata hai, aap check karo."),
    "+ Add PO": ("+ PO jodo", "Adds a PO that is billed in parts (instalments / schedule / as and when).",
                 "Aisa PO jodo jiska bill kishton mein banta hai."),
    "Make next bill": ("Agla bill banao", "Makes the draft bill for the next part of the selected PO.",
                       "Chune hue PO ke agle hisse ka draft bill banata hai."),
    "Bills made…": ("Bane hue bill…", "Shows the bills already made on the selected PO.",
                    "Chune hue PO par bane bill dikhata hai."),
    "Save PO": ("PO save karo", "Saves the PO and how it is billed.", "PO aur uske bill banane ka tareeka save."),
    "+ Add date": ("+ Date jodo", "Adds a row to the fixed schedule.", "Fixed schedule mein ek line jodo."),
    "Remove date": ("Date hatao", "Removes the selected schedule row.", "Chuni hui schedule line hatao."),
    # ---- approve / outbox
    "Open draft PDF": ("Draft PDF kholo", "Opens the draft bill PDF.", "Draft bill ki PDF kholo."),
    "Check with Tally": ("Tally se check karo", "Checks ledgers and PO numbers against Tally (nothing posted).",
                         "Ledger aur PO number Tally se check (post nahi hota)."),
    "Post selected to Tally": ("Chune hue Tally mein post karo", "Posts the selected rows to Tally after all checks. "
                               "Bank: lines already in Tally are never posted again.",
                               "Saare check ke baad chuni hui lines Tally mein post. Bank: jo entry pehle se Tally "
                               "mein hai woh dobara post nahi hoti."),
    "1. Copy PDF": ("1. PDF copy", "Copies the bill PDF - paste it in the client's WhatsApp group.",
                    "Bill PDF copy - client ke WhatsApp group mein paste karo."),
    "2. Copy caption": ("2. Message copy", "Copies the message to go with the PDF.", "PDF ke saath jaane wala "
                        "message copy."),
    "3. Mark shared": ("3. Bhej diya", "Marks the bill as shared in the group.", "Bill ko group mein bheja hua "
                       "mark karo."),
    "Open PDF": ("PDF kholo", "Opens the PDF.", "PDF kholo."),
    "Show in folder": ("Folder mein dikhao", "Opens the folder with the file selected.", "File wala folder kholo."),
    "Re-print PDF": ("PDF dobara banao", "Makes the bill PDF again (same number, from the saved data).",
                     "Bill PDF dobara banta hai (wahi number, save data se)."),
    # ---- bank
    "Import statement…": ("Statement daalo…", "Reads a bank statement (Excel, CSV or PDF). Lines already in Tally "
                          "are marked at once.", "Bank statement padho (Excel, CSV, PDF). Jo lines pehle se Tally "
                          "mein hain woh turant mark ho jaati hain."),
    "Refresh bills & ledgers from Tally": ("Tally se bills / ledgers lao", "Reads open bills and the ledger list from "
                                           "Tally.", "Tally se khule bill aur ledger list padhta hai."),
    "Suggest again": ("Dobara suggest karo", "Suggests the ledger again for the selected (or all) lines.",
                      "Chuni hui (ya sab) lines ke liye ledger dobara suggest."),
    "Check with Tally (already entered?)": ("Tally mein pehle se hai?", "Checks every line against Tally: an entry "
                                            "of the same amount within a few days is marked 'Already in Tally' and "
                                            "is never posted again.", "Har line Tally se milayi jaati hai: kuch din "
                                            "ke andar same amount ki entry ho to 'Already in Tally' - dobara post "
                                            "nahi hogi."),
    "Learn from Tally (2 years)": ("Tally se seekho (2 saal)", "Reads 2 years of bank entries from Tally so most "
                                   "lines come pre-filled (also done by itself every week).",
                                   "Tally se 2 saal ki bank entries padhta hai taaki lines pehle se bhari aayein "
                                   "(har hafte apne aap bhi hota hai)."),
    "What the Desk has learnt…": ("Desk ne kya seekha…", "Shows the bank memory: narration -> ledger, how often.",
                                  "Bank memory dikhata hai: narration -> ledger, kitni baar."),
    "Test on an old statement…": ("Purane statement par test…", "Shows how many lines the Desk would get right on a "
                                  "statement already in Tally (nothing changes).",
                                  "Jo statement Tally mein hai, us par Desk kitna sahi hota - dikhata hai (kuch "
                                  "badalta nahi)."),
    "Change entry…": ("Entry badlo…", "Change the ledger / entry type of the selected line.",
                      "Chuni hui line ka ledger / entry type badlo."),
    "Split…": ("Baanto…", "One bank line into several ledgers: TDS deducted, GST challan, etc.",
               "Ek bank line ko kai ledgers mein baanto: TDS kata, GST challan aadi."),
    "Split into several ledgers… (TDS, GST challan)": ("Kai ledgers mein baanto… (TDS, GST challan)",
                                                       "Opens the split screen for this line.",
                                                       "Is line ka split screen kholo."),
    "Ignore": ("Chhod do", "Keeps the line out of the to-do list (not posted).", "Line to-do se bahar (post nahi)."),
    "Back to to-do": ("Wapas to-do mein", "Brings ignored / 'already in Tally' lines back to the to-do list.",
                      "Chhodi hui / 'already in Tally' lines wapas to-do mein."),
    "Unknown → Suspense": ("Pata nahi → Suspense", "Nobody knows what it is: kept in the Desk (not posted) and "
                           "listed in Suspense to ask the client.", "Kisi ko nahi pata: Desk mein rahegi (post "
                           "nahi) aur Suspense mein client se poochne ke liye."),
    "Post all green": ("Saari hari post karo", "Posts every green line (the Desk is sure) - after you have looked.",
                       "Saari hari lines post (Desk ko pakka pata hai) - pehle dekh lo."),
    "Save": ("Save karo", "Saves what you entered.", "Jo bhara woh save."),
    "TDS deducted…": ("TDS kata…", "Helper: money received after TDS - works out the TDS line.",
                      "Madad: TDS katke paisa aaya - TDS line nikalta hai."),
    "GST challan…": ("GST challan…", "Helper: a GST challan paid - one line per tax head.",
                     "Madad: GST challan bhara - har tax head ki line."),
    "Remove split (back to one ledger)": ("Split hatao (ek ledger)", "Removes the split; the line goes back to one "
                                          "ledger.", "Split hatao; line wapas ek ledger par."),
    "Save split": ("Split save karo", "Saves the split (posting is blocked until it balances).",
                   "Split save (barabar hone tak post nahi hoga)."),
    "Use these lines": ("Ye lines lo", "Puts these lines into the split.", "Ye lines split mein daalo."),
    "Correct…": ("Sahi karo…", "Change the ledger the Desk learnt for this narration.",
                 "Is narration ke liye seekha hua ledger badlo."),
    "Forget": ("Bhool jao", "The Desk forgets this learnt line.", "Desk ye seekhi hui line bhool jaata hai."),
    # ---- suspense
    "Ask client": ("Client se poocho", "Marks the selected items 'Ask client' - a reminder goes every day until "
                   "answered.", "Chune items 'Client se poocho' - jawab aane tak roz reminder jaata hai."),
    "Make today's message": ("Aaj ka message banao", "Makes the WhatsApp message + Excel (with drop-downs) for the "
                             "client.", "Client ke liye WhatsApp message + Excel (drop-down wala) banata hai."),
    "Get phone answers now": ("Phone ke jawab abhi lao", "Takes the answers the client gave on the phone link "
                              "now (also done by itself at 11:30, 1, 4, 7).", "Client ne phone link par jo jawab diye "
                              "woh abhi lao (11:30, 1, 4, 7 baje apne aap bhi)."),
    "Copy phone link": ("Phone link copy karo", "Copies the client's phone link (same link every day) to paste in "
                        "WhatsApp.", "Client ka phone link copy karo (roz wahi link) - WhatsApp mein paste karo."),
    "Read client's Excel…": ("Client ka Excel padho…", "Reads the Excel the client sent back (their choices fill "
                             "the ledger).", "Client ka wapas bheja Excel padhta hai (unki choice se ledger "
                             "bharta hai)."),
    "Paste client's reply…": ("Client ka jawab paste…", "Paste the client's WhatsApp reply; lines are matched by "
                              "reference or amount.", "Client ka WhatsApp jawab paste karo; reference ya amount se "
                              "milta hai."),
    "Type the answer…": ("Jawab likho…", "Type what the client said for the selected item.",
                         "Chune item ke liye client ne jo kaha woh likho."),
    "Choose ledger…": ("Ledger chuno…", "Choose the ledger for the selected item(s).", "Chune item(s) ka ledger chuno."),
    "Clear selected (post)": ("Clear karo (post)", "Posts the answered items to their ledger (bank line or a "
                              "journal for old Tally suspense).", "Jawab wale items unke ledger mein post (bank line "
                              "ya purane Tally suspense ka journal)."),
    "Keep with reason…": ("Kaaran ke saath rakho…", "Keeps the item with a written reason (counts as done).",
                          "Item likhe kaaran ke saath rakho (kaam hua maana jaata hai)."),
    "Back to open": ("Wapas khula", "Opens a kept item again.", "Rakha hua item dobara khulta hai."),
    "Read old Suspense from Tally": ("Tally ka purana Suspense lao", "Reads entries already sitting in Tally's "
                                     "Suspense ledger.", "Tally ke Suspense ledger mein padi entries padhta hai."),
    # ---- purchases
    "Read invoice PDF(s)…": ("Bill PDF padho…", "Reads Atlassian / Figma invoice PDFs into drafts.",
                             "Atlassian / Figma bill PDF padh kar draft banata hai."),
    "+ Manual entry": ("+ Haath se entry", "Type a vendor invoice by hand.", "Vendor bill haath se likho."),
    "Open vendor PDF": ("Vendor PDF kholo", "Opens the vendor's invoice PDF.", "Vendor ka bill PDF kholo."),
    # ---- periods / reports
    "Last month": ("Pichhla mahina", "Sets the period to last month.", "Period pichhla mahina."),
    "Last quarter": ("Pichhli timahi", "Sets the period to the last quarter.", "Period pichhli timahi (quarter)."),
    "This FY": ("Is saal (FY)", "Sets the period to this financial year.", "Period is financial year ka."),
    "Prepare GST working": ("GST working banao", "Reads Tally and makes the GST working (GSTR-1, 3B, problems).",
                            "Tally padh kar GST working banata hai (GSTR-1, 3B, galtiyan)."),
    "Match with GSTR-2B…": ("GSTR-2B se milao…", "Matches purchases with the 2B file (older button; see the 2B "
                            "section below).", "Purchases ko 2B file se milata hai (neeche 2B section dekho)."),
    "1. Download 2B (MV Company app)": ("1. 2B download (MV Company app)", "Opens the MV Company app page where "
                                        "Gudakesa's GSTR-2B files are kept.", "MV Company app ka page khulta hai jahan "
                                        "Gudakesa ki GSTR-2B files hain."),
    "2. Choose 2B file & match…": ("2. 2B file chuno aur milao…", "Choose the 2B JSON: every bill is matched with "
                                   "the purchases / expenses in Tally and listed below.",
                                   "2B JSON chuno: har bill Tally ki purchase / expense se milta hai aur neeche dikhta "
                                   "hai."),
    "1. Get 2B from MV Company app & match": ("1. MV Company app se 2B lao aur milao", "Takes Gudakesa's GSTR-2B of "
                                              "the period straight from the MV Company app and matches it with Tally "
                                              "(no download needed).", "Period ka GSTR-2B seedha MV Company app se "
                                              "aata hai aur Tally se milta hai (download nahi karna)."),
    "Choose 2B file & match…": ("2B file chuno aur milao…", "Use a 2B JSON file you already have on this PC.",
                                "Is PC par rakhi 2B JSON file se milao."),
    "Where is the 2B? (guide)": ("2B kahan hai? (madad)", "Shows where the GSTR-2B is kept in the MV Company app and "
                                 "opens that page.", "MV Company app mein GSTR-2B kahan hai, batata hai aur woh page "
                                 "kholta hai."),
    "Change input ledgers…": ("Input ledger badlo…", "Choose the input IGST / CGST / SGST ledgers from Tally's list "
                              "(found by themselves normally).", "Input IGST / CGST / SGST ledger Tally ki list se "
                              "chuno (aam taur par apne aap mil jaate hain)."),
    "Open the 2B Excel": ("2B Excel kholo", "Opens the Excel of the last 2B match.", "Pichhle 2B match ka Excel kholo."),
    "Choose ledger for selected…": ("Chune hue ka ledger…", "Choose the expense ledger (and supplier) for the "
                                    "selected 'not in books' bills.", "Chune 'books mein nahi' bills ka expense ledger "
                                    "(aur supplier) chuno."),
    "Enter selected in Tally": ("Chune hue Tally mein daalo", "Enters the selected 'not in books' bills in Tally as "
                                "Purchase entries (input GST taken).", "Chune 'books mein nahi' bills Tally mein "
                                "Purchase entry ban kar jaate hain (input GST ke saath)."),
    "Open the Excel working": ("Excel working kholo", "Opens the Excel working.", "Excel working kholo."),
    "Browse…": ("Dhundho…", "Choose a file / folder.", "File / folder chuno."),
    "Prepare TDS working": ("TDS working banao", "Reads Tally and makes the TDS working.",
                            "Tally padh kar TDS working banata hai."),
    "TDS checking": ("TDS checking", "Checks TDS on expenses, deposits, interest, returns, Form 16A.",
                     "Expenses par TDS, jama, byaaj, return, Form 16A check karta hai."),
    "Propose supplier list from Tally": ("Tally se supplier list", "Proposes the list of suppliers with TDS from "
                                         "Tally (MV corrects it).", "Tally se TDS wale suppliers ki list (MV sahi "
                                         "karte hain)."),
    "Update now": ("Abhi update karo", "Makes the MIS now for the period above (it is also made by itself every day).",
                   "Upar wale period ka MIS abhi banao (roz apne aap bhi banta hai)."),
    "Open the Excel MIS": ("Excel MIS kholo", "Opens the full MIS in Excel.", "Poora MIS Excel mein kholo."),
    "Open the PDF summary (for the client)": ("PDF summary kholo (client ke liye)", "Opens the one-page MIS summary "
                                              "to share with the client.", "Ek page ki MIS summary kholo, client ko "
                                              "bhejne ke liye."),
    "Show MIS folder": ("MIS folder dikhao", "Opens the folder with all MIS files.", "Saari MIS files wala folder."),
    # ---- payroll
    "Start / add new employees": ("Shuru karo / naye employee", "Starts the month's salary (or adds new employees "
                                  "to it).", "Mahine ki salary shuru (ya naye employee jodo)."),
    "Save changes & recalculate": ("Save karke dobara hisaab", "Saves the changes and works out the salary again.",
                                   "Badlav save karke salary dobara nikalo."),
    "Salary register (Excel)": ("Salary register (Excel)", "Makes the salary register.", "Salary register banata hai."),
    "Payslips (PDF)": ("Payslip (PDF)", "Makes payslips for everyone.", "Sab ki payslip banata hai."),
    "PF ECR file": ("PF ECR file", "Makes the PF ECR upload file.", "PF ECR upload file banata hai."),
    "ESIC upload file": ("ESIC upload file", "Makes the ESIC upload file.", "ESIC upload file banata hai."),
    "Post salary journal to Tally": ("Salary journal Tally mein", "Posts the month's salary journal (month is then "
                                     "locked).", "Mahine ka salary journal post (phir mahina lock)."),
    "Find salary ledgers in Tally": ("Tally mein salary ledger dhundho", "Finds each employee's salary payable ledger "
                                     "in Tally.", "Har employee ka salary payable ledger Tally mein dhundhta hai."),
    "Create missing salary ledgers": ("Salary ledger banao", "Creates the missing salary payable ledgers in Tally.",
                                      "Jo salary payable ledger nahi hain woh Tally mein banata hai."),
    # ---- daily check / month close / inbox
    "Run now": ("Abhi chalao", "Runs the daily check now (reads Tally only).", "Daily check abhi (sirf Tally padhta)."),
    "Check one day…": ("Ek din check…", "Runs the check for one chosen day.", "Ek chune din ka check."),
    "Fixed": ("Theek kiya", "Marks the selected problem as fixed.", "Chuni galti theek hui mark karo."),
    "OK (with reason)…": ("Theek hai (kaaran)…", "Marks it OK with a reason (not a problem).",
                          "Kaaran ke saath theek mark (galti nahi)."),
    "Query": ("Sawal", "Marks it as a question for the client / MV.", "Client / MV se sawal mark karo."),
    "Tick / untick": ("Tick / untick", "Ticks or unticks the selected checklist item.",
                      "Checklist item tick / untick."),
    "Close month": ("Mahina band karo", "Closes the month: no entry can be posted in it after this.",
                    "Mahina band: iske baad us mahine mein entry nahi."),
    "Reopen (Admin)…": ("Dobara kholo (Admin)…", "Admin only: opens a closed month again, with a reason.",
                        "Sirf Admin: band mahina kaaran ke saath kholo."),
    "Get WhatsApp files now": ("WhatsApp files abhi lao", "Fetches the client's WhatsApp files now.",
                               "Client ki WhatsApp files abhi lao."),
    "Open file": ("File kholo", "Opens the selected file.", "Chuni file kholo."),
    "Re-file as…": ("Dusri jagah rakho…", "Puts the file under another kind (PO, bill, statement…).",
                    "File ko dusre type mein rakho (PO, bill, statement…)."),
    "Done": ("Ho gaya", "Marks the selected item done.", "Chuna item ho gaya mark karo."),
    "Match": ("Milao", "Matches the selected item.", "Chuna item milao."),
    # ---- masters / rules / settings / log / admin
    "+ Add row": ("+ Line jodo", "Adds an empty row.", "Khaali line jodo."),
    "Delete row": ("Line hatao", "Deletes the selected row.", "Chuni line hatao."),
    "Save changes": ("Badlav save karo", "Saves all changes on this screen.", "Is screen ke saare badlav save."),
    "Refresh from Tally": ("Tally se taaza karo", "Reads the latest from Tally (nothing is changed in Tally).",
                           "Tally se naya data padhta hai (Tally mein kuch nahi badalta)."),
    "Update from Tally": ("Tally se update", "Updates customers (name, GSTIN, address) from Tally.",
                          "Tally se customers (naam, GSTIN, pata) update."),
    "Change for this office…": ("Is office ke liye badlo…", "Change a rate / limit for this office from a date.",
                                "Is office ke liye ek date se rate / limit badlo."),
    "Undo office change": ("Office badlav wapas", "Removes this office's own change (MV's value applies again).",
                           "Office ka apna badlav hatao (MV ki value wapas)."),
    "History of this rule": ("Is rule ka itihaas", "Shows every value of this rule by date.",
                             "Is rule ki har value date ke saath."),
    "Save change": ("Badlav save", "Saves the change.", "Badlav save."),
    "Save for this PC": ("Is PC ke liye save", "Saves the data folder and your name for this PC.",
                         "Is PC ke liye data folder aur naam save."),
    "Check for update": ("Update check karo", "Checks if MVC has a new version of the Desk.",
                         "MVC ka naya version hai kya, check karo."),
    "Send support file to MVC": ("MVC ko support file", "Sends the app log to MVC to look at a problem.",
                                 "Problem dekhne ke liye app log MVC ko bhejo."),
    "Save & test": ("Save aur test", "Saves the Control Centre key and tests the link.",
                    "Control Centre key save karke link test."),
    "Test Tally connection": ("Tally connection test", "Checks that Tally answers and lists the open companies.",
                              "Tally jawab de raha hai aur kaun si company khuli hai, check."),
    "Check ledger names": ("Ledger naam check", "Checks every ledger name in Settings against Tally.",
                           "Settings ke har ledger naam ko Tally se milata hai."),
    "Create missing ledgers": ("Jo ledger nahi, banao", "Creates the ledgers the Desk needs that are not in Tally.",
                               "Desk ko chahiye par Tally mein nahi, woh ledger banata hai."),
    "Tally check for MVC": ("MVC ke liye Tally check", "Makes a zip of Tally's replies for MVC (client data - send "
                            "privately).", "MVC ke liye Tally ke jawab ki zip (client data - private bhejo)."),
    "Change stamp / signature image…": ("Stamp / sign badlo…", "Choose a new stamp + signature picture for bills.",
                                        "Bill ke liye naya stamp + sign chuno."),
    "Save settings": ("Settings save karo", "Saves the settings for all PCs.", "Sab PCs ke liye settings save."),
    "Reload": ("Dobara lao", "Loads the table again.", "Table dobara lao."),
    "Change my password": ("Mera password badlo", "Change your own password.", "Apna password badlo."),
    "Change admin key…": ("Admin key badlo…", "Change the admin key (MVC).", "Admin key badlo (MVC)."),
    "Clear trial data…": ("Trial data saaf karo…", "Admin: removes the data entered while testing (backup first; "
                          "Tally not touched).", "Admin: testing ka data hatao (pehle backup; Tally ko nahi "
                          "chhoota)."),
    "Clear trial data now": ("Abhi saaf karo", "Removes the trial data now (backup is made first).",
                             "Trial data abhi hatao (pehle backup)."),
    "+ New user": ("+ Naya user", "Makes a user ID for a staff member.", "Staff ke liye naya user ID."),
    "Reset password": ("Password reset", "Gives the selected user a new first password.",
                       "Chune user ko naya pehla password."),
    "Switch off / on": ("Band / chalu", "Switches the selected user off or on.", "Chuna user band / chalu."),
    "Sign in": ("Sign in", "Signs you in.", "Aapko sign in karta hai."),
    "Exit": ("Bahar", "Closes the Desk.", "Desk band karo."),
    "Admin key…": ("Admin key…", "Sign in with the admin key (MVC).", "Admin key se sign in (MVC)."),
    "Save admin key": ("Admin key save", "Saves the admin key.", "Admin key save."),
    "Start": ("Shuru", "Starts the Desk with these details.", "In details ke saath Desk shuru."),
    "Create": ("Banao", "Creates it.", "Banao."),
    "Use": ("Lo", "Uses what you chose.", "Jo chuna woh lo."),
    "OK": ("OK", "Closes this window.", "Ye window band."),
    "Close": ("Band karo", "Closes this window.", "Ye window band."),
}

WORDS: dict[str, str] = {
    # page titles
    "Good day": "Namaste", "Billing": "Billing (bill banana)", "Approve & Post": "Check karke post karo",
    "WhatsApp Outbox": "WhatsApp Outbox (bhejne wale bill)", "WhatsApp inbox": "WhatsApp inbox (aayi files)",
    "Bank": "Bank", "Suspense": "Suspense (anjaan entries)", "Purchases & RCM": "Purchases aur RCM",
    "Payroll": "Payroll (salary)", "GST working": "GST working", "TDS working": "TDS working",
    "Daily check": "Roz ka check", "Month close": "Mahina band", "MIS": "MIS (report)", "Masters": "Masters",
    "Rules (rates and limits)": "Rules (rate aur limit)", "Settings": "Settings", "Activity log": "Kaam ka record",
    "Users & admin": "Users aur admin",
    # tabs
    "Licence & one-off orders": "Licence aur ek-baar ke order", "Resource days (Microgenesis)":
        "Resource ke din (Microgenesis)", "POs billed in parts": "Kishton wale PO", "Monthly salary": "Mahine ki salary",
    "Employees": "Employees", "Receivable vs 26AS": "Receivable vs 26AS", "Payable month-wise": "Payable mahine-wise",
    "Users": "Users", "Data editor (any table)": "Data editor (koi bhi table)",
    # cards / headings
    "To do - click a line to open it  (red = now, amber = soon)": "Karna hai - line par click karo (laal = abhi, "
                                                                  "peela = jaldi)",
    "Recent activity": "Haal ka kaam", "Receivables ageing": "Kis par kitna baaki (purana)",
    "GSTR-2B matching - purchases and expenses": "GSTR-2B milana - purchase aur kharche",
    "Profit by month (from Tally entries; * before depreciation / provisions)":
        "Mahine-wise profit (Tally entries se; * depreciation / provision se pehle)",
    "Problems to fix before filing": "Filing se pehle ye galtiyan theek karo",
    "Purchase orders of the resources": "Resources ke PO", "Consignee (ship to)": "Consignee (maal kahan jaana hai)",
    "Items  (description: one line per row - product, users, entitlement, site, billing period)":
        "Items (har line mein ek baat - product, users, entitlement, site, period)",
    "Step 1 - choose the PO": "Step 1 - PO chuno", "Step 2 - let Claude read it": "Step 2 - Claude ko padhne do",
    "Step 3 - bring Claude's answer back": "Step 3 - Claude ka jawab wapas lao",
    "TDS the customer will deduct (not printed on the bill):": "Customer kitna TDS katega (bill par nahi chhapta):",
    "Start using the Desk for real work": "Ab asli kaam ke liye Desk shuru karo",
    "This PC": "Ye PC", "Company & Tally (all PCs)": "Company aur Tally (sab PCs)", "MVC Control Centre": "MVC Control Centre",
    "Language": "Bhasha",
    # form labels
    "Customer *": "Customer *", "Order came by": "Order kaise aaya", "PO / WhatsApp ref *": "PO / WhatsApp ref *",
    "PO date": "PO ki date", "Bill date (blank = posting day)": "Bill date (khaali = post wala din)",
    "Terms of delivery": "Delivery ki shart", "Payment terms": "Payment ki shart (din / shabd)",
    "Our reference": "Hamara reference", "PO / screenshot file": "PO / screenshot file", "Resource": "Resource",
    "Month (YYYY-MM)": "Mahina (YYYY-MM)", "Days worked": "Kaam ke din", "Overtime days": "Overtime ke din",
    "Period from (if joined mid-month)": "Kab se (beech mahine aaya to)",
    "Period to (if left mid-month)": "Kab tak (beech mahine gaya to)", "Days told by": "Din kisne bataye",
    "Make the TDS entry in Tally": "Tally mein TDS ki entry karo", "Show": "Dikhao", "Account": "Account",
    "Create missing suppliers in Tally (Sundry Creditors, with GSTIN)":
        "Jo supplier Tally mein nahi, bana do (Sundry Creditors, GSTIN ke saath)",
    "Your name": "Aapka naam", "Shared data folder": "Data folder", "Data folder": "Data folder",
    "Ledger": "Ledger", "Note": "Note", "Notes": "Notes", "Reason": "Kaaran", "Party": "Party",
    # screen descriptions
    "Everything that needs attention today, in one place.": "Aaj jo bhi dekhna hai, sab ek jagah.",
    "Enter what has to be billed. Mark it READY - it then waits in 'Approve & Post'.":
        "Jo bill banana hai woh daalo. READY karo - phir 'Approve & Post' mein intezaar karega.",
    "Every READY bill, worked out. Tick the correct ones and post - Tally gets the sales voucher (+ TDS journal where "
    "chosen), the outbox gets the signed PDF and WhatsApp caption.":
        "Har READY bill ka hisaab. Sahi wale tick karke post karo - Tally mein sales voucher (+ TDS journal agar chuna), "
        "outbox mein sign wali PDF aur WhatsApp message.",
    "Posted invoices. Copy the PDF and the caption, paste in the client's WhatsApp group, then mark it shared.":
        "Post hue bill. PDF aur message copy karke client ke WhatsApp group mein daalo, phir 'bhej diya' mark karo.",
    "Import the statement (Excel, CSV or PDF). Every line gets a suggested Tally entry - receipts are matched to open "
    "bills. Check and post.": "Statement daalo (Excel, CSV ya PDF). Har line ki Tally entry suggest hoti hai - aaya "
                              "paisa khule bills se milta hai. Check karo aur post karo.",
    "Made automatically every day while Tally is open - nothing to click. Excel with full detail + a one-page PDF for "
    "the client.": "Tally khula ho to roz apne aap banta hai - kuch click nahi karna. Poori detail ka Excel + client "
                   "ke liye ek page ki PDF.",
    "Reads the period from Tally and prepares GSTR-1 tables, the GSTR-3B summary (incl. RCM) and a list of problems "
    "to fix before filing.": "Tally se period padh kar GSTR-1 tables, GSTR-3B summary (RCM ke saath) aur filing se "
                             "pehle theek karne wali galtiyon ki list banata hai.",
    "TDS receivable (customers) vs Form 26AS, and TDS payable with due dates.":
        "TDS receivable (customers) vs Form 26AS, aur TDS payable due date ke saath.",
    "Who did what, from which PC.": "Kisne kya kiya, kis PC se.",
    "Customers, resources, bank accounts and bank rules. Edit in the grid and press Save changes.":
        "Customers, resources, bank accounts aur bank rules. Grid mein badlo aur 'Badlav save karo' dabao.",
    "Company details printed on the bill, Tally connection, ledger names. Shared by all PCs.":
        "Bill par chhapne wali company details, Tally connection, ledger names. Sab PCs ke liye ek.",
    "Drop in the Atlassian / Figma invoice PDF, add the exchange rate, post. Tally gets the purchase and the "
    "reverse-charge IGST entry.": "Atlassian / Figma bill PDF daalo, exchange rate bharo, post karo. Tally mein "
                                  "purchase aur reverse-charge IGST ki entry jaati hai.",
    # column headings
    "Date": "Date", "Narration": "Narration", "Money out": "Paisa gaya", "Money in": "Paisa aaya", "Entry": "Entry",
    "Against bill": "Kis bill ke against", "Match": "Milan", "Why": "Kyun", "Status": "Sthiti",
    "Customer": "Customer", "Amount": "Amount", "Taxable": "Taxable", "Invoice": "Bill no", "Remarks": "Remarks",
    "Result": "Nateeja", "Supplier": "Supplier", "Bill date": "Bill date", "Value": "Value",
    "Tax in 2B": "2B mein tax", "Tax in books": "Books mein tax", "Difference": "Antar",
    "Expense ledger": "Kharcha ledger", "Supplier ledger": "Supplier ledger", "Entered": "Daala gaya",
}
