import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import * as F from "./fixtures.mjs";

// The Internal Audit changes of Dec 2026 (docs/AUDIT_DESK.md): GSTR-3B with 2B in full, GSTR-1 rate splitting and
// wrong rates, queries by kind and off the visit list, the daily follow-up, the client report, new ledgers and the
// two companies entry by entry. Made-up data only.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const R = await jiti.import(path.join(root, "src/lib/audit/registers.ts"));
const GST = await jiti.import(path.join(root, "src/lib/audit/gst.ts"));
const CAT = await jiti.import(path.join(root, "src/lib/audit/categories.ts"));
const FU = await jiti.import(path.join(root, "src/lib/audit/followup.ts"));
const CR = await jiti.import(path.join(root, "src/lib/audit/clientreport.ts"));
const NL = await jiti.import(path.join(root, "src/lib/audit/newledgers.ts"));
const M = await jiti.import(path.join(root, "src/lib/audit/more.ts"));
const TXT = await jiti.import(path.join(root, "src/lib/audit/share-text.ts"));

const masters = (ledgers, at = "2026-12-01T00:00:00Z") => ({ company: { name: "X" }, groups: [...F.GROUPS.map((g) => ({ ...g, parent: g.parent || "Primary" }))], ledgers, at });
const settings = { code: "ADV", name: "Advantage", gstin: F.ADV_GSTIN, contacts: [{ name: "Ravi", phone: "9999999999", email: "ravi@example.com" }] };

test("GSTR-1: a bill at two rates is split rate by rate (no 10.63%); a bill with wrong tax is listed", () => {
  const m = masters([F.L("5 GST MEDICINE SALE", "Sales Accounts"), F.L("12 GST MEDICINE SALE", "Sales Accounts"), F.L("S CGST", "Duties & Taxes"), F.L("S SGST", "Duties & Taxes"), F.L("Walk-in", "Sundry Debtors"), F.L("Round Off", "Indirect Expenses")]);
  const books = { masters: m, vouchers: [
    F.V("2026-11-02", "Sales", "CR-6", [["Walk-in", 24668], ["5 GST MEDICINE SALE", -21648], ["12 GST MEDICINE SALE", -1729.78], ["S CGST", -644.99], ["S SGST", -644.99], ["Round Off", -0.24]]),
    F.V("2026-11-02", "Sales", "CR-7", [["Walk-in", 24468], ["5 GST MEDICINE SALE", -21648], ["12 GST MEDICINE SALE", -1729.78], ["S CGST", -544.99], ["S SGST", -544.99], ["Round Off", -0.24]]),
  ] };
  const w = GST.gstr1Working("2026-11", "23", null, R.registerBills(books, "2026-11-01", "2026-11-30"));
  assert.deepEqual(w.b2cs.map((x) => x.rate), [5, 12], "only real rates in B2C small");
  assert.equal(Math.round(w.b2cs.reduce((t, x) => t + x.taxable, 0)), Math.round(2 * (21648 + 1729.78)));
  assert.deepEqual(w.rateIssues.map((x) => x.no), ["CR-7"], "CR-7 carries 200 less tax");
  assert.equal(GST.rateIssueFindings(w.rateIssues, "2026-11")[0].check, "gst_rate_wrong");
});

