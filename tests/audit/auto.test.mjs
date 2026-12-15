import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Automatic checks after new documents / Tally changes, and agent updates (src/lib/audit/auto-rules.ts). Made-up data.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const A = await jiti.import(path.join(root, "src/lib/audit/auto-rules.ts"));
const S = await jiti.import(path.join(root, "src/lib/audit/settings.ts"));

test("period: this financial year, and last year too in April and May", () => {
  assert.equal(A.autoFrom("2026-12-14"), "2026-04-01");
  assert.equal(A.autoFrom("2027-02-10"), "2026-04-01");
  assert.equal(A.autoFrom("2027-04-05"), "2026-04-01");
  assert.equal(A.autoFrom("2027-05-31"), "2026-04-01");
  assert.equal(A.autoFrom("2027-06-01"), "2027-04-01");
});

test("runs only when a pull or a file came after the last automatic run", () => {
  const last = { at: "2026-12-14T08:00:00.000Z", from: "", to: "", opened: 0, reopened: 0, closed: 0, problems: [] };
  assert.equal(A.somethingNew(null, "2026-12-14T07:00:00.000Z", []), true);
  assert.equal(A.somethingNew(last, "2026-12-14T07:00:00.000Z", ["2026-12-13T10:00:00.000Z"]), false);
  assert.equal(A.somethingNew(last, "2026-12-14T07:00:00.000Z", ["2026-12-14T09:30:00.000Z"]), true);
  assert.equal(A.somethingNew(last, "2026-12-14T09:00:00.000Z", []), true);
  assert.equal(A.somethingNew(null, null, []), false);
});

const issue = (id, severity, firstFound, events = [], status = "open") => ({
  id, key: id, area: "bank", check: "x", severity, title: `Point ${id}`, source: "check", status, firstFound, lastFound: firstFound, events,
});

test("new points: found or reopened in this run, not old or closed ones", () => {
  const start = "2026-12-14T10:00:00.000Z";
  const list = [
    issue("a", "high", "2026-12-14T10:00:01.000Z"),
    issue("b", "low", "2026-12-01T10:00:00.000Z"),
    issue("c", "medium", "2026-12-01T10:00:00.000Z", [{ at: "2026-12-14T10:00:02.000Z", by: "Desk", what: "reopened" }]),
    issue("d", "high", "2026-12-14T10:00:03.000Z", [], "closed"),
  ];
  assert.deepEqual(A.newPoints(list, start).map((i) => i.id), ["a", "c"]);
});

test("message: high points first, at most five listed, unreadable files, link to the visit list", () => {
  const s = S.defaultSettings("ADVANTAGE", "Advantage Marketing");
  const pts = ["low", "low", "high", "low", "low", "low", "medium"].map((sev, n) => issue(String(n), sev, "2026-12-14T10:00:00.000Z"));
  const m = A.message(s, pts, ["SBI Nov.xls: save it as .xlsx"]);
  assert.match(m.title, /Advantage Marketing – 7 new point/);
  const lines = m.content.split("\n");
  assert.equal(lines[1], "• Point 2"); // the high one first
  assert.equal(lines.filter((l) => l.startsWith("•")).length, 5);
  assert.match(m.content, /and 2 more/);
  assert.match(m.content, /Could not read: SBI Nov.xls/);
  assert.match(m.content, /\/dashboard\/audit\/ADVANTAGE#issues/);
  assert.doesNotMatch(m.content, /Manish|Rashmi/); // internal only: no client contact is messaged
});

test("updates: newer only; 'ask' waits for MVC staff unless mandatory", () => {
  const latest = { version: "1.10.0", url: "/api/desk/download?v=1.10.0", sha256: "a".repeat(64), notes: "", mandatory: false };
  assert.deepEqual(A.updateFor("1.9.2", latest, { updates: "auto" }, null), { version: "1.10.0", url: latest.url, sha256: latest.sha256 });
  assert.equal(A.updateFor("1.10.0", latest, { updates: "auto" }, null), null);
  assert.equal(A.updateFor("1.11.0", latest, { updates: "auto" }, null), null); // never back to an older one
  assert.equal(A.updateFor("1.9.2", latest, { updates: "ask" }, null), null);
  assert.equal(A.updateFor("1.9.2", latest, { updates: "ask" }, "1.9.5"), null); // approved an earlier version only
  assert.ok(A.updateFor("1.9.2", latest, { updates: "ask" }, "1.10.0"));
  assert.ok(A.updateFor("1.9.2", { ...latest, mandatory: true }, { updates: "ask" }, null));
  assert.equal(A.updateFor("", latest, { updates: "auto" }, null), null);
  assert.equal(A.updateFor("1.0.0", null, { updates: "auto" }, null), null);
  assert.equal(S.defaultSettings("X", "X").updates, "auto");
});
