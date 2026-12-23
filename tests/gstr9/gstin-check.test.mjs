// The GSTIN check on uploads: another party's file is refused with the reason
import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const require = createRequire(path.join(root, "package.json"));
const { createJiti } = require("jiti");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const C = await jiti.import(path.join(root, "src/lib/gstin-check.ts"));
const F = await jiti.import(path.join(root, "src/components/compliance/file-gstins.ts"));
const S = await jiti.import(path.join(root, "src/components/compliance/return-save.ts"));
const I = await jiti.import(path.join(root, "src/lib/gst-read/ims.ts"));
const JSZip = require("jszip");
const ExcelJS = require("exceljs");

const OWN = "23AAAAA0000A1Z5";
const OWN_MH = "27AAAAA0000A1Z7";
const OTHER = "23BBBBB1111B1Z5";
const THIRD = "27CCCCC2222C1Z5";
const f = (gstins, more = {}) => [{ name: "a.pdf", owner: null, gstins, list: false, ...more }];

test("a GST return must show the party's own GSTIN", () => {
  assert.equal(C.gstinProblem(f([OWN], { owner: OWN }), OWN, true), null);
  assert.match(C.gstinProblem(f([OTHER], { owner: OTHER }), OWN, true), /^Rejected: this file is of GSTIN 23BBBBB1111B1Z5 \(Madhya Pradesh\), not this party's 23AAAAA0000A1Z5/);
  // The other party's return naming this one as a buyer is still the other's
  assert.match(C.gstinProblem(f([OTHER, OWN], { owner: OTHER }), OWN, true), /Rejected/);
  assert.match(C.gstinProblem(f([OTHER]), OWN, true), /shows GSTIN/);
  assert.match(C.gstinProblem(f([]), OWN, true), /no GSTIN found/);
  assert.match(C.gstinProblem(f([OWN]), null, true), /no GSTIN is saved/);
  // Another state's return of the same PAN has its own periods
  assert.match(C.gstinProblem(f([OWN_MH], { owner: OWN_MH }), OWN, true), /Rejected/);
  assert.match(C.gstinProblem(undefined, OWN, true), /Refresh the page/);
});

test("any other paper is refused only when it shows another party's GSTIN", () => {
  assert.equal(C.gstinProblem(f([]), OWN, false), null);
  assert.equal(C.gstinProblem(f([OTHER, OWN]), OWN, false), null);
  assert.equal(C.gstinProblem(f([OWN_MH]), OWN, false), null);
  assert.match(C.gstinProblem(f([OTHER]), OWN, false), /Rejected/);
  assert.match(C.gstinProblem(f([OTHER, THIRD]), OWN, false), /Rejected/);
  // A register of suppliers
  assert.equal(C.gstinProblem(f([OTHER, THIRD], { list: true }), OWN, false), null);
  assert.match(C.gstinProblem(f([OTHER], { list: true }), OWN, false), /Rejected/);
  assert.equal(C.gstinProblem(f([OTHER]), null, false), null);
});

const json = (gstin) => JSON.stringify({ gstin, fp: "072025", b2b: [{ ctin: THIRD, inv: [] }] });

test("each file in a ZIP is read for its GSTIN", async () => {
  const zip = new JSZip();
  zip.file("one.json", json(OWN));
  zip.file("in/two.json", json(OTHER));
  const got = await F.fileGstins(new File([await zip.generateAsync({ type: "arraybuffer" })], "r1.zip"));
  assert.deepEqual(got.map((x) => x.owner), [OWN, OTHER]);
  assert.match(C.gstinProblem(got, OWN, true), /two\.json in it is of GSTIN 23BBBBB1111B1Z5/);

  const twoB = await F.fileGstins(new File([JSON.stringify({ data: { gstin: OTHER, rtnprd: "072025" } })], "2b.json"));
  assert.equal(twoB[0].owner, OTHER);
});

test("sheets, and files that can't be read", async () => {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("Purchases").addRows([["GSTIN", "Name"], [OTHER, "B"], [THIRD, "C"]]);
  const got = await F.fileGstins(new File([await wb.xlsx.writeBuffer()], "register.xlsx"));
  assert.deepEqual(got[0].gstins, [OTHER, THIRD]);
  assert.equal(C.gstinProblem(got, OWN, false), null);
  const bad = await F.fileGstins(new File(["not a zip"], "x.zip"));
  assert.match(C.gstinProblem(bad, OWN, true), /no GSTIN found/);
  assert.deepEqual((await F.fileGstins(new File(["x"], `GSTR3B_${OTHER}_072025.jpg`)))[0].gstins, [OTHER]);
});

test("Upload documents: refused rows can't be ticked", () => {
  const party = [{ id: "1", name: "A", gstin: OWN, tan: null, pan: null, state: null, subscribed: [] }];
  const d = (gstin, found = "GSTR1") => ({ found, gstin, tan: null });
  assert.equal(S.matchParty(d(OWN), party).idCheck, "match");
  for (const [m, re] of [[S.matchParty(d(OTHER), party), /Rejected: it is of GSTIN/], [S.matchParty(d(null), party), /Rejected: no GSTIN found/], [S.matchParty(d(OWN), [{ ...party[0], gstin: null }]), /no GSTIN saved/]]) {
    assert.equal(m.client, null);
    assert.match(m.error, re);
  }
  assert.equal(S.matchParty(d(null, "TDS_CHALLAN"), party).error, undefined);
});

test("a client's IMS Excel, renamed when saved, is still read for its GSTIN", () => {
  const name = "PARTY - GSTR-1A JSON - Jul 2025.xlsx";
  assert.equal(I.readImsOutward([], name).gstin, null);
  assert.equal(I.readImsOutward([], I.nameWithGstin(name, OWN)).gstin, OWN);
  assert.equal(I.nameWithGstin(`IMS_${OWN}.xlsx`, OTHER), `IMS_${OWN}.xlsx`);
});
