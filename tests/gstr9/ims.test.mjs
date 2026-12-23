import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// The GST portal's IMS outward supplies file as a GSTR-1A's B2B detail
// (src/lib/gst-read/ims.ts), in the monthly working (src/lib/gst-read/working.ts)
// and the GSTR-9 register (src/lib/gst-read/detail.ts). The sheets are laid
// out as the portal's download (IMS_OS_all_R1A_<GSTIN>_<date>.xlsx), with
// made-up parties. Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const I = await jiti.import(path.join(root, "src/lib/gst-read/ims.ts"));
const P = await jiti.import(path.join(root, "src/lib/gst-read/working.ts"));
const D = await jiti.import(path.join(root, "src/lib/gst-read/detail.ts"));

const GSTIN = "23AAACT1234F1ZQ";
const BUYER = "07AAACB5678K1Z0";
const FILE = `IMS_OS_all_R1A_${GSTIN}_17122026.xlsx`;
const title = (t, n) => Array(n).fill(t);
const sheet = (name, heading, head, rows) => ({
  name,
  rows: [title("Goods and Services Tax  - IMS", head.length), title("Goods and Services Tax  - IMS", head.length), title("Goods and Services Tax  - IMS", head.length), title(heading, head.length), head, head, ...rows],
});
const SUMMARY = {
  name: "Summary",
  rows: [title("Invoice Management System - Outward supplies", 10), [], title("IMS SUMMARY", 10), ["Financial Year - 2026-27", "", "", "", "Return Period - November"]],
};
const T4 = ["Recipient GSTIN", "Trade/Legal Name", "Invoice Number", "Invoice Date", "Invoice Type", "Total Invoice Value (₹)", "Total Taxable Value (₹)", "Integrated Tax (₹)", "Central Tax (₹)", "State/UT Tax (₹)", "Cess (₹)", "Return Period", "Reported in Form", "Status", "Remarks by Recipient"];
const T9B = ["Recipient GSTIN", "Trade/Legal Name", "Note Number", "Note Date", "Note Type", "Note Supply Type", "Note Value (₹)", "Total Taxable Value (₹)", "Integrated Tax (₹)", "Central Tax (₹)", "State/UT Tax (₹)", "Cess (₹)", "Return Period", "Reported in Form", "Status", "Remarks by Recipient"];
const T9A = ["Recipient GSTIN", "Trade/Legal Name", "Original Invoice Number", "Original Invoice Date", "Revised Invoice Number", "Revised Invoice Date", "Revised Invoice Type", "Total invoice value (₹)", "Total taxable value (₹)", "Integrated Tax (₹)", "Central Tax (₹)", "State/UT Tax (₹)", "Cess (₹)", "Return Period", "Reported in Form", "Status", "Remarks by Recipient"];

const sheets = (extra = []) => [
  SUMMARY,
  sheet("Table 4,6", "4A, 4B, 6B, 6C - B2B, SEZ, DE Invoices", T4, [
    [BUYER, "BUYER ONE", "INV/017", "01-11-2026", "Regular", 5508, 4667.8, 840.2, 0, 0, 0, "November - 26", "GSTR-1A", "No Action"],
    [BUYER, "BUYER ONE", "INV/016", "01-11-2026", "Regular", 37535.35, 31809.62, 5725.73, 0, 0, 0, "November - 26", "GSTR-1A", "Rejected", "Not ours"],
    // Reported in GSTR-1, not 1A: not the 1A's
    [BUYER, "BUYER ONE", "INV/001", "02-11-2026", "Regular", 1180, 1000, 180, 0, 0, 0, "November - 26", "GSTR-1", "Accepted"],
  ]),
  sheet("Table 9B", "9B - Credit / Debit Notes (Registered)", T9B, [[BUYER, "BUYER ONE", "CN/1", "05-11-2026", "Credit Note", "Regular", 590, 500, 90, 0, 0, 0, "November - 26", "GSTR-1A", "No Action"]]),
  sheet("Table 9A", "9A - Amended B2B Invoices", T9A, extra),
];
const Z = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const round = (x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, Math.round(v * 100) / 100]));

