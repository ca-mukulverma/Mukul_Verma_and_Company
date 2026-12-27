import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// A portal GSTR-9 PDF of another year is not this year's system-computed one
// (its 6A would be last year's ITC), nor last year's filed one

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));
const P = await jiti.import(path.join(root, "src/lib/gst-read/gstr9.ts"));

const name = (year) => `GSTR9_23AAAAA0000A1Z5_03${year}.pdf`;
const read = (fileName, fy) => ({ rows: { "6A": { central: 500, state: 500, integrated: 0, cess: 0 } }, fileName, at: "", by: "", unread: [], ...(fy !== undefined && { fy }) });
const portal = (p) => W.readState({ portal: p }, 2025).portal;

test("a read of another year is left out of the working", () => {
  assert.equal(portal({ system: read(name(2025)) }).system, null, "last year's as this year's");
  assert.equal(portal({ prev: read(name(2026)) }).prev, null, "this year's as last year's");
  const right = portal({ system: read(name(2026)), prev: read(name(2025)) });
  assert.equal(right.system.rows["6A"].central, 500);
  assert.equal(right.prev.rows["6A"].central, 500);
  assert.equal(W.portalRow(W.readState({ portal: { system: read(name(2025)) } }, 2025), "6A"), null, "6A is then the GSTR-3Bs'");
});

test("the year in the PDF goes before its name; a name that tells nothing is kept", () => {
  assert.equal(portal({ system: read(name(2026), 2024) }).system, null);
  assert.ok(portal({ system: read("renamed.pdf", 2025) }).system);
  assert.ok(portal({ system: read("gstr9.pdf") }).system);
  assert.ok(portal({ prev: read("typed") }).prev, "last year's figures typed by staff stay");
  assert.ok(portal({ system: read(name("2026 (1)")) }).system);
});

test("the financial year as written", () => {
  assert.equal(P.fyStart("2025-26"), 2025);
  assert.equal(P.fyStart("2024-2025"), 2024);
  assert.equal(P.fyStart("2026-12-21"), null, "a date is not a year");
  assert.equal(P.fyStart("21-12-2026 2026-12-21 Financial Year 2025-26"), 2025);
  assert.equal(P.fyStart(null), null);
});
