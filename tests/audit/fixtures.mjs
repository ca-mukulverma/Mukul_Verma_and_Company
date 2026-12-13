// Made-up books for the Audit Desk tests (no client data). Two companies in Madhya Pradesh that deal with each other.

export const GROUPS = [
  "Capital Account", "Loans (Liability)", "Current Liabilities", "Fixed Assets", "Current Assets", "Suspense A/c",
  "Sales Accounts", "Purchase Accounts", "Direct Expenses", "Indirect Expenses", "Indirect Incomes",
].map((name) => ({ name, parent: "" })).concat([
  { name: "Bank Accounts", parent: "Current Assets" },
  { name: "Cash-in-Hand", parent: "Current Assets" },
  { name: "Sundry Debtors", parent: "Current Assets" },
  { name: "Loans & Advances (Asset)", parent: "Current Assets" },
  { name: "Deposits (Asset)", parent: "Current Assets" },
  { name: "Sundry Creditors", parent: "Current Liabilities" },
  { name: "Duties & Taxes", parent: "Current Liabilities" },
  { name: "Unsecured Loans", parent: "Loans (Liability)" },
]);

export const L = (name, parent, opening = 0, extra = {}) => ({ name, parent, opening, ...extra });

let seq = 0;
export function V(date, base, number, lines, extra = {}) {
  seq++;
  return { guid: `g-${seq}`, alterId: seq, date, type: extra.type ?? base, base, number: String(number), lines: lines.map(([ledger, amount]) => ({ ledger, amount })), ...extra };
}

export const ADV_GSTIN = "23ABCPD1234E1Z5";
export const RUDRA_GSTIN = "23AABCR5678F1Z2";
export const SUP_GSTIN = "23AAACS1111A1Z9";
export const DELHI_GSTIN = "07AAACD2222B1Z3";
export const TRANS_GSTIN = "23AAAFT3333C1Z1";