test("the IMS file is read: the 1A's B2B documents, their recipient's action, the month", () => {
  assert.equal(I.isImsOutward(sheets()), true);
  const read = I.readImsOutward(sheets(), FILE);
  assert.equal(read.gstin, GSTIN);
  assert.equal(read.month, "2026-11");
  assert.equal(read.docs.length, 4);
  const s = I.imsSalesRead(read);
  assert.equal(s.form, "GSTR1A");
  assert.equal(s.source, "IMS");
  assert.deepEqual(round(s.rows.b2b), { taxable: 36477.42, igst: 6565.93, cgst: 0, sgst: 0, cess: 0 });
  assert.deepEqual(s.rows.creditNotes, { taxable: 500, igst: 90, cgst: 0, sgst: 0, cess: 0 });
  assert.equal(s.hasAmendments, false);
  assert.equal(s.ims.rejectedCount, 1);
  assert.equal(s.ims.rejected[0].num, "INV/016");
  // An amended invoice: flagged (its difference is only in the 1A PDF)
  const amended = I.imsSalesRead(I.readImsOutward(sheets([[BUYER, "BUYER ONE", "INV/009", "01-10-2026", "INV/009", "01-10-2026", "Regular", 1180, 1000, 180, 0, 0, 0, "November - 26", "GSTR-1A", "No Action"]]), FILE));
  assert.equal(amended.hasAmendments, true);
});

const base = (month) => ({ gstin: GSTIN, month, quarterly: false, arn: "AA2311260000001", filedAt: `2026-12-11` });
const g1 = { ...base("2026-11"), form: "GSTR1", source: "PDF", rows: { b2b: { taxable: 100000, igst: 18000, cgst: 0, sgst: 0, cess: 0 }, b2c: Z, amendments: Z, creditNotes: Z, debitNotes: Z, taxFree: Z, exports: Z, advances: Z }, notesNetted: true, hasAmendments: false, unbalanced: false };
const r3b = (outward) => ({ ...base("2026-11"), form: "GSTR3B", source: "PDF", outward, zeroRated: Z, nilExempt: Z, rcmInward: Z, nonGst: Z, itc: { importGoods: Z, importServices: Z, rcm: Z, isd: Z, other: Z, reversedRules: Z, reversedOthers: Z, net: Z, ineligible: Z }, unread: [] });
let n = 0;
const doc = (read, fileName = `f${n}`) => ({ id: `d${++n}`, fileName, createdAt: `2026-12-1${n % 10}T00:00:00.000Z`, read });
const period = (docs, gstr1 = null) => P.buildPeriod({ start: "2026-11", months: ["2026-11"], quarterly: false, docs, gstr1, gstr3b: null });

test("the working takes the GSTR-1A from the IMS file, and says it is B2B only", () => {
  const ims = I.imsSalesRead(I.readImsOutward(sheets(), FILE));
  const net1a = { taxable: 36477.42 - 500, igst: 6565.93 - 90, cgst: 0, sgst: 0, cess: 0 };
  const p = period([doc(g1), doc(ims, FILE), doc(r3b({ taxable: 100000 + net1a.taxable, igst: 18000 + net1a.igst, cgst: 0, sgst: 0, cess: 0 }))]);
  assert.deepEqual(round(p.rows.a_net), round(net1a));
  assert.deepEqual(round(p.rows.diff_sales), Z);
  assert.ok(p.files.some((f) => f.label === "GSTR-1A (IMS file)" && f.state === "ok"));
  assert.ok(p.issues.some((i) => /from the IMS file \(B2B invoices and notes only\)/.test(i.text)));
  assert.ok(p.issues.some((i) => /1 document\(s\) of Nov 2026 rejected by the recipient on the IMS: INV\/016/.test(i.text)));
  assert.ok(!p.issues.some((i) => /was a GSTR-1A filed/.test(i.text)));
});

