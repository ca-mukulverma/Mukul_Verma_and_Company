// Reads a stand-in TallyPrime (answering like Tally's XML server) and checks
// the figures worked out from it.   Run: npm test
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readCompany } from "../lib/tally.js";
import { ledgerFigures, targetFor, salesmanRows } from "../lib/report.js";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const COMPANY = "City Motors Govindpura 2023";

const books = {
  groups: [
    { name: "Sundry Debtors", parent: "Current Assets", reserved: "Sundry Debtors" },
    { name: "Sales Accounts", parent: "", reserved: "Sales Accounts" },
    { name: "Amar", parent: "Sundry Debtors" },
    { name: "Amar - Sehore", parent: "Amar" }, // a sub-group: still Amar's
    { name: "Faizal", parent: "Sundry Debtors" },
    { name: "Counter Sales", parent: "Sundry Debtors" }, // not a salesman
  ],
  voucherTypes: [
    { name: "Sales", parent: "Sales" },
    { name: "Sales GST", parent: "Sales" },
    { name: "Receipt", parent: "Receipt" },
    { name: "Cash Receipt", parent: "Receipt" },
    { name: "Credit Note", parent: "Credit Note" },
    { name: "Journal", parent: "Journal" },
  ],
  // Tally: negative is debit
  ledgers: [
    { name: "Sharma Auto & Sons", parent: "Amar", closing: -8800 },
    { name: "Sehore Motors", parent: "Amar - Sehore", closing: -5000 },
    { name: "Khan Garage", parent: "Faizal", closing: 0 },
    { name: "Walk-in Customer", parent: "Counter Sales", closing: -999 },
    { name: "Sales @ 18%", parent: "Sales Accounts", closing: 50000 },
    { name: "CGST", parent: "Duties & Taxes", closing: 0 },
    { name: "SGST", parent: "Duties & Taxes", closing: 0 },
    { name: "HDFC Bank", parent: "Bank Accounts", closing: 0 },
    { name: "Discount Allowed", parent: "Indirect Expenses", closing: 0 },
  ],
  vouchers: [
    { id: 1, date: "20261103", type: "Sales GST", no: "GB/101", e: [["Sharma Auto & Sons", -11800], ["Sales @ 18%", 10000], ["CGST", 900], ["SGST", 900]] },
    { id: 2, date: "20261110", type: "Cash Receipt", no: "CR/5", narration: "Cash by Amar", e: [["HDFC Bank", -5000], ["Sharma Auto & Sons", 5000]] },
    { id: 3, date: "20261112", type: "Credit Note", no: "CN/1", e: [["Sales @ 18%", -1000], ["Sharma Auto & Sons", 1000]] },
    { id: 4, date: "20261115", type: "Sales GST", no: "GB/102", cancelled: true, e: [["Sharma Auto & Sons", -99999], ["Sales @ 18%", 99999]] },
    { id: 5, date: "20261201", type: "Journal", no: "J/1", e: [["Discount Allowed", -200], ["Sharma Auto & Sons", 200]] },
    { id: 6, date: "20261020", type: "Sales", no: "GB/90", e: [["Sehore Motors", -5900], ["Sales @ 18%", 5000], ["CGST", 450], ["SGST", 450]] },
    { id: 7, date: "20261105", type: "Receipt", no: "R/7", e: [["HDFC Bank", -3000], ["Khan Garage", 3000]] },
    { id: 8, date: "20261105", type: "Sales", no: "GB/103", e: [["Walk-in Customer", -999], ["Sales @ 18%", 999]] },
  ],
};

function voucherXml(v) {
  const lists = v.e.map(([l, a]) => `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${esc(l)}</LEDGERNAME><AMOUNT>${a.toFixed(2)}</AMOUNT><BILLALLOCATIONS.LIST><NAME>x</NAME><AMOUNT>1</AMOUNT></BILLALLOCATIONS.LIST></ALLLEDGERENTRIES.LIST>`).join("");
  return `<VOUCHER REMOTEID="r-${v.id}" VCHTYPE="${esc(v.type)}" ACTION="Create"><DATE TYPE="Date">${v.date}</DATE><VOUCHERTYPENAME>${esc(v.type)}</VOUCHERTYPENAME><VOUCHERNUMBER>${v.no}</VOUCHERNUMBER><NARRATION>${esc(v.narration ?? "")}</NARRATION><ISCANCELLED>${v.cancelled ? "Yes" : "No"}</ISCANCELLED><ISOPTIONAL>No</ISOPTIONAL><MASTERID> ${v.id}</MASTERID>${lists}</VOUCHER>`;
}

