import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import * as F from "./fixtures.mjs";

// Marg's register (.xls as Marg saves it) against Tally bill by bill, tracked until Tally agrees; the daily follow-up's
// Suspense and Marg vs Tally sections. Made-up data only (tests/audit/files/marg-register.xls: made-up parties).
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const X = await jiti.import(path.join(root, "src/lib/audit/xls.ts"));
const MG = await jiti.import(path.join(root, "src/lib/audit/marg.ts"));
const R = await jiti.import(path.join(root, "src/lib/audit/registers.ts"));
const K = await jiti.import(path.join(root, "src/lib/audit/bank.ts"));
const FU = await jiti.import(path.join(root, "src/lib/audit/followup.ts"));
const S = await jiti.import(path.join(root, "src/lib/audit/settings.ts"));
const I = await jiti.import(path.join(root, "src/lib/audit/issues.ts"));

const xls = fs.readFileSync(path.join(here, "files/marg-register.xls"));

test("xls: an old Excel file (BIFF8) is read into rows: shared strings, numbers, text numbers", () => {
  const sheets = X.readXls(xls);
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].name, "MARG ERP AI+ Excel Report");
  const rows = sheets[0].rows;
  assert.equal(rows[0][0], "DEMO TRADERS");
  assert.equal(rows[7][0], "CR-000001");
  assert.equal(rows[7][3], 1050);
  assert.equal(rows[9][3], " -525.00", "a negative bill value Marg writes as text stays text");
  assert.equal(rows[22][0], 7, "a bill number Marg writes as a number");
  assert.throws(() => X.readXls(Buffer.from("not an excel file at all, just some text that is long enough".repeat(20))), /OLE2/);
});

test("Marg register: date rows, rate groups, page breaks, run-together cells, credit notes, the summary left out", () => {
  const book = MG.readMargRegister(X.readXls(xls)[0].rows);
  assert.deepEqual(book.period, { from: "2026-04-01", to: "2026-04-03" });
  assert.equal(book.gstin, "23ABCPD1234E1Z5", "the dealer's own GSTIN from the page heading, not a party's");
  assert.deepEqual(book.bills.map((b) => b.no), ["CR-000001", "CR-000002", "CN00001", "CR-000003", "CNEX001", "7", ""]);
  const by = Object.fromEntries(book.bills.map((b) => [b.no, b]));
  assert.equal(by["CR-000001"].date, "2026-04-01");
  assert.equal(by["CR-000001"].party, "ALPHA TRADERS BHOPAL");
  assert.deepEqual([by["CR-000001"].taxable, by["CR-000001"].cgst, by["CR-000001"].sgst], [1000, 25, 25]);
  assert.equal(by["CR-000002"].lines[0].rate, 18, "the 18% group: its rate is in the header text");
  assert.equal(by["CN00001"].kind, "CN");
  assert.equal(by["CN00001"].value, 525);
  assert.deepEqual([by["CR-000003"].igst, by["CR-000003"].cgst, by["CR-000003"].lines[0].rate], [100, 0, 5], "CS-GST = inter-state, IGST");
  // "-1000.00-25.00": the amount and SGST in one cell, the amount's own cell empty
  assert.deepEqual(by.CNEX001.lines.map((l) => [l.rate, l.taxable, l.sgst, l.cgst]), [[5, 1000, 25, 25], [18, 1000, 90, 90]]);
  assert.equal(by.CNEX001.kind, "CN");
  // 3000.0075 stored as one number: 3000.00 and the start of 75.00; SGST is taken as equal to CGST
  assert.deepEqual([by["7"].taxable, by["7"].sgst, by["7"].cgst], [3000, 75, 75]);
  assert.equal(by[""].date, "2026-04-03", "a bill Marg printed without a number is still read");
  assert.equal(book.docs.length, 8, "one doc per rate of a bill");
});

test("Marg file through readSalesSheet: Marg's layout first, the usual reader for anything else", () => {
  const rows = X.readXls(xls)[0].rows;
  const r = MG.readSalesSheet(rows, "x", () => ({ docs: [], problem: "should not be used" }));
  assert.equal(r.book.bills.length, 7);
  const other = MG.readSalesSheet([["Invoice No", "Date", "Taxable"], ["A1", "2026-04-01", 100]], "x", () => ({ docs: [{ no: "A1" }] }));
  assert.equal(other.book, undefined);
  assert.equal(other.docs[0].no, "A1");
  assert.equal(MG.billKey("CR-000001"), "CR1");
  assert.equal(MG.billKey("CN 00057"), MG.billKey("CN00057"));
});