test("GSTR-3B: input tax as per 2B in full, nothing held back; filed 3B compared head by head", () => {
  const m = masters([F.L("Supplier", "Sundry Creditors", 0, { gstin: F.SUP_GSTIN }), F.L("Purchase 18%", "Purchase Accounts"), F.L("Input CGST 9%", "Duties & Taxes"), F.L("Input SGST 9%", "Duties & Taxes"), F.L("Sales 18%", "Sales Accounts"), F.L("Output CGST 9%", "Duties & Taxes"), F.L("Output SGST 9%", "Duties & Taxes"), F.L("Cash", "Cash-in-Hand")]);
  const books = { masters: m, vouchers: [
    F.V("2026-11-03", "Purchase", "A-1", [["Purchase 18%", 1000], ["Input CGST 9%", 90], ["Input SGST 9%", 90], ["Supplier", -1180]], { ref: "A-1" }),
    F.V("2026-11-10", "Sales", "S-1", [["Cash", 5900], ["Sales 18%", -5000], ["Output CGST 9%", -450], ["Output SGST 9%", -450]]),
  ] };
  const doc = (invNo, taxable) => ({ gstin: F.SUP_GSTIN, supplier: "S", invNo, date: "2026-11-03", taxable, igst: 0, cgst: taxable * 0.09, sgst: taxable * 0.09, cess: 0, itcAvailable: true, rcm: false, kind: "B2B", period: "2026-11" });
  const docs = [doc("A-1", 1000), doc("A-2", 2000)]; // A-2 not entered in Tally
  const w = GST.working3b("2026-11", R.registerBills(books, "2026-04-01", "2026-11-30"), docs, [], settings);
  assert.equal(w.itc2b.cgst, 270, "A-1 and A-2 both taken");
  assert.equal(w.notInBooks.count, 1);
  assert.equal(w.payable.cgst, 180, "450 less 270");
  const rows = GST.compare3b(w, { outward: { taxable: 5000, igst: 0, cgst: 450, sgst: 450 }, rcmInward: { taxable: 0, igst: 0, cgst: 0, sgst: 0 }, itcOther: { igst: 0, cgst: 90, sgst: 90 }, itcRcm: { igst: 0, cgst: 0, sgst: 0 }, itcNet: { igst: 0, cgst: 90, sgst: 90 } });
  assert.deepEqual(rows.filter((r) => r.differs).map((r) => r.label.slice(0, 5)), ["4A(5)", "Total"], "filed only A-1's input tax");
  assert.equal(rows.find((r) => r.label.startsWith("4A(5)")).difference.cgst, -180, "filed − working");
});

const issue = (key, check, title, extra = {}) => ({ key, check, title, area: "cash", severity: "medium", id: key, source: "check", status: "open", firstFound: "2026-12-16T05:00:00Z", lastFound: "2026-12-16T05:00:00Z", events: [{ at: "2026-12-16T05:00:00Z", by: "Desk", what: "found" }], ...extra });

test("queries by kind; GST follow-up stays off the visit list", () => {
  const list = [
    issue("cash:negative:Cash:2026-04-06", "cash_negative", "Cash balance negative on 2026-04-06"),
    issue("cash:negative:Cash:2026-04-03", "cash_negative", "Cash balance negative on 2026-04-03"),
    issue("purchase:track:nb:X", "2b_not_in_books", "In GSTR-2B, bill not entered in Tally"),
  ];
  assert.deepEqual(list.filter(CAT.onVisitList).map((i) => i.check), ["cash_negative", "cash_negative"]);
  assert.deepEqual(CAT.categories(list.filter(CAT.onVisitList)).map((c) => `${c.name}:${c.count}`), ["Cash balance negative:2"]);
});

test("daily follow-up: new points of the day; sent and still open comes again with the count; done is listed", () => {
  const a = issue("a", "cash_negative", "Cash balance negative", { date: "2026-12-15" });
  const b = issue("b", "bank_to_suspense", "Bank entry put to Suspense", { date: "2026-12-14", firstFound: "2026-12-14T05:00:00Z" });
  const first = { ...FU.prepareFollowUp([a, b], [], "2026-12-15"), status: "sent", sent: [{ by: "S", at: "2026-12-16T05:00:00Z", via: ["email"], to: [] }] };
  assert.deepEqual(first.items.map((x) => x.id), ["a"], "only the day's entries (or found that day)");
  const closedA = { ...a, status: "closed", events: [...a.events, { at: "2026-12-16T10:00:00Z", by: "Desk", what: "closed" }] };
  const c = issue("c", "cash_negative", "Cash balance negative", { date: "2026-12-16", firstFound: "2026-12-17T05:00:00Z" });
  const next = FU.prepareFollowUp([closedA, b, c], [first], "2026-12-16");
  assert.deepEqual(next.items.map((x) => x.id), ["c"]);
  assert.deepEqual(next.done.map((x) => x.title), ["Cash balance negative"]);
  const third = FU.prepareFollowUp([closedA, { ...b, date: "2026-12-15" }, c], [first], "2026-12-17");
  assert.equal(third.pending.length, 0, "b was never sent: not a reminder");
  const sentB = { ...FU.prepareFollowUp([{ ...b, date: "2026-12-16" }], [], "2026-12-16"), status: "sent", sent: [{ by: "S", at: "2026-12-17T05:00:00Z", via: ["whatsapp"], to: [] }] };
  const again = FU.prepareFollowUp([b], [sentB], "2026-12-17");
  assert.equal(again.pending[0].times, 1);
  assert.match(FU.followUpText(again, settings, "Staff"), /NOT DONE YET/);
});