export function advantage() {
  const ledgers = [
    L("Cash", "Cash-in-Hand", 50000),
    L("SBI Current A/c", "Bank Accounts", 200000),
    L("Suspense", "Suspense A/c", 0),
    L("Sales 18%", "Sales Accounts"),
    L("Sales 5%", "Sales Accounts"),
    L("Purchase 18%", "Purchase Accounts"),
    L("Output CGST 9%", "Duties & Taxes"),
    L("Output SGST 9%", "Duties & Taxes"),
    L("Output CGST 2.5%", "Duties & Taxes"),
    L("Output SGST 2.5%", "Duties & Taxes"),
    L("Output IGST 18%", "Duties & Taxes"),
    L("Input CGST 9%", "Duties & Taxes"),
    L("Input SGST 9%", "Duties & Taxes"),
    L("Input IGST 18%", "Duties & Taxes"),
    L("RCM CGST Payable", "Duties & Taxes"),
    L("RCM SGST Payable", "Duties & Taxes"),
    L("TDS Payable 194C", "Duties & Taxes"),
    L("TDS Payable 194J", "Duties & Taxes"),
    L("Freight Inward", "Direct Expenses"),
    L("Professional Fees", "Indirect Expenses"),
    L("Office Expenses", "Indirect Expenses"),
    L("Security Deposit - Landlord", "Indirect Expenses"),
    L("Household Expenses", "Indirect Expenses"),
    L("Alpha Traders", "Sundry Debtors", 0, { gstin: "23AAACA9999A1Z1" }),
    L("Delhi Distributors", "Sundry Debtors", 0, { gstin: DELHI_GSTIN }),
    L("Supplier One", "Sundry Creditors", 0, { gstin: SUP_GSTIN }),
    L("Supplier Missing", "Sundry Creditors", 0, { gstin: "23AAACM4444D1Z7" }),
    L("Quick Transport", "Sundry Creditors", 0, { gstin: TRANS_GSTIN, pan: "AAAFT3333C" }),
    L("Ram Transport", "Sundry Creditors", 0, { pan: "ABCPR1234K" }),
    L("CA Sharma", "Sundry Creditors", 0, { pan: "ABCPS5555L" }),
    L("Rudra Herbals Pvt Ltd", "Sundry Debtors", 0, { gstin: RUDRA_GSTIN }),
  ];
  const vouchers = [
    // cash
    V("2026-11-02", "Payment", 1, [["Office Expenses", 2500], ["Cash", -2500]], { narration: "Tea and stationery" }),
    V("2026-11-03", "Payment", 2, [["Office Expenses", 15000], ["Cash", -15000]], { narration: "Repairs paid in cash" }),
    V("2026-11-04", "Receipt", 3, [["Cash", 250000], ["Alpha Traders", -250000]], { narration: "Cash from Alpha" }),
    V("2026-11-05", "Payment", 4, [["Office Expenses", 2500], ["Cash", -2500]], { narration: "Tea and stationery" }),
    V("2026-11-05", "Payment", 5, [["Office Expenses", 2500], ["Cash", -2500]], { narration: "Tea and stationery again" }),
    V("2026-11-06", "Contra", 6, [["SBI Current A/c", 200000], ["Cash", -200000]], { narration: "Cash deposited" }),
    V("2026-11-07", "Payment", 7, [["Office Expenses", 90000], ["Cash", -90000]], { narration: "Big cash payment" }),
    // sales
    V("2026-11-08", "Sales", "S-101", [["Alpha Traders", 11800], ["Sales 18%", -10000], ["Output CGST 9%", -900], ["Output SGST 9%", -900]]),
    V("2026-11-09", "Sales", "S-102", [["Alpha Traders", 11800], ["Sales 18%", -10000], ["Output CGST 9%", -1000], ["Output SGST 9%", -800]]),
    V("2026-11-10", "Sales", "S-103", [["Delhi Distributors", 11800], ["Sales 18%", -10000], ["Output CGST 9%", -900], ["Output SGST 9%", -900]]),
    V("2026-11-11", "Sales", "S-104", [["Rudra Herbals Pvt Ltd", 10500], ["Sales 5%", -10000], ["Output CGST 2.5%", -250], ["Output SGST 2.5%", -250]]),
    // purchases (2B has P-1 typed differently, P-2 with another value; Supplier Missing's bill is not in 2B)
    V("2026-11-12", "Purchase", 8, [["Purchase 18%", 20000], ["Input CGST 9%", 1800], ["Input SGST 9%", 1800], ["Supplier One", -23600]], { ref: "SO/0001" }),
    V("2026-11-13", "Purchase", 9, [["Purchase 18%", 10000], ["Input CGST 9%", 900], ["Input SGST 9%", 900], ["Supplier One", -11800]], { ref: "SO-2" }),
    V("2026-11-14", "Purchase", 10, [["Purchase 18%", 5000], ["Input CGST 9%", 450], ["Input SGST 9%", 450], ["Supplier Missing", -5900]], { ref: "M-77" }),
    // transport: Quick Transport's bill is in 2B (forward charge); Ram Transport's is not -> RCM; no TDS deducted on 40,000
    V("2026-11-15", "Purchase", 11, [["Freight Inward", 40000], ["Ram Transport", -40000]], { ref: "RT-5" }),
    V("2026-11-16", "Purchase", 12, [["Freight Inward", 12000], ["Quick Transport", -12000]], { ref: "QT-9" }),
    // professional fees with TDS deducted
    V("2026-11-17", "Journal", 13, [["Professional Fees", 60000], ["TDS Payable 194J", -6000], ["CA Sharma", -54000]]),
    // bank
    V("2026-11-18", "Receipt", 14, [["SBI Current A/c", 11800], ["Alpha Traders", -11800]]),
    V("2026-11-19", "Payment", 15, [["Supplier One", 23600], ["SBI Current A/c", -23600]]),
    V("2026-11-19", "Payment", 16, [["Supplier One", 23600], ["SBI Current A/c", -23600]], { narration: "entered again" }),
    V("2026-11-20", "Payment", 17, [["Office Expenses", 5000], ["SBI Current A/c", -5000]], { narration: "cheque 123 not cleared" }),
    V("2026-08-10", "Receipt", 18, [["SBI Current A/c", 7000], ["Suspense", -7000]], { narration: "unknown credit" }),
    V("2026-09-10", "Receipt", 19, [["SBI Current A/c", 3000], ["Suspense", -3000]], { narration: "unknown credit" }),
    V("2026-10-10", "Receipt", 20, [["SBI Current A/c", 4000], ["Suspense", -4000]], { narration: "unknown credit" }),
    // TDS deposit for November is not made
  ];
  return {
    masters: { company: { name: "Advantage Marketing", gstin: ADV_GSTIN, state: "Madhya Pradesh" }, groups: GROUPS, ledgers, at: "2026-12-10T10:00:00Z" },
    vouchers,
  };
}