// ------------------------------------------------------------------ Marg against Tally

const masters = { company: { name: "Demo" }, groups: F.GROUPS.map((g) => ({ ...g, parent: g.parent || "Primary" })), ledgers: [
  F.L("Alpha Traders", "Sundry Debtors", 0, { gstin: "23AAACA9999A1Z1" }), F.L("Cash Sales", "Sundry Debtors"), F.L("Delhi Distributors", "Sundry Debtors", 0, { gstin: F.DELHI_GSTIN }),
  F.L("Sales 5%", "Sales Accounts"), F.L("Output CGST 2.5%", "Duties & Taxes"), F.L("Output SGST 2.5%", "Duties & Taxes"), F.L("Output IGST 5%", "Duties & Taxes"),
  F.L("Suspense", "Suspense A/c"), F.L("SBI", "Bank Accounts"),
], at: "2026-04-10T00:00:00Z" };
const sale = (date, no, party, taxable, extra = {}) => F.V(date, "Sales", no, [[party, taxable * 1.05], ["Sales 5%", -taxable], ["Output CGST 2.5%", -taxable * 0.025], ["Output SGST 2.5%", -taxable * 0.025]], extra);
const note = (date, no, party, taxable) => F.V(date, "Credit Note", no, [[party, -taxable * 1.05], ["Sales 5%", taxable], ["Output CGST 2.5%", taxable * 0.025], ["Output SGST 2.5%", taxable * 0.025]]);
const mb = (no, date, value, extra = {}) => ({ no, date, party: "P", gstin: "", kind: "INV", value, taxable: Math.round((value / 1.05) * 100) / 100, cgst: Math.round((value / 1.05) * 0.025 * 100) / 100, sgst: Math.round((value / 1.05) * 0.025 * 100) / 100, igst: 0, other: 0, lines: [], ...extra });
const tallyOf = (vouchers) => R.registerBills({ masters, vouchers }, "2026-04-01", "2026-04-30");

test("Marg vs Tally: not in Tally (once its day has passed), differs, in Tally not in Marg, twice, number differs", () => {
  const marg = [
    mb("CR-000001", "2026-04-01", 1050, { gstin: "23AAACA9999A1Z1" }), // in Tally the same
    mb("CR-000002", "2026-04-01", 2100), // in Tally for 1050: differs
    mb("CR-000003", "2026-04-02", 1050), // not in Tally (due)
    mb("CR-000004", "2026-04-04", 1050), // yesterday's: not in Tally, still in time
    mb("CR-000005", "2026-04-02", 525), // Tally has it under another number
    mb("CN00001", "2026-04-02", 525, { kind: "CN" }), // credit note in Tally the same
  ];
  const tally = tallyOf([
    sale("2026-04-01", "CR-1", "Alpha Traders", 1000), // number written without zeros
    sale("2026-04-01", "CR-000002", "Cash Sales", 1000),
    sale("2026-04-02", "CR-9", "Cash Sales", 500),
    note("2026-04-02", "CN00001", "Cash Sales", 500),
    sale("2026-04-03", "CR-000099", "Cash Sales", 100), // not in Marg
    sale("2026-04-01", "CR-000001", "Alpha Traders", 1000), // CR-000001 entered twice
  ]);
  const c = MG.compareMargTally(marg, tally, { from: "2026-04-01", to: "2026-04-04", today: "2026-04-05" });
  const by = Object.fromEntries(c.rows.map((r) => [r.type + ":" + r.no, r]));
  assert.ok(!by["differs:CR-000001"], "CR-1 in Tally is CR-000001 in Marg");
  assert.match(by["differs:CR-000002"].what.join(), /bill value Rs 2,100 in Marg, Rs 1,050 in Tally/);
  assert.equal(by["not_in_tally:CR-000003"].due, true);
  assert.equal(by["not_in_tally:CR-000004"].due, false, "made yesterday: the accounts team enters it today");
  assert.match(by["differs:CR-000005"].what.join(), /bill no\. CR-000005 in Marg, CR-9 in Tally/);
  assert.ok(!c.rows.some((r) => r.no === "CN00001"), "the credit note agrees");
  assert.ok(by["not_in_marg:CR-000099"]);
  const twice = c.rows.find((r) => r.type === "not_in_marg" && MG.billKey(r.no) === "CR1");
  assert.match(twice.what[0], /entered twice in Tally/);
  assert.equal(c.matched, 4);
});