test("daily follow-up: only vouchers dated that day or entered / changed that day", () => {
  const dated = issue("d", "cash_negative", "Cash paid over limit", { date: "2026-12-16", firstFound: "2026-12-17T05:00:00Z", voucher: "12" });
  const edited = issue("e", "bank_suspense", "Bank entry in suspense", { key: "bank:suspense:G-OLD", date: "2026-11-03", firstFound: "2026-12-16T09:00:00Z", voucher: "7" });
  const backDated = issue("b", "cash_negative", "Cash paid over limit", { key: "cash:x:G-NEW", date: "2026-12-02", firstFound: "2026-12-17T04:00:00Z", voucher: "40" });
  const byNumber = issue("n", "cash_negative", "Cash paid over limit", { date: "2026-12-10", firstFound: "2026-12-17T04:00:00Z", voucher: "55" });
  const foundOnly = issue("f", "cash_negative", "Cash paid over limit", { date: "2026-10-01", firstFound: "2026-12-16T09:00:00Z", voucher: "3" });
  const touched = [{ guid: "G-NEW", number: "40", date: "2026-12-02" }, { guid: "G-X", number: "55", date: "2026-12-10" }];
  const f = FU.prepareFollowUp([dated, edited, backDated, byNumber, foundOnly], [], "2026-12-16", new Date(), touched);
  assert.deepEqual(f.items.map((x) => x.id).sort(), ["b", "d", "n"], "found on the 16th alone, on an old voucher not changed then, is left out");
  assert.match(FU.followUpText(f, settings, "Staff"), /entries dated or changed on/);
  const none = FU.prepareFollowUp([edited, foundOnly], [], "2026-12-16", new Date(), []);
  assert.equal(none.items.length, 0, "a day with no changes in Tally: only vouchers dated that day");
});

test("client report: corrected by the report date is marked with the date; pending with the reason", () => {
  const a = issue("a", "cash_negative", "Cash balance negative", { status: "closed", events: [{ at: "2026-12-02T05:00:00Z", by: "Desk", what: "found" }, { at: "2026-12-10T06:00:00Z", by: "Desk", what: "closed", note: "No longer found: cleared in the data" }], firstFound: "2026-12-02T05:00:00Z" });
  const b = issue("b", "bank_to_suspense", "Bank entry put to Suspense", { status: "not_done", events: [{ at: "2026-12-02T05:00:00Z", by: "Desk", what: "found" }, { at: "2026-12-05T06:00:00Z", by: "Ravi", what: "not done", note: "party not known yet" }], firstFound: "2026-12-02T05:00:00Z" });
  const old = issue("o", "cash_negative", "Old", { status: "closed", firstFound: "2026-10-01T05:00:00Z", events: [{ at: "2026-10-01T05:00:00Z", by: "Desk", what: "found" }, { at: "2026-10-05T05:00:00Z", by: "Desk", what: "closed" }] });
  const r = CR.clientReport([a, b, old], settings, "2026-12-01", "2026-12-15", "Staff");
  assert.equal(r.totals.found, 2, "the one corrected before the period is left out");
  assert.match(r.rows.find((x) => x.kind === "Cash balance negative").status, /^Corrected on 10 Dec 2026/);
  assert.match(r.rows.find((x) => x.kind === "Bank entry put to Suspense").status, /^Pending: party not known yet/);
  const early = CR.clientReport([a, b], settings, "2026-12-01", "2026-12-08", "Staff");
  assert.equal(early.totals.corrected, 0, "on 8 Dec it was not yet corrected");
  assert.equal(CR.clientReportDoc(r).sections[1].rows.length, 2);
});

