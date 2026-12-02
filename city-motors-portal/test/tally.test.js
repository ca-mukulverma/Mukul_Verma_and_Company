// Reads a stand-in TallyPrime (answering like Tally's XML server) and checks
// the figures worked out from it.   Run: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { readCompany } from "../connector/tally.js";
import { ledgerFigures, targetFor, salesmanRows } from "../lib/report.js";

import { COMPANY, startTally, esc } from "./stand-in-tally.js";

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