test("Marg vs Tally: a day entered in Tally as one entry is compared as the day's total", () => {
  const marg = [mb("CR-1", "2026-04-01", 1050), mb("CR-2", "2026-04-01", 1050), mb("CR-3", "2026-04-01", 1050), mb("CR-4", "2026-04-01", 1050)];
  const ok = MG.compareMargTally(marg, tallyOf([sale("2026-04-01", "DAY-1", "Cash Sales", 4000)]), { from: "2026-04-01", to: "2026-04-01", today: "2026-04-05" });
  assert.equal(ok.rows.length, 0, "the day's total agrees: no bill by bill differences");
  assert.equal(ok.days[0].consolidated, true);
  const short = MG.compareMargTally(marg, tallyOf([sale("2026-04-01", "DAY-1", "Cash Sales", 3000)]), { from: "2026-04-01", to: "2026-04-01", today: "2026-04-05" });
  assert.deepEqual(short.rows.map((r) => r.type), ["day"]);
});

test("Marg vs Tally tracked: open from the first day until Tally agrees, back-dated marked, cleared kept a month", () => {
  const opts = { from: "2026-04-01", to: "2026-04-30", today: "2026-04-05" };
  const marg1 = [mb("CR-1", "2026-04-01", 1050), mb("CR-2", "2026-04-02", 1050)];
  const t1 = tallyOf([sale("2026-04-01", "CR-1", "Cash Sales", 1000)]);
  const day1 = MG.trackMargTally([], MG.compareMargTally(marg1, t1, opts), "2026-04-05");
  assert.deepEqual(day1.map((i) => [i.no, i.status, i.backdated]), [["CR-2", "open", false]], "the first list is the baseline");
  // next day: CR-2 still not entered; Marg changed CR-1 (back-dated) and Tally does not agree; an old bill turns up
  const changes = new Map([["INV|CR1", { what: "changed", seen: "2026-04-06", note: "taxable 1000 → 2000" }]]);
  const marg2 = [mb("CR-1", "2026-04-01", 2100), mb("CR-2", "2026-04-02", 1050), mb("CR-0", "2026-03-20", 525)];
  const day2 = MG.trackMargTally(day1, MG.compareMargTally(marg2, t1, { ...opts, from: "2026-03-01", today: "2026-04-06" }), "2026-04-06", changes);
  const by = Object.fromEntries(day2.map((i) => [i.no, i]));
  assert.equal(by["CR-2"].since, "2026-04-05", "kept with the day it was first found");
  assert.equal(by["CR-1"].backdated, true);
  assert.equal(by["CR-1"].change.what, "changed");
  assert.equal(by["CR-0"].backdated, true, "a bill 17 days old found only now");
  const f = MG.margTallyFindings(day2);
  assert.equal(f.length, 3);
  assert.ok(f.every((x) => x.key.startsWith("marg:tally:") && x.area === "sales"));
  assert.match(f.find((x) => x.voucher === "CR-1").title, /^Back-dated – Marg and Tally bill differ/);
  // Tally corrected: all three agree now
  const t3 = tallyOf([sale("2026-04-01", "CR-1", "Cash Sales", 2000), sale("2026-04-02", "CR-2", "Cash Sales", 1000), sale("2026-03-20", "CR-0", "Cash Sales", 500)]);
  const t3b = [...t3, ...R.registerBills({ masters, vouchers: [sale("2026-03-20", "CR-0", "Cash Sales", 500)] }, "2026-03-01", "2026-03-31")];
  const day3 = MG.trackMargTally(day2, MG.compareMargTally(marg2, t3b, { ...opts, from: "2026-03-01", today: "2026-04-07" }), "2026-04-07");
  assert.ok(day3.every((i) => i.status === "cleared" && i.clearedOn === "2026-04-07"), JSON.stringify(day3.map((i) => [i.no, i.status, i.what])));
  assert.equal(MG.margTallyFindings(day3).length, 0);
  assert.equal(MG.trackMargTally(day3, MG.compareMargTally([], [], opts), "2026-05-20").length, 0, "cleared ones drop off after a month");
});

// ------------------------------------------------------------------ Suspense and the daily follow-up

test("Suspense: an entry is a query from its day, the same query once it is old", () => {
  const books = { masters, vouchers: [F.V("2026-04-04", "Receipt", 11, [["SBI", 5000], ["Suspense", -5000]], { narration: "NEFT unknown" })] };
  const s = S.defaultSettings("D", "Demo");
  const young = K.suspenseFindings(K.suspense(books, "2026-04-01", "2026-04-30", "2026-04-05"), s);
  assert.equal(young.length, 1);
  assert.equal(young[0].check, "suspense_entry");
  assert.equal(young[0].date, "2026-04-04");
  const old = K.suspenseFindings(K.suspense(books, "2026-04-01", "2026-05-30", "2026-05-30"), s);
  assert.equal(old.find((x) => x.voucher === "11").key, young[0].key, "the same query as it ages");
  assert.equal(old.find((x) => x.voucher === "11").check, "suspense_old");
});