test("new ledgers: the baseline is the last snapshot; later ledgers are new", () => {
  const m1 = masters([F.L("Cash", "Cash-in-Hand"), F.L("Rent", "Indirect Expenses")]);
  const reg = NL.updateRegister(null, m1, ["Cash"], "2026-12-01T00:00:00Z");
  assert.equal(reg.ledgers["rent"]?.first ?? Object.values(reg.ledgers).find((l) => l.name === "Rent").first, "2026-12-01T00:00:00Z", "Rent was not in the snapshot");
  const m2 = masters([...m1.ledgers, F.L("Ram Transport", "Indirect Expenses")]);
  const reg2 = NL.updateRegister(reg, m2, null, "2026-12-05T00:00:00Z");
  const rows = NL.newLedgerRows(reg2, m2);
  assert.deepEqual(rows.map((r) => r.name), ["Ram Transport", "Rent"]);
  assert.match(rows[0].hint.rcm, /GTA/);
  assert.match(rows[0].hint.tds, /194C/);
});

test("two companies entry by entry: what to add on each side; same bill, different amount", () => {
  const a = { masters: masters([F.L("Rudra A/c", "Sundry Debtors"), F.L("Sales", "Sales Accounts"), F.L("Bank", "Bank Accounts")]), vouchers: [
    F.V("2026-11-02", "Sales", "S-1", [["Rudra A/c", 1000], ["Sales", -1000]]),
    F.V("2026-11-05", "Sales", "S-2", [["Rudra A/c", 500], ["Sales", -500]]),
    F.V("2026-11-09", "Sales", "S-3", [["Rudra A/c", 700], ["Sales", -700]]),
  ] };
  const b = { masters: masters([F.L("Advantage A/c", "Sundry Creditors"), F.L("Purchase", "Purchase Accounts"), F.L("Bank", "Bank Accounts")]), vouchers: [
    F.V("2026-11-03", "Purchase", "P-1", [["Purchase", 1000], ["Advantage A/c", -1000]], { ref: "S-1" }),
    F.V("2026-11-09", "Purchase", "P-3", [["Purchase", 770], ["Advantage A/c", -770]], { ref: "S-3" }),
    F.V("2026-11-20", "Payment", "9", [["Advantage A/c", 300], ["Bank", -300]]),
  ] };
  const e = M.pairEntries(a, b, { mine: "Rudra A/c", theirs: "Advantage A/c" }, "2026-11-01", "2026-11-30");
  assert.deepEqual(e.mineOnly.map((x) => x.no), ["S-2"], "Rudra must enter S-2");
  assert.deepEqual(e.theirsOnly.map((x) => x.no), ["9"], "their payment not entered here");
  assert.deepEqual(e.amountDiff.map((d) => `${d.mine.no}/${d.theirs.no}`), ["S-3/P-3"]);
});

test("WhatsApp text of a table: first rows and a count of the rest", () => {
  const t = TXT.shareText({ title: "T", sections: [{ head: ["a"], rows: Array.from({ length: 30 }, (_, i) => [i]) }] }, 25);
  assert.match(t, /and 5 more/);
});

test("vouchers pulled today: counted per day (IST) from the pulls, not from masters or sweeps", async () => {
  const SY = await jiti.import(path.join(root, "src/lib/audit/sync.ts"));
  let st = SY.emptyState();
  st = SY.logPull(st, { at: "2026-12-16T20:00:00Z", pc: "PC", kind: "changes", count: 40 }); // 17 Dec 01:30 IST
  st = SY.logPull(st, { at: "2026-12-17T05:00:00Z", pc: "PC", kind: "changes", count: 12 });
  st = SY.logPull(st, { at: "2026-12-17T06:00:00Z", pc: "PC", kind: "masters", count: 800 });
  st = SY.logPull(st, { at: "2026-12-15T06:00:00Z", pc: "PC", kind: "changes", count: 5 });
  assert.deepEqual(SY.pulledOn(st, "2026-12-17"), { vouchers: 52, pulls: 2, last: "2026-12-17T05:00:00Z" });
  assert.equal(SY.pulledOn(st, "2026-12-16").pulls, 0);
  assert.equal(SY.pulledOn({ log: [{ at: "2026-12-17T05:00:00Z", pc: "PC", kind: "full", count: 9 }] }, "2026-12-17").vouchers, 9, "older state without day counts");
});