function startTally() {
  const asked = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      asked.push(body);
      const type = /<COLLECTION[^>]*><TYPE>([^<]+)<\/TYPE>/.exec(body)?.[1];
      const company = /<SVCURRENTCOMPANY>([^<]*)</.exec(body)?.[1];
      const wrap = (x) => `<ENVELOPE><BODY><DATA><COLLECTION>${x}</COLLECTION></DATA></BODY></ENVELOPE>`;
      let out;
      if (type === "Company") out = wrap(`<COMPANY NAME="${esc(COMPANY)}"/><COMPANY NAME="Someone Else Ltd"/>`);
      else if (company !== esc(COMPANY)) out = "<ENVELOPE><BODY><DATA><LINEERROR>Could not set SVCurrentCompany</LINEERROR></DATA></BODY></ENVELOPE>";
      else if (type === "Group") out = wrap(books.groups.map((g) => `<GROUP NAME="${esc(g.name)}" RESERVEDNAME="${esc(g.reserved ?? "")}"><PARENT TYPE="String">${esc(g.parent)}</PARENT></GROUP>`).join(""));
      else if (type === "VoucherType") out = wrap(books.voucherTypes.map((v) => `<VOUCHERTYPE NAME="${esc(v.name)}"><PARENT TYPE="String">${esc(v.parent)}</PARENT></VOUCHERTYPE>`).join(""));
      else if (type === "Ledger") out = wrap(books.ledgers.map((l) => `<LEDGER NAME="${esc(l.name)}"><PARENT TYPE="String">${esc(l.parent)}</PARENT><CLOSINGBALANCE TYPE="Amount">${l.closing.toFixed(2)}</CLOSINGBALANCE></LEDGER>`).join(""));
      // every voucher whatever the period asked (the worst case): none may count twice
      else if (type === "Voucher") out = wrap(books.vouchers.map(voucherXml).join(""));
      res.writeHead(200, { "Content-Type": "text/xml" });
      res.end(out ?? "<RESPONSE>Unknown Request</RESPONSE>");
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ port: server.address().port, asked, close: () => server.close() })));
}

test("reads the salesman groups, their parties and vouchers from Tally", async () => {
  const tally = await startTally();
  try {
    const snap = await readCompany({ host: "127.0.0.1", port: tally.port }, { name: COMPANY, groups: ["amar", "Faizal", "Rohit"] }, { from: "2026-10-01", to: "2026-12-02" });
    assert.deepEqual(snap.missingGroups, ["Rohit"]);
    // only Export requests, only for this company
    assert.ok(tally.asked.every((b) => b.includes("<TALLYREQUEST>Export</TALLYREQUEST>")));
    assert.ok(tally.asked.filter((b) => b.includes("SVCURRENTCOMPANY")).every((b) => b.includes(esc(COMPANY))));

    const names = snap.ledgers.map((l) => l.name).sort();
    assert.deepEqual(names, ["Khan Garage", "Sehore Motors", "Sharma Auto & Sons"]); // not the counter-sales party
    const sharma = snap.ledgers.find((l) => l.name === "Sharma Auto & Sons");
    assert.equal(sharma.salesman, "Amar");
    assert.equal(snap.ledgers.find((l) => l.name === "Sehore Motors").salesman, "Amar");
    assert.equal(snap.ledgers.find((l) => l.name === "Sehore Motors").subGroup, "Amar - Sehore");
    assert.equal(sharma.closing, 8800);
    assert.equal(sharma.opening, 8800 - (11800 - 5000 - 1000 - 200)); // 3200
    assert.equal(sharma.entries.length, 4); // the cancelled bill is left out, nothing twice
    const bill = sharma.entries[0];
    assert.deepEqual([bill.d, bill.b, bill.dr, bill.tx, bill.p], ["2026-11-03", "sales", 11800, 10000, "Sales @ 18%"]);
    assert.equal(sharma.entries[1].b, "receipt"); // "Cash Receipt" counts as a receipt

    const nov = ledgerFigures(sharma, "2026-11-01", "2026-11-30", "gross", snap.from);
    assert.equal(nov.opening, 3200);
    assert.equal(nov.gross, 11800);
    assert.equal(nov.taxable, 10000);
    assert.equal(nov.returns, 1000);
    assert.equal(nov.netSales, 10800);
    assert.equal(nov.receipts, 5000);
    assert.equal(nov.closing, 9000);
    assert.equal(ledgerFigures(sharma, "2026-11-01", "2026-11-30", "taxable", snap.from).netSales, Math.round(10000 - 1000 * (10000 / 11800)));

    // Salesman totals with targets
    const settings = { companies: [{ id: "gp", label: "Govindpura", name: COMPANY, groups: ["Amar", "Faizal"] }], salesBasis: "gross" };
    const targets = { "gp:Amar": { "month:2026-11": { sales: 20000, recovery: 10000 } } };
    const rows = salesmanRows({ settings, snapshots: { gp: snap }, targets }, "2026-11-01", "2026-11-30");
    const amar = rows.find((r) => r.name === "Amar");
    assert.equal(amar.parties, 2);
    assert.equal(amar.netSales, 10800);
    assert.equal(amar.salesPct, 54);
    assert.equal(amar.recoveryPct, 50);
    assert.equal(amar.closing, 9000 + 5000); // Sehore Motors closes at 5000 Dr in Tally
    const faizal = rows.find((r) => r.name === "Faizal");
    assert.equal(faizal.receipts, 3000);
    assert.equal(faizal.target.sales, null);
  } finally {
    tally.close();
  }
});