export function rudra() {
  const ledgers = [
    L("Cash", "Cash-in-Hand", 10000),
    L("HDFC Bank", "Bank Accounts", 100000),
    L("Purchase 5%", "Purchase Accounts"),
    L("Input CGST 2.5%", "Duties & Taxes"),
    L("Input SGST 2.5%", "Duties & Taxes"),
    L("Advantage Marketing", "Sundry Creditors", 0, { gstin: ADV_GSTIN }),
  ];
  const vouchers = [
    V("2026-11-12", "Purchase", 1, [["Purchase 5%", 10000], ["Input CGST 2.5%", 250], ["Input SGST 2.5%", 250], ["Advantage Marketing", -10500]], { ref: "S-104" }),
    V("2026-11-20", "Payment", 2, [["Advantage Marketing", 5000], ["HDFC Bank", -5000]]),
  ];
  return {
    masters: { company: { name: "Rudra Herbals Private Limited", gstin: RUDRA_GSTIN }, groups: GROUPS, ledgers, at: "2026-12-10T10:00:00Z" },
    vouchers,
  };
}

export const B2B_JSON = {
  data: {
    rtnprd: "112026",
    docdata: {
      b2b: [
        { ctin: SUP_GSTIN, trdnm: "SUPPLIER ONE", inv: [
          { inum: "SO/1", dt: "12-11-2026", val: 23600, txval: 20000, igst: 0, cgst: 1800, sgst: 1800, itcavl: "Y", rev: "N" },
          { inum: "SO-2", dt: "13-11-2026", val: 12980, txval: 11000, igst: 0, cgst: 990, sgst: 990, itcavl: "Y", rev: "N" },
          { inum: "SO-3", dt: "20-11-2026", val: 1180, txval: 1000, igst: 0, cgst: 90, sgst: 90, itcavl: "Y", rev: "N" },
        ] },
        { ctin: TRANS_GSTIN, trdnm: "QUICK TRANSPORT", inv: [
          { inum: "QT-9", dt: "16-11-2026", val: 13440, txval: 12000, igst: 0, cgst: 720, sgst: 720, itcavl: "Y", rev: "N" },
        ] },
      ],
    },
  },
};

export const STATEMENT_ROWS = [
  ["State Bank of India"],
  ["Account statement"],
  ["Txn Date", "Value Date", "Description", "Ref No./Cheque No.", "Debit", "Credit", "Balance"],
  ["06/11/2026", "06/11/2026", "CASH DEPOSIT", "", "", "2,00,000.00", "4,14,000.00"],
  ["18/11/2026", "18/11/2026", "NEFT ALPHA TRADERS", "N123", "", "11,800.00", "4,25,800.00"],
  ["19/11/2026", "19/11/2026", "RTGS SUPPLIER ONE", "R55", "23,600.00", "", "4,02,200.00"],
  ["25/11/2026", "25/11/2026", "BANK CHARGES", "", "590.00", "", "4,01,610.00"],
];