test("the GSTR-1A PDF, when there, is used before the IMS file", () => {
  const ims = I.imsSalesRead(I.readImsOutward(sheets(), FILE));
  const pdf1a = { ...g1, form: "GSTR1A", rows: { ...g1.rows, b2b: { taxable: 36477.42, igst: 6565.93, cgst: 0, sgst: 0, cess: 0 }, b2c: { taxable: 1000, igst: 0, cgst: 90, sgst: 90, cess: 0 } } };
  const p = period([doc(g1), doc(ims, FILE), doc(pdf1a)]);
  assert.equal(p.rows.a_b2c.taxable, 1000);
  assert.ok(p.files.some((f) => f.label === "GSTR-1A PDF"));
  assert.ok(!p.issues.some((i) => /from the IMS file/.test(i.text)));
});

test("GSTR-3B more than GSTR-1 with no GSTR-1A: asks whether one was filed", () => {
  const p = period([doc(g1), doc(r3b({ taxable: 136477.42, igst: 24565.93, cgst: 0, sgst: 0, cess: 0 }))]);
  assert.ok(p.issues.some((i) => /was a GSTR-1A filed for Nov 2026\?/.test(i.text)), p.issues.map((i) => i.text).join("\n"));
  // Marked filed in the sheet: the missing PDF is asked for instead
  const marked = period([doc(g1), doc(r3b({ taxable: 136477.42, igst: 24565.93, cgst: 0, sgst: 0, cess: 0 }))], { status: "filed", filedAt: null, arn: null, dueDate: "2026-12-11", gstr1aFiled: true });
  assert.ok(!marked.issues.some((i) => /was a GSTR-1A filed/.test(i.text)));
  assert.ok(marked.issues.some((i) => /GSTR-1A was filed: upload its PDF/.test(i.text)));
});

test("the GSTR-9 register reads the IMS file's 1A documents after the month's GSTR-1", () => {
  const read = I.readImsOutward(sheets(), FILE);
  const r1 = { fileName: "R1.json", createdAt: "2026-12-11T00:00:00Z", data: { gstin: GSTIN, fp: "112026", b2b: [{ ctin: BUYER, inv: [{ inum: "INV/001", idt: "02-11-2026", inv_typ: "R", itms: [{ num: 1, itm_det: { rt: 18, txval: 1000, iamt: 180 } }] }] }] } };
  const ims = { fileName: `IMS_R1A_${FILE}`, createdAt: "2026-12-17T00:00:00Z", data: I.imsAsGstr1Json(read, "GSTR1A") };
  const { detail, docs } = D.buildGstr1Detail(2026, [r1, ims]);
  assert.deepEqual(detail.oneAMonths, []);
  assert.deepEqual(round(detail.oneAIms["2026-11"]), round({ taxable: 36477.42 - 500, igst: 6565.93 - 90, cgst: 0, sgst: 0, cess: 0 }));
  // GSTR-1's invoice and the 1A's two invoices and note, at 18%
  assert.deepEqual(docs.map((d) => d.n).sort(), ["CN/1", "INV/001", "INV/016", "INV/017"]);
  assert.deepEqual(Object.keys(detail.ratesByMonth["2026-11"]), ["18"]);
});