test("Daily report: the Suspense entries and the Marg vs Tally bills of the dates chosen", () => {
  const at = "2026-04-05T03:00:00Z";
  const issue = (key, check, title, date, voucher, extra = {}) => ({ key, id: key, source: "check", area: "bank", check, severity: "high", title, date, voucher, status: "open", firstFound: at, lastFound: at, events: [], ...extra });
  const susp = issue("bank:suspense_old:s:2026-04-04:11", "suspense_entry", "Entry put to Suspense", "2026-04-04", "11");
  const suspOld = issue("bank:suspense_old:s:2026-03-01:3", "suspense_old", "Suspense entry 35 days old", "2026-03-01", "3");
  const mtOld = issue("marg:tally:differs:INV:CR1", "marg_differs", "Back-dated – Marg and Tally bill differ", "2026-03-20", "CR-1", { area: "sales", detail: "… Open since 2026-04-02." });
  const mtNew = issue("marg:tally:not_in_tally:INV:CR2", "marg_not_in_tally", "Marg bill not entered in Tally", "2026-04-02", "CR-2", { area: "sales" });
  const change = issue("gst:marg:changed:CR1:INV", "marg_changed", "Bill changed in Marg after it was made", "2026-03-20", "CR-1", { area: "gst" });
  const cash = issue("cash:x", "cash_negative", "Cash negative", "2026-04-04", "9", { area: "cash" });
  const f = FU.prepareFollowUp([susp, suspOld, mtOld, mtNew, change, cash], [], "2026-03-20", "2026-04-04");
  assert.deepEqual(f.items.map((x) => x.id), ["cash:x"], "Suspense and Marg points have their own sections");
  assert.deepEqual(f.suspense.map((x) => x.id), [susp.id], "only the Suspense entries dated in the range");
  assert.deepEqual(f.marg.map((x) => x.id), [mtOld.id, mtNew.id], "Marg bills of the range; Marg's own change point of the same bill not twice; back-dated first");
  assert.equal(f.marg[0].backdated, true);
  assert.equal(f.marg[0].since, "2026-04-02");
  const text = FU.followUpText(f, { name: "Demo", contacts: [] }, "Staff");
  assert.match(text, /Entries put to Suspense \(1\)/);
  assert.match(text, /Marg vs Tally sales – please correct Tally as per Marg, 1 back-dated \(2\)/);
  assert.match(text, /\[BACK-DATED\]/);
  const doc = FU.followUpDoc(f, { name: "Demo" });
  assert.deepEqual(doc.sections.map((s) => s.title.replace(/ \(.*$/, "")), ["Summary of the entries dated 20 Mar 2026 to 04 Apr 2026", "Points to correct", "Entries put to Suspense", "Marg vs Tally sales – correct Tally as per Marg"]);
  const oneDay = FU.prepareFollowUp([susp, suspOld, mtOld, mtNew, change, cash], [], "2026-04-04");
  assert.deepEqual(oneDay.marg.map((x) => x.id), [], "a Marg bill of another date is not in this date's report");
  // sent; CR-2 is entered (closed), CR-1 still differs: asked again in the Marg section, CR-2 done
  const sent = { ...f, status: "sent", sent: [{ by: "S", at: "2026-04-05T06:00:00Z", via: ["email"], to: [] }] };
  const closed = I.act(mtNew, { kind: "close", note: "entered in Tally" }, { id: "d", name: "Desk", role: "admin" }, new Date("2026-04-05T12:00:00Z"));
  const next = FU.prepareFollowUp([susp, suspOld, mtOld, closed, change, cash], [sent], "2026-03-20", "2026-04-04");
  assert.deepEqual(next.marg.map((x) => [x.id, x.times]), [[mtOld.id, 1]]);
  assert.ok(next.suspense.some((x) => x.id === susp.id && x.times === 1), "a Suspense entry sent and still open shows it was asked");
  assert.ok(next.done.some((d) => d.voucher === "CR-2"));
  const carry = FU.prepareFollowUp([susp, suspOld, mtOld, closed, change, cash], [sent], "2026-04-05", "2026-04-05", new Date(), { carry: true });
  assert.ok(carry.pending.some((x) => x.id === susp.id), "with carry: of other dates, NOT DONE YET");
});