test("a company that is not open is reported", async () => {
  const tally = await startTally();
  try {
    await assert.rejects(readCompany({ host: "127.0.0.1", port: tally.port }, { name: "City Motors Gwalior", groups: ["AMIT"] }, { from: "2026-11-01", to: "2026-11-30" }), /not open in TallyPrime.*Open now: City Motors Govindpura 2023/);
  } finally {
    tally.close();
  }
});

test("Tally not running is reported plainly", async () => {
  await assert.rejects(readCompany({ host: "127.0.0.1", port: 1 }, { name: COMPANY, groups: ["Amar"] }, { from: "2026-11-01", to: "2026-11-30" }), /not reachable/);
});

test("targets: month as set, week and other periods shared out by days", () => {
  const t = { x: { "month:2026-11": { sales: 300000, recovery: 150000 }, "month:2026-12": { sales: 310000 }, "week:2026-11-23": { sales: 100000 } } };
  assert.deepEqual(targetFor(t, "x", "2026-11-01", "2026-11-30"), { sales: 300000, salesBasis: "set", recovery: 150000, recoveryBasis: "set" });
  assert.equal(targetFor(t, "x", "2026-11-23", "2026-11-29").sales, 100000); // the week's own
  assert.equal(targetFor(t, "x", "2026-11-23", "2026-11-29").recovery, 35000); // 7 days of 150000/30
  assert.equal(targetFor(t, "x", "2026-11-02", "2026-11-02").sales, 10000);
  // a week across two months: 1 day of Nov + 6 of Dec
  assert.equal(targetFor(t, "x", "2026-11-30", "2026-12-06").sales, 10000 + 60000);
  assert.equal(targetFor(t, "x", "2027-01-01", "2027-01-31").sales, null);
});

test("ageing takes payments against the oldest bills", () => {
  const ledger = {
    opening: 1000,
    entries: [
      { d: "2026-08-01", b: "sales", dr: 5000, cr: 0 },
      { d: "2026-10-15", b: "sales", dr: 3000, cr: 0 },
      { d: "2026-11-20", b: "receipt", dr: 0, cr: 4000 },
      { d: "2026-11-25", b: "sales", dr: 2000, cr: 0 },
    ],
  };
  const f = ledgerFigures(ledger, "2026-11-01", "2026-11-30", "gross", "2026-04-01");
  assert.equal(f.closing, 7000);
  assert.deepEqual([f.age.d0_30, f.age.d31_60, f.age.d61_90, f.age.d90], [2000, 3000, 0, 2000]);
});
