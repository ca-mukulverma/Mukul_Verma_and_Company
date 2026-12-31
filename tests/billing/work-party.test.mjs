import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// GST work billed to another ledger still names its party, in the remark and
// the Tally narration. Run: node --test tests/billing/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, {
  alias: { "@/lib/auth": path.join(root, "tests/billing/no-login.mjs"), "@": path.join(root, "src") },
});
process.env.DATABASE_URL ??= "postgresql://none:none@localhost:1/none";
const P = await jiti.import(path.join(root, "src/lib/bill-work-party.ts"));
const D = await jiti.import(path.join(root, "src/lib/bill-document.ts"));
const T = await jiti.import(path.join(root, "src/lib/tally.ts"));

const client = (companyName, gstin = null) => ({ contactPerson: "Contact", companyName, gstin });
const payer = client("Example Chamber", "23AAAAA0000A1Z5");
const outside = { gstin: "23BBBBB1111B1Z5", client: null, party: { legalName: "Sample Traders" } };
const bill = (more) => ({ client: payer, billToName: null, billToGstin: null, description: "GSTR-9\nGSTIN: X", ...more });

test("9C of an outside party moved to another client", () => {
  const b = bill({ gstr9Job: outside });
  assert.equal(P.remarkWithParty(P.otherWorkParty(b), "enter the fee"), "Party: Sample Traders (23BBBBB1111B1Z5) – enter the fee");
  assert.equal(T.voucherNarration(b), "Sample Traders\tGSTR-9; GSTIN: X");
});

test("monthly return moved to an Other name", () => {
  const b = bill({ client: null, billToName: "Someone Else", complianceItem: { client: client("Sample Mills") } });
  assert.equal(P.remarkWithParty(P.otherWorkParty(b), null), "Party: Sample Mills");
  assert.ok(T.voucherNarration(b).startsWith("Sample Mills\t"));
});

test("only the name changed under Other: the old GSTIN left there doesn't hide the party", () => {
  const b = bill({ client: null, billToName: "Example Chamber", billToGstin: outside.gstin, gstr9Job: outside });
  assert.equal(P.otherWorkParty(b)?.name, "Sample Traders");
});

test("a new name under Other clears the previous party's address and GSTIN", () => {
  const saved = { name: "Sample Traders", address: "Bhopal", gstin: outside.gstin };
  const moved = P.otherRenamed(saved, "Example Chamber", saved);
  assert.deepEqual(moved, { name: "Example Chamber", address: "", gstin: "" });
  assert.deepEqual(P.otherRenamed(moved, "Sample Traders", saved), saved);
  assert.equal(P.otherRenamed(saved, "M/s Sample Traders", saved).gstin, outside.gstin);
  // Typed since: kept
  const typed = { ...moved, gstin: payer.gstin };
  assert.equal(P.otherRenamed(typed, "Example Chamber Ltd", saved).gstin, payer.gstin);
  // A new entry has nothing saved
  assert.equal(P.otherRenamed(typed, "X", null).gstin, payer.gstin);
});

test("the same name written differently", () => {
  assert.ok(P.sameName("M/s ABC Private Limited", "Abc Pvt. Ltd."));
  assert.ok(!P.sameName("ABC Traders", "ABD Traders"));
});

test("the printed bill names the party first", () => {
  assert.deepEqual(D.particularsLines({ description: "GSTR-9\nGSTIN: X", reissuedFromNumber: "1", onAccountOf: "Sample Traders" }), [
    "On account of: Sample Traders", "GSTR-9", "GSTIN: X", "", "(Replaces bill no. 1)",
  ]);
  assert.deepEqual(D.particularsLines({ description: "Audit", reissuedFromNumber: null, onAccountOf: null }), ["Audit"]);
});

test("a reissue, and a reissue of it, keep the party", () => {
  const first = { billNumber: "1", gstr9Job: outside };
  assert.equal(P.otherWorkParty(bill({ reissuedFrom: first }))?.name, "Sample Traders");
  assert.equal(P.otherWorkParty(bill({ reissuedFrom: { billNumber: "2", reissuedFrom: first } }))?.name, "Sample Traders");
  assert.ok(T.voucherNarration(bill({ reissuedFrom: first })).endsWith("(reissue of bill no. 1)"));
});

test("billed to the party itself, not GST work, or no client yet: as before", () => {
  assert.equal(P.otherWorkParty(bill({ complianceItem: { client: payer } })), null);
  assert.equal(P.otherWorkParty(bill({ client: null, billToName: "M/s Sample Traders", billToGstin: outside.gstin, gstr9Job: outside })), null);
  assert.equal(P.otherWorkParty(bill({ client: null, gstr9Job: outside })), null);
  assert.equal(P.remarkWithParty(null, "typed"), "typed");
  assert.equal(T.voucherNarration(bill({})), "Example Chamber\tGSTR-9; GSTIN: X");
});