test("GSTR-1A zip against its PDF: flagged where they differ; 1A typed by rate replaces the zip in rate-wise", async () => {
  const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));
  const R = await jiti.import(path.join(root, "src/lib/gstr9-detail.ts"));
  const read = I.readImsOutward(sheets(), FILE);
  const ims = { fileName: `IMS_R1A_${FILE}`, createdAt: "2026-12-17T00:00:00Z", data: I.imsAsGstr1Json(read, "GSTR1A") };
  const { detail: g1 } = D.buildGstr1Detail(2026, [ims]);
  const parts = g1.oneAImsParts["2026-11"];
  assert.equal(round(parts.b2b).taxable, 36477.42);
  assert.equal(round(parts.notes).taxable, 500);
  assert.deepEqual(Object.keys(parts.rates), ["18"]);
  const detail = { builtAt: "", builtBy: "", files: { sales: 1, twoB: 0 }, errors: [], docs: { sales: 0, purchases: 0 }, gstr1: g1, gstr2b: { monthsRead: [], prevYear: [], nextYear: [] } };

  // The 1A PDF: B2B 40,000 (the zip has 36,477.42), B2C 1,000, notes 500
  const pdf = { b2b: { taxable: 40000, igst: 7200, cgst: 0, sgst: 0, cess: 0 }, notes: { taxable: 500, igst: 90, cgst: 0, sgst: 0, cess: 0 } };
  const net = { taxable: 40500, igst: 7110, cgst: 90, sgst: 90, cess: 0 };
  const y = { oneAPdf: [{ start: "2026-11", months: ["2026-11"], net, amend: Z, ...pdf }] };
  const state = W.emptyState();
  const a = W.oneAWorking(y, detail, state);
  assert.equal(a.zip.length, 1);
  assert.ok(a.zip[0].differs);
  assert.equal(round(a.zip[0].diff.b2b).taxable, -3522.58);
  assert.equal(round(a.zip[0].diff.notes).taxable, 0);
  // The rest of the PDF (B2C and the B2B the zip lacks) is not by rate till a rate is chosen
  assert.equal(round(a.rest).taxable, 4522.58);
  assert.equal(a.extra, null);

  // Rate-wise: the zip's documents are in the figures read
  const before = R.rateRows(detail, null, null, a);
  assert.equal(round(before.find((r) => r.key === "18").corrected).taxable, 35977.42);

  // Typed by rate: replaces the zip's documents
  const typed = { ...state, oneAByRate: { 18: { sales: { taxable: 39000, igst: 7020, cgst: 0, sgst: 0, cess: 0 }, notes: { taxable: 500, igst: 90, cgst: 0, sgst: 0, cess: 0 } }, 5: { sales: { taxable: 1000, igst: 0, cgst: 25, sgst: 25, cess: 0 }, notes: Z } } };
  const t = W.oneAWorking(y, detail, typed);
  const after = R.rateRows(detail, null, null, t);
  assert.equal(round(after.find((r) => r.key === "18").corrected).taxable, 38500);
  assert.equal(round(after.find((r) => r.key === "5").corrected).taxable, 1000);
  assert.equal(round(after.find((r) => r.key === "18").asFiled).taxable, 38500);

  // The checks flag the difference
  const checks = W.gstr9Checks(new Map(), { rows: {}, b3: {}, paid: {}, missingPaid: [], missing3b: [], missing2b: [], ...y }, null, { detail, rates: [], periods: [], state });
  assert.ok(checks.some((c) => /GSTR-1A .*the zip's figures are not the PDF's \(B2B: zip ₹36,477\.42/.test(c.text)), checks.map((c) => c.text).join("\n"));
  assert.ok(W.readState(JSON.parse(JSON.stringify(typed))).oneAByRate[5]);
});

