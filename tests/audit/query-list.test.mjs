import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Which points the problem list for the accounts team covers (src/lib/audit/claude.ts). Made-up data only.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const C = await jiti.import(path.join(root, "src/lib/audit/claude.ts"));

const issue = (id, area, status = "open", date = "2026-12-01") => ({ id, area, status, date, title: `Point ${id}`, severity: "medium", events: [], firstFound: date });
const issues = [issue("a", "cash"), issue("b", "bank"), issue("c", "cash", "closed"), issue("d", "cash", "open", "2026-11-01")];

test("every open point when nothing is chosen", () => {
  assert.deepEqual(C.queryIssues(issues, {}).map((i) => i.id), ["b", "d", "a"]);
});

test("only the chosen area", () => {
  assert.deepEqual(C.queryIssues(issues, { areas: ["cash"] }).map((i) => i.id), ["d", "a"]);
});

test("only picked points, never closed ones", () => {
  assert.deepEqual(C.queryIssues(issues, { ids: ["a", "c"] }).map((i) => i.id), ["a"]);
});

test("the text lists the same points", () => {
  const text = C.queryList(issues, { name: "Test Client", contacts: [{ name: "Ravi" }] }, { areas: ["cash"], by: "Staff" });
  assert.match(text, /^Ravi ji/);
  assert.match(text, /1\. Point d/);
  assert.match(text, /2\. Point a/);
  assert.doesNotMatch(text, /Point b|Point c/);
});