test("a GSTR-1A that only amends B2B invoices: the change is the zip's B2B, by rate; B2C typed for its month", async () => {
  const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));
  const R = await jiti.import(path.join(root, "src/lib/gstr9-detail.ts"));
  const h = (taxable, igst) => ({ taxable, igst, cgst: 0, sgst: 0, cess: 0 });
  const none = [SUMMARY, sheet("Table 9A", "9A - Amended B2B Invoices", T9A, [[BUYER, "BUYER ONE", "INV/001", "02-11-2026", "INV/001", "02-11-2026", "Regular", 1416, 1200, 216, 0, 0, 0, "November - 26", "GSTR-1A", "No Action"]])];
  const data = I.imsAsGstr1Json(I.readImsOutward(none, FILE), "GSTR1A");
  const r1 = { fileName: "R1.json", createdAt: "2026-12-11T00:00:00Z", data: { gstin: GSTIN, fp: "112026", b2b: [{ ctin: BUYER, inv: [{ inum: "INV/001", idt: "02-11-2026", inv_typ: "R", itms: [{ num: 1, itm_det: { rt: 18, txval: 1000, iamt: 180 } }] }] }] } };
  const zip = (createdAt) => ({ fileName: `IMS_R1A_${FILE}`, createdAt, data });
  // The zip saved twice counts once
  for (const files of [[r1, zip("2026-12-17T00:00:00Z")], [r1, zip("2026-12-17T00:00:00Z"), zip("2026-12-18T00:00:00Z")]]) {
    const { detail: g1 } = D.buildGstr1Detail(2026, files);
    const part = g1.oneAImsParts["2026-11"];
    assert.deepEqual(part.amend, h(200, 36));
    assert.equal(part.amended, 1);
    assert.equal(part.amendUnread, 0);
    assert.deepEqual(part.rates, { 18: { sales: h(200, 36), notes: Z } });
    const detail = { gstr1: g1, gstr2b: {} };

    // The PDF: the amendment, and B2C of 500 at no rate
    const y = { oneAPdf: [{ start: "2026-11", months: ["2026-11"], net: h(700, 61), amend: h(200, 36), amendB2c: Z, b2b: Z, notes: Z }] };
    const a = W.oneAWorking(y, detail, W.emptyState());
    assert.equal(a.zip[0].differs, false);
    assert.deepEqual(a.zip[0].zip.amend, h(200, 36));
    assert.deepEqual(a.periods[0].pdfB2b, h(200, 36));
    assert.deepEqual(a.rest, h(500, 25));
    assert.equal(a.extra, null);

    // B2C typed for the month: added to the rate-wise, the zip's B2B left as read
    const b2c = { ...W.emptyState(), oneAMonths: { "2026-11": { b2c: { 5: { sales: h(500, 25), notes: Z } } } } };
    const t = W.oneAWorking(y, detail, b2c);
    assert.equal(t.rest, null);
    assert.deepEqual(t.periods[0].b2cDiff, Z);
    const rows = R.rateRows(detail, null, null, t);
    assert.deepEqual(rows.map((r) => [r.key, r.corrected.taxable, r.asFiled.taxable]), [["5", 500, 500], ["18", 1200, 1200]]);
    const periods = [{ key: "2026-11", months: ["2026-11"], quarterly: false, label: "Nov 2026" }];
    const pr = W.periodRates(b2c, periods, detail, y)[0];
    assert.equal(pr.g1Net, 1700);
    assert.equal(pr.oneANoRate, false);
    assert.equal(W.periodRates(W.emptyState(), periods, detail, y)[0].oneANoRate, true);

    // B2B typed: replaces the zip's change, not added to it
    const both = W.oneAWorking(y, detail, { ...b2c, oneAMonths: { "2026-11": { ...b2c.oneAMonths["2026-11"], b2b: { 18: { sales: h(250, 45), notes: Z } } } } });
    assert.equal(R.rateRows(detail, null, null, both).find((r) => r.key === "18").corrected.taxable, 1250);
    assert.deepEqual(both.periods[0].b2bDiff, h(50, 9));
    assert.ok(W.readState(JSON.parse(JSON.stringify(b2c))).oneAMonths["2026-11"].b2c[5]);
  }
  // The original's return not read: said so, not taken as a change
  const alone = D.buildGstr1Detail(2026, [zip("2026-12-17T00:00:00Z")]).detail.oneAImsParts["2026-11"];
  assert.equal(alone.amendUnread, 1);
  assert.deepEqual(alone.amend, Z);
});

test("the Excel's GSTIN from its ZIP's name when its own name has none", () => {
  assert.equal(I.readImsOutward(sheets(), I.zippedName(FILE.replace(".xlsx", ".zip"), "report.xlsx")).gstin, GSTIN);
  assert.equal(I.zippedName("x.zip", `a/${FILE}`), FILE);
});
